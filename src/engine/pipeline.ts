import { z } from 'zod';
import {
  collectAncestorRevIds,
  isMemoryInvalidatedInBranch,
  resolveRollbackOnDelete,
  type GcResult,
  type WorldRepository,
} from '@/storage/repository';
import {
  Stage1OutputSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  makeId,
  type BootstrapBatchOutput,
  type BootstrapLoreCandidate,
  type BootstrapTemplate,
  type ChatMeta,
  type ChatSwitches,
  type CommSpeed,
  type MemoryRecord,
  type ProtagonistState,
  type ResourceField,
  type RelationEdge,
  type Revision,
  type RumorRecord,
  type RunTrace,
  type SceneRecord,
  type ThreadRecord,
  type TokenUsage,
  type WorldMetric,
} from '@/storage/schema';
import { WorldEventBus } from '@/storage/events';
import { resolveStoryStep } from '@/rules/story-time';
import { findSwipeRevision, floorBoundary, floorContentHash, isCompleteRevision, mergedStripTags, stripReplyTags } from './floors';
export { mergedStripTags, stripReplyTags } from './floors';
import {
  BACKSTAGE_MACRO_ONLY_TRIGGER_HOURS,
  BACKSTAGE_MIN_TRIGGER_HOURS,
  advanceBackstageClock,
  applyStage1Output,
  type applyWorldDelta,
  clampStoryTime,
  replaceContinuations,
  selectResourceFields,
} from '@/rules/world-rules';
import { resolveQueryEntityIds } from '@/memory/retrieval';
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
import { clearRetrieverCaches, prewarmMemoryVectors } from '@/memory/hybrid-retriever';
import { resolveModulePolicy } from '@/rules/plugins';
import type { MemoryRuntimeConfig } from '@/storage/schema';
import { extractJsonObject, type LlmCaller } from './llm-client';
import { buildStage1Messages } from './prompts';
import { planStage2, runStage2 } from './stage2-runner';
import {
  prepareMainAiContext, prepareMainAiContextLocalFallback, type RecallEngine, type WorldbookSyncOptions,
} from './main-recall';
export { buildRecallQueriesFromMessages, type RecallQueryBundle } from './main-recall';
import {
  buildBootstrapResultFromTemplate,
  buildBootstrapTemplate,
  computeBootstrapSourceHash,
  reusableTemplate,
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
  /** 合批时保留末楼原文，用于单独校验楼层变量。 */
  latestFloorRawText?: string;
  isMultiFloorBatch?: boolean;
  batchFromFloor?: number;
  userInput?: string;
  /** 当前玩家角色名，用于关系网与知情传播将其识别为 PLAYER */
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

interface BootstrapRequest {
  chatId: string; title?: string; source: BootstrapSource; reuseTemplate?: boolean; maxBatchChars?: number;
  expectedHeadRevId?: string | null;
  resumeOutputs?: readonly BootstrapBatchOutput[];
  onBatchComplete?: (batchIndex: number, output: BootstrapBatchOutput, totalBatches: number) => void;
  signal?: AbortSignal; onProgress?: (stage: string) => void;
}

export interface WorldEngineOptions {
  readMessageResources?: (chatId: string, floor: number, swipeId: number, hash: string) => ResourceField[];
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
    options?: WorldbookSyncOptions,
  ) => Promise<void> | void;
  rng?: () => number;
  fetchFn?: typeof fetch;
}

const EMPTY_USAGE: TokenUsage = { prompt: 0, completion: 0, cached: 0 };

