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
  signal?: AbortSignal;
}

export interface LlmResponse {
  content: string;
  reasoning_content?: string;
  tool_calls: LlmToolCall[];
  usage: TokenUsage;
  raw?: unknown;
}

export type LlmCaller = ((req: LlmRequest) => Promise<LlmResponse>) & {
  /** 是否支持原生 OpenAI function tools；宿主 generateRaw 适配器置为 false 以启用纯文本 JSON 契约 */
  supportsTools?: boolean;
};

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

function sanitizeErrorText(text: string, apiKey?: string, maxLen = 220): string {
  let out = String(text ?? '').trim().replace(/\s+/g, ' ');
  const key = apiKey?.trim();
  if (key && key.length >= 6 && out.includes(key)) {
    out = out.split(key).join('***');
  }
  return out.length > maxLen ? `${out.slice(0, maxLen)}…` : out;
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
  if (!url) throw new Error('接口地址为空');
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
      throw new Error(`HTTP ${res.status}: ${sanitizeErrorText(text, config.apiKey, 180)}`);
    }
    const data = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const list = Array.isArray(data?.data) ? data.data : [];
    const ids = list
      .map((item) => (typeof item?.id === 'string' ? item.id.trim() : ''))
      .filter(Boolean);
    return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  } catch (err) {
    if (timedOut) throw new Error('拉取模型超时');
    if (err instanceof Error) {
      throw new Error(sanitizeErrorText(err.message, config.apiKey, 240));
    }
    throw err;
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

/** 为 Claude 静态前缀及多跳 user 尾精确附加 ephemeral 缓存断点（不改写 role:'tool' 为数组，防 OpenAI 兼容网关 HTTP 400） */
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

/** 宽松提取 JSON 对象（剥离思维链、兼容多围栏与前后说明文字，优先取尾部最终对象） */
export function extractJsonObject(raw: string): Record<string, unknown> {
  const stripped = String(raw ?? '')
    .replace(/<(think|thought|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
    .trim();

  // 1. 优先尝试直接解析全文
  const direct = tryParseJsonObject(stripped);
  if (direct) return direct;

  // 2. 尝试所有 ```json / ``` 代码围栏（从后往前，防思考前言里的示例块抢占）
  const fences = [...stripped.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = fences.length - 1; i >= 0; i--) {
    const hit = tryParseJsonObject(fences[i][1]);
    if (hit) return hit;
  }

  // 3. 括号平衡扫描提取所有顶层合法 JSON 对象并优先返回最后一个（避免前言示例小对象抢占正文）
  const objects: Record<string, unknown>[] = [];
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
      const hit = tryParseJsonObject(stripped.slice(start, matchedEnd + 1));
      if (hit) {
        objects.push(hit);
        cursor = matchedEnd + 1;
        continue;
      }
    }
    cursor = start + 1;
  }
  if (objects.length > 0) {
    return objects[objects.length - 1];
  }

  throw new Error('模型输出无法解析为 JSON 对象');
}

const RETRYABLE_HTTP = new Set([429, 502, 503, 504]);

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('已中断', 'AbortError'));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new DOMException('已中断', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 记住拒绝自定义 x-session-id 预检头的严格 CORS 源，首跳自动回退无自定义头重试 */
const corsNoSessionHeaderOrigins = new Set<string>();
/** 记住不接受 Claude content 数组块断点的网关源，首跳 HTTP 400 自动回退纯字符串 */
const plainMessageOrigins = new Set<string>();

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

export function createOpenAiCaller(config: LlmConfig, fetchFn: typeof fetch = fetch): LlmCaller {
  const caller: LlmCaller = async (req: LlmRequest): Promise<LlmResponse> => {
    const url = normalizeEndpoint(config.baseUrl);
    if (!url || !config.model.trim()) {
      throw new Error('接口地址或模型名为空');
    }
    const originKey = originKeyOf(url);
    const maxAttempts = 2;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');
      const ctrl = new AbortController();
      const timeoutMs = config.timeoutMs ?? 120_000;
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
      const usePlainStrings = plainMessageOrigins.has(originKey);
      const usedBreakpoints = !usePlainStrings && /claude/i.test(config.model) && req.messages.length >= 2;

      try {
        const body: Record<string, unknown> = {
          model: config.model.trim(),
          messages: formatMessagesForModel(config.model, req.messages, usePlainStrings),
          temperature: req.temperature ?? config.temperature ?? 0.3,
          max_tokens: req.maxTokens ?? config.maxTokens ?? 4096,
        };
        if (req.tools?.length) {
          // 按工具名确定性排序，避免列表顺序抖动破坏前缀缓存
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
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          // 若网关拒绝 Claude 数组 content 缓存断点返回 HTTP 400，记下该源并立即降级纯字符串重试一次
          if (res.status === 400 && usedBreakpoints && attempt < maxAttempts && !req.signal?.aborted) {
            plainMessageOrigins.add(originKey);
            continue;
          }
          const err = new Error(`HTTP ${res.status}: ${sanitizeErrorText(text, config.apiKey, 240)}`);
          if (attempt < maxAttempts && RETRYABLE_HTTP.has(res.status) && !req.signal?.aborted) {
            lastError = err;
            await sleepAbortable(600 * attempt, req.signal);
            continue;
          }
          throw err;
        }
        const data = (await res.json()) as {
          error?: { message?: unknown; type?: unknown } | string;
          choices?: Array<{
            finish_reason?: string | null;
            message?: {
              content?: unknown;
              reasoning_content?: string | null;
              tool_calls?: unknown;
            };
          }>;
          usage?: unknown;
        };
        // 拦截中转站 HTTP 200 + { error: ... } 或缺失 choices 的隐式失败，避免伪装成空输出
        if (data?.error) {
          const rawMsg =
            typeof data.error === 'string'
              ? data.error
              : typeof data.error.message === 'string'
                ? data.error.message
                : JSON.stringify(data.error);
          throw new Error(`接口返回错误: ${sanitizeErrorText(rawMsg, config.apiKey, 240)}`);
        }
        if (!Array.isArray(data?.choices) || data.choices.length === 0) {
          throw new Error('接口返回缺少有效 choices');
        }
        const choice = data.choices[0];
        const msg = choice?.message;
        const toolCalls = normalizeToolCalls(msg?.tool_calls);
        const hasBrokenToolArgs = toolCalls.some((tc) => {
          try {
            JSON.parse(tc.function.arguments || '{}');
            return false;
          } catch {
            return true;
          }
        });
        if (choice?.finish_reason === 'length' && (toolCalls.length === 0 || hasBrokenToolArgs)) {
          throw new Error(
            `模型输出达到 max_tokens(${body.max_tokens}) 上限被截断，请在「轨迹与设置」调大最大输出 Token 后重试`,
          );
        }
        return {
          content: extractMessageContent(msg?.content),
          ...(typeof msg?.reasoning_content === 'string' && msg.reasoning_content
            ? { reasoning_content: msg.reasoning_content }
            : {}),
          tool_calls: toolCalls,
          usage: extractTokenUsage(data.usage),
          raw: data,
        };
      } catch (err) {
        // 明确区分超时与用户手动中断：超时抛普通 Error 供 Stage 2 降级保底，绝不伪装 AbortError 触发回滚
        if (timedOut && !req.signal?.aborted) {
          throw new Error(`请求超时（>${Math.round(timeoutMs / 1000)}s）`);
        }
        if (req.signal?.aborted) {
          throw new DOMException('已中断', 'AbortError');
        }
        if (err instanceof TypeError && attempt < maxAttempts) {
          // 若带了自定义 x-session-id 触发严格 CORS 预检失败，立刻拉黑该源自定义头并重试
          if (sendSessionHeader) {
            corsNoSessionHeaderOrigins.add(originKey);
          } else {
            await sleepAbortable(600 * attempt, req.signal);
          }
          lastError = err;
          continue;
        }
        if (err instanceof Error) {
          throw new Error(sanitizeErrorText(err.message, config.apiKey, 240));
        }
        throw err;
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onOuterAbort);
      }
    }
    throw lastError instanceof Error
      ? new Error(sanitizeErrorText(lastError.message, config.apiKey, 240))
      : new Error('LLM 请求失败');
  };
  caller.supportsTools = true;
  return caller;
}
