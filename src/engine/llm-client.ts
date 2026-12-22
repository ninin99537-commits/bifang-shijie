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

export type LlmCaller = (req: LlmRequest) => Promise<LlmResponse>;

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

export async function fetchModelList(
  config: { baseUrl: string; apiKey?: string; timeoutMs?: number },
  fetchFn: typeof fetch = fetch,
): Promise<string[]> {
  const url = normalizeModelsEndpoint(config.baseUrl);
  if (!url) throw new Error('接口地址为空');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('拉取模型超时')), config.timeoutMs ?? 15_000);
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
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 180)}`);
    }
    const data = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const list = Array.isArray(data?.data) ? data.data : [];
    const ids = list
      .map((item) => (typeof item?.id === 'string' ? item.id.trim() : ''))
      .filter(Boolean);
    return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  } finally {
    clearTimeout(timer);
  }
}

/** 归一化提取多厂商前缀缓存命中 token（OpenAI / DeepSeek / Anthropic / Gemini / 代理兼容） */
export function extractTokenUsage(rawUsage: unknown): TokenUsage {
  const u = (rawUsage ?? {}) as Record<string, unknown>;
  const prompt = Number(u.prompt_tokens ?? u.input_tokens ?? u.promptTokenCount ?? 0) || 0;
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
  return {
    prompt: Math.max(0, Math.round(prompt)),
    completion: Math.max(0, Math.round(completion)),
    cached: Math.max(0, Math.round(cached)),
  };
}

/** 为 Claude 多轮会话静态前缀（system 与首条 user）附加 ephemeral 缓存断点，其它模型保持纯字符串 */
export function formatMessagesForModel(
  model: string,
  messages: LlmMessage[],
): Array<Record<string, unknown>> {
  const needsBreakpoints = /claude/i.test(model) && messages.length > 2;
  if (!needsBreakpoints) {
    return messages as unknown as Array<Record<string, unknown>>;
  }
  return messages.map((msg, idx) => {
    if (idx <= 1 && (msg.role === 'system' || msg.role === 'user') && typeof msg.content === 'string') {
      return {
        ...msg,
        content: [{ type: 'text', text: msg.content, cache_control: { type: 'ephemeral' } }],
      };
    }
    return msg as unknown as Record<string, unknown>;
  });
}

/** 宽松提取 JSON 对象（兼容 ```json 围栏与前后说明文字） */
export function extractJsonObject(raw: string): Record<string, unknown> {
  const s = String(raw ?? '').trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : s).trim();
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fallback below
  }
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first >= 0 && last > first) {
    const parsed = JSON.parse(candidate.slice(first, last + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  }
  throw new Error('模型输出无法解析为 JSON 对象');
}

export function createOpenAiCaller(config: LlmConfig, fetchFn: typeof fetch = fetch): LlmCaller {
  return async (req: LlmRequest): Promise<LlmResponse> => {
    const url = normalizeEndpoint(config.baseUrl);
    if (!url || !config.model.trim()) {
      throw new Error('接口地址或模型名为空');
    }
    const ctrl = new AbortController();
    const timeoutMs = config.timeoutMs ?? 120_000;
    const timer = setTimeout(() => ctrl.abort(new Error('请求超时')), timeoutMs);
    const onOuterAbort = () => ctrl.abort(req.signal?.reason);
    if (req.signal) {
      if (req.signal.aborted) ctrl.abort(req.signal.reason);
      else req.signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    try {
      const body: Record<string, unknown> = {
        model: config.model.trim(),
        messages: formatMessagesForModel(config.model, req.messages),
        temperature: req.temperature ?? config.temperature ?? 0.3,
        max_tokens: req.maxTokens ?? config.maxTokens ?? 4096,
      };
      if (req.cacheKey?.trim()) {
        const key = req.cacheKey.trim();
        body.prompt_cache_key = key;
        body.user = key;
      }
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
          ...(req.cacheKey?.trim() ? { 'x-session-id': req.cacheKey.trim() } : {}),
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 240)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{
          finish_reason?: string | null;
          message?: {
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: LlmToolCall[];
          };
        }>;
        usage?: unknown;
      };
      const choice = data.choices?.[0];
      const msg = choice?.message;
      const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
      if (choice?.finish_reason === 'length' && toolCalls.length === 0) {
        throw new Error(
          `模型输出达到 max_tokens(${body.max_tokens}) 上限被截断，请在「轨迹与设置」调大最大输出 Token 后重试`,
        );
      }
      return {
        content: typeof msg?.content === 'string' ? msg.content : '',
        ...(typeof msg?.reasoning_content === 'string' && msg.reasoning_content
          ? { reasoning_content: msg.reasoning_content }
          : {}),
        tool_calls: toolCalls,
        usage: extractTokenUsage(data.usage),
        raw: data,
      };
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onOuterAbort);
    }
  };
}
