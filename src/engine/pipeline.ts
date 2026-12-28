import { z } from 'zod';
import {
  collectAncestorRevIds,
  resolveRollbackOnDelete,
  resolveRollbackOnEdit,
  type GcResult,
  type WorldRepository,
} from '@/storage/repository';
import {
  DEFAULT_DECISIONS_MIN_SCORE,
  Stage1OutputSchema,
  WorldDeltaSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  makeId,
  type BootstrapBatchOutput,
  type BootstrapLoreCandidate,
  type ChatMeta,
  type CommSpeed,
  type MemoryMode,
  type MemoryRecord,
  type ProtagonistState,
  type RelationEdge,
  type Revision,
  type RumorRecord,
  type RunTrace,
  type SceneRecord,
  type ThreadRecord,
  type TokenUsage,
  type WorldDelta,
  type WorldMetric,
  type WorldSnapshot,
} from '@/storage/schema';
import { WorldEventBus } from '@/storage/events';
import {
  BACKSTAGE_MACRO_ONLY_TRIGGER_HOURS,
  BACKSTAGE_MIN_TRIGGER_HOURS,
  advanceBackstageClock,
  applyStage1Output,
  applyWorldDelta,
  assessNarrativePacing,
  clampStoryTime,
  classifySimulationLod,
  detectAutonomousRelationSignals,
  detectBeliefInflections,
  detectCoLocationCollisions,
  detectMetricCrises,
  findEntity,
  inferCommSpeed,
  parseStoryDay,
  pickConsequenceEchoes,
  resolveConflict,
  rollResistance,
} from '@/rules/world-rules';
import { filterVisibleMemories, resolveQueryEntityIds, searchMemoriesL1 } from '@/memory/retrieval';
import {
  applyManualEntityDelete,
  applyManualEntityMerge,
  applyManualEntityPatch,
  applyManualMetricPatch,
  applyManualProtagonistPatch,
  applyManualRelationPatch,
  applyManualRumorPatch,
  applyManualSnapshotUpsert,
  applyManualThreadPatch,
  type ManualEntityPatch,
  type ManualSnapshotUpsertRecord,
} from './manual-ops';
import {
  clearRetrieverCaches,
  prewarmMemoryVectors,
  searchMemoriesHybrid,
  selectSemanticGreenlightEntries,
  type SemanticGreenlightHit,
} from '@/memory/hybrid-retriever';
import { isPluginEnabled } from '@/rules/plugins';
import {
  buildSnapshotRecallCandidates,
  CHRONICLE_INDEX_LIMIT,
  collectUnmatchedGreenlightCandidates,
  projectWorldbookEntries,
} from '@/projection/worldbook';
import type { MemoryRuntimeConfig } from '@/storage/schema';
import { extractJsonObject, type LlmCaller, type LlmMessage } from './llm-client';
import { buildStage1Messages, buildStage2Tools, buildStage2Turn0Messages } from './prompts';
import {
  runWorldBootstrap,
  selectWorldLoreEntriesWithAi,
  type BootstrapLoreAutoSelectResult,
  type BootstrapResult,
  type BootstrapSource,
} from './bootstrap';

export interface RunRoundRequest {
  chatId: string;
  floor: number;
  swipeId: number;
  latestReply: string;
  /** 若 latestReply 是多楼合批正文（如 update_every_n > 1），传最后单楼原文用于准确计算 floor_content_hash */
  latestFloorRawText?: string;
  isMultiFloorBatch?: boolean;
  userInput?: string;
  /** 当前玩家角色名（如 Lim），用于关系网与知情传播将其识别为 PLAYER */
  playerName?: string;
  /** 当前玩家人设摘要（来自 ST User Persona） */
  playerPersona?: string;
  /** 最近 2~3 楼简短前情（仅供 Stage 1 消解代词指代） */
  recentContext?: string;
  worldLore?: string;
  /** 若当前聊天尚未建立基准世界，传入角色卡/世界书源资料可自动先执行一次世界冷启动 */
  bootstrapSource?: BootstrapSource;
  bootstrapMaxBatchChars?: number;
  signal?: AbortSignal;
  onProgress?: (stage: string) => void;
}

export interface RunRoundResult {
  revision: Revision;
  trace: RunTrace;
  scene: SceneRecord | null;
  notes: string[];
}

export interface WorldEngineOptions {
  repo: WorldRepository;
  llm: LlmCaller;
  /** 可选独立幕后推演模型调用器（Stage 2 主脑）；不传则与 Stage 1 共用 llm */
  backstageLlm?: LlmCaller;
  modelName?: string;
  stage2ModelName?: string;
  memoryConfig?: MemoryRuntimeConfig;
  eventBus?: WorldEventBus;
  onWorldCommitted?: (
    rev: Revision | null,
    chatId: string,
    options?: { runRecall?: boolean; skipRecentChronicles?: number },
  ) => Promise<void> | void;
  rng?: () => number;
  fetchFn?: typeof fetch;
}

const PREVIEW_MAX_CHARS = 12_000;

/** 内置始终剥离的常见酒馆元标签（大纲、选项、MVU 脚本等；保留 <time_start>/<time_end> 供精准提取时间与地点） */
const BUILTIN_META_TAGS = [
  'ink_plan',
  'ink_draft',
  'options',
  'UpdateVariable',
  'Analysis',
  'StatusPlaceHolderImpl',
] as const;

export function mergedStripTags(userTags?: readonly string[]): string[] {
  return [...new Set([...(userTags ?? ['think', 'thought', 'aftertalk']), ...BUILTIN_META_TAGS])];
}

export interface RecallQueryBundle {
  /** 专供 L1 本地四路检索与 L2 单向量 Embedding 使用的聚焦完整消息（绝不截断半句） */
  focusedQuery: string;
  /** 专供 L3 Decisions 与绿灯语义补亮使用的连续 4 条完整分段语境（绝不截断半句） */
  fullContextQuery: string;
  /** 专供绿灯关键词扫描使用的完整连续文本（绝不截断半句） */
  scanText: string;
}

const SHORT_LATEST_MSG_CHARS = 25;

/**
 * 纯函数：从最近连续完整消息（通常最多 4 条，已剥离标签且绝不截断单条正文）构建分层召回查询：
 * - L1 / L2：取最后 2 条完整消息（最新一条极短 <25 字时自动顺带前 1 条凑成最后 3 条补足指代）；
 * - L3 Decisions：保留全部最多 4 条完整消息，并用分段标注区分「此前近期对话」与「本轮最新消息」；
 * - 绿灯扫描：使用全部最多 4 条完整消息（与酒馆原生 scan_depth=4 对齐）。
 */
export function buildRecallQueriesFromMessages(
  messages: ReadonlyArray<{ isUser: boolean; text: string }>,
): RecallQueryBundle {
  const clean = messages
    .map((m) => ({ isUser: m.isUser, text: m.text.trim() }))
    .filter((m) => m.text.length > 0)
    .slice(-4);
  if (clean.length === 0) {
    return { focusedQuery: '', fullContextQuery: '', scanText: '' };
  }
  const latest = clean[clean.length - 1];
  const focusCount =
    clean.length >= 3 && latest.text.length < SHORT_LATEST_MSG_CHARS ? 3 : 2;
  const focusedSlice = clean.slice(-focusCount);
  const focusedQuery = focusedSlice.map((m) => m.text).join('\n');
  const scanText = clean.map((m) => m.text).join('\n');

  const formatLabeled = (m: { isUser: boolean; text: string }) =>
    `${m.isUser ? '【玩家】' : '【正文】'}\n${m.text}`;
  const fullContextQuery =
    clean.length === 1
      ? formatLabeled(latest)
      : [
          '【近期承接剧情（含上一轮正文埋下的线头、日程与互动）】',
          clean.slice(0, -1).map(formatLabeled).join('\n\n'),
          '【本轮玩家行动与推进意图】',
          formatLabeled(latest),
        ].join('\n\n');

  return { focusedQuery, fullContextQuery, scanText };
}

function truncatePreview(text: string): string {
  if (text.length <= PREVIEW_MAX_CHARS) return text;
  return `${text.slice(0, PREVIEW_MAX_CHARS)}\n…（已截断，总长 ${text.length} 字符）`;
}

/** 剥离成对 XML 风格标签块（如 <think>...</think>、<aftertalk>...</aftertalk>） */
/**
 * 一次扫描 + 栈式配对标签过滤（移植老彼方/老烟火共用避坑逻辑）：
 * - 闭标签只配栈里最近的同名开标签，块内未闭合开标签随块作废，绝不会让思维链里一条 stray 开标签吞光正文；
 * - 配不上对的孤立开/闭标签与自闭合标签仅删除标签自身，绝不删到别处；
 * - 剥离 HTML 注释与 Subtext 思维链注释块，并按长名优先防短前缀误匹配。
 */
export function stripReplyTags(text: string, tags: readonly string[]): string {
  const input = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const normNames = [
    ...new Set(
      tags
        .map((raw) => raw.trim().replace(/^<|>$/g, '').replace(/~+$/g, '').trim().toLowerCase())
        .filter(Boolean),
    ),
  ].sort((a, b) => b.length - a.length);
  if (normNames.length === 0) return input.trim();

  const escaped = normNames.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const tokenRe = new RegExp(
    `<(\\/)?(${escaped})(?![a-zA-Z0-9_-])([^>]*)>`,
    'gi',
  );

  interface OpenTok {
    name: string;
    start: number;
    end: number;
  }
  const stack: OpenTok[] = [];
  const removals: Array<[number, number]> = [];
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(input)) !== null) {
    const isClose = Boolean(m[1]);
    const name = m[2].toLowerCase();
    const tail = m[3] ?? '';
    const start = m.index;
    const end = start + m[0].length;
    const selfClosing = !isClose && /\/\s*$/.test(tail);

    if (selfClosing) {
      removals.push([start, end]);
      continue;
    }
    if (!isClose) {
      stack.push({ name, start, end });
      continue;
    }
    // 闭标签：从栈顶向栈底找最近的同名开标签
    let hitIdx = -1;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].name === name) {
        hitIdx = i;
        break;
      }
    }
    if (hitIdx >= 0) {
      const openTok = stack[hitIdx];
      // 块内未闭合的 stray 开标签随块一起作废，绝不跨块去吞后面的正文
      stack.length = hitIdx;
      removals.push([openTok.start, end]);
    } else {
      // 孤立闭标签：只删标签本身
      removals.push([start, end]);
    }
  }
  // 剩余未闭合的孤立开标签：只删标签本身
  for (const stray of stack) {
    removals.push([stray.start, stray.end]);
  }
  if (removals.length === 0) return input.trim();

  // 合并重叠/嵌套区间后一次切出
  removals.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of removals) {
    const prev = merged[merged.length - 1];
    if (prev && s <= prev[1]) {
      if (e > prev[1]) prev[1] = e;
    } else {
      merged.push([s, e]);
    }
  }
  let out = '';
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) out += input.slice(cursor, s);
    cursor = e;
  }
  if (cursor < input.length) out += input.slice(cursor);
  return out.trim();
}

const EMPTY_USAGE: TokenUsage = { prompt: 0, completion: 0, cached: 0 };

const MEMORY_MODE_RANK: Record<RunTrace['memory_mode'], number> = {
  fallback_local: 0,
  degraded_no_l2: 1,
  degraded_no_l3: 2,
  full: 3,
};

function mergeMemoryMode(
  current: RunTrace['memory_mode'],
  next: RunTrace['memory_mode'],
): RunTrace['memory_mode'] {
  return MEMORY_MODE_RANK[next] > MEMORY_MODE_RANK[current] ? next : current;
}

/** 统一计算可见正文窗口外的详版保底、降级补满与召回排除集（主路径与本地兜底共用，单一事实源） */
function selectRecentChronicleBounds(
  visibleChronicles: MemoryRecord[],
  pinnedIds: Set<string>,
  detailLimit: number,
  recentDetailFixed: number,
  skipRecentChronicles?: number,
) {
  const skipCount = Math.max(0, Math.round(skipRecentChronicles ?? 1));
  const skipped = skipCount > 0 ? visibleChronicles.slice(-skipCount) : [];
  const skippedIds = new Set(skipped.map((m) => m.memory_id));
  const skippedRevIds = new Set(skipped.map((m) => m.created_rev_id));
  const eligible = visibleChronicles.filter((m) => !pinnedIds.has(m.memory_id) && !skippedIds.has(m.memory_id));
  const allChroniclesDirect = eligible.length <= detailLimit;
  const fixedDetail = allChroniclesDirect ? eligible : recentDetailFixed > 0 ? eligible.slice(-recentDetailFixed) : [];
  const fixedDetailIds = new Set(fixedDetail.map((m) => m.memory_id));
  const recallQuota = allChroniclesDirect ? Math.min(6, detailLimit) : Math.max(0, detailLimit - fixedDetail.length);
  const salienceRank = (m: MemoryRecord) => (m.salience === 'milestone' ? 2 : m.salience === 'high' ? 1 : 0);
  const fillFallbackToLimit = (ranked: MemoryRecord[]) => {
    if (allChroniclesDirect || ranked.length >= recallQuota) return ranked;
    const picked = new Set([...fixedDetailIds, ...ranked.map((m) => m.memory_id)]);
    const extra = eligible
      .filter((m) => !picked.has(m.memory_id))
      .sort((a, b) => salienceRank(b) - salienceRank(a) || b.reveal_order - a.reveal_order || b.created_at - a.created_at)
      .slice(0, recallQuota - ranked.length);
    return [...ranked, ...extra];
  };
  const isInVisibleWindow = (m: MemoryRecord) =>
    skippedIds.has(m.memory_id) ||
    (skippedRevIds.has(m.created_rev_id) && !m.pinned && m.kind === 'episodic' && m.source_type === 'witnessed' && m.source_detail.startsWith('第 '));
  return { allChroniclesDirect, fixedDetail, fixedDetailIds, recallQuota, isInVisibleWindow, fillFallbackToLimit };
}

