import type { LlmConfig, TokenUsage } from '@/storage/schema';
export type { LlmConfig };

export interface LlmToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  reasoning_content?: string;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
  /** 可选：标记 content 前 N 字符为跨轮静态前缀（供 Claude 精确放置 ephemeral 缓存断点，发往 API 前自动剥离） */
  cache_prefix_len?: number;
}

export interface LlmToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmRequest {
  messages: LlmMessage[];
  tools?: LlmToolDef[];
  tool_choice?: 'auto' | 'none';
  temperature?: number;
  maxTokens?: number;
  /** 会话粘性与前缀缓存键（按 chatId 稳定派生，帮助中转站粘性路由命中缓存） */
  cacheKey?: string;
  /** 仅用于连接探测等短回声测试：允许思考模型在极短配额下触发 length 截断而不报错 */
  allowTruncated?: boolean;
  signal?: AbortSignal;
}

export interface LlmResponse {
  content: string;
  reasoning_content?: string;
  tool_calls: LlmToolCall[];
  usage: TokenUsage;
  raw?: unknown;
}

export type LlmCaller = (req: LlmRequest) => Promise<LlmResponse>;

type ErrorKind = 'tool_unsupported' | 'stream_broken' | 'truncated' | 'rate_limit' | 'auth' |
  'http' | 'abort' | 'network' | 'timeout' | 'invalid_response' | 'config';

export class LlmError extends Error {
  constructor(readonly kind: ErrorKind, message: string, readonly status?: number) {
    super(message);
  }
}

const aborted = () => Object.assign(new DOMException('已中断', 'AbortError'), { kind: 'abort' as const });

// 只认服务端的错误码和参数名。普通 400、错误正文或传输中断都不能证明工具不可用。
function providerError(status: number, raw: string, apiKey?: string, tools = false) {
  let detail: OpenAiPayload['error'];
  try {
    const payload = JSON.parse(raw);
    detail = payload?.error ?? payload;
  } catch { /* 非结构化 HTTP 响应只按状态码处理 */ }
  const { code, type, param, message } = detail && typeof detail === 'object' ? detail : {};
  const reason = code ?? type;
  let kind: ErrorKind = 'http';
  if (status === 429 || reason === 'rate_limit_exceeded') kind = 'rate_limit';
  else if (status === 401 || status === 403 || reason === 'invalid_api_key') kind = 'auth';
  else if (tools && (status === 400 || status === 422 || status === 200) &&
    (reason === 'unsupported_tools' || reason === 'tools_unsupported' || reason === 'tool_unsupported' ||
      (reason === 'unsupported_parameter' && (param === 'tools' || param === 'tool_choice')))) kind = 'tool_unsupported';
  const prefix = status === 200 ? '接口返回错误' : 'HTTP ' + status;
  return new LlmError(kind, prefix + ': ' + sanitizeErrorText(typeof message === 'string' ? message : raw, apiKey), status);
}

export function normalizeEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v\d+$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

export function normalizeModelsEndpoint(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/\/models$/i.test(clean)) return clean;
  if (/\/chat\/completions$/i.test(clean)) {
    return clean.replace(/\/chat\/completions$/i, '/models');
  }
  if (/\/v\d+$/i.test(clean)) return `${clean}/models`;
  return `${clean}/v1/models`;
}

function sanitizeErrorText(text: string, apiKey?: string, maxLen = 240): string {
  let out = String(text ?? '').trim().replace(/\s+/g, ' ');
  const key = apiKey?.trim();
  if (key && key.length >= 6) {
    if (out.includes(key)) out = out.split(key).join('***');
    const encoded = encodeURIComponent(key);
    if (encoded !== key && out.includes(encoded)) {
      out = out.split(encoded).join('***');
    }
  }
  out = out.replace(/(Bearer\s+|sk-|AIza)[A-Za-z0-9._-]{8,}/gi, '$1***');
  return out.length > maxLen ? '错误详情过长，已省略' : out;
}

function extractMessageContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .filter(Boolean)
      .join('');
  }
  return '';
}

