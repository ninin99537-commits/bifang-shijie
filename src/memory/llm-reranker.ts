import { DEFAULT_LLM_RERANK_TIMEOUT_MS, type DecisionsConfig, type LlmRerankConfig } from '@/storage/schema';
import { parseDecisionKeys, type DecisionKeyPool } from './decision-key-pool';

export type RerankAnswers = Record<string, { score: number; confidence: number }>;

export interface RecallTimeouts {
  l2TimeoutMs: number;
  l3TimeoutMs: number;
  totalTimeoutMs: number;
}

export function llmRerankerReady(cfg?: LlmRerankConfig): boolean {
  return Boolean(cfg?.baseUrl.trim() && cfg.model.trim());
}

/** 统一计算主 AI 发送前召回的分层超时（单处真相源，避免通用/本地 LLM 精排被 15 秒总闸中途掐断）。 */
export function resolveRecallTimeouts(decisions?: DecisionsConfig): RecallTimeouts {
  const l2TimeoutMs = 4_000;
  const l3TimeoutMs = decisions?.timeoutMs ?? 10_000;
  if (!decisions || decisions.enabled === false) return { l2TimeoutMs, l3TimeoutMs, totalTimeoutMs: 15_000 };
  const hasLlm = llmRerankerReady(decisions.fallbackLlm);
  const hasGoogle = Boolean(decisions.baseUrl?.trim() && decisions.keysRaw?.trim() && decisions.model?.trim());
  if (hasLlm) {
    const llmMs = decisions!.fallbackLlm!.timeoutMs ?? DEFAULT_LLM_RERANK_TIMEOUT_MS;
    const totalTimeoutMs = Math.min(240_000, Math.max(60_000, llmMs * 2 + l2TimeoutMs + (hasGoogle ? l3TimeoutMs : 0)));
    return { l2TimeoutMs, l3TimeoutMs, totalTimeoutMs };
  }
  if (hasGoogle) {
    return { l2TimeoutMs, l3TimeoutMs, totalTimeoutMs: Math.min(180_000, Math.max(20_000, l3TimeoutMs * 2 + l2TimeoutMs)) };
  }
  return { l2TimeoutMs, l3TimeoutMs, totalTimeoutMs: 15_000 };
}

export function isSystemOneEndpoint(baseUrl: string, model = ''): boolean {
  const clean = String(baseUrl ?? '').trim().replace(/#$/, '').replace(/\/+$/, '');
  const m = String(model ?? '').trim();
  return (
    /\/systemone$/i.test(clean) ||
    /(?:^|\/\/)[^/]*vllm-sr\.ai(?:\/|$)/i.test(clean) ||
    /^(?:vllm-sr\/)?mobius/i.test(m)
  );
}

export function normalizeSystemOneUrl(baseUrl: string): string {
  const trimmed = String(baseUrl ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.endsWith('#')) return trimmed.slice(0, -1).trim();
  const clean = trimmed.replace(/\/+$/, '');
  if (/\/(?:systemone|decisions)$/i.test(clean)) return clean;
  if (/\/v\d+$/i.test(clean)) return `${clean}/systemone`;
  return `${clean}/v1/systemone`;
}

export function normalizeDecisionsUrl(url: string, model = ''): string {
  const trimmed = String(url ?? '').trim();
  if (!trimmed) return '';
  if (isSystemOneEndpoint(trimmed, model)) return normalizeSystemOneUrl(trimmed);
  if (trimmed.endsWith('#')) return trimmed.slice(0, -1).trim();
  const clean = trimmed.replace(/\/+$/, '');
  if (/\/decisions$/i.test(clean)) return clean;
  if (/\/v1(?:beta)?$/i.test(clean)) return `${clean}/decisions`;
  return `${clean}/v1beta/decisions`;
}

export function decisionsReady(cfg?: DecisionsConfig): boolean {
  if (!cfg || cfg.enabled === false) return false;
  const primaryReady = Boolean(cfg.baseUrl.trim() && cfg.model.trim() && parseDecisionKeys(cfg.keysRaw).length);
  return primaryReady || llmRerankerReady(cfg.fallbackLlm);
}

const DEFAULT_SYSTEMONE_CRITERIA = ['0 - 完全无关', '1 - 弱关联', '2 - 明确相关', '3 - 高度关键'] as const;

export function sanitizeSystemOneQuestions(
  questions: Record<string, unknown>,
  questionIds?: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const entries = Object.entries(questions);
  if (entries.length > 0) {
    for (const [id, raw] of entries) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const q = raw as Record<string, unknown>;
      const criteria =
        Array.isArray(q.criteria) && q.criteria.length >= 2
          ? q.criteria.map((c) => String(c))
          : [...DEFAULT_SYSTEMONE_CRITERIA];
      out[id] = {
        type: 'score',
        instructions: typeof q.instructions === 'string' && q.instructions.trim() ? q.instructions : `评估候选 ${id} 的相关性`,
        criteria,
      };
    }
    return out;
  }
  for (const [idx, id] of (questionIds ?? []).entries()) {
    out[id] = {
      type: 'score',
      instructions: `评估候选 #${idx} 与当前对话的相关性（0~3）`,
      criteria: [...DEFAULT_SYSTEMONE_CRITERIA],
    };
  }
  return out;
}

