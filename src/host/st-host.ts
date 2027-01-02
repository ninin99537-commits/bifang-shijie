import { matchesKeywordInText, renderMemoryPrompt, type WorldbookEntrySpec } from '@/projection/worldbook';
import {
  hashText,
  GlobalSettingsSchema,
  type ResourceField,
  type BootstrapLoreCandidate,
  type BootstrapLoreCatalog,
  type BootstrapLoreSourceKind,
  type GlobalSettings,
  type InjectionPosition,
  type InjectionRole,
  type LlmConfig,
  type MemoryRuntimeConfig,
  type WorldbookTarget,
} from '@/storage/schema';
import type { SyncTransport } from '@/storage/sync';

const SETTINGS_V2_KEY = 'elsewhere_world_settings_v2';
const LEGACY_CONFIG_KEY = 'elsewhere_world_llm_config_v1';
const LEGACY_MEMORY_CFG_KEY = 'elsewhere_world_memory_config_v1';
const WORLDBOOK_TAG = 'elsewhere_world_entry';
const MEMORY_PROMPT_KEY = 'elsewhere_world_context';
const WRITTEN_BOOKS_KEY = 'elsewhere_world_written_books_v1';
const LAST_CHAR_PRIMARY_KEY = 'elsewhere_world_last_char_primary_v1';
const ORB_POS_KEY = 'elsewhere_world_orb_pos_v1';

export interface InjectionPlacement {
  position: InjectionPosition;
  depth: number;
  role: InjectionRole;
}

export interface OrbPosition {
  x: number;
  y: number;
}

export function loadOrbPosition(): OrbPosition | null {
  try {
    const raw = localStorage.getItem(ORB_POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      return { x: p.x, y: p.y };
    }
  } catch { /* ignore */ }
  return null;
}

export function saveOrbPosition(pos: OrbPosition | null): void {
  try {
    if (pos) localStorage.setItem(ORB_POS_KEY, JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) }));
    else localStorage.removeItem(ORB_POS_KEY);
  } catch { /* ignore */ }
}

function loadLastCharPrimaryBook(): string | null {
  try {
    const v = localStorage.getItem(LAST_CHAR_PRIMARY_KEY);
    return v && v.trim() ? v.trim() : null;
  } catch { return null; }
}

function saveLastCharPrimaryBook(name: string | null): void {
  try {
    if (name && name.trim()) localStorage.setItem(LAST_CHAR_PRIMARY_KEY, name.trim());
    else localStorage.removeItem(LAST_CHAR_PRIMARY_KEY);
  } catch { /* ignore */ }
}

let lastCharPrimaryBook: string | null = loadLastCharPrimaryBook();

export interface HostChatContext {
  chatId: string;
  charKey?: string;
  title: string;
  playerName?: string;
  playerPersona?: string;
  messages: Array<{ floor: number; isUser: boolean; swipeId: number; text: string }>;
}

export interface WorldLoreEntry { name: string; content: string; keys: string[]; constant: boolean; }

export interface WorldLoreSource {
  charKey?: string;
  charName: string;
  playerName?: string;
  playerPersona?: string;
  description: string;
  scenario: string;
  openingText: string;
  entries: WorldLoreEntry[];
}

export const GENERATE_INTERCEPTOR_KEY = 'elsewhereWorldGenerateInterceptor';

export interface CoreChatMessageLike {
  is_user?: boolean;
  is_system?: boolean;
  mes?: string;
}

/** 只裁剪发送副本。按原聊天楼号定位可见正文，不把一条回复等同于一个存档。 */
export function applyVisibleMessageWindow(
  coreChat: CoreChatMessageLike[],
  options: { visibleMessageLimit?: number; hasSystemHidden?: boolean; sourceChat?: CoreChatMessageLike[] } = {},
): { trimmed: boolean; visibleFromFloor?: number; skipRecentChronicles?: number } {
  const limit = Math.max(0, Math.round(Number(options.visibleMessageLimit) || 0));
  const originalLength = coreChat.length;
  const trimmed = limit > 0 && coreChat.length > limit;
  if (trimmed) coreChat.splice(0, coreChat.length - limit);
  const assistant = (m: CoreChatMessageLike) => !m?.is_user && !m?.is_system;
  const isReply = (m: CoreChatMessageLike) => assistant(m) && !!m?.mes?.trim();
  const first = coreChat.findIndex(isReply);
  const hasWipedPrefix = (coreChat.length > 0 && !coreChat[0]?.mes?.trim()) || coreChat.findIndex(assistant) !== first;
  const source = options.sourceChat;
  if (!trimmed && !hasWipedPrefix && !options.hasSystemHidden && (!source || source.length === originalLength)) {
    return { trimmed: false };
  }
  if (!source) return { trimmed, skipRecentChronicles: coreChat.filter(isReply).length };
  if (first < 0) return { trimmed, visibleFromFloor: Math.max(source.length, originalLength) };
  const offset = originalLength - coreChat.length + first;
  if (source.length === originalLength || source === coreChat) return { trimmed, visibleFromFloor: offset };
  // 宿主先隐藏系统楼、再裁掉历史前缀。保留空白占位，正则改写正文不影响楼号。
  const floors = source.flatMap((m, i) => m.is_system ? [] : [i]);
  if (floors.length === originalLength) return { trimmed, visibleFromFloor: floors[offset] };
  const floor = source.indexOf(coreChat[first]);
  if (floor >= 0) return { trimmed, visibleFromFloor: floor };
  // 发送副本可能还省去了用户消息。按尾部保留的回复位置反查，不能用改写后的文本比对。
  const replies = floors.filter(i => assistant(source[i]));
  const remaining = coreChat.slice(first).filter(assistant).length;
  return { trimmed, visibleFromFloor: replies[replies.length - remaining] ?? source.length };
}

