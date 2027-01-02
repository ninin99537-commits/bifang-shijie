import { hashText, type EmbeddingConfig, type MemoryRecord, type MemoryRuntimeConfig, type MemoryVector } from '@/storage/schema';
import type { WorldRepository } from '@/storage/repository';
import { storedPublicAccess, takeRanked, type MemorySearchHit, type MemorySearchRequest } from './retrieval';

// ── 向量 Base64 编解码与余弦相似度 ────────────────────────────
export function encodeF32Base64(vec: number[] | Float32Array): string {
  const f32 = vec instanceof Float32Array ? vec : new Float32Array(vec);
  const bytes = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
  if (typeof btoa !== 'function') {
    return Buffer.from(bytes).toString('base64');
  }
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function decodeF32Base64(b64: string): Float32Array {
  let bytes: Uint8Array;
  if (typeof atob === 'function') {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    const buf = Buffer.from(b64, 'base64');
    // 复制独立对齐的 ArrayBuffer，防止 Buffer.pool 非 4 字节对齐导致 Float32Array RangeError
    bytes = new Uint8Array(buf.byteLength);
    bytes.set(buf);
  }
  const alignedLen = Math.floor(bytes.byteLength / 4) * 4;
  const alignedBuf =
    bytes.byteOffset % 4 === 0
      ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + alignedLen)
      : bytes.slice(0, alignedLen).buffer;
  return new Float32Array(alignedBuf);
}

const DECODED_VEC_CACHE_MAX = 2000;
const decodedVecCache = new Map<string, { encoded: string; vec: Float32Array }>();

function getDecodedVector(rec: MemoryVector): Float32Array {
  const key = `${rec.chat_id}::${rec.memory_id}::${rec.model}`;
  const cached = decodedVecCache.get(key);
  if (cached && cached.vec.length === rec.dimension && cached.encoded === rec.vec_f32b64) {
    decodedVecCache.delete(key);
    decodedVecCache.set(key, cached);
    return cached.vec;
  }
  const vec = decodeF32Base64(rec.vec_f32b64);
  decodedVecCache.set(key, { encoded: rec.vec_f32b64, vec });
  if (decodedVecCache.size > DECODED_VEC_CACHE_MAX) {
    const oldest = decodedVecCache.keys().next().value;
    if (oldest !== undefined) decodedVecCache.delete(oldest);
  }
  return vec;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = a.length;
  if (!len || len !== b.length) return 0;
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

// ── L2 Embedding ───────────────────────
function normalizeEmbeddingUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/\/embeddings$/i.test(clean)) return clean;
  if (/\/v\d+$/i.test(clean)) return `${clean}/embeddings`;
  return `${clean}/v1/embeddings`;
}

function linkAbortSignal(
  timeoutMs: number,
  timeoutMessage: string,
  external?: AbortSignal,
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();
  if (external?.aborted) {
    controller.abort(external.reason ?? new DOMException('已中断', 'AbortError'));
    return { controller, cleanup: () => {} };
  }
  const timer = setTimeout(() => controller.abort(new Error(timeoutMessage)), timeoutMs);
  const onAbort = () => controller.abort(external?.reason);
  if (external) external.addEventListener('abort', onAbort, { once: true });
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
  };
}

