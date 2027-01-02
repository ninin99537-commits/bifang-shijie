import { collectAncestorRevIds, type WorldRepository } from '@/storage/repository';
import type { WorldEventBus } from '@/storage/events';
import {
  DEFAULT_DECISIONS_MIN_SCORE, EXTRA_RECALL_LIMIT, isNarrativeRecord, type CommSpeed,
  type GlobalSettings, type MemoryMode, type MemoryRecord, type MemoryRuntimeConfig, type Revision,
} from '@/storage/schema';
import { publicAccess, publicKnowledge } from '@/storage/visibility';
import { publicThreadResultSource } from '@/rules/world-rules';
import { filterVisibleMemories, searchMemoriesL1 } from '@/memory/retrieval';
import {
  decisionsReady, searchMemoriesHybrid, selectSemanticGreenlightEntries, type SemanticGreenlightHit,
} from '@/memory/hybrid-retriever';
import { resolveRecallTimeouts } from '@/memory/llm-reranker';
import { partitionSnapshotRecall, type SnapshotRecall } from '@/projection/snapshot-recall';
import {
  CHRONICLE_INDEX_LIMIT, collectUnmatchedGreenlightCandidates, projectWorldbookEntries,
  type WorldbookOptions, type WorldbookEntrySpec,
} from '@/projection/worldbook';

interface RecallDependencies {
  repo: WorldRepository;
  memoryConfig?: MemoryRuntimeConfig;
  fetchFn?: typeof fetch;
}

interface RecallWindow { skipRecentChronicles?: number; visibleFromFloor?: number }
export type WorldbookSyncOptions = RecallWindow & { runRecall?: boolean };

export interface RecallQueryBundle {
  /** 专供 L1 本地四路检索与 L2 单向量 Embedding 使用的聚焦完整消息（绝不截断半句） */
  focusedQuery: string;
  /** 专供 L3 Decisions 与绿灯语义补亮使用的连续 4 条完整分段语境（绝不截断半句） */
  fullContextQuery: string;
  /** 专供绿灯关键词扫描使用的完整连续文本（绝不截断半句） */
  scanText: string;
}

/** 本地与向量检索只用最新一条完整消息。语义判断和世界书激活另读最近四条。 */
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
  const focusedQuery = latest.text;
  const scanText = clean.map((m) => m.text).join('\n');

  const formatLabeled = (m: { isUser: boolean; text: string }) =>
    `${m.isUser ? '【玩家】' : '【正文】'}\n${m.text}`;
  const fullContextQuery =
    clean.length === 1
      ? formatLabeled(latest)
      : [
          '【近期承接剧情（含上一轮正文埋下的线头、日程与互动）】',
          clean.slice(0, -1).map(formatLabeled).join('\n\n'),
          latest.isUser ? '【本轮玩家行动与推进意图】' : '【最新正文，尚无新的玩家行动】',
          formatLabeled(latest),
        ].join('\n\n');

  return { focusedQuery, fullContextQuery, scanText };
}

const byTime = (a: MemoryRecord, b: MemoryRecord) => a.reveal_order - b.reveal_order || a.created_at - b.created_at;

// 铭刻独立展示，不占目录和详情名额。三条路径在任何限额之前执行同一份筛选。
function selectVisibleRows(rev: Revision, ancestors: Set<string>, memories: MemoryRecord[],
  view: ReturnType<typeof publicKnowledge>) {
  const rows = filterVisibleMemories(memories, ancestors, rev.story_order).flatMap(view.projectMemory).sort(byTime);
  const pinnedMemories = rows.filter(m => m.pinned);
  const visibleChronicles = rows.filter(m => !m.pinned && isNarrativeRecord(m));
  return { rows, pinnedMemories, visibleChronicles };
}

