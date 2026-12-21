import type {
  ChatMeta,
  MemoryRecord,
  MemoryVector,
  Revision,
  RunTrace,
  SceneRecord,
} from './schema';

export const MAX_RUN_TRACES_PER_CHAT = 30;

export interface WorldRepository {
  getChat(chatId: string): Promise<ChatMeta | null>;
  saveChat(meta: ChatMeta): Promise<void>;
  getRevision(revId: string): Promise<Revision | null>;
  findRevisionByFloorSwipe(
    chatId: string,
    floor: number,
    swipeId: number,
  ): Promise<Revision | null>;
  listRevisions(chatId: string): Promise<Revision[]>;
  saveRevision(rev: Revision, advanceHead?: boolean): Promise<void>;

  listMemories(
    chatId: string,
    filter?: { revIds?: Set<string>; maxRevealOrder?: number },
  ): Promise<MemoryRecord[]>;
  upsertMemories(records: MemoryRecord[]): Promise<void>;
  getVectorsByModel(chatId: string, model: string): Promise<MemoryVector[]>;
  upsertVectors(vectors: MemoryVector[]): Promise<void>;

  saveScene(scene: SceneRecord): Promise<void>;
  listScenes(chatId: string, revId?: string, limit?: number): Promise<SceneRecord[]>;
  saveRunTrace(trace: RunTrace): Promise<void>;
  listRunTraces(chatId: string, limit?: number): Promise<RunTrace[]>;
  gcOrphans(chatId: string, keepRevIds: Set<string>): Promise<void>;
}

// ── 版本树纯函数工具（所有 Repository 实现共用） ─────────────
export function collectAncestorRevIds(
  revisions: Revision[],
  headRevId: string | null,
): Set<string> {
  const byId = new Map(revisions.map((r) => [r.rev_id, r]));
  const result = new Set<string>();
  let cur = headRevId;
  while (cur && !result.has(cur)) {
    const rev = byId.get(cur);
    if (!rev) break;
    result.add(cur);
    cur = rev.parent_rev_id;
  }
  return result;
}

/** 删楼后寻址：沿当前 head 祖先链回退到 floor <= maxFloor 的最近节点 */
export function resolveRollbackOnDelete(
  revisions: Revision[],
  headRevId: string | null,
  maxFloor: number,
): Revision | null {
  const byId = new Map(revisions.map((r) => [r.rev_id, r]));
  const seen = new Set<string>();
  let cur = headRevId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const rev = byId.get(cur);
    if (!rev) break;
    if (rev.floor <= maxFloor) return rev;
    cur = rev.parent_rev_id;
  }
  return null;
}

/** 楼层编辑后寻址：沿当前 head 祖先链回退到该楼层之前的最近未受影响节点 */
export function resolveRollbackOnEdit(
  revisions: Revision[],
  headRevId: string | null,
  editedFloor: number,
  newContentHash: string,
): { target: Revision | null; invalidated: boolean } {
  const byId = new Map(revisions.map((r) => [r.rev_id, r]));
  const chain: Revision[] = [];
  const seen = new Set<string>();
  let cur = headRevId;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const rev = byId.get(cur);
    if (!rev) break;
    chain.push(rev);
    cur = rev.parent_rev_id;
  }
  const hitIndex = chain.findIndex((r) => r.floor === editedFloor);
  if (hitIndex < 0) return { target: chain[0] ?? null, invalidated: false };
  const hit = chain[hitIndex];
  if (hit.floor_content_hash === newContentHash) {
    return { target: chain[0] ?? null, invalidated: false };
  }
  // 回退到 editedFloor 节点的父节点（若无则 null）
  const parentId = hit.parent_rev_id;
  const target = parentId ? (byId.get(parentId) ?? null) : null;
  return { target, invalidated: true };
}

/** 纯内存实现（单元测试与无 IndexedDB 环境专用） */
export class MemoryWorldRepository implements WorldRepository {
  private chats = new Map<string, ChatMeta>();
  private revisions = new Map<string, Revision>();
  private memories = new Map<string, MemoryRecord>();
  private vectors = new Map<string, MemoryVector>();
  private scenes = new Map<string, SceneRecord>();
  private traces = new Map<string, RunTrace>();

  async getChat(chatId: string): Promise<ChatMeta | null> {
    const c = this.chats.get(chatId);
    return c ? structuredClone(c) : null;
  }

  async saveChat(meta: ChatMeta): Promise<void> {
    this.chats.set(meta.chat_id, structuredClone(meta));
  }

