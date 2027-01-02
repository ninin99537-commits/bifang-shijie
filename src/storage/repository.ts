import { normalizeClues } from './clues';
import {
  ChatBackupSchema,
  ChatSwitchesSchema,
  completeBranchIds,
  prepareDirectorLedgerWrite,
  createDefaultChatMeta,
  DirectorLedgerRecordSchema,
  extractRevisionHeader,
  hashText,
} from './schema';
import type {
  BootstrapTemplate,
  ChatBackup,
  ChatMeta,
  DirectorLedgerRecord,
  DirectorLedgerSaveOptions,
  MemoryRecord,
  MemoryVector,
  Revision,
  RevisionHeader,
  RunTrace,
  SceneRecord,
} from './schema';

export const MAX_RUN_TRACES_PER_CHAT = 30;

export interface GcResult {
  deletedRevisions: number;
  deletedMemories: number;
  deletedScenes: number;
  deletedDirectorLedgers?: number;
}

/** 只比较落盘内容，导出时间不会使同一份存档发生冲突。 */
export function syncStamp(bundle: ChatBackup | null): string {
  if (!bundle) return '';
  const { chat, revisions, memories, scenes } = bundle;
  const digest = (record: unknown) => hashText(JSON.stringify(record));
  return JSON.stringify([digest(chat), revisions.map(digest), memories.map(digest), scenes.map(digest),
    (bundle.director_ledgers ?? []).map(digest)]);
}

export interface SyncPullCommitPayload {
  expectedLocal?: string;
  cleared?: boolean;
  chat: ChatMeta;
  revisions: Revision[];
  headRev: Revision | null;
  memories: MemoryRecord[];
  deleteMemoryIds?: string[];
  directorLedgers?: DirectorLedgerRecord[];
  deleteDirectorRevIds?: string[];
  scenes: SceneRecord[];
}

export interface RoundCommitPayload {
  revision: Revision;
  advanceHead?: boolean;
  expectedHeadRevId?: string | null;
  memories?: MemoryRecord[];
  scene?: SceneRecord | null;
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
  /** 仅读取轻量楼层目录头（不含大体积 snapshot），供版本树/祖先链与列表展示高频调用 */
  listRevisionHeaders(chatId: string): Promise<RevisionHeader[]>;
  listRevisions(chatId: string): Promise<Revision[]>;
  saveRevision(rev: Revision, advanceHead?: boolean): Promise<void>;
  /** 单事务原子提交整轮变更（记忆 + 快照 + 推进头指针 + 可选幕后台账） */
  commitRound(payload: RoundCommitPayload): Promise<void>;

  getDirectorLedger(chatId: string, revId: string): Promise<DirectorLedgerRecord | null>;
  resolveDirectorLedger(chatId: string, revId: string): Promise<DirectorLedgerRecord | null>;
  saveDirectorLedger(record: DirectorLedgerRecord, opts?: DirectorLedgerSaveOptions): Promise<boolean>;
  listDirectorLedgers(chatId: string): Promise<DirectorLedgerRecord[]>;

  getMemory(chatId: string, memoryId: string): Promise<MemoryRecord | null>;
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
  saveSyncCursor(chatId: string, cursor: ChatMeta['sync_cursor'], pushedHead?: string | null): Promise<void>;
  getBootstrapTemplate(charKey: string): Promise<BootstrapTemplate | null>;
  saveBootstrapTemplate(tpl: BootstrapTemplate): Promise<void>;
  commitSyncPull(payload: SyncPullCommitPayload): Promise<boolean>;
}

export function directorWriteAllowed(chat: ChatMeta | undefined, opts?: DirectorLedgerSaveOptions) {
  return (opts?.expectedHeadRevId === undefined || (chat?.head_rev_id ?? null) === opts.expectedHeadRevId)
    && (!opts?.requireDirectorEnabled || chat?.switches.director_enabled === true);
}

/** 沿父链按需读取，空账本是显式清空标记，不能再向上继承。 */
export async function findDirectorLedger(
  chatId: string, revId: string,
  header: (id: string) => Promise<RevisionHeader | undefined>,
  ledger: (id: string) => Promise<DirectorLedgerRecord | undefined>,
): Promise<DirectorLedgerRecord | null> {
  const visited = new Set<string>();
  let id: string | null = revId;
  while (id && !visited.has(id)) {
    visited.add(id);
    const rev = await header(id);
    if (rev?.chat_id !== chatId) return null;
    const row = await ledger(id);
    if (row) return row.chat_id === chatId && row.state !== null ? row : null;
    id = rev.parent_rev_id;
  }
  return null;
}

