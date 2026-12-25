import {
  MAX_RUN_TRACES_PER_CHAT,
  normalizeRevision,
  pruneInvalidatedRevs,
  type GcResult,
  type WorldRepository,
} from './repository';
import { ChatSwitchesSchema } from './schema';
import type {
  ChatBackup,
  ChatMeta,
  MemoryRecord,
  MemoryVector,
  Revision,
  RunTrace,
  SceneRecord,
} from './schema';

export const DB_NAME = 'elsewhere_world_db';
export const DB_VERSION = 1;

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

export class IndexedDbWorldRepository implements WorldRepository {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(private readonly dbName = DB_NAME) {}

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      let settled = false;
      const req = indexedDB.open(this.dbName, DB_VERSION);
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
        };
        db.onclose = () => {
          this.dbPromise = null;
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
    if (!this.dbPromise) return;
    const db = await this.dbPromise;
    db.close();
    this.dbPromise = null;
  }

  async getChat(chatId: string): Promise<ChatMeta | null> {
    const db = await this.open();
    const tx = db.transaction('chats', 'readonly');
    const res = (await reqToPromise(tx.objectStore('chats').get(chatId))) as ChatMeta | undefined;
    if (!res) return null;
    return {
      ...res,
      switches: { ...ChatSwitchesSchema.parse({}), ...(res.switches ?? {}) },
    };
  }

  async saveChat(meta: ChatMeta): Promise<void> {
    const db = await this.open();
    const tx = db.transaction('chats', 'readwrite');
    const done = txDone(tx);
    tx.objectStore('chats').put(structuredClone(meta));
    await done;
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
    filtered.sort((a, b) => b.created_at - a.created_at);
    return normalizeRevision(filtered[0]);
  }

  async listRevisions(chatId: string): Promise<Revision[]> {
    const db = await this.open();
    const tx = db.transaction('revisions', 'readonly');
    const all = (await reqToPromise(
      tx.objectStore('revisions').index('chat_id').getAll(chatId),
    )) as Revision[];
    return all
      .sort((a, b) => a.floor - b.floor || a.created_at - b.created_at)
      .map(normalizeRevision);
  }

  async saveRevision(rev: Revision, advanceHead = true): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(['revisions', 'chats'], 'readwrite');
    const done = txDone(tx);
    tx.objectStore('revisions').put(structuredClone(rev));
    if (advanceHead) {
      const chatStore = tx.objectStore('chats');
      const existing = (await reqToPromise(chatStore.get(rev.chat_id))) as ChatMeta | undefined;
      if (existing) {
        existing.head_rev_id = rev.rev_id;
        existing.updated_at = Date.now();
        chatStore.put(existing);
      }
    }
    await done;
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
        if (filter?.revIds && m.created_rev_id && !filter.revIds.has(m.created_rev_id)) {
          return false;
        }
        if (filter?.maxRevealOrder !== undefined && m.reveal_order > filter.maxRevealOrder) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.created_at - b.created_at);
  }

  async upsertMemories(records: MemoryRecord[]): Promise<void> {
    if (!records.length) return;
    const db = await this.open();
    const tx = db.transaction('memories', 'readwrite');
    const done = txDone(tx);
    const store = tx.objectStore('memories');
    for (const rec of records) {
      store.put(structuredClone(rec));
    }
    await done;
  }

  async deleteMemory(chatId: string, memoryId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(['memories', 'memory_vectors'], 'readwrite');
    const done = txDone(tx);
    const memStore = tx.objectStore('memories');
    const existing = (await reqToPromise(memStore.get(memoryId))) as MemoryRecord | undefined;
    if (existing && existing.chat_id === chatId) {
      memStore.delete(memoryId);
    }
    const vecStore = tx.objectStore('memory_vectors');
    const range = IDBKeyRange.bound([chatId, ''], [chatId, '\uffff']);
    await new Promise<void>((resolve, reject) => {
      const req = vecStore.index('chat_model').openKeyCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        const pk = cursor.primaryKey as [string, string];
        if (Array.isArray(pk) && pk[0] === memoryId) {
          vecStore.delete(cursor.primaryKey);
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('Delete memory vector cursor failed'));
    });
    await done;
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
    const db = await this.open();
    const tx = db.transaction('memory_vectors', 'readwrite');
    const done = txDone(tx);
    const store = tx.objectStore('memory_vectors');
    for (const v of vectors) {
      store.put(structuredClone(v));
    }
    await done;
  }

  async saveScene(scene: SceneRecord): Promise<void> {
    const db = await this.open();
    const tx = db.transaction('scenes', 'readwrite');
    const done = txDone(tx);
    tx.objectStore('scenes').put(structuredClone(scene));
    await done;
  }

  async listScenes(
    chatId: string,
    revId?: string,
    limit?: number,
    revIds?: Set<string>,
  ): Promise<SceneRecord[]> {
    const db = await this.open();
    const tx = db.transaction('scenes', 'readonly');
    const store = tx.objectStore('scenes');
    if (revId !== undefined) {
      const all = (await reqToPromise(store.index('chat_rev').getAll([chatId, revId]))) as SceneRecord[];
      const filtered = revIds ? all.filter((s) => revIds.has(s.rev_id)) : all;
      filtered.sort((a, b) => b.created_at - a.created_at);
      return limit ? filtered.slice(0, limit) : filtered;
    }
    // 使用 chat_created 倒序游标按需读取，避免长聊全量 getAll
    const range = IDBKeyRange.bound([chatId, 0], [chatId, Number.MAX_SAFE_INTEGER]);
    const out: SceneRecord[] = [];
    await new Promise<void>((resolve, reject) => {
      const req = store.index('chat_created').openCursor(range, 'prev');
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        const sc = cursor.value as SceneRecord;
        if (!revIds || revIds.has(sc.rev_id)) {
          out.push(sc);
          if (limit && out.length >= limit) return resolve();
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('Scene cursor failed'));
    });
    return out;
  }

  async saveRunTrace(trace: RunTrace): Promise<void> {
    const db = await this.open();
    const tx = db.transaction('run_traces', 'readwrite');
    const done = txDone(tx);
    const store = tx.objectStore('run_traces');
    store.put(structuredClone(trace));
    const all = (await reqToPromise(store.index('chat_id').getAll(trace.chat_id))) as RunTrace[];
    all.sort((a, b) => b.created_at - a.created_at);
    for (const stale of all.slice(MAX_RUN_TRACES_PER_CHAT)) {
      store.delete(stale.run_id);
    }
    await done;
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
    const db = await this.open();
    const tx = db.transaction('run_traces', 'readwrite');
    const done = txDone(tx);
    const store = tx.objectStore('run_traces');
    const all = (await reqToPromise(store.index('chat_id').getAll(chatId))) as RunTrace[];
    for (const t of all) store.delete(t.run_id);
    await done;
  }

  /** 按 chat_model 复合索引范围以键游标清理指定聊天的向量（避免全库扫描与反序列化） */
  private deleteChatVectors(
    vecStore: IDBObjectStore,
    chatId: string,
    keepMemIds?: ReadonlySet<string>,
  ): Promise<void> {
    const range = IDBKeyRange.bound([chatId, ''], [chatId, '\uffff']);
    return new Promise<void>((resolve, reject) => {
      const req = vecStore.index('chat_model').openKeyCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        const pk = cursor.primaryKey as [string, string];
        const memId = Array.isArray(pk) ? pk[0] : '';
        if (!keepMemIds || !keepMemIds.has(memId)) {
          vecStore.delete(cursor.primaryKey);
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error ?? new Error('Vector key cursor failed'));
    });
  }

  async gcOrphans(chatId: string, keepRevIds: Set<string>): Promise<GcResult> {
    const db = await this.open();
    const tx = db.transaction(['revisions', 'memories', 'memory_vectors', 'scenes'], 'readwrite');
    const done = txDone(tx);
    let deletedRevisions = 0;
    let deletedMemories = 0;
    let deletedScenes = 0;

    const revStore = tx.objectStore('revisions');
    const revs = (await reqToPromise(revStore.index('chat_id').getAll(chatId))) as Revision[];
    for (const r of revs) {
      if (!keepRevIds.has(r.rev_id)) {
        revStore.delete(r.rev_id);
        deletedRevisions++;
      }
    }

    const memStore = tx.objectStore('memories');
    const mems = (await reqToPromise(memStore.index('chat_id').getAll(chatId))) as MemoryRecord[];
    const liveMemIds = new Set<string>();
    for (const m of mems) {
      if (m.created_rev_id && !keepRevIds.has(m.created_rev_id)) {
        memStore.delete(m.memory_id);
        deletedMemories++;
      } else {
        liveMemIds.add(m.memory_id);
        if (pruneInvalidatedRevs(m, keepRevIds)) {
          memStore.put(structuredClone(m));
        }
      }
    }

    await this.deleteChatVectors(tx.objectStore('memory_vectors'), chatId, liveMemIds);

    const sceneStore = tx.objectStore('scenes');
    const range = IDBKeyRange.bound([chatId, 0], [chatId, Number.MAX_SAFE_INTEGER]);
    const scenes = (await reqToPromise(
      sceneStore.index('chat_created').getAll(range),
    )) as SceneRecord[];
    for (const s of scenes) {
      if (!keepRevIds.has(s.rev_id)) {
        sceneStore.delete(s.scene_id);
        deletedScenes++;
      }
    }

    await done;
    return { deletedRevisions, deletedMemories, deletedScenes };
  }

  async resetChatData(chatId: string, clearedAfterFloor: number | null): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(
      ['chats', 'revisions', 'memories', 'memory_vectors', 'scenes', 'run_traces'],
      'readwrite',
    );
    const done = txDone(tx);

    const revStore = tx.objectStore('revisions');
    const revs = (await reqToPromise(revStore.index('chat_id').getAll(chatId))) as Revision[];
    for (const r of revs) revStore.delete(r.rev_id);

    const memStore = tx.objectStore('memories');
    const mems = (await reqToPromise(memStore.index('chat_id').getAll(chatId))) as MemoryRecord[];
    for (const m of mems) memStore.delete(m.memory_id);

    await this.deleteChatVectors(tx.objectStore('memory_vectors'), chatId);

    const sceneStore = tx.objectStore('scenes');
    const range = IDBKeyRange.bound([chatId, 0], [chatId, Number.MAX_SAFE_INTEGER]);
    const scenes = (await reqToPromise(
      sceneStore.index('chat_created').getAll(range),
    )) as SceneRecord[];
    for (const s of scenes) sceneStore.delete(s.scene_id);

    const traceStore = tx.objectStore('run_traces');
    const traces = (await reqToPromise(traceStore.index('chat_id').getAll(chatId))) as RunTrace[];
    for (const t of traces) traceStore.delete(t.run_id);

    const chatStore = tx.objectStore('chats');
    const existing = (await reqToPromise(chatStore.get(chatId))) as ChatMeta | undefined;
    if (existing) {
      existing.head_rev_id = null;
      existing.cleared_after_floor = clearedAfterFloor;
      existing.world_baseline = '';
      existing.bootstrapped_at = null;
      existing.updated_at = Date.now();
      chatStore.put(existing);
    }

    await done;
  }

  /** 单只读事务导出全部 4 表，保证并发推演下备份快照内部一致 */
  async exportChatBundle(chatId: string): Promise<ChatBackup | null> {
    const db = await this.open();
    const tx = db.transaction(['chats', 'revisions', 'memories', 'scenes'], 'readonly');
    const rawChat = (await reqToPromise(tx.objectStore('chats').get(chatId))) as
      | ChatMeta
      | undefined;
    if (!rawChat) return null;
    const chat: ChatMeta = {
      ...rawChat,
      switches: { ...ChatSwitchesSchema.parse({}), ...(rawChat.switches ?? {}) },
    };
    const sceneRange = IDBKeyRange.bound([chatId, 0], [chatId, Number.MAX_SAFE_INTEGER]);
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
      memories: rawMems.sort((a, b) => a.created_at - b.created_at),
      scenes: rawScenes.sort((a, b) => b.created_at - a.created_at),
    };
  }

  async importChatBundle(bundle: ChatBackup): Promise<void> {
    const chatId = bundle.chat.chat_id;
    const db = await this.open();
    const tx = db.transaction(
      ['chats', 'revisions', 'memories', 'memory_vectors', 'scenes', 'run_traces'],
      'readwrite',
    );
    const done = txDone(tx);

    const revStore = tx.objectStore('revisions');
    const oldRevs = (await reqToPromise(revStore.index('chat_id').getAll(chatId))) as Revision[];
    for (const r of oldRevs) revStore.delete(r.rev_id);

    const memStore = tx.objectStore('memories');
    const oldMems = (await reqToPromise(memStore.index('chat_id').getAll(chatId))) as MemoryRecord[];
    for (const m of oldMems) memStore.delete(m.memory_id);

    await this.deleteChatVectors(tx.objectStore('memory_vectors'), chatId);

    const sceneStore = tx.objectStore('scenes');
    const range = IDBKeyRange.bound([chatId, 0], [chatId, Number.MAX_SAFE_INTEGER]);
    const oldScenes = (await reqToPromise(
      sceneStore.index('chat_created').getAll(range),
    )) as SceneRecord[];
    for (const s of oldScenes) sceneStore.delete(s.scene_id);

    const traceStore = tx.objectStore('run_traces');
    const oldTraces = (await reqToPromise(traceStore.index('chat_id').getAll(chatId))) as RunTrace[];
    for (const t of oldTraces) traceStore.delete(t.run_id);

    tx.objectStore('chats').put(structuredClone(bundle.chat));
    for (const r of bundle.revisions) revStore.put(structuredClone(normalizeRevision(r)));
    for (const m of bundle.memories) memStore.put(structuredClone(m));
    for (const s of bundle.scenes) sceneStore.put(structuredClone(s));

    await done;
  }
}
