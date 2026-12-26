import { ChatBackupSchema, ChatSwitchesSchema } from './schema';
import type {
  ChatBackup,
  ChatMeta,
  MemoryRecord,
  MemoryVector,
  Revision,
  RunTrace,
  SceneRecord,
} from './schema';

export const MAX_RUN_TRACES_PER_CHAT = 30;

export interface GcResult {
  deletedRevisions: number;
  deletedMemories: number;
  deletedScenes: number;
}

export interface SyncPullCommitPayload {
  chat: ChatMeta;
  revisions: Revision[];
  headRev: Revision | null;
  memories: MemoryRecord[];
  deleteMemoryIds?: string[];
  scenes: SceneRecord[];
}

export interface WorldRepository {
  getChat(chatId: string): Promise<ChatMeta | null>;
  saveChat(meta: ChatMeta): Promise<void>;
  getRevision(revId: string): Promise<Revision | null>;
  findRevisionByFloorSwipe(
    chatId: string,
    floor: number,
    swipeId: number,
    branchRevIds?: Set<string>,
  ): Promise<Revision | null>;
  listRevisions(chatId: string): Promise<Revision[]>;
  saveRevision(rev: Revision, advanceHead?: boolean): Promise<void>;

  listMemories(
    chatId: string,
    filter?: { revIds?: Set<string>; maxRevealOrder?: number },
  ): Promise<MemoryRecord[]>;
  upsertMemories(records: MemoryRecord[]): Promise<void>;
  deleteMemory(chatId: string, memoryId: string): Promise<void>;
  getVectorsByModel(chatId: string, model: string): Promise<MemoryVector[]>;
  upsertVectors(vectors: MemoryVector[]): Promise<void>;

  saveScene(scene: SceneRecord): Promise<void>;
  listScenes(
    chatId: string,
    revId?: string,
    limit?: number,
    revIds?: Set<string>,
  ): Promise<SceneRecord[]>;
  saveRunTrace(trace: RunTrace): Promise<void>;
  listRunTraces(chatId: string, limit?: number): Promise<RunTrace[]>;
  clearRunTraces(chatId: string): Promise<void>;
  gcOrphans(chatId: string, keepRevIds: Set<string>): Promise<GcResult>;
  resetChatData(chatId: string, clearedAfterFloor: number | null): Promise<void>;
  exportChatBundle(chatId: string): Promise<ChatBackup | null>;
  importChatBundle(bundle: ChatBackup): Promise<void>;
  /** 单事务原子提交跨端同步拉取结果（含删除对账） */
  commitSyncPull(payload: SyncPullCommitPayload): Promise<void>;
}

export function normalizeChatMeta(meta: ChatMeta): ChatMeta {
  const switches = ChatSwitchesSchema.safeParse({
    ...ChatSwitchesSchema.parse({}),
    ...(meta.switches ?? {}),
  });
  return {
    ...meta,
    world_baseline: typeof meta.world_baseline === 'string' ? meta.world_baseline : '',
    switches: switches.success ? switches.data : ChatSwitchesSchema.parse({}),
    sync_cursor:
      meta.sync_cursor && typeof meta.sync_cursor === 'object' ? { ...meta.sync_cursor } : {},
  };
}

export function normalizeMemoryRecord(rec: MemoryRecord): MemoryRecord {
  return {
    ...rec,
    owner_ids: Array.isArray(rec.owner_ids) ? rec.owner_ids : [],
    entity_ids: Array.isArray(rec.entity_ids) ? rec.entity_ids : [],
    focal_entity_ids: Array.isArray(rec.focal_entity_ids) ? rec.focal_entity_ids : [],
    concepts: Array.isArray(rec.concepts) ? rec.concepts : [],
    open_hooks: Array.isArray(rec.open_hooks) ? rec.open_hooks : [],
    ...(Array.isArray(rec.propagation_path) ? { propagation_path: rec.propagation_path } : {}),
  };
}