export function resetChatMeta(chat: ChatMeta, floor: number | null): ChatMeta {
  const next = createDefaultChatMeta(chat.chat_id, chat.title);
  next.switches = chat.switches;
  next.cleared_after_floor = floor;
  next.sync_cursor = { ...chat.sync_cursor, reset_pending: true };
  return next;
}

/** 首次上传尚未结束时也可能清空。记录已发布的版本，但只有空清单能确认这次清空。 */
export function cursorAfterPush(chat: ChatMeta, cursor: ChatMeta['sync_cursor'], pushedHead?: string | null) {
  if (chat.head_rev_id || pushedHead === null) return { ...cursor };
  if (chat.sync_cursor.reset_pending && pushedHead) return { ...cursor, reset_pending: true as const };
  return chat.sync_cursor;
}

/** 单独保存版本允许主动切换分支，整轮提交则必须仍在推演开始时的版本。 */
export function advanceRoundHead(existing: ChatMeta | undefined, payload: RoundCommitPayload): ChatMeta {
  const chat = existing ? normalizeChatMeta(existing) : createDefaultChatMeta(payload.revision.chat_id);
  if (payload.expectedHeadRevId !== undefined && payload.expectedHeadRevId !== chat.head_rev_id) {
    throw new Error('聊天进度已变更，已停止提交本轮结果');
  }
  chat.head_rev_id = payload.revision.rev_id;
  chat.updated_at = Date.now();
  return chat;
}

export function normalizeChatMeta(meta: ChatMeta): ChatMeta {
  const switches = ChatSwitchesSchema.safeParse({
    ...ChatSwitchesSchema.parse({}),
    ...(meta.switches ?? {}),
  });
  const avatars: Record<string, string> = {};
  if (meta.entity_avatars && typeof meta.entity_avatars === 'object') {
    for (const [k, v] of Object.entries(meta.entity_avatars)) {
      if (typeof v === 'string' && v.startsWith('data:image/')) {
        avatars[k] = v;
      }
    }
  }
  return {
    ...meta,
    world_baseline: typeof meta.world_baseline === 'string' ? meta.world_baseline : '',
    switches: switches.success ? switches.data : ChatSwitchesSchema.parse({}),
    entity_avatars: avatars,
    sync_cursor:
      meta.sync_cursor && typeof meta.sync_cursor === 'object' ? { ...meta.sync_cursor } : {},
  };
}

export function normalizeMemoryRecord(rec: MemoryRecord): MemoryRecord {
  // 若本地老存档仍留有旧单值 invalidated_rev_id，读取时一次性吸收进 invalidated_rev_ids
  const legacyRaw = rec as MemoryRecord & { invalidated_rev_id?: string | null };
  const mergedInvalidated = new Set<string>(
    Array.isArray(rec.invalidated_rev_ids) ? rec.invalidated_rev_ids.filter(Boolean) : [],
  );
  if (typeof legacyRaw.invalidated_rev_id === 'string' && legacyRaw.invalidated_rev_id) {
    mergedInvalidated.add(legacyRaw.invalidated_rev_id);
  }
  const normalized: MemoryRecord = {
    ...rec,
    owner_ids: Array.isArray(rec.owner_ids) ? rec.owner_ids : [],
    entity_ids: Array.isArray(rec.entity_ids) ? rec.entity_ids : [],
    focal_entity_ids: Array.isArray(rec.focal_entity_ids) ? rec.focal_entity_ids : [],
    concepts: Array.isArray(rec.concepts) ? rec.concepts : [],
    open_hooks: Array.isArray(rec.open_hooks) ? rec.open_hooks : [],
    propagation_path: Array.isArray(rec.propagation_path) ? rec.propagation_path : [],
    invalidated_rev_ids: [...mergedInvalidated],
  };
  delete (normalized as MemoryRecord & { invalidated_rev_id?: unknown }).invalidated_rev_id;
  return normalized;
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
      clues: normalizeClues(Array.isArray(s.clues) ? s.clues : []),
      skills: Array.isArray(s.skills) ? s.skills : [],
      last_round_highlights: Array.isArray(s.last_round_highlights) ? s.last_round_highlights : [],
      last_faction_turn_day: s.last_faction_turn_day ?? null,
    },
  };
}

