import { GENERATE_INTERCEPTOR_KEY, type CoreChatMessageLike } from '@/host/st-host';

type Entry = Record<string, unknown>;
type Listener = (...args: unknown[]) => unknown;
type Prompt = { value: string; position: number; depth: number; scan?: boolean; role?: number };
type ChatMessage = CoreChatMessageLike & { swipe_id?: number; swipes?: string[] };

export type MockHostOptions = {
  chatId?: string;
  chat?: ChatMessage[];
  name1?: string;
  name2?: string;
  persona?: string;
  variables?: Record<number, { display_data?: unknown; stat_data?: unknown }>;
  worldbooks?: Record<string, Entry[]>;
  chatBook?: string;
  primaryBook?: string;
  additionalBooks?: string[];
  globalBooks?: string[];
  requestHeaders?: Record<string, string>;
  origin?: string;
};

function makeStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
    clear: () => values.clear(),
    key: index => [...values.keys()][index] ?? null,
  };
}

/** 保存描述符，既不触发原来的 getter，也能区分属性不存在与值为 undefined。 */
function installGlobals(values: Record<string, unknown>) {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  function restore() {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    saved.clear();
  }
  try {
    for (const [key, value] of Object.entries(values)) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      saved.set(key, previous);
    }
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}

/** host 是可改动的聊天上下文。用 try/finally 或 Vitest 的 onTestFinished 注册 cleanup。 */
export function installMockSillyTavernHost(options: MockHostOptions = {}) {
  const opts = structuredClone(options);
  const worldbooks = new Map(Object.entries(opts.worldbooks ?? {}));
  const extensionPrompts = new Map<string, Prompt>();
  const events = new Map<string, Set<Listener>>();
  async function emit(event: string, ...args: unknown[]) {
    for (const listener of [...(events.get(event) ?? [])]) await listener(...args);
  }
  const eventSource = {
    on(event: string, listener: Listener) {
      const listeners = events.get(event) ?? new Set<Listener>();
      listeners.add(listener);
      events.set(event, listeners);
    },
    removeListener(event: string, listener: Listener) {
      const listeners = events.get(event);
      listeners?.delete(listener);
      if (!listeners?.size) events.delete(event);
    },
    emit,
  };
  const host = {
    chatId: opts.chatId ?? 'chat',
    chat: opts.chat ?? [],
    name1: opts.name1 ?? '玩家',
    name2: opts.name2 ?? '阿澄',
    powerUserSettings: { persona_description: opts.persona },
    getRequestHeaders: () => ({ ...opts.requestHeaders }),
    setExtensionPrompt(key: string, value: string, position: number, depth: number, scan?: boolean, role?: number) {
      extensionPrompts.set(key, { value, position, depth, scan, role });
    },
    eventSource,
    event_types: {
      CHAT_CHANGED: 'CHAT_CHANGED', GENERATION_STOPPED: 'GENERATION_STOPPED',
      MESSAGE_RECEIVED: 'MESSAGE_RECEIVED', MESSAGE_SWIPED: 'MESSAGE_SWIPED', MESSAGE_DELETED: 'MESSAGE_DELETED',
    },
  };
  const bindings = new Map<string, string>();
  if (opts.chatBook) bindings.set(host.chatId, opts.chatBook);
  const helper = {
    getVariables: ({ message_id }: { message_id: number }) => structuredClone(opts.variables?.[message_id] ?? {}),
    getCurrentCharPrimaryLorebook: () => opts.primaryBook ?? null,
    getCharWorldbookNames: () => ({ primary: opts.primaryBook ?? null, additional: [...(opts.additionalBooks ?? [])] }),
    getGlobalWorldbookNames: () => [...(opts.globalBooks ?? [])],
    getChatWorldbookName: () => bindings.get(host.chatId) ?? null,
    async getOrCreateChatWorldbook(_chat: 'current', name?: string) {
      const book = bindings.get(host.chatId) ?? name ?? 'book-' + host.chatId;
      if (!worldbooks.has(book)) worldbooks.set(book, []);
      bindings.set(host.chatId, book);
      return book;
    },
    async rebindChatWorldbook(_chat: 'current', name: string) {
      if (name) bindings.set(host.chatId, name);
      else bindings.delete(host.chatId);
    },
    getWorldbook: async (name: string) => structuredClone(worldbooks.get(name) ?? []),
    async replaceWorldbook(name: string, entries: Entry[]) {
      worldbooks.set(name, structuredClone(entries));
    },
    deleteWorldbook: async (name: string) => worldbooks.delete(name),
  };
  const restore = installGlobals({
    SillyTavern: { getContext: () => host },
    TavernHelper: helper,
    localStorage: makeStorage(),
    location: new URL(opts.origin ?? 'https://tavern.test'),
    [GENERATE_INTERCEPTOR_KEY]: undefined,
  });
  function cleanup() {
    events.clear();
    restore();
  }
  return { host, worldbooks, extensionPrompts, events, emit, cleanup };
}