export function normalizeChatCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v\d+$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

function linkTimeout(timeoutMs: number, external?: AbortSignal): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();
  if (external?.aborted) {
    controller.abort(external.reason ?? new DOMException('已中断', 'AbortError'));
    return { controller, cleanup: () => {} };
  }
  const timer = setTimeout(() => controller.abort(new Error('快速精排模型超时')), timeoutMs);
  const onAbort = () => controller.abort(external?.reason);
  if (external) external.addEventListener('abort', onAbort, { once: true });
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
  };
}

function extractTextContent(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (!Array.isArray(raw)) return '';
  return raw
    .map((part) => (typeof part === 'string' ? part : typeof (part as { text?: unknown })?.text === 'string' ? (part as { text: string }).text : ''))
    .join('');
}

function parseScoreObject(rawText: string, questionIds: readonly string[]): RerankAnswers {
  const stripped = rawText
    .replace(/<(?:think|thought|reasoning)>[\s\S]*?<\/(?:think|thought|reasoning)>/gi, '')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped.slice(start, end + 1));
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const obj = parsed as Record<string, unknown>;
  const root =
    obj.scores && typeof obj.scores === 'object' && !Array.isArray(obj.scores)
      ? (obj.scores as Record<string, unknown>)
      : obj.answers && typeof obj.answers === 'object' && !Array.isArray(obj.answers)
        ? (obj.answers as Record<string, unknown>)
        : obj;

  const answers: RerankAnswers = {};
  questionIds.forEach((qid, idx) => {
    const rawVal =
      root[qid] ?? root[`#${idx}`] ?? root[String(idx)] ?? obj[qid];
    let num: number | undefined;
    let conf = 0.85;
    if (typeof rawVal === 'number') {
      num = rawVal;
    } else if (typeof rawVal === 'string' && rawVal.trim() !== '') {
      num = Number(rawVal);
    } else if (rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) {
      const rec = rawVal as { score?: unknown; confidence?: unknown };
      if (typeof rec.score === 'number') num = rec.score;
      else if (typeof rec.score === 'string' && rec.score.trim()) num = Number(rec.score);
      if (typeof rec.confidence === 'number' && Number.isFinite(rec.confidence)) {
        conf = rec.confidence;
      }
    }
    if (num !== undefined && Number.isFinite(num)) {
      answers[qid] = normalizedScore(num, conf);
    }
  });
  return answers;
}

const RETRYABLE_DECISION_HTTP = new Set([408, 500, 502, 503, 504, 520, 522, 524]);
const BLOCK_CODES = new Set(['PROHIBITED_CONTENT', 'HARM_CATEGORY', 'CONTENT_FILTER', 'SAFETY_BLOCK', 'SAFETY']);

class RerankFailure extends Error {
  constructor(
    message: string,
    readonly kind: 'blocked' | 'invalid' | 'rate' | 'auth' | 'transient' | 'fatal',
    readonly status?: number,
  ) {
    super(message);
  }
}

function isProviderBlock(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  const row = data as Record<string, unknown>;
  if (row.blockReason) return true;
  if ([row.status, row.code, row.message, row.finishReason].some(code => typeof code === 'string' && BLOCK_CODES.has(code))) {
    return true;
  }
  return isProviderBlock(row.error) || isProviderBlock(row.promptFeedback) ||
    (Array.isArray(row.candidates) && row.candidates.some(isProviderBlock));
}

