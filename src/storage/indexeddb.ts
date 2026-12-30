import { MAX_RUN_TRACES_PER_CHAT, advanceRoundHead, normalizeChatMeta, normalizeMemoryRecord, normalizeRevision, pruneInvalidatedRevs, resetChatMeta, syncStamp, type GcResult, type RoundCommitPayload, type SyncPullCommitPayload, type WorldRepository } from './repository';
import { ChatBackupSchema, extractRevisionHeader } from './schema';
import { normalizeClues } from './clues';
import type { BootstrapTemplate, ChatBackup, ChatMeta, MemoryRecord, MemoryVector, Revision, RevisionHeader, RunTrace, SceneRecord } from './schema';

export const DB_NAME = 'elsewhere_world_db';
export const DB_VERSION = 2;

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** 通过键游标批量删除索引匹配项，避免将大对象反序列化进 JS 堆 */
function deleteByIndexKeyCursor(
  store: IDBObjectStore,
  indexName: string,
  query: IDBValidKey | IDBKeyRange,
  filterPrimaryKey?: (pk: IDBValidKey) => boolean,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let deleted = 0;
    const req = store.index(indexName).openKeyCursor(query);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return resolve(deleted);
      if (!filterPrimaryKey || filterPrimaryKey(cursor.primaryKey)) {
        store.delete(cursor.primaryKey);
        deleted++;
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error ?? new Error(`Key cursor delete failed on ${indexName}`));
  });
}

export class IndexedDbWorldRepository implements WorldRepository {
  private dbPromise: Promise<IDBDatabase> | null = null;
  /** 按 chatId 缓存轻量修订版目录头，避免每回合重复反序列化全历史大快照 */
  private headerCache = new Map<string, Map<string, RevisionHeader>>();