/** 常规召回和超时本地检索使用同一份可见范围、保底与独立限额。 */
function planMainRecall(
  rev: Revision,
  ancestors: Set<string>,
  headers: Awaited<ReturnType<WorldRepository['listRevisionHeaders']>>,
  { rows, pinnedMemories, visibleChronicles }: ReturnType<typeof selectVisibleRows>,
  { candidates: virtual, ambientBlueLight, pendingIds }: SnapshotRecall,
  detailLimit: number,
  recentDetailFixed: number,
  { skipRecentChronicles = 1, visibleFromFloor }: RecallWindow = {},
) {
  const skip = Math.max(0, Math.round(skipRecentChronicles));
  // 窗口按当前分支的正文楼计算，没写纪要的楼也占一席。单个存档承载整段历史时才按条数估算。
  const floors = headers.filter(h => ancestors.has(h.rev_id) && h.floor > 0).sort((a, b) => b.floor - a.floor);
  const floorNumbers = [...new Set(floors.map(h => h.floor))];
  const recentFloors = new Set(floorNumbers.slice(0, skip));
  const inWindow = floors.filter(h => visibleFromFloor === undefined ? recentFloors.has(h.floor) : h.floor >= visibleFromFloor);
  const recent = new Set(inWindow.map(h => h.rev_id));
  const eligible = visibleChronicles.filter((m, i) => visibleFromFloor !== undefined || floorNumbers.length > 1
    ? !recent.has(m.created_rev_id) : i < visibleChronicles.length - skip);
  const fixedCount = eligible.length <= detailLimit ? eligible.length : Math.min(detailLimit, recentDetailFixed);
  const split = eligible.length - fixedCount;
  const fixed = eligible.slice(split);
  const fixedIds = fixed.map(m => m.memory_id);
  const chronicles = Math.min(split, detailLimit - fixedCount);
  // 保留原始知情记录。仅主角自己的亲历可由同轮已展开的原句代替，不能按相似度或任意子串判重。
  function covered(m: MemoryRecord, expanded: MemoryRecord[]): boolean {
    if (m.kind !== 'episodic' || m.source_type !== 'witnessed' || m.is_fallible || m.propagation_path.length ||
        m.owner_ids.length !== 1 || m.owner_ids[0] !== 'PLAYER' || m.key_dialogue ||
        (m.full_text && m.full_text !== m.summary)) return false;
    const fact = m.summary.trim();
    return expanded.some(c => c.created_rev_id === m.created_rev_id && c.reveal_order === m.reveal_order &&
      [c.summary, c.full_text].some(text => text === m.summary ||
        text?.replaceAll('。', '\n').replaceAll('；', '\n').split('\n').some(line => {
          const sentence = line.trim();
          return sentence === fact || sentence + '。' === fact || sentence.startsWith(fact + '，');
        })));
  }
  const direct = [...fixed, ...pinnedMemories.filter(isNarrativeRecord)];
  const shown = new Set(ambientBlueLight.filter(t => t.status === 'completed').map(t => publicThreadResultSource(t.thread_id)));
  const supplements = rows.filter(m => !m.pinned && !isNarrativeRecord(m) && !covered(m, direct)
    && !(m.source_type === 'system' && shown.has(m.source_detail))).concat(virtual);
  const directOthers = supplements.length <= EXTRA_RECALL_LIMIT ? supplements : [];
  const otherPool = supplements.length <= EXTRA_RECALL_LIMIT ? [] : supplements;
  const reserve = { chronicles, others: otherPool.length ? EXTRA_RECALL_LIMIT : 0 };
  const earlier = chronicles ? eligible.slice(0, split) : [];
  const pool = [...earlier, ...otherPool];

  function select(ranked: MemoryRecord[], recoveryContext?: string) {
    const details = ranked.filter(isNarrativeRecord).slice(0, chronicles);
    // 仅精排完全不可用时补查。本轮已有命中优先，其次是有效约定的原话和与公开线索、前文相关的纪要。
    if (recoveryContext !== undefined && details.length < chronicles) {
      const append = (m: MemoryRecord) => {
        if (details.length < chronicles && !details.some(d => d.memory_id === m.memory_id)) details.push(m);
      };
      earlier.filter(m => pendingIds.has(m.memory_id)).reverse().forEach(append);
      const query = [recoveryContext, ...rev.snapshot.clues.filter(c => c.visibility === 'public').map(c => c.title)]
        .join('\n').trim();
      if (query && details.length < chronicles) {
        const extra = searchMemoriesL1(earlier, rev.snapshot.disclosure_edges, {
          query, entities: rev.snapshot.entities, limit: chronicles, max_order: rev.story_order, ancestor_rev_ids: ancestors,
        });
        for (const hit of extra.hits) append(hit.memory);
      }
    }
    const others = (directOthers.length
      ? directOthers.filter(m => !covered(m, details))
      : ranked.filter(m => !isNarrativeRecord(m) && !covered(m, details))).slice(0, EXTRA_RECALL_LIMIT);
    return [...fixed, ...details, ...others].sort(byTime);
  }
  const request = { reserve, limit: reserve.chronicles + reserve.others };
  return { visibleChronicles, pinnedMemories, fixedIds, pool, request, pendingIds, select };
}