export interface HostEvents {
  onMessageReceived?: (floor: number) => void | Promise<void>;
  onGenerationStopped?: () => void;
  onMessageDeleted?: (maxFloor: number) => void;
  onMessageSwiped?: (floor: number, swipeId: number) => void;
  onBeforeGenerate?: (info?: { visibleFromFloor?: number; skipRecentChronicles?: number }) => Promise<void> | void;
  onChatChanged?: (chatId: string | null) => void;
}

interface CharacterFields {
  name?: string;
  description?: string;
  scenario?: string;
  personality?: string;
  first_mes?: string;
}
interface SillyTavernCharacter extends CharacterFields {
  avatar?: string;
  data?: CharacterFields & { extensions?: { world?: string; depth_prompt?: { prompt?: string } } };
}

interface SillyTavernContext {
  chatId?: string;
  name1?: string;
  name2?: string;
  characterId?: string | number;
  groupId?: string | number | null;
  groups?: Array<{ id?: string | number; name?: string; members?: string[] }>;
  powerUserSettings?: { persona_description?: string };
  characters?: Record<string | number, SillyTavernCharacter> | SillyTavernCharacter[];
  chat?: Array<{ is_user?: boolean; is_system?: boolean; mes?: string; swipe_id?: number; swipes?: string[] }>;
  eventSource?: {
    on: (event: string, fn: (...args: unknown[]) => void) => void;
    removeListener?: (event: string, fn: (...args: unknown[]) => void) => void;
    off?: (event: string, fn: (...args: unknown[]) => void) => void;
  };
  event_types?: Record<string, string>;
  getRequestHeaders?: () => Record<string, string>;
  setExtensionPrompt?: (key: string, value: string, position: number, depth: number, scan?: boolean, role?: number) => void;
}

interface SillyTavernGlobal {
  getContext?: () => SillyTavernContext;
}

interface TavernHelperGlobal {
  getVariables?: (scope: { type: 'message'; message_id: number }) => { display_data?: unknown; stat_data?: unknown };
  getCurrentCharPrimaryLorebook?: () => string | null;
  getCharWorldbookNames?: (charName: string) => { primary: string | null; additional: string[] };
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
  let rawV2: string | null = null;
  try {
    rawV2 = localStorage.getItem(SETTINGS_V2_KEY);
  } catch {
    return GlobalSettingsSchema.parse({});
  }
  if (rawV2 !== null) {
    try {
      return GlobalSettingsSchema.parse(JSON.parse(rawV2));
    } catch (err) {
      // 严禁在单字段校验失败时整块清空 llm/presets/memory 导致用户 API Key 丢失：做字段级安全抢救且不覆写原存储
      console.warn('[彼方世界] 读取本地配置部分字段异常，已尝试无损抢救且不覆写原存储:', err);
      try {
        const obj = JSON.parse(rawV2) as Record<string, unknown>;
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          const salvaged: Record<string, unknown> = {};
          const salvageLlmBlock = (raw: unknown): Record<string, unknown> | undefined => {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
            const r = raw as Record<string, unknown>;
            const out: Record<string, unknown> = {};
            if (typeof r.baseUrl === 'string') out.baseUrl = r.baseUrl;
            if (typeof r.apiKey === 'string') out.apiKey = r.apiKey;
            if (typeof r.model === 'string') out.model = r.model;
            if (typeof r.temperature === 'number' && Number.isFinite(r.temperature)) out.temperature = Math.max(0, Math.min(2, r.temperature));
            if (typeof r.maxTokens === 'number' && Number.isFinite(r.maxTokens)) out.maxTokens = Math.max(256, Math.min(65536, Math.round(r.maxTokens)));
            if (typeof r.timeoutMs === 'number' && Number.isFinite(r.timeoutMs)) out.timeoutMs = Math.max(5000, Math.min(600000, Math.round(r.timeoutMs)));
            return out;
          };
          for (const key of Object.keys(GlobalSettingsSchema.shape)) {
            if (!Object.hasOwn(obj, key)) continue;
            if (GlobalSettingsSchema.safeParse({ [key]: obj[key] }).success) salvaged[key] = obj[key];
            else if (key === 'llm' || key === 'backstage_llm' || key === 'director_llm') {
              const fixed = salvageLlmBlock(obj[key]);
              if (fixed) salvaged[key] = fixed;
            } else if (key === 'director' && obj.director && typeof obj.director === 'object') {
              const schema = GlobalSettingsSchema.shape.director.unwrap();
              salvaged.director = Object.fromEntries(Object.entries(obj.director).filter(([field, value]) =>
                Object.hasOwn(schema.shape, field) && schema.safeParse({ [field]: value }).success));
            } else if (key === 'presets' && obj.presets && typeof obj.presets === 'object' && !Array.isArray(obj.presets)) {
              const nextPresets: Record<string, unknown> = {};
              for (const [pk, pv] of Object.entries(obj.presets as Record<string, unknown>)) {
                const fixed = salvageLlmBlock(pv);
                if (fixed) nextPresets[pk] = fixed;
              }
              salvaged.presets = nextPresets;
            }
          }
          const parsed = GlobalSettingsSchema.safeParse(salvaged);
          if (parsed.success) return parsed.data;
        }
      } catch { /* ignore JSON syntax error */ }
      return GlobalSettingsSchema.parse({});
    }
  }
  let llm: Partial<LlmConfig> = {};
  let memory: MemoryRuntimeConfig = {};
  try { const raw = localStorage.getItem(LEGACY_CONFIG_KEY); if (raw) llm = JSON.parse(raw) as Partial<LlmConfig>; } catch { /* ignore */ }
  try { const raw = localStorage.getItem(LEGACY_MEMORY_CFG_KEY); if (raw) memory = JSON.parse(raw) as MemoryRuntimeConfig; } catch { /* ignore */ }
  const migrated = GlobalSettingsSchema.parse({
    llm: {
      baseUrl: String(llm.baseUrl ?? ''), apiKey: String(llm.apiKey ?? ''), model: String(llm.model ?? ''),
      temperature: typeof llm.temperature === 'number' ? llm.temperature : 0.3,
      maxTokens: typeof llm.maxTokens === 'number' ? llm.maxTokens : 4096,
      ...(typeof llm.timeoutMs === 'number' ? { timeoutMs: llm.timeoutMs } : {}),
    },
    memory,
  });
  if (!saveGlobalSettings(migrated)) return migrated;
  // 迁移完成后立即清理旧版明文密钥键，避免历史密钥长期滞留 localStorage
  try { localStorage.removeItem(LEGACY_CONFIG_KEY); localStorage.removeItem(LEGACY_MEMORY_CFG_KEY); } catch { /* ignore */ }
  return migrated;
}

