import type { DisclosureEdge, MemoryRecord, MemoryVector } from '@/storage/schema';
import type { WorldRepository } from '@/storage/repository';
import {
  searchMemoriesL1,
  type MemorySearchHit,
  type MemorySearchRequest,
  type MemorySearchResult,
} from './retrieval';

// ── 外部增强层配置 ───────────────────────────────────────────
export interface EmbeddingConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
}

export interface DecisionsConfig {
  baseUrl: string;
  keysRaw: string; // 多 Key 池：换行 / 逗号 / 分号分隔，支持 # 注释行
  model: string;
  timeoutMs?: number;
}

export interface MemoryRuntimeConfig {
  embedding?: EmbeddingConfig;
  decisions?: DecisionsConfig;
}

// ── 向量 Base64 编解码与余弦相似度 ────────────────────────────
export function encodeF32Base64(vec: number[] | Float32Array): string {
  const f32 = vec instanceof Float32Array ? vec : new Float32Array(vec);
  const bytes = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
}

export function decodeF32Base64(b64: string): Float32Array {
  let bytes: Uint8Array;
  if (typeof atob === 'function') {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    const buf = Buffer.from(b64, 'base64');
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

// ── L2 Embedding（增量指纹 + RRF 融合） ───────────────────────
function normalizeEmbeddingUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/\/embeddings$/i.test(clean)) return clean;
  if (/\/v\d+$/i.test(clean)) return `${clean}/embeddings`;
  return `${clean}/v1/embeddings`;
}

async function fetchEmbeddings(
  cfg: EmbeddingConfig,
  inputs: string[],
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<number[][]> {
  const url = normalizeEmbeddingUrl(cfg.baseUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('Embedding 超时')), cfg.timeoutMs ?? 20_000);
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey.trim() ? { Authorization: `Bearer ${cfg.apiKey.trim()}` } : {}),
      },
      body: JSON.stringify({ model: cfg.model.trim(), input: inputs }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`Embedding HTTP ${res.status}`);
    const data = (await res.json()) as {
      data?: Array<{ embedding: number[]; index?: number }>;
    };
    const rows = (data.data ?? []).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (rows.length !== inputs.length) throw new Error('Embedding 返回条数不匹配');
    return rows.map((r) => r.embedding);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export function rrfFuse(
  l1Hits: MemorySearchHit[],
  l2Hits: MemorySearchHit[],
  k = 60,
): MemorySearchHit[] {
  const map = new Map<string, { hit: MemorySearchHit; score: number }>();
  const add = (hits: MemorySearchHit[], tag: string) => {
    hits.forEach((h, idx) => {
      const id = h.memory.memory_id;
      const contrib = 1 / (k + idx + 1);
      const prev = map.get(id);
      if (prev) {
        prev.score += contrib;
        prev.hit.reasons = [...prev.hit.reasons, tag];
      } else {
        map.set(id, { hit: { memory: h.memory, score: contrib, reasons: [...h.reasons, tag] }, score: contrib });
      }
    });
  };
  add(l1Hits, 'L1');
  add(l2Hits, 'L2');
  return [...map.values()]
    .map((x) => ({ ...x.hit, score: x.score }))
    .sort((a, b) => b.score - a.score);
}