export async function fetchModelList(
  config: { baseUrl: string; apiKey?: string; timeoutMs?: number },
  fetchFn: typeof fetch = fetch,
): Promise<string[]> {
  const url = normalizeModelsEndpoint(config.baseUrl);
  if (!url) throw new LlmError('config', '接口地址为空');
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort(new Error('拉取模型超时'));
  }, config.timeoutMs ?? 15_000);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        ...(config.apiKey?.trim() ? { Authorization: `Bearer ${config.apiKey.trim()}` } : {}),
      },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw providerError(res.status, text, config.apiKey);
    }
    const data = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const list = Array.isArray(data?.data) ? data.data : [];
    const ids = list
      .map((item) => (typeof item?.id === 'string' ? item.id.trim() : ''))
      .filter(Boolean);
    return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  } catch (err) {
    if (timedOut) throw new LlmError('timeout', '拉取模型超时');
    if (err instanceof LlmError) throw err;
    throw new LlmError('network', sanitizeErrorText(String(err), config.apiKey));
  } finally {
    clearTimeout(timer);
  }
}

/** 归一化提取多厂商前缀缓存命中 token（OpenAI / DeepSeek / Anthropic / Gemini / 代理兼容） */
export function extractTokenUsage(rawUsage: unknown): TokenUsage {
  const u = (rawUsage ?? {}) as Record<string, unknown>;
  const rawInput = Number(u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount ?? 0) || 0;
  const completion =
    Number(u.completion_tokens ?? u.output_tokens ?? u.candidatesTokenCount ?? 0) || 0;
  const promptDetails = (u.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const inputDetails = (u.input_tokens_details ?? {}) as Record<string, unknown>;
  const cached =
    Number(
      promptDetails.cached_tokens ??
        promptDetails.cache_read_input_tokens ??
        inputDetails.cached_tokens ??
        u.prompt_cache_hit_tokens ??
        u.cache_read_input_tokens ??
        u.cache_read_tokens ??
        u.cachedContentTokenCount ??
        u.cached_tokens ??
        0,
    ) || 0;
  const cacheCreation = Number(u.cache_creation_input_tokens ?? 0) || 0;
  // Anthropic 原生 usage 中 input_tokens 不含 cache_read/cache_creation，需补回以防命中率 > 100%
  const isAnthropicNative = u.prompt_tokens === undefined && u.input_tokens !== undefined;
  const prompt = isAnthropicNative ? rawInput + cached + cacheCreation : rawInput;
  return {
    prompt: Math.max(0, Math.round(prompt)),
    completion: Math.max(0, Math.round(completion)),
    cached: Math.max(0, Math.round(cached)),
  };
}

/** 为 Claude 静态前缀及多跳尾精确附加 ephemeral 缓存断点（不改写 role:'tool' 为数组，防 OpenAI 兼容网关 HTTP 400） */
export function formatMessagesForModel(
  model: string,
  messages: LlmMessage[],
  forcePlainString = false,
): Array<Record<string, unknown>> {
  const needsBreakpoints = !forcePlainString && /claude/i.test(model) && messages.length >= 2;
  let lastTailIdx = -1;
  if (needsBreakpoints && messages.length > 2) {
    for (let i = messages.length - 1; i >= 2; i--) {
      if (
        messages[i].role === 'user' &&
        typeof messages[i].content === 'string' &&
        messages[i].content!.length > 0
      ) {
        lastTailIdx = i;
        break;
      }
    }
    if (lastTailIdx < 0) {
      for (let i = messages.length - 1; i >= 2; i--) {
        if (
          messages[i].role === 'assistant' &&
          typeof messages[i].content === 'string' &&
          messages[i].content!.length > 0
        ) {
          lastTailIdx = i;
          break;
        }
      }
    }
  }
  return messages.map((rawMsg, idx) => {
    const { cache_prefix_len: prefixLen, ...msg } = rawMsg;
    if (!needsBreakpoints || typeof msg.content !== 'string') {
      return msg as unknown as Record<string, unknown>;
    }
    if (idx === 0 && msg.role === 'system') {
      return {
        ...msg,
        content: [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }],
      };
    }
    if (idx === 1 && msg.role === 'user') {
      if (typeof prefixLen === 'number' && prefixLen > 0 && prefixLen < msg.content.length) {
        const staticPart = msg.content.slice(0, prefixLen);
        const dynamicPart = msg.content.slice(prefixLen);
        return {
          ...msg,
          content: [
            { type: 'text', text: staticPart, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: dynamicPart },
          ],
        };
      }
      if (typeof prefixLen === 'number' && prefixLen >= msg.content.length) {
        return {
          ...msg,
          content: [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }],
        };
      }
      if (prefixLen === undefined) {
        return {
          ...msg,
          content: [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }],
        };
      }
      return msg as unknown as Record<string, unknown>;
    }
    if (idx === lastTailIdx && msg.content.length > 0) {
      return {
        ...msg,
        content: [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }],
      };
    }
    return msg as unknown as Record<string, unknown>;
  });
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text.trim());
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return null;
}

