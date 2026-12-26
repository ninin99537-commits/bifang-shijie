import { z } from 'zod';
import {
  collectAncestorRevIds,
  isMemoryInvalidatedInBranch,
  resolveRollbackOnDelete,
  resolveRollbackOnEdit,
  type GcResult,
  type WorldRepository,
} from '@/storage/repository';
import {
  Stage1OutputSchema,
  WorldDeltaSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  makeId,
  type BootstrapBatchOutput,
  type BootstrapLoreCandidate,
  type ChatMeta,
  type ClueRecord,
  type CommSpeed,
  type EntityRecord,
  type KeyItemRecord,
  type MemoryMode,
  type MemoryRecord,
  type ProtagonistSkill,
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
  migrateMergedEntityRefs,
  parseStoryDay,
  pickConsequenceEchoes,
  resolveConflict,
  rollResistance,
} from '@/rules/world-rules';
import { filterVisibleMemories, resolveQueryEntityIds } from '@/memory/retrieval';
import {
  prewarmMemoryVectors,
  searchMemoriesHybrid,
  selectSemanticGreenlightEntries,
  type SemanticGreenlightHit,
} from '@/memory/hybrid-retriever';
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
import { runIsolatedBackstageScene } from './theater';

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
  /** 可选独立幕后推演模型调用器（Stage 2 主脑与小剧场）；不传则与 Stage 1 共用 llm */
  backstageLlm?: LlmCaller;
  modelName?: string;
  stage2ModelName?: string;
  memoryConfig?: MemoryRuntimeConfig;
  eventBus?: WorldEventBus;
  onWorldCommitted?: (
    rev: Revision | null,
    chatId: string,
    options?: { runRecall?: boolean },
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
          '【此前近期对话（仅作指代与语境）】',
          clean.slice(0, -1).map(formatLabeled).join('\n\n'),
          '【本轮最新消息（核心聚焦）】',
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

function summarizeToolArgs(raw: string): string {
  return raw.length > 160 ? `${raw.slice(0, 160)}…` : raw;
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
    options?: { runRecall?: boolean },
  ) => Promise<void> | void;
  private rng: () => number;
  private fetchFn?: typeof fetch;
  /** 按 chatId 串行化写入/开关/实体微调与回合落盘，防后台推演期间并发覆写 */
  private chatLocks = new Map<string, Promise<unknown>>();
  /** 按 chatId 串行化长链路执行（runRound），防并发推演互踩 head_rev_id */
  private chatRunQueues = new Map<string, Promise<unknown>>();
  /** 按 chatId 维护重置/导入代际号：防止被清空或重导的聊天被在途中断的 runRound catch 块写回旧轨迹或旧 head */
  private chatEpochs = new Map<string, number>();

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
    const started = Date.now();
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
        signal: req.signal,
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
    const allRevs = await this.repo.listRevisions(chatId);
    const head = allRevs.find((r) => r.rev_id === chat.head_rev_id);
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

    const ancestorIds = collectAncestorRevIds(allRevs, head.rev_id);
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
    const detailLimit = Math.max(1, options?.detailLimit ?? 12);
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
        } else {
          pickedOlder = olderPool.slice(-olderBudget);
        }
      }
      chronicleIndex = [...pickedOlder, ...fixedRecent].sort(
        (a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at,
      );
    }

    // 轨道 B：详情原貌回溯（跳过本楼刚产生的现场记忆与已常驻铭刻项，并把未入蓝灯的可达传闻与公开日程/世界线并入统一混合召回）
    const fixedDetail =
      recentDetailFixed > 0 && visibleChronicles.length > 1
        ? visibleChronicles
            .slice(Math.max(0, visibleChronicles.length - 1 - recentDetailFixed), visibleChronicles.length - 1)
            .filter((m) => !pinnedIdSet.has(m.memory_id))
        : [];
    const fixedDetailIds = new Set(fixedDetail.map((m) => m.memory_id));
    const recallPool = [
      ...allMemories.filter(
        (m) =>
          m.visibility !== 'secret' &&
          !pinnedIdSet.has(m.memory_id) &&
          !(
            m.created_rev_id === head.rev_id &&
            !m.pinned &&
            (m.kind === 'chronicle' ||
              (m.kind === 'episodic' &&
                m.source_type === 'witnessed' &&
                m.source_detail.startsWith('第 ')))
          ),
      ),
      ...virtualSnapshotCandidates,
    ];

    let rankedDetail: MemoryRecord[] = [];
    let semanticGreenlightHits: SemanticGreenlightHit[] = [];
    let mode: MemoryMode = 'fallback_local';
    let degradeReasons: string[] = [];
    const memoryTask =
      (query || l3Query) && recallPool.length > 0
        ? searchMemoriesHybrid({
            chatId,
            repo: this.repo,
            allMemories: recallPool,
            disclosureEdges: head.snapshot.disclosure_edges,
            request: {
              query: query || l3Query,
              entities: head.snapshot.entities,
              kinds: ['chronicle', 'episodic', 'rumor', 'pinned'],
              limit: detailLimit,
              max_order: head.story_order,
              ancestor_rev_ids: ancestorIds,
            },
            config: this.memoryConfig,
            l3Query: l3Query || undefined,
            l2TimeoutMs: options?.l2TimeoutMs,
            l3TimeoutMs: options?.l3TimeoutMs,
            minDecisionScore: this.memoryConfig?.decisions?.minScore ?? 1.8,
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
            candidates: unmatchedGreenlight.map((e) => ({
              id: e.id,
              comment: e.comment,
              content: e.content,
            })),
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
        .slice(0, Math.max(0, detailLimit - fixedDetail.length));
    }
    semanticGreenlightHits = greenlightRes.hits;
    if (greenlightRes.degradeReason) {
      degradeReasons.push(greenlightRes.degradeReason);
    }

    const recalledMemories = [...fixedDetail, ...rankedDetail].sort(
      (a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at,
    );

    return {
      pinnedMemories,
      chronicleIndex,
      recalledMemories,
      semanticGreenlightHits,
      mode,
      degradeReasons,
      fixedIds: [...fixedDetailIds],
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
      const allRevs = await this.repo.listRevisions(req.chatId);
      const anc = collectAncestorRevIds(allRevs, chat.head_rev_id);
      const existing = await this.repo.findRevisionByFloorSwipe(
        req.chatId,
        req.floor,
        req.swipeId,
        anc,
      );
      if (existing && existing.stage1_ok && existing.floor_content_hash === hashText(req.text)) {
        return { ok: false, reason: '该楼层与当前分支已推演过' };
      }
      const head = allRevs.find((r) => r.rev_id === chat.head_rev_id);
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
    const notes: string[] = [];
    let baseRevCommitted: Revision | null = null;
    let chat = await this.ensureChat(req.chatId);

    // 若该聊天尚未建档且提供了角色卡/世界书源资料，自动先跑一次世界冷启动（不强演幕后）
    if (!chat.head_rev_id && !chat.bootstrapped_at && req.bootstrapSource) {
      const hasLore =
        req.bootstrapSource.entries.length > 0 ||
        Boolean(req.bootstrapSource.description.trim() || req.bootstrapSource.scenario.trim());
      if (hasLore) {
        const boot = await this.bootstrapWorld({
          chatId: req.chatId,
          title: chat.title,
          source: req.bootstrapSource,
          maxBatchChars: req.bootstrapMaxBatchChars,
          signal: req.signal,
          onProgress: req.onProgress,
        });
        notes.push(...boot.result.notes);
        chat = (await this.repo.getChat(req.chatId)) ?? chat;
      }
    }

    const allRevs = await this.repo.listRevisions(req.chatId);
    const prevRev =
      (chat.head_rev_id ? allRevs.find((r) => r.rev_id === chat.head_rev_id) : undefined) ??
      null;

    // 平行 swipe 时挂回上一楼祖先，否则挂当前 head
    let parentRev: Revision | null = prevRev;
    if (prevRev && prevRev.floor >= req.floor) {
      const chain = collectAncestorRevIds(allRevs, prevRev.rev_id);
      const older = allRevs
        .filter((r) => chain.has(r.rev_id) && r.floor < req.floor)
        .sort((a, b) => b.floor - a.floor);
      parentRev = older[0] ?? null;
    }

    const baseSnapshot: WorldSnapshot = parentRev?.snapshot ?? createEmptySnapshot();
    const effectiveWorldLore = req.worldLore ?? chat.world_baseline;
    const parentAncestors = collectAncestorRevIds(allRevs, parentRev?.rev_id ?? null);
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
      const s1Resp = await this.llm({
        messages: stage1Messages,
        cacheKey: `ew:${hashText(req.chatId)}`,
        signal: req.signal,
      });
      if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');
      trace.stage1_usage = s1Resp.usage;
      trace.stage1_preview = {
        request: truncatePreview(stage1Messages.map((m) => `[${m.role}]\n${m.content ?? ''}`).join('\n\n---\n\n')),
        response: truncatePreview(s1Resp.content),
      };
      const s1Parsed = Stage1OutputSchema.parse(extractJsonObject(s1Resp.content));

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
      const metricCrises = detectMetricCrises(
        s1Applied.snapshot.metrics,
        storyDay,
        chat.switches.autonomy,
      );
      const hasUrgentThread = activeNonPromiseThreads.some(
        (t) =>
          t.status === 'converging' ||
          (t.due_day !== null && storyDay !== null && t.due_day <= storyDay),
      );
      const hasFactionWork = chat.switches.faction_turn && lod.peripheralFactionIds.length > 0;
      const hasMacroWork = hasFactionWork || activeNonPromiseThreads.length > 0;
      const isOpeningFloor = req.floor <= 0;
      const hasBackstageTargets = !isOpeningFloor && (offscreenIds.length > 0 || hasMacroWork);

      const clockStep = advanceBackstageClock({
        prevClock: s1Applied.snapshot.backstage_clock,
        timeSpanHours,
        prevStoryDay: parentRev?.story_day ?? null,
        storyDay,
        hasUrgentEvent: metricCrises.length > 0 || hasUrgentThread,
      });
      // 有幕后对象时暂存跳过态累加时钟；无幕后对象或开场白时归零，防止空舞台时期积累十几个小时突然压到后来刚离场的新人头上
      s1Applied.snapshot.backstage_clock = hasBackstageTargets
        ? clockStep.clockIfSkipped
        : { pending_hours: 0, rhythm_hours: 0 };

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
        if (latestChat && latestChat.cleared_after_floor != null) {
          latestChat.cleared_after_floor = null;
          latestChat.updated_at = Date.now();
          await this.repo.saveChat(latestChat);
        }
        await this.repo.upsertMemories(s1Applied.memories);
        await this.repo.saveRevision(baseRev, true);
        baseRevCommitted = baseRev;
      });
      if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) {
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
        notes.push(
          `幕后累计仅流逝 ${Math.round(clockStep.pendingHours * 60)} 分钟（未满 30 分钟且无急件），已暂存时间并跳过 Stage 2`,
        );
      } else {
        try {
          const ancestorIds = collectAncestorRevIds([...allRevs, baseRev], revId);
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
          const toolsSupported = backstageLlm.supportsTools !== false;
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
            toolsSupported,
            hotMemories: hotSearch.hits.map((h) => h.memory),
            consequenceEchoes,
            worldLore: effectiveWorldLore,
            collisions,
            beliefInflections,
            metricCrises,
            autonomousRelationSignals,
            pacingSignal,
          });
          const tools = toolsSupported
            ? buildStage2Tools({
                theaterEnabled: chat.switches.backstage_theater,
                factionTurnEnabled: Boolean(chat.switches.faction_turn),
              })
            : undefined;
          const maxTurns = toolsSupported ? chat.switches.max_turns : 2;
          let theaterUsed = false;
          const pendingTheaterScenes: SceneRecord[] = [];
          const pendingTheaterMemories: MemoryRecord[] = [];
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
            if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');
            req.onProgress?.(`Stage 2 · 幕后主脑思考 (${turn}/${maxTurns})…`);
            const isLast = turn === maxTurns;
            if (isLast && turn > 1) {
              messages.push({
                role: 'user',
                content:
                  '已到达最后一轮，请立即停止调用查询工具，直接输出一个合法的 commit_world_delta JSON 对象以结束本轮。',
              });
            }
            const tReq = Date.now();
            const resp = await backstageLlm({
              messages,
              ...(tools ? { tools, tool_choice: isLast ? 'none' : 'auto' } : {}),
              cacheKey: `ew:${hashText(req.chatId)}`,
              signal: req.signal,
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
                summary = `命中 ${res.hits.length} 条 (${res.mode})`;
              } else if (fnName === 'run_backstage_scene') {
                if (!chat.switches.backstage_theater) {
                  resultText = JSON.stringify({ error: '隔离小剧场开关未开启' });
                  summary = '未开启';
                } else if (theaterUsed) {
                  resultText = JSON.stringify({ error: '本轮自动小剧场额度已用尽（硬限 1 场）' });
                  summary = '超出单轮硬限';
                } else {
                  const ids = Array.isArray(parsedArgs.participant_ids)
                    ? (parsedArgs.participant_ids as string[])
                    : [];
                  const seenCastIds = new Set<string>();
                  const cast = ids
                    .map((id) => {
                      const hit = findEntity(s1Applied.snapshot.entities, id);
                      return hit &&
                        hit.kind === 'npc' &&
                        hit.status === 'active' &&
                        offscreenIdSet.has(hit.entity_id)
                        ? hit
                        : undefined;
                    })
                    .filter((x): x is NonNullable<typeof x> => {
                      if (!x || seenCastIds.has(x.entity_id)) return false;
                      seenCastIds.add(x.entity_id);
                      return true;
                    });
                  if (cast.length < 2) {
                    resultText = JSON.stringify({ error: '至少需要 2 名不同的活跃幕后 NPC' });
                    summary = '人数不足';
                  } else {
                    theaterUsed = true;
                    const activeMems = allMemories.filter(
                      (m) => !isMemoryInvalidatedInBranch(m, ancestorIds),
                    );
                    const tr = await runIsolatedBackstageScene(this.getBackstageLlm(), {
                      chatId: req.chatId,
                      revId,
                      storyTime: clampedTime.storyTime,
                      storyDay,
                      storyOrder,
                      location: String(parsedArgs.location ?? '未知地点'),
                      premise: String(parsedArgs.premise ?? '私下会面'),
                      kind: 'backstage_theater',
                      participants: cast,
                      allMemories: activeMems,
                      signal: req.signal,
                    });
                    // 计入本轮小剧场 Token 消耗；暂存到 Stage 2 最终原子提交再落盘，防止降级留下孤立实录
                    resp.usage.prompt += tr.totalUsage.prompt;
                    resp.usage.completion += tr.totalUsage.completion;
                    resp.usage.cached += tr.totalUsage.cached;
                    pendingTheaterScenes.push(tr.scene);
                    pendingTheaterMemories.push(...tr.memories);
                    allMemories.push(...tr.memories);
                    resultText = tr.summariesForDirector.join('\n');
                    summary = `实演 ${tr.scene.turns?.length ?? 0} 拍`;
                  }
                }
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
                args_preview: summarizeToolArgs(rawArgs),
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
              ancestorRevIds: ancestorIds,
              existingMemories: allMemories,
              allowedOffscreenIds: offscreenIdSet,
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
            const cleanNote = committedDelta.narrative_note
              .replace(/\\r\\n/g, '\n')
              .replace(/\\n/g, '\n')
              .trim();
            const candidateScene: SceneRecord | null =
              (cleanNote || committedDelta.focal_highlights.length) &&
              (hasSubstantiveDelta || !cleanNote.includes('无实质变动'))
                ? {
                    scene_id: makeId('scn'),
                    chat_id: req.chatId,
                    rev_id: revId,
                    kind: 'round_note',
                    title: `第 ${req.floor} 楼 · ${clampedTime.storyTime || '幕后纪要'}`,
                    summary:
                      committedDelta.focal_highlights[0] ??
                      cleanNote.split(/\r?\n/)[0] ??
                      '幕后状态变动',
                    focal_highlights: committedDelta.focal_highlights.slice(0, 3),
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
              const allStage2Mems = [...pendingTheaterMemories, ...applied2.memories];
              if (allStage2Mems.length > 0) await this.repo.upsertMemories(allStage2Mems);
              await this.repo.saveRevision(finalRev, true);
              for (const thScn of pendingTheaterScenes) {
                await this.repo.saveScene(thScn);
              }
              if (candidateScene) {
                await this.repo.saveScene(candidateScene);
                scene = candidateScene;
              }
              stage2Committed = true;
            });
            committedStage2Memories = [...pendingTheaterMemories, ...applied2.memories];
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
              // 中断时标记半成品并把 head_rev_id 退回本轮前指针，防止 switchSwipe 误捞半成品
              await this.repo
                .saveRevision(
                  { ...baseRevCommitted, stage1_ok: false, stage2_status: 'failed' },
                  false,
                )
                .catch(() => undefined);
              latestChat.head_rev_id = prevRev?.rev_id ?? null;
              latestChat.updated_at = Date.now();
              await this.repo.saveChat(latestChat).catch(() => undefined);
            } else {
              await this.onWorldCommitted?.(baseRevCommitted, req.chatId);
            }
          }
        }
      });
      throw err instanceof z.ZodError ? new Error(trace.error) : err;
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
      const revs = await this.repo.listRevisions(chatId);
      const target = resolveRollbackOnDelete(revs, chat.head_rev_id, maxFloor);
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
  ): Promise<{ revision: Revision | null; matched: boolean }> {
    this.bumpChatEpoch(chatId);
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat) return { revision: null, matched: false };
      const revs = await this.repo.listRevisions(chatId);
      const head = chat.head_rev_id ? (revs.find((r) => r.rev_id === chat.head_rev_id) ?? null) : null;
      const headChain = head ? collectAncestorRevIds(revs, head.rev_id) : new Set<string>();
      const sameFloorSwipe = revs
        .filter((r) => r.floor === floor && r.swipe_id === swipeId && r.stage1_ok)
        .sort((a, b) => b.created_at - a.created_at);
      // 同楼同 swipe 多分支并存时，按最新重算优先命中当前分支祖先链下的修订版
      const target =
        sameFloorSwipe.find(
          (r) => headChain.has(r.rev_id) || (r.parent_rev_id !== null && headChain.has(r.parent_rev_id)),
        ) ??
        sameFloorSwipe[0] ??
        null;
      if (target) {
        chat.head_rev_id = target.rev_id;
        chat.updated_at = Date.now();
        await this.repo.saveChat(chat);
        await this.onWorldCommitted?.(target, chatId);
        return { revision: target, matched: true };
      }
      // 切到了尚未推演的新 swipe：若当前 head 覆盖了该楼层，回退到上一楼祖先
      if (head && head.floor >= floor) {
        const older = revs
          .filter((r) => headChain.has(r.rev_id) && r.floor < floor)
          .sort((a, b) => b.floor - a.floor);
        const fallback = older[0] ?? null;
        chat.head_rev_id = fallback?.rev_id ?? null;
        chat.updated_at = Date.now();
        await this.repo.saveChat(chat);
        await this.onWorldCommitted?.(fallback, chatId);
        return { revision: fallback, matched: false };
      }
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
      const revs = await this.repo.listRevisions(chatId);
      const res = resolveRollbackOnEdit(revs, chat.head_rev_id, floor, newContentHash);
      if (res.invalidated) {
        chat.head_rev_id = res.target?.rev_id ?? null;
        chat.updated_at = Date.now();
        await this.repo.saveChat(chat);
        await this.onWorldCommitted?.(res.target, chatId);
      }
      return res;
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
      const revs = await this.repo.listRevisions(chatId);
      const keepIds = collectAncestorRevIds(revs, chat.head_rev_id);
      return this.repo.gcOrphans(chatId, keepIds);
    });
  }

  async clearChatData(chatId: string, currentMaxFloor: number | null): Promise<void> {
    this.bumpChatEpoch(chatId);
    return this.enqueueChatMutation(chatId, async () => {
      await this.ensureChat(chatId);
      await this.repo.resetChatData(chatId, currentMaxFloor);
      await this.onWorldCommitted?.(null, chatId);
    });
  }

  async syncWorldbookForChat(
    chatId: string,
    options?: { runRecall?: boolean },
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

  /** 玩家按需手动触发「展开这一幕」（默认仅存剧场文本；勾选 commitMemories 时同步沉淀参演角色主观记忆） */
  async expandSceneOnDemand(req: {
    chatId: string;
    participantIds: string[];
    location: string;
    premise: string;
    commitMemories?: boolean;
    signal?: AbortSignal;
  }): Promise<SceneRecord> {
    const sceneEpoch = this.getChatEpoch(req.chatId);
    const chat = await this.repo.getChat(req.chatId);
    if (!chat?.head_rev_id) throw new Error('尚无可用修订版');
    const head = await this.repo.getRevision(chat.head_rev_id);
    if (!head) throw new Error('找不到当前修订版');
    const seenCast = new Set<string>();
    const cast = req.participantIds
      .map((id) =>
        head.snapshot.entities.find(
          (e) =>
            e.kind === 'npc' &&
            e.status !== 'deceased' &&
            e.status !== 'unintroduced' &&
            e.status !== 'archived' &&
            (e.entity_id === id || e.name === id),
        ),
      )
      .filter((x): x is NonNullable<typeof x> => {
        if (!x || seenCast.has(x.entity_id)) return false;
        seenCast.add(x.entity_id);
        return true;
      });
    const revs = await this.repo.listRevisions(req.chatId);
    const anc = collectAncestorRevIds(revs, head.rev_id);
    const mems = (
      await this.repo.listMemories(req.chatId, {
        revIds: anc,
        maxRevealOrder: head.story_order,
      })
    ).filter((m) => !isMemoryInvalidatedInBranch(m, anc));
    const result = await runIsolatedBackstageScene(this.getBackstageLlm(), {
      chatId: req.chatId,
      revId: head.rev_id,
      storyTime: head.story_time,
      storyDay: head.story_day,
      storyOrder: head.story_order,
      location: req.location || '某处',
      premise: req.premise || '私下相遇',
      kind: 'on_demand_theater',
      participants: cast,
      allMemories: mems,
      signal: req.signal,
    });
    if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== sceneEpoch) {
      throw new DOMException('已中断', 'AbortError');
    }
    let saved = false;
    await this.enqueueChatMutation(req.chatId, async () => {
      if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== sceneEpoch) return;
      await this.repo.saveScene(result.scene);
      if (req.commitMemories && result.memories.length > 0) {
        await this.repo.upsertMemories(result.memories);
      }
      saved = true;
    });
    if (!saved) throw new DOMException('已中断', 'AbortError');
    return result.scene;
  }

  /** 实体全字段手动纠错（人物 / 地区 / 组织通用，含 state 子字段） */
  async updateEntityPatch(
    chatId: string,
    entityId: string,
    patch: Partial<
      Omit<EntityRecord, 'entity_id' | 'kind' | 'state'> & {
        state?: Partial<EntityRecord['state']>;
      }
    >,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => {
      const { state: statePatch, ...restPatch } = patch;
      const nextEntities = head.snapshot.entities.map((e) => {
        if (e.entity_id !== entityId) return e;
        const merged: EntityRecord = {
          ...e,
          ...restPatch,
          ...(restPatch.name !== undefined && restPatch.name.trim()
            ? { name: restPatch.name.trim() }
            : {}),
          ...(restPatch.aliases !== undefined
            ? {
                aliases: [
                  ...new Set(
                    restPatch.aliases
                      .map((a) => a.trim())
                      .filter((a) => a && a !== (restPatch.name?.trim() || e.name)),
                  ),
                ],
              }
            : {}),
          state: statePatch ? { ...e.state, ...statePatch } : { ...e.state },
        };
        if (restPatch.status === 'deceased') {
          merged.deceased_at = restPatch.deceased_at?.trim() || head.story_time || merged.deceased_at;
          merged.state = { ...merged.state, proactive_reach: null };
        } else if (restPatch.status === 'active' && e.status === 'deceased') {
          delete merged.deceased_at;
          delete merged.deceased_reason;
        }
        return merged;
      });
      const nextThreads =
        restPatch.status === 'deceased'
          ? head.snapshot.threads.map((t) =>
              t.owner_id === entityId &&
              t.kind !== 'promise' &&
              (t.status === 'active' || t.status === 'incubating' || t.status === 'converging')
                ? {
                    ...t,
                    status: 'cancelled' as const,
                    result: '因角色已故中止',
                    ended_day: head.story_day,
                    last_progress_time: head.story_time,
                  }
                : t,
            )
          : head.snapshot.threads;
      return {
        ...head,
        snapshot: { ...head.snapshot, entities: nextEntities, threads: nextThreads },
      };
    });
  }

  /** 将分裂的重复实体 sourceId 干净合并至 targetId（复用 world-rules 的 SSOT migrateMergedEntityRefs，保留全量关系/生理/恋爱/名称引用） */
  async mergeEntities(
    chatId: string,
    sourceId: string,
    targetId: string,
  ): Promise<Revision | null> {
    if (!sourceId || !targetId || sourceId === targetId) return null;
    return this.mutateHeadRevision(chatId, (head) => {
      const snap = structuredClone(head.snapshot);
      const src = snap.entities.find((e) => e.entity_id === sourceId);
      const dst = snap.entities.find((e) => e.entity_id === targetId);
      if (!src || !dst || src.kind !== dst.kind) return null;

      if (src.name !== dst.name && !dst.aliases.includes(src.name)) {
        dst.aliases.push(src.name);
      }
      for (const a of src.aliases) {
        const clean = a.trim();
        if (clean && clean !== dst.name && !dst.aliases.includes(clean)) {
          dst.aliases.push(clean);
        }
      }
      const dstWasUnintroduced = dst.status === 'unintroduced';
      if (
        (dst.status === 'unintroduced' || dst.status === 'sleeping_auto') &&
        src.status === 'active'
      ) {
        dst.status = 'active';
      }
      dst.name_provisional = false;
      if (src.visibility !== 'secret' && dst.visibility === 'secret') {
        dst.visibility = 'public';
      }
      migrateMergedEntityRefs(snap, src, dst, dstWasUnintroduced);
      snap.entities = snap.entities.filter((e) => e.entity_id !== sourceId);
      return {
        ...head,
        player_region_id: head.player_region_id === sourceId ? targetId : head.player_region_id,
        snapshot: snap,
      };
    });
  }

  /** 手动删除错建实体（路人/错误地区/错误组织），并清扫全部悬空引用（含传闻） */
  async deleteEntity(chatId: string, entityId: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => {
      if (!head.snapshot.entities.some((e) => e.entity_id === entityId)) return null;
      const nextEntities = head.snapshot.entities
        .filter((e) => e.entity_id !== entityId)
        .map((e) => ({
          ...e,
          parent_id: e.parent_id === entityId ? null : e.parent_id,
          ruler_faction_id: e.ruler_faction_id === entityId ? null : e.ruler_faction_id,
          adjacent_region_ids: e.adjacent_region_ids?.filter((id) => id !== entityId),
          state: {
            ...e.state,
            location_region_id:
              e.state.location_region_id === entityId ? null : e.state.location_region_id,
          },
        }));
      return {
        ...head,
        player_region_id: head.player_region_id === entityId ? null : head.player_region_id,
        snapshot: {
          ...head.snapshot,
          entities: nextEntities,
          relations: head.snapshot.relations.filter(
            (r) => r.from_id !== entityId && r.to_id !== entityId,
          ),
          threads: head.snapshot.threads.map((t) => ({
            ...t,
            owner_id: t.owner_id === entityId ? null : t.owner_id,
            location_region_id: t.location_region_id === entityId ? null : t.location_region_id,
            counterparty_ids: t.counterparty_ids.filter((id) => id !== entityId),
          })),
          disclosure_edges: head.snapshot.disclosure_edges.filter(
            (d) => d.subject_id !== entityId && d.object_id !== entityId,
          ),
          metrics: head.snapshot.metrics.map((m) => ({
            ...m,
            region_id: m.region_id === entityId ? null : m.region_id,
            faction_id: m.faction_id === entityId ? null : m.faction_id,
          })),
          rumors: head.snapshot.rumors.map((rm) => ({
            ...rm,
            origin_region_id: rm.origin_region_id === entityId ? null : rm.origin_region_id,
            channels: rm.channels.filter((c) => c !== entityId),
          })),
        },
      };
    });
  }

  async updateProtagonist(
    chatId: string,
    patch: Partial<ProtagonistState>,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => {
      const prev: ProtagonistState = head.snapshot.protagonist ?? {
        identity: '',
        outfit: '',
        status: '',
        resources: '',
      };
      const next: ProtagonistState = {
        ...prev,
        ...patch,
        identity: (patch.identity ?? prev.identity).trim(),
        outfit: (patch.outfit ?? prev.outfit).trim(),
        status: (patch.status ?? prev.status).trim(),
        resources: (patch.resources ?? prev.resources).trim(),
      };
      return {
        ...head,
        snapshot: { ...head.snapshot, protagonist: next },
      };
    });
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
    record:
      | (Partial<KeyItemRecord> & { name: string })
      | (Partial<ProtagonistSkill> & { name: string })
      | (Partial<ClueRecord> & { title: string; question: string }),
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => {
      const snap = { ...head.snapshot };
      if (kind === 'item') {
        const rec = record as Partial<KeyItemRecord> & { name: string };
        const name = rec.name.trim();
        if (!name) return null;
        const itemId = rec.item_id || makeId('itm');
        const nextItem: KeyItemRecord = {
          item_id: itemId,
          name,
          aliases: (rec.aliases ?? []).map((a) => a.trim()).filter((a) => a && a !== name),
          owner: (rec.owner ?? '主角').trim() || '主角',
          location: (rec.location ?? '').trim(),
          brief: (rec.brief ?? '').trim(),
          ...(rec.detail?.trim() ? { detail: rec.detail.trim() } : {}),
          ...(rec.status?.trim() ? { status: rec.status.trim() } : {}),
          ...(rec.quantity !== undefined ? { quantity: Math.max(0, Math.round(rec.quantity)) } : {}),
        };
        const exists = (snap.items ?? []).some((x) => x.item_id === itemId);
        snap.items = exists
          ? (snap.items ?? []).map((x) => (x.item_id === itemId ? nextItem : x))
          : [...(snap.items ?? []), nextItem];
      } else if (kind === 'skill') {
        const rec = record as Partial<ProtagonistSkill> & { name: string };
        const name = rec.name.trim();
        if (!name) return null;
        const skillId = rec.skill_id || makeId('skl');
        const nextSkill: ProtagonistSkill = {
          skill_id: skillId,
          name,
          aliases: (rec.aliases ?? []).map((a) => a.trim()).filter((a) => a && a !== name),
          ...(rec.kind?.trim() ? { kind: rec.kind.trim() } : {}),
          ...(rec.level?.trim() ? { level: rec.level.trim() } : {}),
          brief: (rec.brief ?? '').trim(),
          ...(rec.effect?.trim() ? { effect: rec.effect.trim() } : {}),
        };
        const exists = (snap.skills ?? []).some((x) => x.skill_id === skillId);
        snap.skills = exists
          ? (snap.skills ?? []).map((x) => (x.skill_id === skillId ? nextSkill : x))
          : [...(snap.skills ?? []), nextSkill];
      } else {
        const rec = record as Partial<ClueRecord> & { title: string; question: string };
        const title = rec.title.trim();
        const question = rec.question.trim();
        if (!title || !question) return null;
        const clueId = rec.clue_id || makeId('clu');
        const nextClue: ClueRecord = {
          clue_id: clueId,
          title,
          kind: rec.kind ?? 'clue',
          visibility: rec.visibility ?? 'public',
          question,
          related_names: (rec.related_names ?? []).map((s) => s.trim()).filter(Boolean),
          knowers: (rec.knowers ?? []).map((s) => s.trim()).filter(Boolean),
          misinformed: (rec.misinformed ?? []).map((s) => s.trim()).filter(Boolean),
          confirmed_facts: (rec.confirmed_facts ?? []).map((s) => s.trim()).filter(Boolean),
          ...(rec.next_step?.trim() ? { next_step: rec.next_step.trim() } : {}),
          updated_floor: head.floor,
        };
        const exists = (snap.clues ?? []).some((x) => x.clue_id === clueId);
        snap.clues = exists
          ? (snap.clues ?? []).map((x) => (x.clue_id === clueId ? nextClue : x))
          : [...(snap.clues ?? []), nextClue];
      }
      return { ...head, snapshot: snap };
    });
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
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        threads: head.snapshot.threads.map((t) => {
          if (t.thread_id !== threadId) return t;
          const nextStatus = patch.status ?? t.status;
          const isEnded =
            nextStatus === 'completed' || nextStatus === 'missed' || nextStatus === 'cancelled';
          const next: ThreadRecord = {
            ...t,
            ...patch,
          };
          if (isEnded) {
            next.ended_day = t.ended_day ?? head.story_day;
            next.ended_floor = t.ended_floor ?? head.floor;
            next.resolved_mode = 'manual';
          } else if (patch.status !== undefined) {
            delete next.ended_day;
            delete next.ended_floor;
            delete next.resolved_mode;
          }
          return next;
        }),
      },
    }));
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
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        metrics: head.snapshot.metrics.map((m) =>
          m.metric_id === metricId
            ? {
                ...m,
                ...patch,
                ...(patch.value !== undefined
                  ? { value: Math.max(0, Math.min(100, Math.round(patch.value))) }
                  : {}),
              }
            : m,
        ),
      },
    }));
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
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        rumors: head.snapshot.rumors.map((rm) =>
          rm.rumor_id === rumorId ? { ...rm, ...patch } : rm,
        ),
      },
    }));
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
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        relations: head.snapshot.relations.map((r) =>
          r.from_id === fromId && r.to_id === toId ? { ...r, ...patch } : r,
        ),
      },
    }));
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
      const mems = await this.repo.listMemories(chatId);
      const target = mems.find((m) => m.memory_id === memoryId);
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
      const head = chat?.head_rev_id ? await this.repo.getRevision(chat.head_rev_id) : null;
      const mems = await this.repo.listMemories(chatId);
      const target = mems.find((m) => m.memory_id === memoryId);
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
        invalidated_rev_id: null,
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