  async getRevision(revId: string): Promise<Revision | null> {
    const r = this.revisions.get(revId);
    return r ? structuredClone(r) : null;
  }

  async findRevisionByFloorSwipe(
    chatId: string,
    floor: number,
    swipeId: number,
  ): Promise<Revision | null> {
    let best: Revision | null = null;
    for (const r of this.revisions.values()) {
      if (r.chat_id === chatId && r.floor === floor && r.swipe_id === swipeId) {
        if (!best || r.created_at >= best.created_at) best = r;
      }
    }
    return best ? structuredClone(best) : null;
  }

  async listRevisions(chatId: string): Promise<Revision[]> {
    return [...this.revisions.values()]
      .filter((r) => r.chat_id === chatId)
      .sort((a, b) => a.floor - b.floor || a.created_at - b.created_at)
      .map((r) => structuredClone(r));
  }

  async saveRevision(rev: Revision, advanceHead = true): Promise<void> {
    this.revisions.set(rev.rev_id, structuredClone(rev));
    if (advanceHead) {
      const chat = this.chats.get(rev.chat_id);
      if (chat) {
        chat.head_rev_id = rev.rev_id;
        chat.updated_at = Date.now();
      }
    }
  }

  async listMemories(
    chatId: string,
    filter?: { revIds?: Set<string>; maxRevealOrder?: number },
  ): Promise<MemoryRecord[]> {
    return [...this.memories.values()]
      .filter((m) => {
        if (m.chat_id !== chatId) return false;
        if (filter?.revIds && !filter.revIds.has(m.created_rev_id)) return false;
        if (filter?.maxRevealOrder !== undefined && m.reveal_order > filter.maxRevealOrder) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.created_at - b.created_at)
      .map((m) => structuredClone(m));
  }

  async upsertMemories(records: MemoryRecord[]): Promise<void> {
    for (const rec of records) {
      this.memories.set(rec.memory_id, structuredClone(rec));
    }
  }

  async getVectorsByModel(chatId: string, model: string): Promise<MemoryVector[]> {
    return [...this.vectors.values()]
      .filter((v) => v.chat_id === chatId && v.model === model)
      .map((v) => structuredClone(v));
  }

  async upsertVectors(vectors: MemoryVector[]): Promise<void> {
    for (const v of vectors) {
      this.vectors.set(`${v.memory_id}::${v.model}`, structuredClone(v));
    }
  }

  async saveScene(scene: SceneRecord): Promise<void> {
    this.scenes.set(scene.scene_id, structuredClone(scene));
  }

  async listScenes(chatId: string, revId?: string, limit?: number): Promise<SceneRecord[]> {
    const arr = [...this.scenes.values()]
      .filter((s) => s.chat_id === chatId && (revId === undefined || s.rev_id === revId))
      .sort((a, b) => b.created_at - a.created_at);
    return (limit ? arr.slice(0, limit) : arr).map((s) => structuredClone(s));
  }

  async saveRunTrace(trace: RunTrace): Promise<void> {
    this.traces.set(trace.run_id, structuredClone(trace));
    const chatTraces = [...this.traces.values()]
      .filter((t) => t.chat_id === trace.chat_id)
      .sort((a, b) => b.created_at - a.created_at);
    for (const stale of chatTraces.slice(MAX_RUN_TRACES_PER_CHAT)) {
      this.traces.delete(stale.run_id);
    }
  }

  async listRunTraces(chatId: string, limit = MAX_RUN_TRACES_PER_CHAT): Promise<RunTrace[]> {
    return [...this.traces.values()]
      .filter((t) => t.chat_id === chatId)
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, limit)
      .map((t) => structuredClone(t));
  }

  async gcOrphans(chatId: string, keepRevIds: Set<string>): Promise<void> {
    for (const [id, r] of this.revisions) {
      if (r.chat_id === chatId && !keepRevIds.has(id)) this.revisions.delete(id);
    }
    const deadMemIds = new Set<string>();
    for (const [id, m] of this.memories) {
      if (m.chat_id === chatId && !keepRevIds.has(m.created_rev_id) && !m.pinned) {
        this.memories.delete(id);
        deadMemIds.add(id);
      }
    }
    for (const [key, v] of this.vectors) {
      if (v.chat_id === chatId && deadMemIds.has(v.memory_id)) this.vectors.delete(key);
    }
    for (const [id, s] of this.scenes) {
      if (s.chat_id === chatId && !keepRevIds.has(s.rev_id)) this.scenes.delete(id);
    }
  }
}