/** 宽松提取 JSON 对象（先直解防误删合法标签、兼容未闭合思维链与多围栏、防尾部小示例偷家） */
export function extractJsonObject(raw: string): Record<string, unknown> {
  const rawTrimmed = String(raw ?? '').trim();
  const rawDirect = tryParseJsonObject(rawTrimmed);
  if (rawDirect) return rawDirect;

  const stripped = rawTrimmed
    .replace(/<(think|thought|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
    .replace(/^<(think|thought|thinking|reasoning)>[\s\S]*?(?=\{)/i, '')
    .trim();

  const direct = tryParseJsonObject(stripped);
  if (direct) return direct;

  const fences = [...stripped.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  const fenceObjs: Array<{ obj: Record<string, unknown>; len: number; keys: number }> = [];
  for (const f of fences) {
    const hit = tryParseJsonObject(f[1]);
    if (hit) {
      fenceObjs.push({ obj: hit, len: f[1].trim().length, keys: Object.keys(hit).length });
    }
  }
  if (fenceObjs.length > 0) {
    const last = fenceObjs[fenceObjs.length - 1];
    const biggest = fenceObjs.reduce((a, b) => (b.len > a.len ? b : a), fenceObjs[0]);
    if (biggest !== last && biggest.len >= last.len * 3 && biggest.keys >= Math.max(2, last.keys * 2)) {
      return biggest.obj;
    }
    return last.obj;
  }

  const objects: Array<{ obj: Record<string, unknown>; len: number; keys: number }> = [];
  let cursor = 0;
  while (cursor < stripped.length) {
    const start = stripped.indexOf('{', cursor);
    if (start < 0) break;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    let matchedEnd = -1;
    for (let i = start; i < stripped.length; i++) {
      const ch = stripped[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          matchedEnd = i;
          break;
        }
      }
    }
    if (matchedEnd >= 0) {
      const slice = stripped.slice(start, matchedEnd + 1);
      const hit = tryParseJsonObject(slice);
      if (hit) {
        objects.push({ obj: hit, len: slice.length, keys: Object.keys(hit).length });
        cursor = matchedEnd + 1;
        continue;
      }
    }
    cursor = start + 1;
  }
  if (objects.length > 0) {
    const last = objects[objects.length - 1];
    const biggest = objects.reduce((a, b) => (b.len > a.len ? b : a), objects[0]);
    if (biggest !== last && biggest.len >= last.len * 3 && biggest.keys >= Math.max(2, last.keys * 2)) {
      return biggest.obj;
    }
    return last.obj;
  }

  throw new LlmError('invalid_response', '模型输出无法解析为 JSON 对象');
}

const RETRYABLE_HTTP = new Set([408, 429, 500, 502, 503, 504, 520, 522, 524]);

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs >= 0) return Math.min(15_000, Math.round(secs * 1000));
  const dt = Date.parse(headerVal);
  if (Number.isFinite(dt)) return Math.min(15_000, Math.max(200, dt - Date.now()));
  return null;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(aborted());
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(aborted());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 记住拒绝自定义 x-session-id 预检头的严格 CORS 源，首跳自动回退无自定义头重试 */
const corsNoSessionHeaderOrigins = new Set<string>();
/** 按 origin::model 记住不接受 Claude content 数组块断点的网关模型组合，防止单模型 400 误杀整站缓存 */
const plainMessageOriginModels = new Set<string>();
/** 按 origin::model 记住不接受 OpenAI stream_options 的网关，自动降级重发 */
const noStreamOptionsOriginModels = new Set<string>();

function originKeyOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function normalizeToolCalls(rawList: unknown): LlmToolCall[] {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map((item, idx): LlmToolCall | null => {
      if (!item || typeof item !== 'object') return null;
      const tc = item as {
        id?: unknown;
        function?: { name?: unknown; arguments?: unknown };
      };
      const fnName = typeof tc.function?.name === 'string' ? tc.function.name.trim() : '';
      if (!fnName) return null;
      const rawArgs = tc.function?.arguments;
      const argsStr =
        typeof rawArgs === 'string'
          ? rawArgs
          : rawArgs !== undefined && rawArgs !== null
            ? JSON.stringify(rawArgs)
            : '{}';
      const id =
        typeof tc.id === 'string' && tc.id.trim() ? tc.id.trim() : `call_${idx}_${fnName}`;
      return {
        id,
        type: 'function',
        function: { name: fnName, arguments: argsStr },
      };
    })
    .filter((x): x is LlmToolCall => Boolean(x));
}

interface OpenAiPayload {
  error?: { message?: unknown; type?: unknown; code?: unknown; param?: unknown } | string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: unknown;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: unknown;
    };
  }>;
  usage?: unknown;
}