export function saveGlobalSettings(settings: GlobalSettings): boolean {
  try {
    localStorage.setItem(SETTINGS_V2_KEY, JSON.stringify(GlobalSettingsSchema.parse(settings)));
    return true;
  } catch { return false; }
}

function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function getStRequestHeaders(): Record<string, string> {
  try {
    const h = getSt()?.getContext?.()?.getRequestHeaders?.();
    if (h && typeof h === 'object') return { ...h };
  } catch { /* ignore */ }
  return {};
}

/** 宿主网络请求封装：直连优先，遇浏览器跨域阻断或显式 /proxy/ 地址时附带酒馆 CSRF 头走酒馆代理 */
export function createHostFetch(baseFetch: typeof fetch = fetch): typeof fetch {
  const proxyOrigins = new Set<string>();
  let proxyUnavailable = false;
  const withStHeaders = (init?: RequestInit): RequestInit => {
    const headers = new Headers(getStRequestHeaders());
    if (init?.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    return { ...init, headers };
  };
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('/proxy/')) return baseFetch(url, withStHeaders(init));
    let origin = '';
    if (/^https?:\/\//i.test(url) && typeof location === 'object' && location?.origin) {
      try { const u = new URL(url); if (u.origin !== location.origin) origin = u.origin; } catch { /* ignore */ }
    }
    const viaProxy = async () => {
      const res = await baseFetch(`/proxy/${encodeURIComponent(url)}`, withStHeaders(init));
      if (res.status === 404 && !(res.headers.get('content-type') ?? '').includes('json')) {
        proxyUnavailable = true;
        throw new Error('该接口未开放浏览器跨域访问（请在酒馆 config.yaml 开启 enableCorsProxy: true 后重启，或使用支持跨域的地址）');
      }
      return res;
    };
    if (origin && proxyOrigins.has(origin) && !proxyUnavailable) return viaProxy();
    try {
      return await baseFetch(input, init);
    } catch (err) {
      if (!origin || proxyUnavailable || init?.signal?.aborted || !(err instanceof TypeError) || !getSt()?.getContext?.()?.getRequestHeaders) throw err;
      const res = await viaProxy();
      proxyOrigins.add(origin);
      return res;
    }
  }) as typeof fetch;
}