export async function prepareMainAiContext(
  { repo, memoryConfig, fetchFn }: RecallDependencies,
  chatId: string,
  recentText: string,
  options?: RecallWindow & {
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
  const chat = await repo.getChat(chatId);
  if (!chat?.head_rev_id) return empty;
  const [allHeaders, head] = await Promise.all([
    repo.listRevisionHeaders(chatId),
    repo.getRevision(chat.head_rev_id),
  ]);
  if (!head || head.floor <= 0) return empty;

  const query = recentText.trim();
  const l3Query = (options?.l3Query ?? recentText).trim();
  const scanText = options?.scanText ?? recentText;
  // 多行底牌可能只有一行进入近期对话。保留本地完整检索，含保密原文的查询不外发。
  const hidden = head.snapshot.entities.flatMap(e => e.state.secret_scheme?.split('\n') ?? []);
  const publicView = publicKnowledge(head, chat.comm_speed);
  const extra = publicAccess(head.snapshot.entities, hidden);
  const visible = (text: string) => publicView.visible(text) && extra.visible(text);
  const external = [query, l3Query].every(text => !text || visible(text)) ? memoryConfig : undefined;
  const semanticGreenlightOn = decisionsReady(external?.decisions) && external?.decisions?.semanticGreenlight &&
    l3Query && (!scanText.trim() || visible(scanText));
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
  const allMemories = await repo.listMemories(chatId, {
    revIds: ancestorIds,
    maxRevealOrder: head.story_order,
  });
  const snapshotRecall = partitionSnapshotRecall(head, chat.comm_speed);
  if (
    allMemories.length === 0 &&
    snapshotRecall.candidates.length === 0 &&
    unmatchedGreenlight.length === 0
  ) {
    return empty;
  }

  const indexLimit = Math.max(1, options?.indexLimit ?? CHRONICLE_INDEX_LIMIT);
  const recentIndexFixed = Math.max(0, Math.min(indexLimit, options?.recentIndexFixed ?? 50));
  const detailLimit = Math.max(1, options?.detailLimit ?? memoryConfig?.detailLimit ?? 20);
  const recentDetailFixed = Math.max(0, Math.min(detailLimit, options?.recentDetailFixed ?? 2));

  const plan = planMainRecall(head, ancestorIds, allHeaders, selectVisibleRows(head, ancestorIds, allMemories, publicView),
    snapshotRecall, detailLimit, recentDetailFixed, options);
  const { pinnedMemories, visibleChronicles, fixedIds } = plan;

  const searchContext = {
    chatId, repo, publicView, hiddenTexts: hidden, disclosureEdges: head.snapshot.disclosure_edges,
    config: external, l2TimeoutMs: options?.l2TimeoutMs, fetchFn, signal: options?.signal,
  };
  const scope = { entities: head.snapshot.entities, max_order: head.story_order, ancestor_rev_ids: ancestorIds };

  // 轨道 A：时间线目录，超限时最近 50 条保底，其余从更早纪要中精选。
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
          ...searchContext, allMemories: olderPool,
          request: { ...scope, query, kinds: ['chronicle'], dedup: false, limit: olderBudget },
          minDecisionScore: 0, skipL3: true,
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
    chronicleIndex = [...pickedOlder, ...fixedRecent].sort(byTime);
  }

  // 轨道 B：详细纪要和其他相关内容共用一次检索，分别留位。
  const memoryTask =
    (query || l3Query) && plan.pool.length > 0
      ? searchMemoriesHybrid({
          ...searchContext, allMemories: plan.pool,
          request: { ...scope, query: query || l3Query, ...plan.request },
          pendingIds: plan.pendingIds,
          l3Query: l3Query || undefined,
          l3TimeoutMs: options?.l3TimeoutMs,
          minDecisionScore: memoryConfig?.decisions?.minScore ?? DEFAULT_DECISIONS_MIN_SCORE,
          onProgress: options?.onProgress,
        })
      : Promise.resolve(null);

  const greenlightTask =
    unmatchedGreenlight.length > 0
      ? selectSemanticGreenlightEntries({
          cfg:
            external?.decisions &&
            options?.l3TimeoutMs &&
            external.decisions.timeoutMs === undefined
              ? { ...external.decisions, timeoutMs: options.l3TimeoutMs }
              : external?.decisions,
          query: l3Query,
          candidates: unmatchedGreenlight.map((e) => ({ id: e.id, comment: e.comment, content: e.content })),
          onProgress: options?.onProgress,
          fetchFn,
          signal: options?.signal,
        })
      : Promise.resolve<{ hits: SemanticGreenlightHit[]; degradeReason?: string }>({ hits: [] });

  const [detailRes, greenlightRes] = await Promise.all([memoryTask, greenlightTask]);
  const mode = detailRes?.mode ?? 'fallback_local';
  const degradeReasons = [...(detailRes?.degrade_reasons ?? [])];
  const rankedDetail = detailRes?.hits.map(h => h.memory) ?? [];
  const semanticGreenlightHits = greenlightRes.hits;
  if (greenlightRes.degradeReason) degradeReasons.push(greenlightRes.degradeReason);
  const recover = detailRes && l3Query && decisionsReady(memoryConfig?.decisions) &&
    (mode === 'fallback_local' || mode === 'degraded_no_l3');
  const recalledMemories = plan.select(rankedDetail, recover ? (scanText === query ? '' : scanText) : undefined);
  return { pinnedMemories, chronicleIndex, recalledMemories, semanticGreenlightHits, mode, degradeReasons, fixedIds };
}

