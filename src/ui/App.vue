<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { WorldEngine } from '@/engine/pipeline';
import { createOpenAiCaller, fetchModelList } from '@/engine/llm-client';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { collectAncestorRevIds, isMemoryInvalidatedInBranch } from '@/storage/repository';
import type { MainAiRecallSnapshot } from '@/storage/events';
import { createStFilesTransport, syncChatPull, syncChatPush } from '@/storage/sync';
import {
  ChatBackupSchema,
  hashText,
  type BootstrapLoreCatalog,
  type ChatMeta,
  type EntityRecord,
  type GlobalSettings,
  type LlmConfig,
  type MemoryRecord,
  type MemoryRuntimeConfig,
  type Revision,
  type RunTrace,
  type SceneRecord,
  type WorldbookTarget,
} from '@/storage/schema';
import {
  applyWorldInjection,
  buildWorldLoreSourceFromCatalog,
  currentChatId,
  fillChatInput,
  loadGlobalSettings,
  readCurrentChatContext,
  readWorldLoreCatalog,
  saveGlobalSettings,
  subscribeHostEvents,
} from '@/host/st-host';
import NowPage from './pages/NowPage.vue';
import CharactersPage from './pages/CharactersPage.vue';
import WorldPage from './pages/WorldPage.vue';
import GraphMemoryPage from './pages/GraphMemoryPage.vue';
import TraceSettingsPage from './pages/TraceSettingsPage.vue';
import { WORLDBOOK_TARGET_LABEL } from './labels';

const props = defineProps<{ engine: WorldEngine }>();

const TABS = [
  { id: 'now', label: '此刻', short: '此刻' },
  { id: 'characters', label: '人物', short: '人物' },
  { id: 'world', label: '世界', short: '世界' },
  { id: 'graph', label: '关系与记忆', short: '记忆' },
  { id: 'trace', label: '轨迹与设置', short: '设置' },
] as const;
type TabId = (typeof TABS)[number]['id'];

const open = ref(false);
const orbEl = ref<HTMLButtonElement | null>(null);
const shellEl = ref<HTMLElement | null>(null);
const mainEl = ref<HTMLElement | null>(null);
const ready = ref(false);
const activeTab = ref<TabId>('now');
const immersive = ref(true);
const busy = ref(false);
const progressText = ref('');
const globalSettings = ref<GlobalSettings>(loadGlobalSettings());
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
const syncStatusText = ref('');
const syncConflict = ref<{ local_head: string | null; remote_head: string | null } | null>(null);
const bootstrapCatalog = ref<BootstrapLoreCatalog | null>(null);
const bootstrapSelectedKeys = ref<string[]>([]);
const bootstrapExcludedReasons = ref<Record<string, string>>({});
const bootstrapAiBusy = ref(false);
const bootstrapHasSavedSelection = ref(false);

const chat = ref<ChatMeta | null>(null);
const revisions = ref<Revision[]>([]);
const revision = ref<Revision | null>(null);
const memories = ref<MemoryRecord[]>([]);
const scenes = ref<SceneRecord[]>([]);
const traces = ref<RunTrace[]>([]);

let epoch = 0;
let refreshSeq = 0;
let pendingAutoRun = false;
let abortCtrl: AbortController | null = null;
let autoTimer: ReturnType<typeof setTimeout> | null = null;
let disposeEvents: (() => void) | null = null;
let disposeRecallEvent: (() => void) | null = null;
const syncTransport = createStFilesTransport();

const hasUnreadReach = computed(() =>
  (revision.value?.snapshot.entities ?? []).some(
    (e) => e.kind === 'npc' && e.status === 'active' && Boolean(e.state.proactive_reach),
  ),
);

