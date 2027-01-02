import {
  createOpenAiCaller, type LlmCaller, type LlmRequest, type LlmResponse,
} from '@/engine/llm-client';
import { TokenUsageSchema } from '@/storage/schema';

/** 每段是原始 SSE 字节流中的一段文本，允许跨段拆帧，也允许故意省略结束标记。 */
type StreamReply = { sse: readonly string[] };

function eventStream(chunks: readonly string[], init?: ResponseInit) {
  const encoder = new TextEncoder();
  const headers = new Headers(init?.headers);
  headers.set('content-type', 'text/event-stream');
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { ...init, headers });
}

export type LlmTurn = string | Error | StreamReply | { json: unknown }
  | (Pick<LlmResponse, 'tool_calls'> & Partial<LlmResponse>);

/** 可直接注入引擎。caller.requests 保留每次调用时的消息和工具定义，包括失败请求。 */
export function createQueuedLlmCaller(turns: readonly LlmTurn[]) {
  const requests: LlmRequest[] = [];
  const queue = [...turns];
  const caller: LlmCaller = async request => {
    const { signal, ...payload } = request;
    requests.push({ ...structuredClone(payload), ...(signal && { signal }) });
    signal?.throwIfAborted();
    const turn = queue.shift();
    if (turn === undefined) throw new Error('LLM 队列已耗尽，请求 #' + requests.length);
    if (turn instanceof Error) throw turn;
    const usage = TokenUsageSchema.parse({});
    if (typeof turn === 'string') return { content: turn, tool_calls: [], usage };
    if ('json' in turn) return { content: JSON.stringify(turn.json), tool_calls: [], usage };
    if ('sse' in turn) {
      // 交给生产客户端拼接和校验分帧，始终注入内存响应。
      return createOpenAiCaller(
        { baseUrl: 'https://llm.test', model: 'mock', apiKey: '' },
        async () => eventStream(turn.sse),
      )(request);
    }
    return { content: '', usage, ...structuredClone(turn) };
  };
  return Object.assign(caller, { requests });
}

export type CapturedRequest = {
  url: string;
  method: string;
  headers: Headers;
  text: string;
  /** JSON 解析结果，非 JSON 时保留原文。 */
  body: unknown;
  signal?: AbortSignal;
};

type Reply = Error | Response | (ResponseInit & (StreamReply | { json: unknown } | { text: string | null }));
export type MockRoute = {
  url: string | RegExp;
  method?: string;
  reply: Reply | ((request: CapturedRequest) => Reply | Promise<Reply>);
};

function decodeBody(text: string): unknown {
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return text; }
}

/** 首条匹配的路由可重复调用。未匹配也记录请求，绝不回退到真实网络。 */
export function createMockFetch(routes: readonly MockRoute[]) {
  const requests: CapturedRequest[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const original = input instanceof Request ? input : undefined;
    const request: CapturedRequest = {
      url: original?.url ?? String(input),
      method: (init?.method ?? original?.method ?? 'GET').toUpperCase(),
      headers: new Headers(init?.headers ?? original?.headers),
      signal: init?.signal ?? original?.signal,
      text: '', body: undefined,
    };
    requests.push(request);
    request.signal?.throwIfAborted();
    if (init?.body != null) {
      request.text = typeof init.body === 'string' ? init.body : await new Response(init.body).text();
    } else if (original?.body) {
      request.text = await original.clone().text();
    }
    request.body = decodeBody(request.text);
    const route = routes.find(({ method, url }) =>
      (!method || method.toUpperCase() === request.method) &&
      (typeof url === 'string' ? url === request.url : request.url.search(url) !== -1));
    if (!route) throw new Error('未匹配模拟请求 ' + request.method + ' ' + request.url);
    const reply = typeof route.reply === 'function' ? await route.reply(request) : route.reply;
    request.signal?.throwIfAborted();
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply.clone();
    if ('sse' in reply) return eventStream(reply.sse, reply);
    if ('json' in reply) return Response.json(reply.json, reply);
    return new Response(reply.text, reply);
  };
  return Object.assign(fetchFn, { requests });
}