async function fetchEmbeddings(
  cfg: EmbeddingConfig,
  inputs: string[],
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<number[][]> {
  if (signal?.aborted) throw signal.reason ?? new DOMException('已中断', 'AbortError');
  const url = normalizeEmbeddingUrl(cfg.baseUrl);
  const { controller, cleanup } = linkAbortSignal(cfg.timeoutMs ?? 20_000, 'Embedding 超时', signal);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.apiKey.trim() ? { Authorization: `Bearer ${cfg.apiKey.trim()}` } : {}),
      },
      body: JSON.stringify({ model: cfg.model.trim(), input: inputs }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Embedding HTTP ${res.status}`);
    const data = (await res.json()) as {
      data?: Array<{ embedding: number[]; index?: number }>;
    };
    const rows = (data.data ?? []).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (rows.length !== inputs.length) throw new Error('Embedding 返回条数不匹配');
    return rows.map((r) => r.embedding);
  } finally {
    cleanup();
  }
}

const VIRTUAL_MEM_RE = /^(?:vrum|vthr):/;
const L2_MIN_SIMILARITY = 0.25;
const VIRTUAL_VEC_CACHE_MAX = 300;
const virtualVectorCache = new Map<string, MemoryVector>();

function isVirtualMemoryId(memoryId: string): boolean {
  return VIRTUAL_MEM_RE.test(memoryId);
}

export function clearVectorCaches(chatId?: string): void {
  for (const cache of [decodedVecCache, virtualVectorCache]) {
    if (!chatId) cache.clear();
    else for (const key of cache.keys()) if (key.startsWith(chatId + '::')) cache.delete(key);
  }
}

function buildMemoryEmbedText(m: MemoryRecord): string {
  const parts = [
    m.location?.trim(),
    m.summary.trim(),
    m.full_text?.trim(),
    m.key_dialogue?.trim(),
    m.concepts.length ? m.concepts.join(' ') : '',
    m.open_hooks?.length ? m.open_hooks.join(' ') : '',
  ].filter(Boolean);
  return parts.join(' ').trim() || 'memory';
}

const EMBED_BATCH_SIZE = 32;

interface VectorContext {
  chatId: string;
  repo: WorldRepository;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}

interface VectorInput {
  memory: MemoryRecord;
  text: string;
  fingerprint: string;
}

/** 请求与指纹共用同一份公开文本。记忆本身的 content_hash 不涵盖地点等检索字段。 */
function vectorInput(memory: MemoryRecord): VectorInput {
  const text = buildMemoryEmbedText(memory);
  return { memory, text, fingerprint: hashText(text) };
}

async function prepareIndex(
  { repo, chatId }: VectorContext,
  model: string,
  memories: readonly MemoryRecord[],
  dimension?: number,
) {
  const records = await repo.getVectorsByModel(chatId, model);
  const stored = new Map(records.map(v => [v.memory_id, v]));
  const current = new Map<string, MemoryVector>();
  const dirty: VectorInput[] = [];
  for (const memory of memories) {
    const id = memory.memory_id;
    const input = vectorInput(memory);
    const key = chatId + '::' + model + '::' + id;
    const virtual = isVirtualMemoryId(id);
    const record = virtual ? virtualVectorCache.get(key) : stored.get(id);
    if (!record || record.content_hash !== input.fingerprint ||
        (dimension !== undefined && record.dimension !== dimension)) {
      dirty.push(input);
      continue;
    }
    if (virtual) {
      virtualVectorCache.delete(key);
      virtualVectorCache.set(key, record);
    }
    current.set(id, record);
  }
  return { current, dirty };
}

async function indexBatches(
  { chatId, repo, fetchFn = fetch, signal }: VectorContext,
  config: EmbeddingConfig,
  inputs: VectorInput[],
  current?: Map<string, MemoryVector>,
): Promise<number> {
  const model = config.model.trim();
  let count = 0;
  for (let offset = 0; offset < inputs.length; offset += EMBED_BATCH_SIZE) {
    if (signal?.aborted) break;
    const batch = inputs.slice(offset, offset + EMBED_BATCH_SIZE);
    const vectors = await fetchEmbeddings(config, batch.map(item => item.text), fetchFn, signal);
    const persistent: MemoryVector[] = [];
    batch.forEach(({ memory, fingerprint }, i) => {
      const id = memory.memory_id;
      const record: MemoryVector = {
        chat_id: chatId, memory_id: id, model, dimension: vectors[i].length,
        content_hash: fingerprint, vec_f32b64: encodeF32Base64(vectors[i]), updated_at: Date.now(),
      };
      current?.set(id, record);
      if (isVirtualMemoryId(id)) {
        const key = chatId + '::' + model + '::' + id;
        virtualVectorCache.delete(key);
        virtualVectorCache.set(key, record);
        if (virtualVectorCache.size > VIRTUAL_VEC_CACHE_MAX) {
          const oldest = virtualVectorCache.keys().next().value;
          if (oldest !== undefined) virtualVectorCache.delete(oldest);
        }
      } else persistent.push(record);
    });
    if (persistent.length) await repo.upsertVectors(persistent);
    count += batch.length;
  }
  return count;
}

/** 落盘后只预热公开的真实记忆，虚拟条目仅在在线查询时驻留内存。 */
export async function prewarmMemoryVectors(opts: VectorContext & {
  memories: readonly MemoryRecord[];
  dimension?: number;
  config?: MemoryRuntimeConfig;
}): Promise<number> {
  const config = opts.config?.embedding;
  if (!config?.baseUrl.trim() || !config.model.trim()) return 0;
  const { projectMemory } = await storedPublicAccess(opts.repo, opts.chatId);
  const memories = opts.memories.filter(m => !isVirtualMemoryId(m.memory_id)).flatMap(projectMemory);
  if (!memories.length) return 0;
  const { dirty } = await prepareIndex(opts, config.model.trim(), memories, opts.dimension);
  return indexBatches(opts, config, dirty);
}

/** 使用已经按本次查询投影的公开副本。后台补算只写库，不改变本次可评分的向量集合。 */
export async function searchMemoryVectors(opts: VectorContext & {
  config: EmbeddingConfig;
  query: string;
  memories: readonly MemoryRecord[];
  maxInlineEmbed?: number;
  limit: number;
  reserve?: MemorySearchRequest['reserve'];
}): Promise<MemorySearchHit[]> {
  const { config, memories } = opts;
  const [raw] = await fetchEmbeddings(config, [opts.query], opts.fetchFn ?? fetch, opts.signal);
  const query = new Float32Array(raw);
  const { current, dirty } = await prepareIndex(opts, config.model.trim(), memories, query.length);
  const inline = Math.max(0, opts.maxInlineEmbed ?? EMBED_BATCH_SIZE);
  if (dirty.length > inline) {
    dirty.sort(({ memory: a }, { memory: b }) => b.reveal_order - a.reveal_order || b.created_at - a.created_at);
  }
  await indexBatches(opts, config, dirty.slice(0, inline), current);
  const backlog = dirty.slice(inline).filter(item => !isVirtualMemoryId(item.memory.memory_id));
  if (backlog.length && !opts.signal?.aborted) {
    void indexBatches({ chatId: opts.chatId, repo: opts.repo, fetchFn: opts.fetchFn }, config, backlog)
      .catch(() => undefined);
  }
  const hits: MemorySearchHit[] = [];
  for (const memory of memories) {
    const record = current.get(memory.memory_id);
    if (!record || record.dimension !== query.length) continue;
    const score = cosineSimilarity(query, getDecodedVector(record));
    if (score >= L2_MIN_SIMILARITY) hits.push({ memory, score, reasons: ['vec:' + score.toFixed(2)] });
  }
  return takeRanked(hits.sort((a, b) => b.score - a.score), opts.limit, opts.reserve);
}