/** 统一归一快照默认值：以 ...s 保留所有新增快照字段（含 backstage_clock 等），避免漏列导致静默丢失 */
export function normalizeRevision(rev: Revision): Revision {
  const s = (rev.snapshot ?? {}) as Partial<Revision['snapshot']>;
  const entities = (Array.isArray(s.entities) ? s.entities : []).map((raw) => ({
    ...raw,
    aliases: Array.isArray(raw.aliases) ? raw.aliases : [],
    merged_from_ids: Array.isArray(raw.merged_from_ids) ? raw.merged_from_ids : [],
    locked_fields: Array.isArray(raw.locked_fields) ? raw.locked_fields : [],
    state: {
      ...raw.state,
      location_region_id: raw.state?.location_region_id ?? null,
      location_detail: raw.state?.location_detail ?? '',
      doing: raw.state?.doing ?? '',
      mood_state: raw.state?.mood_state ?? '',
      next_intent: raw.state?.next_intent ?? '',
      core_changed_at_time: raw.state?.core_changed_at_time ?? '',
      core_stagnant_rounds: raw.state?.core_stagnant_rounds ?? 0,
      changed_fields: Array.isArray(raw.state?.changed_fields) ? raw.state.changed_fields : [],
    },
  }));
  const relations = (Array.isArray(s.relations) ? s.relations : []).map((rel) => ({
    ...rel,
    summary: rel.summary ?? '',
    tags: Array.isArray(rel.tags) ? rel.tags : [],
    modifiers: Array.isArray(rel.modifiers) ? rel.modifiers : [],
    history_points: Array.isArray(rel.history_points) ? rel.history_points : [],
  }));
  return {
    ...rev,
    snapshot: {
      ...s,
      entities,
      metrics: Array.isArray(s.metrics) ? s.metrics : [],
      threads: Array.isArray(s.threads) ? s.threads : [],
      relations,
      rumors: Array.isArray(s.rumors) ? s.rumors : [],
      disclosure_edges: Array.isArray(s.disclosure_edges) ? s.disclosure_edges : [],
      continuation_points: Array.isArray(s.continuation_points) ? s.continuation_points : [],
      items: Array.isArray(s.items) ? s.items : [],
      clues: Array.isArray(s.clues) ? s.clues : [],
      skills: Array.isArray(s.skills) ? s.skills : [],
      last_round_highlights: Array.isArray(s.last_round_highlights) ? s.last_round_highlights : [],
      last_faction_turn_day: s.last_faction_turn_day ?? null,
    },
  };
}

/** 分支级双时态失效判定：兼容旧单值 invalidated_rev_id 与多分支数组 invalidated_rev_ids */
export function isMemoryInvalidatedInBranch(
  m: Pick<MemoryRecord, 'invalidated_rev_id' | 'invalidated_rev_ids'>,
  ancestorRevIds?: Set<string>,
): boolean {
  const ids: string[] = [];
  if (m.invalidated_rev_id) ids.push(m.invalidated_rev_id);
  if (Array.isArray(m.invalidated_rev_ids)) {
    for (const id of m.invalidated_rev_ids) if (id) ids.push(id);
  }
  if (ids.length === 0) return false;
  if (!ancestorRevIds) return true;
  return ids.some((id) => ancestorRevIds.has(id));
}

