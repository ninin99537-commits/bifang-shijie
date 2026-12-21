import { MAX_RUN_TRACES_PER_CHAT, type WorldRepository } from './repository';
import type {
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
      const req = indexedDB.open(this.dbName, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('chats')) {
          const s = db.createObjectStore('chats', { keyPath: 'chat_id' });
          s.createIndex('updated_at', 'updated_at');
        }
        if (!db.objectStoreNames.contains('revisions')) {
          const s = db.createObjectStore('revisions', { keyPath: 'rev_id' });
          s.createIndex('chat_id', 'chat_id');
          s.createIndex('chat_floor_swipe', ['chat_id', 'floor', 'swipe_id']);
          s.createIndex('parent_rev_id', 'parent_rev_id');
        }
        if (!db.objectStoreNames.contains('memories')) {
          const s = db.createObjectStore('memories', { keyPath: 'memory_id' });
          s.createIndex('chat_id', 'chat_id');
          s.createIndex('chat_kind', ['chat_id', 'kind']);
          s.createIndex('chat_reveal', ['chat_id', 'reveal_order']);
          s.createIndex('chat_rev', ['chat_id', 'created_rev_id']);
          s.createIndex('content_hash', 'content_hash');
        }
        if (!db.objectStoreNames.contains('memory_vectors')) {
          const s = db.createObjectStore('memory_vectors', {
            keyPath: ['memory_id', 'model'],
          });
          s.createIndex('chat_model', ['chat_id', 'model']);
          s.createIndex('content_hash', 'content_hash');
        }
        if (!db.objectStoreNames.contains('scenes')) {
          const s = db.createObjectStore('scenes', { keyPath: 'scene_id' });
          s.createIndex('chat_rev', ['chat_id', 'rev_id']);
          s.createIndex('chat_kind', ['chat_id', 'kind']);
          s.createIndex('chat_created', ['chat_id', 'created_at']);
        }
        if (!db.objectStoreNames.contains('run_traces')) {
          const s = db.createObjectStore('run_traces', { keyPath: 'run_id' });
          s.createIndex('chat_id', 'chat_id');
          s.createIndex('chat_created', ['chat_id', 'created_at']);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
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
    return res ?? null;
  }

  async saveChat(meta: ChatMeta): Promise<void> {
    const db = await this.open();
    const tx = db.transaction('chats', 'readwrite');
    tx.objectStore('chats').put(structuredClone(meta));
    await txDone(tx);
  }

  async getRevision(revId: string): Promise<Revision | null> {
    const db = await this.open();
    const tx = db.transaction('revisions', 'readonly');
    const res = (await reqToPromise(tx.objectStore('revisions').get(revId))) as
      | Revision
      | undefined;
    return res ?? null;
  }

  async findRevisionByFloorSwipe(
    chatId: string,
    floor: number,
    swipeId: number,
  ): Promise<Revision | null> {
    const db = await this.open();
    const tx = db.transaction('revisions', 'readonly');
    const all = (await reqToPromise(
      tx.objectStore('revisions').index('chat_floor_swipe').getAll([chatId, floor, swipeId]),
    )) as Revision[];
    if (!all.length) return null;
    all.sort((a, b) => b.created_at - a.created_at);
    return all[0];
  }

  async listRevisions(chatId: string): Promise<Revision[]> {
    const db = await this.open();
    const tx = db.transaction('revisions', 'readonly');
    const all = (await reqToPromise(
      tx.objectStore('revisions').index('chat_id').getAll(chatId),
    )) as Revision[];
    return all.sort((a, b) => a.floor - b.floor || a.created_at - b.created_at);
  }

  async saveRevision(rev: Revision, advanceHead = true): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(['revisions', 'chats'], 'readwrite');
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
    await txDone(tx);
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
        if (filter?.revIds && !filter.revIds.has(m.created_rev_id)) return false;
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
    const store = tx.objectStore('memories');
    for (const rec of records) {
      store.put(structuredClone(rec));
    }
    await txDone(tx);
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
    const store = tx.objectStore('memory_vectors');
    for (const v of vectors) {
      store.put(structuredClone(v));
    }
    await txDone(tx);
  }

  async saveScene(scene: SceneRecord): Promise<void> {
    const db = await this.open();
    const tx = db.transaction('scenes', 'readwrite');
    tx.objectStore('scenes').put(structuredClone(scene));
    await txDone(tx);
  }

  async listScenes(chatId: string, revId?: string, limit?: number): Promise<SceneRecord[]> {
    const db = await this.open();
    const tx = db.transaction('scenes', 'readonly');
    const store = tx.objectStore('scenes');
    let all: SceneRecord[];
    if (revId !== undefined) {
      all = (await reqToPromise(store.index('chat_rev').getAll([chatId, revId]))) as SceneRecord[];
    } else {
      const range = IDBKeyRange.bound([chatId, 0], [chatId, Number.MAX_SAFE_INTEGER]);
      all = (await reqToPromise(store.index('chat_created').getAll(range))) as SceneRecord[];
    }
    all.sort((a, b) => b.created_at - a.created_at);
    return limit ? all.slice(0, limit) : all;
  }

  async saveRunTrace(trace: RunTrace): Promise<void> {
    const db = await this.open();
    const tx = db.transaction('run_traces', 'readwrite');
    const store = tx.objectStore('run_traces');
    store.put(structuredClone(trace));
    const all = (await reqToPromise(store.index('chat_id').getAll(trace.chat_id))) as RunTrace[];
    all.sort((a, b) => b.created_at - a.created_at);
    for (const stale of all.slice(MAX_RUN_TRACES_PER_CHAT)) {
      store.delete(stale.run_id);
    }
    await txDone(tx);
  }

  async listRunTraces(chatId: string, limit = MAX_RUN_TRACES_PER_CHAT): Promise<RunTrace[]> {
    const db = await this.open();
    const tx = db.transaction('run_traces', 'readonly');
    const all = (await reqToPromise(
      tx.objectStore('run_traces').index('chat_id').getAll(chatId),
    )) as RunTrace[];
    return all.sort((a, b) => b.created_at - a.created_at).slice(0, limit);
  }

  async gcOrphans(chatId: string, keepRevIds: Set<string>): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(['revisions', 'memories', 'memory_vectors', 'scenes'], 'readwrite');

    const revStore = tx.objectStore('revisions');
    const revs = (await reqToPromise(revStore.index('chat_id').getAll(chatId))) as Revision[];
    for (const r of revs) {
      if (!keepRevIds.has(r.rev_id)) revStore.delete(r.rev_id);
    }

    const memStore = tx.objectStore('memories');
    const mems = (await reqToPromise(memStore.index('chat_id').getAll(chatId))) as MemoryRecord[];
    const deadMemIds = new Set<string>();
    for (const m of mems) {
      if (!keepRevIds.has(m.created_rev_id) && !m.pinned) {
        memStore.delete(m.memory_id);
        deadMemIds.add(m.memory_id);
      }
    }

    if (deadMemIds.size > 0) {
      const vecStore = tx.objectStore('memory_vectors');
      const req = vecStore.openCursor();
      await new Promise<void>((resolve, reject) => {
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return resolve();
          const v = cursor.value as MemoryVector;
          if (v.chat_id === chatId && deadMemIds.has(v.memory_id)) {
            cursor.delete();
          }
          cursor.continue();
        };
        req.onerror = () => reject(req.error ?? new Error('GC cursor failed'));
      });
    }

    const sceneStore = tx.objectStore('scenes');
    const range = IDBKeyRange.bound([chatId, 0], [chatId, Number.MAX_SAFE_INTEGER]);
    const scenes = (await reqToPromise(
      sceneStore.index('chat_created').getAll(range),
    )) as SceneRecord[];
    for (const s of scenes) {
      if (!keepRevIds.has(s.rev_id)) sceneStore.delete(s.scene_id);
    }

    await txDone(tx);
  }
}
