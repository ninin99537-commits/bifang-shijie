import { z } from 'zod';
import {
  collectAncestorRevIds,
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
  type BootstrapLoreCandidate,
  type ChatMeta,
  type MemoryRecord,
  type Revision,
  type RunTrace,
  type SceneRecord,
  type TokenUsage,
  type WorldDelta,
  type WorldSnapshot,
} from '@/storage/schema';
import { WorldEventBus } from '@/storage/events';
import {
  applyStage1Output,
  applyWorldDelta,
  clampStoryTime,
  classifySimulationLod,
  detectAutonomousRelationSignals,
  detectBeliefInflections,
  detectCoLocationCollisions,
  detectMetricCrises,
  inferCommSpeed,
  parseStoryDay,
  resolveConflict,
  rollResistance,
} from '@/rules/world-rules';
import { filterVisibleMemories } from '@/memory/retrieval';
import { searchMemoriesHybrid } from '@/memory/hybrid-retriever';
import { buildSnapshotRecallCandidates, CHRONICLE_INDEX_LIMIT } from '@/projection/worldbook';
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
  onWorldCommitted?: (rev: Revision | null, chatId: string) => Promise<void> | void;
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
  private onWorldCommitted?: (rev: Revision | null, chatId: string) => Promise<void> | void;
  private rng: () => number;
  private fetchFn?: typeof fetch;
  /** 按 chatId 串行化写入/开关/实体微调与回合落盘，防后台推演期间并发覆写 */
  private chatLocks = new Map<string, Promise<unknown>>();
  /** 按 chatId 维护重置/导入代际号：防止被清空或重导的聊天被在途中断的 runRound catch 块写回旧轨迹或旧 head */
  private chatEpochs = new Map<string, number>();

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
    signal?: AbortSignal;
    onProgress?: (stage: string) => void;
  }): Promise<{ revision: Revision; result: BootstrapResult }> {
    const started = Date.now();
    const chat = await this.ensureChat(req.chatId, req.title ?? req.source.charName);
    const cleanOpening = stripReplyTags(req.source.openingText, mergedStripTags(chat.switches.strip_tags));
    const result = await runWorldBootstrap(
      this.llm,
      { ...req.source, openingText: cleanOpening || req.source.openingText },
      {
        cacheKey: `ew:${hashText(req.chatId)}`,
        skillsEnabled: Boolean(chat.switches.skills),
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

    if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');
    const bootEpoch = this.getChatEpoch(req.chatId);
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
    });
    if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');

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
      detailLimit?: number;
      indexLimit?: number;
      recentIndexFixed?: number;
      recentDetailFixed?: number;
      signal?: AbortSignal;
    },
  ): Promise<{
    chronicleIndex: MemoryRecord[];
    recalledMemories: MemoryRecord[];
    mode: 'full' | 'degraded_no_l3' | 'degraded_no_l2' | 'fallback_local';
    degradeReasons: string[];
    fixedIds: string[];
  }> {
    const empty = {
      chronicleIndex: [] as MemoryRecord[],
      recalledMemories: [] as MemoryRecord[],
      mode: 'fallback_local' as const,
      degradeReasons: [] as string[],
      fixedIds: [] as string[],
    };
    const chat = await this.repo.getChat(chatId);
    if (!chat?.head_rev_id) return empty;
    const allRevs = await this.repo.listRevisions(chatId);
    const head = allRevs.find((r) => r.rev_id === chat.head_rev_id);
    if (!head) return empty;

    const ancestorIds = collectAncestorRevIds(allRevs, head.rev_id);
    const allMemories = await this.repo.listMemories(chatId, {
      revIds: ancestorIds,
      maxRevealOrder: head.story_order,
      includePinned: true,
    });
    const virtualSnapshotCandidates = buildSnapshotRecallCandidates(head, chat.comm_speed);
    if (allMemories.length === 0 && virtualSnapshotCandidates.length === 0) {
      return empty;
    }

    const indexLimit = Math.max(1, options?.indexLimit ?? CHRONICLE_INDEX_LIMIT);
    const recentIndexFixed = Math.max(0, Math.min(indexLimit, options?.recentIndexFixed ?? 50));
    const detailLimit = Math.max(1, options?.detailLimit ?? 12);
    const recentDetailFixed = Math.max(0, Math.min(detailLimit, options?.recentDetailFixed ?? 2));
    const query = recentText.trim();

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
              limit: olderBudget,
              max_order: head.story_order,
              ancestor_rev_ids: ancestorIds,
            },
            config: this.memoryConfig,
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

    // 轨道 B：详情原貌回溯（跳过本楼刚产生的现场记忆，并把未入蓝灯的可达传闻与公开日程/世界线并入统一混合召回）
    const fixedDetail =
      recentDetailFixed > 0 && visibleChronicles.length > 1
        ? visibleChronicles.slice(Math.max(0, visibleChronicles.length - 1 - recentDetailFixed), visibleChronicles.length - 1)
        : [];
    const fixedDetailIds = new Set(fixedDetail.map((m) => m.memory_id));
    const recallPool = [
      ...allMemories.filter(
        (m) =>
          m.visibility !== 'secret' &&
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
    let mode: 'full' | 'degraded_no_l3' | 'degraded_no_l2' | 'fallback_local' = 'fallback_local';
    let degradeReasons: string[] = [];
    if (query && recallPool.length > 0) {
      const detailRes = await searchMemoriesHybrid({
        chatId,
        repo: this.repo,
        allMemories: recallPool,
        disclosureEdges: head.snapshot.disclosure_edges,
        request: {
          query,
          entities: head.snapshot.entities,
          kinds: ['chronicle', 'episodic', 'rumor', 'pinned'],
          limit: detailLimit,
          max_order: head.story_order,
          ancestor_rev_ids: ancestorIds,
        },
        config: this.memoryConfig,
        minDecisionScore: this.memoryConfig?.decisions?.minScore ?? 1.8,
        fetchFn: this.fetchFn,
        signal: options?.signal,
      });
      mode = detailRes.mode;
      degradeReasons = detailRes.degrade_reasons;
      rankedDetail = detailRes.hits
        .map((h) => h.memory)
        .filter((m) => !fixedDetailIds.has(m.memory_id))
        .slice(0, Math.max(0, detailLimit - fixedDetail.length));
    }

    const recalledMemories = [...fixedDetail, ...rankedDetail].sort(
      (a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at,
    );

    return {
      chronicleIndex,
      recalledMemories,
      mode,
      degradeReasons,
      fixedIds: [...fixedDetailIds],
    };
  }

  /** 为主 AI 注入动态召回相关历史记忆（受分支祖先链、防剧透、失效门禁与纯寒暄 0 分闸保护） */
  async recallMemoriesForMainAI(
    chatId: string,
    recentText: string,
    limit = 6,
    signal?: AbortSignal,
  ): Promise<MemoryRecord[]> {
    const { recalledMemories } = await this.prepareMainAiContext(chatId, recentText, {
      detailLimit: limit,
      signal,
    });
    return recalledMemories;
  }

  /**
   * 自动触发幂等守卫：
   * - 屏蔽 0 楼开场白与过短回复
   * - 屏蔽已推演过的同 (floor, swipeId, content_hash)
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
    const existing = await this.repo.findRevisionByFloorSwipe(req.chatId, req.floor, req.swipeId);
    if (existing && existing.floor_content_hash === hashText(req.text)) {
      if (!chat?.head_rev_id) {
        return { ok: false, reason: '该楼层与当前分支已推演过' };
      }
      const allRevs = await this.repo.listRevisions(req.chatId);
      const anc = collectAncestorRevIds(allRevs, chat.head_rev_id);
      if (anc.has(existing.rev_id) || (existing.parent_rev_id && anc.has(existing.parent_rev_id))) {
        return { ok: false, reason: '该楼层与当前分支已推演过' };
      }
    }
    if (chat?.head_rev_id) {
      const head = await this.repo.getRevision(chat.head_rev_id);
      if (head && head.floor > req.floor) {
        return { ok: false, reason: '非最新楼层' };
      }
    }
    return { ok: true };
  }

  async runRound(req: RunRoundRequest): Promise<RunRoundResult> {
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
          includePinned: true,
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
      const cleanedReply = stripReplyTags(req.latestReply, mergedStripTags(chat.switches.strip_tags));
      const stage1Messages = buildStage1Messages({
        chat,
        baseSnapshot,
        previousStoryTime: parentRev?.story_time ?? '',
        previousStoryDay: parentRev?.story_day ?? null,
        latestReply: cleanedReply || req.latestReply,
        userInput: req.userInput ?? '',
        playerName: req.playerName,
        playerPersona: req.playerPersona,
        recentContext: req.recentContext,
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

      const baseRev: Revision = {
        rev_id: revId,
        chat_id: req.chatId,
        floor: req.floor,
        swipe_id: req.swipeId,
        parent_rev_id: parentRev?.rev_id ?? null,
        story_time: clampedTime.storyTime,
        story_day: storyDay,
        story_order: storyOrder,
        floor_content_hash: hashText(req.latestReply),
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
      // 仅排除本轮直接照面(on_scene)或远程交互(remote)的人物；嘴上提及(mentioned)仍留在幕后正常演化
      const interactiveNames = new Set(
        s1Parsed.presence_map
          .filter((p) => p.mode === 'on_scene' || p.mode === 'remote')
          .map((p) => p.name),
      );
      const offscreenNpcs = s1Applied.snapshot.entities.filter(
        (e) =>
          e.kind === 'npc' &&
          e.status === 'active' &&
          !interactiveNames.has(e.entity_id) &&
          !interactiveNames.has(e.name) &&
          !e.aliases.some((a) => interactiveNames.has(a)),
      );
      const offscreenIds = offscreenNpcs.map((e) => e.entity_id);
      const offscreenIdSet = new Set(offscreenIds);

      let finalRev = baseRev;
      let scene: SceneRecord | null = null;

      // 单纯存在 region 不算宏观任务；必须有真正的活跃暗线或开启势力博弈时的活跃组织
      const activeNonPromiseThreads = s1Applied.snapshot.threads.filter(
        (t) =>
          t.kind !== 'promise' &&
          (t.status === 'active' || t.status === 'incubating' || t.status === 'converging'),
      );
      const hasFactionWork =
        chat.switches.faction_turn &&
        s1Applied.snapshot.entities.some((e) => e.kind === 'faction' && e.status === 'active');
      const hasMacroWork = hasFactionWork || activeNonPromiseThreads.length > 0;
      const isOpeningFloor = req.floor <= 0;
      const tooShortForBackstage =
        timeSpanHours !== null &&
        timeSpanHours > 0 &&
        timeSpanHours < 0.25 &&
        activeNonPromiseThreads.length === 0;

      if (isOpeningFloor) {
        notes.push('开场白建档仅提取现场事实，跳过 Stage 2 幕后推演');
      } else if (offscreenIds.length === 0 && !hasMacroWork) {
        notes.push('无纯幕后活跃角色或活跃暗线，跳过 Stage 2');
      } else if (tooShortForBackstage) {
        notes.push(`本轮仅流逝 ${Math.round(timeSpanHours * 60)} 分钟且无紧急暗线，跳过 Stage 2`);
      } else {
        try {
          const ancestorIds = collectAncestorRevIds([...allRevs, baseRev], revId);
          const allMemories = await this.repo.listMemories(req.chatId, {
            revIds: ancestorIds,
            maxRevealOrder: storyOrder,
            includePinned: true,
          });
          // 三层 LOD 调度：Tier 1 焦点细推演（≤6 人），Tier 2 外围按时钟低频推进
          const lod = classifySimulationLod(s1Applied.snapshot, req.floor, offscreenIds);
          const focusSet = new Set(lod.focusNpcIds);
          const focusNpcs = offscreenNpcs.filter((e) => focusSet.has(e.entity_id));

          const hotSearch = await searchMemoriesHybrid({
            chatId: req.chatId,
            repo: this.repo,
            allMemories,
            disclosureEdges: s1Applied.snapshot.disclosure_edges,
            request: {
              query: focusNpcs.map((e) => `${e.name} ${e.state.next_intent}`).join(' '),
              entity_ids: lod.focusNpcIds,
              entities: s1Applied.snapshot.entities,
              limit: 10,
              max_order: storyOrder,
              ancestor_rev_ids: ancestorIds,
            },
            config: this.memoryConfig,
            fetchFn: this.fetchFn,
            signal: req.signal,
          });
          trace.memory_mode = hotSearch.mode;
          trace.degrade_reasons.push(...hotSearch.degrade_reasons);

          // 纯代码计算时空碰撞雷达、信念结晶拐点与宏观危机引爆令（0 额外 token 成本）
          const collisions = detectCoLocationCollisions(s1Applied.snapshot, offscreenIds);
          const beliefInflections = detectBeliefInflections(
            s1Applied.snapshot,
            allMemories,
            lod.focusNpcIds,
            ancestorIds,
          );
          const metricCrises = detectMetricCrises(
            s1Applied.snapshot.metrics,
            storyDay,
            chat.switches.autonomy,
          );
          const autonomousRelationSignals = detectAutonomousRelationSignals(
            s1Applied.snapshot,
            offscreenIds,
          );

          // Turn 0 固定前缀（绝不传入 latestReply 与 userInput）
          const messages: LlmMessage[] = buildStage2Turn0Messages({
            chat,
            snapshot: s1Applied.snapshot,
            storyTime: clampedTime.storyTime,
            storyDay,
            storyOrder,
            timeSpanHours,
            playerName: req.playerName,
            playerPersona: req.playerPersona,
            focusNpcIds: lod.focusNpcIds,
            peripheralNpcIds: lod.peripheralNpcIds,
            hotMemories: hotSearch.hits.map((h) => h.memory),
            worldLore: effectiveWorldLore,
            collisions,
            beliefInflections,
            metricCrises,
            autonomousRelationSignals,
          });
          const tools = buildStage2Tools({ theaterEnabled: chat.switches.backstage_theater });
          const maxTurns = chat.switches.max_turns;
          let theaterUsed = false;
          let committedDelta: WorldDelta | null = null;
          let committedDeltaRaw = '';
          const turn0Preview = truncatePreview(
            messages.map((m) => `[${m.role}]\n${m.content ?? ''}`).join('\n\n---\n\n'),
          );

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
            const resp = await this.getBackstageLlm()({
              messages,
              tools,
              tool_choice: isLast ? 'none' : 'auto',
              cacheKey: `ew:${hashText(req.chatId)}`,
              signal: req.signal,
            });
            const llmMs = Date.now() - tReq;

            if (!resp.tool_calls.length) {
              if (resp.content.trim()) {
                try {
                  const extracted = extractJsonObject(resp.content);
                  const candidate =
                    extracted.commit_world_delta && typeof extracted.commit_world_delta === 'object'
                      ? (extracted.commit_world_delta as Record<string, unknown>)
                      : extracted.arguments && typeof extracted.arguments === 'object'
                        ? (extracted.arguments as Record<string, unknown>)
                        : extracted;
                  if (Object.keys(candidate).length === 0) {
                    throw new Error('空 JSON 对象');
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
                    limit: typeof parsedArgs.limit === 'number' ? parsedArgs.limit : 8,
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
                const lines = res.hits.map(
                  (h) =>
                    `- [${h.memory.kind}/${h.memory.source_type}] (${h.memory.story_time}) ${h.memory.summary}`,
                );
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
                    .map((id) =>
                      s1Applied.snapshot.entities.find(
                        (e) =>
                          e.kind === 'npc' &&
                          e.status === 'active' &&
                          offscreenIdSet.has(e.entity_id) &&
                          (e.entity_id === id || e.name === id),
                      ),
                    )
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
                      (m) => !m.invalidated_rev_id || !ancestorIds.has(m.invalidated_rev_id),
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
                    await this.repo.saveScene(tr.scene);
                    await this.repo.upsertMemories(tr.memories);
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
                  const e = s1Applied.snapshot.entities.find(
                    (x) => x.entity_id === id || x.name === id,
                  );
                  if (!e) return { id, error: '未找到实体' };
                  return {
                    entity_id: e.entity_id,
                    name: e.name,
                    kind: e.kind,
                    status: e.status,
                    doctrine: e.doctrine,
                    leverage: e.leverage,
                    state: e.state,
                    threads: s1Applied.snapshot.threads.filter((t) => t.owner_id === e.entity_id),
                    relations: s1Applied.snapshot.relations.filter(
                      (r) => r.from_id === e.entity_id || r.to_id === e.entity_id,
                    ),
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
          if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');
          if (committedDelta) {
            const applied2 = applyWorldDelta(s1Applied.snapshot, committedDelta, {
              ...applyCtx,
              ancestorRevIds: ancestorIds,
              existingMemories: allMemories,
              allowedOffscreenIds: offscreenIdSet,
            });
            notes.push(...applied2.notes);
            finalRev = {
              ...baseRev,
              stage2_status: 'ok',
              snapshot: applied2.snapshot,
            };
            await this.repo.upsertMemories(applied2.memories);
            if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');
            await this.repo.saveRevision(finalRev, true);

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
            if (
              (cleanNote || committedDelta.focal_highlights.length) &&
              (hasSubstantiveDelta || !cleanNote.includes('无实质变动'))
            ) {
              scene = {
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
                visibility: 'public',
                narrative_markdown: cleanNote,
                created_at: Date.now(),
              };
              await this.repo.saveScene(scene);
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
            await this.repo.saveRevision(finalRev, true);
            trace.degrade_reasons.push('Stage 2 未产出有效 commit_world_delta');
          }
        } catch (s2Err) {
          if (req.signal?.aborted || (s2Err instanceof Error && s2Err.name === 'AbortError')) {
            throw s2Err;
          }
          const msg = s2Err instanceof Error ? s2Err.message : String(s2Err);
          notes.push(`Stage 2 降级（Stage 1 已保底）: ${msg}`);
          trace.degrade_reasons.push(`Stage 2 失败: ${msg}`);
          finalRev = { ...baseRev, stage2_status: 'degraded' };
          await this.repo.saveRevision(finalRev, true);
        }
      }

      if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');
      trace.notes = [...notes];
      trace.degrade_reasons = [...new Set(trace.degrade_reasons)];
      trace.duration_ms = Date.now() - started;
      await this.repo.saveRunTrace(trace);
      await this.onWorldCommitted?.(finalRev, req.chatId);

      this.events.emit('round:committed', {
        chatId: req.chatId,
        revId: finalRev.rev_id,
        floor: finalRev.floor,
        storyTime: finalRev.story_time,
        highlights: finalRev.snapshot.last_round_highlights,
      });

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
        // 若推演期间本聊被清空/重导，严禁把过期轨迹或旧指针写回
        if (this.getChatEpoch(req.chatId) !== runEpoch) return;
        await this.repo.saveRunTrace(trace);
        if (baseRevCommitted) {
          const isAbort =
            Boolean(req.signal?.aborted) || (err instanceof Error && err.name === 'AbortError');
          const latestChat = await this.repo.getChat(req.chatId).catch(() => null);
          if (latestChat && latestChat.head_rev_id === baseRevCommitted.rev_id) {
            if (isAbort) {
              // 中断时将 head_rev_id 退回本轮前指针，保持 IDB 与世界书一致且不触发半成品提交回调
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

  // ── 极简指针回滚与快照操作（全部按 chatId 串行化，防并发覆写） ──
  async rollbackFloorDelete(chatId: string, maxFloor: number): Promise<Revision | null> {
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
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat) return { revision: null, matched: false };
      const revs = await this.repo.listRevisions(chatId);
      const head = chat.head_rev_id ? (revs.find((r) => r.rev_id === chat.head_rev_id) ?? null) : null;
      const headChain = head ? collectAncestorRevIds(revs, head.rev_id) : new Set<string>();
      const sameFloorSwipe = revs
        .filter((r) => r.floor === floor && r.swipe_id === swipeId)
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

  async syncWorldbookForChat(chatId: string): Promise<void> {
    const chat = await this.repo.getChat(chatId);
    if (!chat?.head_rev_id) {
      await this.onWorldCommitted?.(null, chatId);
      return;
    }
    const head = await this.repo.getRevision(chat.head_rev_id);
    await this.onWorldCommitted?.(head, chatId);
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

  /** 玩家按需手动触发「展开这一幕」（不篡改世界热状态） */
  async expandSceneOnDemand(req: {
    chatId: string;
    participantIds: string[];
    location: string;
    premise: string;
    signal?: AbortSignal;
  }): Promise<SceneRecord> {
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
        includePinned: true,
      })
    ).filter((m) => !m.invalidated_rev_id || !anc.has(m.invalidated_rev_id));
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
    await this.repo.saveScene(result.scene);
    return result.scene;
  }

  /** 人物卡片手动微调（头像 / 性别 / 恋爱三态 / 依恋与情感倾向 / 锁定字段 / 休眠已故） */
  async updateEntityPatch(
    chatId: string,
    entityId: string,
    patch: Partial<
      Pick<
        Revision['snapshot']['entities'][number],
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
  ): Promise<Revision | null> {
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat?.head_rev_id) return null;
      const head = await this.repo.getRevision(chat.head_rev_id);
      if (!head) return null;
      const nextEntities = head.snapshot.entities.map((e) => {
        if (e.entity_id !== entityId) return e;
        const merged = { ...e, ...patch };
        if (patch.romance_mode === 'on') merged.romance_enabled = true;
        else if (patch.romance_mode === 'blocked') merged.romance_enabled = false;
        else if (patch.romance_mode === 'auto' && patch.romance_enabled === undefined) {
          merged.romance_enabled = false;
        }
        if (patch.status === 'deceased') {
          merged.deceased_at = patch.deceased_at?.trim() || head.story_time || merged.deceased_at;
          merged.state = { ...merged.state, proactive_reach: null };
        } else if (patch.status === 'active' && e.status === 'deceased') {
          delete merged.deceased_at;
          delete merged.deceased_reason;
        }
        return merged;
      });
      const nextThreads =
        patch.status === 'deceased'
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
      const nextRev: Revision = {
        ...head,
        snapshot: { ...head.snapshot, entities: nextEntities, threads: nextThreads },
      };
      await this.repo.saveRevision(nextRev, false);
      await this.onWorldCommitted?.(nextRev, chatId);
      return nextRev;
    });
  }

  async clearProactiveReach(chatId: string, entityId: string): Promise<Revision | null> {
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat?.head_rev_id) return null;
      const head = await this.repo.getRevision(chat.head_rev_id);
      if (!head) return null;
      const nextEntities = head.snapshot.entities.map((e) =>
        e.entity_id === entityId ? { ...e, state: { ...e.state, proactive_reach: null } } : e,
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

  /** 手动移除当前快照中的单条重要物品、主角技能或未解线索，并立即同步世界书 */
  async removeSnapshotRecord(
    chatId: string,
    kind: 'item' | 'skill' | 'clue',
    recordId: string,
  ): Promise<Revision | null> {
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat?.head_rev_id) return null;
      const head = await this.repo.getRevision(chat.head_rev_id);
      if (!head) return null;
      const snap = { ...head.snapshot };
      if (kind === 'item') {
        snap.items = (snap.items ?? []).filter((x) => x.item_id !== recordId);
      } else if (kind === 'skill') {
        snap.skills = (snap.skills ?? []).filter((x) => x.skill_id !== recordId);
      } else {
        snap.clues = (snap.clues ?? []).filter((x) => x.clue_id !== recordId);
      }
      const nextRev: Revision = { ...head, snapshot: snap };
      await this.repo.saveRevision(nextRev, false);
      await this.onWorldCommitted?.(nextRev, chatId);
      return nextRev;
    });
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

  async toggleDisclosureLock(chatId: string, edgeId: string): Promise<Revision | null> {
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat?.head_rev_id) return null;
      const head = await this.repo.getRevision(chat.head_rev_id);
      if (!head) return null;
      const nextEdges = head.snapshot.disclosure_edges.map((e) =>
        e.edge_id === edgeId ? { ...e, locked: !e.locked } : e,
      );
      const nextRev: Revision = {
        ...head,
        snapshot: { ...head.snapshot, disclosure_edges: nextEdges },
      };
      await this.repo.saveRevision(nextRev, false);
      await this.onWorldCommitted?.(nextRev, chatId);
      return nextRev;
    });
  }
}
