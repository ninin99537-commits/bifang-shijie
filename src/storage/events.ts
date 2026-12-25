import type { MemoryRecord } from './schema';

export interface SemanticGreenlightRecallHit {
  id: string;
  comment: string;
  score: number;
}

export interface MainAiRecallSnapshot {
  chatId: string;
  revId: string | null;
  at: number;
  mode: 'full' | 'degraded_no_l3' | 'degraded_no_l2' | 'fallback_local';
  degradeReasons: string[];
  chronicleIndexCount: number;
  fixedIds: string[];
  recalledMemories: MemoryRecord[];
  semanticGreenlightHits?: SemanticGreenlightRecallHit[];
}

export interface WorldEventMap {
  'round:committed': {
    chatId: string;
    revId: string;
    floor: number;
    storyTime: string;
    highlights: string[];
  };
  'recall:updated': MainAiRecallSnapshot | { chatId: string; cleared: true };
  'world:bootstrapped': {
    chatId: string;
    revId: string;
    entityCount: number;
  };
  'thread:missed': { chatId: string; revId: string; threadId: string; outcome: string };
  'secret:revealed': {
    chatId: string;
    revId: string;
    edgeId: string;
    subject: string;
    object: string;
  };
}

export class WorldEventBus {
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

  emit<K extends keyof WorldEventMap>(event: K, payload: WorldEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (err) {
        console.warn(`[ElsewhereWorld] event listener error (${String(event)}):`, err);
      }
    }
  }
}
