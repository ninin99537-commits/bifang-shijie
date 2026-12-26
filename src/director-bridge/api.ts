import { collectAncestorRevIds, type WorldRepository } from '@/storage/repository';
import { WorldEventBus, type WorldEventMap, type WorldEventSubscriber } from '@/storage/events';
import { searchMemoriesL1, type MemorySearchResult } from '@/memory/retrieval';
import {
  buildEntityCanonicalMap,
  canonicalizeEntityId,
  collectReachablePublicRumors as collectReachableRumorsSSOT,
  type EntityKind,
  type EntityRecord,
  type MemoryKind,
  type RelationEdge,
  type Revision,
  type RumorRecord,
  type SceneRecord,
  type ThreadRecord,
} from '@/storage/schema';

export { WorldEventBus, type WorldEventMap, type WorldEventSubscriber };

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
      const chat = await repo.getChat(chatId);
      if (!chat?.head_rev_id) return [];
      const head = await repo.getRevision(chat.head_rev_id);
      if (!head) return [];
      const reg = regionId !== undefined ? regionId : head.player_region_id;
      return collectReachableRumorsSSOT(
        head.snapshot.rumors,
        reg,
        head.snapshot.entities,
        head.story_day,
        chat.comm_speed,
      ).map((x) => x.rumor);
    },

    async getRelations(chatId, entityId) {
      const head = await getHead(chatId);
      if (!head) return [];
      if (!entityId) return head.snapshot.relations;
      const canonMap = buildEntityCanonicalMap(head.snapshot.entities);
      const target = canonicalizeEntityId(entityId, canonMap);
      return head.snapshot.relations.filter(
        (r) =>
          canonicalizeEntityId(r.from_id, canonMap) === target ||
          canonicalizeEntityId(r.to_id, canonMap) === target,
      );
    },

    async searchMemories(chatId, req) {
      const chat = await repo.getChat(chatId);
      if (!chat?.head_rev_id) {
        return {
          hits: [],
          mode: 'fallback_local',
          degrade_reasons: [],
          radar: '尚无修订版',
        };
      }
      const revs = await repo.listRevisions(chatId);
      const head = revs.find((r) => r.rev_id === chat.head_rev_id) ?? null;
      if (!head) {
        return {
          hits: [],
          mode: 'fallback_local',
          degrade_reasons: [],
          radar: '尚无修订版',
        };
      }
      const ancestorIds = collectAncestorRevIds(revs, head.rev_id);
      const mems = await repo.listMemories(chatId, {
        revIds: ancestorIds,
        maxRevealOrder: head.story_order,
      });
      return searchMemoriesL1(mems, head.snapshot.disclosure_edges, {
        query: req.query,
        entity_ids: req.entity_ids,
        entities: head.snapshot.entities,
        kinds: req.kinds,
        limit: req.limit,
        max_order: head.story_order,
        ancestor_rev_ids: ancestorIds,
      });
    },

    async getRecentScenes(chatId, limit = 10) {
      const chat = await repo.getChat(chatId);
      if (!chat?.head_rev_id) return [];
      const revs = await repo.listRevisions(chatId);
      if (!revs.some((r) => r.rev_id === chat.head_rev_id)) return [];
      const ancestorIds = collectAncestorRevIds(revs, chat.head_rev_id);
      return repo.listScenes(chatId, undefined, limit, ancestorIds);
    },
  };
}