/** 分支级双时态失效判定（仅以 invalidated_rev_ids 为唯一事实源） */
export function isMemoryInvalidatedInBranch(
  m: Pick<MemoryRecord, 'invalidated_rev_ids'>,
  ancestorRevIds?: Set<string>,
): boolean {
  const ids = Array.isArray(m.invalidated_rev_ids) ? m.invalidated_rev_ids.filter(Boolean) : [];
  if (ids.length === 0) return false;
  if (!ancestorRevIds) return true;
  return ids.some((id) => ancestorRevIds.has(id));
}

/** GC 清理孤儿分支失效锚点，返回是否有字段变更 */
export function pruneInvalidatedRevs(m: MemoryRecord, keepRevIds: Set<string>): boolean {
  const cur = Array.isArray(m.invalidated_rev_ids) ? m.invalidated_rev_ids : [];
  const next = cur.filter((id) => keepRevIds.has(id));
  if (next.length !== cur.length) {
    m.invalidated_rev_ids = next;
    return true;
  }
  return false;
}

// ── 版本树纯函数工具（所有 Repository 实现共用，兼容完整 Revision 与轻量 RevisionHeader） ──
export function collectAncestorRevIds(
  revisions: ReadonlyArray<Pick<RevisionHeader, 'rev_id' | 'parent_rev_id'>>,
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

/** 当前分支与铭刻各自保留完整来路，不将旁支记忆移至当前分支。 */
export function gcKeepIds(
  headers: readonly Pick<RevisionHeader, 'rev_id' | 'parent_rev_id'>[],
  head: string | null, requested: ReadonlySet<string>, pinned: readonly string[],
): Set<string> {
  const keep = completeBranchIds(headers, head, [...pinned, ...requested]);
  if (!keep) throw new Error('保留分支不完整，已停止清理');
  return keep;
}

/** 删楼后寻址：沿当前 head 祖先链回退到 floor <= maxFloor 的最近节点 */
export function resolveRollbackOnDelete<
  T extends Pick<RevisionHeader, 'rev_id' | 'parent_rev_id' | 'floor'>,
>(revisions: readonly T[], headRevId: string | null, maxFloor: number): T | null {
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
export function resolveRollbackOnEdit<
  T extends Pick<RevisionHeader, 'rev_id' | 'parent_rev_id' | 'floor' | 'floor_content_hash'>,
>(
  revisions: readonly T[],
  headRevId: string | null,
  editedFloor: number,
  newContentHash: string,
): { target: T | null; invalidated: boolean } {
  const byId = new Map(revisions.map((r) => [r.rev_id, r]));
  const chain: T[] = [];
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
  if (hit.floor_content_hash === newContentHash || hit.floor_content_hash.split(':')[0] === newContentHash) {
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
  private ledgers = new Map<string, DirectorLedgerRecord>();
  private ledgerWrites = new Map<string, Promise<boolean>>();
  private memories = new Map<string, MemoryRecord>();
  private vectors = new Map<string, MemoryVector>();
  private scenes = new Map<string, SceneRecord>();
  private traces = new Map<string, RunTrace>();
  private bootstrapTemplates = new Map<string, BootstrapTemplate>();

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
    const candidates: Revision[] = [];
    for (const r of this.revisions.values()) {
      if (r.chat_id !== chatId || r.floor !== floor || r.swipe_id !== swipeId) continue;
      if (branchRevIds && !branchRevIds.has(r.rev_id)) continue;
      candidates.push(r);
    }
    if (!candidates.length) return null;
    candidates.sort(
      (a, b) => Number(b.stage1_ok) - Number(a.stage1_ok) || b.created_at - a.created_at,
    );
    return normalizeRevision(structuredClone(candidates[0]));
  }

  async listRevisionHeaders(chatId: string): Promise<RevisionHeader[]> {
    return [...this.revisions.values()]
      .filter((r) => r.chat_id === chatId)
      .sort((a, b) => a.floor - b.floor || a.created_at - b.created_at)
      .map(extractRevisionHeader);
  }

  async listRevisions(chatId: string): Promise<Revision[]> {
    return [...this.revisions.values()]
      .filter((r) => r.chat_id === chatId)
      .sort((a, b) => a.floor - b.floor || a.created_at - b.created_at)
      .map((r) => normalizeRevision(structuredClone(r)));
  }

  async saveRevision(rev: Revision, advanceHead = true): Promise<void> {
    await this.writeRound({ revision: rev, advanceHead });
  }

  commitRound({ revision, expectedHeadRevId = revision.parent_rev_id, ...rest }: RoundCommitPayload): Promise<void> {
    return this.writeRound({ revision, expectedHeadRevId, ...rest });
  }

  private async writeRound(payload: RoundCommitPayload): Promise<void> {
    const { revision, advanceHead = true, memories = [], scene } = payload;
    const chat = advanceHead ? advanceRoundHead(this.chats.get(revision.chat_id), payload) : null;
    for (const rec of memories) {
      this.memories.set(rec.memory_id, structuredClone(rec));
    }
    this.revisions.set(revision.rev_id, structuredClone(revision));
    if (scene) {
      this.scenes.set(scene.scene_id, structuredClone(scene));
    }
    if (chat) this.chats.set(chat.chat_id, chat);
  }

  async getDirectorLedger(chatId: string, revId: string): Promise<DirectorLedgerRecord | null> {
    const row = this.ledgers.get(revId);
    return row?.chat_id === chatId ? structuredClone(row) : null;
  }

  async resolveDirectorLedger(chatId: string, revId: string): Promise<DirectorLedgerRecord | null> {
    return structuredClone(await findDirectorLedger(chatId, revId,
      async id => this.revisions.get(id), async id => this.ledgers.get(id)));
  }

  async saveDirectorLedger(record: DirectorLedgerRecord, opts?: DirectorLedgerSaveOptions): Promise<boolean> {
    const incoming = DirectorLedgerRecordSchema.parse(record);
    const chatId = incoming.chat_id;
    const write = () => {
      if (!directorWriteAllowed(this.chats.get(chatId), opts)) return false;
      const revisions = [...this.revisions.values()].filter(r => r.chat_id === chatId);
      const row = prepareDirectorLedgerWrite(this.ledgerRows(chatId), revisions, incoming);
      this.ledgers.set(row.rev_id, row);
      return true;
    };
    const previous = this.ledgerWrites.get(chatId) ?? Promise.resolve();
    const next = previous.then(write, write);
    this.ledgerWrites.set(chatId, next);
    try {
      return await next;
    } finally {
      if (this.ledgerWrites.get(chatId) === next) this.ledgerWrites.delete(chatId);
    }
  }

  private ledgerRows(chatId: string) {
    return [...this.ledgers.values()].filter(row => row.chat_id === chatId)
      .sort((a, b) => a.rev_id < b.rev_id ? -1 : a.rev_id > b.rev_id ? 1 : 0);
  }

  async listDirectorLedgers(chatId: string): Promise<DirectorLedgerRecord[]> {
    return structuredClone(this.ledgerRows(chatId));
  }

  async getMemory(chatId: string, memoryId: string): Promise<MemoryRecord | null> {
    const m = this.memories.get(memoryId);
    if (!m || m.chat_id !== chatId) return null;
    return normalizeMemoryRecord(structuredClone(m));
  }

  async listMemories(
    chatId: string,
    filter?: { revIds?: Set<string>; maxRevealOrder?: number },
  ): Promise<MemoryRecord[]> {
    return [...this.memories.values()]
      .filter((m) => {
        if (m.chat_id !== chatId) return false;
        if (filter?.revIds && (!m.created_rev_id || !filter.revIds.has(m.created_rev_id))) {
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

  async gcOrphans(chatId: string, requested: Set<string>): Promise<GcResult> {
    const head = this.chats.get(chatId)?.head_rev_id ?? null;
    const pins = [...this.memories.values()].filter(m => m.chat_id === chatId && (m.pinned || m.kind === 'pinned'));
    const keepRevIds = gcKeepIds([...this.revisions.values()].filter(r => r.chat_id === chatId),
      head, requested, pins.map(m => m.created_rev_id));
    let deletedRevisions = 0;
    let deletedMemories = 0;
    let deletedScenes = 0;
    let deletedDirectorLedgers = 0;
    for (const [id, r] of this.revisions) {
      if (r.chat_id === chatId && !keepRevIds.has(id)) {
        this.revisions.delete(id);
        if (this.ledgers.delete(id)) deletedDirectorLedgers++;
        deletedRevisions++;
      }
    }
    const liveMemIds = new Set<string>();
    for (const [id, m] of this.memories) {
      if (m.chat_id !== chatId) continue;
      if (!m.created_rev_id || !keepRevIds.has(m.created_rev_id)) {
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
    for (const [id, t] of this.traces) {
      if (t.chat_id === chatId && t.rev_id && !keepRevIds.has(t.rev_id)) {
        this.traces.delete(id);
      }
    }
    return { deletedRevisions, deletedMemories, deletedScenes, ...(deletedDirectorLedgers && { deletedDirectorLedgers }) };
  }

  private deleteChatRows(chatId: string): void {
    for (const [id, row] of this.ledgers) if (row.chat_id === chatId) this.ledgers.delete(id);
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
  }

  async resetChatData(chatId: string, clearedAfterFloor: number | null): Promise<void> {
    this.deleteChatRows(chatId);
    const existing = this.chats.get(chatId);
    if (existing) this.chats.set(chatId, resetChatMeta(existing, clearedAfterFloor));
  }

  private bundle(chatId: string): ChatBackup | null {
    const chat = this.chats.get(chatId);
    if (!chat) return null;
    const belongs = (row: { chat_id: string }) => row.chat_id === chatId;
    return {
      version: 1, exported_at: Date.now(), chat: normalizeChatMeta(chat),
      revisions: [...this.revisions.values()].filter(belongs).map(normalizeRevision)
        .sort((a, b) => a.floor - b.floor || a.created_at - b.created_at),
      memories: [...this.memories.values()].filter(belongs).map(normalizeMemoryRecord)
        .sort((a, b) => a.created_at - b.created_at),
      scenes: [...this.scenes.values()].filter(belongs).sort((a, b) => b.created_at - a.created_at),
      director_ledgers: this.ledgerRows(chatId),
    };
  }

  async exportChatBundle(chatId: string): Promise<ChatBackup | null> {
    return structuredClone(this.bundle(chatId));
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
    this.deleteChatRows(chatId);
    this.chats.set(chatId, normalizeChatMeta(structuredClone(valid.chat)));
    for (const r of valid.revisions) {
      this.revisions.set(r.rev_id, normalizeRevision(structuredClone(r)));
    }
    for (const m of valid.memories) {
      this.memories.set(m.memory_id, normalizeMemoryRecord(structuredClone(m)));
    }
    for (const s of valid.scenes) this.scenes.set(s.scene_id, structuredClone(s));
    for (const row of valid.director_ledgers ?? []) this.ledgers.set(row.rev_id, row);
  }

  async saveSyncCursor(chatId: string, cursor: ChatMeta['sync_cursor'], pushedHead?: string | null): Promise<void> {
    const chat = this.chats.get(chatId);
    if (chat) chat.sync_cursor = cursorAfterPush(chat, cursor, pushedHead);
  }

  async commitSyncPull(payload: SyncPullCommitPayload): Promise<boolean> {
    const chatId = payload.chat.chat_id;
    if (payload.expectedLocal !== undefined && syncStamp(this.bundle(chatId)) !== payload.expectedLocal) return false;
    // 跨聊天主键冲突校验，防止篡改同步包覆写本地其他聊天
    const allRevs = payload.headRev
      ? [...payload.revisions, payload.headRev]
      : payload.revisions;
    for (const r of allRevs) {
      const ex = this.revisions.get(r.rev_id);
      if (ex && ex.chat_id !== chatId) {
        throw new Error(`同步校验失败：版本 ${r.rev_id} 属于其他聊天`);
      }
    }
    for (const m of payload.memories) {
      const ex = this.memories.get(m.memory_id);
      if (ex && ex.chat_id !== chatId) {
        throw new Error(`同步校验失败：记忆 ${m.memory_id} 属于其他聊天`);
      }
    }
    for (const s of payload.scenes) {
      const ex = this.scenes.get(s.scene_id);
      if (ex && ex.chat_id !== chatId) {
        throw new Error(`同步校验失败：场景 ${s.scene_id} 属于其他聊天`);
      }
    }
    if (payload.cleared) this.deleteChatRows(chatId);
    for (const id of payload.deleteDirectorRevIds ?? []) {
      if (this.ledgers.get(id)?.chat_id === chatId) this.ledgers.delete(id);
    }
    for (const row of payload.directorLedgers ?? []) this.ledgers.set(row.rev_id, structuredClone(row));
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
    return true;
  }

  async getBootstrapTemplate(charKey: string): Promise<BootstrapTemplate | null> {
    const t = this.bootstrapTemplates.get(charKey.trim());
    if (!t) return null;
    const copy = structuredClone(t);
    copy.snapshot.clues = normalizeClues(copy.snapshot.clues);
    return copy;
  }

  async saveBootstrapTemplate(tpl: BootstrapTemplate): Promise<void> {
    const key = tpl.char_key.trim();
    if (!key) return;
    this.bootstrapTemplates.set(key, structuredClone({ ...tpl, char_key: key }));
  }
}
