<script setup lang="ts">
import { computed, nextTick, onErrorCaptured, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';
import type { WorldEngine } from '@/engine/pipeline';
import type { DirectorEngine } from '@/director/engine';
import { PRESET_DEFAULTS, renderDirectorMainPrompt } from '@/director/prompts';
import { createEmptyDirectorLedgerState, type DirectorSettings } from '@/storage/director-schema';
import { useDirectorUi, type createDirectorDelivery } from './director-bridge-ui';
import { floorBoundary, floorContentHash, matchesFloorContent, packBranchFloor } from '@/engine/floors';
import { BootstrapBatchError, bootstrapCheckpoint, type BootstrapCheckpoint, computeBootstrapSourceHash, type BootstrapSource } from '@/engine/bootstrap';
import { createOpenAiCaller, fetchModelList } from '@/engine/llm-client';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { publicKnowledge, unreadReaches } from '@/storage/visibility';
import { collectAncestorRevIds, isMemoryInvalidatedInBranch } from '@/storage/repository';
import type { MainAiRecallSnapshot } from '@/storage/events';
import { createAutoSyncController } from '@/storage/sync';
import { ChatBackupSchema, FACTION_DECISION_CONCEPT, GlobalSettingsSchema, isNarrativeRecord, type BootstrapLoreCatalog, type BootstrapTemplate, type ChatMeta, type ChatSwitches, type ClueRecord, type CommSpeed, type GlobalSettings, type InjectionPosition, type InjectionRole, type KeyItemRecord, type LlmConfig, type MemoryKind, type MemoryRecord, type MemoryRuntimeConfig, type ProtagonistSkill, type ProtagonistState, type Revision, type RevisionHeader, type RumorRecord, type RunTrace, type SceneRecord, type ThreadRecord, type UiTheme, type WorldMetric, type WorldbookTarget } from '@/storage/schema';
import {
  applyWorldInjection,
  buildWorldLoreSourceFromCatalog,
  createStFilesTransport,
  currentChatId,
  fillChatInput,
  isCurrentChat,
  loadGlobalSettings,
  loadOrbPosition,
  mountHostMenuEntry,
  readCurrentChatContext,
  readMessageResources,
  readWorldLoreCatalog,
  saveGlobalSettings,
  saveOrbPosition,
  subscribeHostEvents,
  type OrbPosition,
} from '@/host/st-host';
import NowPage from './pages/NowPage.vue';
import DirectorPage from './pages/DirectorPage.vue';
import CharactersPage from './pages/CharactersPage.vue';
import WorldPage from './pages/WorldPage.vue';
import GraphMemoryPage from './pages/GraphMemoryPage.vue';
import TraceSettingsPage from './pages/TraceSettingsPage.vue';
import { recallCounts, UI_THEME_LABEL, UI_THEME_OPTIONS, WORLDBOOK_TARGET_LABEL } from './labels';

const props = defineProps<{
  engine: WorldEngine; director?: DirectorEngine; hostFetch?: typeof fetch; delivery?: ReturnType<typeof createDirectorDelivery>;
}>();

const TABS = [
  { id: 'now', label: '此刻', short: '此刻' },
  { id: 'characters', label: '人物', short: '人物' },
  { id: 'world', label: '世界', short: '世界' },
  { id: 'graph', label: '关系与记忆', short: '记忆' },
  { id: 'director', label: '导演', short: '导演' },
  { id: 'trace', label: '轨迹与设置', short: '设置' },
] as const;
type TabId = (typeof TABS)[number]['id'];
const visibleTabs = computed(() => TABS.filter(tab => tab.id !== 'director' || props.director));

const open = ref(false);
const orbEl = ref<HTMLButtonElement | null>(null);
const shellEl = ref<HTMLElement | null>(null);
const mainEl = ref<HTMLElement | null>(null);
const ready = ref(false);
const activeTab = ref<TabId>('now');
const focusCharacterId = ref<string | null>(null);
const themeSheetOpen = ref(false);
const immersive = ref(true);
const busy = ref(false);
const progressText = ref('');
const progressIsError = ref(false);
const testingLlm = ref(false);
const globalSettings = ref<GlobalSettings>(loadGlobalSettings());
watch(globalSettings, (settings) => props.engine.setDefaultChatSwitches(settings.default_chat_switches), {
  immediate: true, flush: 'sync',
});
const uiTheme = computed<UiTheme>(() => globalSettings.value.ui_theme ?? 'auto');
const pluginEnabled = computed(() => globalSettings.value.enabled !== false);
const llmConfig = computed<LlmConfig>(() => globalSettings.value.llm);
const backstageLlmConfig = computed<LlmConfig | undefined>(() => globalSettings.value.backstage_llm);
const memoryConfig = computed<MemoryRuntimeConfig>(() => globalSettings.value.memory);
const modelCandidates = ref<string[]>([]);
const backstageModelCandidates = ref<string[]>([]);
const fetchingModels = ref(false);
const fetchingBackstageModels = ref(false);
const lastSkip = ref<{ time: number; floor?: number; reason: string } | null>(null);
const lastRecall = ref<MainAiRecallSnapshot | null>(null);
const recallRefreshing = ref(false);
const recallLive = ref<{ stage: string; startedAt: number } | null>(null);
const recallElapsedSec = ref(0);
let recallClockTimer: ReturnType<typeof setInterval> | null = null;
let lastRecallRunStartedAt = 0;
const recallStatusText = computed(() =>
  recallLive.value ? `正在找记忆 · ${recallLive.value.stage} · ${recallElapsedSec.value.toFixed(1)}s` : '',
);
function stopRecallClock(): void {
  if (recallClockTimer) { clearInterval(recallClockTimer); recallClockTimer = null; }
  recallLive.value = null;
  recallElapsedSec.value = 0;
}
function updateRecallLive(active: boolean, stage?: string, startedAt?: number): void {
  if (!active) { stopRecallClock(); return; }
  const baseStart = startedAt ?? recallLive.value?.startedAt ?? Date.now();
  lastRecallRunStartedAt = baseStart;
  recallLive.value = { stage: stage || '检索中', startedAt: baseStart };
  recallElapsedSec.value = Math.max(0, (Date.now() - baseStart) / 1000);
  if (!recallClockTimer) {
    recallClockTimer = setInterval(() => {
      if (!recallLive.value) { stopRecallClock(); return; }
      recallElapsedSec.value = Math.max(0, (Date.now() - recallLive.value.startedAt) / 1000);
    }, 100);
  }
}
const syncStatusText = ref('');
const syncConflict = ref<{ local_head: string | null; remote_head: string | null } | null>(null);
const remoteUpdateAvailable = ref(false);
const bootstrapCatalog = shallowRef<(BootstrapLoreCatalog & { chatId: string }) | null>(null);
const bootstrapTemplate = ref<BootstrapTemplate | null>(null);
const bootstrapSelectedKeys = ref<string[]>([]);
const bootstrapExcludedReasons = ref<Record<string, string>>({});
const bootstrapAiBusy = ref(false);
const bootstrapHasSavedSelection = ref(false);
type BootstrapRun = { chatId: string; title: string; source: BootstrapSource };
const bootstrapResumeState = shallowRef<BootstrapRun & {
  completedOutputs: BootstrapCheckpoint;
  totalBatches: number;
  error: string;
} | null>(null);
const bootstrapResumeInfo = computed(() =>
  bootstrapResumeState.value && bootstrapResumeState.value.chatId === chat.value?.chat_id
    ? {
        completed: bootstrapResumeState.value.completedOutputs.length,
        total: bootstrapResumeState.value.totalBatches,
        error: bootstrapResumeState.value.error,
      }
    : null,
);
const bootstrapTemplateInfo = computed(() => {
  const t = bootstrapTemplate.value;
  if (!t) return null;
  let changed = false;
  if (bootstrapCatalog.value && t.source_hash) {
    const src = buildWorldLoreSourceFromCatalog(bootstrapCatalog.value, new Set(bootstrapSelectedKeys.value));
    changed = computeBootstrapSourceHash(src, Boolean(chat.value?.switches.skills)) !== t.source_hash;
  }
  const npcs = t.snapshot.entities.filter((e) => e.kind === 'npc').length;
  const regions = t.snapshot.entities.filter((e) => e.kind === 'region').length;
  return { charName: t.char_name || t.char_key, npcs, regions, createdAt: t.created_at, changed };
});
const unprocessedAiFloors = ref<number[]>([]);

const toast = ref<{ text: string; tone: 'info' | 'warn' | 'error'; tab?: TabId } | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function showToast(text: string, tone: 'info' | 'warn' | 'error' = 'info', tab?: TabId): void {
  if (toastTimer) clearTimeout(toastTimer);
  toast.value = { text, tone, tab };
  if (tone !== 'error') {
    toastTimer = setTimeout(() => {
      toast.value = null;
      toastTimer = null;
    }, 5000);
  }
}

function dismissToast(): void {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  toast.value = null;
}

function openFromToast(): void {
  const targetTab = toast.value?.tab;
  dismissToast();
  if (targetTab) activeTab.value = targetTab;
  open.value = true;
}

const orbPos = ref<OrbPosition | null>(loadOrbPosition());
const viewportTick = ref(0);
let orbDragState: { pointerId: number; startX: number; startY: number; origX: number; origY: number; threshold: number; moved: boolean } | null = null;
let suppressOrbClickUntil = 0;
const orbStyle = computed(() =>
  orbPos.value ? { left: `${orbPos.value.x}px`, top: `${orbPos.value.y}px`, right: 'auto', bottom: 'auto' } : {},
);
/** 桌面端提示条自动跟随悬浮球（支持自由拖拽与外部收纳球实时定位；手机/平板由 CSS 固定在顶栏安全区） */
const toastStyle = computed(() => {
  void viewportTick.value;
  void toast.value;
  void recallLive.value;
  const vw = window.visualViewport?.width ?? window.innerWidth;
  const vh = window.visualViewport?.height ?? window.innerHeight;
  if (vw <= 900 || globalSettings.value.hide_orb) return {};
  const rect = orbEl.value?.getBoundingClientRect();
  const ox = orbPos.value && !orbEl.value?.hasAttribute('data-fd-docked') ? orbPos.value.x : (rect?.left ?? vw - 66);
  const oy = orbPos.value && !orbEl.value?.hasAttribute('data-fd-docked') ? orbPos.value.y : (rect?.top ?? vh - 140);
  const ow = rect?.width || 42;
  const oh = rect?.height || 42;
  const top = Math.max(10, Math.min(vh - 50, Math.round(oy + Math.max(0, (oh - 34) / 2))));
  return ox + ow / 2 < vw / 2
    ? { left: `${Math.min(vw - 200, Math.round(ox + ow + 10))}px`, right: 'auto', top: `${top}px`, bottom: 'auto' }
    : { right: `${Math.max(10, Math.round(vw - ox + 10))}px`, left: 'auto', top: `${top}px`, bottom: 'auto' };
});
function clampOrbPos(x: number, y: number): OrbPosition {
  const vw = window.visualViewport?.width ?? window.innerWidth;
  const vh = window.visualViewport?.height ?? window.innerHeight;
  const ow = orbEl.value?.offsetWidth || 44;
  const oh = orbEl.value?.offsetHeight || 44;
  return { x: Math.max(8, Math.min(Math.max(8, vw - ow - 8), x)), y: Math.max(8, Math.min(Math.max(8, vh - oh - 8), y)) };
}
function onWindowResize(): void {
  viewportTick.value++;
  if (!orbPos.value) return;
  const clamped = clampOrbPos(orbPos.value.x, orbPos.value.y);
  if (clamped.x !== orbPos.value.x || clamped.y !== orbPos.value.y) orbPos.value = clamped;
}

function onOrbPointerDown(ev: PointerEvent): void {
  if (ev.button !== 0 || !orbEl.value || orbEl.value.hasAttribute('data-fd-docked')) return;
  const rect = orbEl.value.getBoundingClientRect();
  orbDragState = {
    pointerId: ev.pointerId,
    startX: ev.clientX,
    startY: ev.clientY,
    origX: rect.left,
    origY: rect.top,
    threshold: ev.pointerType === 'touch' ? 12 : 6,
    moved: false,
  };
}

function onOrbPointerMove(ev: PointerEvent): void {
  if (!orbDragState || ev.pointerId !== orbDragState.pointerId) return;
  const dx = ev.clientX - orbDragState.startX;
  const dy = ev.clientY - orbDragState.startY;
  if (!orbDragState.moved && Math.hypot(dx, dy) > orbDragState.threshold) {
    orbDragState.moved = true;
    try { orbEl.value?.setPointerCapture?.(ev.pointerId); } catch {}
  }
  if (orbDragState.moved) {
    orbPos.value = clampOrbPos(orbDragState.origX + dx, orbDragState.origY + dy);
  }
}

function onOrbPointerUp(ev: PointerEvent): void {
  if (!orbDragState || ev.pointerId !== orbDragState.pointerId) return;
  const wasMoved = orbDragState.moved;
  orbDragState = null;
  try {
    if (orbEl.value?.hasPointerCapture?.(ev.pointerId)) orbEl.value.releasePointerCapture(ev.pointerId);
  } catch {}
  if (wasMoved && orbPos.value) {
    suppressOrbClickUntil = Date.now() + 350;
    saveOrbPosition(orbPos.value);
  }
}

function onOrbClick(): void {
  if (Date.now() < suppressOrbClickUntil) {
    suppressOrbClickUntil = 0;
    return;
  }
  open.value = !open.value;
}

const chat = ref<ChatMeta | null>(null);
const controls = useDirectorUi(props.director, chat, globalSettings, setProgress, props.hostFetch, props.delivery);
const { snapshot: directorState, runtime: directorRuntime, enabled: directorEnabled, models: directorModels } = controls;
const directorBusy = computed(() => busy.value || !pluginEnabled.value || !chat.value ||
  controls.fetching.value || Boolean(directorState.value?.busy));
const revisions = shallowRef<RevisionHeader[]>([]);
const rawRevision = shallowRef<Revision | null>(null);
/** 合并聊天级单份头像后的当前展示快照（仅叠加当前这一份 head，绝不污染数百份历史快照） */
const revision = computed<Revision | null>(() => {
  const rev = rawRevision.value;
  if (!rev) return null;
  const avatars = chat.value?.entity_avatars;
  if (!avatars || Object.keys(avatars).length === 0) return rev;
  let changed = false;
  const entities = rev.snapshot.entities.map((e) => {
    const av = avatars[e.entity_id];
    if (av && e.avatar_ref !== av) {
      changed = true;
      return { ...e, avatar_ref: av };
    }
    return e;
  });
  return changed ? { ...rev, snapshot: { ...rev.snapshot, entities } } : rev;
});
const memories = shallowRef<MemoryRecord[]>([]);
const factionDecisions = computed(() => {
  if (!chat.value?.switches.faction_turn) return [];
  return memories.value.filter(m => !m.invalidated_rev_ids.length && m.concepts.includes(FACTION_DECISION_CONCEPT));
});
const scenes = shallowRef<SceneRecord[]>([]);
const traces = shallowRef<RunTrace[]>([]);

let epoch = 0;
let refreshSeq = 0;
let pendingSwipe: symbol | null = null;
let toggleEnabledInFlight = false;
let pendingAutoRun = false;
let abortCtrl: AbortController | null = null;
let autoTimer: ReturnType<typeof setTimeout> | null = null;
let bootRetryTimer: ReturnType<typeof setTimeout> | null = null;
let disposeEvents: (() => void) | null = null;
let disposeRecallEvent: (() => void) | null = null;
let disposeRecallProgressEvent: (() => void) | null = null;
let disposeStage1Event: (() => void) | null = null;
let disposeMutatedEvent: (() => void) | null = null;
let disposeMenuEntry: (() => void) | null = null;
const syncCtrl = createAutoSyncController({
  repo: props.engine.repo,
  transport: createStFilesTransport(),
  isEnabled: () => pluginEnabled.value && Boolean(globalSettings.value.auto_sync),
  isBusy: () => busy.value || bootstrapAiBusy.value,
  getCurrentChatId: currentChatId,
  onState: (chatId, patch) => {
    if (currentChatId() !== chatId) return;
    if (patch.statusText !== undefined) syncStatusText.value = patch.statusText;
    if (patch.conflict !== undefined) syncConflict.value = patch.conflict;
    if (patch.remoteUpdateAvailable !== undefined) remoteUpdateAvailable.value = patch.remoteUpdateAvailable;
    if (patch.toast && !open.value) showToast(patch.toast.text, patch.toast.tone, 'trace');
  },
  onPulled: async (chatId) => {
    props.director?.notifyExternalReplacement(chatId);
    if (currentChatId() !== chatId) return;
    controls.cancelGeneration();
    await refresh();
    if (currentChatId() === chatId) await props.engine.syncWorldbookForChat(chatId);
  },
  onTemplatePulled: (tpl) => {
    if (readCurrentChatContext()?.charKey === tpl.char_key) bootstrapTemplate.value = tpl;
  },
});
const onVisibilityChange = () => { if (document.visibilityState === 'hidden') void syncCtrl.flushPending(); };
watch(busy, (b) => { if (!b) syncCtrl.notifyIdle(); });

function setProgress(msg: string, isError = false): void {
  progressText.value = msg;
  progressIsError.value = isError;
}

async function runUiAction(label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    setProgress(`${label}失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

const firstUnread = computed(() => {
  const rev = revision.value;
  if (!rev) return;
  return unreadReaches(immersive.value ? publicKnowledge(rev, chat.value?.comm_speed).entities : rev.snapshot.entities)[0];
});
const hasUnreadReach = computed(() => Boolean(firstUnread.value));

const sideSummary = computed(() => {
  if (!pluginEnabled.value) return '已全局暂停 · 零模型调用';
  const floorText = revision.value ? `第 ${revision.value.floor} 楼` : '待推演';
  const targetShort = (WORLDBOOK_TARGET_LABEL[globalSettings.value.worldbook_target] || '原生内存').replace(/注入$/, '');
  return `${floorText} · ${targetShort} · ${immersive.value ? '沉浸见闻' : '上帝视角'}`;
});

function onSaveUiTheme(theme: UiTheme): void {
  themeSheetOpen.value = false;
  persistSettings(
    { ...globalSettings.value, ui_theme: theme },
    `界面主题已切至：${UI_THEME_LABEL[theme]}`,
  );
}

function openCharacterCard(entityId?: string): void {
  focusCharacterId.value = entityId ?? null;
  activeTab.value = 'characters';
}

const worldbookPreview = computed(() =>
  open.value &&
  activeTab.value === 'trace' &&
  pluginEnabled.value &&
  globalSettings.value.worldbook_target !== 'off' &&
  revision.value
    ? projectWorldbookEntries(revision.value, {
        hideWriterSchemes: immersive.value,
        directorEnabled: directorEnabled.value,
        directorGuidance: directorState.value && renderDirectorMainPrompt(
          directorState.value.ledger ?? createEmptyDirectorLedgerState(), globalSettings.value.director,
          directorRuntime.value, directorEnabled.value,
        ),
        stanceEnabled: chat.value?.switches.stance ?? true,
        physiologyEnabled: Boolean(chat.value?.switches.physiology),
        skillsEnabled: Boolean(chat.value?.switches.skills),
        commSpeed: chat.value?.comm_speed,
        pinnedMemories: memories.value
          .filter(
            (m) =>
              m.pinned &&
              m.kind !== 'reflection' &&
              m.visibility !== 'secret' &&
              !(m.invalidated_rev_ids?.length),
          )
          .sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at),
        chronicleIndex: memories.value
          .filter(
            (m) =>
              isNarrativeRecord(m) &&
              !(m.invalidated_rev_ids?.length),
          )
          .sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at),
        recalledMemories:
          lastRecall.value && lastRecall.value.chatId === chat.value?.chat_id
            ? lastRecall.value.recalledMemories
            : [],
      })
    : [],
);

function invalidateInFlight(): void {
  epoch++;
  pendingSwipe = null;
  pendingAutoRun = false;
  if (autoTimer) {
    clearTimeout(autoTimer);
    autoTimer = null;
  }
  abortCtrl?.abort();
  abortCtrl = null;
  busy.value = false;
  bootstrapAiBusy.value = false;
}

function finishRun(ticket: number): void {
  if (ticket !== epoch) return;
  busy.value = false;
  bootstrapAiBusy.value = false;
  abortCtrl = null;
  if (pendingAutoRun) {
    pendingAutoRun = false;
    scheduleAutoRun();
  }
}

function hasStage1ModelReady(settings = globalSettings.value): boolean {
  return Boolean(settings.llm.baseUrl.trim() && settings.llm.model.trim());
}

function syncEngineLlmCallers(settings: GlobalSettings): void {
  props.engine.setLlmCaller(createOpenAiCaller(settings.llm));
  props.engine.setModelName(settings.llm.model);
  const bs = settings.backstage_llm;
  if (bs?.baseUrl?.trim() && bs?.model?.trim()) {
    props.engine.setBackstageLlmCaller(createOpenAiCaller(bs));
    props.engine.setStage2ModelName(bs.model);
  } else {
    props.engine.setBackstageLlmCaller(undefined);
    props.engine.setStage2ModelName('');
  }
  props.engine.setMemoryConfig(settings.memory);
}

function probeRemoteSync(chatId: string, pushIfClean = false): void {
  const ctx = readCurrentChatContext();
  void syncCtrl.syncOnEnter(chatId, ctx?.chatId === chatId ? ctx.charKey : undefined, { pushIfClean });
}

function persistSettings(next: GlobalSettings, okMsg?: string): boolean {
  const saved = saveGlobalSettings(next);
  if (!saved) {
    setProgress('保存全局设置失败（浏览器存储空间可能已满），请清理空间或先导出备份', true);
    if (!open.value) showToast('保存全局设置失败：浏览器存储空间可能已满', 'error');
    return false;
  }
  globalSettings.value = next;
  syncEngineLlmCallers(next);
  if (okMsg) setProgress(okMsg);
  return true;
}

onErrorCaptured((err) => {
  console.error('[彼方世界] 面板页面渲染异常，已自动退回「此刻」页:', err);
  activeTab.value = 'now';
  open.value = false;
  const msg = `页面渲染异常已安全退回首页：${err instanceof Error ? err.message : String(err)}`;
  setProgress(msg, true);
  showToast(msg, 'error', 'now');
  return false;
});

async function refresh(): Promise<void> {
  const seq = ++refreshSeq;
  try {
    const ctx = readCurrentChatContext();
    if (!ctx) return;
    const meta = await props.engine.ensureChat(ctx.chatId, ctx.title);
    if (seq !== refreshSeq || currentChatId() !== ctx.chatId) return;
    const [headers, head] = await Promise.all([
      props.engine.repo.listRevisionHeaders(ctx.chatId),
      meta.head_rev_id ? props.engine.repo.getRevision(meta.head_rev_id) : Promise.resolve(null),
    ]);
    if (seq !== refreshSeq || currentChatId() !== ctx.chatId) return;
    const ancestors = head ? collectAncestorRevIds(headers, head.rev_id) : new Set<string>();
    const [mems, roundScenes, trs] = await Promise.all([
      head
        ? props.engine.repo.listMemories(ctx.chatId, {
            revIds: ancestors,
            maxRevealOrder: head.story_order,
          })
        : Promise.resolve<MemoryRecord[]>([]),
      head
        ? props.engine.repo.listScenes(ctx.chatId, head.rev_id)
        : Promise.resolve<SceneRecord[]>([]),
      props.engine.repo.listRunTraces(ctx.chatId, 30),
    ]);
    if (seq !== refreshSeq || currentChatId() !== ctx.chatId) return;
    chat.value = meta;
    revisions.value = [...headers].sort((a, b) => b.floor - a.floor || b.created_at - a.created_at);
    rawRevision.value = head;
    if (head) {
      onCloseBootstrapPicker();
      bootstrapResumeState.value = null;
    }
    // 分支级双时态视图：仅将指向当前祖先链的失效标记视为失效，防回滚/切 swipe 后界面隐藏已复活记忆
    memories.value = mems.map((m) =>
      isMemoryInvalidatedInBranch(m, ancestors)
        ? m
        : { ...m, invalidated_rev_ids: [] },
    );
    scenes.value = roundScenes;
    traces.value = trs;
    const baseFloor = Math.max(head?.floor ?? 0, meta.cleared_after_floor ?? 0);
    unprocessedAiFloors.value = ctx.messages.filter((m) => !m.isUser && m.floor > 0 && m.floor > baseFloor).map((m) => m.floor);
    if (ctx.charKey) {
      const tpl = head ? await props.engine.seedBootstrapTemplateFromChat(ctx.chatId, ctx.charKey, ctx.title) : await props.engine.getBootstrapTemplate(ctx.charKey);
      if (seq === refreshSeq && isCurrentChat(ctx.chatId, ctx.charKey)) bootstrapTemplate.value = tpl;
    } else bootstrapTemplate.value = null;
  } catch (err) {
    if (seq !== refreshSeq) return;
    // 读不出来时要说出来，而不是让界面一直停在空状态
    setProgress(`读取世界数据失败：${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    if (seq === refreshSeq) ready.value = true;
  }
}

async function runUpdate(manual = true): Promise<void> {
  if (!pluginEnabled.value) {
    if (manual) setProgress('彼方世界已全局关闭，请先开启顶栏总开关', true);
    return;
  }
  if (busy.value || bootstrapAiBusy.value) {
    if (!manual) pendingAutoRun = true;
    return;
  }
  const ctx = readCurrentChatContext();
  if (!ctx || ctx.messages.length === 0) return;
  if (!hasStage1ModelReady()) {
    setProgress('请先在「轨迹与设置」填写主接口地址与模型名，或开启复用酒馆主接口', true);
    if (manual) activeTab.value = 'trace';
    else if (!open.value) showToast('请先配置主接口模型再运行推演', 'warn', 'trace');
    return;
  }

  // 同步锁住 busy，防止两次快速点击或自动事件在首个 await 前并重入
  const ticket = epoch;
  const startedChatId = ctx.chatId;
  busy.value = true;
  abortCtrl = new AbortController();

  try {
    const meta = await props.engine.ensureChat(startedChatId, ctx.title);
    if (ticket !== epoch || currentChatId() !== startedChatId) return;
    if (!manual && !meta.switches.auto_update) return;

    const aiMessages = ctx.messages.filter((m) => !m.isUser);
    const targetList =
      !manual && meta.switches.lag_one_floor ? aiMessages.slice(0, -1) : aiMessages;
    const latestAi = targetList[targetList.length - 1];
    if (!latestAi) return;

    const headers = await props.engine.repo.listRevisionHeaders(startedChatId);
    if (ticket !== epoch || currentChatId() !== startedChatId) return;
    const boundary = floorBoundary(headers, meta, latestAi.floor);
    const head = headers.find(h => h.rev_id === meta.head_rev_id);
    const floorPayload = packBranchFloor(ctx.messages, boundary, latestAi.floor, {
      savedHash: head?.floor === latestAi.floor ? head.floor_content_hash : undefined,
    });
    const baseFloor = Math.max(head?.floor ?? 0, meta.cleared_after_floor ?? 0);
    const unprocessedAi = targetList.filter((m) => m.floor > 0 && m.floor > baseFloor);

    // 自动触发走严格幂等守卫（开场白 / 字数闸 / 频率闸 / 重复楼层 / 非最新楼层）
    if (!manual) {
      const guard = await props.engine.shouldAutoRun({
        chatId: startedChatId,
        floor: latestAi.floor,
        swipeId: latestAi.swipeId,
        text: latestAi.text,
        contentHash: floorContentHash(floorPayload),
        unprocessedAiCount: unprocessedAi.length,
      });
      if (ticket !== epoch || currentChatId() !== startedChatId) return;
      if (!guard.ok) {
        lastSkip.value = { time: Date.now(), floor: latestAi.floor, reason: guard.reason };
        if (!open.value && !guard.reason.includes('已推演过') && !guard.reason.includes('开场白')) {
          showToast(`第 ${latestAi.floor} 楼跳过：${guard.reason}`, 'info', 'trace');
        }
        return;
      }
      lastSkip.value = null;
    }

    const needBootstrap = !meta.head_rev_id && !meta.bootstrapped_at;

    setProgress('正在准备推演…');
    syncEngineLlmCallers(globalSettings.value);

    let bootstrapSource = undefined;
    if (needBootstrap) {
      const catalog = await readWorldLoreCatalog();
      if (ticket !== epoch || !isCurrentChat(startedChatId, ctx.charKey) || catalog?.char_key !== ctx.charKey) return;
      if (catalog) {
        const saved = globalSettings.value.bootstrap_lore_selection[catalog.char_key];
        if (Array.isArray(saved)) {
          bootstrapSource = buildWorldLoreSourceFromCatalog(catalog, new Set(saved));
        } else {
          const defaultCandidates = catalog.entries.filter((e) => e.default_selected);
          if (defaultCandidates.length > 0) {
            setProgress('首次建档 · 正在用 AI 剔除非设定世界书条目…');
            try {
              const filtered = await props.engine.selectBootstrapLoreWithAi(
                defaultCandidates,
                abortCtrl.signal,
              );
              if (ticket !== epoch || !isCurrentChat(startedChatId, ctx.charKey)) return;
              persistSettings({
                ...globalSettings.value,
                bootstrap_lore_selection: {
                  ...globalSettings.value.bootstrap_lore_selection,
                  [catalog.char_key]: filtered.selectedKeys,
                },
              });
              bootstrapSource = buildWorldLoreSourceFromCatalog(
                catalog,
                new Set(filtered.selectedKeys),
              );
            } catch (filterErr) {
              if (ticket !== epoch || !isCurrentChat(startedChatId, ctx.charKey)) return;
              if (abortCtrl.signal.aborted) throw filterErr;
              console.warn('[彼方世界] 自动 AI 筛选世界书条目失败，已回退默认勾选:', filterErr);
              bootstrapSource = buildWorldLoreSourceFromCatalog(catalog);
            }
          } else {
            bootstrapSource = buildWorldLoreSourceFromCatalog(catalog);
          }
        }
      }
    }
    const roundRes = await props.engine.runRound({
      chatId: startedChatId,
      floor: latestAi.floor,
      swipeId: latestAi.swipeId,
      ...floorPayload,
      playerName: ctx.playerName,
      playerPersona: ctx.playerPersona,
      bootstrapSource,
      bootstrapMaxBatchChars: globalSettings.value.bootstrap_batch_chars,
      signal: abortCtrl.signal,
      onProgress: (stage) => {
        if (ticket === epoch) setProgress(stage);
      },
    });
    if (ticket !== epoch || currentChatId() !== startedChatId) return;
    setProgress('本轮推演已完成');
    await refresh();
    if (!open.value && revision.value?.rev_id === roundRes.revision.rev_id) {
      if (roundRes.trace.degrade_reasons.length > 0) {
        showToast(`第 ${latestAi.floor} 楼推演降级：${roundRes.trace.degrade_reasons[0]}`, 'warn', 'trace');
      } else if (firstUnread.value) {
        showToast(`收到 ${firstUnread.value.name} 的彼方来信`, 'info', 'now');
      }
    }
  } catch (err) {
    if (ticket !== epoch) return;
    const errMsg = `推演失败：${err instanceof Error ? err.message : String(err)}`;
    setProgress(errMsg, true);
    if (!open.value) showToast(errMsg, 'error', 'trace');
    await refresh();
  } finally {
    finishRun(ticket);
  }
}

async function onBatchCatchup(payload: { startFloor: number; batchSize: number }): Promise<void> {
  if (!pluginEnabled.value || busy.value || bootstrapAiBusy.value) return;
  const ctx = readCurrentChatContext();
  if (!ctx) return;
  if (!hasStage1ModelReady()) {
    setProgress('请先在「轨迹与设置」填写主接口地址与模型名', true);
    activeTab.value = 'trace';
    return;
  }

  const targetFloors = ctx.messages
    .filter((m) => !m.isUser && m.floor >= payload.startFloor && m.floor > 0)
    .map((m) => m.floor);
  if (targetFloors.length === 0) return;

  const ticket = epoch;
  const startedChatId = ctx.chatId;
  busy.value = true;
  abortCtrl = new AbortController();
  syncEngineLlmCallers(globalSettings.value);

  try {
    const meta = await props.engine.ensureChat(startedChatId, ctx.title);
    if (ticket !== epoch || currentChatId() !== startedChatId) return;
    if (!meta.head_rev_id && !meta.bootstrapped_at) {
      const catalog = await readWorldLoreCatalog();
      if (ticket !== epoch || !isCurrentChat(startedChatId, ctx.charKey) || catalog?.char_key !== ctx.charKey) return;
      if (catalog) {
        const saved = globalSettings.value.bootstrap_lore_selection[catalog.char_key];
        const source = buildWorldLoreSourceFromCatalog(
          catalog,
          Array.isArray(saved) ? new Set(saved) : undefined,
        );
        await props.engine.bootstrapWorld({
          chatId: startedChatId,
          expectedHeadRevId: null,
          title: ctx.title,
          source,
          reuseTemplate: true,
          maxBatchChars: globalSettings.value.bootstrap_batch_chars,
          signal: abortCtrl.signal,
          onProgress: (stage) => {
            if (ticket === epoch) setProgress(`补录前建档 · ${stage}`);
          },
        });
      }
    }

    const batchSize = Math.max(1, Math.min(10, Math.round(payload.batchSize) || 1));
    const groups: number[][] = [];
    for (let i = 0; i < targetFloors.length; i += batchSize) {
      groups.push(targetFloors.slice(i, i + batchSize));
    }

    const headers = await props.engine.repo.listRevisionHeaders(startedChatId);
    let boundary = floorBoundary(headers, meta, targetFloors[0]);
    let doneCount = 0;
    for (let idx = 0; idx < groups.length; idx++) {
      if (ticket !== epoch || currentChatId() !== startedChatId || abortCtrl.signal.aborted) break;
      const freshCtx = readCurrentChatContext();
      if (!freshCtx || freshCtx.chatId !== startedChatId) break;
      const group = groups[idx];
      const endFloor = group[group.length - 1];
      const endMsg = freshCtx.messages.find((m) => m.floor === endFloor);
      if (!endMsg) continue;
      const floorPayload = packBranchFloor(freshCtx.messages, boundary, endFloor, { firstAiFloor: group[0] });
      setProgress(
        `批量补录 (${idx + 1}/${groups.length}) · 第 ${group[0]}–${endFloor} 楼…`,
      );
      const { revision: saved } = await props.engine.runRound({
        chatId: startedChatId,
        floor: endFloor,
        swipeId: endMsg.swipeId,
        ...floorPayload,
        playerName: freshCtx.playerName,
        playerPersona: freshCtx.playerPersona,
        signal: abortCtrl.signal,
        onProgress: (stage) => {
          if (ticket === epoch) {
            setProgress(`批量补录 (${idx + 1}/${groups.length}) · ${stage}`);
          }
        },
      });
      boundary = { parent: saved, from: saved.floor };
      doneCount += group.length;
      await refresh();
    }
    if (ticket === epoch && currentChatId() === startedChatId) {
      setProgress(`批量补录完成：已处理 ${doneCount} 条历史楼层`);
    }
  } catch (err) {
    if (ticket !== epoch) return;
    setProgress(`批量补录中止（已完成楼层已保留）：${err instanceof Error ? err.message : String(err)}`, true);
    await refresh();
  } finally {
    finishRun(ticket);
  }
}

async function onOpenBootstrapPicker(): Promise<void> {
  if (busy.value || bootstrapAiBusy.value) return;
  const ctx = readCurrentChatContext(), ticket = epoch;
  if (!ctx?.charKey) return setProgress('当前聊天或角色信息尚未就绪', true);
  const [catalog, template] = await Promise.all([readWorldLoreCatalog(), props.engine.getBootstrapTemplate(ctx.charKey)]);
  if (ticket !== epoch || busy.value || rawRevision.value || !catalog || catalog.char_key !== ctx.charKey || !isCurrentChat(ctx.chatId, ctx.charKey)) return;
  const saved = globalSettings.value.bootstrap_lore_selection[catalog.char_key];
  const validKeys = new Set(catalog.entries.map((e) => e.entry_key));
  bootstrapHasSavedSelection.value = Array.isArray(saved);
  bootstrapSelectedKeys.value = Array.isArray(saved) ? saved.filter((k) => validKeys.has(k))
    : catalog.entries.filter((e) => e.default_selected).map((e) => e.entry_key);
  bootstrapExcludedReasons.value = {};
  bootstrapTemplate.value = template;
  bootstrapCatalog.value = { ...catalog, chatId: ctx.chatId };
}

function onCloseBootstrapPicker(): void {
  bootstrapCatalog.value = null;
  bootstrapExcludedReasons.value = {};
}

function onUpdateBootstrapSelection(keys: string[]): void {
  bootstrapSelectedKeys.value = [...new Set(keys)];
}

async function onAiFilterBootstrap(targetKeys: string[]): Promise<void> {
  if (!pluginEnabled.value) {
    setProgress('彼方世界已全局关闭，请先开启顶栏总开关', true);
    return;
  }
  if (busy.value || bootstrapAiBusy.value || !bootstrapCatalog.value) return;
  if (!hasStage1ModelReady()) {
    setProgress('请先在「轨迹与设置」填写主接口地址与模型名', true);
    activeTab.value = 'trace';
    return;
  }
  const targetSet = new Set(targetKeys);
  const catalog = bootstrapCatalog.value;
  if (!isCurrentChat(catalog.chatId, catalog.char_key)) return onCloseBootstrapPicker();
  const candidates = catalog.entries.filter((e) => targetSet.has(e.entry_key));
  if (candidates.length === 0) return;

  const ticket = epoch;
  bootstrapAiBusy.value = true;
  setProgress(`正在调用 AI 筛选 ${candidates.length} 条世界书设定…`);
  abortCtrl = new AbortController();
  syncEngineLlmCallers(globalSettings.value);
  try {
    const res = await props.engine.selectBootstrapLoreWithAi(candidates, abortCtrl.signal);
    if (ticket !== epoch || bootstrapCatalog.value !== catalog || !isCurrentChat(catalog.chatId, catalog.char_key)) return;
    const nextSelected = new Set(bootstrapSelectedKeys.value.filter((k) => !targetSet.has(k)));
    for (const k of res.selectedKeys) nextSelected.add(k);
    bootstrapSelectedKeys.value = [...nextSelected];
    bootstrapExcludedReasons.value = {
      ...bootstrapExcludedReasons.value,
      ...res.excludedReasonsByKey,
    };
    setProgress(
      `AI 智能筛选完成：保留 ${res.keptCount} / ${res.totalCount} 条（仅在插件内生效，未改动酒馆世界书，请确认后建档）`,
    );
  } catch (err) {
    if (ticket !== epoch) return;
    setProgress(`AI 筛选失败（原勾选未改动）：${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    finishRun(ticket);
  }
}

async function executeBootstrapRun(run: BootstrapRun, previous?: BootstrapCheckpoint): Promise<void> {
  const ticket = epoch;
  const { chatId, source } = run;
  if (!isCurrentChat(chatId, source.charKey)) return;
  const completed = bootstrapCheckpoint(globalSettings.value.bootstrap_batch_chars, previous);
  let totalBatches = bootstrapResumeState.value?.totalBatches ?? 0;
  bootstrapResumeState.value = null;
  busy.value = true;
  setProgress(completed.length ? `继续冷启动剩余批次（已保留 ${completed.length} 批）…`
    : previous ? '分批设置已变化，正在重新读取全部设定…' : `正在读取角色卡与 ${source.entries.length} 条世界书初始化世界…`);
  abortCtrl = new AbortController();
  syncEngineLlmCallers(globalSettings.value);
  try {
    const { result } = await props.engine.bootstrapWorld({
      ...run,
      expectedHeadRevId: null,
      maxBatchChars: completed.maxBatchChars,
      resumeOutputs: completed,
      onBatchComplete: (_idx, out, total) => {
        completed.push(out);
        totalBatches = total;
      },
      signal: abortCtrl.signal,
      onProgress: (stage) => {
        if (ticket === epoch) setProgress(stage);
      },
    });
    if (ticket !== epoch || !isCurrentChat(chatId, source.charKey)) return;
    setProgress(result.notes[0] ?? '世界冷启动初始化已完成');
    await refresh();
  } catch (err) {
    if (ticket !== epoch || !isCurrentChat(chatId, source.charKey)) return;
    if (err instanceof BootstrapBatchError) {
      bootstrapResumeState.value = { ...run, completedOutputs: err.completedOutputs, totalBatches: err.totalBatches, error: err.message };
      setProgress(err.message, true);
    } else if (completed.length && abortCtrl?.signal.aborted) {
      bootstrapResumeState.value = { ...run, completedOutputs: completed, totalBatches, error: '已手动中断，可点击继续剩余批次' };
      setProgress(`已中断冷启动，已保留 ${completed.length} 批结果`);
    } else {
      setProgress(`初始化失败：${err instanceof Error ? err.message : String(err)}`, true);
    }
    await refresh();
  } finally {
    finishRun(ticket);
  }
}

async function onReuseBootstrapTemplate(): Promise<void> {
  const ctx = pluginEnabled.value && !busy.value && !bootstrapAiBusy.value ? readCurrentChatContext() : null;
  if (!ctx?.charKey) return;
  const ticket = epoch; busy.value = true;
  try {
    const picked = bootstrapCatalog.value;
    if (picked && picked.chatId !== ctx.chatId) return onCloseBootstrapPicker();
    const catalog = picked ?? await readWorldLoreCatalog();
    if (ticket !== epoch || !catalog || catalog.char_key !== ctx.charKey || !isCurrentChat(ctx.chatId, ctx.charKey)) return;
    const saved = picked ? bootstrapSelectedKeys.value : globalSettings.value.bootstrap_lore_selection[catalog.char_key];
    const source = buildWorldLoreSourceFromCatalog(catalog, Array.isArray(saved) ? new Set(saved) : undefined);
    bootstrapCatalog.value = null; bootstrapResumeState.value = null;
    const ctrl = abortCtrl = new AbortController();
    await runUiAction('复用同卡冷启动初档', async () => {
      const { result } = await props.engine.bootstrapWorld({
        chatId: ctx.chatId, title: ctx.title, source, reuseTemplate: true, expectedHeadRevId: null, signal: ctrl.signal,
      });
      if (ticket !== epoch || !isCurrentChat(ctx.chatId, ctx.charKey)) return;
      setProgress(result.notes[0] ?? '已复用同卡冷启动初档'); await refresh();
    });
  } finally { finishRun(ticket); }
}

async function onConfirmBootstrap(): Promise<void> {
  if (!pluginEnabled.value) {
    setProgress('彼方世界已全局关闭，请先开启顶栏总开关');
    return;
  }
  if (busy.value || bootstrapAiBusy.value || !bootstrapCatalog.value) return;
  const ctx = readCurrentChatContext(), catalog = bootstrapCatalog.value;
  if (!ctx || ctx.chatId !== catalog.chatId || ctx.charKey !== catalog.char_key) return onCloseBootstrapPicker();
  if (!hasStage1ModelReady()) {
    setProgress('请先在「轨迹与设置」填写主接口地址与模型名', true);
    activeTab.value = 'trace';
    return;
  }
  const pickedKeys = [...bootstrapSelectedKeys.value];
  persistSettings({
    ...globalSettings.value,
    bootstrap_lore_selection: {
      ...globalSettings.value.bootstrap_lore_selection,
      [catalog.char_key]: pickedKeys,
    },
  });
  const source = buildWorldLoreSourceFromCatalog(catalog, new Set(pickedKeys));
  onCloseBootstrapPicker();
  await executeBootstrapRun({ chatId: catalog.chatId, title: ctx.title, source });
}

async function onResumeBootstrap(): Promise<void> {
  if (!pluginEnabled.value || busy.value || bootstrapAiBusy.value) return;
  const state = bootstrapResumeState.value;
  if (!state) return;
  const { chatId, title, source, completedOutputs } = state;
  await executeBootstrapRun({ chatId, title, source }, completedOutputs);
}

function onDiscardBootstrapResume(): void {
  bootstrapResumeState.value = null;
}

function onSaveBootstrapBatchChars(chars: number): void {
  const safe = Math.max(10_000, Math.min(300_000, Math.round(chars) || 60_000));
  persistSettings({ ...globalSettings.value, bootstrap_batch_chars: safe }, `冷启动单批字数上限已设为 ${Math.round(safe / 1000)}k 字`);
}

async function onSaveInjectionPlacement(cfg: { position: InjectionPosition; depth: number; role: InjectionRole }): Promise<void> {
  await runUiAction('保存注入位置', async () => {
    const ok = persistSettings(
      { ...globalSettings.value, injection_position: cfg.position, injection_depth: Math.max(0, Math.min(20, Math.round(cfg.depth))), injection_role: cfg.role },
      '注入位置与深度已更新',
    );
    if (ok && pluginEnabled.value && chat.value) await props.engine.syncWorldbookForChat(chat.value.chat_id);
  });
}

function onToggleHideOrb(hide: boolean): void {
  persistSettings(
    { ...globalSettings.value, hide_orb: hide },
    hide ? '已隐藏页面悬浮球（可从酒馆扩展菜单打开彼方世界）' : '已显示页面悬浮球',
  );
}

function onResetOrbPos(): void {
  orbPos.value = null;
  saveOrbPosition(null);
  setProgress('已重置悬浮球到默认位置');
}

function onExportSettings(includeKeys: boolean): void {
  const copy = GlobalSettingsSchema.parse(globalSettings.value);
  if (!includeKeys) {
    copy.llm.apiKey = '';
    if (copy.backstage_llm) copy.backstage_llm.apiKey = '';
    if (copy.director_llm) copy.director_llm.apiKey = '';
    for (const key of Object.keys(copy.presets)) {
      copy.presets[key].apiKey = '';
    }
    if (copy.memory.embedding) copy.memory.embedding.apiKey = '';
    if (copy.memory.decisions) {
      copy.memory.decisions.keysRaw = '';
      if (copy.memory.decisions.fallbackLlm) copy.memory.decisions.fallbackLlm.apiKey = '';
    }
  }
  const blob = new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `elsewhere-settings${includeKeys ? '-with-keys' : ''}.json`;
  a.click();
  URL.revokeObjectURL(url);
  setProgress(includeKeys ? '已导出全局配置（含密钥）' : '已导出全局配置（已脱敏密钥）');
}

async function onImportSettings(file: File): Promise<void> {
  try {
    const raw = JSON.parse(await file.text());
    const parsed = GlobalSettingsSchema.parse(raw);
    if (!persistSettings(parsed, '已导入全局配置并生效')) return;
    if (!parsed.enabled) await disableExtension();
    else if (chat.value) await props.engine.syncWorldbookForChat(chat.value.chat_id);
  } catch (err) {
    setProgress(`导入全局配置失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function onSaveLlm(cfg: LlmConfig): void {
  const llm = {
    baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model,
    temperature: cfg.temperature ?? 0.3, maxTokens: cfg.maxTokens ?? 4096,
    ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
  };
  persistSettings({ ...globalSettings.value, llm }, '主接口配置已保存');
}

function onSaveBackstageLlm(cfg: LlmConfig | null): void {
  if (!cfg || !cfg.baseUrl.trim() || !cfg.model.trim()) {
    const next = { ...globalSettings.value };
    delete next.backstage_llm;
    persistSettings(next, '已关闭独立幕后模型（与主接口共用）');
    return;
  }
  const backstage_llm = {
    baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model,
    temperature: cfg.temperature ?? 0.45, maxTokens: cfg.maxTokens ?? 4096,
    ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
  };
  persistSettings({ ...globalSettings.value, backstage_llm }, '幕后推演独立模型已保存');
}

async function saveDirectorSettings(director: DirectorSettings, start = false) {
  if (!persistSettings({ ...globalSettings.value, director }, '导演偏好已保存')) return;
  const id = chat.value?.chat_id;
  if (!id || !pluginEnabled.value || !directorEnabled.value) return;
  await props.engine.syncWorldbookForChat(id);
  if (start && director.auto_orchestrate && chat.value?.chat_id === id && chat.value.head_rev_id) await controls.orchestrate();
}

function saveDirectorLlm(config?: LlmConfig) {
  const next = { ...globalSettings.value };
  if (config?.baseUrl.trim() && config.model.trim()) next.director_llm = config;
  else delete next.director_llm;
  persistSettings(next, next.director_llm ? '导演模型已保存' : '导演已改用主模型');
}

function onSaveMemoryCfg(cfg: MemoryRuntimeConfig): void {
  persistSettings({ ...globalSettings.value, memory: cfg }, '记忆增强配置已保存');
}

async function onSaveWorldbookTarget(target: WorldbookTarget): Promise<void> {
  await runUiAction('切换注入方式', async () => {
    const prevTarget = globalSettings.value.worldbook_target;
    if (!persistSettings({ ...globalSettings.value, worldbook_target: target }, `注入方式已切至：${WORLDBOOK_TARGET_LABEL[target]}`)) return;
    if (!pluginEnabled.value) return;
    if ((prevTarget === 'chat' || prevTarget === 'char_primary') && prevTarget !== target) {
      await applyWorldInjection([], 'off', '', {
        sweepStaleBooks: true,
        deleteEmptyChatBook: prevTarget === 'chat',
      }).catch(() => {});
    }
    if (chat.value) await props.engine.syncWorldbookForChat(chat.value.chat_id);
  });
}

/** 暂停期间酒馆仍能删楼和切换回复，先核对仍存在的最后一条存档。 */
async function restoreCurrentChat(): Promise<void> {
  const ctx = readCurrentChatContext();
  if (!ctx) return;
  const ticket = epoch;
  const { chatId } = ctx;
  const [meta, headers] = await Promise.all([
    props.engine.repo.getChat(chatId), props.engine.repo.listRevisionHeaders(chatId),
  ]);
  if (ticket !== epoch || currentChatId() !== chatId) return;
  const maxFloor = ctx.messages.at(-1)?.floor ?? -1;
  const head = meta && floorBoundary(headers, meta, maxFloor + 1).parent;
  const reply = head && ctx.messages.find(m => !m.isUser && m.floor === head.floor);
  const boundary = meta && head && floorBoundary(headers, meta, head.floor);
  if (head && reply && boundary && (reply.swipeId !== head.swipe_id || !matchesFloorContent(head, ctx.messages, boundary))) {
    await props.engine.switchSwipe(chatId, reply.floor, reply.swipeId, ctx.messages);
  } else if (meta && ((head?.rev_id ?? null) !== meta.head_rev_id || (meta.cleared_after_floor ?? -1) > maxFloor)) {
    await props.engine.rollbackFloorDelete(chatId, maxFloor);
  } else {
    await props.engine.syncWorldbookForChat(chatId);
  }
  if (ticket === epoch && currentChatId() === chatId) await refresh();
}

async function disableExtension() {
  syncCtrl.cancelPending();
  controls.cancelGeneration();
  if (chat.value) props.director?.invalidateChat(chat.value.chat_id);
  invalidateInFlight();
  lastRecall.value = null;
  await applyWorldInjection([], 'off', '', { sweepStaleBooks: true, deleteEmptyChatBook: true });
}

async function onToggleEnabled(next: boolean): Promise<void> {
  if (toggleEnabledInFlight) return;
  toggleEnabledInFlight = true;
  try {
    await runUiAction(next ? '开启扩展' : '关闭扩展', async () => {
      if (!persistSettings({ ...globalSettings.value, enabled: next })) return;
      if (!next) {
        await disableExtension();
        setProgress('已关闭彼方世界：不再调用模型，已清理当前世界书条目与内存注入（历史数据完整保留）');
        return;
      }
      setProgress('已开启彼方世界，正在恢复当前聊天注入…');
      await restoreCurrentChat();
      setProgress('彼方世界已恢复运行');
    });
  } finally {
    toggleEnabledInFlight = false;
  }
}

async function onRefreshRecall(): Promise<void> {
  if (!pluginEnabled.value || !chat.value || recallRefreshing.value) return;
  recallRefreshing.value = true;
  try {
    await runUiAction('刷新召回', async () => {
      await props.engine.syncWorldbookForChat(chat.value!.chat_id, { runRecall: true });
    });
  } finally {
    recallRefreshing.value = false;
  }
}

function onSavePreset(name: string, cfg: LlmConfig): void {
  const preset = {
    baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model,
    temperature: cfg.temperature ?? 0.3, maxTokens: cfg.maxTokens ?? 4096,
    ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
  };
  persistSettings({ ...globalSettings.value, presets: { ...globalSettings.value.presets, [name]: preset } }, `已保存预设「${name}」`);
}

function onLoadPreset(name: string): void {
  const preset = globalSettings.value.presets[name];
  if (!preset) return;
  persistSettings({ ...globalSettings.value, llm: { ...preset } }, `已加载预设「${name}」`);
}

function onDeletePreset(name: string): void {
  const nextPresets = { ...globalSettings.value.presets };
  delete nextPresets[name];
  persistSettings({ ...globalSettings.value, presets: nextPresets }, `已删除预设「${name}」`);
}

async function onFetchModels(cfg: LlmConfig): Promise<void> {
  if (fetchingModels.value) return;
  fetchingModels.value = true;
  try {
    const list = await fetchModelList({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
    modelCandidates.value = list;
    setProgress(list.length ? `获取到 ${list.length} 个模型` : '接口未返回模型列表');
  } catch (err) {
    setProgress(`拉取模型失败：${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    fetchingModels.value = false;
  }
}

async function onFetchBackstageModels(cfg: LlmConfig): Promise<void> {
  if (fetchingBackstageModels.value) return;
  fetchingBackstageModels.value = true;
  try {
    const list = await fetchModelList({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
    backstageModelCandidates.value = list;
    setProgress(list.length ? `获取到 ${list.length} 个幕后候选模型` : '接口未返回模型列表');
  } catch (err) {
    setProgress(`拉取幕后模型失败：${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    fetchingBackstageModels.value = false;
  }
}

async function onTestLlm(cfg: LlmConfig): Promise<void> {
  if (testingLlm.value) return;
  testingLlm.value = true;
  setProgress('正在测试接口连接…');
  try {
    const caller = createOpenAiCaller(cfg);
    await caller({
      messages: [{ role: 'user', content: '只回复OK' }],
      maxTokens: Math.max(256, Math.min(cfg.maxTokens ?? 1024, 1024)),
      allowTruncated: true,
    });
    setProgress('连接测试成功');
  } catch (err) {
    setProgress(`连接测试失败：${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    testingLlm.value = false;
  }
}

function onSaveDefaultChatSwitches(switches: ChatSwitches): void {
  const message = '已将当前设置与过滤标签存为新聊天默认';
  if (persistSettings({ ...globalSettings.value, default_chat_switches: switches }, message)) showToast(message);
}

async function onSaveSwitches(patch: Partial<ChatSwitches>): Promise<void> {
  if (!chat.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('保存单聊规则', async () => {
    const switches = { ...chat.value!.switches, ...patch };
    chat.value = { ...chat.value!, switches, updated_at: Date.now() };
    const saved = await props.engine.updateChatSwitches(chatId, patch);
    if (saved && patch.strip_tags) {
      persistSettings({
        ...globalSettings.value,
        default_chat_switches: { ...globalSettings.value.default_chat_switches, strip_tags: saved.switches.strip_tags },
      });
    }
    if (saved && chat.value?.chat_id === chatId) {
      chat.value = saved;
    }
  });
}

async function onSaveWorldBaseline(patch: {
  world_baseline?: string;
  comm_speed?: CommSpeed;
}): Promise<void> {
  if (!chat.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('保存世界观基线', async () => {
    const saved = await props.engine.updateChatWorldBaseline(chatId, patch);
    if (saved && chat.value?.chat_id === chatId) {
      chat.value = saved;
    }
    setProgress('已更新幕后世界观基线与传讯速度');
  });
}

async function onCheckoutRev(revId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('切换快照', async () => {
    invalidateInFlight();
    await props.engine.checkoutRevision(chatId, revId);
    setProgress('已切换到所选快照并重刷世界书');
    await refresh();
  });
}

async function onGcOrphans(): Promise<void> {
  if (!chat.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('清理孤儿分支', async () => {
    const res = await props.engine.gcChatOrphans(chatId);
    setProgress(
      `已清理：${res.deletedRevisions} 快照 / ${res.deletedMemories} 记忆 / ${res.deletedScenes} 纪要`,
    );
    await refresh();
  });
}

async function onExportChat(): Promise<void> {
  if (!chat.value) return;
  const chatId = chat.value.chat_id;
  const title = chat.value.title;
  await runUiAction('导出快照', async () => {
    const bundle = await props.engine.repo.exportChatBundle(chatId);
    if (!bundle) return;
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `elsewhere-${title.replace(/[\\/:*?"<>|]/g, '_')}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setProgress('已导出当前聊快照 JSON');
  });
}

async function onImportChat(file: File): Promise<void> {
  try {
    const raw = JSON.parse(await file.text());
    const parsed = ChatBackupSchema.safeParse(raw);
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message || '备份格式不正确');
    const bundle = parsed.data;
    const target = await props.engine.repo.getChat(bundle.chat.chat_id);
    const title = target?.title || bundle.chat.title;
    if (!window.confirm(`确认导入「${title}」？\n聊天编号：${bundle.chat.chat_id}\n` +
      (target ? '将覆盖这个聊天的全部本地快照、记忆与纪要，无法撤销。' : '将为该聊天建立本地存档。'))) return;
    invalidateInFlight();
    props.engine.bumpChatEpoch(bundle.chat.chat_id);
    await props.engine.repo.importChatBundle(bundle);
    props.director?.notifyExternalReplacement(bundle.chat.chat_id);
    if (bundle.chat.chat_id === currentChatId()) {
      controls.cancelGeneration();
      await props.engine.syncWorldbookForChat(bundle.chat.chat_id);
    }
    const ctx = readCurrentChatContext();
    syncCtrl.schedulePush(bundle.chat.chat_id, ctx?.chatId === bundle.chat.chat_id ? ctx.charKey : undefined);
    setProgress(`已导入 ${bundle.revisions.length} 个快照 / ${bundle.memories.length} 条记忆`);
    await refresh();
  } catch (err) {
    setProgress(`导入失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function onClearChat(): Promise<void> {
  const ctx = readCurrentChatContext();
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('清空世界数据', async () => {
    invalidateInFlight();
    const maxFloor = ctx ? Math.max(-1, ctx.messages.length - 1) : null;
    await props.engine.clearChatData(chatId, maxFloor);
    lastSkip.value = null;
    setProgress('已清空本聊世界数据');
    await refresh();
  });
}

async function onClearTraces(): Promise<void> {
  if (!chat.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('清空运行日志', async () => {
    await props.engine.repo.clearRunTraces(chatId);
    lastSkip.value = null;
    traces.value = [];
    setProgress('已清空运行日志');
  });
}

async function onCopyReport(directorReport?: string): Promise<void> {
  const latest = traces.value[0] ?? null;
  const report = directorReport ?? [
    `[彼方世界排障报告] ${new Date().toISOString()}`,
    `chat=${chat.value?.chat_id ?? 'none'} head=${chat.value?.head_rev_id ?? 'none'} revCount=${revisions.value.length}`,
    `model=${llmConfig.value.model || '未填'} wbTarget=${globalSettings.value.worldbook_target}`,
    lastSkip.value ? `lastSkip=${lastSkip.value.reason} (floor=${lastSkip.value.floor ?? '-'})` : '',
    latest
      ? `latestTrace: floor=${latest.floor} ms=${latest.duration_ms} mode=${latest.memory_mode} turns=${latest.stage2_turns.length} error=${latest.error ?? 'none'} degrades=${latest.degrade_reasons.join('; ')}`
      : 'latestTrace: none',
    latest?.notes?.length ? `notes: ${latest.notes.join('; ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  try {
    await navigator.clipboard.writeText(report);
    setProgress('已复制排障报告到剪贴板');
  } catch {
    setProgress('剪贴板不可用，请手动复制日志', true);
  }
}

async function onUpdateEntity(
  entityId: string,
  patch: Parameters<WorldEngine['updateEntityPatch']>[2],
): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('更新档案', async () => {
    await props.engine.updateEntityPatch(chatId, entityId, patch);
    setProgress('已保存档案修改');
    await refresh();
  });
}

async function onMergeEntities(sourceId: string, targetId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('合并重复档案', async () => {
    await props.engine.mergeEntities(chatId, sourceId, targetId);
    setProgress('已合并重复档案并迁移关系与别名');
    await refresh();
  });
}

async function onDeleteEntity(entityId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('删除档案', async () => {
    await props.engine.deleteEntity(chatId, entityId);
    setProgress('已删除所选档案');
    await refresh();
  });
}

function resourceOptions() {
  const rev = revision.value;
  return rev && !immersive.value
    ? readMessageResources(rev.chat_id, rev.floor, rev.swipe_id, rev.floor_content_hash) : [];
}

async function editSnapshot(label: string, save: (rev: Revision) => Promise<Revision | null>): Promise<void> {
  const rev = revision.value;
  if (!rev || busy.value || currentChatId() !== rev.chat_id) return;
  if (pendingSwipe) return setProgress('正在切换回复，未保存。请切换完成后重新核对。', true);
  await runUiAction(label, async () => {
    props.director?.notifyHostActivity(rev.chat_id);
    const saved = await save(rev);
    if (currentChatId() !== rev.chat_id) return;
    setProgress(saved ? `已${label}` : '回复、记录或所选变量已变化，未保存。请重新打开核对。', !saved);
    await refresh();
  });
}

function onUpdateProtagonist(patch: Partial<ProtagonistState>) {
  return editSnapshot('更新主角近况', rev => props.engine.updateProtagonist(rev.chat_id, patch, rev.rev_id));
}

function onUpdateContinuations(points: string[]) {
  return editSnapshot('更新待接续列表', rev => props.engine.updateContinuationPoints(rev.chat_id, points, rev.rev_id));
}

async function onUpsertSnapshotRecord(
  kind: 'item' | 'skill' | 'clue',
  record:
    | (Partial<KeyItemRecord> & { name: string })
    | (Partial<ProtagonistSkill> & { name: string })
    | (Partial<ClueRecord> & { title: string; question: string }),
): Promise<void> {
  return editSnapshot('保存记录', rev => props.engine.upsertSnapshotRecord(rev.chat_id, kind, record, rev.rev_id));
}

async function onUpdateThread(threadId: string, patch: Partial<ThreadRecord>): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('更新线索/承诺', async () => {
    await props.engine.updateThread(chatId, threadId, patch);
    setProgress('已更新推进项');
    await refresh();
  });
}

async function onDeleteThread(threadId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('删除推进项', async () => {
    await props.engine.deleteThread(chatId, threadId);
    setProgress('已删除推进项');
    await refresh();
  });
}

async function onUpdateMetric(metricId: string, patch: Partial<WorldMetric>): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('更新局势刻度', async () => {
    await props.engine.updateMetric(chatId, metricId, patch);
    setProgress('已更新局势刻度');
    await refresh();
  });
}

async function onDeleteMetric(metricId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('删除局势刻度', async () => {
    await props.engine.deleteMetric(chatId, metricId);
    setProgress('已删除局势刻度');
    await refresh();
  });
}

async function onUpdateRumor(rumorId: string, patch: Partial<RumorRecord>): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('更新传闻', async () => {
    await props.engine.updateRumor(chatId, rumorId, patch);
    setProgress('已更新传闻');
    await refresh();
  });
}

async function onDeleteRumor(rumorId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('删除传闻', async () => {
    await props.engine.deleteRumor(chatId, rumorId);
    setProgress('已删除传闻');
    await refresh();
  });
}

async function onUpdateRelation(
  fromId: string,
  toId: string,
  patch: { relation_type?: string; summary?: string },
): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('更新关系', async () => {
    await props.engine.updateRelation(chatId, fromId, toId, patch);
    setProgress('已更新关系描述');
    await refresh();
  });
}

async function onDeleteRelation(fromId: string, toId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('删除关系', async () => {
    await props.engine.deleteRelation(chatId, fromId, toId);
    setProgress('已删除关系边');
    await refresh();
  });
}

async function onRemoveRelationModifier(
  fromId: string,
  toId: string,
  modifierId: string,
): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('移除印记', async () => {
    await props.engine.removeRelationModifier(chatId, fromId, toId, modifierId);
    setProgress('已移除关系印记');
    await refresh();
  });
}

async function onUpdateMemory(
  memoryId: string,
  patch: Partial<
    Pick<
      MemoryRecord,
      'summary' | 'full_text' | 'key_dialogue' | 'location' | 'story_time' | 'kind' | 'owner_ids'
    >
  >,
): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('编辑记忆', async () => {
    await props.engine.updateMemory(chatId, memoryId, patch);
    setProgress('已保存记忆修改');
    await refresh();
  });
}

async function onDeleteMemory(memoryId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('删除记忆', async () => {
    await props.engine.deleteMemory(chatId, memoryId);
    setProgress('已删除记忆');
    await refresh();
  });
}

async function onAddMemory(draft: {
  summary: string;
  full_text?: string;
  key_dialogue?: string;
  location?: string;
  story_time?: string;
  kind?: MemoryKind;
  pinned?: boolean;
  owner_ids?: string[];
}): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('补录记忆', async () => {
    await props.engine.addManualMemory(chatId, draft);
    setProgress('已手动补录记忆');
    await refresh();
  });
}

async function onToggleMemory(
  memoryId: string,
  patch: { pinned?: boolean; locked?: boolean },
): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('更新记忆标记', async () => {
    await props.engine.toggleMemoryFlag(chatId, memoryId, patch);
    await refresh();
  });
}

async function onToggleDisclosureLock(edgeId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('切换揭晓边锁定', async () => {
    await props.engine.toggleDisclosureLock(chatId, edgeId);
    await refresh();
  });
}

async function onRemoveSnapshotRecord(kind: 'item' | 'skill' | 'clue', id: string): Promise<void> {
  return editSnapshot('移除记录', rev => props.engine.removeSnapshotRecord(rev.chat_id, kind, id, rev.rev_id));
}

function onToggleAutoSync(enabled: boolean): void {
  persistSettings(
    { ...globalSettings.value, auto_sync: enabled },
    enabled ? '已开启自动同步（推演或修改后自动推送，切聊安全拉取）' : '已关闭自动同步（不再后台读写远端）',
  );
  if (!enabled) { syncCtrl.cancelPending(); return; }
  const id = currentChatId();
  if (id && pluginEnabled.value) probeRemoteSync(id, true);
}

async function onSyncPull(force = false): Promise<void> {
  if (!chat.value) return;
  invalidateInFlight();
  const ctx = readCurrentChatContext();
  await syncCtrl.manualPull(chat.value.chat_id, ctx?.chatId === chat.value.chat_id ? ctx.charKey : undefined, force);
}

async function onSyncPush(force = false): Promise<void> {
  if (!chat.value || busy.value) return;
  const ctx = readCurrentChatContext();
  await syncCtrl.manualPush(chat.value.chat_id, ctx?.chatId === chat.value.chat_id ? ctx.charKey : undefined, force);
}

async function onUndoEntity(entityId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('撤销人物变动', async () => {
    await props.engine.undoEntityInHead(chatId, entityId);
    await refresh();
  });
}

async function onClearReach(entityId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  const chatId = chat.value.chat_id;
  await runUiAction('清除来信', async () => {
    await props.engine.clearProactiveReach(chatId, entityId);
    await refresh();
  });
}

function onFillInput(text: string): void {
  const ok = fillChatInput(text);
  if (ok) setProgress('已写入酒馆输入框');
  else setProgress('未找到酒馆输入框（#send_textarea）', true);
}

function scheduleAutoRun(): void {
  if (autoTimer) clearTimeout(autoTimer);
  const ticket = epoch;
  autoTimer = setTimeout(() => {
    autoTimer = null;
    if (ticket === epoch) void runUpdate(false);
  }, 600);
}

// 对话框的键盘约定：Esc 收起；Tab 在工作台内循环，不会跑到背后的聊天区；
// 收起后焦点回到悬浮球，键盘用户不会丢位置。
const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary';

/** 真的能被 Tab 走到的元素：跳过 tabindex=-1、以及未渲染的（display:none、收起的 details 内容） */
function tabbable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => el.tabIndex >= 0 && el.getClientRects().length > 0,
  );
}

function onKeydown(ev: KeyboardEvent): void {
  if (!open.value) return;
  if (ev.key === 'Escape') {
    if (themeSheetOpen.value) {
      themeSheetOpen.value = false;
      return;
    }
    // 优先收起已展开的子面板（如冷启动预检），再关闭整个工作台
    if (bootstrapCatalog.value && !bootstrapAiBusy.value && !busy.value) {
      bootstrapCatalog.value = null;
      return;
    }
    open.value = false;
    return;
  }
  if (ev.key !== 'Tab' || !shellEl.value) return;
  const items = tabbable(shellEl.value);
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  const outside = !shellEl.value.contains(active);
  if (ev.shiftKey && (active === first || outside)) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && (active === last || outside)) {
    ev.preventDefault();
    first.focus();
  }
}

watch(open, async (isOpen) => {
  await nextTick();
  // 焦点落在对话框本身而不是某个按钮上：读屏先报出「彼方世界工作台」，不替用户预选任何操作
  if (isOpen) shellEl.value?.focus();
  else orbEl.value?.focus();
});

// 换页从页首开始：主区是同一个滚动容器，不归零就会带着上一页的滚动位置落到新页面中间
watch(activeTab, async () => {
  await nextTick();
  if (mainEl.value) mainEl.value.scrollTop = 0;
});

/** 统一重置单聊级界面态（切聊或返回酒馆首页时共用，防止冲突横幅/状态栏跨聊污染） */
function resetChatScopedUiState(): void {
  controls.cancelGeneration();
  void syncCtrl.flushPending();
  invalidateInFlight();
  lastSkip.value = null;
  lastRecall.value = null;
  stopRecallClock();
  remoteUpdateAvailable.value = false;
  syncConflict.value = null;
  syncStatusText.value = '';
  setProgress('');
  onCloseBootstrapPicker();
  bootstrapResumeState.value = null;
  chat.value = null;
  rawRevision.value = null;
  revisions.value = [];
  memories.value = [];
  scenes.value = [];
  traces.value = [];
  unprocessedAiFloors.value = [];
}

function onHorizontalWheel(ev: WheelEvent): void {
  const target = ev.target as HTMLElement | null;
  const bar = target?.closest<HTMLElement>('.ew-seg-bar, .ew-avatar-rail');
  if (!bar) return;
  if (bar.scrollWidth > bar.clientWidth && Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
    bar.scrollLeft += ev.deltaY;
    ev.preventDefault();
  }
}

onMounted(() => {
  onWindowResize();
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('wheel', onHorizontalWheel, { passive: false });
  window.addEventListener('resize', onWindowResize);
  window.addEventListener('orientationchange', onWindowResize);
  window.visualViewport?.addEventListener('resize', onWindowResize);
  document.addEventListener('visibilitychange', onVisibilityChange);
  disposeRecallEvent = props.engine.events.on('recall:updated', (payload) => {
    if (payload.chatId !== currentChatId()) return;
    if ('cleared' in payload) { lastRecall.value = null; return; }
    lastRecall.value = payload;
    if (!open.value && toast.value?.tone !== 'error') {
      const elapsed = lastRecallRunStartedAt > 0 ? ` · ${((Date.now() - lastRecallRunStartedAt) / 1000).toFixed(1)}s` : '';
      const glCount = payload.semanticGreenlightHits?.length ?? 0;
      const gl = glCount ? ` · 补亮 ${glCount} 绿灯` : '';
      const prefix = payload.degradeReasons.length ? '降级召回' : '已找回';
      const msg = `${prefix} · ${recallCounts(payload.recalledMemories)}${gl}${elapsed}`;
      showToast(msg, payload.degradeReasons.length ? 'warn' : 'info', 'trace');
    }
    lastRecallRunStartedAt = 0;
  });
  disposeRecallProgressEvent = props.engine.events.on('recall:progress', (payload) => {
    if (payload.chatId !== currentChatId()) return;
    updateRecallLive(payload.active, payload.stage, payload.startedAt);
  });
  disposeStage1Event = props.engine.events.on('stage1:committed', (payload) => {
    if (payload.chatId !== currentChatId()) return;
    onCloseBootstrapPicker();
    void refresh();
  });
  disposeMutatedEvent = props.engine.events.on('world:mutated', ({ chatId }) => {
    const ctx = readCurrentChatContext();
    syncCtrl.schedulePush(chatId, ctx?.chatId === chatId ? ctx.charKey : undefined);
  });
  disposeMenuEntry = mountHostMenuEntry(() => {
    open.value = !open.value;
  });
  void refresh().then(() => {
    if (!pluginEnabled.value) {
      void applyWorldInjection([], 'off', '', {
        sweepStaleBooks: true,
        deleteEmptyChatBook: true,
      }).catch(() => {});
    } else if (chat.value) {
      if (directorEnabled.value && !chat.value.head_rev_id) void props.engine.syncWorldbookForChat(chat.value.chat_id);
      void probeRemoteSync(chat.value.chat_id);
    }
  });
  scheduleBootRetry();
  disposeEvents = subscribeHostEvents({
    onGenerationStopped: () => {
      controls.cancelGeneration();
      const id = currentChatId();
      if (id) props.director?.notifyHostActivity(id);
    },
    onMessageReceived: async floor => {
      if (!pluginEnabled.value) return;
      if (directorEnabled.value) {
        const ctx = readCurrentChatContext();
        if (ctx) props.director?.notifyHostActivity(ctx.chatId);
        const reply = ctx?.messages[floor];
        if (ctx && reply && !reply.isUser && reply.text.trim()) await controls.afterGenerate(ctx.chatId);
      }
      scheduleAutoRun();
    },
    onMessageDeleted: async (maxFloor) => {
      if (!pluginEnabled.value) return;
      const ctx = readCurrentChatContext();
      if (!ctx) return;
      const targetChatId = ctx.chatId;
      props.director?.notifyHostActivity(targetChatId);
      controls.cancelGeneration();
      invalidateInFlight();
      const ticket = epoch;
      await runUiAction('删楼回退', async () => {
        await props.engine.rollbackFloorDelete(targetChatId, maxFloor);
        if (ticket !== epoch || currentChatId() !== targetChatId) return;
        await refresh();
      });
    },
    onMessageSwiped: async (floor, swipeId) => {
      if (!pluginEnabled.value) return;
      const ctx = readCurrentChatContext();
      if (!ctx) return;
      const targetChatId = ctx.chatId;
      props.director?.notifyHostActivity(targetChatId);
      controls.cancelGeneration();
      // 在首次异步读取前标记分支切换，只有最后一次切换可以重新开放保存。
      invalidateInFlight();
      const swipe = Symbol();
      pendingSwipe = swipe;
      await runUiAction('切换分支', async () => {
        const meta = await props.engine.ensureChat(targetChatId, ctx.title);
        if (pendingSwipe !== swipe || currentChatId() !== targetChatId || !pluginEnabled.value) return;
        const latestAiFloor = [...ctx.messages].reverse().find((m) => !m.isUser)?.floor ?? -1;
        const headRev = meta.head_rev_id
          ? await props.engine.repo.getRevision(meta.head_rev_id)
          : null;
        if (pendingSwipe !== swipe || currentChatId() !== targetChatId || !pluginEnabled.value) return;
        const headFloor = headRev?.floor ?? -1;
        // lag_one_floor 下仅当最新楼尚未被手动推演过时才忽略其 swipe；若已推演到该楼则必须正常回退
        if (meta.switches.lag_one_floor && floor === latestAiFloor && headFloor < floor) return;
        const swipedMsg = ctx.messages.find((m) => m.floor === floor && !m.isUser);
        const res = await props.engine.switchSwipe(
          targetChatId,
          floor,
          swipeId,
          swipedMsg ? ctx.messages : undefined,
        );
        if (pendingSwipe !== swipe || currentChatId() !== targetChatId) return;
        await refresh();
        if (pendingSwipe !== swipe || currentChatId() !== targetChatId || !pluginEnabled.value) return;
        if (!res.matched && swipedMsg && swipedMsg.text.trim() && meta.switches.auto_update) {
          scheduleAutoRun();
        }
      });
      if (pendingSwipe === swipe) pendingSwipe = null;
    },
    onBeforeGenerate: async (info) => {
      if (!pluginEnabled.value) return;
      const ctx = readCurrentChatContext();
      // 仅在用户点击发送前触发一次完整混合召回（L1/L2/L3），并按实际可见楼层对齐保底起点
      if (ctx) {
        controls.beforeGenerate(ctx.chatId);
        await props.engine.syncWorldbookForChat(ctx.chatId, {
          runRecall: true,
          ...info,
        });
      }
    },
    onChatChanged: async (chatId) => {
      resetChatScopedUiState();
      if (!chatId) {
        // 离开聊天回到酒馆首页：清空界面与内存提示词残留
        await applyWorldInjection([], 'off', '').catch(() => {});
        return;
      }
      await refresh();
      if (currentChatId() !== chatId) return;
      if (!pluginEnabled.value) {
        await applyWorldInjection([], 'off', '', {
          sweepStaleBooks: true,
          deleteEmptyChatBook: true,
        }).catch(() => {});
        return;
      }
      await props.engine.syncWorldbookForChat(chatId);
      void probeRemoteSync(chatId);
    },
  });
});

// 酒馆可能比扩展晚就绪：挂载时读不到聊天上下文就隔一会儿再试几次
let bootRetries = 0;
function scheduleBootRetry(): void {
  if (chat.value || bootRetries >= 8) return;
  bootRetries++;
  if (bootRetryTimer) clearTimeout(bootRetryTimer);
  bootRetryTimer = setTimeout(() => {
    bootRetryTimer = null;
    void refresh().then(() => {
      if (chat.value && !pluginEnabled.value) {
        void applyWorldInjection([], 'off', '', { sweepStaleBooks: true, deleteEmptyChatBook: true }).catch(() => {});
        return;
      }
      if (chat.value) { probeRemoteSync(chat.value.chat_id); return; }
      scheduleBootRetry();
    });
  }, 500);
}

/**
 * 酒馆当前聊天与界面里载入的不一致就补读。
 * 挂载时机不对、切聊事件没收到、关着面板时切了聊天——这些都会让界面停在空状态，
 * 所以开着的时候定时核对一次（只比 id，不读消息）。
 */
let chatWatchTimer: ReturnType<typeof setInterval> | null = null;
function syncWithHostChat(): void {
  const id = currentChatId();
  if (!id && chat.value) {
    resetChatScopedUiState();
    void applyWorldInjection([], 'off', '').catch(() => {});
    return;
  }
  if (id && chat.value?.chat_id !== id) {
    resetChatScopedUiState();
    void refresh().then(() => {
      if (currentChatId() !== id) return;
      if (!pluginEnabled.value) {
        return applyWorldInjection([], 'off', '', {
          sweepStaleBooks: true,
          deleteEmptyChatBook: true,
        }).catch(() => {});
      }
      void probeRemoteSync(id);
      return props.engine.syncWorldbookForChat(id);
    });
  }
}

watch(open, (isOpen) => {
  if (isOpen) {
    syncWithHostChat();
    if (!chatWatchTimer) chatWatchTimer = setInterval(syncWithHostChat, 1500);
  } else if (chatWatchTimer) {
    clearInterval(chatWatchTimer);
    chatWatchTimer = null;
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('wheel', onHorizontalWheel);
  window.removeEventListener('resize', onWindowResize);
  window.removeEventListener('orientationchange', onWindowResize);
  window.visualViewport?.removeEventListener('resize', onWindowResize);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  syncCtrl.dispose();
  if (chatWatchTimer) clearInterval(chatWatchTimer);
  chatWatchTimer = null;
  if (bootRetryTimer) clearTimeout(bootRetryTimer);
  bootRetryTimer = null;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  stopRecallClock();
  invalidateInFlight();
  disposeEvents?.();
  disposeEvents = null;
  disposeRecallEvent?.();
  disposeRecallEvent = null;
  disposeRecallProgressEvent?.();
  disposeRecallProgressEvent = null;
  disposeStage1Event?.(); disposeStage1Event = null;
  disposeMutatedEvent?.(); disposeMutatedEvent = null;
  disposeMenuEntry?.(); disposeMenuEntry = null;
});
</script>

<template>
  <div class="ew-theme-root" :data-theme="uiTheme">
    <svg class="ew-symbols" aria-hidden="true" focusable="false">
      <defs>
        <symbol id="ew-crest" viewBox="0 0 48 48">
          <g fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round">
            <path d="M6 32a20 20 0 1 1 36 0M5.5 31.5 17 18l9 11 6-7 10 10M11 30l7-7 4 5m-4.5 6h21M10 34h4m1 4h15m5 0h1m-16 4h6" />
            <circle cx="29.7" cy="14" r="4" fill="currentColor" stroke="none" />
          </g>
        </symbol>
      </defs>
    </svg>
    <div v-if="!open && recallStatusText" class="ew-toast is-recall" :style="toastStyle" role="status" aria-live="polite">
      <span class="ew-toast-dot" aria-hidden="true" />
      <span class="ew-toast-body ew-recall-live">{{ recallStatusText }}</span>
    </div>
    <div v-else-if="!open && toast" class="ew-toast" :class="`is-${toast.tone}`" :style="toastStyle" role="status" aria-live="polite">
      <span class="ew-toast-dot" aria-hidden="true" />
      <button type="button" class="ew-toast-body" @click="openFromToast">
        {{ toast.text }}
      </button>
      <button type="button" class="ew-toast-x" aria-label="关闭提示" @click="dismissToast">
        ×
      </button>
    </div>

    <button
      v-if="!globalSettings.hide_orb"
      ref="orbEl"
      type="button"
      class="ew-orb"
      :class="{
        'is-paused': !pluginEnabled,
        'is-busy': busy || Boolean(recallLive),
        'is-alert': pluginEnabled && (hasUnreadReach || remoteUpdateAvailable),
        'is-open': open,
      }"
      :style="orbStyle"
      :aria-expanded="open"
      :aria-label="
        !pluginEnabled
          ? '彼方世界工作台（已全局关闭）'
          : hasUnreadReach
            ? '彼方世界工作台（有未读来信）'
            : '彼方世界工作台（可拖拽移动）'
      "
      :title="pluginEnabled ? '彼方世界（点击打开，按住可拖拽）' : '彼方世界（已关闭）'"
      @pointerdown="onOrbPointerDown"
      @pointermove="onOrbPointerMove"
      @pointerup="onOrbPointerUp"
      @pointercancel="onOrbPointerUp"
      @click="onOrbClick"
    >
      <svg class="ew-crest" aria-hidden="true" viewBox="0 0 48 48"><use href="#ew-crest" /></svg>
      <svg v-if="busy || Boolean(recallLive)" class="ew-orb-ring" viewBox="0 0 52 52" aria-hidden="true">
        <circle cx="26" cy="26" r="25" />
      </svg>
      <span v-if="pluginEnabled && (hasUnreadReach || remoteUpdateAvailable)" class="ew-orb-dot" aria-hidden="true" />
    </button>

    <div v-if="open" class="ew-overlay" @click.self="open = false">
      <section
        ref="shellEl"
        class="ew-shell"
        role="dialog"
        aria-modal="true"
        aria-label="彼方世界工作台"
        tabindex="-1"
      >
        <aside class="ew-side">
          <div class="ew-wordmark">
            <div class="ew-brand-seal" aria-hidden="true"><svg class="ew-crest" viewBox="0 0 48 48"><use href="#ew-crest" /></svg></div>
            <div class="ew-wordmark-text">
              <span class="ew-wordmark-title">
                <span>彼方世界</span>
                <span v-if="chat?.title" class="ew-wordmark-chat">{{ chat.title }}</span>
              </span>
              <span class="ew-wordmark-sub">{{ sideSummary }}</span>
            </div>
          </div>
          <nav class="ew-nav" aria-label="主导航">
            <button
              v-for="tab in visibleTabs"
              :key="tab.id"
              type="button"
              class="ew-nav-btn"
              :class="{ 'is-active': activeTab === tab.id }"
              :aria-current="activeTab === tab.id ? 'page' : undefined"
              :aria-label="
                tab.id === 'now' && hasUnreadReach ? `${tab.label}（有未读来信）` : tab.label
              "
              @click="activeTab = tab.id"
            >
              <svg class="ew-nav-ico" viewBox="0 0 24 24" aria-hidden="true">
                <template v-if="tab.id === 'now'">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </template>
                <template v-else-if="tab.id === 'characters'">
                  <circle cx="9" cy="8" r="3.5" />
                  <path d="M3 19c0-3 2.7-5 6-5s6 2 6 5" />
                  <circle cx="17" cy="9" r="2.5" />
                  <path d="M17 14c2.2 0 4 1.4 4 4" />
                </template>
                <template v-else-if="tab.id === 'world'">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M3.6 9h16.8M3.6 15h16.8M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18" />
                </template>
                <template v-else-if="tab.id === 'graph'">
                  <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                  <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                </template>
                <template v-else-if="tab.id === 'director'">
                  <path d="M3 10h18v10H3zM3 10 2 6l18-4 1 4zM7 5l3 3m3-4 3 3M9 14h6" />
                </template>
                <template v-else>
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </template>
              </svg>
              <span class="ew-nav-full" aria-hidden="true">{{ tab.label }}</span>
              <span class="ew-nav-short" aria-hidden="true">{{ tab.short }}</span>
              <span v-if="tab.id === 'now' && hasUnreadReach" class="ew-nav-dot" aria-hidden="true" />
            </button>
          </nav>
        </aside>

        <header class="ew-top">
          <div class="ew-scope">
            <div class="ew-brand-seal ew-scope-mobile-brand" aria-hidden="true"><svg class="ew-crest" viewBox="0 0 48 48"><use href="#ew-crest" /></svg></div>
            <div class="ew-scope-text">
              <div class="ew-scope-name">
                <span>{{ chat?.title || '彼方世界' }}</span>
                <span class="ew-status-dot" :class="{ 'is-off': !pluginEnabled }" aria-hidden="true" />
              </div>
              <div class="ew-scope-sub">{{ sideSummary }}</div>
            </div>
          </div>
          <div class="ew-top-actions">
            <button type="button" class="ew-icon-pill" :class="{ 'is-off': !pluginEnabled }" :aria-pressed="pluginEnabled" :title="pluginEnabled ? '点击全局关闭彼方世界' : '点击重新开启彼方世界'" @click="onToggleEnabled(!pluginEnabled)">
              <span class="ew-status-dot" :class="{ 'is-off': !pluginEnabled }" aria-hidden="true" />
              <span>{{ pluginEnabled ? '运行' : '暂停' }}</span>
            </button>
            <button type="button" class="ew-icon-pill" :class="{ 'is-god': !immersive }" :aria-pressed="!immersive" :title="immersive ? '当前沉浸见闻，点击切至上帝视角' : '当前上帝视角，点击切回沉浸见闻'" @click="immersive = !immersive">
              <svg class="ew-icon" viewBox="0 0 24 24" aria-hidden="true">
                <template v-if="immersive"><path d="M2 12Q12-3 22 12 12 27 2 12Z" /><circle cx="12" cy="12" r="3.5" /></template>
                <path v-else d="M10 4c.8 6.4 2.5 8.2 8 9-5.5.8-7.2 2.6-8 9-.8-6.4-2.5-8.2-8-9 5.5-.8 7.2-2.6 8-9Zm8-2v6m-3-3h6" />
              </svg>
              <span>{{ immersive ? '见闻' : '上帝' }}</span>
            </button>
            <button type="button" class="ew-icon-pill" :aria-expanded="themeSheetOpen" @click="themeSheetOpen = !themeSheetOpen">
              <svg class="ew-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" stroke="none" /></svg>
              <span>主题</span>
            </button>
            <button type="button" class="ew-icon-btn" aria-label="收起工作台" title="收起" @click="open = false">
              <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
            </button>
          </div>
        </header>

        <div class="ew-body">
          <div
            v-if="recallStatusText || progressText"
            class="ew-status"
            :class="{ 'is-busy': busy || Boolean(recallLive), 'is-error': !recallStatusText && progressIsError }"
          >
            <p class="ew-status-text" role="status" aria-live="polite">{{ recallStatusText || progressText }}</p>
            <button
              v-if="!busy && !recallLive"
              type="button"
              class="ew-status-x"
              aria-label="关闭提示"
              @click="setProgress('')"
            >
              <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5 5l6 6M11 5l-6 6" />
              </svg>
            </button>
          </div>
          <main ref="mainEl" class="ew-main">
            <p v-if="!ready" class="ew-empty">正在读取世界数据…</p>
            <NowPage
              v-else-if="activeTab === 'now'"
              :director-enabled="directorEnabled" :director-busy="directorBusy"
              :director-adopted-text="directorRuntime.adopted_oneshot_guide?.text"
              :director-top-inspiration="directorRuntime.inspiration_candidates[0]" :director-on-stage-label="directorState?.onStage.kind"
              @open-director-tab="activeTab = 'director'" @adopt-director-inspiration="controls.adopt"
              @swap-director-inspiration="controls.swap" @snooze-director-inspiration="controls.snooze(3)"
              :resource-options="resourceOptions"
              :revision="revision" :scenes="scenes" :immersive="immersive" :comm-speed="chat?.comm_speed" :busy="busy"
              :skills-enabled="Boolean(chat?.switches.skills)"
              :bootstrap-catalog="bootstrapCatalog" :bootstrap-selected-keys="bootstrapSelectedKeys"
              :bootstrap-excluded-reasons="bootstrapExcludedReasons" :bootstrap-ai-busy="bootstrapAiBusy"
              :bootstrap-has-saved-selection="bootstrapHasSavedSelection" :bootstrap-template-info="bootstrapTemplateInfo"
              :bootstrap-batch-chars="globalSettings.bootstrap_batch_chars ?? 60000"
              :bootstrap-resume-info="bootstrapResumeInfo" :unprocessed-ai-floors="unprocessedAiFloors"
              @run-update="runUpdate(true)" @open-bootstrap-picker="onOpenBootstrapPicker"
              @close-bootstrap-picker="onCloseBootstrapPicker" @update-bootstrap-selection="onUpdateBootstrapSelection"
              @update-bootstrap-batch-chars="onSaveBootstrapBatchChars" @ai-filter-bootstrap="onAiFilterBootstrap"
              @confirm-bootstrap="onConfirmBootstrap" @reuse-bootstrap-template="onReuseBootstrapTemplate" @resume-bootstrap="onResumeBootstrap"
              @discard-bootstrap-resume="onDiscardBootstrapResume" @batch-catchup="onBatchCatchup"
              @abort="abortCtrl?.abort()" @fill-input="onFillInput" @clear-reach="onClearReach"
              @undo-entity="onUndoEntity" @update-protagonist="onUpdateProtagonist"
              @update-continuations="onUpdateContinuations"
              @upsert-item="(item) => onUpsertSnapshotRecord('item', item)"
              @remove-item="(id) => onRemoveSnapshotRecord('item', id)"
              @upsert-skill="onUpsertSnapshotRecord('skill', $event)"
              @remove-skill="onRemoveSnapshotRecord('skill', $event)"
              @go-settings="activeTab = 'trace'" @go-characters="openCharacterCard($event)"
              @toggle-immersive="immersive = !immersive"
            />
            <CharactersPage
              v-else-if="activeTab === 'characters'"
              :revision="revision" :memories="immersive ? [] : memories" :immersive="immersive"
              :comm-speed="chat?.comm_speed" :physiology-enabled="Boolean(chat?.switches.physiology)" :busy="busy" :focus-entity-id="focusCharacterId"
              @update-entity="onUpdateEntity" @merge-entities="onMergeEntities" @delete-entity="onDeleteEntity"
              @update-thread="onUpdateThread" @delete-thread="onDeleteThread"
            />
            <WorldPage
              v-else-if="activeTab === 'world'"
              :decisions="factionDecisions"
              :revision="revision" :immersive="immersive" :comm-speed="chat?.comm_speed"
              :world-baseline="chat?.world_baseline ?? ''" :busy="busy"
              @save-world-baseline="onSaveWorldBaseline" @update-entity="onUpdateEntity" @delete-entity="onDeleteEntity"
              @update-metric="onUpdateMetric" @delete-metric="onDeleteMetric" @update-rumor="onUpdateRumor"
              @delete-rumor="onDeleteRumor" @upsert-clue="onUpsertSnapshotRecord('clue', $event)"
              @remove-clue="onRemoveSnapshotRecord('clue', $event)" @update-thread="onUpdateThread"
              @delete-thread="onDeleteThread" @delete-relation="onDeleteRelation"
              @go-character="openCharacterCard($event)"
            />
            <GraphMemoryPage
              v-else-if="activeTab === 'graph'"
              :revision="revision" :memories="memories" :immersive="immersive" :busy="busy"
              @toggle-memory="onToggleMemory" @update-memory="onUpdateMemory" @delete-memory="onDeleteMemory"
              @add-memory="onAddMemory" @update-relation="onUpdateRelation" @delete-relation="onDeleteRelation"
              @remove-relation-modifier="onRemoveRelationModifier" @toggle-disclosure-lock="onToggleDisclosureLock"
            />
            <DirectorPage
              v-else-if="activeTab === 'director' && director"
              :director-enabled="directorEnabled" :busy="directorBusy" :immersive="immersive"
              :chat-id="chat?.chat_id ?? null" :rev-id="directorState?.revId ?? null"
              :settings="globalSettings.director" :preset-defaults="PRESET_DEFAULTS" :runtime="directorRuntime"
              :ledger="directorState?.ledger ?? null" :entities="revision?.snapshot.entities ?? []"
              :on-stage-kind="directorState?.onStage.kind ?? '关闭'" :director-llm="globalSettings.director_llm"
              :director-models="directorModels" @update-enabled="onSaveSwitches({ director_enabled: $event })"
              @orchestrate="controls.orchestrate" @resume="controls.command({ type: 'reset-breaker' })"
              @finish-onboarding="saveDirectorSettings($event, true)" @save-settings="saveDirectorSettings"
              @save-director-llm="saveDirectorLlm" @fetch-models="controls.fetchModels" @copy-report="onCopyReport"
              @clear-ledger="controls.clearLedger" @ledger-action="controls.command"
              @send-discussion="controls.discuss" @confirm-proposal="controls.confirm" @discard-proposal="controls.discard"
              @revoke-guide="controls.revoke" @generate-inspirations="controls.generate" @adopt-inspiration="controls.adopt"
              @swap-inspiration="controls.swap" @snooze-inspiration="controls.snooze"
              @save-note="controls.command({ type: 'save-note', ...$event })"
            />
            <TraceSettingsPage
              v-else
              :chat="chat" :revisions="revisions" :traces="traces" :immersive="immersive" :global-settings="globalSettings"
              :plugin-enabled="pluginEnabled" :llm-config="llmConfig" :backstage-llm-config="backstageLlmConfig"
              :memory-config="memoryConfig" :worldbook-preview="worldbookPreview" :last-recall="lastRecall"
              :recall-refreshing="recallRefreshing" :last-skip="lastSkip" :model-candidates="modelCandidates"
              :backstage-model-candidates="backstageModelCandidates" :fetching-models="fetchingModels"
              :fetching-backstage-models="fetchingBackstageModels" :sync-status-text="syncStatusText"
              :sync-conflict="syncConflict" :remote-update-available="remoteUpdateAvailable" :busy="busy"
              @toggle-enabled="onToggleEnabled" @save-injection-placement="onSaveInjectionPlacement"
              @save-bootstrap-batch-chars="onSaveBootstrapBatchChars" @toggle-hide-orb="onToggleHideOrb"
              @reset-orb-pos="onResetOrbPos" @export-settings="onExportSettings" @import-settings="onImportSettings"
              @refresh-recall="onRefreshRecall" @save-llm="onSaveLlm" @save-backstage-llm="onSaveBackstageLlm"
              @save-memory-cfg="onSaveMemoryCfg" @save-worldbook-target="onSaveWorldbookTarget"
              @save-preset="onSavePreset" @load-preset="onLoadPreset" @delete-preset="onDeletePreset"
              @fetch-models="onFetchModels" @fetch-backstage-models="onFetchBackstageModels"
              @save-switches="onSaveSwitches" @save-default-switches="onSaveDefaultChatSwitches"
              @checkout-rev="onCheckoutRev" @gc-orphans="onGcOrphans"
              @export-chat="onExportChat" @import-chat="onImportChat" @clear-chat="onClearChat"
              @clear-traces="onClearTraces" @copy-report="onCopyReport" @sync-pull="onSyncPull"
              @sync-push="onSyncPush" @toggle-auto-sync="onToggleAutoSync" @test-llm="onTestLlm"
            />
          </main>
        </div>

        <template v-if="themeSheetOpen">
          <div class="ew-sheet-scrim" @click="themeSheetOpen = false" />
          <div class="ew-sheet" role="dialog" aria-modal="false" aria-label="选择界面主题">
            <div class="ew-sheet-handle" aria-hidden="true" @click="themeSheetOpen = false" />
            <div class="ew-sheet-body">
              <div class="ew-sheet-head">
                <h2 class="ew-sheet-title">选择界面主题</h2>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="themeSheetOpen = false">收起</button>
              </div>
              <div class="ew-theme-grid">
                <button
                  v-for="opt in UI_THEME_OPTIONS"
                  :key="opt.id"
                  type="button"
                  class="ew-theme-opt"
                  :class="{ 'is-active': uiTheme === opt.id }"
                  :aria-pressed="uiTheme === opt.id"
                  @click="onSaveUiTheme(opt.id)"
                >
                  <span class="ew-swatch" :style="{ background: opt.swatch }" aria-hidden="true" />
                  <div>
                    <div class="ew-theme-name">{{ opt.name }}</div>
                    <div class="ew-theme-desc">{{ opt.desc }}</div>
                  </div>
                </button>
              </div>
            </div>
          </div>
        </template>
      </section>
    </div>
  </div>
</template>