// ── L3 Gemini Decisions 多 Key 池（轮询 + 冷却故障切换） ──────
export function parseDecisionKeys(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const clean = line.replace(/#.*$/, '').trim();
    if (!clean) continue;
    for (const part of clean.split(/[,;，；]/)) {
      const k = part.trim();
      if (k && !seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
  }
  return out;
}

export class DecisionKeyPool {
  private cursor = 0;
  private cooldowns = new Map<string, number>();

  acquire(keys: string[], now = Date.now()): string | null {
    if (keys.length === 0) return null;
    for (let i = 0; i < keys.length; i++) {
      const idx = (this.cursor + i) % keys.length;
      const key = keys[idx];
      const until = this.cooldowns.get(key) ?? 0;
      if (now >= until) {
        this.cursor = (idx + 1) % keys.length;
        return key;
      }
    }
    return null;
  }

  cool(key: string, ms: number, now = Date.now()): void {
    this.cooldowns.set(key, now + ms);
  }
}

const defaultKeyPool = new DecisionKeyPool();

async function rerankWithDecisions(
  cfg: DecisionsConfig,
  query: string,
  candidates: MemorySearchHit[],
  fetchFn: typeof fetch,
  keyPool: DecisionKeyPool,
  signal?: AbortSignal,
): Promise<MemorySearchHit[]> {
  const keys = parseDecisionKeys(cfg.keysRaw);
  if (!keys.length || !cfg.baseUrl.trim() || !cfg.model.trim()) {
    throw new Error('Decisions Key 池或地址为空');
  }
  const base = cfg.baseUrl.trim().replace(/\/+$/, '');
  const endpoint = /\/decisions$/i.test(base) ? base : `${base}/v1beta/decisions`;
  const scored = new Map<string, { score: number; confidence: number }>();

  // 按 ≤15 题分批并行打分
  for (let offset = 0; offset < candidates.length; offset += 15) {
    const batch = candidates.slice(offset, offset + 15);
    const questions: Record<string, unknown> = {};
    batch.forEach((h, i) => {
      questions[`q${i}`] = {
        type: 'score',
        max_score: 3,
        prompt: `记忆「${h.memory.summary}」对当前查询有多相关？0=无关 1=略关 2=相关 3=关键`,
      };
    });

    let answered = false;
    let lastErr = '';
    for (let attempt = 0; attempt < Math.max(1, keys.length); attempt++) {
      const key = keyPool.acquire(keys);
      if (!key) {
        lastErr = '全部 Decisions Key 冷却中';
        break;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('Decisions 超时')), cfg.timeoutMs ?? 12_000);
      const onAbort = () => ctrl.abort(signal?.reason);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        const res = await fetchFn(`${endpoint}?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: cfg.model.trim(),
            input: `查询意图：${query}`,
            questions,
          }),
          signal: ctrl.signal,
        });
        if (res.status === 429) {
          keyPool.cool(key, 60_000);
          lastErr = 'HTTP 429 限流';
          continue;
        }
        if (res.status === 401 || res.status === 403) {
          keyPool.cool(key, 300_000);
          lastErr = `HTTP ${res.status} 鉴权失败`;
          continue;
        }
        if (!res.ok) {
          lastErr = `Decisions HTTP ${res.status}`;
          break;
        }
        const data = (await res.json()) as {
          answers?: Record<string, { score?: number; confidence?: number }>;
        };
        const answers = data.answers ?? {};
        batch.forEach((h, i) => {
          const ans = answers[`q${i}`];
          if (ans && typeof ans.score === 'number' && Number.isFinite(ans.score)) {
            scored.set(h.memory.memory_id, {
              score: ans.score,
              confidence: typeof ans.confidence === 'number' ? ans.confidence : 0,
            });
          }
        });
        answered = true;
        break;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }
    if (!answered) throw new Error(lastErr || 'Decisions 精排失败');
  }

  return candidates
    .map((h) => {
      const s = scored.get(h.memory.memory_id);
      if (!s) return h;
      return {
        ...h,
        score: s.score * 10 + s.confidence + h.score,
        reasons: [...h.reasons, `L3:${s.score}`],
      };
    })
    .sort((a, b) => b.score - a.score);
}

// ── 统一三路满配 + 逐级优雅降级入口 ──────────────────────────
export interface HybridSearchOptions {
  chatId: string;
  repo: WorldRepository;
  allMemories: MemoryRecord[];
  disclosureEdges: DisclosureEdge[];
  request: MemorySearchRequest;
  config?: MemoryRuntimeConfig;
  fetchFn?: typeof fetch;
  keyPool?: DecisionKeyPool;
  signal?: AbortSignal;
}

export async function searchMemoriesHybrid(opts: HybridSearchOptions): Promise<MemorySearchResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const keyPool = opts.keyPool ?? defaultKeyPool;
  const limit = Math.max(1, Math.min(opts.request.limit ?? 8, 30));
  const degradeReasons: string[] = [];

  // L1 永远先跑，作为保底与粗排候选
  const l1 = searchMemoriesL1(opts.allMemories, opts.disclosureEdges, {
    ...opts.request,
    limit: Math.max(limit * 2, 16),
  });
  const visibleMems = opts.allMemories.filter(
    (m) =>
      (m.pinned || opts.request.ancestor_rev_ids.has(m.created_rev_id)) &&
      m.reveal_order <= opts.request.max_order &&
      (!opts.request.kinds?.length || opts.request.kinds.includes(m.kind)),
  );

  // L2 Embedding（增量指纹）
  const embCfg = opts.config?.embedding;
  let l2Ok = false;
  let l2Hits: MemorySearchHit[] = [];
  if (
    embCfg?.baseUrl?.trim() &&
    embCfg.model.trim() &&
    opts.request.query.trim() &&
    visibleMems.length > 0
  ) {
    try {
      const existing = await opts.repo.getVectorsByModel(opts.chatId, embCfg.model.trim());
      const vecByMemId = new Map(existing.map((v) => [v.memory_id, v]));
      const dirty = visibleMems.filter(
        (m) => vecByMemId.get(m.memory_id)?.content_hash !== m.content_hash,
      );
      if (dirty.length > 0) {
        const texts = dirty.map((m) => `${m.summary} ${m.full_text ?? ''}`.trim());
        const encoded = await fetchEmbeddings(embCfg, texts, fetchFn, opts.signal);
        const toSave: MemoryVector[] = dirty.map((m, idx) => ({
          memory_id: m.memory_id,
          model: embCfg.model.trim(),
          chat_id: opts.chatId,
          dimension: encoded[idx].length,
          content_hash: m.content_hash,
          vec_f32b64: encodeF32Base64(encoded[idx]),
          updated_at: Date.now(),
        }));
        await opts.repo.upsertVectors(toSave);
        for (const v of toSave) vecByMemId.set(v.memory_id, v);
      }

      const [qVecRaw] = await fetchEmbeddings(embCfg, [opts.request.query], fetchFn, opts.signal);
      const qVec = new Float32Array(qVecRaw);
      l2Hits = visibleMems
        .map((m) => {
          const rec = vecByMemId.get(m.memory_id);
          if (!rec) return null;
          const sim = cosineSimilarity(qVec, decodeF32Base64(rec.vec_f32b64));
          return { memory: m, score: sim, reasons: [`vec:${sim.toFixed(2)}`] } as MemorySearchHit;
        })
        .filter((x): x is MemorySearchHit => Boolean(x))
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(limit * 2, 16));
      l2Ok = true;
    } catch (err) {
      degradeReasons.push(`L2降级: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  let candidates = l2Ok ? rrfFuse(l1.hits, l2Hits) : l1.hits;

  // L3 Gemini Decisions 精排
  const decCfg = opts.config?.decisions;
  let l3Ok = false;
  if (
    decCfg?.baseUrl?.trim() &&
    decCfg.model.trim() &&
    parseDecisionKeys(decCfg.keysRaw).length > 0 &&
    opts.request.query.trim() &&
    candidates.length > 0
  ) {
    try {
      candidates = await rerankWithDecisions(
        decCfg,
        opts.request.query,
        candidates.slice(0, 15),
        fetchFn,
        keyPool,
        opts.signal,
      );
      l3Ok = true;
    } catch (err) {
      degradeReasons.push(`L3降级: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const mode: MemorySearchResult['mode'] =
    l2Ok && l3Ok
      ? 'full'
      : l2Ok && !l3Ok
        ? 'degraded_no_l3'
        : !l2Ok && l3Ok
          ? 'degraded_no_l2'
          : 'fallback_local';

  return {
    hits: candidates.slice(0, limit),
    mode,
    degrade_reasons: degradeReasons,
    radar: `${l1.radar}｜通道=${mode}`,
  };
}
