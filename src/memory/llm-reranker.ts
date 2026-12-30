import { DEFAULT_LLM_RERANK_TIMEOUT_MS, type DecisionsConfig, type LlmRerankConfig } from '@/storage/schema';

export type RerankAnswers = Record<string, { score?: number; confidence?: number }>;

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
        conf = Math.max(0, Math.min(1, rec.confidence));
      }
    }
    if (num !== undefined && Number.isFinite(num)) {
      answers[qid] = { score: Math.max(0, Math.min(3, num)), confidence: conf };
    }
  });
  return answers;
}

/**
 * 通用 OpenAI 兼容接口（云端快速模型 / 本机 Ollama、LM Studio 等）批量相关性评分器。
 * 复用与谷歌 Decisions 相同的输入语境和 0~3 评分标准，输出统一结构，零额外提示词漂移。
 */
export async function runLlmRerankBatch(
  cfg: LlmRerankConfig,
  input: string,
  questionIds: readonly string[],
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<RerankAnswers> {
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
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const cleanErr = errText.replace(/\s+/g, ' ').trim().slice(0, 120);
      throw new Error(cleanErr ? `快速精排 HTTP ${res.status}: ${cleanErr}` : `快速精排 HTTP ${res.status}`);
    }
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