const worldbookPreview = computed(() =>
  pluginEnabled.value && revision.value
    ? projectWorldbookEntries(revision.value, {
        physiologyEnabled: Boolean(chat.value?.switches.physiology),
        skillsEnabled: Boolean(chat.value?.switches.skills),
        commSpeed: chat.value?.comm_speed,
        chronicleIndex: memories.value
          .filter((m) => m.kind === 'chronicle' && !m.invalidated_rev_id)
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

function persistSettings(next: GlobalSettings): void {
  globalSettings.value = next;
  saveGlobalSettings(next);
  syncEngineLlmCallers(next);
}

async function refresh(): Promise<void> {
  const seq = ++refreshSeq;
  try {
    const ctx = readCurrentChatContext();
    if (!ctx) return;
    const meta = await props.engine.ensureChat(ctx.chatId, ctx.title);
    if (seq !== refreshSeq || currentChatId() !== ctx.chatId) return;
    const revs = await props.engine.repo.listRevisions(ctx.chatId);
    if (seq !== refreshSeq || currentChatId() !== ctx.chatId) return;
    const head = meta.head_rev_id ? (revs.find((r) => r.rev_id === meta.head_rev_id) ?? null) : null;
    const ancestors = head ? collectAncestorRevIds(revs, head.rev_id) : new Set<string>();
    const [mems, rawScenes, trs] = await Promise.all([
      head
        ? props.engine.repo.listMemories(ctx.chatId, {
            revIds: ancestors,
            maxRevealOrder: head.story_order,
            includePinned: true,
          })
        : Promise.resolve<MemoryRecord[]>([]),
      head ? props.engine.repo.listScenes(ctx.chatId, undefined, 50) : Promise.resolve<SceneRecord[]>([]),
      props.engine.repo.listRunTraces(ctx.chatId, 30),
    ]);
    if (seq !== refreshSeq || currentChatId() !== ctx.chatId) return;
    chat.value = meta;
    revisions.value = [...revs].sort((a, b) => b.floor - a.floor || b.created_at - a.created_at);
    revision.value = head;
    // 分支级双时态视图：仅将指向当前祖先链的失效标记视为失效，防回滚/切 swipe 后界面隐藏已复活记忆
    memories.value = mems.map((m) =>
      isMemoryInvalidatedInBranch(m, ancestors)
        ? m
        : { ...m, invalidated_rev_id: null, invalidated_rev_ids: undefined },
    );
    scenes.value = rawScenes.filter((s) => ancestors.has(s.rev_id)).slice(0, 25);
    traces.value = trs;
  } catch (err) {
    if (seq !== refreshSeq) return;
    // 读不出来时要说出来，而不是让界面一直停在空状态
    progressText.value = `读取世界数据失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    if (seq === refreshSeq) ready.value = true;
  }
}

async function runUpdate(manual = true): Promise<void> {
  if (!pluginEnabled.value) {
    if (manual) progressText.value = '彼方世界已全局关闭，请先开启顶栏总开关';
    return;
  }
  if (busy.value || bootstrapAiBusy.value) {
    if (!manual) pendingAutoRun = true;
    return;
  }
  const ctx = readCurrentChatContext();
  if (!ctx || ctx.messages.length === 0) return;
  if (!llmConfig.value.baseUrl.trim() || !llmConfig.value.model.trim()) {
    progressText.value = '请先在「轨迹与设置」填写主接口地址与模型名';
    if (manual) activeTab.value = 'trace';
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

    // 自动触发走严格幂等守卫（开场白 / 字数闸 / 频率闸 / 重复楼层 / 非最新楼层）
    if (!manual) {
      const headRev = meta.head_rev_id ? await props.engine.repo.getRevision(meta.head_rev_id) : null;
      const baseFloor = Math.max(headRev?.floor ?? 0, meta.cleared_after_floor ?? 0);
      const unprocessedAiCount = targetList.filter((m) => m.floor > baseFloor).length;
      const guard = await props.engine.shouldAutoRun({
        chatId: startedChatId,
        floor: latestAi.floor,
        swipeId: latestAi.swipeId,
        text: latestAi.text,
        unprocessedAiCount,
      });
      if (ticket !== epoch || currentChatId() !== startedChatId) return;
      if (!guard.ok) {
        lastSkip.value = { time: Date.now(), floor: latestAi.floor, reason: guard.reason };
        return;
      }
      lastSkip.value = null;
    }

    const prevUser = [...ctx.messages].reverse().find((m) => m.isUser && m.floor < latestAi.floor);
    // 提取前 2~3 楼简短前情供 Stage 1 消解代词指代（跳过当前最新回复本身）
    const recentContext = ctx.messages
      .filter((m) => m.floor < latestAi.floor && m.floor !== prevUser?.floor)
      .slice(-3)
      .map((m) => `${m.isUser ? '玩家' : '正文'}（第 ${m.floor} 楼）：${m.text}`)
      .join('\n\n');
    const needBootstrap = !meta.head_rev_id && !meta.bootstrapped_at;

    progressText.value = '正在准备推演…';
    syncEngineLlmCallers(globalSettings.value);

    let bootstrapSource = undefined;
    if (needBootstrap) {
      const catalog = await readWorldLoreCatalog();
      if (ticket !== epoch || currentChatId() !== startedChatId) return;
      if (catalog) {
        const saved = globalSettings.value.bootstrap_lore_selection[catalog.char_key];
        if (Array.isArray(saved)) {
          bootstrapSource = buildWorldLoreSourceFromCatalog(catalog, new Set(saved));
        } else {
          const defaultCandidates = catalog.entries.filter((e) => e.default_selected);
          if (defaultCandidates.length > 0) {
            progressText.value = '首次建档 · 正在用 AI 剔除非设定世界书条目…';
            try {
              const filtered = await props.engine.selectBootstrapLoreWithAi(
                defaultCandidates,
                abortCtrl.signal,
              );
              if (ticket !== epoch || currentChatId() !== startedChatId) return;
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
    await props.engine.runRound({
      chatId: startedChatId,
      floor: latestAi.floor,
      swipeId: latestAi.swipeId,
      latestReply: latestAi.text,
      userInput: prevUser?.text ?? '',
      playerName: ctx.playerName,
      playerPersona: ctx.playerPersona,
      recentContext: recentContext || undefined,
      bootstrapSource,
      signal: abortCtrl.signal,
      onProgress: (stage) => {
        if (ticket === epoch) progressText.value = stage;
      },
    });
    if (ticket !== epoch || currentChatId() !== startedChatId) return;
    progressText.value = '本轮推演已完成';
    await refresh();
  } catch (err) {
    if (ticket !== epoch) return;
    progressText.value = `推演失败：${err instanceof Error ? err.message : String(err)}`;
    await refresh();
  } finally {
    if (ticket === epoch) {
      busy.value = false;
      abortCtrl = null;
      if (pendingAutoRun) {
        pendingAutoRun = false;
        scheduleAutoRun();
      }
    }
  }
}

async function onOpenBootstrapPicker(): Promise<void> {
  if (busy.value || bootstrapAiBusy.value) return;
  const catalog = await readWorldLoreCatalog();
  if (!catalog) {
    progressText.value = '未检测到当前聊天上下文';
    return;
  }
  const saved = globalSettings.value.bootstrap_lore_selection[catalog.char_key];
  const validKeys = new Set(catalog.entries.map((e) => e.entry_key));
  if (Array.isArray(saved)) {
    bootstrapSelectedKeys.value = saved.filter((k) => validKeys.has(k));
    bootstrapHasSavedSelection.value = true;
  } else {
    bootstrapSelectedKeys.value = catalog.entries
      .filter((e) => e.default_selected)
      .map((e) => e.entry_key);
    bootstrapHasSavedSelection.value = false;
  }
  bootstrapExcludedReasons.value = {};
  bootstrapCatalog.value = catalog;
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
    progressText.value = '彼方世界已全局关闭，请先开启顶栏总开关';
    return;
  }
  if (busy.value || bootstrapAiBusy.value || !bootstrapCatalog.value) return;
  if (!llmConfig.value.baseUrl.trim() || !llmConfig.value.model.trim()) {
    progressText.value = '请先在「轨迹与设置」填写主接口地址与模型名';
    activeTab.value = 'trace';
    return;
  }
  const targetSet = new Set(targetKeys);
  const candidates = bootstrapCatalog.value.entries.filter((e) => targetSet.has(e.entry_key));
  if (candidates.length === 0) return;

  const ticket = epoch;
  bootstrapAiBusy.value = true;
  progressText.value = `正在调用 AI 筛选 ${candidates.length} 条世界书设定…`;
  abortCtrl = new AbortController();
  syncEngineLlmCallers(globalSettings.value);
  try {
    const res = await props.engine.selectBootstrapLoreWithAi(candidates, abortCtrl.signal);
    if (ticket !== epoch || !bootstrapCatalog.value) return;
    const nextSelected = new Set(bootstrapSelectedKeys.value.filter((k) => !targetSet.has(k)));
    for (const k of res.selectedKeys) nextSelected.add(k);
    bootstrapSelectedKeys.value = [...nextSelected];
    bootstrapExcludedReasons.value = {
      ...bootstrapExcludedReasons.value,
      ...res.excludedReasonsByKey,
    };
    progressText.value = `AI 智能筛选完成：保留 ${res.keptCount} / ${res.totalCount} 条（仅在插件内生效，未改动酒馆世界书，请确认后建档）`;
  } catch (err) {
    if (ticket !== epoch) return;
    progressText.value = `AI 筛选失败（原勾选未改动）：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    if (ticket === epoch) {
      bootstrapAiBusy.value = false;
      abortCtrl = null;
    }
  }
}

async function onConfirmBootstrap(): Promise<void> {
  if (!pluginEnabled.value) {
    progressText.value = '彼方世界已全局关闭，请先开启顶栏总开关';
    return;
  }
  if (busy.value || bootstrapAiBusy.value || !bootstrapCatalog.value) return;
  const ctx = readCurrentChatContext();
  if (!ctx) return;
  if (!llmConfig.value.baseUrl.trim() || !llmConfig.value.model.trim()) {
    progressText.value = '请先在「轨迹与设置」填写主接口地址与模型名';
    activeTab.value = 'trace';
    return;
  }
  const catalog = bootstrapCatalog.value;
  const pickedKeys = [...bootstrapSelectedKeys.value];
  persistSettings({
    ...globalSettings.value,
    bootstrap_lore_selection: {
      ...globalSettings.value.bootstrap_lore_selection,
      [catalog.char_key]: pickedKeys,
    },
  });
  const source = buildWorldLoreSourceFromCatalog(catalog, new Set(pickedKeys));
  bootstrapCatalog.value = null;

  const ticket = epoch;
  const startedChatId = ctx.chatId;
  busy.value = true;
  progressText.value = `正在读取角色卡与 ${source.entries.length} 条世界书初始化世界…`;
  abortCtrl = new AbortController();
  syncEngineLlmCallers(globalSettings.value);
  try {
    const { result } = await props.engine.bootstrapWorld({
      chatId: startedChatId,
      title: ctx.title,
      source,
      signal: abortCtrl.signal,
      onProgress: (stage) => {
        if (ticket === epoch) progressText.value = stage;
      },
    });
    if (ticket !== epoch || readCurrentChatContext()?.chatId !== startedChatId) return;
    progressText.value = result.notes[0] ?? '世界冷启动初始化已完成';
    await refresh();
  } catch (err) {
    if (ticket !== epoch) return;
    progressText.value = `初始化失败：${err instanceof Error ? err.message : String(err)}`;
    await refresh();
  } finally {
    if (ticket === epoch) {
      busy.value = false;
      abortCtrl = null;
    }
  }
}

async function onExpandScene(payload: {
  participantIds: string[];
  location: string;
  premise: string;
}): Promise<void> {
  if (!pluginEnabled.value) {
    progressText.value = '彼方世界已全局关闭，请先开启顶栏总开关';
    return;
  }
  if (!chat.value || busy.value || bootstrapAiBusy.value) return;
  const ticket = epoch;
  const startedChatId = chat.value.chat_id;
  busy.value = true;
  progressText.value = '正在实演隔离幕间小剧场…';
  abortCtrl = new AbortController();
  syncEngineLlmCallers(globalSettings.value);
  try {
    await props.engine.expandSceneOnDemand({
      chatId: startedChatId,
      participantIds: payload.participantIds,
      location: payload.location,
      premise: payload.premise,
      signal: abortCtrl.signal,
    });
    if (ticket !== epoch || currentChatId() !== startedChatId) return;
    progressText.value = '幕间小剧场已生成';
    await refresh();
  } catch (err) {
    if (ticket !== epoch) return;
    progressText.value = `小剧场失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    if (ticket === epoch) {
      busy.value = false;
      abortCtrl = null;
    }
  }
}

function onSaveLlm(cfg: LlmConfig): void {
  persistSettings({
    ...globalSettings.value,
    llm: {
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      temperature: cfg.temperature ?? 0.3,
      maxTokens: cfg.maxTokens ?? 4096,
      ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
    },
  });
  progressText.value = '主接口配置已保存';
}

function onSaveBackstageLlm(cfg: LlmConfig | null): void {
  if (!cfg || !cfg.baseUrl.trim() || !cfg.model.trim()) {
    const next = { ...globalSettings.value };
    delete next.backstage_llm;
    persistSettings(next);
    progressText.value = '已关闭独立幕后模型（与主接口共用）';
    return;
  }
  persistSettings({
    ...globalSettings.value,
    backstage_llm: {
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      model: cfg.model,
      temperature: cfg.temperature ?? 0.45,
      maxTokens: cfg.maxTokens ?? 4096,
      ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
    },
  });
  progressText.value = '幕后推演独立模型已保存';
}

function onSaveMemoryCfg(cfg: MemoryRuntimeConfig): void {
  persistSettings({ ...globalSettings.value, memory: cfg });
  progressText.value = '记忆增强配置已保存';
}

async function onSaveWorldbookTarget(target: WorldbookTarget): Promise<void> {
  const prevTarget = globalSettings.value.worldbook_target;
  persistSettings({ ...globalSettings.value, worldbook_target: target });
  progressText.value = `注入方式已切至：${WORLDBOOK_TARGET_LABEL[target]}`;
  if (!pluginEnabled.value) return;
  if ((prevTarget === 'chat' || prevTarget === 'char_primary') && prevTarget !== target) {
    await applyWorldInjection([], 'off', '', {
      sweepStaleBooks: true,
      deleteEmptyChatBook: prevTarget === 'chat',
    }).catch(() => {});
  }
  if (chat.value) await props.engine.syncWorldbookForChat(chat.value.chat_id);
}

async function onToggleEnabled(next: boolean): Promise<void> {
  persistSettings({ ...globalSettings.value, enabled: next });
  if (!next) {
    invalidateInFlight();
    lastRecall.value = null;
    await applyWorldInjection([], 'off', '', {
      sweepStaleBooks: true,
      deleteEmptyChatBook: true,
    }).catch(() => {});
    progressText.value = '已关闭彼方世界：不再调用模型，已清理当前世界书条目与内存注入（历史数据完整保留）';
    return;
  }
  progressText.value = '已开启彼方世界，正在恢复当前聊天注入…';
  const ctx = readCurrentChatContext();
  if (ctx) {
    const meta = await props.engine.repo.getChat(ctx.chatId);
    const head = meta?.head_rev_id ? await props.engine.repo.getRevision(meta.head_rev_id) : null;
    const maxFloor = Math.max(-1, ctx.messages.length - 1);
    // 若关闭期间删过楼层，先将 head_rev_id 回退至当前实际最大楼层，避免把已删时间线注入并卡死自动更新
    if (head && head.floor > maxFloor) {
      await props.engine.rollbackFloorDelete(ctx.chatId, maxFloor);
    }
  }
  await refresh();
  const id = currentChatId();
  if (id) {
    await props.engine.syncWorldbookForChat(id);
  }
  progressText.value = '彼方世界已恢复运行';
}

async function onRefreshRecall(): Promise<void> {
  if (!pluginEnabled.value || !chat.value || recallRefreshing.value) return;
  recallRefreshing.value = true;
  try {
    await props.engine.syncWorldbookForChat(chat.value.chat_id);
  } finally {
    recallRefreshing.value = false;
  }
}

function onSavePreset(name: string, cfg: LlmConfig): void {
  persistSettings({
    ...globalSettings.value,
    presets: {
      ...globalSettings.value.presets,
      [name]: {
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
        temperature: cfg.temperature ?? 0.3,
        maxTokens: cfg.maxTokens ?? 4096,
        ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
      },
    },
  });
  progressText.value = `已保存预设「${name}」`;
}

function onLoadPreset(name: string): void {
  const preset = globalSettings.value.presets[name];
  if (!preset) return;
  persistSettings({ ...globalSettings.value, llm: { ...preset } });
  progressText.value = `已加载预设「${name}」`;
}

function onDeletePreset(name: string): void {
  const nextPresets = { ...globalSettings.value.presets };
  delete nextPresets[name];
  persistSettings({ ...globalSettings.value, presets: nextPresets });
  progressText.value = `已删除预设「${name}」`;
}

async function onFetchModels(cfg: LlmConfig): Promise<void> {
  if (fetchingModels.value) return;
  fetchingModels.value = true;
  try {
    const list = await fetchModelList({ baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
    modelCandidates.value = list;
    progressText.value = list.length ? `获取到 ${list.length} 个模型` : '接口未返回模型列表';
  } catch (err) {
    progressText.value = `拉取模型失败：${err instanceof Error ? err.message : String(err)}`;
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
    progressText.value = list.length ? `获取到 ${list.length} 个幕后候选模型` : '接口未返回模型列表';
  } catch (err) {
    progressText.value = `拉取幕后模型失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    fetchingBackstageModels.value = false;
  }
}

async function onTestLlm(cfg: LlmConfig): Promise<void> {
  try {
    const caller = createOpenAiCaller(cfg);
    await caller({
      messages: [{ role: 'user', content: '回复OK' }],
      maxTokens: 8,
    });
    progressText.value = '连接测试成功';
  } catch (err) {
    progressText.value = `连接测试失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

async function onSaveSwitches(switches: ChatMeta['switches']): Promise<void> {
  if (!chat.value) return;
  const chatId = chat.value.chat_id;
  // 乐观更新本地开关，底层串行读最新 ChatMeta 仅合并 switches，绝不覆写推演中的 head_rev_id
  chat.value = { ...chat.value, switches, updated_at: Date.now() };
  const saved = await props.engine.updateChatSwitches(chatId, switches);
  if (saved && chat.value?.chat_id === chatId) {
    chat.value = saved;
  }
}

async function onCheckoutRev(revId: string): Promise<void> {
  if (!chat.value) return;
  invalidateInFlight();
  await props.engine.checkoutRevision(chat.value.chat_id, revId);
  progressText.value = '已切换到所选快照并重刷世界书';
  await refresh();
}

async function onGcOrphans(): Promise<void> {
  if (!chat.value) return;
  const res = await props.engine.gcChatOrphans(chat.value.chat_id);
  progressText.value = `已清理：${res.deletedRevisions} 快照 / ${res.deletedMemories} 记忆 / ${res.deletedScenes} 纪要`;
  await refresh();
}

async function onExportChat(): Promise<void> {
  if (!chat.value) return;
  const bundle = await props.engine.repo.exportChatBundle(chat.value.chat_id);
  if (!bundle) return;
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `elsewhere-${chat.value.title.replace(/[\\/:*?"<>|]/g, '_')}.json`;
  a.click();
  URL.revokeObjectURL(url);
  progressText.value = '已导出当前聊快照 JSON';
}

async function onImportChat(file: File): Promise<void> {
  try {
    const raw = JSON.parse(await file.text());
    const bundle = ChatBackupSchema.parse(raw);
    invalidateInFlight();
    props.engine.bumpChatEpoch(bundle.chat.chat_id);
    await props.engine.repo.importChatBundle(bundle);
    if (bundle.chat.chat_id === currentChatId()) {
      await props.engine.syncWorldbookForChat(bundle.chat.chat_id);
    }
    progressText.value = `已导入 ${bundle.revisions.length} 个快照 / ${bundle.memories.length} 条记忆`;
    await refresh();
  } catch (err) {
    progressText.value = `导入失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

async function onClearChat(): Promise<void> {
  const ctx = readCurrentChatContext();
  if (!chat.value) return;
  invalidateInFlight();
  const maxFloor = ctx ? Math.max(-1, ctx.messages.length - 1) : null;
  await props.engine.clearChatData(chat.value.chat_id, maxFloor);
  lastSkip.value = null;
  progressText.value = '已清空本聊世界数据';
  await refresh();
}

async function onClearTraces(): Promise<void> {
  if (!chat.value) return;
  await props.engine.repo.clearRunTraces(chat.value.chat_id);
  lastSkip.value = null;
  traces.value = [];
  progressText.value = '已清空运行日志';
}

async function onCopyReport(): Promise<void> {
  const latest = traces.value[0] ?? null;
  const report = [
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
    progressText.value = '已复制排障报告到剪贴板';
  } catch {
    progressText.value = '剪贴板不可用，请手动复制日志';
  }
}

async function onUpdateEntity(
  entityId: string,
  patch: Partial<
    Pick<
      EntityRecord,
      | 'avatar_ref'
      | 'gender'
      | 'romance_enabled'
      | 'romance_mode'
      | 'romance_temperament'
      | 'attachment_style'
      | 'core_boundary'
      | 'locked_fields'
      | 'status'
      | 'deceased_at'
      | 'deceased_reason'
    >
  >,
): Promise<void> {
  if (!chat.value || busy.value) return;
  await props.engine.updateEntityPatch(chat.value.chat_id, entityId, patch);
  await refresh();
}

async function onToggleMemory(
  memoryId: string,
  patch: { pinned?: boolean; locked?: boolean },
): Promise<void> {
  if (!chat.value || busy.value) return;
  await props.engine.toggleMemoryFlag(chat.value.chat_id, memoryId, patch);
  await refresh();
}

async function onToggleDisclosureLock(edgeId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  await props.engine.toggleDisclosureLock(chat.value.chat_id, edgeId);
  await refresh();
}

async function onRemoveSnapshotRecord(kind: 'item' | 'skill' | 'clue', id: string): Promise<void> {
  if (!chat.value || busy.value) return;
  await props.engine.removeSnapshotRecord(chat.value.chat_id, kind, id);
  await refresh();
}

async function onSyncPull(): Promise<void> {
  if (!chat.value) return;
  const targetChatId = chat.value.chat_id;
  invalidateInFlight();
  try {
    const res = await syncChatPull(props.engine.repo, syncTransport, targetChatId);
    syncConflict.value = null;
    syncStatusText.value =
      res.status === 'noop' ? '已是最新' : `已拉取 ${res.status === 'synced' ? res.files_count : 0} 个文件`;
    await refresh();
    await props.engine.syncWorldbookForChat(targetChatId);
  } catch (err) {
    syncStatusText.value = `拉取失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

async function onSyncPush(force = false): Promise<void> {
  if (!chat.value || busy.value) return;
  try {
    const res = await syncChatPush(props.engine.repo, syncTransport, chat.value.chat_id, { force });
    if (res.status === 'conflict') {
      syncConflict.value = { local_head: res.local_head, remote_head: res.remote_head };
      syncStatusText.value = '检测到冲突';
      return;
    }
    syncConflict.value = null;
    syncStatusText.value =
      res.status === 'noop' ? '无可推送内容' : `已推送 ${res.files_count} 个文件`;
  } catch (err) {
    syncStatusText.value = `推送失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

async function onUndoEntity(entityId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  await props.engine.undoEntityInHead(chat.value.chat_id, entityId);
  await refresh();
}

async function onClearReach(entityId: string): Promise<void> {
  if (!chat.value || busy.value) return;
  await props.engine.clearProactiveReach(chat.value.chat_id, entityId);
  await refresh();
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

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  disposeRecallEvent = props.engine.events.on('recall:updated', (payload) => {
    if (payload.chatId !== currentChatId()) return;
    if ('cleared' in payload) {
      lastRecall.value = null;
      return;
    }
    lastRecall.value = payload;
  });
  void refresh().then(() => {
    if (!pluginEnabled.value) {
      void applyWorldInjection([], 'off', '', {
        sweepStaleBooks: true,
        deleteEmptyChatBook: true,
      }).catch(() => {});
    }
  });
  scheduleBootRetry();
  disposeEvents = subscribeHostEvents({
    onMessageReceived: () => {
      if (!pluginEnabled.value) return;
      scheduleAutoRun();
    },
    onMessageDeleted: async (maxFloor) => {
      if (!pluginEnabled.value) return;
      const ctx = readCurrentChatContext();
      if (!ctx) return;
      invalidateInFlight();
      await props.engine.rollbackFloorDelete(ctx.chatId, maxFloor);
      await refresh();
    },
    onMessageSwiped: async (floor, swipeId) => {
      if (!pluginEnabled.value) return;
      const ctx = readCurrentChatContext();
      if (!ctx) return;
      const targetChatId = ctx.chatId;
      const meta = await props.engine.ensureChat(targetChatId, ctx.title);
      if (currentChatId() !== targetChatId || !pluginEnabled.value) return;
      const latestAiFloor = [...ctx.messages].reverse().find((m) => !m.isUser)?.floor ?? -1;
      const headRev = meta.head_rev_id
        ? await props.engine.repo.getRevision(meta.head_rev_id)
        : null;
      if (currentChatId() !== targetChatId || !pluginEnabled.value) return;
      const headFloor = headRev?.floor ?? -1;
      // lag_one_floor 下仅当最新楼尚未被手动推演过时才忽略其 swipe；若已推演到该楼则必须正常回退
      if (meta.switches.lag_one_floor && floor === latestAiFloor && headFloor < floor) return;
      invalidateInFlight();
      const res = await props.engine.switchSwipe(targetChatId, floor, swipeId);
      if (currentChatId() !== targetChatId) return;
      await refresh();
      if (currentChatId() !== targetChatId || !pluginEnabled.value) return;
      const swipedMsg = ctx.messages.find((m) => m.floor === floor && !m.isUser);
      if (!res.matched && swipedMsg && swipedMsg.text.trim() && meta.switches.auto_update) {
        scheduleAutoRun();
      }
    },
    onMessageEdited: async (floor, newText) => {
      if (!pluginEnabled.value) return;
      const ctx = readCurrentChatContext();
      if (!ctx) return;
      const targetChatId = ctx.chatId;
      const wasBusy = busy.value;
      if (wasBusy) invalidateInFlight();
      const res = await props.engine.invalidateEditedFloor(targetChatId, floor, hashText(newText));
      if (currentChatId() !== targetChatId || !pluginEnabled.value) return;
      if (res.invalidated) {
        invalidateInFlight();
        await refresh();
      } else if (wasBusy) {
        const meta = await props.engine.repo.getChat(targetChatId);
        const headRev = meta?.head_rev_id
          ? await props.engine.repo.getRevision(meta.head_rev_id)
          : null;
        if (currentChatId() !== targetChatId || !pluginEnabled.value) return;
        if (floor >= (headRev?.floor ?? -1) && meta?.switches.auto_update) {
          scheduleAutoRun();
        }
      }
    },
    onBeforeGenerate: async () => {
      if (!pluginEnabled.value) return;
      const ctx = readCurrentChatContext();
      if (ctx) await props.engine.syncWorldbookForChat(ctx.chatId);
    },
    onChatChanged: async (chatId) => {
      invalidateInFlight();
      lastSkip.value = null;
      lastRecall.value = null;
      bootstrapCatalog.value = null;
      bootstrapExcludedReasons.value = {};
      if (!chatId) {
        // 离开聊天回到酒馆首页：清空界面与内存提示词残留
        chat.value = null;
        revision.value = null;
        revisions.value = [];
        memories.value = [];
        scenes.value = [];
        traces.value = [];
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
    },
  });
});

// 酒馆可能比扩展晚就绪：挂载时读不到聊天上下文就隔一会儿再试几次
let bootRetries = 0;
function scheduleBootRetry(): void {
  if (chat.value || bootRetries >= 8) return;
  bootRetries++;
  window.setTimeout(() => {
    void refresh().then(() => {
      if (chat.value && !pluginEnabled.value) {
        void applyWorldInjection([], 'off', '', {
          sweepStaleBooks: true,
          deleteEmptyChatBook: true,
        }).catch(() => {});
        return;
      }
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
    invalidateInFlight();
    lastSkip.value = null;
    lastRecall.value = null;
    bootstrapCatalog.value = null;
    bootstrapExcludedReasons.value = {};
    chat.value = null;
    revision.value = null;
    revisions.value = [];
    memories.value = [];
    scenes.value = [];
    traces.value = [];
    void applyWorldInjection([], 'off', '').catch(() => {});
    return;
  }
  if (id && chat.value?.chat_id !== id) {
    invalidateInFlight();
    lastSkip.value = null;
    lastRecall.value = null;
    bootstrapCatalog.value = null;
    bootstrapExcludedReasons.value = {};
    void refresh().then(() => {
      if (currentChatId() !== id) return;
      if (!pluginEnabled.value) {
        return applyWorldInjection([], 'off', '', {
          sweepStaleBooks: true,
          deleteEmptyChatBook: true,
        }).catch(() => {});
      }
      return props.engine.syncWorldbookForChat(id);
    });
  }
}

watch(open, (isOpen) => {
  if (isOpen) {
    syncWithHostChat();
    if (!chatWatchTimer) chatWatchTimer = window.setInterval(syncWithHostChat, 1500);
  } else if (chatWatchTimer) {
    clearInterval(chatWatchTimer);
    chatWatchTimer = null;
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown);
  if (chatWatchTimer) clearInterval(chatWatchTimer);
  chatWatchTimer = null;
  invalidateInFlight();
  disposeEvents?.();
  disposeEvents = null;
  disposeRecallEvent?.();
  disposeRecallEvent = null;
});
</script>

<template>
  <button
    ref="orbEl"
    type="button"
    class="ew-orb"
    :class="{ 'is-paused': !pluginEnabled }"
    :aria-expanded="open"
    :aria-label="
      !pluginEnabled
        ? '彼方世界工作台（已全局关闭）'
        : hasUnreadReach
          ? '彼方世界工作台（有未读来信）'
          : '彼方世界工作台'
    "
    :title="pluginEnabled ? '彼方世界' : '彼方世界（已关闭）'"
    @click="open = !open"
  >
    <svg class="ew-mark" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8.25" />
      <path class="ew-mark-lit" d="M10 1.75a8.25 8.25 0 0 0 0 16.5 4.2 8.25 0 0 1 0-16.5z" />
    </svg>
    <svg v-if="busy" class="ew-orb-ring" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="23" />
    </svg>
    <span v-if="pluginEnabled && hasUnreadReach" class="ew-orb-dot" aria-hidden="true" />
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
          <svg class="ew-mark" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="8.25" />
            <path class="ew-mark-lit" d="M10 1.75a8.25 8.25 0 0 0 0 16.5 4.2 8.25 0 0 1 0-16.5z" />
          </svg>
          <span>彼方世界</span>
        </div>
        <nav class="ew-nav" aria-label="主导航">
          <button
            v-for="tab in TABS"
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
            <span class="ew-nav-full" aria-hidden="true">{{ tab.label }}</span>
            <span class="ew-nav-short" aria-hidden="true">{{ tab.short }}</span>
            <span v-if="tab.id === 'now' && hasUnreadReach" class="ew-nav-dot" aria-hidden="true" />
          </button>
        </nav>
      </aside>

      <header class="ew-top">
        <div class="ew-scope">
          <svg class="ew-mark ew-scope-mark" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="10" r="8.25" />
            <path class="ew-mark-lit" d="M10 1.75a8.25 8.25 0 0 0 0 16.5 4.2 8.25 0 0 1 0-16.5z" />
          </svg>
          <span class="ew-scope-name">{{ chat?.title || '尚未进入聊天' }}</span>
        </div>
        <div class="ew-top-actions">
          <button
            type="button"
            class="ew-power-btn"
            :class="{ 'is-off': !pluginEnabled }"
            :aria-pressed="pluginEnabled"
            :title="pluginEnabled ? '点击全局关闭彼方世界（停推演并清理已写入世界书）' : '点击重新开启彼方世界'"
            @click="onToggleEnabled(!pluginEnabled)"
          >
            <span class="ew-power-dot" aria-hidden="true" />
            <span>{{ pluginEnabled ? '运行中' : '已关闭' }}</span>
          </button>
          <div class="ew-seg" role="group" aria-label="视角">
            <button type="button" class="ew-seg-btn" :aria-pressed="immersive" @click="immersive = true">
              沉浸见闻
            </button>
            <button type="button" class="ew-seg-btn" :aria-pressed="!immersive" @click="immersive = false">
              上帝视角
            </button>
          </div>
          <button type="button" class="ew-icon-btn" aria-label="收起工作台" title="收起" @click="open = false">
            <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      </header>

      <div class="ew-body">
        <div v-if="progressText" class="ew-status" :class="{ 'is-busy': busy }">
          <p class="ew-status-text" role="status" aria-live="polite">{{ progressText }}</p>
          <button
            v-if="!busy"
            type="button"
            class="ew-status-x"
            aria-label="关闭提示"
            @click="progressText = ''"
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
          :revision="revision"
          :scenes="scenes"
          :immersive="immersive"
          :busy="busy"
          :theater-enabled="Boolean(chat?.switches.backstage_theater)"
          :skills-enabled="Boolean(chat?.switches.skills)"
          :bootstrap-catalog="bootstrapCatalog"
          :bootstrap-selected-keys="bootstrapSelectedKeys"
          :bootstrap-excluded-reasons="bootstrapExcludedReasons"
          :bootstrap-ai-busy="bootstrapAiBusy"
          :bootstrap-has-saved-selection="bootstrapHasSavedSelection"
          @run-update="runUpdate(true)"
          @open-bootstrap-picker="onOpenBootstrapPicker"
          @close-bootstrap-picker="onCloseBootstrapPicker"
          @update-bootstrap-selection="onUpdateBootstrapSelection"
          @ai-filter-bootstrap="onAiFilterBootstrap"
          @confirm-bootstrap="onConfirmBootstrap"
          @abort="abortCtrl?.abort()"
          @fill-input="fillChatInput"
          @clear-reach="onClearReach"
          @undo-entity="onUndoEntity"
          @remove-item="(id) => onRemoveSnapshotRecord('item', id)"
          @remove-skill="(id) => onRemoveSnapshotRecord('skill', id)"
          @expand-scene="onExpandScene"
          @go-settings="activeTab = 'trace'"
        />
        <CharactersPage
          v-else-if="activeTab === 'characters'"
          :revision="revision"
          :memories="memories"
          :immersive="immersive"
          :physiology-enabled="Boolean(chat?.switches.physiology)"
          :busy="busy"
          @update-entity="onUpdateEntity"
        />
        <WorldPage
          v-else-if="activeTab === 'world'"
          :revision="revision"
          :immersive="immersive"
          :comm-speed="chat?.comm_speed"
          :busy="busy"
          @remove-clue="(id) => onRemoveSnapshotRecord('clue', id)"
        />
        <GraphMemoryPage
          v-else-if="activeTab === 'graph'"
          :revision="revision"
          :memories="memories"
          :immersive="immersive"
          @toggle-memory="onToggleMemory"
          @toggle-disclosure-lock="onToggleDisclosureLock"
        />
        <TraceSettingsPage
          v-else
          :chat="chat"
          :revisions="revisions"
          :traces="traces"
          :global-settings="globalSettings"
          :plugin-enabled="pluginEnabled"
          :llm-config="llmConfig"
          :backstage-llm-config="backstageLlmConfig"
          :memory-config="memoryConfig"
          :worldbook-preview="worldbookPreview"
          :last-recall="lastRecall"
          :recall-refreshing="recallRefreshing"
          :last-skip="lastSkip"
          :model-candidates="modelCandidates"
          :backstage-model-candidates="backstageModelCandidates"
          :fetching-models="fetchingModels"
          :fetching-backstage-models="fetchingBackstageModels"
          :sync-status-text="syncStatusText"
          :sync-conflict="syncConflict"
          :busy="busy"
          @toggle-enabled="onToggleEnabled"
          @refresh-recall="onRefreshRecall"
          @save-llm="onSaveLlm"
          @save-backstage-llm="onSaveBackstageLlm"
          @save-memory-cfg="onSaveMemoryCfg"
          @save-worldbook-target="onSaveWorldbookTarget"
          @save-preset="onSavePreset"
          @load-preset="onLoadPreset"
          @delete-preset="onDeletePreset"
          @fetch-models="onFetchModels"
          @fetch-backstage-models="onFetchBackstageModels"
          @save-switches="onSaveSwitches"
          @checkout-rev="onCheckoutRev"
          @gc-orphans="onGcOrphans"
          @export-chat="onExportChat"
          @import-chat="onImportChat"
          @clear-chat="onClearChat"
          @clear-traces="onClearTraces"
          @copy-report="onCopyReport"
          @sync-pull="onSyncPull"
          @sync-push="onSyncPush"
          @test-llm="onTestLlm"
        />
        </main>
      </div>
    </section>
  </div>
</template>
