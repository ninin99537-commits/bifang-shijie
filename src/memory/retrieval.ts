import type { DisclosureEdge, MemoryKind, MemoryRecord } from '@/storage/schema';

export interface MemorySearchRequest {
  query: string;
  entity_ids?: string[];
  kinds?: MemoryKind[];
  sort_by?: 'hybrid' | 'rarity' | 'diversity';
  limit?: number;
  max_order: number;
  ancestor_rev_ids: Set<string>;
}

export interface MemorySearchHit {
  memory: MemoryRecord;
  score: number;
  reasons: string[];
}

export interface MemorySearchResult {
  hits: MemorySearchHit[];
  mode: 'full' | 'degraded_no_l3' | 'degraded_no_l2' | 'fallback_local';
  degrade_reasons: string[];
  radar: string;
}

const STOP_WORDS = new Set([
  '的', '了', '和', '是', '在', '我', '你', '他', '她', '它', '们', '这', '那', '有', '就',
  '也', '都', '把', '被', '给', '到', '说', '着', '过', '个', '不', '没', '很', '与', '或',
  '及', '为', '之', '上', '下', '中', '里', '后', '前', '去', '来',
]);

/** 中英文轻量分词（英文按词、中文按 2-gram + 整词短语） */
export function tokenize(text: string): string[] {
  const s = String(text ?? '').toLowerCase();
  const tokens: string[] = [];
  const eng = s.match(/[a-z0-9_]+/g);
  if (eng) tokens.push(...eng.filter((w) => w.length >= 2));

  const zhRuns = s.match(/[\u4e00-\u9fff]+/g);
  if (zhRuns) {
    for (const run of zhRuns) {
      if (run.length === 1) {
        if (!STOP_WORDS.has(run)) tokens.push(run);
        continue;
      }
      if (run.length <= 4 && !STOP_WORDS.has(run)) tokens.push(run);
      for (let i = 0; i < run.length - 1; i++) {
        const bg = run.slice(i, i + 2);
        if (!STOP_WORDS.has(bg[0]) || !STOP_WORDS.has(bg[1])) tokens.push(bg);
      }
    }
  }
  return tokens;
}

