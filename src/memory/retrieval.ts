import {
  effectiveMemoryKind,
  isNarrativeRecord,
  expandMergedEntityIds,
  type DisclosureEdge,
  type EntityRecord,
  type MemoryKind,
  type MemoryMode,
  type MemoryRecord,
} from '@/storage/schema';
import { isMemoryInvalidatedInBranch, type WorldRepository } from '@/storage/repository';
import { publicAccess, publicKnowledge } from '@/storage/visibility';

/** 只在没有固定版本的公开视图时读取当前头。实体表本身不能判断传闻是否已传到当地。 */
export async function storedPublicAccess(repo: WorldRepository, chatId: string) {
  const chat = await repo.getChat(chatId);
  const head = chat?.head_rev_id && await repo.getRevision(chat.head_rev_id);
  return head ? publicKnowledge(head, chat.comm_speed) : publicAccess();
}

export interface MemorySearchRequest {
  query: string;
  entity_ids?: string[];
  /** 默认按明确编号限定范围，纯人名或别名用作关联线索。true 强制限定，false 允许图扩散。 */
  strict_entity_scope?: boolean;
  /** 可选当前快照实体表：用于自动把人名/别名解析为 entity_id，并从 query 文本里识别提及实体 */
  entities?: readonly EntityRecord[];
  kinds?: MemoryKind[];
  sort_by?: 'hybrid' | 'rarity' | 'diversity';
  /** 是否在最终结果上执行 MMR 近重复去重（默认 true；>250 条宏观纪要精选时可关闭防漏章节） */
  dedup?: boolean;
  limit?: number;
  /** 仅主 AI 回溯需要在各级候选中给纪要和其他记忆分别留位。 */
  reserve?: { chronicles: number; others: number };
  max_order: number;
  ancestor_rev_ids: Set<string>;
}

export interface MemorySearchHit {
  memory: MemoryRecord;
  score: number;
  reasons: string[];
}

/** 各阶段共用一次排序。先保留两类各自的相关候选，空位再按原排名补齐，不制造命中。 */
export function takeRanked(
  hits: MemorySearchHit[],
  limit: number,
  reserve?: MemorySearchRequest['reserve'],
  tokens?: (hit: MemorySearchHit) => Set<string> | undefined,
): MemorySearchHit[] {
  if (!reserve && !tokens) return hits.slice(0, limit);
  const quotas = reserve ? [reserve.others, reserve.chronicles] : [0];
  const seen = new Map<string, Set<string>[]>();
  const selected: MemorySearchHit[] = [];
  const reserved = new Set<MemorySearchHit>();
  for (const hit of hits) {
    const group = reserve && isNarrativeRecord(hit.memory) ? 1 : 0;
    if (selected.length >= limit && quotas[group] <= 0) continue;
    const set = tokens?.(hit);
    if (set?.size) {
      // 相同叙述也可能是不同人的独立证词或不同的转述路径。
      const m = hit.memory;
      const witnesses = m.owner_ids.length ? m.owner_ids : m.entity_ids;
      const key = JSON.stringify([m.kind, m.source_type, [...witnesses].sort(), m.origin_memory_id,
        m.propagation_path, !!m.is_fallible]);
      const previous = seen.get(key) ?? [];
      if (previous.some(s => jaccard(s, set) > 0.65)) continue;
      previous.push(set);
      seen.set(key, previous);
    }
    selected.push(hit);
    if (quotas[group] > 0 && reserved.size < limit) {
      reserved.add(hit);
      quotas[group]--;
    }
    if (reserved.size === limit || (selected.length >= limit && quotas.every(n => n <= 0))) break;
  }
  let free = limit - reserved.size;
  return selected.filter(hit => reserved.has(hit) || free-- > 0);
}

export interface MemorySearchResult {
  hits: MemorySearchHit[];
  mode: MemoryMode;
  degrade_reasons: string[];
  radar: string;
}

const STOP_WORDS = new Set([
  '的', '了', '和', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那', '有', '就',
  '也', '都', '把', '被', '给', '到', '说', '着', '过', '个', '不', '没', '很', '与', '或',
  '及', '为', '之', '上', '下', '中', '里', '后', '前', '去', '来',
]);