/** 台账只取本轮结算后确实改变的记录；若有提案被拒，降级为纯已生效变更台账防把被拒动作写回历史。 */
function settledScene(base: Revision, result: ReturnType<typeof applyWorldDelta>): SceneRecord | null {
  const prev = base.snapshot, next = result.snapshot;
  const origHighlights = [...next.last_round_highlights];
  next.last_round_highlights = [];
  if (!result.roundNote) return null;
  const lines = new Set<string>(), participants = new Set<string>();
  const names = new Map(next.entities.map(e => [e.entity_id, e.name]));
  const name = (id?: string | null) => id === 'PLAYER' ? '主角' : id && names.get(id);
  function add(text: string, ...ids: (string | null | undefined)[]) {
    if (!text) return;
    lines.add(text);
    for (const id of ids) if (id && names.has(id)) participants.add(id);
  }
  function changed<T>(before: T[], after: T[], key: (item: T) => string, record: (item: T, old?: T) => void) {
    const prior = new Map(before.map(item => [key(item), item]));
    for (const item of after) {
      const old = prior.get(key(item));
      if (JSON.stringify(item) !== JSON.stringify(old)) record(item, old);
    }
  }
  changed(prev.entities, next.entities, e => e.entity_id, (e, old) => {
    const state = e.state, was = old?.state;
    const parts: string[] = [];
    const fields = {
      doing: '动向', next_intent: '打算', location_detail: '位置', mood_state: '情绪', current_goal: '目标',
      inner_burden: '顾虑', resources: '筹码', secret_scheme: '计划', anomaly_trace: '迹象', afterglow_note: '余波',
    } as const;
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
      if (state[key] !== was?.[key]) parts.push(fields[key] + '：' + (state[key] || '已清除'));
    }
    if (state.location_region_id !== was?.location_region_id) parts.push('地区：' + (name(state.location_region_id) || '未定'));
    if (state.proactive_reach?.message !== was?.proactive_reach?.message) parts.push(state.proactive_reach ? '已发来信' : '来信已清除');
    if (state.last_voice_snippet !== was?.last_voice_snippet) parts.push('心声已更新');
    if (e.visibility !== old?.visibility) parts.push('身份已公开');
    for (const key of ['situation', 'doctrine', 'leverage', 'faction_goal', 'territory', 'leader_name', 'controller', 'external_relations'] as const) {
      if (e[key] && e[key] !== old?.[key]) parts.push(e[key]);
    }
    if (JSON.stringify(e.scars) !== JSON.stringify(old?.scars)) parts.push('新增经历留痕');
    if (parts.length) add(e.name + ' → ' + parts.join('；'), e.entity_id);
  });
  changed(prev.threads, next.threads, t => t.thread_id, (t, old) => {
    const progress = t.clock_steps ? `（${t.clock_progress ?? 0}/${t.clock_steps}）` : '';
    const verb = t.status === 'completed' ? '完成' : t.status === 'cancelled' ? '取消' : old ? '更新' : '新增';
    add(`${name(t.owner_id) || '世界'} → ${verb}「${t.title}」${progress}：${t.result || t.content}`, t.owner_id);
  });
  changed(prev.metrics, next.metrics, m => m.metric_id, m => add(`${m.name} → ${m.value}/100`, m.faction_id));
  changed(prev.rumors, next.rumors, r => r.rumor_id, r => add('风声更新 → ' + (r.mutated_text || r.core_fact), ...r.channels));
  changed(prev.disclosure_edges, next.disclosure_edges, d => d.edge_id, d =>
    add(`${name(d.subject_id)} → ${d.relation}${name(d.object_id)}（${d.reveal_order <= base.story_order ? '已揭晓' : '未揭晓'}）`, d.subject_id, d.object_id));
  changed(prev.relations, next.relations, r => JSON.stringify([r.from_id, r.to_id]), (r, old) => {
    const summary = (x?: RelationEdge) => [x?.relation_type, x?.summary, x?.impression, x?.trust_value, x?.modifiers, x?.emotion_state, x?.formal_title];
    if (JSON.stringify(summary(r)) !== JSON.stringify(summary(old)))
      add(`${name(r.from_id)}对${name(r.to_id)} → 关系更新${r.summary ? '：' + r.summary : ''}`, r.from_id, r.to_id);
  });
  changed(prev.clues, next.clues, c => c.clue_id, c => add('线索更新 → ' + c.title));
  for (const c of prev.clues) if (!next.clues.some(n => n.clue_id === c.clue_id)) add('线索结案 → ' + c.title);
  for (const m of result.memories) {
    if (m.created_rev_id === base.rev_id) add(m.kind === 'reflection' ? '反思已记录 → ' + m.owner_ids.map(name).join('、') : m.summary, ...m.owner_ids);
  }
  const facts = [...lines];
  if (!facts.length) return null;
  // 规则附有裁决说明时，台账只使用实际落地的变化，不解析说明文字。
  const useSettledFacts = result.notes.length > 0;
  next.last_round_highlights = useSettledFacts ? facts.slice(0, origHighlights.length) : origHighlights;
  const markdown = useSettledFacts ? facts.join('\n') : result.roundNote;
  const summary = useSettledFacts ? facts[0] : (origHighlights[0] ?? result.roundNote);
  return {
    scene_id: makeId('scn'), chat_id: base.chat_id, rev_id: base.rev_id, kind: 'round_note',
    title: `第 ${base.floor} 楼 · ${base.story_time || '幕后纪要'}`, summary,
    focal_highlights: next.last_round_highlights, participant_ids: [...participants], location_region_id: null,
    visibility: 'secret', narrative_markdown: markdown, created_at: Date.now(),
  };
}

export class WorldEngine {
  readonly repo: WorldRepository;
  readonly events: WorldEventBus;
  private llm: LlmCaller;
  private backstageLlm?: LlmCaller;
  private modelName = '';
  private stage2ModelName = '';
  private memoryConfig?: MemoryRuntimeConfig;
  private defaultChatSwitches?: Partial<ChatSwitches>;
  private onWorldCommitted?: WorldEngineOptions['onWorldCommitted'];
  private rng: () => number;
  private fetchFn?: typeof fetch;
  private readonly readMessageResources?: WorldEngineOptions['readMessageResources'];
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
        this.events.emit('world:mutated', { chatId });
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
    this.readMessageResources = opts.readMessageResources;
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

