import { renderMemoryPrompt, type WorldbookEntrySpec } from '@/projection/worldbook';
import {
  GlobalSettingsSchema,
  type BootstrapLoreCandidate,
  type BootstrapLoreCatalog,
  type BootstrapLoreSourceKind,
  type GlobalSettings,
  type LlmConfig,
  type MemoryRuntimeConfig,
  type WorldbookTarget,
} from '@/storage/schema';

const SETTINGS_V2_KEY = 'elsewhere_world_settings_v2';
const LEGACY_CONFIG_KEY = 'elsewhere_world_llm_config_v1';
const LEGACY_MEMORY_CFG_KEY = 'elsewhere_world_memory_config_v1';
const WORLDBOOK_TAG = 'elsewhere_world_entry';
const MEMORY_PROMPT_KEY = 'elsewhere_world_context';

let lastCharPrimaryBook: string | null = null;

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

export interface WorldLoreEntry {
  name: string;
  content: string;
  keys: string[];
  constant: boolean;
}

export interface WorldLoreSource {
  charName: string;
  description: string;
  scenario: string;
  openingText: string;
  entries: WorldLoreEntry[];
}

export interface HostEvents {
  onMessageReceived?: (floor: number) => void;
  onMessageDeleted?: (maxFloor: number) => void;
  onMessageSwiped?: (floor: number, swipeId: number) => void;
  onMessageEdited?: (floor: number, newText: string) => void;
  onBeforeGenerate?: () => void;
  onChatChanged?: (chatId: string) => void;
}

interface SillyTavernGlobal {
  getContext?: () => {
    chatId?: string;
    name2?: string;
    characterId?: string | number;
    characters?: Record<
      string | number,
      {
        name?: string;
        description?: string;
        scenario?: string;
      }
    >;
    chat?: Array<{
      is_user?: boolean;
      mes?: string;
      swipe_id?: number;
      swipes?: string[];
    }>;
    eventSource?: {
      on: (event: string, fn: (...args: unknown[]) => void) => void;
      removeListener?: (event: string, fn: (...args: unknown[]) => void) => void;
    };
    event_types?: Record<string, string>;
    setExtensionPrompt?: (
      key: string,
      value: string,
      position: number,
      depth: number,
      scan?: boolean,
      role?: number,
    ) => void;
  };
}