/** SillyTavern Files 跨端同步传输层（位于 Layer 3 host，走原生 /api/files/upload 与 /user/files 并附带 CSRF 头） */
export function createStFilesTransport(fetchFn: typeof fetch = fetch): SyncTransport {
  const flat = (relPath: string): string => relPath.replace(/\//g, '__');
  return {
    async readJson<T>(relPath: string): Promise<T | null> {
      const res = await fetchFn(`/user/files/${encodeURIComponent(flat(relPath))}?t=${Date.now()}`, { headers: getStRequestHeaders(), cache: 'no-store' });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Sync read failed: HTTP ${res.status}`);
      return (await res.json()) as T;
    },
    async writeJson(relPath: string, data: unknown): Promise<void> {
      const payload = JSON.stringify(data);
      const b64 = typeof btoa === 'function' ? encodeUtf8ToBase64(payload) : Buffer.from(payload, 'utf8').toString('base64');
      const res = await fetchFn('/api/files/upload', {
        method: 'POST',
        headers: { ...getStRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: flat(relPath), data: b64 }),
      });
      if (!res.ok) throw new Error(`Sync upload failed: HTTP ${res.status}`);
    },
  };
}

/** 在 SillyTavern 扩展菜单 (#extensionsMenu) 挂载入口项，支持隐藏悬浮球后仍可一键呼出 */
export function mountHostMenuEntry(onOpen: () => void): () => void {
  const MENU_ITEM_ID = 'elsewhere-world-ext-menu-item';
  let mounted: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let attempts = 0;

  const tryMount = (): boolean => {
    const existing = document.getElementById(MENU_ITEM_ID);
    if (existing) existing.remove();
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return false;
    const item = document.createElement('div');
    item.id = MENU_ITEM_ID;
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.title = '打开彼方世界工作台';
    item.innerHTML =
      '<div class="fa-solid fa-globe extensionsMenuExtensionButton"></div><span>彼方世界</span>';
    const triggerOpen = () => { menu.style.display = 'none'; onOpen(); };
    item.addEventListener('click', triggerOpen);
    item.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); triggerOpen(); }
    });
    menu.appendChild(item);
    mounted = item;
    return true;
  };

  if (!tryMount()) {
    const retry = () => {
      if (disposed || attempts >= 15) return;
      attempts++;
      if (!tryMount()) timer = setTimeout(retry, 600);
    };
    timer = setTimeout(retry, 400);
  }

  return () => {
    disposed = true;
    if (timer) clearTimeout(timer);
    mounted?.remove();
    mounted = null;
  };
}

/** 只沿展示路径核对状态数字。MVU 在数值变化后留一个空格，可能附带括号原因。 */
export function readMessageResources(chatId: string, floor: number, swipeId: number, hash: string): ResourceField[] {
  const ctx = getSt()?.getContext?.();
  const msg = ctx?.chat?.[floor];
  if (ctx?.chatId !== chatId || !msg || msg.is_user || msg.is_system ||
      (msg.swipe_id ?? 0) !== swipeId || hashText(msg.mes ?? '') !== hash) return [];
  const fields: ResourceField[] = [];
  function visit(node: unknown, path: string[], state: unknown) {
    let value: unknown = Array.isArray(node) ? node[0] : node;
    if (typeof value === 'string' && state != null) {
      const change = /^(-?\d+(?:\.\d+)?) *-> *(-?\d+(?:\.\d+)?)(?: \(.+\))?$/.exec(value.trimEnd());
      value = Array.isArray(state) ? state[0] : state;
      if (!change || !Number.isFinite(Number(change[1])) || value !== Number(change[2])) return;
    }
    if (path.length && typeof value === 'number' && Number.isFinite(value)) fields.push({ path, value });
    else if (node && typeof node === 'object' && !Array.isArray(node)) {
      const states = state && typeof state === 'object' && !Array.isArray(state) ? state as Record<string, unknown> : null;
      for (const [key, child] of Object.entries(node)) {
        visit(child, [...path, key], states && Object.hasOwn(states, key) ? states[key] : undefined);
      }
    }
  }
  try {
    const { display_data, stat_data } = getTh()?.getVariables?.({ type: 'message', message_id: floor }) ?? {};
    visit(display_data ?? stat_data, [], display_data == null ? undefined : stat_data);
    return fields;
  } catch { return []; }
}

function resolveCharMeta(ctx: SillyTavernContext) {
  const groupId = String(ctx.groupId ?? '').trim();
  const activeGroup = groupId ? ctx.groups?.find((g) => String(g.id ?? '') === groupId) : undefined;
  const charObj = ctx.groupId == null && ctx.characterId != null
    ? (ctx.characters as Record<string | number, SillyTavernCharacter> | undefined)?.[ctx.characterId] : undefined;
  const charName = activeGroup?.name?.trim() || String(charObj?.name ?? charObj?.data?.name ?? ctx.name2 ?? '').trim();
  const avatar = charObj?.avatar?.trim(), id = String(ctx.characterId ?? '').trim();
  const charKey = ctx.groupId != null ? (activeGroup ? `group:${groupId}` : undefined)
    : avatar && avatar !== 'none' ? `char:avatar:${avatar}` : id ? `char:id:${id}` : charName ? `char:name:${charName}` : undefined;
  return { activeGroup, charObj, charName, charKey };
}

export function isCurrentChat(chatId: string, charKey?: string): boolean {
  const ctx = getSt()?.getContext?.();
  return !!charKey && ctx?.chatId === chatId && resolveCharMeta(ctx).charKey === charKey;
}

export function readCurrentChatContext(): HostChatContext | null {
  const ctx = getSt()?.getContext?.();
  if (!ctx?.chatId || !Array.isArray(ctx.chat)) return null;
  const rawPersona = ctx.powerUserSettings?.persona_description;
  const { activeGroup, charKey } = resolveCharMeta(ctx);
  return {
    chatId: ctx.chatId,
    charKey,
    title: activeGroup?.name?.trim() || ctx.name2 || ctx.chatId,
    playerName: typeof ctx.name1 === 'string' && ctx.name1.trim() ? ctx.name1.trim() : undefined,
    playerPersona: typeof rawPersona === 'string' && rawPersona.trim() ? rawPersona.trim() : undefined,
    messages: ctx.chat.map((m, idx) => ({ floor: idx, isUser: Boolean(m.is_user), swipeId: Number(m.swipe_id ?? 0), text: String(m.mes ?? '') })),
  };
}

/** 只取当前聊天 id：轮询核对用，不映射整段消息 */
export function currentChatId(): string | null {
  const ctx = getSt()?.getContext?.();
  return ctx?.chatId ?? null;
}

function isPluginGeneratedEntry(item: Record<string, unknown>, name: string): boolean {
  if (isTaggedWorldbookEntry(item)) return true;
  const normalized = name.replace(/^ACU-\[[^\]]+\]-/, '').trim();
  return normalized.startsWith('TavernDB-ACU-');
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

  const { activeGroup, charObj, charName, charKey } = resolveCharMeta(ctx);
  if (!charKey) return null;
  const chatId = ctx.chatId;
  const allChars = Array.isArray(ctx.characters) ? ctx.characters : Object.values(ctx.characters ?? {});
  const groupMemberChars: SillyTavernCharacter[] =
    activeGroup && Array.isArray(activeGroup.members)
      ? activeGroup.members
          .map((memberRef) =>
            allChars.find(
              (c) =>
                (c.avatar && c.avatar === memberRef) ||
                (c.name && c.name === memberRef) ||
                (c.data?.name && c.data.name === memberRef),
            ),
          )
          .filter((x): x is SillyTavernCharacter => Boolean(x))
      : [];
  const v2 = charObj?.data;
  const playerName =
    typeof ctx.name1 === 'string' && ctx.name1.trim() ? ctx.name1.trim() : undefined;
  const rawPersona = ctx.powerUserSettings?.persona_description;
  const playerPersona =
    typeof rawPersona === 'string' && rawPersona.trim() ? rawPersona.trim() : undefined;

  let description = '';
  let scenario = '';
  if (groupMemberChars.length > 0 && !charObj) {
    const descParts: string[] = [];
    const scenParts: string[] = [];
    for (const mc of groupMemberChars) {
      const mv2 = mc.data;
      const mName = String(mc.name ?? mv2?.name ?? '未命名角色').trim();
      const mDesc = String(mc.description ?? mv2?.description ?? '').trim();
      const mPers = String(mc.personality ?? mv2?.personality ?? '').trim();
      const mDepth = String(mv2?.extensions?.depth_prompt?.prompt ?? '').trim();
      const mScen = String(mc.scenario ?? mv2?.scenario ?? '').trim();
      const block = [
        mDesc,
        mPers ? `性格：${mPers}` : '',
        mDepth ? `补充设定：${mDepth}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      if (block) descParts.push(`【群成员·${mName}】\n${block}`);
      if (mScen) scenParts.push(`【${mName}场景】${mScen}`);
    }
    description = descParts.join('\n\n');
    scenario = scenParts.join('\n\n');
  } else {
    const baseDesc = String(charObj?.description ?? v2?.description ?? '').trim();
    const personality = String(charObj?.personality ?? v2?.personality ?? '').trim();
    const depthPrompt = String(v2?.extensions?.depth_prompt?.prompt ?? '').trim();
    description = [
      baseDesc,
      personality ? `【角色性格补充】\n${personality}` : '',
      depthPrompt ? `【角色卡补充设定】\n${depthPrompt}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    scenario = String(charObj?.scenario ?? v2?.scenario ?? '').trim();
  }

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
    // 群聊模式：额外收集群内所有成员角色卡绑定的世界书
    for (const mc of groupMemberChars) {
      const mName = String(mc.name ?? mc.data?.name ?? '').trim();
      if (mc.data?.extensions?.world) {
        addBook(mc.data.extensions.world, 'char_primary');
      }
      if (mName && th.getCharWorldbookNames) {
        try {
          const mb = th.getCharWorldbookNames(mName);
          addBook(mb?.primary, 'char_primary');
          for (const ex of mb?.additional ?? []) addBook(ex, 'char_additional');
        } catch {
          // ignore
        }
      }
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

  if (!isCurrentChat(chatId, charKey)) return null;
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
    charKey: catalog.char_key,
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

export function fillChatInput(text: string): boolean {
  const el = document.querySelector<HTMLTextAreaElement>('#send_textarea');
  if (!el) return false;
  const clean = text.trim();
  const existing = el.value.trim();
  // 保护玩家未发送草稿：若输入框已有其他内容，换行追加而非粗暴覆写
  el.value = existing && !existing.includes(clean) ? `${existing}\n${clean}` : clean;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  return true;
}

function resolveInjectionPlacement(placement?: Partial<InjectionPlacement>): InjectionPlacement {
  const s = loadGlobalSettings();
  return {
    position: placement?.position ?? s.injection_position ?? 'in_chat',
    depth: Math.max(0, Math.min(20, Math.round(placement?.depth ?? s.injection_depth ?? 1))),
    role: placement?.role ?? s.injection_role ?? 'system',
  };
}

/** 写入或清空 SillyTavern 原生内存提示词（支持可配位置/深度/角色，默认 IN_CHAT @ Depth 1 保护主 AI Prompt Cache） */
export function syncMemoryPrompt(text: string, placement?: Partial<InjectionPlacement>): boolean {
  const ctx = getSt()?.getContext?.();
  if (typeof ctx?.setExtensionPrompt !== 'function') return false;
  const cfg = resolveInjectionPlacement(placement);
  // SillyTavern extension_prompt_types: IN_PROMPT=0, IN_CHAT=1, BEFORE_PROMPT=2
  const stPosition = cfg.position === 'in_chat' ? 1 : cfg.position === 'before_char' ? 2 : 0;
  const stDepth = cfg.position === 'in_chat' ? cfg.depth : 0;
  // SillyTavern extension_prompt_roles: SYSTEM=0, USER=1, ASSISTANT=2
  const stRole = cfg.role === 'user' ? 1 : cfg.role === 'assistant' ? 2 : 0;
  ctx.setExtensionPrompt(MEMORY_PROMPT_KEY, text, stPosition, stDepth, false, stRole);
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

// 宿主可能丢弃 extra，另在世界书标题中保留独立标记，不改写注入正文。
const MANAGED_SUFFIX = ` [${WORLDBOOK_TAG}]`;
function worldbookTitle(entry: Record<string, unknown>): string {
  return String(entry.name ?? entry.comment ?? '').trim();
}
function isTaggedWorldbookEntry(entry: Record<string, unknown>): boolean {
  const extra = entry.extra as Record<string, unknown> | undefined;
  return extra?.[WORLDBOOK_TAG] === true || worldbookTitle(entry).endsWith(MANAGED_SUFFIX);
}

function buildTargetWorldbookPosition(
  order: number,
  placement?: InjectionPlacement,
): Record<string, unknown> {
  if (!placement || placement.position === 'after_char') {
    return { type: 'after_character_definition', order };
  }
  if (placement.position === 'before_char') {
    return { type: 'before_character_definition', order };
  }
  return { type: 'at_depth', role: placement.role, depth: placement.depth, order };
}

function isWorldbookPositionInSync(
  pos: Record<string, unknown> | undefined,
  placement?: InjectionPlacement,
): boolean {
  if (!placement) return Boolean(pos);
  if (!pos) return false;
  if (placement.position === 'after_char') return pos.type === 'after_character_definition';
  if (placement.position === 'before_char') return pos.type === 'before_character_definition';
  return pos.type === 'at_depth' && pos.role === placement.role && pos.depth === placement.depth;
}

function buildWorldbookEntryPayload(
  spec: WorldbookEntrySpec,
  order: number,
  existing?: Record<string, unknown>,
  placement?: InjectionPlacement,
): Record<string, unknown> {
  const prevStrategy = (existing?.strategy as Record<string, unknown> | undefined) ?? {};
  const prevPosition = (existing?.position as Record<string, unknown> | undefined) ?? {};
  const prevExtra = (existing?.extra as Record<string, unknown> | undefined) ?? {};
  return {
    ...(existing ?? {}),
    name: existing?.name === spec.comment ? spec.comment : spec.comment + MANAGED_SUFFIX,
    enabled: true,
    strategy: {
      ...prevStrategy,
      type: spec.constant ? 'constant' : 'selective',
      keys: spec.constant ? [] : [...spec.keys],
    },
    position: placement
      ? buildTargetWorldbookPosition(order, placement)
      : existing?.position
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
  placement?: InjectionPlacement,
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
    (entry.name === spec.comment || entry.name === spec.comment + MANAGED_SUFFIX) &&
    entry.enabled === true &&
    entry.content === spec.content &&
    strategy.type === wantType &&
    sameStringKeys(strategy.keys, wantKeys) &&
    isWorldbookPositionInSync(entry.position as Record<string, unknown> | undefined, placement) &&
    recursion.prevent_incoming === true &&
    recursion.prevent_outgoing === true &&
    (recursion.delay_until ?? null) === null &&
    (extra[WORLDBOOK_TAG] === true
      ? extra.role === spec.role && extra.specId === spec.id
      : entry.name === spec.comment + MANAGED_SUFFIX)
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

/** 只同步有归属标记的条目。清理时绝不凭标题认领。 */
export function planWorldbookDiff(
  existing: ReadonlyArray<Record<string, unknown>>,
  specs: readonly WorldbookEntrySpec[],
  placement?: InjectionPlacement,
): WorldbookDiffPlan {
  const specById = new Map<string, { spec: WorldbookEntrySpec; idx: number }>();
  const specByComment = new Map<string, { spec: WorldbookEntrySpec; idx: number }>();
  specs.forEach((spec, idx) => {
    specById.set(spec.id, { spec, idx });
    specByComment.set(spec.comment, { spec, idx });
  });
  const seenSpecIds = new Set<string>();
  const nextEntries: Array<Record<string, unknown>> = [];
  let updated = 0, deleted = 0, unchanged = 0;

  for (const item of existing) {
    if (!isTaggedWorldbookEntry(item)) {
      nextEntries.push(item);
      continue;
    }
    const extra = item.extra as Record<string, unknown> | undefined;
    const specId = typeof extra?.specId === 'string' ? extra.specId : '';
    const title = worldbookTitle(item);
    const itemName = title.endsWith(MANAGED_SUFFIX) ? title.slice(0, -MANAGED_SUFFIX.length) : title;
    const match = (specId ? specById.get(specId) : undefined) ?? specByComment.get(itemName);
    if (!match || seenSpecIds.has(match.spec.id)) {
      deleted++;
      continue;
    }
    seenSpecIds.add(match.spec.id);
    if (isWorldbookEntryInSync(item, match.spec, placement)) {
      unchanged++;
      nextEntries.push(item);
    } else {
      updated++;
      nextEntries.push(buildWorldbookEntryPayload(match.spec, 900 + match.idx, item, placement));
    }
  }
  let created = 0;
  specs.forEach((spec, idx) => {
    if (seenSpecIds.has(spec.id)) return;
    created++;
    nextEntries.push(buildWorldbookEntryPayload(spec, 900 + idx, undefined, placement));
  });
  return { changed: created > 0 || updated > 0 || deleted > 0, created, updated, deleted, unchanged, nextEntries };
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

let injectionChain: Promise<unknown> = Promise.resolve();
let injectionGen = 0;
function bookWriteGuard(expectedChatId?: string, generation = injectionGen) {
  const initial = getSt()?.getContext?.();
  const chatId = expectedChatId ?? initial?.chatId;
  const charKey = initial && resolveCharMeta(initial).charKey;
  return () => {
    const current = getSt()?.getContext?.();
    return generation === injectionGen && current?.chatId === chatId &&
      (current && resolveCharMeta(current).charKey) === charKey;
  };
}

async function clearTaggedEntriesInBook(
  th: TavernHelperGlobal, bookName: string, isCurrent: () => boolean, deleteEmptyChatBook = false,
): Promise<void> {
  if (!th.getWorldbook || !th.replaceWorldbook) return;
  await withWorldbookLock(bookName, async () => {
    const existing = await th.getWorldbook!(bookName);
    if (!isCurrent()) return;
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
      deleteEmptyChatBook &&
      hadPluginEntries &&
      plan.nextEntries.length === 0 &&
      currentChatBook === bookName &&
      charPrimary !== bookName &&
      !charAdditional.includes(bookName) &&
      !globalBooks.includes(bookName) &&
      typeof th.deleteWorldbook === 'function';

    if (canDeleteEmptyChatBook) {
      // 仅当解绑聊天世界书明确成功时才删除空书，避免解绑失败导致聊天悬空引用已删世界书
      let reboundOk = false;
      if (typeof th.rebindChatWorldbook === 'function') {
        try {
          await th.rebindChatWorldbook('current', '');
          reboundOk = true;
        } catch {
          reboundOk = false;
        }
      }
      if (!isCurrent()) return;
      const deleted = reboundOk ? await th.deleteWorldbook!(bookName).catch(() => false) : false;
      if (!deleted && plan.changed && isCurrent()) {
        await th.replaceWorldbook!(bookName, plan.nextEntries, { render: 'debounced' });
      }
    } else if (plan.changed) {
      await th.replaceWorldbook!(bookName, plan.nextEntries, { render: 'debounced' });
    }
    if (!isCurrent()) return;
    writtenWorldbooks.delete(bookName);
    persistWrittenBooks();
  });
}

/** 将世界书投影增量同步到指定目标世界书（精确 Diff、原地保留 uid、无变化 0 写入、防抖渲染） */
export async function syncWorldbookEntries(
  entries: WorldbookEntrySpec[],
  target: WorldbookTarget = 'chat',
  placement?: Partial<InjectionPlacement>,
  isCurrent = bookWriteGuard(),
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
      await clearTaggedEntriesInBook(th, lastCharPrimaryBook, isCurrent).catch(() => {});
      if (!isCurrent()) return false;
    }
    lastCharPrimaryBook = bookName;
    saveLastCharPrimaryBook(bookName);
  } else {
    // chat 模式严格只操作聊天世界书，绝不回退去碰角色卡主世界书
    bookName = th.getChatWorldbookName?.('current') ?? null;
    if (!bookName && entries.length > 0 && th.getOrCreateChatWorldbook) {
      bookName = await th.getOrCreateChatWorldbook('current');
    }
  }
  if (!bookName || !isCurrent()) return false;

  const resolvedPlacement = resolveInjectionPlacement(placement);
  return withWorldbookLock(bookName, async () => {
    const existing = await th.getWorldbook!(bookName!);
    if (!isCurrent()) return false;
    const plan = planWorldbookDiff(existing, entries, resolvedPlacement);
    if (plan.changed) {
      await th.replaceWorldbook!(bookName!, plan.nextEntries, { render: 'debounced' });
      if (!isCurrent()) return false;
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
  isCurrent: () => boolean,
  includeUntracked = false,
  deleteEmptyChatBook = false,
): Promise<void> {
  const th = getTh();
  if (!th?.getWorldbook || !th?.replaceWorldbook) return;
  const primary =
    th.getCharWorldbookNames?.('current')?.primary ?? th.getCurrentCharPrimaryLorebook?.() ?? null;
  const currentChatBook = th.getChatWorldbookName?.('current') ?? null;

  // 只清当前上下文相关的世界书（当前卡主世界书、持久化记录的上一张卡主世界书、当前聊天世界书），绝不误清其它历史聊天的独立聊天世界书
  const candidates = new Set<string>();
  if (lastCharPrimaryBook) candidates.add(lastCharPrimaryBook);
  if (primary && (includeUntracked || writtenWorldbooks.has(primary))) candidates.add(primary);
  if (currentChatBook && (includeUntracked || writtenWorldbooks.has(currentChatBook))) {
    candidates.add(currentChatBook);
  }
  for (const name of candidates) {
    if (name === keepBookName) continue;
    await clearTaggedEntriesInBook(th, name, isCurrent, deleteEmptyChatBook).catch(() => {});
    if (!isCurrent()) return;
    if (name === lastCharPrimaryBook) {
      lastCharPrimaryBook = null;
      saveLastCharPrimaryBook(null);
    }
  }
}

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
  options?: {
    sweepStaleBooks?: boolean;
    deleteEmptyChatBook?: boolean;
    placement?: Partial<InjectionPlacement>;
    forceActivateIds?: ReadonlySet<string>;
    /** 绑定目标聊天 ID：任何 await 挂起期间若用户切聊，立刻中止后续写/解绑防误伤新聊天 */
    expectedChatId?: string;
  },
): Promise<boolean> {
  const sameChat = bookWriteGuard(options?.expectedChatId, ++injectionGen);
  const isCurrent = () => sameChat() && (target === 'off' || loadGlobalSettings().enabled);
  const sweep = (keep: string | null) =>
    clearTaggedEntriesInOtherBooks(keep, isCurrent, options?.sweepStaleBooks, options?.deleteEmptyChatBook);
  const run = async (): Promise<boolean> => {
    if (!isCurrent()) return false;
    if (target === 'off') {
      syncMemoryPrompt('');
      await sweep(null);
      return false;
    }
    const placement = resolveInjectionPlacement(options?.placement);
    const forceActivateIds = options?.forceActivateIds;
    if (target === 'memory') {
      await sweep(null);
      if (!isCurrent()) return false;
      return syncMemoryPrompt(renderMemoryPrompt(entries, recentText, forceActivateIds), placement);
    }
    // 绿灯保留在世界书，只有本轮未命中关键词的补亮条目才需要额外注入。
    const persistentEntries = entries.filter((e) => e.role !== 'memory');
    const ok = await syncWorldbookEntries(persistentEntries, target, placement, isCurrent).catch(() => false);
    if (!isCurrent()) return false;
    const haystack = recentText.toLowerCase();
    const transient = entries.filter(e => e.role === 'memory' ||
      (forceActivateIds?.has(e.id) && !e.keys.some(key => matchesKeywordInText(haystack, key))));
    const prompt = ok ? renderMemoryPrompt(transient, recentText, forceActivateIds) : '';
    const delivered = syncMemoryPrompt(prompt, placement);
    if (!isCurrent()) return false;
    const th = getTh();
    const activeBook =
      target === 'char_primary'
        ? (th?.getCharWorldbookNames?.('current')?.primary ?? th?.getCurrentCharPrimaryLorebook?.() ?? null)
        : (th?.getChatWorldbookName?.('current') ?? null);
    await sweep(activeBook);
    return ok && (!prompt || delivered) && isCurrent();
  };
  const next = injectionChain.then(run, run).catch(() => false);
  injectionChain = next;
  return next;
}

export function subscribeHostEvents(handlers: HostEvents): () => void {
  const tryBind = (): (() => void) | null => {
    const ctx = getSt()?.getContext?.();
    const bus = ctx?.eventSource;
    const types = ctx?.event_types;
    if (!bus || !types) return null;

    const bindings: Array<[string, (...args: unknown[]) => unknown]> = [];
    const bind = (event: string | undefined, fn: (...args: unknown[]) => unknown) => {
      if (!event) return;
      const wrapped = (...args: unknown[]) => {
        try {
          const ret = fn(...args) as unknown;
          if (ret && typeof (ret as Promise<unknown>).catch === 'function') {
            // 必须返回 Promise 链，确保 SillyTavern 在 GENERATION_AFTER_COMMANDS 上等待本轮混合召回完成
            return (ret as Promise<unknown>).catch((err) => {
              console.warn(`[彼方世界] 宿主事件处理异常(${event}):`, err);
            });
          }
        } catch (err) {
          console.warn(`[彼方世界] 宿主事件处理异常(${event}):`, err);
        }
        return undefined;
      };
      bus.on(event, wrapped);
      bindings.push([event, wrapped]);
    };

    // 切聊/进聊天时的加载静音窗，避免 ST 载入旧楼层或渲染开场白时误发自动推演
    const CHAT_LOAD_MUTE_MS = 1500;
    let chatLoadedAt = 0;

    if (handlers.onGenerationStopped) bind(types.GENERATION_STOPPED, handlers.onGenerationStopped);
    if (handlers.onMessageReceived) {
      bind(types.MESSAGE_RECEIVED, (id) => {
        const floor = Number(id ?? -1);
        if (floor <= 0) return;
        if (chatLoadedAt > 0 && Date.now() - chatLoadedAt < CHAT_LOAD_MUTE_MS) return;
        return handlers.onMessageReceived?.(floor);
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
    const g = globalThis as unknown as Record<string, unknown>;
    const installedInterceptor = Boolean(handlers.onBeforeGenerate);
    if (handlers.onBeforeGenerate) {
      g[GENERATE_INTERCEPTOR_KEY] = async (coreChat: unknown, _ctxSize: unknown, _abort: unknown, type: unknown) => {
        if (String(type ?? '').toLowerCase() === 'quiet') return;
        const settings = loadGlobalSettings();
        if (settings.enabled === false) return;
        const stChat = getSt()?.getContext?.()?.chat;
        const hasSystemHidden = Array.isArray(stChat) && stChat.some((m) => Boolean(m?.is_system));
        const win = Array.isArray(coreChat)
          ? applyVisibleMessageWindow(coreChat as CoreChatMessageLike[], {
              visibleMessageLimit: settings.memory.visibleMessageLimit,
              hasSystemHidden, sourceChat: stChat,
            })
          : { trimmed: false };
        await handlers.onBeforeGenerate?.({ skipRecentChronicles: win.skipRecentChronicles, visibleFromFloor: win.visibleFromFloor });
      };
    }
    bind(types.CHAT_CHANGED, () => {
      chatLoadedAt = Date.now();
      const c = readCurrentChatContext();
      handlers.onChatChanged?.(c ? c.chatId : null);
    });
    return () => {
      if (installedInterceptor) delete g[GENERATE_INTERCEPTOR_KEY];
      for (const [event, fn] of bindings) {
        try {
          if (typeof bus.removeListener === 'function') bus.removeListener(event, fn);
          else if (typeof bus.off === 'function') bus.off(event, fn);
        } catch { /* ignore */ }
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
    if (disposed) return;
    if (attempts >= 20) {
      console.warn('[彼方世界] 未能在启动窗口内绑定 SillyTavern 事件总线，自动推演与删楼/切页同步暂未生效');
      return;
    }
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