  setMemoryConfig(cfg?: MemoryRuntimeConfig): void {
    this.memoryConfig = cfg;
  }

  setDefaultChatSwitches(defaults?: Partial<ChatSwitches>): void {
    this.defaultChatSwitches = defaults;
  }

  async ensureChat(chatId: string, title?: string) {
    const existing = await this.repo.getChat(chatId);
    if (existing) return existing;
    const fresh = createDefaultChatMeta(chatId, title, this.defaultChatSwitches);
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
  async getBootstrapTemplate(charKey: string): Promise<BootstrapTemplate | null> {
    return this.repo.getBootstrapTemplate(charKey);
  }

  /** 若当前聊天已有第 0 楼根快照但该角色卡尚未建模板，顺手收录一份，让旧存档角色卡也能立刻秒复用。 */
  async seedBootstrapTemplateFromChat(chatId: string, charKey: string, charName?: string): Promise<BootstrapTemplate | null> {
    const key = charKey.trim();
    if (!key) return null;
    const existing = await this.repo.getBootstrapTemplate(key);
    if (existing) return existing;
    const [chat, headers] = await Promise.all([this.repo.getChat(chatId), this.repo.listRevisionHeaders(chatId)]);
    const anc = chat?.head_rev_id ? collectAncestorRevIds(headers, chat.head_rev_id) : null;
    const revHeaders = [...headers].reverse();
    const rootHeader = chat?.bootstrapped_at
      ? revHeaders.find((h) => h.floor === 0 && !h.parent_rev_id && (!anc || anc.has(h.rev_id)))
        ?? revHeaders.find((h) => h.floor === 0 && !h.parent_rev_id)
      : undefined;
    const rootRev = rootHeader ? await this.repo.getRevision(rootHeader.rev_id) : null;
    if (!chat || !rootRev) return null;
    const tpl = buildBootstrapTemplate(key, charName?.trim() || chat.title || key, '', {
      worldBaseline: chat.world_baseline, commSpeed: chat.comm_speed, storyTime: rootRev.story_time,
      storyDay: rootRev.story_day, playerRegionId: rootRev.player_region_id, snapshot: rootRev.snapshot,
    }, rootRev.created_at || chat.bootstrapped_at || Date.now());
    await this.repo.saveBootstrapTemplate(tpl);
    return tpl;
  }

  /** 世界冷启动（纳入 chatRunQueues 串行队列，防手动冷启动与自动推演并发覆盖） */
  async bootstrapWorld(req: BootstrapRequest) {
    const epoch = this.getChatEpoch(req.chatId);
    const expectedHeadRevId = req.expectedHeadRevId === undefined
      ? (await this.repo.getChat(req.chatId))?.head_rev_id ?? null : req.expectedHeadRevId;
    return this.enqueueChatRun(req.chatId, () => this.bootstrapWorldImpl({ ...req, expectedHeadRevId }, epoch));
  }

  private async bootstrapWorldImpl(req: BootstrapRequest, bootEpoch: number, openingSwipeId = 0):
    Promise<{ revision: Revision; result: BootstrapResult; reused: boolean; trace: RunTrace }> {
    const expectedHeadRevId = req.expectedHeadRevId ?? null;
    const checkHead = (head: string | null = expectedHeadRevId) => {
      if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== bootEpoch || head !== expectedHeadRevId) {
        throw new DOMException('建档已中断或聊天进度已变化', 'AbortError');
      }
    };
    checkHead();
    const started = Date.now();
    const { signal: runSignal, cleanup: cleanupSignal } = this.createRunSignal(req.chatId, req.signal);
    try {
    const chat = await this.ensureChat(req.chatId, req.title ?? req.source.charName);
    checkHead(chat.head_rev_id);
    const cleanOpening = stripReplyTags(req.source.openingText, mergedStripTags(chat.switches.strip_tags));
    const effectiveSource: BootstrapSource = { ...req.source, openingText: cleanOpening || req.source.openingText };
    const charKey = (req.source.charKey || req.source.charName || '').trim();
    const sourceHash = computeBootstrapSourceHash(effectiveSource, Boolean(chat.switches.skills));
    const tpl = req.reuseTemplate && charKey ? await this.repo.getBootstrapTemplate(charKey) : null;
    const existingTpl = tpl && reusableTemplate(tpl, sourceHash, effectiveSource, Boolean(chat.switches.skills)) ? tpl : null;
    const reused = Boolean(existingTpl);
    const result = existingTpl
      ? buildBootstrapResultFromTemplate(existingTpl, sourceHash, req.source.charName)
      : await runWorldBootstrap(this.llm, effectiveSource, {
          maxBatchChars: req.maxBatchChars, cacheKey: `ew:${hashText(req.chatId)}`, skillsEnabled: Boolean(chat.switches.skills),
          resumeOutputs: req.resumeOutputs, onBatchComplete: req.onBatchComplete, signal: runSignal, onProgress: req.onProgress,
        });
    const revId = makeId('rev');
    const rev: Revision = {
      rev_id: revId,
      chat_id: req.chatId,
      floor: 0,
      swipe_id: openingSwipeId,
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

    const trace = await this.enqueueChatMutation(req.chatId, async () => {
      const latestChat = await this.repo.getChat(req.chatId);
      if (!latestChat) throw new DOMException('聊天已删除', 'AbortError');
      checkHead(latestChat.head_rev_id);
      await this.repo.commitRound({ revision: rev, expectedHeadRevId, advanceHead: true, memories: [] });
      if (expectedHeadRevId !== null) {
        this.events.emit('branch:changed', { chatId: req.chatId, revId, reason: 'reset' });
      }
      latestChat.world_baseline = result.worldBaseline;
      if (!latestChat.comm_speed && result.commSpeed) latestChat.comm_speed = result.commSpeed;
      latestChat.bootstrapped_at = Date.now();
      latestChat.cleared_after_floor = null;
      latestChat.head_rev_id = revId;
      latestChat.updated_at = Date.now();
      await this.repo.saveChat(latestChat);
      if (!reused && charKey) {
        await this.repo.saveBootstrapTemplate(buildBootstrapTemplate(charKey, req.source.charName, sourceHash, result));
      }
      const record: RunTrace = {
        run_id: makeId('run'),
        chat_id: req.chatId,
        rev_id: revId,
        floor: 0,
        swipe_id: openingSwipeId,
        ...(this.modelName ? { model: this.modelName } : {}),
        created_at: Date.now(),
        duration_ms: Date.now() - started,
        stage1_usage: result.usage,
        stage2_turns: [],
        memory_mode: 'fallback_local',
        degrade_reasons: [],
        notes: result.notes,
      };
      await this.repo.saveRunTrace(record);
      await this.onWorldCommitted?.(rev, req.chatId);
      return record;
    });

    this.events.emit('world:bootstrapped', {
      chatId: req.chatId,
      revId,
      entityCount: result.snapshot.entities.length,
    });
    return { revision: rev, result, reused, trace };
    } finally {
      cleanupSignal();
    }
  }

  private get recallDependencies() {
    return { repo: this.repo, memoryConfig: this.memoryConfig, fetchFn: this.fetchFn };
  }

  prepareMainAiContext(...args: Parameters<RecallEngine['prepareMainAiContext']>) {
    return prepareMainAiContext(this.recallDependencies, ...args);
  }

  prepareMainAiContextLocalFallback(...args: Parameters<RecallEngine['prepareMainAiContextLocalFallback']>) {
    return prepareMainAiContextLocalFallback(this.recallDependencies, ...args);
  }

  async shouldAutoRun(req: {
    chatId: string;
    floor: number;
    swipeId: number;
    text: string;
    contentHash?: string;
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
      if (existing && isCompleteRevision(existing) && existing.floor_content_hash === (req.contentHash ?? hashText(req.text))) {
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
    const queuedEpoch = this.getChatEpoch(req.chatId);
    return this.enqueueChatRun(req.chatId, () => this.runRoundImpl(req, queuedEpoch));
  }
  private async runRoundImpl(req: RunRoundRequest, runEpoch: number): Promise<RunRoundResult> {
    if (this.getChatEpoch(req.chatId) !== runEpoch) throw new DOMException('排队期间聊天已重置或回滚', 'AbortError');
    const started = Date.now();
    const { signal: runSignal, cleanup: cleanupSignal } = this.createRunSignal(req.chatId, req.signal);
    const notes: string[] = [];
    let baseRevCommitted: Revision | null = null;
    let committedStage1MemoryIds: string[] = [];
    try {
    let chat = await this.ensureChat(req.chatId);
    if (!chat.head_rev_id && !chat.bootstrapped_at && req.bootstrapSource) {
      const changedPlayer = req.playerName !== undefined && req.playerName.trim() !== req.bootstrapSource.playerName?.trim();
      const opening = req.latestFloorRawText ?? req.latestReply;
      const src = { ...req.bootstrapSource,
        playerName: req.playerName ?? req.bootstrapSource.playerName,
        playerPersona: req.playerPersona ?? (changedPlayer ? undefined : req.bootstrapSource.playerPersona),
        openingText: req.floor === 0 && opening.trim() ? opening : req.bootstrapSource.openingText,
      };
      if (src.entries.length || src.description.trim() || src.scenario.trim() || src.openingText.trim()) {
        const boot = await this.bootstrapWorldImpl({
          chatId: req.chatId,
          title: chat.title,
          source: src,
          reuseTemplate: true,
          maxBatchChars: req.bootstrapMaxBatchChars,
          signal: runSignal,
          onProgress: req.onProgress,
        }, runEpoch, req.floor === 0 ? req.swipeId : 0);
        if (req.floor === 0) return { revision: boot.revision, scene: null, notes: boot.result.notes, trace: boot.trace };
        notes.push(...boot.result.notes);
        chat = (await this.repo.getChat(req.chatId)) ?? chat;
      }
    }

    const allHeaders = await this.repo.listRevisionHeaders(req.chatId);
    const prevHeader =
      (chat.head_rev_id ? allHeaders.find((r) => r.rev_id === chat.head_rev_id) : undefined) ??
      null;

    // 平行 swipe 时挂回上一楼祖先，否则挂当前 head
    const { parent: parentHeader } = floorBoundary(allHeaders, chat, req.floor);
    const prevRev = prevHeader ? await this.repo.getRevision(prevHeader.rev_id) : null;
    // 第 0 楼就是建档结果，不能再从第 -1 楼的空快照重算。
    if (req.floor === 0 && prevRev) {
      if (prevRev.floor !== 0) throw new Error('已有后续剧情，不能用开场白覆盖');
      return { revision: prevRev, scene: null, notes, trace: {
        run_id: makeId('run'), chat_id: req.chatId, rev_id: prevRev.rev_id, floor: 0, swipe_id: prevRev.swipe_id,
        created_at: started, duration_ms: Date.now() - started, stage1_usage: { ...EMPTY_USAGE },
        stage2_turns: [], memory_mode: 'fallback_local', degrade_reasons: [], notes,
      } };
    }
    const parentRev =
      parentHeader && parentHeader.rev_id === prevRev?.rev_id
        ? prevRev
        : parentHeader
          ? await this.repo.getRevision(parentHeader.rev_id)
          : null;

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
      const baseSnapshot = this.withRefreshedResources(parentRev)?.snapshot ?? createEmptySnapshot();
      const stage1Messages = buildStage1Messages({
        chat,
        baseSnapshot,
        priorMemories: existingVisibleMemories.filter(m => m.visibility !== 'secret' &&
          m.kind !== 'reflection' && !isMemoryInvalidatedInBranch(m, parentAncestors)),
        previousStoryTime: parentRev?.story_time ?? '',
        previousStoryDay: parentRev?.story_day ?? null,
        latestReply: cleanedReply,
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
          request: stage1Messages.map((m) => `[${m.role}]\n${m.content ?? ''}`).join('\n\n---\n\n'),
          response: s1Resp.content,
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
      const timeSpanHours = s1Parsed.time_span_hours ?? null;
      const { storyDay, calendarShift, dayAdvanced } = resolveStoryStep({
        storyTime: clampedTime.storyTime,
        prevStoryTime: parentRev?.story_time,
        prevStoryDay: parentRev?.story_day ?? null,
        daysElapsed: s1Parsed.days_elapsed,
        timeSpanHours,
      });

      // MVU 在正文生成后落入楼层变量。现场提取结束再读，补录合批也只认末楼原文。
      const contentHash = floorContentHash(req);
      const [floorHash] = contentHash.split(':');
      const policy = resolveModulePolicy(chat.switches, baseSnapshot, { storyDay });
      const applyCtx = {
        resourceFields: baseSnapshot.protagonist?.resource_fields
          ? this.readMessageResources?.(req.chatId, req.floor, req.swipeId, floorHash) : undefined,
        chatId: req.chatId,
        revId,
        floor: req.floor,
        storyTime: clampedTime.storyTime,
        storyDay,
        storyOrder,
        stanceEnabled: policy.stanceEnabled,
        factionTurnEnabled: policy.factionDelegationEnabled,
        physiologyEnabled: policy.physiologyEnabled,
        skillsEnabled: policy.skillsEnabled,
        romanceAuto: policy.romanceAuto,
        romanceTargetGender: chat.switches.romance_target_gender,
        playerName: req.playerName,
        ancestorRevIds: parentAncestors,
        existingMemories: existingVisibleMemories,
        rng: this.rng,
      };
      const s1Applied = applyStage1Output(baseSnapshot, s1Parsed, {
        ...applyCtx, calendarShift, dialogueSources: [cleanedUserInput, cleanedReply],
      });
      notes.push(...s1Applied.notes);
      if (req.signal?.aborted) throw new DOMException('已中断', 'AbortError');

      chat = (await this.repo.getChat(req.chatId)) ?? chat;
      const backstageEnabled = chat.switches.backstage_enabled !== false;
      const plan = planStage2(chat, s1Applied.snapshot, s1Parsed, s1Applied.missedThreadIds, applyCtx);
      const { lod, offscreenIds, activeNonPromiseThreads, metricCrises } = plan;
      const hasUrgentThread = activeNonPromiseThreads.some(
        (t) => t.status === 'converging' || (t.clock_steps != null && (t.clock_progress ?? 0) >= t.clock_steps) ||
          (t.due_day !== null && storyDay !== null && t.due_day <= storyDay),
      );
      const hasMacroWork = lod.peripheralFactionIds.length > 0 || activeNonPromiseThreads.length > 0 || metricCrises.length > 0;
      const isOpeningFloor = req.floor <= 0;
      const hasBackstageTargets = backstageEnabled && !isOpeningFloor && (offscreenIds.length > 0 || hasMacroWork);
      const stage2MinTriggerHours =
        offscreenIds.length > 0 ? BACKSTAGE_MIN_TRIGGER_HOURS : BACKSTAGE_MACRO_ONLY_TRIGGER_HOURS;
      const clockStep = advanceBackstageClock({
        prevClock: s1Applied.snapshot.backstage_clock,
        prevStoryTime: parentRev?.story_time, storyTime: clampedTime.storyTime,
        dayAdvanced,
        timeSpanHours,
        prevStoryDay: parentRev?.story_day ?? null,
        storyDay,
        hasUrgentEvent: metricCrises.length > 0 || hasUrgentThread || lod.missedPromises.length > 0,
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
        floor_content_hash: contentHash,
        player_region_id: s1Applied.playerRegionId ?? parentRev?.player_region_id ?? null,
        stage1_ok: true,
        // 幕后尚未提交时禁止作为已完成的回复复用，成功或明确降级后再开放。
        stage2_status: hasBackstageTargets && clockStep.shouldRunStage2 ? 'failed' : 'skipped',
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
          expectedHeadRevId: prevHeader?.rev_id ?? null,
          advanceHead: true,
          memories: s1Applied.memories,
        });
        committedStage1MemoryIds = s1Applied.memories
          .filter((m) => m.created_rev_id === revId)
          .map((m) => m.memory_id);
        baseRevCommitted = baseRev;
        if (prevHeader && prevHeader.rev_id !== baseRev.parent_rev_id) {
          this.events.emit('branch:changed', { chatId: req.chatId, revId, reason: 'swipe' });
        }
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

      // 同楼手改是现场版本的后继。无论幕后是否运行，最终交付都以该后继为准。
      const keepManualEdit = async (headId: string | null | undefined) => {
        if (headId === finalRev.rev_id) return false;
        const edited = headId && await this.repo.getRevision(headId);
        if (!edited || edited.floor !== baseRev.floor ||
            !collectAncestorRevIds(await this.repo.listRevisionHeaders(req.chatId), headId).has(revId)) {
          throw new DOMException('已中断', 'AbortError');
        }
        finalRev = edited;
        notes.push('推演期间已手动修改当前楼，保留手改');
        return true;
      };
      if (backstageEnabled && baseRev.stage2_status === 'failed') {
        await this.chatLocks.get(req.chatId);
        chat = (await this.repo.getChat(req.chatId)) ?? chat;
        if (!chat.switches.backstage_enabled) {
          await this.enqueueChatMutation(req.chatId, async () => {
            runSignal.throwIfAborted();
            if (await keepManualEdit((await this.repo.getChat(req.chatId))?.head_rev_id)) return;
            finalRev = { ...baseRev, stage2_status: 'skipped', snapshot: {
              ...baseRev.snapshot, backstage_clock: { pending_hours: 0, rhythm_hours: 0 },
            } };
            await this.repo.commitRound({ revision: finalRev, expectedHeadRevId: revId, memories: [] });
          });
        }
      }
      if (!chat.switches.backstage_enabled) {
        notes.push('已关闭幕后推演，仅保留现场记录与记忆召回，跳过 Stage 2');
      } else if (isOpeningFloor) {
        notes.push('开场白建档仅提取现场事实，跳过 Stage 2 幕后推演');
      } else if (!hasBackstageTargets) {
        notes.push('无纯幕后活跃角色或活跃暗线，跳过 Stage 2');
      } else if (!clockStep.shouldRunStage2) {
        const elapsedMin = Math.round(clockStep.pendingHours * 60);
        notes.push(
          offscreenIds.length === 0
            ? `无离场活跃人物，宏观暗线累计仅流逝 ${elapsedMin} 分钟（纯宏观满 ${stage2MinTriggerHours} 小时或跨日才推演），已暂存时间并跳过 Stage 2`
            : `幕后累计仅流逝 ${elapsedMin} 分钟（未满 30 分钟且无急件），已暂存时间并跳过 Stage 2`,
        );
      } else if (!await keepManualEdit(chat.head_rev_id)) {
        const commitStage2 = (next: Revision, memories?: MemoryRecord[], note: SceneRecord | null = null) =>
          this.enqueueChatMutation(req.chatId, async () => {
            const latestChat = await this.repo.getChat(req.chatId);
            if (runSignal.aborted || this.getChatEpoch(req.chatId) !== runEpoch || !latestChat?.head_rev_id) {
              throw new DOMException('已中断', 'AbortError');
            }
            if (await keepManualEdit(latestChat.head_rev_id)) return false;
            await this.repo.commitRound({ revision: next, expectedHeadRevId: revId, memories: memories ?? [], scene: note });
            committedStage2Memories = memories ?? [];
            scene = note;
            finalRev = next;
            return true;
          });
        try {
          const ancestorIds = collectAncestorRevIds([...allHeaders, baseRev], revId);
          const applied2 = await runStage2({
            repo: this.repo, llm: this.backstageLlm ?? this.llm, model: this.stage2ModelName || this.modelName,
            memoryConfig: this.memoryConfig, fetchFn: this.fetchFn, signal: runSignal, onProgress: req.onProgress,
            chat, ctx: applyCtx, plan, baseRev, parentRev, ancestorIds, clockStep, timeSpanHours,
            playerPersona: req.playerPersona, worldLore: effectiveWorldLore, trace, notes,
          });
          if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) {
            throw new DOMException('已中断', 'AbortError');
          }
          if (applied2) {
            const candidateScene = settledScene(baseRev, applied2);

            const committed = await commitStage2(
              { ...baseRev, stage2_status: 'ok', snapshot: applied2.snapshot }, applied2.memories, candidateScene,
            );
            if (committed) {
              notes.push(...applied2.notes);
              for (const edge of applied2.revealedEdges) {
                this.events.emit('secret:revealed', {
                  chatId: req.chatId, revId, edgeId: edge.edge_id, subject: edge.subject_id, object: edge.object_id,
                });
              }
            }
          } else {
            trace.degrade_reasons.push('Stage 2 未产出有效 commit_world_delta');
            await commitStage2({ ...baseRev, stage2_status: 'degraded' });
          }
        } catch (s2Err) {
          // 仅凭 req.signal?.aborted 或代际变更判定为用户中断；LLM 超时等错误走 Stage 2 降级保底 Stage 1
          if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) {
            throw s2Err;
          }
          const msg = s2Err instanceof Error ? s2Err.message : String(s2Err);
          notes.push(`Stage 2 降级（Stage 1 已保底）: ${msg}`);
          trace.degrade_reasons.push(`Stage 2 失败: ${msg}`);
          await commitStage2({ ...baseRev, stage2_status: 'degraded' });
        }
      }

      if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) {
        throw new DOMException('已中断', 'AbortError');
      }
      trace.degrade_reasons = [...new Set(trace.degrade_reasons)];
      trace.duration_ms = Date.now() - started;
      let finalized = false;
      await this.enqueueChatMutation(req.chatId, async () => {
        if (req.signal?.aborted || this.getChatEpoch(req.chatId) !== runEpoch) return;
        const latestChat = await this.repo.getChat(req.chatId);
        await keepManualEdit(latestChat?.head_rev_id);
        trace.notes = [...notes];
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
              await this.moveHead(latestChat, prevRev, 'rollback');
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
  private async moveHead(chat: ChatMeta, target: Revision | null, reason: 'rollback' | 'swipe' | 'checkout') {
    const previousHeadRevId = chat.head_rev_id;
    chat.head_rev_id = target?.rev_id ?? null;
    chat.updated_at = Date.now();
    await this.repo.saveChat(chat);
    if (previousHeadRevId !== chat.head_rev_id) {
      this.events.emit('branch:changed', { chatId: chat.chat_id, revId: chat.head_rev_id, reason });
    }
    await this.onWorldCommitted?.(target, chat.chat_id);
    return target;
  }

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
      return this.moveHead(chat, target, 'rollback');
    });
  }
  async switchSwipe(
    chatId: string,
    floor: number,
    swipeId: number,
    content?: Parameters<typeof findSwipeRevision>[4],
  ): Promise<{ revision: Revision | null; matched: boolean }> {
    this.bumpChatEpoch(chatId);
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat) return { revision: null, matched: false };
      const headers = await this.repo.listRevisionHeaders(chatId);
      const headHeader = chat.head_rev_id
        ? (headers.find((r) => r.rev_id === chat.head_rev_id) ?? null)
        : null;
      // 只有前情一致的同楼回复才可复用，正文相同也不能跨分支。
      const boundary = floorBoundary(headers, chat, floor);
      const targetHeader = findSwipeRevision(headers, boundary, floor, swipeId, content);
      // 切到了尚未推演的新 swipe：若当前 head 覆盖了该楼层，回退到上一楼祖先
      if (targetHeader || (headHeader && headHeader.floor >= floor)) {
        const next = targetHeader ?? boundary.parent;
        const revision = next ? await this.repo.getRevision(next.rev_id) : null;
        await this.moveHead(chat, revision, 'swipe');
        return { revision, matched: Boolean(targetHeader && revision) };
      }
      const head = headHeader ? await this.repo.getRevision(headHeader.rev_id) : null;
      return { revision: head, matched: false };
    });
  }

