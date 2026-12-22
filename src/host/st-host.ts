import type { LlmConfig } from '@/engine/llm-client';
import type { MemoryRuntimeConfig } from '@/memory/hybrid-retriever';
import type { WorldbookEntrySpec } from '@/projection/worldbook';

const CONFIG_KEY = 'elsewhere_world_llm_config_v1';
const MEMORY_CFG_KEY = 'elsewhere_world_memory_config_v1';
const WORLDBOOK_TAG = 'elsewhere_world_entry';

export interface HostChatContext {
  chatId: string;
  title: string;
  messages: Array<{
    floor: number;
    isUser: boolean;
    swipeId: number;
    text: string;
  }>;
}

export interface HostEvents {
  onMessageReceived?: (floor: number) => void;
  onMessageDeleted?: (maxFloor: number) => void;
  onMessageSwiped?: (floor: number, swipeId: number) => void;
  onMessageEdited?: (floor: number, newText: string) => void;
  onChatChanged?: (chatId: string) => void;
}

interface SillyTavernGlobal {
  getContext?: () => {
    chatId?: string;
    name2?: string;
    chat?: Array<{
      is_user?: boolean;
      mes?: string;
      swipe_id?: number;
      swipes?: string[];
    }>;
    eventSource?: { on: (event: string, fn: (...args: unknown[]) => void) => void };
    event_types?: Record<string, string>;
  };
}

interface TavernHelperGlobal {
  getCurrentCharPrimaryLorebook?: () => string | null;
  getCharWorldbookNames?: (charName: 'current') => { primary: string | null; additional: string[] };
  getChatWorldbookName?: (chatName: 'current') => string | null;
  getOrCreateChatWorldbook?: (chatName: 'current', worldbookName?: string) => Promise<string>;
  getWorldbook?: (name: string) => Promise<Array<Record<string, unknown>>>;
  replaceWorldbook?: (name: string, entries: Array<Record<string, unknown>>) => Promise<void>;
}

function getSt(): SillyTavernGlobal | undefined {
  return (globalThis as unknown as { SillyTavern?: SillyTavernGlobal }).SillyTavern;
}

function getTh(): TavernHelperGlobal | undefined {
  return (globalThis as unknown as { TavernHelper?: TavernHelperGlobal }).TavernHelper;
}

export function loadLlmConfig(): LlmConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LlmConfig>;
      return {
        baseUrl: String(parsed.baseUrl ?? ''),
        apiKey: String(parsed.apiKey ?? ''),
        model: String(parsed.model ?? ''),
        temperature: typeof parsed.temperature === 'number' ? parsed.temperature : 0.3,
        maxTokens: typeof parsed.maxTokens === 'number' ? parsed.maxTokens : 4096,
      };
    }
  } catch {
    // ignore corrupted config
  }
  return { baseUrl: '', apiKey: '', model: '', temperature: 0.3, maxTokens: 4096 };
}

export function saveLlmConfig(cfg: LlmConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage quota errors
  }
}

export function loadMemoryConfig(): MemoryRuntimeConfig {
  try {
    const raw = localStorage.getItem(MEMORY_CFG_KEY);
    if (raw) return JSON.parse(raw) as MemoryRuntimeConfig;
  } catch {
    // ignore corrupted config
  }
  return {};
}