interface TavernHelperGlobal {
  getCurrentCharPrimaryLorebook?: () => string | null;
  getCharWorldbookNames?: (charName: 'current') => { primary: string | null; additional: string[] };
  getChatWorldbookName?: (chatName: 'current') => string | null;
  getGlobalWorldbookNames?: () => string[];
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

export function loadGlobalSettings(): GlobalSettings {
  try {
    const rawV2 = localStorage.getItem(SETTINGS_V2_KEY);
    if (rawV2) {
      return GlobalSettingsSchema.parse(JSON.parse(rawV2));
    }
  } catch {
    // fallback to legacy keys
  }
  let llm: Partial<LlmConfig> = {};
  let memory: MemoryRuntimeConfig = {};
  try {
    const rawLlm = localStorage.getItem(LEGACY_CONFIG_KEY);
    if (rawLlm) llm = JSON.parse(rawLlm) as Partial<LlmConfig>;
  } catch {
    // ignore corrupted legacy config
  }
  try {
    const rawMem = localStorage.getItem(LEGACY_MEMORY_CFG_KEY);
    if (rawMem) memory = JSON.parse(rawMem) as MemoryRuntimeConfig;
  } catch {
    // ignore corrupted legacy memory config
  }
  const migrated = GlobalSettingsSchema.parse({
    llm: {
      baseUrl: String(llm.baseUrl ?? ''),
      apiKey: String(llm.apiKey ?? ''),
      model: String(llm.model ?? ''),
      temperature: typeof llm.temperature === 'number' ? llm.temperature : 0.3,
      maxTokens: typeof llm.maxTokens === 'number' ? llm.maxTokens : 4096,
      ...(typeof llm.timeoutMs === 'number' ? { timeoutMs: llm.timeoutMs } : {}),
    },
    memory,
  });
  saveGlobalSettings(migrated);
  return migrated;
}

export function saveGlobalSettings(settings: GlobalSettings): void {
  try {
    localStorage.setItem(SETTINGS_V2_KEY, JSON.stringify(GlobalSettingsSchema.parse(settings)));
  } catch {
    // ignore storage quota errors
  }
}

export function loadLlmConfig(): LlmConfig {
  return { ...loadGlobalSettings().llm };
}

export function saveLlmConfig(cfg: LlmConfig): void {
  const cur = loadGlobalSettings();
  saveGlobalSettings({
    ...cur,
    llm: {
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      temperature: cfg.temperature ?? 0.3,
      maxTokens: cfg.maxTokens ?? 4096,
      ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
    },
  });
}

export function loadMemoryConfig(): MemoryRuntimeConfig {
  return { ...loadGlobalSettings().memory };
}

export function saveMemoryConfig(cfg: MemoryRuntimeConfig): void {
  const cur = loadGlobalSettings();
  saveGlobalSettings({
    ...cur,
    memory: cfg,
  });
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

function isPluginGeneratedEntry(item: Record<string, unknown>, name: string): boolean {
  const extra = item.extra as Record<string, unknown> | undefined;
  if (extra && extra[WORLDBOOK_TAG] === true) return true;
  const normalized = name.replace(/^ACU-\[[^\]]+\]-/, '').trim();
  if (normalized.startsWith('外部导入-')) return false;
  return (
    normalized.startsWith('TavernDB-ACU-') ||
    normalized.startsWith('【彼方世界】')
  );
}

function buildEntryPreview(content: string): { hasScript: boolean; plainLen: number; preview: string } {
  const hasScript = /<%[\s\S]*?%>|\{\{\s*(?:setvar|getvar|addvar|incvar)\b/i.test(content);
  const stripped = content
    .replace(/<%[\s\S]*?%>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    hasScript,
    plainLen: stripped.length,
    preview: stripped.slice(0, 80),
  };
}

/**
 * 无偏见读取当前角色卡设定与全部来源世界书条目目录（不硬编码黑名单、绝不截断原文）：
 * - 覆盖角色主世界书、角色附加世界书、聊天世界书、全局启用世界书；
 * - 仅跳过空内容与插件自生成条目；停用条目与全局世界书条目一并列出（默认不勾选，允许用户手动勾回）；
 * - 保留完整原文 `content` 供后续无损建档。
 */
export async function readWorldLoreCatalog(): Promise<BootstrapLoreCatalog | null> {
  const ctx = getSt()?.getContext?.();
  if (!ctx?.chatId) return null;

  const charObj =
    ctx.characterId !== undefined && ctx.characters ? ctx.characters[ctx.characterId] : undefined;
  const charName = String(charObj?.name ?? ctx.name2 ?? '').trim();
  const charKey = charName || String(ctx.characterId ?? ctx.chatId);
  const description = String(charObj?.description ?? '').trim();
  const scenario = String(charObj?.scenario ?? '').trim();
  const firstMsg = Array.isArray(ctx.chat) ? ctx.chat[0] : undefined;
  const openingText = firstMsg && !firstMsg.is_user ? String(firstMsg.mes ?? '').trim() : '';

  const entries: BootstrapLoreCandidate[] = [];
  const th = getTh();
  if (th?.getWorldbook) {
    const books: Array<{ name: string; sourceKind: BootstrapLoreSourceKind }> = [];
    const seenBooks = new Set<string>();
    const addBook = (name: string | null | undefined, sourceKind: BootstrapLoreSourceKind) => {
      const clean = String(name ?? '').trim();
      if (!clean || seenBooks.has(clean)) return;
      seenBooks.add(clean);
      books.push({ name: clean, sourceKind });
    };

    const bound = th.getCharWorldbookNames?.('current');
    addBook(bound?.primary ?? th.getCurrentCharPrimaryLorebook?.(), 'char_primary');
    for (const extra of bound?.additional ?? []) {
      addBook(extra, 'char_additional');
    }
    addBook(th.getChatWorldbookName?.('current'), 'chat');
    for (const globalBook of th.getGlobalWorldbookNames?.() ?? []) {
      addBook(globalBook, 'global');
    }

    for (const book of books) {
      try {
        const rawList = await th.getWorldbook(book.name);
        for (let idx = 0; idx < rawList.length; idx++) {
          const item = rawList[idx];
          if (!item || typeof item !== 'object') continue;
          const name = String(item.name ?? item.comment ?? '').trim() || `未命名条目 #${idx + 1}`;
          const content = String(item.content ?? '').trim();
          if (!content) continue;
          if (isPluginGeneratedEntry(item, name)) continue;

          const uid = String(item.uid ?? idx);
          const enabled = item.enabled !== false;
          const strategy = item.strategy as { type?: string; keys?: unknown[] } | undefined;
          const keys = Array.isArray(strategy?.keys)
            ? strategy.keys.map((k) => String(k ?? '').trim()).filter(Boolean)
            : [];
          const { hasScript, plainLen, preview } = buildEntryPreview(content);
          const isPureScript = hasScript && plainLen < 20;
          const defaultSelected = book.sourceKind !== 'global' && enabled && !isPureScript;

          entries.push({
            entry_key: `${book.name}::${uid}`,
            book_name: book.name,
            source_kind: book.sourceKind,
            uid,
            name,
            content,
            keys,
            constant: strategy?.type === 'constant',
            enabled,
            has_script: hasScript,
            char_count: content.length,
            preview,
            default_selected: defaultSelected,
          });
        }
      } catch {
        // 单本世界书读取失败不影响其它书
      }
    }
  }

  return {
    char_key: charKey,
    char_name: charName,
    description,
    scenario,
    opening_text: openingText,
    entries,
  };
}

/** 将目录与用户/AI勾选的 entry_key 集合转为无截断建档输入 */
export function buildWorldLoreSourceFromCatalog(
  catalog: BootstrapLoreCatalog,
  selectedKeys?: ReadonlySet<string>,
): WorldLoreSource {
  const picked = catalog.entries.filter((e) =>
    selectedKeys ? selectedKeys.has(e.entry_key) : e.default_selected,
  );
  return {
    charName: catalog.char_name,
    description: catalog.description,
    scenario: catalog.scenario,
    openingText: catalog.opening_text,
    entries: picked.map((e) => ({
      name: e.name,
      content: e.content,
      keys: e.keys,
      constant: e.constant,
    })),
  };
}

/**
 * 读取当前角色卡设定与绑定的原生世界书条目（供首次世界冷启动使用）：
 * - 若传入 selectedKeys 则严格按勾选读取，否则按 default_selected 读取；
 * - 严格保留每条完整原文，绝不做字符截断。
 */
export async function readWorldLoreSource(
  selectedKeys?: ReadonlySet<string>,
): Promise<WorldLoreSource | null> {
  const catalog = await readWorldLoreCatalog();
  if (!catalog) return null;
  return buildWorldLoreSourceFromCatalog(catalog, selectedKeys);
}

export function fillChatInput(text: string): boolean {
  const el = document.querySelector<HTMLTextAreaElement>('#send_textarea');
  if (!el) return false;
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  return true;
}

/** 写入或清空 SillyTavern 原生内存提示词（零世界书文件污染） */
export function syncMemoryPrompt(text: string): boolean {
  const ctx = getSt()?.getContext?.();
  if (typeof ctx?.setExtensionPrompt !== 'function') return false;
  // position=0 (IN_PROMPT), depth=0, scan=false (防递归), role=0 (SYSTEM)
  ctx.setExtensionPrompt(MEMORY_PROMPT_KEY, text, 0, 0, false, 0);
  return true;
}

async function clearTaggedEntriesInBook(
  th: TavernHelperGlobal,
  bookName: string,
): Promise<void> {
  if (!th.getWorldbook || !th.replaceWorldbook) return;
  const existing = await th.getWorldbook(bookName);
  const kept = existing.filter((e) => {
    const extra = e.extra as Record<string, unknown> | undefined;
    return !(extra && extra[WORLDBOOK_TAG] === true);
  });
  if (kept.length !== existing.length) {
    await th.replaceWorldbook(bookName, kept);
  }
}

/** 将世界书投影写入指定目标世界书；仅替换本扩展专属标记条目；entries 为空时只清理不新建 */
export async function syncWorldbookEntries(
  entries: WorldbookEntrySpec[],
  target: WorldbookTarget = 'chat',
): Promise<boolean> {
  if (target === 'off' || target === 'memory') return false;
  const th = getTh();
  if (!th?.getWorldbook || !th?.replaceWorldbook) return false;

  let bookName: string | null = null;
  if (target === 'char_primary') {
    bookName =
      th.getCharWorldbookNames?.('current')?.primary ??
      th.getCurrentCharPrimaryLorebook?.() ??
      null;
    // 切换角色卡时，主动清理上一张卡主世界书中本扩展留下的条目
    if (lastCharPrimaryBook && lastCharPrimaryBook !== bookName) {
      await clearTaggedEntriesInBook(th, lastCharPrimaryBook).catch(() => {});
    }
    lastCharPrimaryBook = bookName;
  } else {
    // chat 模式严格只操作聊天世界书，绝不回退去碰角色卡主世界书
    bookName = th.getChatWorldbookName?.('current') ?? null;
    if (!bookName && entries.length > 0 && th.getOrCreateChatWorldbook) {
      bookName = await th.getOrCreateChatWorldbook('current');
    }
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

/** 统一注入入口：原生内存注入 / 聊天世界书 / 角色卡主世界书 / 关闭（互斥防双重注入） */
export async function applyWorldInjection(
  entries: WorldbookEntrySpec[],
  target: WorldbookTarget,
  recentText = '',
): Promise<boolean> {
  if (target === 'memory') {
    return syncMemoryPrompt(renderMemoryPrompt(entries, recentText));
  }
  // 非内存模式一律先清空内存注入，避免双重注入
  syncMemoryPrompt('');
  if (target === 'off') {
    return false;
  }
  return syncWorldbookEntries(entries, target);
}

export function subscribeHostEvents(handlers: HostEvents): () => void {
  const ctx = getSt()?.getContext?.();
  const bus = ctx?.eventSource;
  const types = ctx?.event_types;
  if (!bus || !types) return () => {};

  const bindings: Array<[string, (...args: unknown[]) => void]> = [];
  const bind = (event: string | undefined, fn: (...args: unknown[]) => void) => {
    if (!event) return;
    bus.on(event, fn);
    bindings.push([event, fn]);
  };

  // 切聊/进聊天时的加载静音窗，避免 ST 载入旧楼层或渲染开场白时误发自动推演
  const CHAT_LOAD_MUTE_MS = 1500;
  let chatLoadedAt = 0;

  if (handlers.onMessageReceived) {
    bind(types.MESSAGE_RECEIVED, (id) => {
      const floor = Number(id ?? -1);
      if (floor <= 0) return;
      if (chatLoadedAt > 0 && Date.now() - chatLoadedAt < CHAT_LOAD_MUTE_MS) return;
      handlers.onMessageReceived?.(floor);
    });
  }
  if (handlers.onMessageDeleted) {
    bind(types.MESSAGE_DELETED, () => {
      const c = readCurrentChatContext();
      handlers.onMessageDeleted?.(c ? Math.max(-1, c.messages.length - 1) : -1);
    });
  }
  if (handlers.onMessageSwiped) {
    bind(types.MESSAGE_SWIPED, (floor) => {
      const c = readCurrentChatContext();
      const idx = Number(floor ?? 0);
      const msg = c?.messages.find((m) => m.floor === idx);
      handlers.onMessageSwiped?.(idx, msg?.swipeId ?? 0);
    });
  }
  if (handlers.onMessageEdited) {
    bind(types.MESSAGE_EDITED, (floor) => {
      const c = readCurrentChatContext();
      const idx = Number(floor ?? 0);
      const msg = c?.messages.find((m) => m.floor === idx);
      if (msg) handlers.onMessageEdited?.(idx, msg.text);
    });
  }
  if (handlers.onBeforeGenerate) {
    bind(types.GENERATION_AFTER_COMMANDS, () => {
      handlers.onBeforeGenerate?.();
    });
  }
  bind(types.CHAT_CHANGED, () => {
    chatLoadedAt = Date.now();
    const c = readCurrentChatContext();
    if (c) handlers.onChatChanged?.(c.chatId);
  });

  return () => {
    for (const [event, fn] of bindings) {
      try {
        bus.removeListener?.(event, fn);
      } catch {
        // ignore unbind errors
      }
    }
  };
}