// 四路混合权重（对齐 shujuku 混合算法）
const WEIGHTS = {
  entity: 0.35,
  bm25f: 0.3,
  concept: 0.2,
  graph: 0.15,
} as const;

const BM25F_K1 = 1.5;
const BM25F_FIELDS = {
  tags: { weight: 3.0, b: 0.45 },
  summary: { weight: 2.2, b: 0.6 },
  detail: { weight: 1.0, b: 0.65 },
} as const;

const FOCAL_ENTITY_BOOST = 1.07;
const CONCEPT_SMOOTH_SQ = 0.05;
const BM25_SAT_TAU = 4.5;
const GRAPH_SAT_TAU = 0.65;
const PPR_DAMPING = 0.72;
const RESONANCE_THRESHOLD = 0.25;
const RESONANCE_BOOST = 1.1;

const SALIENCE_PRIOR: Record<MemoryRecord['salience'], number> = {
  milestone: 0.22,
  high: 0.14,
  normal: 0.05,
  low: 0,
};

/** 过滤当前分支可见且未失效的记忆（防剧透 + 双时态失效门禁） */
export function filterVisibleMemories(
  allMemories: readonly MemoryRecord[],
  ancestorRevIds: Set<string>,
  maxOrder: number,
  kinds?: readonly MemoryKind[],
): MemoryRecord[] {
  const validKinds = kinds?.filter((kind) => typeof kind === 'string');
  return allMemories.flatMap((m): MemoryRecord[] => {
    if (m.created_rev_id && !ancestorRevIds.has(m.created_rev_id)) return [];
    if (isMemoryInvalidatedInBranch(m, ancestorRevIds) || m.reveal_order > maxOrder) return [];
    const kind = effectiveMemoryKind(m);
    if (validKinds?.length && !validKinds.includes(kind)) return [];
    return [{ ...m, kind, invalidated_rev_ids: [] }];
  });
}

/** 中英文轻量分词（英文/数字按词、中文按 2-gram 滑动窗口，双侧去停用词且无 3~4 字长度偏置） */
export function tokenize(text: string): string[] {
  const s = String(text ?? '').toLowerCase();
  const tokens: string[] = [];
  const eng = s.match(/[a-z0-9_]+/g);
  if (eng) {
    for (const w of eng) {
      if (w.length >= 2 || /^\d+$/.test(w)) tokens.push(w);
    }
  }

  const zhRuns = s.match(/[\u4e00-\u9fff]+/g);
  if (zhRuns) {
    for (const run of zhRuns) {
      if (run.length === 1) {
        if (!STOP_WORDS.has(run)) tokens.push(run);
        continue;
      }
      for (let i = 0; i < run.length - 1; i++) {
        const bg = run.slice(i, i + 2);
        if (!STOP_WORDS.has(bg[0]) && !STOP_WORDS.has(bg[1])) tokens.push(bg);
      }
    }
  }
  return tokens;
}

function buildTf(tokens: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tokens) m.set(t, (m.get(t) ?? 0) + 1);
  return m;
}

/** 仅按已达 max_order 的身份等价揭晓边（实为/曝光为）做双向实体等价类扩展，严禁经由「隶属真相」跨成员串查 */
export function expandEntitiesWithDisclosures(
  seedIds: string[],
  edges: DisclosureEdge[],
  maxOrder: number,
  entities?: readonly EntityRecord[],
): Set<string> {
  const unlocked = edges.filter(
    (e) => e.reveal_order <= maxOrder && (e.relation === '实为' || e.relation === '曝光为'),
  );
  const visited = new Set(seedIds.filter(Boolean));
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of unlocked) {
      if (visited.has(e.subject_id) && !visited.has(e.object_id)) {
        visited.add(e.object_id);
        changed = true;
      } else if (visited.has(e.object_id) && !visited.has(e.subject_id)) {
        visited.add(e.subject_id);
        changed = true;
      }
    }
  }
  return entities?.length && visited.size > 0
    ? expandMergedEntityIds(visited, entities)
    : visited;
}

const surfaceRegexCache = new Map<string, RegExp>();