export async function prepareMainAiContextLocalFallback(
  { repo, memoryConfig }: RecallDependencies,
  chatId: string,
  rev: Revision,
  focusedQuery: string,
  reason: string,
  detailLimit = memoryConfig?.detailLimit ?? 20,
  skipRecentChronicles?: number,
  scanText = focusedQuery,
  visibleFromFloor?: number,
): ReturnType<typeof prepareMainAiContext> {
  const allHeaders = await repo.listRevisionHeaders(chatId).catch(() => []);
  const anc = collectAncestorRevIds(allHeaders, rev.rev_id);
  const allMems = await repo.listMemories(chatId, { revIds: anc, maxRevealOrder: rev.story_order }).catch(() => []);
  const chat = await repo.getChat(chatId).catch(() => null);
  const visible = selectVisibleRows(rev, anc, allMems, publicKnowledge(rev, chat?.comm_speed));
  const plan = planMainRecall(rev, anc, allHeaders, visible,
    partitionSnapshotRecall(rev, chat?.comm_speed), Math.max(1, detailLimit), 2, { skipRecentChronicles, visibleFromFloor });
  const hits = focusedQuery && plan.pool.length
    ? searchMemoriesL1(plan.pool, rev.snapshot.disclosure_edges, {
        query: focusedQuery, entities: rev.snapshot.entities, ...plan.request,
        max_order: rev.story_order, ancestor_rev_ids: anc,
      }).hits.map(h => h.memory)
    : [];
  return {
    pinnedMemories: plan.pinnedMemories,
    chronicleIndex: plan.visibleChronicles.slice(-CHRONICLE_INDEX_LIMIT),
    recalledMemories: plan.select(hits, focusedQuery && decisionsReady(memoryConfig?.decisions)
      ? (scanText === focusedQuery ? '' : scanText) : undefined),
    semanticGreenlightHits: [],
    mode: 'fallback_local',
    degradeReasons: [reason],
    fixedIds: plan.fixedIds,
  };
}

interface RecallCache {
  chatId: string;
  revId: string;
  memoryIds: string[];
  forceActivateIds?: Set<string>;
}

async function lightRefresh(repo: WorldRepository, rev: Revision, commSpeed: CommSpeed | undefined, cache?: RecallCache) {
  const ancestors = collectAncestorRevIds(await repo.listRevisionHeaders(rev.chat_id), rev.rev_id);
  const memories = await repo.listMemories(rev.chat_id, { revIds: ancestors, maxRevealOrder: rev.story_order });
  const { rows, pinnedMemories, visibleChronicles } =
    selectVisibleRows(rev, ancestors, memories, publicKnowledge(rev, commSpeed));
  // 仅复用命中顺序。内容与公开范围必须按当前版本重新读取。
  const candidates = new Map(rows.map(m => [m.memory_id, m]));
  if (cache) {
    for (const m of partitionSnapshotRecall(rev, commSpeed).candidates) candidates.set(m.memory_id, m);
  }
  return {
    pinnedMemories, chronicleIndex: visibleChronicles.slice(-CHRONICLE_INDEX_LIMIT),
    recalledMemories: cache?.memoryIds.flatMap(id => candidates.get(id) ?? []) ?? [],
  };
}

type BoundRecall<F> = F extends (deps: RecallDependencies, ...args: infer Args) => infer R ? (...args: Args) => R : never;

export interface RecallEngine {
  repo: WorldRepository;
  events: Pick<WorldEventBus, 'emit'>;
  prepareMainAiContext: BoundRecall<typeof prepareMainAiContext>;
  prepareMainAiContextLocalFallback: BoundRecall<typeof prepareMainAiContextLocalFallback>;
}