export class WorldEngine {
  readonly repo: WorldRepository;
  readonly events: WorldEventBus;
  private llm: LlmCaller;
  private backstageLlm?: LlmCaller;
  private modelName = '';
  private stage2ModelName = '';
  private memoryConfig?: MemoryRuntimeConfig;
  private onWorldCommitted?: (
    rev: Revision | null,
    chatId: string,
    options?: { runRecall?: boolean; skipRecentChronicles?: number },
  ) => Promise<void> | void;
  private rng: () => number;
  private fetchFn?: typeof fetch;
  /** 按 chatId 串行化写入/开关/实体微调与回合落盘，防后台推演期间并发覆写 */
  private chatLocks = new Map<string, Promise<unknown>>();
  /** 按 chatId 串行化长链路执行（runRound），防并发推演互踩 head_rev_id */
  private chatRunQueues = new Map<string, Promise<unknown>>();
  /** 按 chatId 维护重置/导入代际号：防止被清空或重导的聊天被在途中断的 runRound catch 块写回旧轨迹或旧 head */
  private chatEpochs = new Map<string, number>();
  /** 按 chatId 跟踪在途 LLM 请求的 AbortController：代际推进（删楼/回滚/切分支/清聊）时立刻真正中止在途网络请求 */
  private activeControllers = new Map<string, Set<AbortController>>();

  private createRunSignal(chatId: string, outer?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
    const ctrl = new AbortController();
    if (outer?.aborted) {
      ctrl.abort(outer.reason ?? new DOMException('已中断', 'AbortError'));
      return { signal: ctrl.signal, cleanup: () => {} };
    }
    const set = this.activeControllers.get(chatId) ?? new Set<AbortController>();
    set.add(ctrl);
    this.activeControllers.set(chatId, set);
    const onOuter = () => ctrl.abort(outer?.reason ?? new DOMException('已中断', 'AbortError'));
    outer?.addEventListener('abort', onOuter, { once: true });
    return {
      signal: ctrl.signal,
      cleanup: () => {
        outer?.removeEventListener('abort', onOuter);
        const cur = this.activeControllers.get(chatId);
        if (cur) {
          cur.delete(ctrl);
          if (cur.size === 0) this.activeControllers.delete(chatId);
        }
      },
    };
  }

  private enqueueChatRun<T>(chatId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.chatRunQueues.get(chatId) ?? Promise.resolve();
    const next = prev.then(task, task);
    const cleanup = next.then(
      () => {
        if (this.chatRunQueues.get(chatId) === cleanup) this.chatRunQueues.delete(chatId);
      },
      () => {
        if (this.chatRunQueues.get(chatId) === cleanup) this.chatRunQueues.delete(chatId);
      },
    );
    this.chatRunQueues.set(chatId, cleanup);
    return next;
  }

  private getChatEpoch(chatId: string): number {
    return this.chatEpochs.get(chatId) ?? 0;
  }

  bumpChatEpoch(chatId: string): void {
    this.chatEpochs.set(chatId, this.getChatEpoch(chatId) + 1);
    const ctrls = this.activeControllers.get(chatId);
    if (ctrls) {
      for (const c of [...ctrls]) {
        try {
          c.abort(new DOMException('已中断', 'AbortError'));
        } catch {
          // ignore
        }
      }
      this.activeControllers.delete(chatId);
    }
  }

  private enqueueChatMutation<T>(chatId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.chatLocks.get(chatId) ?? Promise.resolve();
    const next = prev.then(task, task);
    const cleanup = next.then(
      () => {
        if (this.chatLocks.get(chatId) === cleanup) this.chatLocks.delete(chatId);
      },
      () => {
        if (this.chatLocks.get(chatId) === cleanup) this.chatLocks.delete(chatId);
      },
    );
    this.chatLocks.set(chatId, cleanup);
    return next;
  }

  /** 安全更新聊天级规则开关：每次重读最新 ChatMeta 仅合入 switches patch，绝不覆写 head_rev_id */
  async updateChatSwitches(
    chatId: string,
    patch: Partial<ChatMeta['switches']>,
  ): Promise<ChatMeta | null> {
    return this.enqueueChatMutation(chatId, async () => {
      const latest = await this.repo.getChat(chatId);
      if (!latest) return null;
      const next: ChatMeta = {
        ...latest,
        switches: { ...latest.switches, ...patch },
        updated_at: Date.now(),
      };
      await this.repo.saveChat(next);
      await this.syncWorldbookForChat(chatId);
      return next;
    });
  }

  /** 安全更新当前聊天的幕后世界观基线与传讯速度（绝不覆写 head_rev_id） */
  async updateChatWorldBaseline(
    chatId: string,
    patch: { world_baseline?: string; comm_speed?: CommSpeed },
  ): Promise<ChatMeta | null> {
    return this.enqueueChatMutation(chatId, async () => {
      const latest = await this.repo.getChat(chatId);
      if (!latest) return null;
      const next: ChatMeta = {
        ...latest,
        ...(patch.world_baseline !== undefined
          ? { world_baseline: patch.world_baseline.trim() }
          : {}),
        ...(patch.comm_speed !== undefined ? { comm_speed: patch.comm_speed } : {}),
        updated_at: Date.now(),
      };
      await this.repo.saveChat(next);
      await this.syncWorldbookForChat(chatId);
      return next;
    });
  }

  constructor(opts: WorldEngineOptions) {
    this.repo = opts.repo;
    this.llm = opts.llm;
    this.backstageLlm = opts.backstageLlm;
    this.modelName = opts.modelName ?? '';
    this.stage2ModelName = opts.stage2ModelName ?? '';
    this.memoryConfig = opts.memoryConfig;
    this.events = opts.eventBus ?? new WorldEventBus();
    this.onWorldCommitted = opts.onWorldCommitted;
    this.rng = opts.rng ?? Math.random;
    this.fetchFn = opts.fetchFn;
  }

  setLlmCaller(caller: LlmCaller): void {
    this.llm = caller;
  }

  setBackstageLlmCaller(caller?: LlmCaller): void {
    this.backstageLlm = caller;
  }

  setModelName(name: string): void {
    this.modelName = name.trim();
  }

  setStage2ModelName(name?: string): void {
    this.stage2ModelName = (name ?? '').trim();
  }

  private getBackstageLlm(): LlmCaller {
    return this.backstageLlm ?? this.llm;
  }

  setMemoryConfig(cfg?: MemoryRuntimeConfig): void {
    this.memoryConfig = cfg;
  }

  async ensureChat(chatId: string, title?: string) {
    const existing = await this.repo.getChat(chatId);
    if (existing) return existing;
    const fresh = createDefaultChatMeta(chatId, title ?? chatId);
    await this.repo.saveChat(fresh);
    return fresh;
  }

  /** 使用当前 Stage 1 模型智能筛选世界书有效设定条目，剔除文风/格式/脚本等杂音 */
  async selectBootstrapLoreWithAi(
    candidates: readonly BootstrapLoreCandidate[],
    signal?: AbortSignal,
  ): Promise<BootstrapLoreAutoSelectResult> {
    return selectWorldLoreEntriesWithAi(this.llm, candidates, { signal });
  }

  /**
   * 世界冷启动初始化：读取角色卡与绑定世界书（按完整条目分批、绝不截断），
   * 生成 floor 0 基准快照与固定世界观基线（不强行触发 Stage 2 幕后推演）。
   */
  /** 世界冷启动（纳入 chatRunQueues 串行队列，防手动冷启动与自动推演并发覆盖） */
  async bootstrapWorld(req: {
    chatId: string;
    title?: string;
    source: BootstrapSource;
    maxBatchChars?: number;
    resumeOutputs?: readonly BootstrapBatchOutput[];
    onBatchComplete?: (batchIndex: number, output: BootstrapBatchOutput, totalBatches: number) => void;
    signal?: AbortSignal;
    onProgress?: (stage: string) => void;
  }): Promise<{ revision: Revision; result: BootstrapResult }> {
    return this.enqueueChatRun(req.chatId, () => this.bootstrapWorldImpl(req));
  }