/** 不转发服务端原文，避免错误消息带出请求内容或鉴权信息。 */
async function checkResponse(res: Response): Promise<void> {
  if (res.ok) return;
  const message = '精排 HTTP ' + res.status;
  if (res.status === 429) throw new RerankFailure(message + ' 限流', 'rate', res.status);
  if ((res.status === 400 || res.status === 403) && isProviderBlock(await res.json().catch(() => null))) {
    throw new RerankFailure('精排内容被安全策略拦截', 'blocked');
  }
  if (res.status === 401 || res.status === 403) throw new RerankFailure(message + ' 鉴权失败', 'auth', res.status);
  throw new RerankFailure(message, RETRYABLE_DECISION_HTTP.has(res.status) ? 'transient' : 'fatal', res.status);
}

function normalizedScore(score: number, confidence: number) {
  return {
    score: Math.max(0, Math.min(3, score)),
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
  };
}

/** 两种决策协议只在请求格式上分流，评分、漏答与错误使用同一份约定。 */
async function requestDecisionScores(
  provider: 'systemone' | 'decisions',
  url: string,
  cfg: LlmRerankConfig,
  input: string,
  questions: Record<string, unknown>,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<RerankAnswers> {
  signal?.throwIfAborted();
  const ids = Object.keys(questions);
  if (!ids.length) return {};
  const model = cfg.model.trim();
  if (!url || !model) throw new RerankFailure('决策精排模型地址或名称为空', 'fatal');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = cfg.apiKey.trim();
  const systemOne = provider === 'systemone';
  if (key) {
    if (systemOne) headers.Authorization = 'Bearer ' + key;
    else headers['x-goog-api-key'] = key;
  }
  const { controller, cleanup } = linkTimeout(cfg.timeoutMs ?? DEFAULT_LLM_RERANK_TIMEOUT_MS, signal);
  try {
    const res = await fetchFn(url, {
      method: 'POST', headers, signal: controller.signal,
      body: JSON.stringify(systemOne ? { model, state: input, questions } : { model, input, questions }),
    });
    await checkResponse(res);
    const data = await res.json().catch(err => {
      if (err instanceof SyntaxError) return null;
      throw err;
    }) as { answers?: RerankAnswers } | null;
    const answers: RerankAnswers = {};
    for (const id of ids) {
      const answer = data?.answers?.[id];
      if (answer && Number.isFinite(answer.score)) answers[id] = normalizedScore(answer.score, answer.confidence);
    }
    if (Object.keys(answers).length) return answers;
    if (isProviderBlock(data)) throw new RerankFailure('精排内容被安全策略拦截', 'blocked');
    throw new RerankFailure('精排响应缺少有效 answers 评分字段', 'invalid');
  } catch (err) {
    signal?.throwIfAborted();
    if (controller.signal.aborted) throw new RerankFailure('精排超时', 'fatal');
    if (err instanceof RerankFailure) throw err;
    throw new RerankFailure('精排网络请求失败', 'transient');
  } finally {
    cleanup();
  }
}

export function runSystemOneRerankBatch(
  cfg: LlmRerankConfig,
  input: string,
  questions: Record<string, unknown>,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
  questionIds?: readonly string[],
): Promise<RerankAnswers> {
  return requestDecisionScores('systemone', normalizeSystemOneUrl(cfg.baseUrl), cfg, input,
    sanitizeSystemOneQuestions(questions, questionIds), fetchFn, signal);
}

/**
 * 通用 OpenAI 兼容接口（云端快速模型 / 本机 Ollama、LM Studio 等）与 SystemOne 决策模型统一批量相关性评分器。
 * 复用与谷歌 Decisions 相同的输入语境和 0~3 评分标准，输出统一结构，零额外提示词漂移。
 */
export async function runLlmRerankBatch(
  cfg: LlmRerankConfig,
  input: string,
  questionIds: readonly string[],
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
  questions?: Record<string, unknown>,
): Promise<RerankAnswers> {
  if (isSystemOneEndpoint(cfg.baseUrl, cfg.model)) {
    return runSystemOneRerankBatch(cfg, input, questions ?? {}, fetchFn, signal, questionIds);
  }
  if (signal?.aborted) throw signal.reason ?? new DOMException('已中断', 'AbortError');
  if (!questionIds.length) return {};
  const url = normalizeChatCompletionsUrl(cfg.baseUrl);
  if (!url || !cfg.model.trim()) throw new Error('快速精排模型地址或名称为空');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = cfg.apiKey.trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  const { controller, cleanup } = linkTimeout(cfg.timeoutMs ?? DEFAULT_LLM_RERANK_TIMEOUT_MS, signal);
  const requestScores = async (ids: readonly string[]) => {
    controller.signal.throwIfAborted();
    const res = await fetchFn(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: cfg.model.trim(),
        temperature: 0,
        max_tokens: Math.min(4096, Math.max(1024, ids.length * 24)),
        messages: [
          {
            role: 'system',
            content:
              '你是客观的记忆检索评分器，负责评估候选条目与当前对话的相关性（0~3 分，允许 1 位小数：0=完全无关，1=弱关联，2=明确相关，3=高度关键）。仅输出一个紧凑 JSON 对象，键为给定的全部编号，值为 0~3 的数字，严禁输出解释、思考或多余文字。',
          },
          {
            role: 'user',
            content: `${input}\n\n请只输出包含以下全部编号的 JSON 评分对象（不要任何其他文字）：${ids.join(', ')}`,
          },
        ],
      }),
      signal: controller.signal,
    });
    await checkResponse(res);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = extractTextContent(data?.choices?.[0]?.message?.content);
    // 补评时仍按原文的 #序号 解析，避免把已答条目的分数错配给漏答项。
    return parseScoreObject(content, questionIds);
  };
  try {
    const answers = await requestScores(questionIds);
    const missing = questionIds.filter((id) => !answers[id]);
    if (missing.length) {
      const retry = await requestScores(missing);
      for (const id of missing) {
        if (retry[id]) answers[id] = retry[id];
      }
    }
    if (Object.keys(answers).length === 0) {
      throw new Error('快速精排模型返回缺少有效评分 JSON');
    }
    return answers;
  } finally {
    cleanup();
  }
}