  async checkoutRevision(chatId: string, revId: string): Promise<Revision | null> {
    this.bumpChatEpoch(chatId);
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat) return null;
      const target = await this.repo.getRevision(revId);
      if (!target || target.chat_id !== chatId) return null;
      return this.moveHead(chat, target, 'checkout');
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
      this.events.emit('branch:changed', { chatId, revId: null, reason: 'reset' });
      await this.onWorldCommitted?.(null, chatId);
    });
  }

  private messageResources(rev: Revision): ResourceField[] {
    const [floorHash] = rev.floor_content_hash.split(':');
    return this.readMessageResources?.(rev.chat_id, rev.floor, rev.swipe_id, floorHash) ?? [];
  }

  /** 主 AI 和现场书记员都按各自的基准回复补读迟到的变量，不改写历史快照。 */
  private withRefreshedResources(rev: Revision | null): Revision | null {
    const p = rev?.snapshot.protagonist;
    if (!rev || !p?.resource_fields) return rev;
    const resource_fields = selectResourceFields(p.resource_fields, this.messageResources(rev));
    return { ...rev, snapshot: { ...rev.snapshot, protagonist: { ...p, resource_fields } } };
  }

  async syncWorldbookForChat(
    chatId: string,
    options?: WorldbookSyncOptions,
  ): Promise<void> {
    const chat = await this.repo.getChat(chatId);
    const head = chat?.head_rev_id ? await this.repo.getRevision(chat.head_rev_id) : null;
    await this.onWorldCommitted?.(options?.runRecall ? this.withRefreshedResources(head) : head, chatId, options);
  }

  /** 内部统一原子修改当前 head 快照并同步投影（消除各手改接口的样板重复） */
  private async mutateHeadRevision(
    chatId: string,
    mutate: (head: Revision) => Revision | null | Promise<Revision | null>,
    expectedRevId?: string,
  ): Promise<Revision | null> {
    return this.enqueueChatMutation(chatId, async () => {
      const chat = await this.repo.getChat(chatId);
      if (!chat?.head_rev_id || (expectedRevId !== undefined && chat.head_rev_id !== expectedRevId)) return null;
      const head = await this.repo.getRevision(chat.head_rev_id);
      if (!head) return null;
      // 操作需要原父版本（撤销）及新版本编号（关系历史），完成后再接到当前版本之后。
      const changed = await mutate({ ...head, rev_id: makeId('rev') });
      if (!changed) return null;
      const nextRev: Revision = { ...changed, parent_rev_id: head.rev_id,
        created_at: Math.max(Date.now(), head.created_at + 1),
        stage2_status: head.stage2_status === 'failed' ? 'skipped' : head.stage2_status };
      const [scene] = await this.repo.listScenes(chatId, head.rev_id, 1);
      await this.repo.commitRound({
        revision: nextRev, expectedHeadRevId: head.rev_id, advanceHead: true, memories: [],
        scene: scene ? { ...scene, rev_id: nextRev.rev_id, scene_id: makeId('scn') } : null,
      });
      this.events.emit('branch:changed', { chatId, revId: nextRev.rev_id, reason: 'manual_edit' });
      await this.onWorldCommitted?.(nextRev, chatId);
      return nextRev;
    });
  }

  async undoEntityInHead(chatId: string, entityId: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, async (head) => {
      if (!head.parent_rev_id) return null;
      const parent = await this.repo.getRevision(head.parent_rev_id);
      const prevEntity = parent?.snapshot.entities.find((e) => e.entity_id === entityId);
      if (!prevEntity) return null;
      const nextEntities = head.snapshot.entities.map((e) =>
        e.entity_id === entityId ? structuredClone(prevEntity) : e,
      );
      return {
        ...head,
        snapshot: { ...head.snapshot, entities: nextEntities },
      };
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
    expectedRevId?: string,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => {
      const checkFields = 'resource_fields' in patch && (patch.resource_fields?.length || head.snapshot.protagonist?.resource_fields);
      return applyManualProtagonistPatch(head, patch, checkFields ? this.messageResources(head) : []);
    }, expectedRevId);
  }

  async updateContinuationPoints(chatId: string, points: string[], expectedRevId?: string): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, (head) => ({
      ...head,
      snapshot: {
        ...head.snapshot,
        ...replaceContinuations(head.snapshot, points),
      },
    }), expectedRevId);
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
    expectedRevId?: string,
  ): Promise<Revision | null> {
    return this.mutateHeadRevision(chatId, head => applyManualSnapshotUpsert(head, kind, record), expectedRevId);
  }

  /** 手动移除当前快照中的单条重要物品、主角技能或未解线索，并立即同步世界书 */
  async removeSnapshotRecord(
    chatId: string,
    kind: 'item' | 'skill' | 'clue',
    recordId: string,
    expectedRevId?: string,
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
    }, expectedRevId);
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
        | 'due_day'
        | 'due_minute'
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
      // 文字命中只作检索关联，不能赋予知情权。
      const matchedEntities = resolveQueryEntityIds(
        explicitOwners,
        `${summary} ${fullText ?? ''} ${keyDialogue ?? ''}`,
        head.snapshot.entities,
      );
      const ownerIds = explicitOwners;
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