export function saveMemoryConfig(cfg: MemoryRuntimeConfig): void {
  try {
    localStorage.setItem(MEMORY_CFG_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage quota errors
  }
}

export function readCurrentChatContext(): HostChatContext | null {
  const ctx = getSt()?.getContext?.();
  if (!ctx?.chatId || !Array.isArray(ctx.chat)) return null;
  return {
    chatId: ctx.chatId,
    title: ctx.name2 || ctx.chatId,
    messages: ctx.chat.map((m, idx) => ({
      floor: idx,
      isUser: Boolean(m.is_user),
      swipeId: Number(m.swipe_id ?? 0),
      text: String(m.mes ?? ''),
    })),
  };
}

export function fillChatInput(text: string): boolean {
  const el = document.querySelector<HTMLTextAreaElement>('#send_textarea');
  if (!el) return false;
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  return true;
}

/** 将世界书投影写入聊天世界书（优先）或角色卡主世界书；仅替换本扩展专属标记条目 */
export async function syncWorldbookEntries(entries: WorldbookEntrySpec[]): Promise<boolean> {
  const th = getTh();
  if (!th?.getWorldbook || !th?.replaceWorldbook) return false;
  let bookName = th.getChatWorldbookName?.('current') ?? null;
  if (!bookName && entries.length > 0 && th.getOrCreateChatWorldbook) {
    bookName = await th.getOrCreateChatWorldbook('current');
  }
  if (!bookName) {
    bookName =
      th.getCharWorldbookNames?.('current')?.primary ??
      th.getCurrentCharPrimaryLorebook?.() ??
      null;
  }
  if (!bookName) return false;

  const existing = await th.getWorldbook(bookName);
  const kept = existing.filter((e) => {
    const extra = e.extra as Record<string, unknown> | undefined;
    return !(extra && extra[WORLDBOOK_TAG] === true);
  });

  const mapped = entries.map((spec, idx) => ({
    name: spec.comment,
    enabled: true,
    strategy: spec.constant
      ? { type: 'constant', keys: [] }
      : { type: 'selective', keys: spec.keys },
    position: { type: 'after_character_definition', order: 900 + idx },
    content: spec.content,
    recursion: { prevent_incoming: true, prevent_outgoing: true, delay_until: null },
    extra: { [WORLDBOOK_TAG]: true, role: spec.role, specId: spec.id },
  }));

  await th.replaceWorldbook(bookName, [...kept, ...mapped]);
  return true;
}

export function subscribeHostEvents(handlers: HostEvents): void {
  const ctx = getSt()?.getContext?.();
  const bus = ctx?.eventSource;
  const types = ctx?.event_types;
  if (!bus || !types) return;

  // 切聊/进聊天时的加载静音窗，避免 ST 载入旧楼层或渲染开场白时误发自动推演
  const CHAT_LOAD_MUTE_MS = 1500;
  let chatLoadedAt = 0;

  if (types.MESSAGE_RECEIVED && handlers.onMessageReceived) {
    bus.on(types.MESSAGE_RECEIVED, (id) => {
      const floor = Number(id ?? -1);
      if (floor <= 0) return;
      if (chatLoadedAt > 0 && Date.now() - chatLoadedAt < CHAT_LOAD_MUTE_MS) return;
      handlers.onMessageReceived?.(floor);
    });
  }
  if (types.MESSAGE_DELETED && handlers.onMessageDeleted) {
    bus.on(types.MESSAGE_DELETED, () => {
      const c = readCurrentChatContext();
      handlers.onMessageDeleted?.(c ? Math.max(-1, c.messages.length - 1) : -1);
    });
  }
  if (types.MESSAGE_SWIPED && handlers.onMessageSwiped) {
    bus.on(types.MESSAGE_SWIPED, (floor) => {
      const c = readCurrentChatContext();
      const idx = Number(floor ?? 0);
      const msg = c?.messages.find((m) => m.floor === idx);
      handlers.onMessageSwiped?.(idx, msg?.swipeId ?? 0);
    });
  }
  if (types.MESSAGE_EDITED && handlers.onMessageEdited) {
    bus.on(types.MESSAGE_EDITED, (floor) => {
      const c = readCurrentChatContext();
      const idx = Number(floor ?? 0);
      const msg = c?.messages.find((m) => m.floor === idx);
      if (msg) handlers.onMessageEdited?.(idx, msg.text);
    });
  }
  if (types.CHAT_CHANGED) {
    bus.on(types.CHAT_CHANGED, () => {
      chatLoadedAt = Date.now();
      const c = readCurrentChatContext();
      if (c) handlers.onChatChanged?.(c.chatId);
    });
  }
}
