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
const WRITTEN_BOOKS_KEY = 'elsewhere_world_written_books_v1';

let lastCharPrimaryBook: string | null = null;

export interface HostChatContext {
  chatId: string;
  title: string;
  playerName?: string;
  playerPersona?: string;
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
  playerName?: string;
  playerPersona?: string;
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
  onBeforeGenerate?: () => Promise<void> | void;
  onChatChanged?: (chatId: string | null) => void;
}

interface SillyTavernGlobal {
  getContext?: () => {
    chatId?: string;
    name1?: string;
    name2?: string;
    characterId?: string | number;
    powerUserSettings?: {
      persona_description?: string;
    };
    characters?: Record<
      string | number,
      {
        name?: string;
        description?: string;
        scenario?: string;
        personality?: string;
        first_mes?: string;
        data?: {
          name?: string;
          description?: string;
          scenario?: string;
          personality?: string;
          first_mes?: string;
          extensions?: {
            depth_prompt?: {
              prompt?: string;
            };
          };
        };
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
  rebindChatWorldbook?: (chatName: 'current', worldbookName: string) => Promise<void>;
  deleteWorldbook?: (worldbookName: string) => Promise<boolean>;
  getGlobalWorldbookNames?: () => string[];
  getOrCreateChatWorldbook?: (chatName: 'current', worldbookName?: string) => Promise<string>;
  getWorldbook?: (name: string) => Promise<Array<Record<string, unknown>>>;
  replaceWorldbook?: (
    name: string,
    entries: Array<Record<string, unknown>>,
    options?: { render?: 'debounced' | 'immediate' },
  ) => Promise<void>;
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
  const rawPersona = ctx.powerUserSettings?.persona_description;
  return {
    chatId: ctx.chatId,
    title: ctx.name2 || ctx.chatId,
    playerName: typeof ctx.name1 === 'string' && ctx.name1.trim() ? ctx.name1.trim() : undefined,
    playerPersona: typeof rawPersona === 'string' && rawPersona.trim() ? rawPersona.trim() : undefined,
    messages: ctx.chat.map((m, idx) => ({
      floor: idx,
      isUser: Boolean(m.is_user),
      swipeId: Number(m.swipe_id ?? 0),
      text: String(m.mes ?? ''),
    })),
  };
}

/** 只取当前聊天 id：轮询核对用，不映射整段消息 */
export function currentChatId(): string | null {
  const ctx = getSt()?.getContext?.();
  return ctx?.chatId ?? null;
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
  const v2 = charObj?.data;
  const charName = String(charObj?.name ?? v2?.name ?? ctx.name2 ?? '').trim();
  const charKey = charName || String(ctx.characterId ?? ctx.chatId);
  const playerName =
    typeof ctx.name1 === 'string' && ctx.name1.trim() ? ctx.name1.trim() : undefined;
  const rawPersona = ctx.powerUserSettings?.persona_description;
  const playerPersona =
    typeof rawPersona === 'string' && rawPersona.trim() ? rawPersona.trim() : undefined;
  const baseDesc = String(charObj?.description ?? v2?.description ?? '').trim();
  const personality = String(charObj?.personality ?? v2?.personality ?? '').trim();
  const depthPrompt = String(v2?.extensions?.depth_prompt?.prompt ?? '').trim();
  const description = [
    baseDesc,
    personality ? `【角色性格补充】\n${personality}` : '',
    depthPrompt ? `【角色卡补充设定】\n${depthPrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const scenario = String(charObj?.scenario ?? v2?.scenario ?? '').trim();
  const firstMsg = Array.isArray(ctx.chat) ? ctx.chat[0] : undefined;
  const openingText =
    (firstMsg && !firstMsg.is_user ? String(firstMsg.mes ?? '').trim() : '') ||
    String(charObj?.first_mes ?? v2?.first_mes ?? '').trim();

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
    ...(playerName ? { player_name: playerName } : {}),
    ...(playerPersona ? { player_persona: playerPersona } : {}),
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
    ...(catalog.player_name ? { playerName: catalog.player_name } : {}),
    ...(catalog.player_persona ? { playerPersona: catalog.player_persona } : {}),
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

const worldbookLocks = new Map<string, Promise<unknown>>();

function withWorldbookLock<T>(bookName: string, fn: () => Promise<T>): Promise<T> {
  const prev = worldbookLocks.get(bookName) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tracked = next
    .catch(() => {})
    .finally(() => {
      if (worldbookLocks.get(bookName) === tracked) {
        worldbookLocks.delete(bookName);
      }
    });
  worldbookLocks.set(bookName, tracked);
  return next;
}

function sameStringKeys(a: unknown, b: readonly string[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) {
    if (String(a[i] ?? '') !== b[i]) return false;
  }
  return true;
}

function isTaggedWorldbookEntry(entry: Record<string, unknown>): boolean {
  const extra = entry.extra as Record<string, unknown> | undefined;
  return Boolean(extra && extra[WORLDBOOK_TAG] === true);
}

function buildWorldbookEntryPayload(
  spec: WorldbookEntrySpec,
  order: number,
  existing?: Record<string, unknown>,
): Record<string, unknown> {
  const prevStrategy = (existing?.strategy as Record<string, unknown> | undefined) ?? {};
  const prevPosition = (existing?.position as Record<string, unknown> | undefined) ?? {};
  const prevExtra = (existing?.extra as Record<string, unknown> | undefined) ?? {};
  return {
    ...(existing ?? {}),
    name: spec.comment,
    enabled: true,
    strategy: {
      ...prevStrategy,
      type: spec.constant ? 'constant' : 'selective',
      keys: spec.constant ? [] : [...spec.keys],
    },
    position: existing?.position
      ? prevPosition
      : { type: 'after_character_definition', order },
    content: spec.content,
    recursion: { prevent_incoming: true, prevent_outgoing: true, delay_until: null },
    extra: { ...prevExtra, [WORLDBOOK_TAG]: true, role: spec.role, specId: spec.id },
  };
}

function isWorldbookEntryInSync(
  entry: Record<string, unknown>,
  spec: WorldbookEntrySpec,
): boolean {
  const strategy = (entry.strategy as { type?: unknown; keys?: unknown } | undefined) ?? {};
  const recursion =
    (entry.recursion as
      | { prevent_incoming?: unknown; prevent_outgoing?: unknown; delay_until?: unknown }
      | undefined) ?? {};
  const extra = (entry.extra as Record<string, unknown> | undefined) ?? {};
  const wantType = spec.constant ? 'constant' : 'selective';
  const wantKeys = spec.constant ? [] : spec.keys;
  return (
    entry.name === spec.comment &&
    entry.enabled === true &&
    entry.content === spec.content &&
    strategy.type === wantType &&
    sameStringKeys(strategy.keys, wantKeys) &&
    recursion.prevent_incoming === true &&
    recursion.prevent_outgoing === true &&
    (recursion.delay_until ?? null) === null &&
    extra[WORLDBOOK_TAG] === true &&
    extra.role === spec.role &&
    extra.specId === spec.id
  );
}

export interface WorldbookDiffPlan {
  changed: boolean;
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
  nextEntries: Array<Record<string, unknown>>;
}

/**
 * 纯函数：对本扩展管理的世界书条目执行精确增量 Diff：
 * - 非本扩展条目原样不动；
 * - 未变化的本扩展条目原对象保留（含原始 uid 与顺序）；
 * - 有变动的条目原地保留 uid 覆盖字段；
 * - 零变更时 changed=false，调用方直接 0 次落盘跳过。
 */
export function planWorldbookDiff(
  existing: ReadonlyArray<Record<string, unknown>>,
  specs: readonly WorldbookEntrySpec[],
): WorldbookDiffPlan {
  const specById = new Map<string, { spec: WorldbookEntrySpec; idx: number }>();
  specs.forEach((spec, idx) => specById.set(spec.id, { spec, idx }));

  const seenSpecIds = new Set<string>();
  const nextEntries: Array<Record<string, unknown>> = [];
  let updated = 0;
  let deleted = 0;
  let unchanged = 0;

  for (const item of existing) {
    if (!isTaggedWorldbookEntry(item)) {
      nextEntries.push(item);
      continue;
    }
    const extra = item.extra as Record<string, unknown> | undefined;
    const specId = typeof extra?.specId === 'string' ? extra.specId : '';
    const match = specId ? specById.get(specId) : undefined;
    if (!match || seenSpecIds.has(specId)) {
      deleted++;
      continue;
    }
    seenSpecIds.add(specId);
    if (isWorldbookEntryInSync(item, match.spec)) {
      unchanged++;
      nextEntries.push(item);
    } else {
      updated++;
      nextEntries.push(buildWorldbookEntryPayload(match.spec, 900 + match.idx, item));
    }
  }

  let created = 0;
  specs.forEach((spec, idx) => {
    if (seenSpecIds.has(spec.id)) return;
    created++;
    nextEntries.push(buildWorldbookEntryPayload(spec, 900 + idx));
  });

  return {
    changed: created > 0 || updated > 0 || deleted > 0,
    created,
    updated,
    deleted,
    unchanged,
    nextEntries,
  };
}

function loadPersistedWrittenBooks(): Set<string> {
  try {
    const raw = localStorage.getItem(WRITTEN_BOOKS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())));
    }
  } catch {
    // ignore storage read failure
  }
  return new Set();
}

const writtenWorldbooks = loadPersistedWrittenBooks();

function persistWrittenBooks(): void {
  try {
    localStorage.setItem(WRITTEN_BOOKS_KEY, JSON.stringify([...writtenWorldbooks]));
  } catch {
    // ignore storage quota errors
  }
}

async function clearTaggedEntriesInBook(
  th: TavernHelperGlobal,
  bookName: string,
  options?: { deleteEmptyChatBook?: boolean },
): Promise<void> {
  if (!th.getWorldbook || !th.replaceWorldbook) return;
  await withWorldbookLock(bookName, async () => {
    const existing = await th.getWorldbook!(bookName);
    const plan = planWorldbookDiff(existing, []);
    const hadPluginEntries = plan.deleted > 0 || writtenWorldbooks.has(bookName);

    // 仅当满足全部安全护栏时才删除整本聊天世界书：
    // 1) 调用方明确允许 2) 是当前聊天世界书且未被角色卡/全局绑定 3) 本扩展确实写过且删完本扩展条目后整本书已彻底为空
    const currentChatBook = th.getChatWorldbookName?.('current') ?? null;
    const boundChar = th.getCharWorldbookNames?.('current');
    const charPrimary = boundChar?.primary ?? th.getCurrentCharPrimaryLorebook?.() ?? null;
    const charAdditional = boundChar?.additional ?? [];
    const globalBooks = th.getGlobalWorldbookNames?.() ?? [];
    const canDeleteEmptyChatBook =
      Boolean(options?.deleteEmptyChatBook) &&
      hadPluginEntries &&
      plan.nextEntries.length === 0 &&
      currentChatBook === bookName &&
      charPrimary !== bookName &&
      !charAdditional.includes(bookName) &&
      !globalBooks.includes(bookName) &&
      typeof th.deleteWorldbook === 'function';

    if (canDeleteEmptyChatBook) {
      await th.rebindChatWorldbook?.('current', '').catch(() => {});
      const deleted = await th.deleteWorldbook!(bookName).catch(() => false);
      if (!deleted && plan.changed) {
        await th.replaceWorldbook!(bookName, plan.nextEntries, { render: 'debounced' });
      }
    } else if (plan.changed) {
      await th.replaceWorldbook!(bookName, plan.nextEntries, { render: 'debounced' });
    }
    writtenWorldbooks.delete(bookName);
    persistWrittenBooks();
  });
}

/** 将世界书投影增量同步到指定目标世界书（精确 Diff、原地保留 uid、无变化 0 写入、防抖渲染） */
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

  return withWorldbookLock(bookName, async () => {
    const existing = await th.getWorldbook!(bookName!);
    const plan = planWorldbookDiff(existing, entries);
    if (plan.changed) {
      await th.replaceWorldbook!(bookName!, plan.nextEntries, { render: 'debounced' });
    }
    if (entries.length > 0) {
      writtenWorldbooks.add(bookName!);
      persistWrittenBooks();
    } else if (target !== 'chat' || plan.nextEntries.length > 0) {
      // chat 模式下若整本聊天书清空后变为 0 条目，保留 writtenWorldbooks 标记，以便后续关开关/切模式自动删空书
      writtenWorldbooks.delete(bookName!);
      persistWrittenBooks();
    }
    return true;
  });
}

async function clearTaggedEntriesInOtherBooks(
  keepBookName: string | null,
  includeUntracked = false,
  deleteEmptyChatBook = false,
): Promise<void> {
  const th = getTh();
  if (!th?.getWorldbook || !th?.replaceWorldbook) return;
  const primary =
    th.getCharWorldbookNames?.('current')?.primary ?? th.getCurrentCharPrimaryLorebook?.() ?? null;
  const currentChatBook = th.getChatWorldbookName?.('current') ?? null;

  // 只清当前上下文相关的世界书（当前卡主世界书、上一张卡主世界书、当前聊天世界书），绝不误清其它历史聊天的独立聊天世界书
  const candidates = new Set<string>();
  if (lastCharPrimaryBook) candidates.add(lastCharPrimaryBook);
  if (primary && (includeUntracked || writtenWorldbooks.has(primary))) candidates.add(primary);
  if (currentChatBook && (includeUntracked || writtenWorldbooks.has(currentChatBook))) {
    candidates.add(currentChatBook);
  }
  for (const name of candidates) {
    if (name === keepBookName) continue;
    await clearTaggedEntriesInBook(th, name, { deleteEmptyChatBook }).catch(() => {});
    if (name === lastCharPrimaryBook) lastCharPrimaryBook = null;
  }
}

let injectionChain: Promise<unknown> = Promise.resolve();
let injectionGen = 0;

/**
 * 统一注入入口（全局串行防乱序覆盖 + 互斥防双重注入 + 零无谓磁盘刷写 + 切模式自动清残留）：
 * - memory 模式：全部条目直接走 setExtensionPrompt 内存注入；仅当此前写过世界书或显式要求清扫时才清世界书残留，日常零世界书 IO；
 * - chat / char_primary 模式：每轮瞬变的「相关历史记忆回溯」(role==='memory') 直接走内存注入主 AI，
 *   其余稳定的世界/人物/组织/地区/纪要目录按精确 Diff 增量同步目标世界书，并清理另一侧残留；
 * - off 模式：清空内存注入并清理此前写入的世界书残留（可选删除彻底变空的聊天世界书）。
 */
export async function applyWorldInjection(
  entries: WorldbookEntrySpec[],
  target: WorldbookTarget,
  recentText = '',
  options?: { sweepStaleBooks?: boolean; deleteEmptyChatBook?: boolean },
): Promise<boolean> {
  const myGen = ++injectionGen;
  const run = async (): Promise<boolean> => {
    // 已有更新的注入请求排队时跳过陈旧写入，避免关开关或切聊后被在途提交反写覆盖
    if (myGen !== injectionGen) return false;
    if (target === 'off') {
      syncMemoryPrompt('');
      await clearTaggedEntriesInOtherBooks(
        null,
        Boolean(options?.sweepStaleBooks),
        Boolean(options?.deleteEmptyChatBook),
      );
      return false;
    }
    if (loadGlobalSettings().enabled === false) return false;
    if (target === 'memory') {
      await clearTaggedEntriesInOtherBooks(
        null,
        Boolean(options?.sweepStaleBooks),
        Boolean(options?.deleteEmptyChatBook),
      );
      if (myGen !== injectionGen || loadGlobalSettings().enabled === false) return false;
      return syncMemoryPrompt(renderMemoryPrompt(entries, recentText));
    }
    const transientMemories = entries.filter((e) => e.role === 'memory');
    const persistentEntries = entries.filter((e) => e.role !== 'memory');
    syncMemoryPrompt(
      transientMemories.length > 0 ? renderMemoryPrompt(transientMemories, recentText) : '',
    );
    const ok = await syncWorldbookEntries(persistentEntries, target);
    const th = getTh();
    const activeBook =
      target === 'char_primary'
        ? (th?.getCharWorldbookNames?.('current')?.primary ?? th?.getCurrentCharPrimaryLorebook?.() ?? null)
        : (th?.getChatWorldbookName?.('current') ?? null);
    await clearTaggedEntriesInOtherBooks(
      activeBook,
      Boolean(options?.sweepStaleBooks),
      Boolean(options?.deleteEmptyChatBook),
    );
    return ok;
  };
  const next = injectionChain.then(run, run);
  injectionChain = next.catch(() => {});
  return next;
}

export function subscribeHostEvents(handlers: HostEvents): () => void {
  const tryBind = (): (() => void) | null => {
    const ctx = getSt()?.getContext?.();
    const bus = ctx?.eventSource;
    const types = ctx?.event_types;
    if (!bus || !types) return null;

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
      bind(types.GENERATION_AFTER_COMMANDS, async () => {
        await handlers.onBeforeGenerate?.();
      });
    }
    bind(types.CHAT_CHANGED, () => {
      chatLoadedAt = Date.now();
      const c = readCurrentChatContext();
      handlers.onChatChanged?.(c ? c.chatId : null);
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
  };

  const immediate = tryBind();
  if (immediate) return immediate;

  // 扩展可能比酒馆的事件总线先挂载（刷新页面后常见）：隔一会儿再试，试到就绑定
  let disposed = false;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unbind: (() => void) | null = null;
  const retry = () => {
    if (disposed || attempts >= 20) return;
    attempts++;
    unbind = tryBind();
    if (!unbind) timer = setTimeout(retry, 500);
  };
  timer = setTimeout(retry, 300);

  return () => {
    disposed = true;
    if (timer) clearTimeout(timer);
    unbind?.();
  };
}
