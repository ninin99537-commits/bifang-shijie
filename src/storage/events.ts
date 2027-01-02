import type { MemoryMode, MemoryRecord } from './schema';

export interface SemanticGreenlightRecallHit {
  id: string;
  comment: string;
  score: number;
}

export interface MainAiRecallSnapshot {
  chatId: string;
  revId: string | null;
  at: number;
  mode: MemoryMode;
  degradeReasons: string[];
  chronicleIndexCount: number;
  fixedIds: string[];
  recalledMemories: MemoryRecord[];
  semanticGreenlightHits?: SemanticGreenlightRecallHit[];
}

export interface WorldEventMap {
  'branch:changed': {
    chatId: string;
    revId: string | null;
    reason: 'rollback' | 'swipe' | 'checkout' | 'reset' | 'manual_edit';
  };
  'stage1:committed': {
    chatId: string;
    revId: string;
    floor: number;
  };
  'round:committed': {
    chatId: string;
    revId: string;
    floor: number;
    storyTime: string;
    highlights: string[];
  };
  'recall:updated': MainAiRecallSnapshot | { chatId: string; cleared: true };
  'recall:progress': {
    chatId: string;
    active: boolean;
    stage?: string;
    startedAt?: number;
  };
  'world:bootstrapped': {
    chatId: string;
    revId: string;
    entityCount: number;
  };
  'world:mutated': { chatId: string };
  'thread:missed': { chatId: string; revId: string; threadId: string; outcome: string };
  'secret:revealed': {
    chatId: string;
    revId: string;
    edgeId: string;
    subject: string;
    object: string;
  };
}

export interface WorldEventSubscriber {
  on<K extends keyof WorldEventMap>(
    event: K,
    handler: (payload: WorldEventMap[K]) => void,
  ): () => void;
}

export class WorldEventBus implements WorldEventSubscriber {
  private listeners = new Map<string, Set<(payload: unknown) => void>>();

  on<K extends keyof WorldEventMap>(
    event: K,
    handler: (payload: WorldEventMap[K]) => void,
  ): () => void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(handler as (payload: unknown) => void);
    this.listeners.set(event, set);
    return () => set.delete(handler as (payload: unknown) => void);
  }

  /** 对外只读事件订阅视图（防止全局脚本伪造内部 emit） */
  readonlyView(): WorldEventSubscriber {
    return {
      on: (event, handler) => this.on(event, payload => handler(structuredClone(payload))),
    };
  }

  emit<K extends keyof WorldEventMap>(event: K, payload: WorldEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        const ret = fn(payload) as unknown;
        if (ret && typeof (ret as Promise<unknown>).catch === 'function') {
          (ret as Promise<unknown>).catch((err) => {
            console.warn(`[ElsewhereWorld] async event listener error (${String(event)}):`, err);
          });
        }
      } catch (err) {
        console.warn(`[ElsewhereWorld] event listener error (${String(event)}):`, err);
      }
    }
  }
}