function parseSseAccumulator() {
  let content = '';
  let reasoning = '';
  let finishReason: string | null = null;
  let usage: unknown;
  let sawChoice = false;
  let completed = false;
  let sseError: OpenAiPayload['error'];
  const toolMap = new Map<number, { id: string; name: string; arguments: string }>();
  const indexById = new Map<string, number>();
  let lastIndex = -1;

  const feedLine = (rawLine: string): boolean => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return false;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') {
      completed = true;
      return true;
    }
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      throw new Error('流式响应数据帧 JSON 损坏，已停止解析');
    }
    if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) throw new Error('流式响应数据帧格式无效');
    if (chunk.error) {
      sseError = chunk.error as OpenAiPayload['error'];
      return true;
    }
    if (chunk.usage) usage = chunk.usage;
    const choices = chunk.choices;
    if (!Array.isArray(choices)) {
      if (choices === undefined && chunk.usage) return false;
      throw new Error('流式响应数据帧缺少有效 choices');
    }
    if (choices.length === 0) return false;
    sawChoice = true;
    const c0 = choices[0] as Record<string, unknown>;
    if (!c0 || typeof c0 !== 'object' || Array.isArray(c0)) throw new Error('流式响应数据帧 choice 无效');
    if (typeof c0.finish_reason === 'string' && c0.finish_reason) finishReason = c0.finish_reason;
    const delta = (c0.delta ?? c0.message) as Record<string, unknown> | undefined;
    if (!delta && finishReason) return false;
    if (!delta || typeof delta !== 'object' || Array.isArray(delta)) throw new Error('流式响应数据帧 delta 无效');
    const piece = extractMessageContent(delta.content);
    if (piece) content += piece;
    const rPiece =
      typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : '';
    if (rPiece) reasoning += rPiece;
    if (Array.isArray(delta.tool_calls)) {
      for (const rawTc of delta.tool_calls) {
        if (!rawTc || typeof rawTc !== 'object') continue;
        const tc = rawTc as { index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } };
        const id = typeof tc.id === 'string' ? tc.id.trim() : '';
        const explicit = typeof tc.index === 'number' && Number.isInteger(tc.index) ? tc.index : undefined;
        const idx = (id ? indexById.get(id) : undefined) ?? explicit ??
          (!id && lastIndex >= 0 ? lastIndex : Math.max(-1, ...toolMap.keys()) + 1);
        lastIndex = idx;
        const slot = toolMap.get(idx) ?? { id: '', name: '', arguments: '' };
        if (id) {
          slot.id = id;
          indexById.set(id, idx);
        }
        if (typeof tc.function?.name === 'string' && tc.function.name) {
          if (!slot.name || slot.name !== tc.function.name) slot.name += tc.function.name;
        }
        if (typeof tc.function?.arguments === 'string') slot.arguments += tc.function.arguments;
        toolMap.set(idx, slot);
      }
    }
    return false;
  };

  const toPayload = (): OpenAiPayload => {
    if (sseError) return { error: sseError };
    if (!completed && !finishReason) throw new Error('流式响应中途结束，未收到完成标记');
    if (!sawChoice && !content && !reasoning && toolMap.size === 0) return { choices: [] };
    const toolCalls = [...toolMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([idx, s]) => ({
        id: s.id || `call_${idx}`,
        type: 'function' as const,
        function: { name: s.name, arguments: s.arguments },
      }));
    return {
      choices: [
        {
          finish_reason: finishReason,
          message: {
            content,
            ...(reasoning ? { reasoning_content: reasoning } : {}),
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          },
        },
      ],
      usage,
    };
  };

  return { feedLine, toPayload };
}