/** GC 清理孤儿分支失效锚点，返回是否有字段变更 */
export function pruneInvalidatedRevs(m: MemoryRecord, keepRevIds: Set<string>): boolean {
  let dirty = false;
  if (m.invalidated_rev_id && !keepRevIds.has(m.invalidated_rev_id)) {
    m.invalidated_rev_id = null;
    dirty = true;
  }
  if (Array.isArray(m.invalidated_rev_ids)) {
    const next = m.invalidated_rev_ids.filter((id) => keepRevIds.has(id));
    if (next.length !== m.invalidated_rev_ids.length) {
      m.invalidated_rev_ids = next.length > 0 ? next : undefined;
      dirty = true;
    }
    if (!m.invalidated_rev_id && next.length > 0) {
      m.invalidated_rev_id = next[next.length - 1];
      dirty = true;
    }
  }
  return dirty;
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
  if (hitIndex < 0) {
    // 编辑了未单独建 Revision 的楼层（如用户发言楼或被跳过的 AI 楼层）：
    // 若祖先链中存在 floor > editedFloor 的后续推演，必须回退至最近一个 floor < editedFloor 的未受影响祖先
    const hasLaterRev = chain.some((r) => r.floor > editedFloor);
    if (!hasLaterRev) return { target: chain[0] ?? null, invalidated: false };
    const earlier = chain.find((r) => r.floor < editedFloor) ?? null;
    return { target: earlier, invalidated: true };
  }
  const hit = chain[hitIndex];
  if (hit.floor_content_hash === newContentHash) {
    return { target: chain[0] ?? null, invalidated: false };
  }
  // 统一回退到 floor < editedFloor 的最近未受影响祖先（防止同楼层多节点时仅退一步仍残留脏数据）
  const target = chain.find((r) => r.floor < editedFloor) ?? null;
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
    if (!c) return null;
    return normalizeChatMeta(structuredClone(c));
  }

  async saveChat(meta: ChatMeta): Promise<void> {
    this.chats.set(meta.chat_id, structuredClone(meta));
  }

  async getRevision(revId: string): Promise<Revision | null> {
    const r = this.revisions.get(revId);
    return r ? normalizeRevision(structuredClone(r)) : null;
  }

  async findRevisionByFloorSwipe(
    chatId: string,
    floor: number,
    swipeId: number,
    branchRevIds?: Set<string>,
  ): Promise<Revision | null> {
    let best: Revision | null = null;
    for (const r of this.revisions.values()) {
      if (r.chat_id !== chatId || r.floor !== floor || r.swipe_id !== swipeId) continue;
      if (branchRevIds && !branchRevIds.has(r.rev_id)) continue;
      if (!best || r.created_at >= best.created_at) best = r;
    }
    return best ? normalizeRevision(structuredClone(best)) : null;
  }

  async listRevisions(chatId: string): Promise<Revision[]> {
    return [...this.revisions.values()]
      .filter((r) => r.chat_id === chatId)
      .sort((a, b) => a.floor - b.floor || a.created_at - b.created_at)
      .map((r) => normalizeRevision(structuredClone(r)));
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
        if (filter?.revIds && m.created_rev_id && !filter.revIds.has(m.created_rev_id)) {
          return false;
        }
        if (filter?.maxRevealOrder !== undefined && m.reveal_order > filter.maxRevealOrder) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.created_at - b.created_at)
      .map((m) => normalizeMemoryRecord(structuredClone(m)));
  }

  async upsertMemories(records: MemoryRecord[]): Promise<void> {
    for (const rec of records) {
      this.memories.set(rec.memory_id, structuredClone(rec));
    }
  }

  async deleteMemory(chatId: string, memoryId: string): Promise<void> {
    const existing = this.memories.get(memoryId);
    if (existing && existing.chat_id === chatId) {
      this.memories.delete(memoryId);
    }
    for (const [key, v] of this.vectors) {
      if (v.chat_id === chatId && v.memory_id === memoryId) {
        this.vectors.delete(key);
      }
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

  async listScenes(
    chatId: string,
    revId?: string,
    limit?: number,
    revIds?: Set<string>,
  ): Promise<SceneRecord[]> {
    if (limit !== undefined && limit <= 0) return [];
    const arr = [...this.scenes.values()]
      .filter(
        (s) =>
          s.chat_id === chatId &&
          (revId === undefined || s.rev_id === revId) &&
          (!revIds || revIds.has(s.rev_id)),
      )
      .sort((a, b) => b.created_at - a.created_at);
    return (limit !== undefined ? arr.slice(0, limit) : arr).map((s) => structuredClone(s));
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

  async clearRunTraces(chatId: string): Promise<void> {
    for (const [id, t] of this.traces) {
      if (t.chat_id === chatId) this.traces.delete(id);
    }
  }

  async gcOrphans(chatId: string, keepRevIds: Set<string>): Promise<GcResult> {
    let deletedRevisions = 0;
    let deletedMemories = 0;
    let deletedScenes = 0;
    for (const [id, r] of this.revisions) {
      if (r.chat_id === chatId && !keepRevIds.has(id)) {
        this.revisions.delete(id);
        deletedRevisions++;
      }
    }
    const liveMemIds = new Set<string>();
    for (const [id, m] of this.memories) {
      if (m.chat_id !== chatId) continue;
      if (m.created_rev_id && !keepRevIds.has(m.created_rev_id)) {
        this.memories.delete(id);
        deletedMemories++;
      } else {
        liveMemIds.add(id);
        pruneInvalidatedRevs(m, keepRevIds);
      }
    }
    for (const [key, v] of this.vectors) {
      if (v.chat_id === chatId && !liveMemIds.has(v.memory_id)) this.vectors.delete(key);
    }
    for (const [id, s] of this.scenes) {
      if (s.chat_id === chatId && !keepRevIds.has(s.rev_id)) {
        this.scenes.delete(id);
        deletedScenes++;
      }
    }
    return { deletedRevisions, deletedMemories, deletedScenes };
  }

  async resetChatData(chatId: string, clearedAfterFloor: number | null): Promise<void> {
    for (const [id, r] of this.revisions) {
      if (r.chat_id === chatId) this.revisions.delete(id);
    }
    for (const [id, m] of this.memories) {
      if (m.chat_id === chatId) this.memories.delete(id);
    }
    for (const [k, v] of this.vectors) {
      if (v.chat_id === chatId) this.vectors.delete(k);
    }
    for (const [id, s] of this.scenes) {
      if (s.chat_id === chatId) this.scenes.delete(id);
    }
    for (const [id, t] of this.traces) {
      if (t.chat_id === chatId) this.traces.delete(id);
    }
    const existing = this.chats.get(chatId);
    if (existing) {
      existing.head_rev_id = null;
      existing.cleared_after_floor = clearedAfterFloor;
      existing.world_baseline = '';
      existing.bootstrapped_at = null;
      existing.sync_cursor = {};
      delete existing.comm_speed;
      existing.updated_at = Date.now();
    }
  }

  async exportChatBundle(chatId: string): Promise<ChatBackup | null> {
    const chat = await this.getChat(chatId);
    if (!chat) return null;
    const revisions = await this.listRevisions(chatId);
    const memories = await this.listMemories(chatId);
    const scenes = await this.listScenes(chatId);
    return {
      version: 1,
      exported_at: Date.now(),
      chat,
      revisions,
      memories,
      scenes,
    };
  }

  async importChatBundle(bundle: ChatBackup): Promise<void> {
    const valid = ChatBackupSchema.parse(bundle);
    const chatId = valid.chat.chat_id;
    // 校验跨聊天主键冲突，避免导入篡改或克隆备份时劫持其他聊天的数据
    for (const r of valid.revisions) {
      const ex = this.revisions.get(r.rev_id);
      if (ex && ex.chat_id !== chatId) {
        throw new Error(`备份校验失败：版本 ${r.rev_id} 属于其他聊天`);
      }
    }
    for (const m of valid.memories) {
      const ex = this.memories.get(m.memory_id);
      if (ex && ex.chat_id !== chatId) {
        throw new Error(`备份校验失败：记忆 ${m.memory_id} 属于其他聊天`);
      }
    }
    for (const s of valid.scenes) {
      const ex = this.scenes.get(s.scene_id);
      if (ex && ex.chat_id !== chatId) {
        throw new Error(`备份校验失败：场景 ${s.scene_id} 属于其他聊天`);
      }
    }
    await this.resetChatData(chatId, valid.chat.cleared_after_floor ?? null);
    this.chats.set(chatId, normalizeChatMeta(structuredClone(valid.chat)));
    for (const r of valid.revisions) {
      this.revisions.set(r.rev_id, normalizeRevision(structuredClone(r)));
    }
    for (const m of valid.memories) {
      this.memories.set(m.memory_id, normalizeMemoryRecord(structuredClone(m)));
    }
    for (const s of valid.scenes) this.scenes.set(s.scene_id, structuredClone(s));
  }

  async commitSyncPull(payload: SyncPullCommitPayload): Promise<void> {
    const chatId = payload.chat.chat_id;
    for (const r of payload.revisions) {
      this.revisions.set(r.rev_id, normalizeRevision(structuredClone(r)));
    }
    if (payload.headRev) {
      this.revisions.set(payload.headRev.rev_id, normalizeRevision(structuredClone(payload.headRev)));
    }
    for (const delId of payload.deleteMemoryIds ?? []) {
      const ex = this.memories.get(delId);
      if (ex && ex.chat_id === chatId) {
        this.memories.delete(delId);
        for (const [k, v] of this.vectors) {
          if (v.chat_id === chatId && v.memory_id === delId) this.vectors.delete(k);
        }
      }
    }
    for (const m of payload.memories) {
      this.memories.set(m.memory_id, normalizeMemoryRecord(structuredClone(m)));
    }
    for (const s of payload.scenes) {
      this.scenes.set(s.scene_id, structuredClone(s));
    }
    this.chats.set(chatId, normalizeChatMeta(structuredClone(payload.chat)));
  }
}