/** 仅按已达 max_order 的延迟揭晓边做双向实体等价类扩展 */
export function expandEntitiesWithDisclosures(
  seedIds: string[],
  edges: DisclosureEdge[],
  maxOrder: number,
): Set<string> {
  const unlocked = edges.filter((e) => e.reveal_order <= maxOrder);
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
  return visited;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

const SALIENCE_PRIOR: Record<MemoryRecord['salience'], number> = {
  milestone: 2.0,
  high: 1.2,
  normal: 0.4,
  low: 0,
};

/** L1 本地混合检索（BM25 + 实体揭晓打通 + 稀有度 + 时间桶均衡 + MMR + 盲区雷达） */
export function searchMemoriesL1(
  allMemories: MemoryRecord[],
  disclosureEdges: DisclosureEdge[],
  req: MemorySearchRequest,
): MemorySearchResult {
  const limit = Math.max(1, Math.min(req.limit ?? 8, 30));
  const sortBy = req.sort_by ?? 'hybrid';

  // 1. 硬门禁过滤：分支祖先链 + reveal_order 防剧透 + 类型过滤
  const visible = allMemories.filter((m) => {
    if (!m.pinned && !req.ancestor_rev_ids.has(m.created_rev_id)) return false;
    if (m.reveal_order > req.max_order) return false;
    if (req.kinds?.length && !req.kinds.includes(m.kind)) return false;
    return true;
  });

  if (visible.length === 0) {
    return {
      hits: [],
      mode: 'fallback_local',
      degrade_reasons: [],
      radar: '可见记忆库为空（0 条命中）',
    };
  }

  // 2. 延迟揭晓实体扩展
  const expandedEntities = req.entity_ids?.length
    ? expandEntitiesWithDisclosures(req.entity_ids, disclosureEdges, req.max_order)
    : new Set<string>();

  // 3. 构建 BM25 统计
  const docTokens = visible.map((m) =>
    tokenize(`${m.summary} ${m.full_text ?? ''} ${m.concepts.join(' ')} ${m.source_detail}`),
  );
  const docTokenSets = docTokens.map((ts) => new Set(ts));
  const avgDl = docTokens.reduce((s, ts) => s + ts.length, 0) / Math.max(1, visible.length);
  const df = new Map<string, number>();
  for (const set of docTokenSets) {
    for (const t of set) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const queryTokens = [...new Set(tokenize(req.query))];
  const N = visible.length;
  const k1 = 1.2;
  const b = 0.75;

  // 4. 逐条打分
  const scored: MemorySearchHit[] = [];
  for (let i = 0; i < visible.length; i++) {
    const m = visible[i];
    const ts = docTokens[i];
    const tf = new Map<string, number>();
    for (const t of ts) tf.set(t, (tf.get(t) ?? 0) + 1);

    let bm25 = 0;
    let rarityBoost = 0;
    for (const qt of queryTokens) {
      const f = tf.get(qt) ?? 0;
      if (!f) continue;
      const docFreq = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      bm25 += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * ts.length) / Math.max(1, avgDl)));
      if (docFreq <= 2) rarityBoost += 1.5;
    }

    const reasons: string[] = [];
    if (bm25 > 0) reasons.push(`BM25:${bm25.toFixed(2)}`);

    let entityScore = 0;
    if (expandedEntities.size > 0) {
      const matchCount = [...new Set([...m.owner_ids, ...m.entity_ids])].filter((id) =>
        expandedEntities.has(id),
      ).length;
      if (matchCount > 0) {
        entityScore = 2.2 * matchCount;
        reasons.push(`实体命中:${matchCount}`);
      }
    }

    const prior = SALIENCE_PRIOR[m.salience] + (m.pinned ? 1.5 : 0);
    if (m.pinned) reasons.push('铭刻');

    const total =
      sortBy === 'rarity'
        ? rarityBoost * 2.5 + bm25 * 0.8 + entityScore
        : bm25 + entityScore + prior + rarityBoost * 0.25;

    if (queryTokens.length === 0 && expandedEntities.size === 0) {
      scored.push({ memory: m, score: prior + m.reveal_order * 0.01, reasons: ['近况先验'] });
    } else if (bm25 > 0 || entityScore > 0 || (m.pinned && sortBy !== 'rarity')) {
      scored.push({ memory: m, score: total, reasons });
    }
  }

  scored.sort((a, b) => b.score - a.score || b.memory.reveal_order - a.memory.reveal_order);

  // 5. 时间桶均衡（diversity 模式或命中跨度大）+ MMR 去重
  let picked: MemorySearchHit[] = [];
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
    let round = 0;
    while (picked.length < limit && round < 10) {
      let added = false;
      for (const bk of buckets) {
        if (bk[round] && picked.length < limit) {
          picked.push(bk[round]);
          added = true;
        }
      }
      if (!added) break;
      round++;
    }
  } else {
    const idxById = new Map(visible.map((m, i) => [m.memory_id, i]));
    const selectedSets: Set<string>[] = [];
    for (const cand of scored) {
      if (picked.length >= limit) break;
      const tset = docTokenSets[idxById.get(cand.memory.memory_id)!];
      const dup = selectedSets.some((s) => jaccard(s, tset) > 0.72);
      if (dup && picked.length >= Math.floor(limit / 2)) continue;
      picked.push(cand);
      selectedSets.push(tset);
    }
  }

  // 6. lorecodex 风格盲区雷达
  const bucketDist = new Map<string, number>();
  for (const s of scored) {
    const label = s.memory.story_time ? s.memory.story_time.slice(0, 10) : `序${s.memory.reveal_order}`;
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