function matchesSurfaceInQuery(qLower: string, surface: string): boolean {
  const clean = surface.trim().toLowerCase();
  if (clean.length < 2) return false;
  if (/^[a-z0-9_]+$/.test(clean)) {
    let re = surfaceRegexCache.get(clean);
    if (!re) {
      const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      re = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`);
      if (surfaceRegexCache.size >= 500) surfaceRegexCache.clear();
      surfaceRegexCache.set(clean, re);
    }
    return re.test(qLower);
  }
  return qLower.includes(clean);
}

/** 将传入的 entity_ids（可能混入人名/别名，大小写不敏感）与 query 中提及的公开实体表面词统一解析为 entity_id（含合并谱系） */
export function resolveQueryEntityIds(
  rawRefs: readonly string[] | undefined,
  query: string,
  entities: readonly EntityRecord[] | undefined,
): string[] {
  const resolved = new Set<string>();
  const qLower = String(query ?? '').toLowerCase();

  for (const raw of rawRefs ?? []) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim();
    if (!clean) continue;
    const cleanLow = clean.toLowerCase();
    if (entities?.length) {
      const hit = entities.find(
        (e) =>
          e.entity_id === clean ||
          e.entity_id.toLowerCase() === cleanLow ||
          e.name.toLowerCase() === cleanLow ||
          e.aliases.some((a) => a.toLowerCase() === cleanLow) ||
          (e.merged_from_ids ?? []).includes(clean),
      );
      resolved.add(hit ? hit.entity_id : clean);
    } else {
      resolved.add(clean);
    }
  }

  if (entities?.length && qLower) {
    for (const e of entities) {
      if (e.status === 'archived' || e.visibility === 'secret') continue;
      const surfaces = [e.name, ...e.aliases].filter((s) => s.trim().length >= 2);
      if (surfaces.some((s) => matchesSurfaceInQuery(qLower, s))) {
        resolved.add(e.entity_id);
      }
    }
  }

  if (entities?.length && resolved.size > 0) {
    return [...expandMergedEntityIds(resolved, entities)];
  }
  return [...resolved];
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * 异构图 2-hop PPR 扩散（Memory ↔ Entity / Concept 二部图）：
 * 从查询命中的种子实体与概念出发做 2 步随机游走，自动捞出未直呼其名的强关联旧账。
 */
function runHeteroGraphPpr(
  visible: readonly MemoryRecord[],
  seedEntities: Set<string>,
  seedConcepts: Set<string>,
  disclosureEdges: readonly DisclosureEdge[] = [],
  maxOrder?: number,
): Float64Array {
  const n = visible.length;
  const scores = new Float64Array(n);
  if (n === 0 || (seedEntities.size === 0 && seedConcepts.size === 0)) return scores;

  // 统计节点度以抑制高频泛化 hub（仅当记忆数 >= 6 时启用 DF 门控）
  const entDocs = new Map<string, number[]>();
  const conDocs = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const m = visible[i];
    const ents = new Set([...m.owner_ids, ...m.entity_ids]);
    for (const eid of ents) {
      const arr = entDocs.get(eid) ?? [];
      arr.push(i);
      entDocs.set(eid, arr);
    }
    const cons = new Set(
      [...m.concepts, ...(m.open_hooks ?? [])].map((c) => c.trim().toLowerCase()).filter(Boolean),
    );
    for (const cid of cons) {
      const arr = conDocs.get(cid) ?? [];
      arr.push(i);
      conDocs.set(cid, arr);
    }
  }

  const maxEntDf = n >= 6 ? Math.max(3, Math.floor(n * 0.45)) : n;
  const maxConDf = n >= 6 ? Math.max(3, Math.floor(n * 0.45)) : n;

  // Hop 1：种子实体/概念 → 记忆节点
  const docMass = new Float64Array(n);
  const seedTotal = seedEntities.size + seedConcepts.size;
  const initWeight = 1 / Math.max(1, seedTotal);

  for (const eid of seedEntities) {
    const docs = entDocs.get(eid);
    if (!docs?.length) continue;
    const w = initWeight / Math.sqrt(docs.length);
    for (const di of docs) docMass[di] += w;
  }
  for (const cid of seedConcepts) {
    const docs = conDocs.get(cid);
    if (!docs?.length) continue;
    const w = (initWeight * 0.85) / Math.sqrt(docs.length);
    for (const di of docs) docMass[di] += w;
  }

  // Hop 2：记忆节点 → 共享非 hub 实体（仅限已揭晓身份等价边 实为/曝光为 桥接）/ 概念 → 邻接记忆节点
  const unlockedAdj = new Map<string, Set<string>>();
  for (const e of disclosureEdges) {
    if (maxOrder !== undefined && e.reveal_order > maxOrder) continue;
    if (e.relation !== '实为' && e.relation !== '曝光为') continue;
    const s1 = unlockedAdj.get(e.subject_id) ?? new Set<string>();
    s1.add(e.object_id);
    unlockedAdj.set(e.subject_id, s1);
    const s2 = unlockedAdj.get(e.object_id) ?? new Set<string>();
    s2.add(e.subject_id);
    unlockedAdj.set(e.object_id, s2);
  }
  // Hop 2：仅向其他邻接记忆扩散，禁止文档把自身散发的质量原路弹回自己（消灭自反虚假共振）
  for (let i = 0; i < n; i++) {
    const dm = docMass[i];
    if (dm <= 0) continue;
    const m = visible[i];
    const baseEnts = new Set([...m.owner_ids, ...m.entity_ids]);
    for (const id of [...baseEnts]) {
      for (const peer of unlockedAdj.get(id) ?? []) baseEnts.add(peer);
    }
    const ents = [...baseEnts].filter((id) => (entDocs.get(id)?.length ?? 0) <= maxEntDf);
    const cons = [
      ...new Set([...m.concepts, ...(m.open_hooks ?? [])].map((c) => c.trim().toLowerCase())),
    ].filter((c) => c && (conDocs.get(c)?.length ?? 0) <= maxConDf);
    const deg = ents.length + cons.length;
    if (deg === 0) continue;
    const share = (PPR_DAMPING * dm) / deg;
    for (const eid of ents) {
      const docs = entDocs.get(eid);
      if (!docs || docs.length <= 1) continue;
      const perPeer = share / (docs.length - 1);
      for (const di of docs) {
        if (di !== i) scores[di] += perPeer;
      }
    }
    for (const cid of cons) {
      const docs = conDocs.get(cid);
      if (!docs || docs.length <= 1) continue;
      const perPeer = share / (docs.length - 1);
      for (const di of docs) {
        if (di !== i) scores[di] += perPeer;
      }
    }
  }

  return scores;
}

/** 合并各路结果后重新去重。未结约定和立约原话各有自己的名额。 */
export function selectSearchHits(
  hits: MemorySearchHit[],
  limit: number,
  req: MemorySearchRequest,
  pendingIds?: ReadonlySet<string>,
  indexed?: Map<MemoryRecord, Set<string>>,
): MemorySearchHit[] {
  if (req.dedup === false) return takeRanked(hits, limit, req.reserve);
  return takeRanked(hits, limit, req.reserve, ({ memory: m }) => {
    if (pendingIds?.has(m.memory_id)) return undefined;
    // 本地按词项去重，融合后按完整事实字段比较，避免仅编号或原话不同的独立命中被合并。
    return indexed?.get(m) ?? new Set([m.summary, m.full_text, m.key_dialogue, m.location]
      .flatMap(value => value?.trim() ? [value.trim()] : []));
  });
}

/** 本地排名、向量匹配和精排共享同一个候选集，显式范围不由查询正文扩大。 */
export function searchCandidates(
  allMemories: readonly MemoryRecord[],
  disclosureEdges: DisclosureEdge[],
  req: MemorySearchRequest,
): MemoryRecord[] {
  const visible = filterVisibleMemories(allMemories, req.ancestor_rev_ids, req.max_order, req.kinds);
  if (!req.entity_ids?.length || req.strict_entity_scope === false) return visible;
  const ids = resolveQueryEntityIds(req.entity_ids, '', req.entities);
  if (!ids.length) return visible;
  if (req.strict_entity_scope === undefined) {
    const resolved = new Set(ids.map(id => id.toLowerCase()));
    const hasId = req.entity_ids.some(ref => typeof ref === 'string' && resolved.has(ref.trim().toLowerCase()));
    if (!hasId) return visible;
  }
  const scope = expandEntitiesWithDisclosures(ids, disclosureEdges, req.max_order, req.entities);
  return visible.filter(m => m.owner_ids.some(id => scope.has(id)) || m.entity_ids.some(id => scope.has(id)));
}

export function searchMemoriesL1(
  allMemories: MemoryRecord[],
  disclosureEdges: DisclosureEdge[],
  req: MemorySearchRequest,
): MemorySearchResult {
  return rankLocalMemories(searchCandidates(allMemories, disclosureEdges, req), disclosureEdges, req);
}

/**
 * L1 本地四路混合检索（对齐 shujuku）：
 * 实体主次权重 (0.35) + BM25F 分域 (0.30) + 概念余弦 (0.20) + 异构图 2-hop PPR (0.15)
 * + 延迟揭晓打通 + 双时态失效门禁 + 稀有度 + 时间桶均衡 + MMR + 盲区雷达
 */
export function rankLocalMemories(
  visible: MemoryRecord[],
  disclosureEdges: DisclosureEdge[],
  req: MemorySearchRequest,
): MemorySearchResult {
  const limit = Math.max(1, Math.min(req.limit ?? 8, 300));
  const sortBy = req.sort_by ?? 'hybrid';

  if (visible.length === 0) {
    return {
      hits: [],
      mode: 'fallback_local',
      degrade_reasons: [],
      radar: '可见记忆库为空（0 条命中）',
    };
  }

  // 2. 实体解析（ID + 名称 + 别名 + query 自动抽取 + 合并谱系）与延迟揭晓等价类扩展
  const resolvedSeeds = resolveQueryEntityIds(req.entity_ids, req.query, req.entities);
  const expandedEntities = resolvedSeeds.length
    ? expandEntitiesWithDisclosures(resolvedSeeds, disclosureEdges, req.max_order, req.entities)
    : new Set<string>();

  // 3. 构建 BM25F 三域索引 + 概念 IDF
  const N = visible.length;
  const docTagTokens = visible.map((m) =>
    tokenize(`${m.location ?? ''} ${m.concepts.join(' ')} ${(m.open_hooks ?? []).join(' ')}`),
  );
  const docSummaryTokens = visible.map((m) => tokenize(`${m.summary} ${m.key_dialogue ?? ''}`));
  const docDetailTokens = visible.map((m) => tokenize(`${m.full_text ?? ''} ${m.source_detail}`));

  const docAllSets = visible.map(
    (_, i) => new Set([...docTagTokens[i], ...docSummaryTokens[i], ...docDetailTokens[i]]),
  );
  const avgTagLen = docTagTokens.reduce((s, t) => s + t.length, 0) / Math.max(1, N);
  const avgSumLen = docSummaryTokens.reduce((s, t) => s + t.length, 0) / Math.max(1, N);
  const avgDetLen = docDetailTokens.reduce((s, t) => s + t.length, 0) / Math.max(1, N);

  const df = new Map<string, number>();
  const conceptDf = new Map<string, number>();
  const docConcepts = visible.map((m) => {
    const set = new Set(
      [...m.concepts, ...(m.open_hooks ?? [])]
        .map((c) => c.trim().toLowerCase())
        .filter((c) => c.length >= 2),
    );
    for (const c of set) conceptDf.set(c, (conceptDf.get(c) ?? 0) + 1);
    return set;
  });
  for (const set of docAllSets) {
    for (const t of set) df.set(t, (df.get(t) ?? 0) + 1);
  }

  const queryTokens = [...new Set(tokenize(req.query))];
  const queryLower = String(req.query ?? '').toLowerCase();
  const queryConcepts = new Set<string>();
  for (const c of conceptDf.keys()) {
    if (queryLower.includes(c) || queryTokens.includes(c)) queryConcepts.add(c);
  }

  // 4. 异构图 2-hop PPR
  const pprScores = runHeteroGraphPpr(
    visible,
    expandedEntities,
    queryConcepts,
    disclosureEdges,
    req.max_order,
  );

  // 5. 逐条四路打分（查询侧概念 IDF 范数在循环外预计算一次）
  const queryConceptIdfSq: Array<[string, number]> = [];
  let queryConceptNormSq = CONCEPT_SMOOTH_SQ;
  for (const c of queryConcepts) {
    const cdf = conceptDf.get(c) ?? 0;
    const idf = Math.log(1 + (N - cdf + 0.5) / (cdf + 0.5));
    const idfSq = idf * idf;
    queryConceptIdfSq.push([c, idfSq]);
    queryConceptNormSq += idfSq;
  }
  const scored: MemorySearchHit[] = [];
  for (let i = 0; i < N; i++) {
    const m = visible[i];
    const tagTf = buildTf(docTagTokens[i]);
    const sumTf = buildTf(docSummaryTokens[i]);
    const detTf = buildTf(docDetailTokens[i]);

    // (A) BM25F 分域打分
    let bm25Raw = 0;
    let rarityBoost = 0;
    for (const qt of queryTokens) {
      const fTag = tagTf.get(qt) ?? 0;
      const fSum = sumTf.get(qt) ?? 0;
      const fDet = detTf.get(qt) ?? 0;
      if (fTag === 0 && fSum === 0 && fDet === 0) continue;

      const normTag =
        fTag /
        (1 - BM25F_FIELDS.tags.b + (BM25F_FIELDS.tags.b * docTagTokens[i].length) / Math.max(1, avgTagLen));
      const normSum =
        fSum /
        (1 - BM25F_FIELDS.summary.b + (BM25F_FIELDS.summary.b * docSummaryTokens[i].length) / Math.max(1, avgSumLen));
      const normDet =
        fDet /
        (1 - BM25F_FIELDS.detail.b + (BM25F_FIELDS.detail.b * docDetailTokens[i].length) / Math.max(1, avgDetLen));
      const pseudoTf =
        normTag * BM25F_FIELDS.tags.weight +
        normSum * BM25F_FIELDS.summary.weight +
        normDet * BM25F_FIELDS.detail.weight;

      const docFreq = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      bm25Raw += idf * ((pseudoTf * (BM25F_K1 + 1)) / (pseudoTf + BM25F_K1));
      if (docFreq <= 2) rarityBoost += 0.35;
    }
    // 按查询长度根号归一化稀有度加成，防止多轮长对话查询下无关记忆全员顶格打满
    rarityBoost = Math.min(1.4, rarityBoost / Math.sqrt(Math.max(1, queryTokens.length / 4)));
    const bm25Score = bm25Raw > 0 ? bm25Raw / (bm25Raw + BM25_SAT_TAU) : 0;

    // (B) 实体信号（主/次焦点加权）
    let entityRaw = 0;
    if (expandedEntities.size > 0) {
      const focalSet = new Set(m.focal_entity_ids ?? []);
      const allEnts = [...new Set([...m.owner_ids, ...m.entity_ids])];
      for (const eid of allEnts) {
        if (!expandedEntities.has(eid)) continue;
        entityRaw += focalSet.has(eid) ? FOCAL_ENTITY_BOOST : 1.0;
      }
    }
    const entityScore = entityRaw > 0 ? 1 - Math.exp(-0.7 * entityRaw) : 0;

    // (C) 概念余弦信号（含平滑项；预计算查询侧范数避免内循环重复算 IDF）
    let conceptScore = 0;
    if (queryConcepts.size > 0 && docConcepts[i].size > 0) {
      let dot = 0;
      let dNormSq = CONCEPT_SMOOTH_SQ;
      for (const [c, idfSq] of queryConceptIdfSq) {
        if (docConcepts[i].has(c)) dot += idfSq;
      }
      if (dot > 0) {
        for (const c of docConcepts[i]) {
          const cdf = conceptDf.get(c) ?? 0;
          const idf = Math.log(1 + (N - cdf + 0.5) / (cdf + 0.5));
          dNormSq += idf * idf;
        }
        conceptScore = dot / Math.sqrt(queryConceptNormSq * dNormSq);
      }
    }

    // (D) 异构图 2-hop PPR 信号
    const graphRaw = pprScores[i];
    const graphScore = graphRaw > 0 ? graphRaw / (graphRaw + GRAPH_SAT_TAU) : 0;

    const reasons: string[] = [];
    if (entityScore > 0) reasons.push(`实体:${entityScore.toFixed(2)}`);
    if (bm25Score > 0) reasons.push(`BM25F:${bm25Score.toFixed(2)}`);
    if (conceptScore > 0) reasons.push(`概念:${conceptScore.toFixed(2)}`);
    if (graphScore > 0.05) reasons.push(`图扩散:${graphScore.toFixed(2)}`);
    if (m.pinned) reasons.push('铭刻');

    const activeChannels = [entityScore, bm25Score, conceptScore, graphScore].filter(
      (s) => s >= RESONANCE_THRESHOLD,
    ).length;
    const resonance = activeChannels >= 2 ? RESONANCE_BOOST : 1.0;
    const hasQuerySignal =
      bm25Score > 0 || entityScore > 0 || conceptScore > 0 || graphScore > 0.08;

    const core =
      (entityScore * WEIGHTS.entity +
        bm25Score * WEIGHTS.bm25f +
        conceptScore * WEIGHTS.concept +
        graphScore * WEIGHTS.graph) *
      resonance;
    // 先验加权受相关度 core 门控缩放，防止仅单字巧合的 milestone/pinned 压死高相关普通记忆
    const priorScale = Math.min(1, core / 0.18);
    const prior = (SALIENCE_PRIOR[m.salience] + (m.pinned && hasQuerySignal ? 0.14 : 0)) * priorScale;

    // 以当前分支的剧情序为时钟，40 序衰减 3%，最多衰减 6%。重要性与铭刻加成不衰减。
    const age = Math.max(0, req.max_order - m.reveal_order);
    const freshness = 0.06 / (1 + age / 40);
    const total =
      sortBy === 'rarity'
        ? rarityBoost * 1.4 + bm25Score * 0.4 + entityScore * 0.4 + graphScore * 0.2
        : core * (0.94 + freshness) + prior + rarityBoost * 0.08;

    if (queryTokens.length === 0 && expandedEntities.size === 0 && queryConcepts.size === 0) {
      const emptyPrior = SALIENCE_PRIOR[m.salience] + (m.pinned ? 0.25 : 0);
      scored.push({ memory: m, score: emptyPrior + freshness, reasons: ['近况先验'] });
    } else if (hasQuerySignal) {
      scored.push({ memory: m, score: total, reasons });
    }
  }

  scored.sort((a, b) => b.score - a.score || b.memory.reveal_order - a.memory.reveal_order);

  // 6. 时间桶均衡（diversity 模式）+ MMR 去重
  let ranked = scored;
  if (sortBy === 'diversity' && scored.length > limit) {
    const minOrder = Math.min(...scored.map((s) => s.memory.reveal_order));
    const maxOrd = Math.max(...scored.map((s) => s.memory.reveal_order));
    const bucketCount = Math.min(5, Math.max(1, maxOrd - minOrder + 1));
    const span = Math.max(1, (maxOrd - minOrder + 1) / bucketCount);
    const buckets: MemorySearchHit[][] = Array.from({ length: bucketCount }, () => []);
    for (const item of scored) {
      const bi = Math.min(bucketCount - 1, Math.floor((item.memory.reveal_order - minOrder) / span));
      buckets[bi].push(item);
    }
    ranked = [];
    for (let round = 0; ranked.length < scored.length; round++) {
      for (const bucket of buckets) if (bucket[round]) ranked.push(bucket[round]);
    }
  }
  const tokens = req.dedup === false ? undefined : new Map(visible.map((m, idx) => [m, docAllSets[idx]]));
  const picked = selectSearchHits(ranked, limit, req, undefined, tokens);

  // 7. 盲区雷达（绝不对非 ISO 中文时间硬做 .slice(0, 10) 拦腰截断）
  const bucketDist = new Map<string, number>();
  for (const s of scored) {
    const rawTime = s.memory.story_time?.trim() ?? '';
    const isoMatch = rawTime.match(/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/);
    const label = isoMatch
      ? isoMatch[0]
      : rawTime
        ? (rawTime.split(/[\s,，]/)[0] || rawTime)
        : `序${s.memory.reveal_order}`;
    bucketDist.set(label, (bucketDist.get(label) ?? 0) + 1);
  }
  const distText = [...bucketDist.entries()]
    .slice(0, 6)
    .map(([k, v]) => `${k}(${v})`)
    .join(' | ');
  const overflow =
    scored.length > picked.length
      ? ` [尚有 ${scored.length - picked.length} 条未展示，可换关键词或 sort_by=rarity/diversity 补查]`
      : '';
  const radar = `盲区雷达：命中 ${scored.length}/${visible.length} 条｜分布：${distText || '无'}${overflow}`;

  return {
    hits: picked,
    mode: 'fallback_local',
    degrade_reasons: [],
    radar,
  };
}