interface RefreshRequest {
  rev: Revision;
  query: RecallQueryBundle;
  options?: WorldbookSyncOptions;
  commSpeed?: CommSpeed;
  settings: Pick<GlobalSettings, 'memory' | 'worldbook_target'>;
  projectionOptions: () => Promise<WorldbookOptions>;
  inject: (entries: WorldbookEntrySpec[], forceActivateIds?: Set<string>) => Promise<boolean>;
}

/** 提交顺序由入口同步领取。只有当前提交可以投影，只有启动计时的请求可以结束它。 */
export function createRecallLifecycle(engine: RecallEngine) {
  const { events, repo } = engine;
  let sequence = 0;
  let live: { seq: number; chatId: string; revId: string } | undefined;
  let cache: RecallCache | undefined;

  function begin(chatId: string, canProject: () => boolean) {
    const seq = ++sequence;
    const current = () => seq === sequence && canProject();
    function clear() {
      if (seq !== sequence) return;
      cache = undefined;
      events.emit('recall:updated', { chatId, cleared: true });
    }
    async function recall({ rev, settings, query, options }: RefreshRequest) {
      const timeouts = resolveRecallTimeouts(settings.memory.decisions);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('召回超时')), timeouts.totalTimeoutMs);
      const startedAt = Date.now();
      live = { seq, chatId, revId: rev.rev_id };
      const onProgress = (stage: string) => {
        if (live?.seq === seq && current()) events.emit('recall:progress', { chatId, active: true, stage, startedAt });
      };
      try {
        onProgress('准备查记忆');
        return await engine.prepareMainAiContext(chatId, query.focusedQuery, {
          l3Query: query.fullContextQuery, scanText: query.scanText, skipRecentChronicles: options?.skipRecentChronicles,
          visibleFromFloor: options?.visibleFromFloor, l2TimeoutMs: timeouts.l2TimeoutMs, l3TimeoutMs: timeouts.l3TimeoutMs,
          onProgress, signal: controller.signal,
        });
      } catch (err) {
        if (!current()) return;
        return await engine.prepareMainAiContextLocalFallback(
          chatId, rev, query.focusedQuery, '召回超时或异常已降级本地 L1: ' + (err instanceof Error ? err.message : String(err)),
          undefined, options?.skipRecentChronicles, query.scanText, options?.visibleFromFloor,
        );
      } finally {
        clearTimeout(timer);
        if (live?.seq === seq) {
          live = undefined;
          events.emit('recall:progress', { chatId, active: false });
        }
      }
    }
    async function refresh(input: RefreshRequest) {
      if (!current()) return;
      const { rev, options, commSpeed, projectionOptions, inject, settings } = input;
      const prior = cache?.chatId === chatId && cache.revId === rev.rev_id ? cache : undefined;
      const full = options?.runRecall ? await recall(input) : undefined;
      if (options?.runRecall && !full) return;
      const result = full ?? await lightRefresh(repo, rev, commSpeed, prior);
      if (!current()) return;
      const projection = await projectionOptions();
      if (!current()) return;
      let forceActivateIds = prior?.forceActivateIds;
      if (full) {
        const hits = full.semanticGreenlightHits;
        forceActivateIds = hits.length ? new Set(hits.map(h => h.id)) : undefined;
        cache = { chatId, revId: rev.rev_id, memoryIds: result.recalledMemories.map(m => m.memory_id), forceActivateIds };
      }
      const { pinnedMemories, chronicleIndex, recalledMemories } = result;
      const injected = await inject(projectWorldbookEntries(rev, {
        ...projection, pinnedMemories, chronicleIndex, recalledMemories,
      }), forceActivateIds);
      if (!current() || !full) return;
      const target = settings.worldbook_target;
      const degradeReasons = [...full.degradeReasons];
      if (!injected && target !== 'off') {
        const tip =
          target === 'memory'
            ? '宿主未提供内存提示词注入接口，世界状态未注入'
            : `世界书注入未生效（${target} 模式需安装酒馆助手并绑定目标世界书）`;
        degradeReasons.push(tip);
      }
      events.emit('recall:updated', {
        chatId, revId: rev.rev_id, at: Date.now(), mode: full.mode, degradeReasons,
        chronicleIndexCount: chronicleIndex.length, fixedIds: full.fixedIds,
        recalledMemories, semanticGreenlightHits: full.semanticGreenlightHits,
      });
    }
    return { current, clear, refresh };
  }
  return {
    begin,
    isRecalling: (chatId: string, revId: string | null) =>
      live?.seq === sequence && live.chatId === chatId && live.revId === revId,
  };
}