  constructor(private readonly dbName = DB_NAME) {}

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      let settled = false;
      let req: IDBOpenDBRequest;
      try {
        req = indexedDB.open(this.dbName, DB_VERSION);
      } catch (err) {
        this.dbPromise = null;
        reject(err);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('chats')) {
          db.createObjectStore('chats', { keyPath: 'chat_id' });
        }
        if (!db.objectStoreNames.contains('revisions')) {
          const s = db.createObjectStore('revisions', { keyPath: 'rev_id' });
          s.createIndex('chat_id', 'chat_id');
          s.createIndex('chat_floor_swipe', ['chat_id', 'floor', 'swipe_id']);
        }
        if (!db.objectStoreNames.contains('memories')) {
          const s = db.createObjectStore('memories', { keyPath: 'memory_id' });
          s.createIndex('chat_id', 'chat_id');
        }
        if (!db.objectStoreNames.contains('memory_vectors')) {
          const s = db.createObjectStore('memory_vectors', {
            keyPath: ['memory_id', 'model'],
          });
          s.createIndex('chat_model', ['chat_id', 'model']);
        }
        if (!db.objectStoreNames.contains('scenes')) {
          const s = db.createObjectStore('scenes', { keyPath: 'scene_id' });
          s.createIndex('chat_rev', ['chat_id', 'rev_id']);
          s.createIndex('chat_created', ['chat_id', 'created_at']);
        }
        if (!db.objectStoreNames.contains('run_traces')) {
          const s = db.createObjectStore('run_traces', { keyPath: 'run_id' });
          s.createIndex('chat_id', 'chat_id');
        }
        if (!db.objectStoreNames.contains('bootstrap_templates')) {
          db.createObjectStore('bootstrap_templates', { keyPath: 'char_key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        if (settled) {
          db.close();
          return;
        }
        settled = true;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
          this.headerCache.clear();
        };
        db.onclose = () => {
          this.dbPromise = null;
          this.headerCache.clear();
        };
        resolve(db);
      };
      req.onerror = () => {
        if (settled) return;
        settled = true;
        this.dbPromise = null;
        reject(req.error ?? new Error('Failed to open IndexedDB'));
      };
      req.onblocked = () => {
        if (settled) return;
        settled = true;
        this.dbPromise = null;
        reject(new Error('IndexedDB upgrade blocked by another tab'));
      };
    });
    return this.dbPromise;
  }

  async close(): Promise<void> {
    this.headerCache.clear();
    if (!this.dbPromise) return;
    try {
      const db = await this.dbPromise;
      db.close();
    } finally {
      this.dbPromise = null;
    }
  }

  private cachePutHeader(rev: Revision): void {
    const map = this.headerCache.get(rev.chat_id);
    if (map) {
      map.set(rev.rev_id, extractRevisionHeader(rev));
    }
  }

  private invalidateHeaderCache(chatId: string): void {
    this.headerCache.delete(chatId);
  }

  /** 统一写事务封装：任何 JS 异常或请求异常强制 tx.abort()，杜绝半截删除自动提交与未捕获拒绝 */
  private async withWriteTx<T>(
    stores: string | string[],
    fn: (tx: IDBTransaction) => Promise<T> | T,
  ): Promise<T> {
    const db = await this.open();
    const tx = db.transaction(stores, 'readwrite');
    const done = txDone(tx);
    try {
      const res = await fn(tx);
      await done;
      return res;
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // 事务可能已中止
      }
      done.catch(() => {});
      throw err;
    }
  }

  async getChat(chatId: string): Promise<ChatMeta | null> {
    const db = await this.open();
    const tx = db.transaction('chats', 'readonly');
    const res = (await reqToPromise(tx.objectStore('chats').get(chatId))) as ChatMeta | undefined;
    return res ? normalizeChatMeta(res) : null;
  }

  async saveChat(meta: ChatMeta): Promise<void> {
    await this.withWriteTx('chats', (tx) => {
      tx.objectStore('chats').put(normalizeChatMeta(meta));
    });
  }

  async getRevision(revId: string): Promise<Revision | null> {
    const db = await this.open();
    const tx = db.transaction('revisions', 'readonly');
    const res = (await reqToPromise(tx.objectStore('revisions').get(revId))) as
      | Revision
      | undefined;
    return res ? normalizeRevision(res) : null;
  }

  async findRevisionByFloorSwipe(
    chatId: string,
    floor: number,
    swipeId: number,
    branchRevIds?: Set<string>,
  ): Promise<Revision | null> {
    const db = await this.open();
    const tx = db.transaction('revisions', 'readonly');
    const all = (await reqToPromise(
      tx.objectStore('revisions').index('chat_floor_swipe').getAll([chatId, floor, swipeId]),
    )) as Revision[];
    const filtered = branchRevIds ? all.filter((r) => branchRevIds.has(r.rev_id)) : all;
    if (!filtered.length) return null;
    // 优先返回 stage1_ok=true 的有效快照，避免失败重试记录遮蔽可用节点
    filtered.sort(
      (a, b) => Number(b.stage1_ok) - Number(a.stage1_ok) || b.created_at - a.created_at,
    );
    return normalizeRevision(filtered[0]);
  }

  async listRevisionHeaders(chatId: string): Promise<RevisionHeader[]> {
    const cached = this.headerCache.get(chatId);
    if (cached) {
      return [...cached.values()].sort(
        (a, b) => a.floor - b.floor || a.created_at - b.created_at,
      );
    }
    const db = await this.open();
    const tx = db.transaction('revisions', 'readonly');
    const map = new Map<string, RevisionHeader>();
    await new Promise<void>((resolve, reject) => {
      const req = tx.objectStore('revisions').index('chat_id').openCursor(chatId);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        const rev = cursor.value as Revision;
        map.set(rev.rev_id, extractRevisionHeader(rev));
        cursor.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('Revision header cursor failed'));
    });
    this.headerCache.set(chatId, map);
    return [...map.values()].sort((a, b) => a.floor - b.floor || a.created_at - b.created_at);
  }

  async listRevisions(chatId: string): Promise<Revision[]> {
    const db = await this.open();
    const tx = db.transaction('revisions', 'readonly');
    const all = (await reqToPromise(
      tx.objectStore('revisions').index('chat_id').getAll(chatId),
    )) as Revision[];
    const sorted = all
      .sort((a, b) => a.floor - b.floor || a.created_at - b.created_at)
      .map(normalizeRevision);
    const map = new Map<string, RevisionHeader>();
    for (const r of sorted) map.set(r.rev_id, extractRevisionHeader(r));
    this.headerCache.set(chatId, map);
    return sorted;
  }

  async saveRevision(rev: Revision, advanceHead = true): Promise<void> {
    await this.writeRound({ revision: rev, advanceHead });
  }

  commitRound({ revision, expectedHeadRevId = revision.parent_rev_id, ...rest }: RoundCommitPayload): Promise<void> {
    return this.writeRound({ revision, expectedHeadRevId, ...rest });
  }

  private async writeRound(payload: RoundCommitPayload): Promise<void> {
    const { revision, advanceHead = true, memories = [], scene } = payload;
    const stores = ['revisions', 'chats'];
    if (memories.length > 0) stores.push('memories');
    if (scene) stores.push('scenes');

    await this.withWriteTx(stores, async (tx) => {
      if (advanceHead) {
        const chats = tx.objectStore('chats');
        const live: ChatMeta | undefined = await reqToPromise(chats.get(revision.chat_id));
        chats.put(advanceRoundHead(live, payload));
      }
      if (memories.length > 0) {
        const memStore = tx.objectStore('memories');
        for (const rec of memories) {
          memStore.put(normalizeMemoryRecord(rec));
        }
      }
      tx.objectStore('revisions').put(normalizeRevision(revision));
      if (scene) {
        tx.objectStore('scenes').put(scene);
      }
    });
    this.cachePutHeader(revision);
  }

  async getMemory(chatId: string, memoryId: string): Promise<MemoryRecord | null> {
    const db = await this.open();
    const tx = db.transaction('memories', 'readonly');
    const res = (await reqToPromise(tx.objectStore('memories').get(memoryId))) as
      | MemoryRecord
      | undefined;
    if (!res || res.chat_id !== chatId) return null;
    return normalizeMemoryRecord(res);
  }

  async listMemories(
    chatId: string,
    filter?: { revIds?: Set<string>; maxRevealOrder?: number },
  ): Promise<MemoryRecord[]> {
    const db = await this.open();
    const tx = db.transaction('memories', 'readonly');
    const all = (await reqToPromise(
      tx.objectStore('memories').index('chat_id').getAll(chatId),
    )) as MemoryRecord[];
    return all
      .filter((m) => {
        if (filter?.revIds && (!m.created_rev_id || !filter.revIds.has(m.created_rev_id))) {
          return false;
        }
        if (filter?.maxRevealOrder !== undefined && m.reveal_order > filter.maxRevealOrder) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.created_at - b.created_at)
      .map(normalizeMemoryRecord);
  }

  async upsertMemories(records: MemoryRecord[]): Promise<void> {
    if (!records.length) return;
    await this.withWriteTx('memories', (tx) => {
      const store = tx.objectStore('memories');
      for (const rec of records) {
        store.put(normalizeMemoryRecord(rec));
      }
    });
  }

  async deleteMemory(chatId: string, memoryId: string): Promise<void> {
    await this.withWriteTx(['memories', 'memory_vectors'], async (tx) => {
      const memStore = tx.objectStore('memories');
      const existing = (await reqToPromise(memStore.get(memoryId))) as MemoryRecord | undefined;
      if (existing && existing.chat_id === chatId) {
        memStore.delete(memoryId);
      }
      // 直接按复合主键 ['memory_id', 'model'] 做 O(1) 范围删向量，同时清理无主残留向量
      const vecStore = tx.objectStore('memory_vectors');
      const range = IDBKeyRange.bound([memoryId, ''], [memoryId, '\uffff']);
      await new Promise<void>((resolve, reject) => {
        const req = vecStore.openCursor(range);
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return resolve();
          const v = cursor.value as MemoryVector;
          if (v.chat_id === chatId) cursor.delete();
          cursor.continue();
        };
        req.onerror = () => reject(req.error ?? new Error('Vector delete range failed'));
      });
    });
  }

  async getVectorsByModel(chatId: string, model: string): Promise<MemoryVector[]> {
    const db = await this.open();
    const tx = db.transaction('memory_vectors', 'readonly');
    return (await reqToPromise(
      tx.objectStore('memory_vectors').index('chat_model').getAll([chatId, model]),
    )) as MemoryVector[];
  }

  async upsertVectors(vectors: MemoryVector[]): Promise<void> {
    if (!vectors.length) return;
    await this.withWriteTx('memory_vectors', (tx) => {
      const store = tx.objectStore('memory_vectors');
      for (const v of vectors) {
        store.put(v);
      }
    });
  }

  async saveScene(scene: SceneRecord): Promise<void> {
    await this.withWriteTx('scenes', (tx) => {
      tx.objectStore('scenes').put(scene);
    });
  }

  async listScenes(
    chatId: string,
    revId?: string,
    limit?: number,
    revIds?: Set<string>,
  ): Promise<SceneRecord[]> {
    if (limit !== undefined && limit <= 0) return [];
    const db = await this.open();
    const tx = db.transaction('scenes', 'readonly');
    const store = tx.objectStore('scenes');
    if (revId !== undefined) {
      const all = (await reqToPromise(store.index('chat_rev').getAll([chatId, revId]))) as SceneRecord[];
      const filtered = revIds ? all.filter((s) => revIds.has(s.rev_id)) : all;
      filtered.sort((a, b) => b.created_at - a.created_at);
      return limit !== undefined ? filtered.slice(0, limit) : filtered;
    }
    const range = IDBKeyRange.bound([chatId, -Infinity], [chatId, Infinity]);
    const out: SceneRecord[] = [];
    await new Promise<void>((resolve, reject) => {
      const req = store.index('chat_created').openCursor(range, 'prev');
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        const sc = cursor.value as SceneRecord;
        if (!revIds || revIds.has(sc.rev_id)) {
          out.push(sc);
          if (limit !== undefined && out.length >= limit) return resolve();
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('Scene cursor failed'));
    });
    return out;
  }

  async saveRunTrace(trace: RunTrace): Promise<void> {
    await this.withWriteTx('run_traces', async (tx) => {
      const store = tx.objectStore('run_traces');
      store.put(trace);
      const all = (await reqToPromise(store.index('chat_id').getAll(trace.chat_id))) as RunTrace[];
      all.sort((a, b) => b.created_at - a.created_at);
      for (const stale of all.slice(MAX_RUN_TRACES_PER_CHAT)) {
        store.delete(stale.run_id);
      }
    });
  }

  async listRunTraces(chatId: string, limit = MAX_RUN_TRACES_PER_CHAT): Promise<RunTrace[]> {
    const db = await this.open();
    const tx = db.transaction('run_traces', 'readonly');
    const all = (await reqToPromise(
      tx.objectStore('run_traces').index('chat_id').getAll(chatId),
    )) as RunTrace[];
    return all.sort((a, b) => b.created_at - a.created_at).slice(0, limit);
  }

  async clearRunTraces(chatId: string): Promise<void> {
    await this.withWriteTx('run_traces', async (tx) => {
      await deleteByIndexKeyCursor(tx.objectStore('run_traces'), 'chat_id', chatId);
    });
  }

  /** 按 chat_model 复合索引范围以键游标清理指定聊天的向量（避免全库扫描与反序列化） */
  private deleteChatVectors(
    vecStore: IDBObjectStore,
    chatId: string,
    keepMemIds?: ReadonlySet<string>,
    onlyDeleteMemIds?: ReadonlySet<string>,
  ): Promise<void> {
    const range = IDBKeyRange.bound([chatId, ''], [chatId, '\uffff']);
    return new Promise<void>((resolve, reject) => {
      const req = vecStore.index('chat_model').openKeyCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        const pk = cursor.primaryKey as [string, string];
        const memId = Array.isArray(pk) ? pk[0] : '';
        const shouldDelete = onlyDeleteMemIds
          ? onlyDeleteMemIds.has(memId)
          : !keepMemIds || !keepMemIds.has(memId);
        if (shouldDelete) {
          vecStore.delete(cursor.primaryKey);
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('Vector key cursor failed'));
    });
  }

  async gcOrphans(chatId: string, requested: Set<string>): Promise<GcResult> {
    const res = await this.withWriteTx(
      ['chats', 'revisions', 'memories', 'memory_vectors', 'scenes', 'run_traces'],
      async (tx) => {
        // 其他窗口可能已推进或切换分支，必须在删除事务内沿实际头指针回溯。
        const chat: ChatMeta | undefined = await reqToPromise(tx.objectStore('chats').get(chatId));
        const revisions = tx.objectStore('revisions');
        const keepRevIds = new Set<string>();
        let id = chat?.head_rev_id;
        while (id && !keepRevIds.has(id)) {
          const rev: Revision | undefined = await reqToPromise(revisions.get(id));
          if (!rev || rev.chat_id !== chatId) throw new Error('当前分支不完整，已停止清理');
          keepRevIds.add(id);
          id = rev.parent_rev_id;
        }
        for (const extra of requested) keepRevIds.add(extra);
        const deletedRevisions = await deleteByIndexKeyCursor(
          revisions,
          'chat_id',
          chatId,
          (pk) => !keepRevIds.has(String(pk)),
        );

        let deletedMemories = 0;
        const liveMemIds = new Set<string>();
        const memStore = tx.objectStore('memories');
        await new Promise<void>((resolve, reject) => {
          const req = memStore.index('chat_id').openCursor(chatId);
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return resolve();
            const m = normalizeMemoryRecord(cursor.value as MemoryRecord);
            if (!m.created_rev_id || !keepRevIds.has(m.created_rev_id)) {
              cursor.delete();
              deletedMemories++;
            } else {
              liveMemIds.add(m.memory_id);
              if (pruneInvalidatedRevs(m, keepRevIds)) {
                cursor.update(m);
              }
            }
            cursor.continue();
          };
          req.onerror = () => reject(req.error ?? new Error('GC memory cursor failed'));
        });

        await this.deleteChatVectors(tx.objectStore('memory_vectors'), chatId, liveMemIds);

        let deletedScenes = 0;
        const sceneStore = tx.objectStore('scenes');
        const range = IDBKeyRange.bound([chatId, -Infinity], [chatId, Infinity]);
        await new Promise<void>((resolve, reject) => {
          const req = sceneStore.index('chat_created').openCursor(range);
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return resolve();
            const s = cursor.value as SceneRecord;
            if (!keepRevIds.has(s.rev_id)) {
              cursor.delete();
              deletedScenes++;
            }
            cursor.continue();
          };
          req.onerror = () => reject(req.error ?? new Error('GC scene cursor failed'));
        });

        // 同步清理孤儿分支的运行轨迹，避免无限残留
        const traceStore = tx.objectStore('run_traces');
        await new Promise<void>((resolve, reject) => {
          const req = traceStore.index('chat_id').openCursor(chatId);
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return resolve();
            const t = cursor.value as RunTrace;
            if (t.rev_id && !keepRevIds.has(t.rev_id)) {
              cursor.delete();
            }
            cursor.continue();
          };
          req.onerror = () => reject(req.error ?? new Error('GC trace cursor failed'));
        });

        return { deletedRevisions, deletedMemories, deletedScenes };
      },
    );
    this.invalidateHeaderCache(chatId);
    return res;
  }

  private async deleteChatRows(tx: IDBTransaction, chatId: string): Promise<void> {
    await deleteByIndexKeyCursor(tx.objectStore('revisions'), 'chat_id', chatId);
    await deleteByIndexKeyCursor(tx.objectStore('memories'), 'chat_id', chatId);
    await this.deleteChatVectors(tx.objectStore('memory_vectors'), chatId);
    const range = IDBKeyRange.bound([chatId, -Infinity], [chatId, Infinity]);
    await deleteByIndexKeyCursor(tx.objectStore('scenes'), 'chat_created', range);
    await deleteByIndexKeyCursor(tx.objectStore('run_traces'), 'chat_id', chatId);
  }

  async resetChatData(chatId: string, clearedAfterFloor: number | null): Promise<void> {
    await this.withWriteTx(
      ['chats', 'revisions', 'memories', 'memory_vectors', 'scenes', 'run_traces'],
      async (tx) => {
        await this.deleteChatRows(tx, chatId);
        const chatStore = tx.objectStore('chats');
        const existing = (await reqToPromise(chatStore.get(chatId))) as ChatMeta | undefined;
        if (existing) chatStore.put(resetChatMeta(normalizeChatMeta(existing), clearedAfterFloor));
      },
    );
    this.invalidateHeaderCache(chatId);
  }

  /** 单只读事务导出全部 4 表，保证并发推演下备份快照内部一致 */
  async exportChatBundle(chatId: string): Promise<ChatBackup | null> {
    const db = await this.open();
    const tx = db.transaction(['chats', 'revisions', 'memories', 'scenes'], 'readonly');
    return this.readBundle(tx, chatId);
  }

  private async readBundle(tx: IDBTransaction, chatId: string): Promise<ChatBackup | null> {
    const rawChat = (await reqToPromise(tx.objectStore('chats').get(chatId))) as
      | ChatMeta
      | undefined;
    if (!rawChat) return null;
    const chat = normalizeChatMeta(rawChat);
    const sceneRange = IDBKeyRange.bound([chatId, -Infinity], [chatId, Infinity]);
    const [rawRevs, rawMems, rawScenes] = (await Promise.all([
      reqToPromise(tx.objectStore('revisions').index('chat_id').getAll(chatId)),
      reqToPromise(tx.objectStore('memories').index('chat_id').getAll(chatId)),
      reqToPromise(tx.objectStore('scenes').index('chat_created').getAll(sceneRange)),
    ])) as [Revision[], MemoryRecord[], SceneRecord[]];
    return {
      version: 1,
      exported_at: Date.now(),
      chat,
      revisions: rawRevs
        .sort((a, b) => a.floor - b.floor || a.created_at - b.created_at)
        .map(normalizeRevision),
      memories: rawMems.sort((a, b) => a.created_at - b.created_at).map(normalizeMemoryRecord),
      scenes: rawScenes.sort((a, b) => b.created_at - a.created_at),
    };
  }

  private async assertNoCrossChatConflict(
    tx: IDBTransaction,
    chatId: string,
    revisions: readonly Revision[],
    memories: readonly MemoryRecord[],
    scenes: readonly SceneRecord[],
    label: string,
  ): Promise<void> {
    const revStore = tx.objectStore('revisions');
    const memStore = tx.objectStore('memories');
    const sceneStore = tx.objectStore('scenes');

    const [revHits, memHits, sceneHits] = await Promise.all([
      Promise.all(
        revisions.map(async (r) => ({
          id: r.rev_id,
          ex: (await reqToPromise(revStore.get(r.rev_id))) as Revision | undefined,
        })),
      ),
      Promise.all(
        memories.map(async (m) => ({
          id: m.memory_id,
          ex: (await reqToPromise(memStore.get(m.memory_id))) as MemoryRecord | undefined,
        })),
      ),
      Promise.all(
        scenes.map(async (s) => ({
          id: s.scene_id,
          ex: (await reqToPromise(sceneStore.get(s.scene_id))) as SceneRecord | undefined,
        })),
      ),
    ]);

    for (const h of revHits) {
      if (h.ex && h.ex.chat_id !== chatId) {
        throw new Error(`${label}校验失败：版本 ${h.id} 属于其他聊天`);
      }
    }
    for (const h of memHits) {
      if (h.ex && h.ex.chat_id !== chatId) {
        throw new Error(`${label}校验失败：记忆 ${h.id} 属于其他聊天`);
      }
    }
    for (const h of sceneHits) {
      if (h.ex && h.ex.chat_id !== chatId) {
        throw new Error(`${label}校验失败：场景 ${h.id} 属于其他聊天`);
      }
    }
  }

  async importChatBundle(bundle: ChatBackup): Promise<void> {
    const valid = ChatBackupSchema.parse(bundle);
    const chatId = valid.chat.chat_id;
    await this.withWriteTx(
      ['chats', 'revisions', 'memories', 'memory_vectors', 'scenes', 'run_traces'],
      async (tx) => {
        await this.assertNoCrossChatConflict(
          tx,
          chatId,
          valid.revisions,
          valid.memories,
          valid.scenes,
          '备份',
        );

        const revStore = tx.objectStore('revisions');
        const memStore = tx.objectStore('memories');
        const sceneStore = tx.objectStore('scenes');

        await this.deleteChatRows(tx, chatId);

        tx.objectStore('chats').put(normalizeChatMeta(valid.chat));
        for (const r of valid.revisions) revStore.put(normalizeRevision(r));
        for (const m of valid.memories) memStore.put(normalizeMemoryRecord(m));
        for (const s of valid.scenes) sceneStore.put(s);
      },
    );
    this.invalidateHeaderCache(chatId);
  }

  async saveSyncCursor(chatId: string, cursor: ChatMeta['sync_cursor'], pushedHead?: string | null): Promise<void> {
    await this.withWriteTx('chats', async (tx) => {
      const store = tx.objectStore('chats');
      const latest: ChatMeta | undefined = await reqToPromise(store.get(chatId));
      if (latest && (latest.head_rev_id || pushedHead === null)) store.put({ ...latest, sync_cursor: cursor });
    });
  }

  async commitSyncPull(payload: SyncPullCommitPayload): Promise<boolean> {
    const chatId = payload.chat.chat_id;
    const allRevs = payload.headRev
      ? [...payload.revisions, payload.headRev]
      : payload.revisions;
    const committed = await this.withWriteTx(
      ['chats', 'revisions', 'memories', 'memory_vectors', 'scenes', 'run_traces'],
      async (tx) => {
        if (payload.expectedLocal !== undefined && syncStamp(await this.readBundle(tx, chatId)) !== payload.expectedLocal) {
          return false;
        }
        await this.assertNoCrossChatConflict(
          tx,
          chatId,
          allRevs,
          payload.memories,
          payload.scenes,
          '同步',
        );

        const revStore = tx.objectStore('revisions');
        const memStore = tx.objectStore('memories');
        const sceneStore = tx.objectStore('scenes');

        if (payload.cleared) await this.deleteChatRows(tx, chatId);
        for (const r of payload.revisions) {
          revStore.put(normalizeRevision(r));
        }
        if (payload.headRev) {
          revStore.put(normalizeRevision(payload.headRev));
        }
        const delSet = new Set(payload.deleteMemoryIds ?? []);
        if (delSet.size > 0) {
          for (const delId of delSet) {
            const ex = (await reqToPromise(memStore.get(delId))) as MemoryRecord | undefined;
            if (ex && ex.chat_id === chatId) memStore.delete(delId);
          }
          await this.deleteChatVectors(tx.objectStore('memory_vectors'), chatId, undefined, delSet);
        }
        for (const m of payload.memories) {
          memStore.put(normalizeMemoryRecord(m));
        }
        for (const s of payload.scenes) {
          sceneStore.put(s);
        }
        tx.objectStore('chats').put(normalizeChatMeta(payload.chat));
        return true;
      },
    );
    if (committed) this.invalidateHeaderCache(chatId);
    return committed;
  }

  async getBootstrapTemplate(charKey: string): Promise<BootstrapTemplate | null> {
    const key = charKey.trim();
    if (!key) return null;
    const db = await this.open();
    const tx = db.transaction('bootstrap_templates', 'readonly');
    const row = (await reqToPromise(tx.objectStore('bootstrap_templates').get(key))) as BootstrapTemplate | undefined;
    if (!row) return null;
    return { ...row, snapshot: { ...row.snapshot, clues: normalizeClues(row.snapshot.clues ?? []) } };
  }

  async saveBootstrapTemplate(tpl: BootstrapTemplate): Promise<void> {
    const key = tpl.char_key.trim();
    if (!key) return;
    await this.withWriteTx('bootstrap_templates', (tx) => {
      tx.objectStore('bootstrap_templates').put({ ...tpl, char_key: key });
    });
  }
}