export async function runDecisionBatch(
  cfg: DecisionsConfig,
  endpoint: string,
  keys: string[],
  input: string,
  questions: Record<string, unknown>,
  fetchFn: typeof fetch,
  keyPool: DecisionKeyPool,
  signal?: AbortSignal,
  onProgress?: (stage: string) => void,
): Promise<RerankAnswers> {
  const primaryReady = Boolean(endpoint && keys.length > 0 && cfg.model.trim());
  const fallbackCfg = llmRerankerReady(cfg.fallbackLlm) ? cfg.fallbackLlm! : null;
  if (!primaryReady) {
    if (fallbackCfg) return runLlmRerankBatch(fallbackCfg, input, Object.keys(questions), fetchFn, signal, questions);
    throw new Error('Decisions Key 池或地址为空');
  }
  const systemOne = isSystemOneEndpoint(endpoint, cfg.model);
  let lastErr = '';
  let transientRetried = false;
  const maxAttempts = Math.max(1, keys.length) + 1;
  const bucket = `${endpoint}:${cfg.model.trim()}`;
  const timeoutMs = cfg.timeoutMs ?? 15_000;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('已中断', 'AbortError');
    const key = keyPool.acquire(keys, Date.now(), bucket);
    if (!key) {
      lastErr = '全部 Decisions Key 冷却中或正在使用';
      break;
    }
    const leaseOwner = `ew_${attempt}_${Math.random().toString(36).slice(2, 7)}`;
    keyPool.lease(key, timeoutMs + 2_000, leaseOwner);
    const provider = { baseUrl: cfg.baseUrl, apiKey: key, model: cfg.model, timeoutMs };
    try {
      return await (systemOne
        ? runSystemOneRerankBatch(provider, input, questions, fetchFn, signal)
        : requestDecisionScores('decisions', endpoint, provider, input, questions, fetchFn, signal));
    } catch (err) {
      signal?.throwIfAborted();
      if (!(err instanceof RerankFailure)) throw err;
      lastErr = err.message;
      if (err.kind === 'rate' || err.kind === 'auth') {
        keyPool.cool(key, err.kind === 'rate' ? 60_000 : 300_000, Date.now(), 'http_' + err.status);
        continue;
      }
      if (err.kind === 'invalid') {
        keyPool.cool(key, 15_000, Date.now(), 'invalid_json_or_missing_answers');
        continue;
      }
      if (err.kind !== 'transient' || transientRetried) break;
      transientRetried = true;
      if (err.status) await new Promise(r => setTimeout(r, 350));
    } finally {
      keyPool.release(key, leaseOwner);
    }
  }
  if (fallbackCfg && !signal?.aborted) {
    onProgress?.(isSystemOneEndpoint(fallbackCfg.baseUrl, fallbackCfg.model) ? '切换备用决策模型精排' : '切换备用快速模型精排');
    return runLlmRerankBatch(fallbackCfg, input, Object.keys(questions), fetchFn, signal, questions);
  }
  throw new Error(lastErr || 'Decisions 精排失败');
}