  private async bootstrapWorldImpl(req: {
    chatId: string;
    title?: string;
    source: BootstrapSource;
    maxBatchChars?: number;
    resumeOutputs?: readonly BootstrapBatchOutput[];
    onBatchComplete?: (batchIndex: number, output: BootstrapBatchOutput, totalBatches: number) => void;
    signal?: AbortSignal;
    onProgress?: (stage: string) => void;
  }): Promise<{ revision: Revision; result: BootstrapResult }> {
    const started = Date.now();
    const { signal: runSignal, cleanup: cleanupSignal } = this.createRunSignal(req.chatId, req.signal);
    try {
    // 必须在冷启动 LLM 调用之前捕获代际号，防止冷启动期间清空/导入聊天后被旧任务覆盖
    const bootEpoch = this.getChatEpoch(req.chatId);
    const chat = await this.ensureChat(req.chatId, req.title ?? req.source.charName);
    const cleanOpening = stripReplyTags(req.source.openingText, mergedStripTags(chat.switches.strip_tags));
    const result = await runWorldBootstrap(
      this.llm,
      { ...req.source, openingText: cleanOpening || req.source.openingText },
      {
        maxBatchChars: req.maxBatchChars,
        cacheKey: `ew:${hashText(req.chatId)}`,
        skillsEnabled: Boolean(chat.switches.skills),
        resumeOutputs: req.resumeOutputs,
        onBatchComplete: req.onBatchComplete,
        signal: runSignal,
        onProgress: req.onProgress,
      },
    );
    const revId = makeId('rev');
    const rev: Revision = {
      rev_id: revId,
      chat_id: req.chatId,
      floor: 0,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: result.storyTime,
      story_day: result.storyDay,
      story_order: 0,
      floor_content_hash: hashText(req.source.openingText || req.source.charName),
      player_region_id: result.playerRegionId,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: Date.now(),
      snapshot: result.snapshot,
    };

    if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== bootEpoch) {
      throw new DOMException('已中断', 'AbortError');
    }
    let committed = false;
    await this.enqueueChatMutation(req.chatId, async () => {
      if (this.getChatEpoch(req.chatId) !== bootEpoch || req.signal?.aborted) return;
      const latestChat = (await this.repo.getChat(req.chatId)) ?? chat;
      latestChat.world_baseline = result.worldBaseline;
      if (!latestChat.comm_speed) {
        latestChat.comm_speed = inferCommSpeed(result.storyTime, result.worldBaseline);
      }
      latestChat.bootstrapped_at = Date.now();
      latestChat.cleared_after_floor = null;
      latestChat.head_rev_id = revId;
      latestChat.updated_at = Date.now();
      await this.repo.saveChat(latestChat);
      await this.repo.saveRevision(rev, true);
      await this.repo.saveRunTrace({
        run_id: makeId('run'),
        chat_id: req.chatId,
        rev_id: revId,
        floor: 0,
        swipe_id: 0,
        ...(this.modelName ? { model: this.modelName } : {}),
        created_at: Date.now(),
        duration_ms: Date.now() - started,
        stage1_usage: result.usage,
        stage2_turns: [],
        memory_mode: 'fallback_local',
        degrade_reasons: [],
        notes: result.notes,
      });
      await this.onWorldCommitted?.(rev, req.chatId);
      committed = true;
    });
    if (!committed) {
      throw new DOMException('已中断', 'AbortError');
    }

    this.events.emit('world:bootstrapped', {
      chatId: req.chatId,
      revId,
      entityCount: result.snapshot.entities.length,
    });
    return { revision: rev, result };
    } finally {
      cleanupSignal();
    }
  }

  /**
   * 为主 AI 装配双轨记忆上下文（对齐 shujuku 双轨、零二次压缩）：
   * - 轨道 A（宏观时间线目录）：正面剧情纪要 <=250 条全量按序返回；>250 条时固定保底最近 50 条，
   *   其余 200 个名额从更早纪要中走混合召回精选，合并后按剧情序升序排好；
   * - 轨道 B（详情原貌回溯）：跳过最新 1 条（已在聊天底部）、固定保底倒数第 2~3 条正面纪要，
   *   其余名额走混合召回补齐完整详情与重要原话台词（纯寒暄自动 0 命中不硬塞）。
   */
  async prepareMainAiContext(
    chatId: string,
    recentText: string,
    options?: {
      /** 专供 L3 Decisions 与绿灯语义补亮的完整分段上下文（不传时沿用 recentText） */
      l3Query?: string;
      /** 专供绿灯关键词扫描与未命中筛选的完整文本（不传时沿用 recentText） */
      scanText?: string;
      l2TimeoutMs?: number;
      l3TimeoutMs?: number;
      detailLimit?: number;
      indexLimit?: number;
      recentIndexFixed?: number;
      recentDetailFixed?: number;
      /** 跳过已处于酒馆可见正文窗口内的最新 N 条纪要（默认 1） */
      skipRecentChronicles?: number;
      onProgress?: (stage: string) => void;
      signal?: AbortSignal;
    },
  ): Promise<{
    pinnedMemories: MemoryRecord[];
    chronicleIndex: MemoryRecord[];
    recalledMemories: MemoryRecord[];
    semanticGreenlightHits: SemanticGreenlightHit[];
    mode: MemoryMode;
    degradeReasons: string[];
    fixedIds: string[];
  }> {
    const empty = {
      pinnedMemories: [] as MemoryRecord[],
      chronicleIndex: [] as MemoryRecord[],
      recalledMemories: [] as MemoryRecord[],
      semanticGreenlightHits: [] as SemanticGreenlightHit[],
      mode: 'fallback_local' as const,
      degradeReasons: [] as string[],
      fixedIds: [] as string[],
    };
    const chat = await this.repo.getChat(chatId);
    if (!chat?.head_rev_id) return empty;
    const [allHeaders, head] = await Promise.all([
      this.repo.listRevisionHeaders(chatId),
      this.repo.getRevision(chat.head_rev_id),
    ]);
    if (!head) return empty;

    const query = recentText.trim();
    const l3Query = (options?.l3Query ?? recentText).trim();
    const scanText = options?.scanText ?? recentText;
    const semanticGreenlightOn = Boolean(this.memoryConfig?.decisions?.semanticGreenlight && l3Query);
    const unmatchedGreenlight = semanticGreenlightOn
      ? collectUnmatchedGreenlightCandidates(
          projectWorldbookEntries(head, {
            stanceEnabled: chat.switches.stance ?? true,
            physiologyEnabled: chat.switches.physiology ?? false,
            skillsEnabled: chat.switches.skills ?? false,
            commSpeed: chat.comm_speed,
          }),
          scanText,
        )
      : [];

    const ancestorIds = collectAncestorRevIds(allHeaders, head.rev_id);
    const allMemories = await this.repo.listMemories(chatId, {
      revIds: ancestorIds,
      maxRevealOrder: head.story_order,
    });
    const virtualSnapshotCandidates = buildSnapshotRecallCandidates(head, chat.comm_speed);
    if (
      allMemories.length === 0 &&
      virtualSnapshotCandidates.length === 0 &&
      unmatchedGreenlight.length === 0
    ) {
      return empty;
    }

    const indexLimit = Math.max(1, options?.indexLimit ?? CHRONICLE_INDEX_LIMIT);
    const recentIndexFixed = Math.max(0, Math.min(indexLimit, options?.recentIndexFixed ?? 50));
    const detailLimit = Math.max(1, options?.detailLimit ?? this.memoryConfig?.detailLimit ?? 20);
    const recentDetailFixed = Math.max(0, Math.min(detailLimit, options?.recentDetailFixed ?? 2));

    // 直通轨道：玩家铭刻与关系重大里程碑的公开记忆（按剧情序升序，不受关键词/L3 漏召回）
    const visibleAll = filterVisibleMemories(allMemories, ancestorIds, head.story_order);
    const pinnedMemories = visibleAll
      .filter((m) => m.pinned && m.kind !== 'reflection' && m.visibility !== 'secret')
      .sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at);
    const pinnedIdSet = new Set(pinnedMemories.map((m) => m.memory_id));

    // 轨道 A：正面剧情纪要目录索引（<=250 全量；>250 时最近 50 条保底 + 200 条早年混合精选）
    const visibleChronicles = filterVisibleMemories(allMemories, ancestorIds, head.story_order, ['chronicle']).sort(
      (a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at,
    );
    let chronicleIndex: MemoryRecord[];
    if (visibleChronicles.length <= indexLimit) {
      chronicleIndex = visibleChronicles;
    } else {
      const fixedRecent = recentIndexFixed > 0 ? visibleChronicles.slice(-recentIndexFixed) : [];
      const olderPool = recentIndexFixed > 0 ? visibleChronicles.slice(0, -recentIndexFixed) : visibleChronicles;
      const olderBudget = Math.max(0, indexLimit - fixedRecent.length);
      let pickedOlder: MemoryRecord[] = [];
      if (olderBudget > 0 && olderPool.length > 0) {
        if (query) {
          const picked = await searchMemoriesHybrid({
            chatId,
            repo: this.repo,
            allMemories: olderPool,
            disclosureEdges: head.snapshot.disclosure_edges,
            request: {
              query,
              entities: head.snapshot.entities,
              kinds: ['chronicle'],
              dedup: false,
              limit: olderBudget,
              max_order: head.story_order,
              ancestor_rev_ids: ancestorIds,
            },
            config: this.memoryConfig,
            l2TimeoutMs: options?.l2TimeoutMs,
            minDecisionScore: 0,
            skipL3: true,
            fetchFn: this.fetchFn,
            signal: options?.signal,
          });
          pickedOlder = picked.hits.map((h) => h.memory);
          // 相关性检索只负责优先顺序，不能因为“本轮没有命中”而让时间线突然少掉两百条。
          const pickedIds = new Set(pickedOlder.map((m) => m.memory_id));
          const fill = olderPool
            .filter((m) => !pickedIds.has(m.memory_id))
            .sort(
              (a, b) =>
                (b.salience === 'milestone' ? 2 : b.salience === 'high' ? 1 : 0) -
                  (a.salience === 'milestone' ? 2 : a.salience === 'high' ? 1 : 0) ||
                b.reveal_order - a.reveal_order ||
                b.created_at - a.created_at,
            )
            .slice(0, Math.max(0, olderBudget - pickedOlder.length));
          pickedOlder = [...pickedOlder, ...fill];
        } else {
          pickedOlder = olderPool.slice(-olderBudget);
        }
      }
      chronicleIndex = [...pickedOlder, ...fixedRecent].sort(
        (a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at,
      );
    }

    // 轨道 B：详情原貌回溯（跳过可见正文窗口内最近 N 条纪要与常驻铭刻；未满上限直接全送，超限时保底紧接可见窗口外）
    const { allChroniclesDirect, fixedDetail, fixedDetailIds, recallQuota, isInVisibleWindow, fillFallbackToLimit } =
      selectRecentChronicleBounds(visibleChronicles, pinnedIdSet, detailLimit, recentDetailFixed, options?.skipRecentChronicles);
    const recallPool = [
      ...allMemories.filter((m) => m.visibility !== 'secret' && !pinnedIdSet.has(m.memory_id) && !fixedDetailIds.has(m.memory_id) && !isInVisibleWindow(m)),
      ...virtualSnapshotCandidates,
    ];

    let rankedDetail: MemoryRecord[] = [];
    let semanticGreenlightHits: SemanticGreenlightHit[] = [];
    let mode: MemoryMode = 'fallback_local';
    let degradeReasons: string[] = [];
    const memoryTask =
      (query || l3Query) && recallPool.length > 0 && recallQuota > 0
        ? searchMemoriesHybrid({
            chatId,
            repo: this.repo,
            allMemories: recallPool,
            disclosureEdges: head.snapshot.disclosure_edges,
            request: {
              query: query || l3Query,
              entities: head.snapshot.entities,
              kinds: allChroniclesDirect ? ['episodic', 'rumor', 'pinned'] : ['chronicle', 'episodic', 'rumor', 'pinned'],
              limit: recallQuota,
              max_order: head.story_order,
              ancestor_rev_ids: ancestorIds,
            },
            config: this.memoryConfig,
            l3Query: l3Query || undefined,
            l2TimeoutMs: options?.l2TimeoutMs,
            l3TimeoutMs: options?.l3TimeoutMs,
            minDecisionScore: this.memoryConfig?.decisions?.minScore ?? DEFAULT_DECISIONS_MIN_SCORE,
            onProgress: options?.onProgress,
            fetchFn: this.fetchFn,
            signal: options?.signal,
          })
        : Promise.resolve(null);

    const greenlightTask =
      unmatchedGreenlight.length > 0
        ? selectSemanticGreenlightEntries({
            cfg:
              this.memoryConfig?.decisions &&
              options?.l3TimeoutMs &&
              this.memoryConfig.decisions.timeoutMs === undefined
                ? { ...this.memoryConfig.decisions, timeoutMs: options.l3TimeoutMs }
                : this.memoryConfig?.decisions,
            query: l3Query,
            candidates: unmatchedGreenlight.map((e) => ({ id: e.id, comment: e.comment, content: e.content })),
            onProgress: options?.onProgress,
            fetchFn: this.fetchFn,
            signal: options?.signal,
          })
        : Promise.resolve<{ hits: SemanticGreenlightHit[]; degradeReason?: string }>({ hits: [] });

    const [detailRes, greenlightRes] = await Promise.all([memoryTask, greenlightTask]);
    if (detailRes) {
      mode = detailRes.mode;
      degradeReasons = [...detailRes.degrade_reasons];
      rankedDetail = detailRes.hits
        .map((h) => h.memory)
        .filter((m) => !fixedDetailIds.has(m.memory_id) && !pinnedIdSet.has(m.memory_id))
        .slice(0, recallQuota);
    }
    if (mode === 'degraded_no_l3' || mode === 'fallback_local') {
      rankedDetail = fillFallbackToLimit(rankedDetail);
    }
    semanticGreenlightHits = greenlightRes.hits;
    if (greenlightRes.degradeReason) degradeReasons.push(greenlightRes.degradeReason);
    const recalledMemories = [...fixedDetail, ...rankedDetail].sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at);
    return { pinnedMemories, chronicleIndex, recalledMemories, semanticGreenlightHits, mode, degradeReasons, fixedIds: [...fixedDetailIds] };
  }

  /**
   * 极端超时或网络异常时的毫秒级本地 L1 兜底召回（与主路径共享筛选与固定近 2 条规则，绝不向主 AI 输出空目录）
   */
  async prepareMainAiContextLocalFallback(
    chatId: string,
    rev: Revision,
    focusedQuery: string,
    reason: string,
    detailLimit = this.memoryConfig?.detailLimit ?? 20,
    skipRecentChronicles?: number,
  ): Promise<Awaited<ReturnType<WorldEngine['prepareMainAiContext']>>> {
    const allHeaders = await this.repo.listRevisionHeaders(chatId).catch(() => []);
    const anc = collectAncestorRevIds(allHeaders, rev.rev_id);
    const allMems = await this.repo.listMemories(chatId, { revIds: anc, maxRevealOrder: rev.story_order }).catch(() => []);
    const visibleAll = filterVisibleMemories(allMems, anc, rev.story_order);
    const pinnedMemories = visibleAll
      .filter((m) => m.pinned && m.kind !== 'reflection' && m.visibility !== 'secret')
      .sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at);
    const pinnedIds = new Set(pinnedMemories.map((m) => m.memory_id));
    const visibleChronicles = visibleAll
      .filter((m) => m.kind === 'chronicle')
      .sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at);
    const chronicleIndex = visibleChronicles.slice(-CHRONICLE_INDEX_LIMIT);
    const { allChroniclesDirect, fixedDetail, fixedDetailIds: fixedIds, recallQuota, isInVisibleWindow, fillFallbackToLimit } =
      selectRecentChronicleBounds(visibleChronicles, pinnedIds, detailLimit, 2, skipRecentChronicles);
    const l1Pool = visibleAll.filter(
      (m) => m.visibility !== 'secret' && !pinnedIds.has(m.memory_id) && !fixedIds.has(m.memory_id) && !isInVisibleWindow(m) && m.kind !== 'reflection',
    );
    const l1Hits =
      focusedQuery && recallQuota > 0
        ? searchMemoriesL1(l1Pool, rev.snapshot.disclosure_edges, {
            query: focusedQuery,
            entities: rev.snapshot.entities,
            kinds: allChroniclesDirect ? ['episodic', 'rumor', 'pinned'] : ['chronicle', 'episodic', 'rumor', 'pinned'],
            limit: recallQuota,
            max_order: rev.story_order,
            ancestor_rev_ids: anc,
          }).hits.map((h) => h.memory).filter((m) => !fixedIds.has(m.memory_id)).slice(0, recallQuota)
        : [];
    const filledL1 = fillFallbackToLimit(l1Hits);
    return {
      pinnedMemories,
      chronicleIndex,
      recalledMemories: [...fixedDetail, ...filledL1].sort(
        (a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at,
      ),
      semanticGreenlightHits: [],
      mode: 'fallback_local',
      degradeReasons: [reason],
      fixedIds: [...fixedIds],
    };
  }

  /**
   * 自动触发幂等守卫：
   * - 屏蔽 0 楼开场白与过短回复
   * - 仅屏蔽已位于当前分支祖先链内的同 (floor, swipeId, content_hash)（不误拦截中断回滚或检出旧版留下的孤儿修订）
   * - 屏蔽非最新楼层
   * - 放行新楼层、重 roll（新 swipeId）或正文被编辑（哈希变化）
   */
  async shouldAutoRun(req: {
    chatId: string;
    floor: number;
    swipeId: number;
    text: string;
    unprocessedAiCount?: number;
  }): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (req.floor <= 0) return { ok: false, reason: '开场白不自动触发' };
    const chat = await this.repo.getChat(req.chatId);
    if (chat && !chat.switches.auto_update) return { ok: false, reason: '自动更新已关闭' };
    if (chat?.cleared_after_floor != null && req.floor <= chat.cleared_after_floor) {
      return { ok: false, reason: '处于清空锚点之前' };
    }
    const cleanLen = stripReplyTags(req.text, mergedStripTags(chat?.switches.strip_tags))
      .replace(/[\r\n\t]+/g, '')
      .trim().length;
    const minChars = chat?.switches.min_reply_chars ?? 100;
    if (minChars > 0 && cleanLen < minChars) {
      return { ok: false, reason: `正文过滤后仅 ${cleanLen} 字（不足 ${minChars} 字闸）` };
    }
    const everyN = chat?.switches.update_every_n ?? 1;
    if (everyN > 1 && req.unprocessedAiCount !== undefined && req.unprocessedAiCount < everyN) {
      return {
        ok: false,
        reason: `距上次推演仅 ${req.unprocessedAiCount} 条新回复（每 ${everyN} 条更新一次）`,
      };
    }
    if (chat?.head_rev_id) {
      const allHeaders = await this.repo.listRevisionHeaders(req.chatId);
      const anc = collectAncestorRevIds(allHeaders, chat.head_rev_id);
      const existing = await this.repo.findRevisionByFloorSwipe(
        req.chatId,
        req.floor,
        req.swipeId,
        anc,
      );
      if (existing && existing.stage1_ok && existing.floor_content_hash === hashText(req.text)) {
        return { ok: false, reason: '该楼层与当前分支已推演过' };
      }
      const head = allHeaders.find((r) => r.rev_id === chat.head_rev_id);
      if (head && head.floor > req.floor) {
        return { ok: false, reason: '非最新楼层' };
      }
    }
    return { ok: true };
  }
  async runRound(req: RunRoundRequest): Promise<RunRoundResult> {
    return this.enqueueChatRun(req.chatId, () => this.runRoundImpl(req));
  }
  private async runRoundImpl(req: RunRoundRequest): Promise<RunRoundResult> {
    const started = Date.now();
    const runEpoch = this.getChatEpoch(req.chatId);
    const { signal: runSignal, cleanup: cleanupSignal } = this.createRunSignal(req.chatId, req.signal);
    const notes: string[] = [];
    let baseRevCommitted: Revision | null = null;
    let committedStage1MemoryIds: string[] = [];
    let chat = await this.ensureChat(req.chatId);
    try {
    // 若该聊天尚未建档且提供了角色卡/世界书源资料，自动先跑一次世界冷启动（不强演幕后）
    if (!chat.head_rev_id && !chat.bootstrapped_at && req.bootstrapSource) {
      const hasLore =
        req.bootstrapSource.entries.length > 0 ||
        Boolean(req.bootstrapSource.description.trim() || req.bootstrapSource.scenario.trim());
      if (hasLore) {
        const boot = await this.bootstrapWorldImpl({
          chatId: req.chatId,
          title: chat.title,
          source: req.bootstrapSource,
          maxBatchChars: req.bootstrapMaxBatchChars,
          signal: runSignal,
          onProgress: req.onProgress,
        });
        notes.push(...boot.result.notes);
        chat = (await this.repo.getChat(req.chatId)) ?? chat;
      }
    }

    const allHeaders = await this.repo.listRevisionHeaders(req.chatId);
    const prevHeader =
      (chat.head_rev_id ? allHeaders.find((r) => r.rev_id === chat.head_rev_id) : undefined) ??
      null;

    // 平行 swipe 时挂回上一楼祖先，否则挂当前 head
    let parentHeader = prevHeader;
    if (prevHeader && prevHeader.floor >= req.floor) {
      const chain = collectAncestorRevIds(allHeaders, prevHeader.rev_id);
      const older = allHeaders
        .filter((r) => chain.has(r.rev_id) && r.floor < req.floor)
        .sort((a, b) => b.floor - a.floor);
      parentHeader = older[0] ?? null;
    }
    const prevRev = prevHeader ? await this.repo.getRevision(prevHeader.rev_id) : null;
    const parentRev =
      parentHeader && parentHeader.rev_id === prevRev?.rev_id
        ? prevRev
        : parentHeader
          ? await this.repo.getRevision(parentHeader.rev_id)
          : null;

    const baseSnapshot: WorldSnapshot = parentRev?.snapshot ?? createEmptySnapshot();
    const effectiveWorldLore = req.worldLore ?? chat.world_baseline;
    const parentAncestors = collectAncestorRevIds(allHeaders, parentRev?.rev_id ?? null);
    const existingVisibleMemories = parentRev
      ? await this.repo.listMemories(req.chatId, {
          revIds: parentAncestors,
          maxRevealOrder: parentRev.story_order,
        })
      : [];
    const storyOrder = (parentRev?.story_order ?? 0) + 1;
    const revId = makeId('rev');
    const trace: RunTrace = {
      run_id: makeId('run'),
      chat_id: req.chatId,
      rev_id: revId,
      floor: req.floor,
      swipe_id: req.swipeId,
      ...(this.modelName ? { model: this.modelName } : {}),
      ...(this.stage2ModelName ? { stage2_model: this.stage2ModelName } : {}),
      created_at: Date.now(),
      duration_ms: 0,
      stage1_usage: { ...EMPTY_USAGE },
      stage2_turns: [],
      memory_mode: 'fallback_local',
      degrade_reasons: [],
      notes: [],
    };

    try {
      // ── Stage 1：现场书记员（唯一看本轮正文与玩家输入） ─────
      req.onProgress?.('Stage 1 · 提取现场事实…');
      const stripTags = mergedStripTags(chat.switches.strip_tags);
      const cleanedReply = stripReplyTags(req.latestReply, stripTags);
      const cleanedRecent = req.recentContext ? stripReplyTags(req.recentContext, stripTags) : undefined;
      const cleanedUserInput = req.userInput ? stripReplyTags(req.userInput, stripTags) : '';
      const stage1Messages = buildStage1Messages({
        chat,
        baseSnapshot,
        previousStoryTime: parentRev?.story_time ?? '',
        previousStoryDay: parentRev?.story_day ?? null,
        latestReply: cleanedReply || req.latestReply,
        userInput: cleanedUserInput,
        isMultiFloorBatch: req.isMultiFloorBatch,
        playerName: req.playerName,
        playerPersona: req.playerPersona,
        recentContext: cleanedRecent,
        worldLore: effectiveWorldLore,
      });
      // Stage 1：防空对象静默吞剧情 + 解析异常自动重试 1 次
      const STAGE1_KNOWN_KEYS = new Set(Object.keys(Stage1OutputSchema.shape));
      let s1Parsed: ReturnType<typeof Stage1OutputSchema.parse> | null = null;
      let s1LastErr: unknown = null;
      for (let s1Attempt = 1; s1Attempt <= 2; s1Attempt++) {
        if (runSignal.aborted) throw new DOMException('已中断', 'AbortError');
        if (s1Attempt > 1) {
          req.onProgress?.('Stage 1 · 格式异常，自动重试中…');
        }
        const s1Resp = await this.llm({
          messages: stage1Messages,
          cacheKey: `ew:${hashText(req.chatId)}`,
          signal: runSignal,
        });
        if (runSignal.aborted) throw new DOMException('已中断', 'AbortError');
        trace.stage1_usage = {
          prompt: trace.stage1_usage.prompt + s1Resp.usage.prompt,
          completion: trace.stage1_usage.completion + s1Resp.usage.completion,
          cached: trace.stage1_usage.cached + s1Resp.usage.cached,
        };
        trace.stage1_preview = {
          request: truncatePreview(stage1Messages.map((m) => `[${m.role}]\n${m.content ?? ''}`).join('\n\n---\n\n')),
          response: truncatePreview(s1Resp.content),
        };
        try {
          const extracted = extractJsonObject(s1Resp.content);
          const candidate =
            extracted.data && typeof extracted.data === 'object' && !Array.isArray(extracted.data)
              ? (extracted.data as Record<string, unknown>)
              : extracted.result && typeof extracted.result === 'object' && !Array.isArray(extracted.result)
                ? (extracted.result as Record<string, unknown>)
                : extracted;
          if (!Object.keys(candidate).some((k) => STAGE1_KNOWN_KEYS.has(k))) {
            throw new Error('Stage 1 返回 JSON 缺少有效业务字段（疑似空对象或错误响应）');
          }
          s1Parsed = Stage1OutputSchema.parse(candidate);
          break;
        } catch (parseErr) {
          s1LastErr = parseErr;
          if (s1Attempt >= 2) throw parseErr;
        }
      }
      if (!s1Parsed) throw s1LastErr ?? new Error('Stage 1 解析失败');

      const clampedTime = clampStoryTime(s1Parsed.story_time, parentRev?.story_time ?? '');
      if (clampedTime.note) notes.push(clampedTime.note);
      const storyDay = parseStoryDay(clampedTime.storyTime, parentRev?.story_day ?? null);
      const timeSpanHours =
        typeof s1Parsed.time_span_hours === 'number' && Number.isFinite(s1Parsed.time_span_hours)
          ? s1Parsed.time_span_hours
          : null;

      const applyCtx = {
        chatId: req.chatId,
        revId,
        floor: req.floor,
        storyTime: clampedTime.storyTime,
        storyDay,
        storyOrder,
        stanceEnabled: chat.switches.stance,
        factionTurnEnabled: Boolean(chat.switches.faction_turn),
        physiologyEnabled: chat.switches.physiology,
        skillsEnabled: Boolean(chat.switches.skills),
        romanceAuto: chat.switches.romance_auto,
        romanceTargetGender: chat.switches.romance_target_gender,
        playerName: req.playerName,
        playerPersona: req.playerPersona,
        ancestorRevIds: parentAncestors,
        existingMemories: existingVisibleMemories,
        rng: this.rng,
      };
      const s1Applied = applyStage1Output(baseSnapshot, s1Parsed, applyCtx);
      notes.push(...s1Applied.notes);
      if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');

      // 提前算出在场/互动角色（覆盖 presence_map 与 on_scene_updates；不把 new_entities 中提及的幕后人物误判为在场）
      const interactiveRefs = new Set<string>();
      for (const p of s1Parsed.presence_map) {
        if (p.mode === 'on_scene' || p.mode === 'remote') interactiveRefs.add(p.name);
      }
      for (const u of s1Parsed.on_scene_updates) {
        if (u.name?.trim()) interactiveRefs.add(u.name.trim());
      }
      const interactiveEntityIds = new Set<string>();
      for (const ref of interactiveRefs) {
        const hit = findEntity(s1Applied.snapshot.entities, ref);
        if (hit) interactiveEntityIds.add(hit.entity_id);
      }
      const offscreenNpcs = s1Applied.snapshot.entities.filter(
        (e) =>
          e.kind === 'npc' &&
          e.status === 'active' &&
          !interactiveEntityIds.has(e.entity_id) &&
          !interactiveRefs.has(e.entity_id) &&
          !interactiveRefs.has(e.name) &&
          !e.aliases.some((a) => interactiveRefs.has(a)),
      );
      const rawOffscreenIds = offscreenNpcs.map((e) => e.entity_id);
      const lod = classifySimulationLod(
        s1Applied.snapshot,
        req.floor,
        rawOffscreenIds,
        6,
        Boolean(chat.switches.faction_turn),
      );
      const offscreenIds = [...lod.focusNpcIds, ...lod.peripheralNpcIds];
      const offscreenIdSet = new Set(offscreenIds);

      // 计算幕后双轨时间累加器（仅把归属活跃幕后方或公共世界线的线程计入急件/宏观工作，彻底隔离待登场/在场/关闭的势力线程）
      const entityByIdS1 = new Map(s1Applied.snapshot.entities.map((e) => [e.entity_id, e]));
      const activeNonPromiseThreads = s1Applied.snapshot.threads.filter((t) => {
        if (
          t.kind === 'promise' ||
          (t.status !== 'active' && t.status !== 'incubating' && t.status !== 'converging')
        ) {
          return false;
        }
        if (!t.owner_id) return true;
        const owner = entityByIdS1.get(t.owner_id);
        if (!owner || owner.status !== 'active') return false;
        if (owner.kind === 'faction' && !chat.switches.faction_turn) return false;
        if (owner.kind === 'npc' && t.kind === 'personal_plot' && !offscreenIdSet.has(owner.entity_id)) {
          return false;
        }
        return true;
      });
      const metricCrises = detectMetricCrises(s1Applied.snapshot.metrics, storyDay, chat.switches.autonomy);
      const hasUrgentThread = activeNonPromiseThreads.some(
        (t) => t.status === 'converging' || (t.due_day !== null && storyDay !== null && t.due_day <= storyDay),
      );
      const hasMacroWork =
        (chat.switches.faction_turn && lod.peripheralFactionIds.length > 0) ||
        activeNonPromiseThreads.length > 0;
      const isOpeningFloor = req.floor <= 0;
      const hasBackstageTargets = !isOpeningFloor && (offscreenIds.length > 0 || hasMacroWork);
      const stage2MinTriggerHours =
        offscreenIds.length > 0 ? BACKSTAGE_MIN_TRIGGER_HOURS : BACKSTAGE_MACRO_ONLY_TRIGGER_HOURS;
      const clockStep = advanceBackstageClock({
        prevClock: s1Applied.snapshot.backstage_clock,
        timeSpanHours,
        prevStoryDay: parentRev?.story_day ?? null,
        storyDay,
        hasUrgentEvent: metricCrises.length > 0 || hasUrgentThread,
        minTriggerHours: stage2MinTriggerHours,
      });
      // 有幕后对象时暂存跳过态累加时钟；无幕后对象或开场白时归零，防止空舞台积累压到后来离场的新人头上
      s1Applied.snapshot.backstage_clock = hasBackstageTargets ? clockStep.clockIfSkipped : { pending_hours: 0, rhythm_hours: 0 };

      // 将老档快照里残留的 Base64 头像一次性迁出到 chat.entity_avatars，避免新楼层重复拷贝大图片
      const migratedAvatars: Record<string, string> = {};
      for (const ent of s1Applied.snapshot.entities) {
        if (ent.avatar_ref && ent.avatar_ref.startsWith('data:image/')) {
          migratedAvatars[ent.entity_id] = ent.avatar_ref;
          delete ent.avatar_ref;
        }
      }
      const baseRev: Revision = {
        rev_id: revId,
        chat_id: req.chatId,
        floor: req.floor,
        swipe_id: req.swipeId,
        parent_rev_id: parentRev?.rev_id ?? null,
        story_time: clampedTime.storyTime,
        story_day: storyDay,
        story_order: storyOrder,
        floor_content_hash: hashText(req.latestFloorRawText ?? req.latestReply),
        player_region_id: s1Applied.playerRegionId,
        stage1_ok: true,
        stage2_status: 'skipped',
        created_at: Date.now(),
        snapshot: s1Applied.snapshot,
      };
      await this.enqueueChatMutation(req.chatId, async () => {
        if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) return;
        const latestChat = await this.repo.getChat(req.chatId);
        const hasMigratedAvatars = Object.keys(migratedAvatars).length > 0;
        if (latestChat && (latestChat.cleared_after_floor != null || hasMigratedAvatars)) {
          if (latestChat.cleared_after_floor != null) latestChat.cleared_after_floor = null;
          if (hasMigratedAvatars) {
            latestChat.entity_avatars = { ...latestChat.entity_avatars, ...migratedAvatars };
          }
          latestChat.updated_at = Date.now();
          await this.repo.saveChat(latestChat);
        }
        await this.repo.commitRound({
          revision: baseRev,
          advanceHead: true,
          memories: s1Applied.memories,
        });
        committedStage1MemoryIds = s1Applied.memories
          .filter((m) => m.created_rev_id === revId)
          .map((m) => m.memory_id);
        baseRevCommitted = baseRev;
      });
      if (runSignal.aborted || this.getChatEpoch(req.chatId) !== runEpoch) {
        throw new DOMException('已中断', 'AbortError');
      }

      // Stage 1 落盘后立刻通知 UI 刷新现场变动，不等 Stage 2 全部跑完干等
      this.events.emit('stage1:committed', {
        chatId: req.chatId,
        revId,
        floor: req.floor,
      });

      for (const missedId of s1Applied.missedThreadIds) {
        const t = s1Applied.snapshot.threads.find((x) => x.thread_id === missedId);
        this.events.emit('thread:missed', {
          chatId: req.chatId,
          revId,
          threadId: missedId,
          outcome: t?.result ?? '',
        });
      }

      // ── Stage 2：幕后世界主脑（物理隔离，原生 tools 缓存循环） ─
      let finalRev = baseRev;
      let scene: SceneRecord | null = null;
      let committedStage2Memories: MemoryRecord[] = [];

      if (isOpeningFloor) {
        notes.push('开场白建档仅提取现场事实，跳过 Stage 2 幕后推演');
      } else if (offscreenIds.length === 0 && !hasMacroWork) {
        notes.push('无纯幕后活跃角色或活跃暗线，跳过 Stage 2');
      } else if (!clockStep.shouldRunStage2) {
        const elapsedMin = Math.round(clockStep.pendingHours * 60);
        notes.push(
          offscreenIds.length === 0
            ? `无离场活跃人物，宏观暗线累计仅流逝 ${elapsedMin} 分钟（纯宏观满 ${stage2MinTriggerHours} 小时或跨日才推演），已暂存时间并跳过 Stage 2`
            : `幕后累计仅流逝 ${elapsedMin} 分钟（未满 30 分钟且无急件），已暂存时间并跳过 Stage 2`,
        );
      } else {
        try {
          const ancestorIds = collectAncestorRevIds([...allHeaders, baseRev], revId);
          const rawBranchMemories = await this.repo.listMemories(req.chatId, {
            revIds: ancestorIds,
            maxRevealOrder: storyOrder,
          });
          // 物理与知情隔离：剔除本轮刚在现场发生且幕后角色并不知情的 Stage 1 现场记忆/正面纪要
          const allMemories = rawBranchMemories.filter(
            (m) =>
              !(
                m.created_rev_id === revId &&
                !m.owner_ids.some((id) => offscreenIdSet.has(id))
              ),
          );
          const focusSet = new Set(lod.focusNpcIds);
          const focusNpcs = offscreenNpcs.filter((e) => focusSet.has(e.entity_id));

          const hotSearch =
            focusNpcs.length > 0
              ? await searchMemoriesHybrid({
                  chatId: req.chatId,
                  repo: this.repo,
                  allMemories,
                  disclosureEdges: s1Applied.snapshot.disclosure_edges,
                  request: {
                    query: focusNpcs.map((e) => `${e.name} ${e.state.next_intent}`).join(' '),
                    entity_ids: lod.focusNpcIds,
                    // 开场预筛允许 2-hop 图扩散捞出未直接挂焦点 NPC ID 的公共大事件与传闻
                    strict_entity_scope: false,
                    entities: s1Applied.snapshot.entities,
                    limit: 10,
                    max_order: storyOrder,
                    ancestor_rev_ids: ancestorIds,
                  },
                  config: this.memoryConfig,
                  // 方案 A：幕后开场预筛仅走本地+向量（零点几秒低成本），将昂贵的 L3 精排留给主 AI 发消息前
                  skipL3: true,
                  fetchFn: this.fetchFn,
                  signal: req.signal,
                })
              : {
                  hits: [],
                  mode: 'fallback_local' as MemoryMode,
                  degrade_reasons: [],
                  radar: '',
                };
          trace.memory_mode = mergeMemoryMode(trace.memory_mode, hotSearch.mode);
          trace.degrade_reasons.push(...hotSearch.degrade_reasons);

          // 纯代码计算时空碰撞雷达、信念结晶拐点、因果回声、戏剧节奏与自主关系雷达（0 额外 token 成本；遵守 Tier 3 静默）
          const collisions = detectCoLocationCollisions(s1Applied.snapshot, offscreenIds);
          const beliefInflections = detectBeliefInflections(
            s1Applied.snapshot,
            allMemories,
            lod.focusNpcIds,
            ancestorIds,
          );
          const autonomousRelationSignals = detectAutonomousRelationSignals(
            s1Applied.snapshot,
            offscreenIds,
            chat.switches.stance,
          );
          const consequenceEchoes = pickConsequenceEchoes(allMemories, {
            storyOrder,
            ancestorRevIds: ancestorIds,
            excludeIds: new Set(hotSearch.hits.map((h) => h.memory.memory_id)),
            maxItems: 2,
          });
          const pacingSignal = assessNarrativePacing(s1Applied.snapshot, allMemories, {
            storyDay,
            storyOrder,
            ancestorRevIds: ancestorIds,
          });
          // 经历留痕(scars)代码级准入门控：仅放行本轮触发信念拐点、危机/破局态、或后续经历冲突/反噬的实体
          const scarEligibleEntityIds = new Set<string>(beliefInflections.map((b) => b.entity_id));
          for (const rel of s1Applied.snapshot.relations) {
            if (
              rel.to_id === 'PLAYER' &&
              (rel.emotion_state === 'crisis' || rel.emotion_state === 'ruptured')
            ) {
              scarEligibleEntityIds.add(rel.from_id);
            }
          }

          const backstageLlm = this.getBackstageLlm();
          const prevPendingHours = parentRev?.snapshot.backstage_clock?.pending_hours ?? 0;
          const displayTimeSpanHours =
            timeSpanHours === null && clockStep.dayAdvanced === 0 && prevPendingHours === 0
              ? null
              : clockStep.stage2SpanHours;

          // Turn 0 固定前缀（绝不传入 latestReply 与 userInput；传入累计真实流逝时长）
          const messages: LlmMessage[] = buildStage2Turn0Messages({
            chat,
            snapshot: s1Applied.snapshot,
            storyTime: clampedTime.storyTime,
            storyDay,
            storyOrder,
            timeSpanHours: displayTimeSpanHours,
            playerName: req.playerName,
            playerPersona: req.playerPersona,
            focusNpcIds: lod.focusNpcIds,
            peripheralNpcIds: lod.peripheralNpcIds,
            peripheralFactionIds: lod.peripheralFactionIds,
            offscreenNpcIds: offscreenIds,
            hotMemories: hotSearch.hits.map((h) => h.memory),
            consequenceEchoes,
            worldLore: effectiveWorldLore,
            collisions,
            beliefInflections,
            metricCrises,
            autonomousRelationSignals,
            pacingSignal,
          });
          const factionTurnActive = isPluginEnabled('faction-turn', chat, s1Applied.snapshot, storyDay);
          const tools = buildStage2Tools({
            factionTurnEnabled: factionTurnActive,
          });
          const commitOnlyTools = tools.filter((t) => t.function.name === 'commit_world_delta');
          const maxTurns = chat.switches.max_turns;
          let committedDelta: WorldDelta | null = null;
          let committedDeltaRaw = '';
          const turn0Preview = truncatePreview(
            messages.map((m) => `[${m.role}]\n${m.content ?? ''}`).join('\n\n---\n\n'),
          );
          const stage2NameById = new Map(s1Applied.snapshot.entities.map((e) => [e.entity_id, e.name]));
          const stage2NameOf = (id: string) => (id === 'PLAYER' ? '主角' : (stage2NameById.get(id) ?? id));
          const WORLD_DELTA_KNOWN_KEYS = new Set([
            'narrative_note',
            'focal_highlights',
            'entity_updates',
            'voice_snippets',
            'thread_ops',
            'metric_ops',
            'rumor_ops',
            'disclosure_ops',
            'memory_appends',
            'reflections',
            'social_relation_ops',
            'autonomous_relation_ops',
            'knowledge_propagations',
            'clue_ops',
            'faction_turn_ran',
          ]);

          let nudgedNoToolCall = false;
          for (let turn = 1; turn <= maxTurns; turn++) {
            if (runSignal.aborted) throw new DOMException('已中断', 'AbortError');
            req.onProgress?.(`Stage 2 · 幕后主脑思考 (${turn}/${maxTurns})…`);
            const isLast = turn === maxTurns;
            if (isLast && turn > 1) {
              messages.push({
                role: 'user',
                content:
                  '已到达最后一轮，请立即停止调用查询工具，直接调用 commit_world_delta 提交本轮幕后变更集。',
              });
            }
            const tReq = Date.now();
            // 最后一轮仅保留 commit_world_delta 工具而非 tool_choice:'none'，确保中转站不剥离工具定义
            const activeTools = isLast && commitOnlyTools.length > 0 ? commitOnlyTools : tools;
            const resp = await backstageLlm({
              messages,
              ...(activeTools.length ? { tools: activeTools, tool_choice: 'auto' } : {}),
              cacheKey: `ew:${hashText(req.chatId)}`,
              signal: runSignal,
            });
            const llmMs = Date.now() - tReq;

            if (!resp.tool_calls.length) {
              if (resp.content.trim()) {
                try {
                  const extracted = extractJsonObject(resp.content);
                  // 拒绝文本形态的其他查询工具调用（如 {"name":"query_memory","arguments":{...}}）被误吃成空 delta
                  const toolName = typeof extracted.name === 'string' ? extracted.name.trim() : '';
                  if (toolName && toolName !== 'commit_world_delta') {
                    throw new Error(`非提交工具文本输出: ${toolName}`);
                  }
                  let candidate: Record<string, unknown> = extracted;
                  if (extracted.commit_world_delta && typeof extracted.commit_world_delta === 'object') {
                    candidate = extracted.commit_world_delta as Record<string, unknown>;
                  } else if (extracted.arguments !== undefined) {
                    if (typeof extracted.arguments === 'string') {
                      candidate = extractJsonObject(extracted.arguments);
                    } else if (extracted.arguments && typeof extracted.arguments === 'object') {
                      candidate = extracted.arguments as Record<string, unknown>;
                    }
                  }
                  const hasKnownField = Object.keys(candidate).some((k) =>
                    WORLD_DELTA_KNOWN_KEYS.has(k),
                  );
                  if (!hasKnownField) {
                    throw new Error('JSON 未包含任何有效的 WorldDelta 业务字段');
                  }
                  committedDelta = WorldDeltaSchema.parse(candidate);
                  if (!committedDelta.narrative_note.trim()) throw new Error('幕后提交缺少 narrative_note');
                  committedDeltaRaw = resp.content;
                } catch {
                  notes.push(`Stage 2 第 ${turn} 轮未提交结构化 delta`);
                }
              }
              trace.stage2_turns.push({
                turn,
                kind: isLast ? 'final_forced' : 'final',
                llm_ms: llmMs,
                tool_ms: 0,
                usage: resp.usage,
                calls: [],
              });
              if (!committedDelta && !isLast && !nudgedNoToolCall) {
                nudgedNoToolCall = true;
                messages.push({ role: 'assistant', content: resp.content || '（未调用工具）' });
                messages.push({
                  role: 'user',
                  content:
                    '请调用 commit_world_delta 工具提交本轮幕后变更集（若确实无变动，传入 narrative_note 与空数组即可）。',
                });
                continue;
              }
              break;
            }

            // 实测多数 OpenAI 兼容网关/反代回传 reasoning_content 会打断或归零多轮前缀缓存并重复计费，
            // 仅对官方强制校验 reasoning_content 的 deepseek-reasoner 保留该字段；空正文按规范填 null。
            const activeStage2Model = this.stage2ModelName || this.modelName;
            const keepReasoning = /deepseek-reasoner/i.test(activeStage2Model);
            messages.push({
              role: 'assistant',
              content: resp.content || null,
              ...(keepReasoning && resp.reasoning_content
                ? { reasoning_content: resp.reasoning_content }
                : {}),
              tool_calls: resp.tool_calls,
            });

            const tTool = Date.now();
            const callLogs: RunTrace['stage2_turns'][number]['calls'] = [];

            for (const tc of resp.tool_calls) {
              const fnName = tc.function.name;
              const rawArgs = tc.function.arguments || '{}';
              const cStart = Date.now();
              let parsedArgs: Record<string, unknown> = {};
              let argsParseError = false;
              try {
                const parsed = JSON.parse(rawArgs);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                  parsedArgs = parsed as Record<string, unknown>;
                } else {
                  argsParseError = true;
                }
              } catch {
                argsParseError = true;
              }

              let resultText = '';
              let summary = '';

              if (argsParseError) {
                resultText = JSON.stringify({
                  ok: false,
                  error: '工具参数 JSON 解析失败（可能被截断或格式非法），请重新输出完整合法 JSON',
                });
                summary = '参数JSON解析失败';
              } else if (fnName === 'query_memory') {
                const res = await searchMemoriesHybrid({
                  chatId: req.chatId,
                  repo: this.repo,
                  allMemories,
                  disclosureEdges: s1Applied.snapshot.disclosure_edges,
                  request: {
                    query: String(parsedArgs.query ?? ''),
                    entity_ids: Array.isArray(parsedArgs.entity_ids)
                      ? (parsedArgs.entity_ids as string[])
                      : undefined,
                    entities: s1Applied.snapshot.entities,
                    kinds: Array.isArray(parsedArgs.kinds)
                      ? (parsedArgs.kinds as MemoryRecord['kind'][])
                      : undefined,
                    sort_by:
                      parsedArgs.sort_by === 'rarity' || parsedArgs.sort_by === 'diversity'
                        ? parsedArgs.sort_by
                        : 'hybrid',
                    limit:
                      typeof parsedArgs.limit === 'number' && Number.isFinite(parsedArgs.limit)
                        ? Math.max(1, Math.min(15, Math.round(parsedArgs.limit)))
                        : 8,
                    max_order: storyOrder,
                    ancestor_rev_ids: ancestorIds,
                  },
                  config: this.memoryConfig,
                  // 方案 A：幕后主动查旧账走本地+向量（精准且快），不重复触发昂贵的 L3 远程精排
                  skipL3: true,
                  fetchFn: this.fetchFn,
                  signal: req.signal,
                });
                trace.memory_mode = mergeMemoryMode(trace.memory_mode, res.mode);
                if (res.degrade_reasons.length) {
                  trace.degrade_reasons.push(...res.degrade_reasons);
                }
                const lines = res.hits.map((h) => {
                  const owners =
                    h.memory.owner_ids.length > 0
                      ? h.memory.owner_ids.map(stage2NameOf).join('、')
                      : '公开';
                  return `- [${h.memory.kind}/${h.memory.source_type}${h.memory.is_fallible ? '/主观可能失真' : ''}｜知情者:${owners}] (${h.memory.story_time}) ${h.memory.summary}`;
                });
                resultText = [...lines, res.radar].join('\n');
                const modeTag = res.mode === 'degraded_no_l3' ? '本地+向量' : res.mode === 'fallback_local' ? '仅本地' : res.mode;
                summary = `命中 ${res.hits.length} 条 (${modeTag})`;
              } else if (fnName === 'inspect_entity') {
                const ids = Array.isArray(parsedArgs.entity_ids)
                  ? (parsedArgs.entity_ids as string[])
                  : [];
                const details = ids.map((id) => {
                  const e = findEntity(s1Applied.snapshot.entities, id);
                  if (!e) return { id, error: '未找到实体' };
                  if (e.status === 'unintroduced') {
                    return { id: e.entity_id, name: e.name, error: '该角色尚未登场，禁止幕后精读与推演' };
                  }
                  if (e.kind === 'npc' && !offscreenIdSet.has(e.entity_id)) {
                    return { id: e.entity_id, name: e.name, error: '该角色本轮在现场或静默挂机，不可幕后精读' };
                  }
                  if (e.kind === 'faction' && !chat.switches.faction_turn) {
                    return { id: e.entity_id, name: e.name, error: '势力博弈开关未开启' };
                  }
                  // 精读完整冷档案，并将关系裁剪为无裸数值、无 60 条历史点的语义摘要
                  const relSummaries = s1Applied.snapshot.relations
                    .filter((r) => r.from_id === e.entity_id || r.to_id === e.entity_id)
                    .map((r) => ({
                      from_id: r.from_id,
                      to_id: r.to_id,
                      relation_type: r.relation_type,
                      summary: r.summary,
                      stance_stage: chat.switches.stance ? r.stance_stage : undefined,
                      affection_stage: r.affection_stage,
                      desire_stage: r.desire_stage,
                      formal_title: r.formal_title,
                      emotion_state: r.emotion_state,
                      tags: r.tags,
                      unresolved_modifiers: (r.modifiers ?? [])
                        .filter((m) => m.unresolved)
                        .map((m) => `${m.label}(${m.polarity}/${m.intensity})`),
                    }));
                  return {
                    entity_id: e.entity_id,
                    name: e.name,
                    aliases: e.aliases,
                    kind: e.kind,
                    status: e.status,
                    identity_anchor: e.identity_anchor,
                    appearance: e.appearance,
                    personality: e.personality,
                    background: e.background,
                    speech_habit: e.speech_habit,
                    core_boundary: e.core_boundary,
                    attachment_style: e.attachment_style,
                    doctrine: e.doctrine,
                    leverage: e.leverage,
                    faction_goal: e.faction_goal,
                    territory: e.territory,
                    leader_name: e.leader_name,
                    situation: e.situation,
                    controller: e.controller,
                    external_relations: e.external_relations,
                    state: e.state,
                    threads: s1Applied.snapshot.threads.filter((t) => t.owner_id === e.entity_id),
                    relations: relSummaries,
                  };
                });
                resultText = JSON.stringify(details);
                summary = `精读 ${details.length} 个实体`;
              } else if (fnName === 'roll_resistance') {
                const risk =
                  parsedArgs.risk_level === 'high' || parsedArgs.risk_level === 'low'
                    ? parsedArgs.risk_level
                    : 'mid';
                const rolled = rollResistance(
                  String(parsedArgs.actor_id ?? ''),
                  String(parsedArgs.action ?? ''),
                  risk,
                  this.rng,
                );
                if (rolled.outcome === '反噬暴露') {
                  const actorEnt = findEntity(s1Applied.snapshot.entities, rolled.actor_id);
                  if (actorEnt) scarEligibleEntityIds.add(actorEnt.entity_id);
                }
                resultText = JSON.stringify(rolled);
                summary = `${rolled.outcome} (${rolled.roll})`;
              } else if (fnName === 'resolve_conflict') {
                const edge =
                  parsedArgs.initiator_edge === 'advantage' ||
                  parsedArgs.initiator_edge === 'disadvantage'
                    ? parsedArgs.initiator_edge
                    : 'even';
                const risk =
                  parsedArgs.risk_level === 'high' || parsedArgs.risk_level === 'low'
                    ? parsedArgs.risk_level
                    : 'mid';
                const verdict = resolveConflict(
                  s1Applied.snapshot,
                  {
                    initiator_id: String(parsedArgs.initiator_id ?? ''),
                    target_id: String(parsedArgs.target_id ?? ''),
                    stakes: String(parsedArgs.stakes ?? ''),
                    initiator_edge: edge,
                    risk_level: risk,
                  },
                  this.rng,
                );
                if (verdict.ok) {
                  scarEligibleEntityIds.add(verdict.initiator_id);
                  scarEligibleEntityIds.add(verdict.target_id);
                }
                resultText = JSON.stringify(verdict);
                summary = verdict.ok
                  ? `${verdict.outcome} (${verdict.adjusted_score})`
                  : `拦截:${verdict.error ?? '无效实体'}`;
              } else if (fnName === 'commit_world_delta') {
                try {
                  const unwrapped =
                    parsedArgs.commit_world_delta && typeof parsedArgs.commit_world_delta === 'object'
                      ? (parsedArgs.commit_world_delta as Record<string, unknown>)
                      : parsedArgs.arguments && typeof parsedArgs.arguments === 'object'
                        ? (parsedArgs.arguments as Record<string, unknown>)
                        : parsedArgs;
                  const parsed = WorldDeltaSchema.parse(unwrapped);
                  const hasBadOp = parsed.autonomous_relation_ops.some(
                    (op) => !op.action || !op.entity_name.trim(),
                  );
                  if (hasBadOp) {
                    throw new Error(
                      'autonomous_relation_ops 包含无效 action（仅限 cold_war|solitude|crisis_warning|rupture_leave|ease_mood）或空 entity_name，请修正后重新提交',
                    );
                  }
                  if (!parsed.narrative_note.trim()) throw new Error('幕后提交缺少 narrative_note');
                  committedDelta = parsed;
                  committedDeltaRaw = rawArgs;
                  resultText = JSON.stringify({ ok: true });
                  summary = '已接收变更集';
                } catch (err) {
                  resultText = JSON.stringify({
                    ok: false,
                    error:
                      err instanceof z.ZodError
                        ? z.prettifyError(err)
                        : err instanceof Error
                          ? err.message
                          : '参数校验失败',
                  });
                  summary = '校验失败';
                }
              } else {
                resultText = JSON.stringify({ error: `未知工具: ${fnName}` });
                summary = '未知工具';
              }

              messages.push({ role: 'tool', tool_call_id: tc.id, content: resultText });
              callLogs.push({
                name: fnName,
                summary,
                ms: Date.now() - cStart,
              });
            }

            trace.stage2_turns.push({
              turn,
              kind: committedDelta ? 'final' : 'tools',
              llm_ms: llmMs,
              tool_ms: Date.now() - tTool,
              usage: resp.usage,
              calls: callLogs,
            });
            if (committedDelta) break;
          }

          trace.stage2_preview = {
            turn0_request: turn0Preview,
            final_delta: truncatePreview(committedDeltaRaw),
          };
          if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) {
            throw new DOMException('已中断', 'AbortError');
          }
          if (committedDelta) {
            const applied2 = applyWorldDelta(s1Applied.snapshot, committedDelta, {
              ...applyCtx,
              factionTurnEnabled: factionTurnActive,
              ancestorRevIds: ancestorIds,
              existingMemories: allMemories,
              allowedOffscreenIds: offscreenIdSet,
              focusNpcIds: new Set(lod.focusNpcIds),
              rhythmSteps: clockStep.rhythmSteps,
              scarEligibleEntityIds,
            });
            applied2.snapshot.backstage_clock = clockStep.clockAfterStage2;
            committedStage2Memories = applied2.memories;
            notes.push(...applied2.notes);
            finalRev = {
              ...baseRev,
              stage2_status: 'ok',
              snapshot: applied2.snapshot,
            };

            const hasSubstantiveDelta =
              committedDelta.entity_updates.length > 0 ||
              committedDelta.thread_ops.length > 0 ||
              committedDelta.metric_ops.length > 0 ||
              committedDelta.rumor_ops.length > 0 ||
              (committedDelta.autonomous_relation_ops?.length ?? 0) > 0 ||
              applied2.memories.length > 0;
            const stripIds = (s: string) => s.replace(/[（(]\s*(?:npc|faction|reg|T|clu|itm|mem|scn)_[a-z0-9_]+\s*[）)]/gi, '').trim();
            const cleanNote = stripIds(committedDelta.narrative_note.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n'));
            const cleanHighlights = committedDelta.focal_highlights.map(stripIds).filter(Boolean).slice(0, 3);
            const candidateScene: SceneRecord | null =
              (cleanNote || cleanHighlights.length) &&
              (hasSubstantiveDelta || !cleanNote.includes('无实质变动'))
                ? {
                    scene_id: makeId('scn'),
                    chat_id: req.chatId,
                    rev_id: revId,
                    kind: 'round_note',
                    title: `第 ${req.floor} 楼 · ${clampedTime.storyTime || '幕后纪要'}`,
                    summary: cleanHighlights[0] ?? cleanNote.split(/\r?\n/)[0] ?? '幕后状态变动',
                    focal_highlights: cleanHighlights,
                    participant_ids: offscreenIds.slice(0, 8),
                    location_region_id: s1Applied.playerRegionId,
                    // 幕后变动台账包含暗线与秘密动向，默认保密防沉浸见闻剧透（上帝视角全量可阅）
                    visibility: 'secret',
                    narrative_markdown: cleanNote,
                    created_at: Date.now(),
                  }
                : null;

            let stage2Committed = false;
            await this.enqueueChatMutation(req.chatId, async () => {
              if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) return;
              const latestChat = await this.repo.getChat(req.chatId);
              if (!latestChat || latestChat.head_rev_id !== baseRev.rev_id) return;
              await this.repo.commitRound({
                revision: finalRev,
                advanceHead: true,
                memories: applied2.memories,
                scene: candidateScene,
              });
              if (candidateScene) scene = candidateScene;
              stage2Committed = true;
            });
            committedStage2Memories = applied2.memories;
            if (!stage2Committed) {
              throw new DOMException('已中断', 'AbortError');
            }

            for (const edge of applied2.revealedEdges) {
              this.events.emit('secret:revealed', {
                chatId: req.chatId,
                revId,
                edgeId: edge.edge_id,
                subject: edge.subject_id,
                object: edge.object_id,
              });
            }
          } else {
            finalRev = { ...baseRev, stage2_status: 'degraded' };
            trace.degrade_reasons.push('Stage 2 未产出有效 commit_world_delta');
            await this.enqueueChatMutation(req.chatId, async () => {
              if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) return;
              const latestChat = await this.repo.getChat(req.chatId);
              if (!latestChat || latestChat.head_rev_id !== baseRev.rev_id) return;
              await this.repo.saveRevision(finalRev, true);
            });
          }
        } catch (s2Err) {
          // 仅凭 req.signal?.aborted 或代际变更判定为用户中断；LLM 超时等错误走 Stage 2 降级保底 Stage 1
          if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) {
            throw s2Err;
          }
          const msg = s2Err instanceof Error ? s2Err.message : String(s2Err);
          notes.push(`Stage 2 降级（Stage 1 已保底）: ${msg}`);
          trace.degrade_reasons.push(`Stage 2 失败: ${msg}`);
          finalRev = { ...baseRev, stage2_status: 'degraded' };
          await this.enqueueChatMutation(req.chatId, async () => {
            if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) return;
            const latestChat = await this.repo.getChat(req.chatId);
            if (!latestChat || latestChat.head_rev_id !== baseRev.rev_id) return;
            await this.repo.saveRevision(finalRev, true);
          });
        }
      }

      if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) {
        throw new DOMException('已中断', 'AbortError');
      }
      trace.notes = [...notes];
      trace.degrade_reasons = [...new Set(trace.degrade_reasons)];
      trace.duration_ms = Date.now() - started;
      let finalized = false;
      await this.enqueueChatMutation(req.chatId, async () => {
        if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) return;
        const latestChat = await this.repo.getChat(req.chatId);
        if (!latestChat || latestChat.head_rev_id !== finalRev.rev_id) return;
        await this.repo.saveRunTrace(trace);
        await this.onWorldCommitted?.(finalRev, req.chatId);
        finalized = true;
      });
      if (!finalized) {
        throw new DOMException('已中断', 'AbortError');
      }

      this.events.emit('round:committed', {
        chatId: req.chatId,
        revId: finalRev.rev_id,
        floor: finalRev.floor,
        storyTime: finalRev.story_time,
        highlights: finalRev.snapshot.last_round_highlights,
      });

      // 后台静默预热本轮新增记忆的 Embedding 向量（校验代际防清库后回写脏向量）
      const newMemsForPrewarm = [...s1Applied.memories, ...committedStage2Memories];
      if (
        newMemsForPrewarm.length > 0 &&
        this.memoryConfig?.embedding?.baseUrl?.trim() &&
        this.getChatEpoch(req.chatId) === runEpoch
      ) {
        void prewarmMemoryVectors({
          chatId: req.chatId,
          repo: this.repo,
          memories: newMemsForPrewarm,
          config: this.memoryConfig,
          fetchFn: this.fetchFn,
        }).catch(() => undefined);
      }

      return { revision: finalRev, trace, scene, notes };
    } catch (err) {
      trace.notes = [...notes];
      trace.duration_ms = Date.now() - started;
      trace.error =
        err instanceof z.ZodError
          ? z.prettifyError(err)
          : err instanceof Error
            ? err.message
            : String(err);
      await this.enqueueChatMutation(req.chatId, async () => {
        // 若推演期间本聊被清空/重导/回滚，严禁把过期轨迹或旧指针写回
        if (this.getChatEpoch(req.chatId) !== runEpoch) return;
        await this.repo.saveRunTrace(trace).catch(() => undefined);
        if (baseRevCommitted) {
          const isAbort = Boolean(req.signal?.aborted);
          const latestChat = await this.repo.getChat(req.chatId).catch(() => null);
          if (latestChat && latestChat.head_rev_id === baseRevCommitted.rev_id) {
            if (isAbort) {
              // 中断时标记半成品、清理本轮 Stage 1 新建的孤儿记忆、回退指针并重同步世界书
              await this.repo
                .saveRevision(
                  { ...baseRevCommitted, stage1_ok: false, stage2_status: 'failed' },
                  false,
                )
                .catch(() => undefined);
              for (const memId of committedStage1MemoryIds) {
                await this.repo.deleteMemory(req.chatId, memId).catch(() => undefined);
              }
              latestChat.head_rev_id = prevRev?.rev_id ?? null;
              latestChat.updated_at = Date.now();
              await this.repo.saveChat(latestChat).catch(() => undefined);
              await this.onWorldCommitted?.(prevRev, req.chatId);
            } else {
              await this.onWorldCommitted?.(baseRevCommitted, req.chatId);
            }
          }
        }
      });
      throw err instanceof z.ZodError ? new Error(trace.error) : err;
    }
    } finally {
      cleanupSignal();
    }
  }

  // ── 极简指针回滚与快照操作（全部按 chatId 串行化并推进代际，防在途异步覆写） ──
  async rollbackFloorDelete(chatId: string, maxFloor: number): Promise<Revision | null> {
    this.bumpChatEpoch(chatId);
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat) return null;
      if (chat.cleared_after_floor != null && maxFloor < chat.cleared_after_floor) {
        chat.cleared_after_floor = maxFloor > 0 ? maxFloor : null;
      }
      if (!chat.head_rev_id) {
        chat.updated_at = Date.now();
        await this.repo.saveChat(chat);
        return null;
      }
      const headers = await this.repo.listRevisionHeaders(chatId);
      const targetHeader = resolveRollbackOnDelete(headers, chat.head_rev_id, maxFloor);
      const target = targetHeader ? await this.repo.getRevision(targetHeader.rev_id) : null;
      chat.head_rev_id = target?.rev_id ?? null;
      chat.updated_at = Date.now();
      await this.repo.saveChat(chat);
      await this.onWorldCommitted?.(target, chatId);
      return target;
    });
  }
  async switchSwipe(
    chatId: string,
    floor: number,
    swipeId: number,
    floorContentHash?: string,
  ): Promise<{ revision: Revision | null; matched: boolean }> {
    this.bumpChatEpoch(chatId);
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat) return { revision: null, matched: false };
      const headers = await this.repo.listRevisionHeaders(chatId);
      const headHeader = chat.head_rev_id
        ? (headers.find((r) => r.rev_id === chat.head_rev_id) ?? null)
        : null;
      const headChain = headHeader
        ? collectAncestorRevIds(headers, headHeader.rev_id)
        : new Set<string>();
      const sameFloorSwipe = headers
        .filter(
          (r) =>
            r.floor === floor &&
            r.swipe_id === swipeId &&
            r.stage1_ok &&
            (!floorContentHash || r.floor_content_hash === floorContentHash),
        )
        .sort((a, b) => b.created_at - a.created_at);
      // 同楼同 swipe 多分支并存时，按最新重算优先命中当前分支祖先链下的修订版
      const targetHeader =
        sameFloorSwipe.find(
          (r) => headChain.has(r.rev_id) || (r.parent_rev_id !== null && headChain.has(r.parent_rev_id)),
        ) ??
        (floorContentHash ? sameFloorSwipe[0] : null);
      if (targetHeader) {
        const target = await this.repo.getRevision(targetHeader.rev_id);
        chat.head_rev_id = target?.rev_id ?? null;
        chat.updated_at = Date.now();
        await this.repo.saveChat(chat);
        await this.onWorldCommitted?.(target, chatId);
        return { revision: target, matched: Boolean(target) };
      }
      // 切到了尚未推演的新 swipe：若当前 head 覆盖了该楼层，回退到上一楼祖先
      if (headHeader && headHeader.floor >= floor) {
        const older = headers
          .filter((r) => headChain.has(r.rev_id) && r.floor < floor)
          .sort((a, b) => b.floor - a.floor);
        const fallback = older[0] ? await this.repo.getRevision(older[0].rev_id) : null;
        chat.head_rev_id = fallback?.rev_id ?? null;
        chat.updated_at = Date.now();
        await this.repo.saveChat(chat);
        await this.onWorldCommitted?.(fallback, chatId);
        return { revision: fallback, matched: false };
      }
      const head = headHeader ? await this.repo.getRevision(headHeader.rev_id) : null;
      return { revision: head, matched: false };
    });
  }

  async invalidateEditedFloor(
    chatId: string,
    floor: number,
    newContentHash: string,
  ): Promise<{ target: Revision | null; invalidated: boolean }> {
    this.bumpChatEpoch(chatId);
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat || !chat.head_rev_id) return { target: null, invalidated: false };
      const headers = await this.repo.listRevisionHeaders(chatId);
      const res = resolveRollbackOnEdit(headers, chat.head_rev_id, floor, newContentHash);
      const target = res.target ? await this.repo.getRevision(res.target.rev_id) : null;
      if (res.invalidated) {
        chat.head_rev_id = target?.rev_id ?? null;
        chat.updated_at = Date.now();
        await this.repo.saveChat(chat);
        await this.onWorldCommitted?.(target, chatId);
      }
      return { target, invalidated: res.invalidated };
    });
  }

  async checkoutRevision(chatId: string, revId: string): Promise<Revision | null> {
    this.bumpChatEpoch(chatId);
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat) return null;
      const target = await this.repo.getRevision(revId);
      if (!target || target.chat_id !== chatId) return null;
      chat.head_rev_id = target.rev_id;
      chat.updated_at = Date.now();
      await this.repo.saveChat(chat);
      await this.onWorldCommitted?.(target, chatId);
      return target;
    });
  }

  async gcChatOrphans(chatId: string): Promise<GcResult> {
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat) return { deletedRevisions: 0, deletedMemories: 0, deletedScenes: 0 };
      const headers = await this.repo.listRevisionHeaders(chatId);
      const keepIds = collectAncestorRevIds(headers, chat.head_rev_id);
      return this.repo.gcOrphans(chatId, keepIds);
    });
  }

  async clearChatData(chatId: string, currentMaxFloor: number | null): Promise<void> {
    this.bumpChatEpoch(chatId);
    return this.enqueueChatMutation(chatId, async () => {
      await this.ensureChat(chatId);
      await this.repo.resetChatData(chatId, currentMaxFloor);
      clearRetrieverCaches(chatId);
      await this.onWorldCommitted?.(null, chatId);
    });
  }

  async syncWorldbookForChat(
    chatId: string,
    options?: { runRecall?: boolean; skipRecentChronicles?: number },
  ): Promise<void> {
    const chat = await this.repo.getChat(chatId);
    if (!chat?.head_rev_id) {
      await this.onWorldCommitted?.(null, chatId, options);
      return;
    }
    const head = await this.repo.getRevision(chat.head_rev_id);
    await this.onWorldCommitted?.(head, chatId, options);
  }

  /** 内部统一原子修改当前 head 快照并同步投影（消除各手改接口的样板重复） */
  private async mutateHeadRevision(
    chatId: string,
    mutate: (head: Revision) => Revision | null,
  ): Promise<Revision | null> {
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat?.head_rev_id) return null;
      const head = await this.repo.getRevision(chat.head_rev_id);
      if (!head) return null;
      const nextRev = mutate(head);
      if (!nextRev) return null;
      await this.repo.saveRevision(nextRev, false);
      await this.onWorldCommitted?.(nextRev, chatId);
      return nextRev;
    });
  }

  async undoEntityInHead(chatId: string, entityId: string): Promise<Revision | null> {
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat?.head_rev_id) return null;
      const head = await this.repo.getRevision(chat.head_rev_id);
      if (!head?.parent_rev_id) return null;
      const parent = await this.repo.getRevision(head.parent_rev_id);
      const prevEntity = parent?.snapshot.entities.find((e) => e.entity_id === entityId);
      if (!prevEntity) return null;
      const nextEntities = head.snapshot.entities.map((e) =>
        e.entity_id === entityId ? structuredClone(prevEntity) : e,
      );
      const nextRev: Revision = {
        ...head,
        snapshot: { ...head.snapshot, entities: nextEntities },
      };
      await this.repo.saveRevision(nextRev, false);
      await this.onWorldCommitted?.(nextRev, chatId);
      return nextRev;
    });
  }

  /** 实体全字段手动纠错（人物 / 地区 / 组织通用，含 state 子字段；头像独立存进 chat.entity_avatars 避免随楼层快照复制） */
  async updateEntityPatch(
    chatId: string,
    entityId: string,
    patch: ManualEntityPatch,
  ): Promise<Revision | null> {
    if ('avatar_ref' in patch) {
      const nextAvatar = patch.avatar_ref;
      await this.enqueueChatMutation(chatId, async () => {
        const chat = await this.ensureChat(chatId);
        const nextMap = { ...chat.entity_avatars };
        if (typeof nextAvatar === 'string' && nextAvatar.startsWith('data:image/')) {
          nextMap[entityId] = nextAvatar;
        } else {
          delete nextMap[entityId];
        }
        chat.entity_avatars = nextMap;
        chat.updated_at = Date.now();
        await this.repo.saveChat(chat);
      });
      const { avatar_ref: _dropAvatar, ...restWithoutAvatar } = patch;
      void _dropAvatar;
      if (Object.keys(restWithoutAvatar).length === 0) {
        const chat = await this.repo.getChat(chatId);
        return chat?.head_rev_id ? this.repo.getRevision(chat.head_rev_id) : null;
      }
      patch = restWithoutAvatar;
    }
    return this.mutateHeadRevision(chatId, (head) =>
      applyManualEntityPatch(head, entityId, patch),
    );
  }

  /** 将分裂的重复实体 sourceId 干净合并至 targetId */
  async mergeEntities(
    chatId: string,
    sourceId: string,
    targetId: string,
  ): Promise<Revision | null> {
    if (!sourceId || !targetId || sourceId === targetId) return null;
    return this.mutateHeadRevision(chatId, (head) =>
      applyManualEntityMerge(head, sourceId, targetId),
    );
  }

  /** 手动删除错建实体（路人/错误地区/错误组织），并清扫全部悬空引用（含传闻） */
  async deleteEntity(chatId: string, entityId: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => applyManualEntityDelete(head, entityId));
  }

  async updateProtagonist(
    chatId: string,
    patch: Partial<ProtagonistState>,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => applyManualProtagonistPatch(head, patch));
  }

  async updateContinuationPoints(chatId: string, points: string[]): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        continuation_points: points.map((p) => p.trim()).filter(Boolean),
      },
    }));
  }

  async clearProactiveReach(chatId: string, entityId: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        entities: head.snapshot.entities.map((e) =>
          e.entity_id === entityId ? { ...e, state: { ...e.state, proactive_reach: null } } : e,
        ),
      },
    }));
  }

  /** 手动编辑或新增当前快照中的重要物品、主角技能或未解线索 */
  async upsertSnapshotRecord(
    chatId: string,
    kind: 'item' | 'skill' | 'clue',
    record: ManualSnapshotUpsertRecord,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => applyManualSnapshotUpsert(head, kind, record));
  }

  /** 手动移除当前快照中的单条重要物品、主角技能或未解线索，并立即同步世界书 */
  async removeSnapshotRecord(
    chatId: string,
    kind: 'item' | 'skill' | 'clue',
    recordId: string,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => {
      const snap = { ...head.snapshot };
      if (kind === 'item') {
        snap.items = (snap.items ?? []).filter((x) => x.item_id !== recordId);
      } else if (kind === 'skill') {
        snap.skills = (snap.skills ?? []).filter((x) => x.skill_id !== recordId);
      } else {
        snap.clues = (snap.clues ?? []).filter((x) => x.clue_id !== recordId);
      }
      return { ...head, snapshot: snap };
    });
  }

  async updateThread(
    chatId: string,
    threadId: string,
    patch: Partial<
      Pick<
        ThreadRecord,
        | 'title'
        | 'content'
        | 'status'
        | 'visibility'
        | 'due_label'
        | 'clock_progress'
        | 'clock_steps'
        | 'result'
      >
    >,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) =>
      applyManualThreadPatch(head, threadId, patch),
    );
  }

  async deleteThread(chatId: string, threadId: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        threads: head.snapshot.threads.filter((t) => t.thread_id !== threadId),
      },
    }));
  }

  async updateMetric(
    chatId: string,
    metricId: string,
    patch: Partial<Pick<WorldMetric, 'name' | 'value' | 'trend' | 'visibility' | 'rationale'>>,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) =>
      applyManualMetricPatch(head, metricId, patch),
    );
  }

  async deleteMetric(chatId: string, metricId: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        metrics: head.snapshot.metrics.filter((m) => m.metric_id !== metricId),
      },
    }));
  }

  async updateRumor(
    chatId: string,
    rumorId: string,
    patch: Partial<Pick<RumorRecord, 'mutated_text' | 'core_fact' | 'status' | 'visibility'>>,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => applyManualRumorPatch(head, rumorId, patch));
  }

  async deleteRumor(chatId: string, rumorId: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        rumors: head.snapshot.rumors.filter((rm) => rm.rumor_id !== rumorId),
      },
    }));
  }

  async updateRelation(
    chatId: string,
    fromId: string,
    toId: string,
    patch: Partial<Pick<RelationEdge, 'relation_type' | 'summary'>>,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) =>
      applyManualRelationPatch(head, fromId, toId, patch),
    );
  }

  async deleteRelation(chatId: string, fromId: string, toId: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        relations: head.snapshot.relations.filter(
          (r) => !(r.from_id === fromId && r.to_id === toId),
        ),
      },
    }));
  }

  async removeRelationModifier(
    chatId: string,
    fromId: string,
    toId: string,
    modifierId: string,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        relations: head.snapshot.relations.map((r) =>
          r.from_id === fromId && r.to_id === toId
            ? { ...r, modifiers: (r.modifiers ?? []).filter((m) => m.modifier_id !== modifierId) }
            : r,
        ),
      },
    }));
  }

  async toggleMemoryFlag(
    chatId: string,
    memoryId: string,
    patch: Partial<Pick<MemoryRecord, 'pinned' | 'locked'>>,
  ): Promise<void> {
    return this.enqueueChatMutation(chatId, async () => {
      const target = await this.repo.getMemory(chatId, memoryId);
      if (!target) return;
      await this.repo.upsertMemories([{ ...target, ...patch }]);
      await this.syncWorldbookForChat(chatId);
    });
  }

  async updateMemory(
    chatId: string,
    memoryId: string,
    patch: Partial<
      Pick<
        MemoryRecord,
        | 'summary'
        | 'full_text'
        | 'key_dialogue'
        | 'location'
        | 'story_time'
        | 'kind'
        | 'visibility'
        | 'owner_ids'
        | 'entity_ids'
      >
    >,
  ): Promise<void> {
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      const [head, target] = await Promise.all([
        chat?.head_rev_id ? this.repo.getRevision(chat.head_rev_id) : Promise.resolve(null),
        this.repo.getMemory(chatId, memoryId),
      ]);
      if (!target) return;
      const nextSummary = patch.summary !== undefined ? patch.summary.trim() : target.summary;
      if (!nextSummary) return;
      const nextFullText =
        patch.full_text !== undefined ? patch.full_text.trim() || undefined : target.full_text;
      const nextDialogue =
        patch.key_dialogue !== undefined ? patch.key_dialogue.trim() || undefined : target.key_dialogue;
      const nextOwnerIds = patch.owner_ids !== undefined ? [...new Set(patch.owner_ids)] : target.owner_ids;
      // 当玩家显式修改 owner_ids 时，以新的 owner_ids + 文本实体重算 entity_ids，彻底清理被移除的旧人物残留
      const seedEntityRefs =
        patch.entity_ids !== undefined
          ? patch.entity_ids
          : patch.owner_ids !== undefined
            ? nextOwnerIds
            : [...nextOwnerIds, ...target.entity_ids];
      const autoEntityIds = head
        ? resolveQueryEntityIds(
            seedEntityRefs,
            `${nextSummary} ${nextFullText ?? ''} ${nextDialogue ?? ''}`,
            head.snapshot.entities,
          )
        : seedEntityRefs;
      const nextEntityIds = [...new Set([...nextOwnerIds, ...autoEntityIds])];
      const updated: MemoryRecord = {
        ...target,
        ...patch,
        summary: nextSummary,
        full_text: nextFullText,
        key_dialogue: nextDialogue,
        location: patch.location !== undefined ? patch.location.trim() || undefined : target.location,
        story_time: patch.story_time !== undefined ? patch.story_time.trim() : target.story_time,
        owner_ids: nextOwnerIds,
        entity_ids: nextEntityIds,
        focal_entity_ids:
          nextOwnerIds.length > 0
            ? nextOwnerIds.slice(0, 3)
            : patch.owner_ids !== undefined
              ? nextEntityIds.slice(0, 2)
              : target.focal_entity_ids.length > 0
                ? target.focal_entity_ids
                : nextEntityIds.slice(0, 2),
        content_hash: hashText(`${nextSummary}|${nextFullText ?? ''}|${nextDialogue ?? ''}`),
      };
      await this.repo.upsertMemories([updated]);
      await this.syncWorldbookForChat(chatId);
      if (this.memoryConfig?.embedding?.baseUrl?.trim()) {
        void prewarmMemoryVectors({
          chatId,
          repo: this.repo,
          memories: [updated],
          config: this.memoryConfig,
          fetchFn: this.fetchFn,
        }).catch(() => undefined);
      }
    });
  }

  async deleteMemory(chatId: string, memoryId: string): Promise<void> {
    return this.enqueueChatMutation(chatId, async () => {
      await this.repo.deleteMemory(chatId, memoryId);
      await this.syncWorldbookForChat(chatId);
    });
  }

  async addManualMemory(
    chatId: string,
    draft: {
      summary: string;
      full_text?: string;
      key_dialogue?: string;
      location?: string;
      story_time?: string;
      kind?: MemoryRecord['kind'];
      pinned?: boolean;
      owner_ids?: string[];
    },
  ): Promise<MemoryRecord | null> {
    const summary = draft.summary.trim();
    if (!summary) return null;
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      const head = chat?.head_rev_id ? await this.repo.getRevision(chat.head_rev_id) : null;
      if (!head) return null;
      const fullText = draft.full_text?.trim() || undefined;
      const keyDialogue = draft.key_dialogue?.trim() || undefined;
      const explicitOwners = [...new Set((draft.owner_ids ?? []).filter(Boolean))];
      // 自动从文本匹配已建档实体并归并显式知情人物，避免手动补录记忆沦为无主孤岛
      const matchedEntities = resolveQueryEntityIds(
        explicitOwners,
        `${summary} ${fullText ?? ''} ${keyDialogue ?? ''}`,
        head.snapshot.entities,
      );
      const ownerIds = explicitOwners.length > 0 ? explicitOwners : matchedEntities.filter((id) => id !== 'PLAYER');
      const entityIds = [...new Set([...ownerIds, ...matchedEntities])];
      const record: MemoryRecord = {
        memory_id: makeId('mem'),
        chat_id: chatId,
        kind: draft.kind ?? 'chronicle',
        owner_ids: ownerIds,
        entity_ids: entityIds,
        focal_entity_ids: ownerIds.slice(0, 3),
        concepts: [],
        open_hooks: [],
        ...(draft.location?.trim() ? { location: draft.location.trim() } : {}),
        summary,
        ...(fullText ? { full_text: fullText } : {}),
        ...(keyDialogue ? { key_dialogue: keyDialogue } : {}),
        propagation_path: [],
        source_type: 'system',
        source_detail: '玩家手动补录',
        visibility: 'public',
        salience: draft.pinned ? 'milestone' : 'high',
        pinned: Boolean(draft.pinned),
        locked: false,
        reveal_order: head.story_order,
        created_rev_id: head.rev_id,
        invalidated_rev_ids: [],
        content_hash: hashText(`${summary}|${fullText ?? ''}|${keyDialogue ?? ''}`),
        story_time: draft.story_time?.trim() || head.story_time,
        story_day: head.story_day,
        created_at: Date.now(),
      };
      await this.repo.upsertMemories([record]);
      await this.syncWorldbookForChat(chatId);
      if (this.memoryConfig?.embedding?.baseUrl?.trim()) {
        void prewarmMemoryVectors({
          chatId,
          repo: this.repo,
          memories: [record],
          config: this.memoryConfig,
          fetchFn: this.fetchFn,
        }).catch(() => undefined);
      }
      return record;
    });
  }

  async toggleDisclosureLock(chatId: string, edgeId: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        disclosure_edges: head.snapshot.disclosure_edges.map((e) =>
          e.edge_id === edgeId ? { ...e, locked: !e.locked } : e,
        ),
      },
    }));
  }
}