async function readOpenAiResponsePayload(res: Response): Promise<OpenAiPayload> {
  const ct = (res.headers?.get?.('content-type') ?? '').toLowerCase();
  if (ct.includes('text/event-stream') && res.body) {
    const acc = parseSseAccumulator();
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? '';
        if (lines.some(acc.feedLine)) return acc.toPayload();
      }
      buf += decoder.decode();
      if (buf) acc.feedLine(buf);
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    return acc.toPayload();
  }
  if (typeof res.text !== 'function') return (await res.json()) as OpenAiPayload;
  const text = await res.text();
  if (ct.includes('text/event-stream') || text.trimStart().startsWith('data:')) {
    const acc = parseSseAccumulator();
    text.split(/\r?\n/).some(acc.feedLine);
    return acc.toPayload();
  }
  return JSON.parse(text) as OpenAiPayload;
}

export function createOpenAiCaller(config: LlmConfig, fetchFn: typeof fetch = fetch): LlmCaller {
  return async req => {
    const url = normalizeEndpoint(config.baseUrl);
    if (!url || !config.model.trim()) {
      throw new LlmError('config', '接口地址或模型名为空');
    }
    const originKey = originKeyOf(url);
    const originModelKey = `${originKey}::${config.model.trim().toLowerCase()}`;
    let httpRetries = 0;
    let corsFallbackUsed = false;
    let plainFallbackUsed = false;
    let streamOptionsFallbackUsed = false;
    let lastError: unknown;

    for (let step = 0; step < 5; step++) {
      if (req.signal?.aborted) throw aborted();
      const attemptStartedAt = Date.now();
      const ctrl = new AbortController();
      const timeoutMs = config.timeoutMs ?? 300_000;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ctrl.abort(new Error('请求超时'));
      }, timeoutMs);
      const onOuterAbort = () => ctrl.abort(req.signal?.reason);
      if (req.signal) {
        req.signal.addEventListener('abort', onOuterAbort, { once: true });
      }

      const sendSessionHeader =
        Boolean(req.cacheKey?.trim()) && !corsNoSessionHeaderOrigins.has(originKey);
      const usePlainStrings = plainMessageOriginModels.has(originModelKey);
      const usedBreakpoints = !usePlainStrings && /claude/i.test(config.model) && req.messages.length >= 2;
      const sendStreamOptions = !noStreamOptionsOriginModels.has(originModelKey);

      let receivedResponse = false;
      try {
        const body: Record<string, unknown> = {
          model: config.model.trim(),
          messages: formatMessagesForModel(config.model, req.messages, usePlainStrings),
          temperature: req.temperature ?? config.temperature ?? 0.3,
          max_tokens: req.maxTokens ?? config.maxTokens ?? 4096,
          stream: true,
          ...(sendStreamOptions ? { stream_options: { include_usage: true } } : {}),
        };
        if (req.tools?.length) {
          body.tools = [...req.tools].sort((a, b) => a.function.name.localeCompare(b.function.name));
          body.tool_choice = req.tool_choice ?? 'auto';
        }
        const res = await fetchFn(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(config.apiKey.trim() ? { Authorization: `Bearer ${config.apiKey.trim()}` } : {}),
            ...(sendSessionHeader ? { 'x-session-id': req.cacheKey!.trim() } : {}),
          },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        receivedResponse = true;
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          const err = providerError(res.status, text, config.apiKey, !!req.tools?.length);
          if (err.kind === 'tool_unsupported') throw err;
          if (
            res.status === 400 &&
            sendStreamOptions &&
            !streamOptionsFallbackUsed &&
            (text.includes('stream_options') || text.includes('include_usage')) &&
            !req.signal?.aborted
          ) {
            streamOptionsFallbackUsed = true;
            noStreamOptionsOriginModels.add(originModelKey);
            continue;
          }
          if (res.status === 400 && usedBreakpoints && !plainFallbackUsed && !req.signal?.aborted &&
              (text.includes('cache_control') || text.includes('ephemeral'))) {
            plainFallbackUsed = true;
            plainMessageOriginModels.add(originModelKey);
            continue;
          }
          if (httpRetries < 2 && RETRYABLE_HTTP.has(res.status) && !req.signal?.aborted) {
            httpRetries++;
            lastError = err;
            const retryAfter = parseRetryAfterMs(res.headers?.get?.('retry-after') ?? null);
            await sleepAbortable(retryAfter ?? 700 * httpRetries, req.signal);
            continue;
          }
          throw err;
        }
        const data = await readOpenAiResponsePayload(res);
        if (data?.error) {
          const raw = typeof data.error === 'string' ? data.error : JSON.stringify(data.error);
          throw providerError(200, raw, config.apiKey, !!req.tools?.length);
        }
        if (!Array.isArray(data?.choices) || data.choices.length === 0) {
          throw new LlmError('invalid_response', '接口返回缺少有效 choices');
        }
        const choice = data.choices[0];
        const msg = choice?.message;
        const toolCalls = normalizeToolCalls(msg?.tool_calls);
        const contentStr = extractMessageContent(msg?.content);
        if (choice?.finish_reason === 'content_filter' && !contentStr.trim() && toolCalls.length === 0) {
          throw new LlmError('invalid_response', '模型输出被安全策略拦截（content_filter），请稍后重试或调整模型');
        }
        if (!req.allowTruncated && choice?.finish_reason === 'length') {
          throw new LlmError('truncated',
            `模型输出达到 max_tokens(${body.max_tokens}) 上限被截断，请在「轨迹与设置」调大最大输出 Token 后重试`,
          );
        }
        const reasoning = msg?.reasoning_content || msg?.reasoning;
        return {
          content: contentStr,
          ...(typeof reasoning === 'string' && reasoning ? { reasoning_content: reasoning } : {}),
          tool_calls: toolCalls,
          usage: extractTokenUsage(data.usage),
          raw: data,
        };
      } catch (err) {
        if (req.signal?.aborted) throw aborted();
        if (timedOut) {
          throw new LlmError('timeout',
            `请求超时（>${Math.round(timeoutMs / 1000)}s），若使用思考模型请在「轨迹与设置」调大超时秒数`,
          );
        }
        if (err instanceof LlmError) throw err;
        if (err instanceof Error && err.name === 'AbortError') throw aborted();
        if (receivedResponse) {
          throw new LlmError('stream_broken', err instanceof TypeError
            ? '响应传输中断，已停止自动重发以免重复扣费' : sanitizeErrorText(String(err), config.apiKey));
        }
        if (err instanceof TypeError) {
          const elapsedMs = Date.now() - attemptStartedAt;
          if (elapsedMs >= 15_000) {
            throw new LlmError('network',
              `连接在第 ${Math.round(elapsedMs / 1000)}s 被中转站或网络中断，已停止自动重发以免重复扣费`,
            );
          }
          if (sendSessionHeader && !corsFallbackUsed) {
            corsFallbackUsed = true;
            corsNoSessionHeaderOrigins.add(originKey);
            lastError = err;
            continue;
          }
          if (httpRetries < 1) {
            httpRetries++;
            await sleepAbortable(700 * httpRetries, req.signal);
            lastError = err;
            continue;
          }
        }
        throw new LlmError('network', sanitizeErrorText(String(err), config.apiKey));
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onOuterAbort);
      }
    }
    if (lastError instanceof LlmError) throw lastError;
    throw new LlmError('network', sanitizeErrorText(String(lastError ?? 'LLM 请求失败'), config.apiKey));
  };
}
