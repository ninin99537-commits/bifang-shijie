import { collectAncestorRevIds, type WorldRepository } from '@/storage/repository';
import { WorldEventBus, type WorldEventMap } from '@/storage/events';
import { searchMemoriesL1, type MemorySearchResult } from '@/memory/retrieval';
import type {
  EntityKind,
  EntityRecord,
  MemoryKind,
  RelationEdge,
  Revision,
  RumorRecord,
  SceneRecord,
  ThreadRecord,
} from '@/storage/schema';

export { WorldEventBus, type WorldEventMap };

export interface WorldReadAPI {
  getCurrentRevision(chatId: string): Promise<Revision | null>;
  getActiveEntities(chatId: string, kind?: EntityKind): Promise<EntityRecord[]>;
  getActiveThreads(chatId: string): Promise<ThreadRecord[]>;
  getReachableRumors(chatId: string, regionId?: string | null): Promise<RumorRecord[]>;
  getRelations(chatId: string, entityId?: string): Promise<RelationEdge[]>;
  searchMemories(
    chatId: string,
    req: { query: string; entity_ids?: string[]; kinds?: MemoryKind[]; limit?: number },
  ): Promise<MemorySearchResult>;
  getRecentScenes(chatId: string, limit?: number): Promise<SceneRecord[]>;
}

export function createWorldReadAPI(repo: WorldRepository): WorldReadAPI {
  async function getHead(chatId: string): Promise<Revision | null> {
    const chat = await repo.getChat(chatId);
    if (!chat?.head_rev_id) return null;
    return repo.getRevision(chat.head_rev_id);
  }

  return {
    getCurrentRevision: getHead,

    async getActiveEntities(chatId, kind) {
      const head = await getHead(chatId);
      if (!head) return [];
      return head.snapshot.entities.filter(
        (e) => e.status === 'active' && (kind === undefined || e.kind === kind),
      );
    },

    async getActiveThreads(chatId) {
      const head = await getHead(chatId);
      if (!head) return [];
      return head.snapshot.threads.filter(
        (t) => t.status === 'active' || t.status === 'incubating' || t.status === 'converging',
      );
    },

    async getReachableRumors(chatId, regionId) {
      const head = await getHead(chatId);
      if (!head) return [];
      const reg = regionId ?? head.player_region_id;
      return head.snapshot.rumors.filter(
        (r) =>
          r.visibility === 'public' &&
          r.status === 'ripe' &&
          (r.channels.length === 0 || (reg !== null && r.channels.includes(reg))),
      );
    },

    async getRelations(chatId, entityId) {
      const head = await getHead(chatId);
      if (!head) return [];
      return head.snapshot.relations.filter(
        (r) => !entityId || r.from_id === entityId || r.to_id === entityId,
      );
    },

    async searchMemories(chatId, req) {
      const head = await getHead(chatId);
      if (!head) {
        return {
          hits: [],
          mode: 'fallback_local',
          degrade_reasons: [],
          radar: '尚无修订版',
        };
      }
      const revs = await repo.listRevisions(chatId);
      const ancestorIds = collectAncestorRevIds(revs, head.rev_id);
      const mems = await repo.listMemories(chatId, {
        revIds: ancestorIds,
        maxRevealOrder: head.story_order,
        includePinned: true,
      });
      return searchMemoriesL1(mems, head.snapshot.disclosure_edges, {
        query: req.query,
        entity_ids: req.entity_ids,
        kinds: req.kinds,
        limit: req.limit,
        max_order: head.story_order,
        ancestor_rev_ids: ancestorIds,
      });
    },

    async getRecentScenes(chatId, limit = 10) {
      const head = await getHead(chatId);
      if (!head) return [];
      const revs = await repo.listRevisions(chatId);
      const ancestorIds = collectAncestorRevIds(revs, head.rev_id);
      const all = await repo.listScenes(chatId, undefined, Math.max(limit * 3, 30));
      return all.filter((s) => ancestorIds.has(s.rev_id)).slice(0, limit);
    },
  };
}
