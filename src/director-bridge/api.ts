import { collectAncestorRevIds, type WorldRepository } from '@/storage/repository';
import { publicKnowledge } from '@/storage/visibility';
import { WorldEventBus, type WorldEventMap, type WorldEventSubscriber } from '@/storage/events';
import { searchMemoriesL1, type MemorySearchResult } from '@/memory/retrieval';
import {
  buildEntityCanonicalMap,
  canonicalizeEntityId,
  collectReachablePublicRumors as collectReachableRumorsSSOT,
  type CommSpeed,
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

export type WorldReadScope = 'god' | 'public';

export interface WorldReadAPI {
  getCurrentRevision(chatId: string, opts?: { scope?: WorldReadScope }): Promise<Revision | null>;
  getActiveEntities(
    chatId: string,
    kind?: EntityKind,
    opts?: { scope?: WorldReadScope },
  ): Promise<EntityRecord[]>;
  getActiveThreads(chatId: string, opts?: { scope?: WorldReadScope }): Promise<ThreadRecord[]>;
  getReachableRumors(chatId: string, regionId?: string | null, opts?: { scope?: WorldReadScope }): Promise<RumorRecord[]>;
  getRelations(
    chatId: string,
    entityId?: string,
    opts?: { scope?: WorldReadScope },
  ): Promise<RelationEdge[]>;
  searchMemories(
    chatId: string,
    req: {
      query: string;
      entity_ids?: string[];
      kinds?: MemoryKind[];
      limit?: number;
      scope?: WorldReadScope;
    },
  ): Promise<MemorySearchResult>;
  getRecentScenes(
    chatId: string,
    limit?: number,
    opts?: { scope?: WorldReadScope },
  ): Promise<SceneRecord[]>;
}

function sanitizeEntityForPublic(e: EntityRecord): EntityRecord {
  let nextPhysio = e.physiology;
  if (nextPhysio && nextPhysio.conception_day != null && nextPhysio.awareness !== '已确认') {
    nextPhysio = {
      ...nextPhysio,
      conception_day: null,
      phase: nextPhysio.awareness === '疑似' ? '近来经期推迟、偶有晨间不适' : '',
    };
  }
  const next: EntityRecord = {
    ...e,
    ...(nextPhysio !== undefined ? { physiology: nextPhysio } : {}),
  };
  delete next.doctrine;
  delete next.leverage;
  return next;
}

function sanitizeRevisionForPublic(rev: Revision, commSpeed?: CommSpeed): Revision {
  const { revision, entities } = publicKnowledge(rev, commSpeed);
  return {
    ...revision,
    snapshot: { ...revision.snapshot, entities: entities.map(sanitizeEntityForPublic) },
  };
}

export function createWorldReadAPI(repo: WorldRepository): WorldReadAPI {
  async function getHead(chatId: string, scope?: WorldReadScope): Promise<Revision | null> {
    const chat = await repo.getChat(chatId);
    if (!chat?.head_rev_id) return null;
    const head = await repo.getRevision(chat.head_rev_id);
    return head && scope === 'public' ? sanitizeRevisionForPublic(head, chat.comm_speed) : head;
  }

  return {
    getCurrentRevision(chatId, opts) {
      return getHead(chatId, opts?.scope);
    },

    async getActiveEntities(chatId, kind, opts) {
      const head = await getHead(chatId, opts?.scope);
      return head?.snapshot.entities.filter(
        (e) => e.status === 'active' && (kind === undefined || e.kind === kind),
      ) ?? [];
    },

    async getActiveThreads(chatId, opts) {
      const head = await getHead(chatId, opts?.scope);
      return head?.snapshot.threads.filter(
        (t) => t.status === 'active' || t.status === 'incubating' || t.status === 'converging',
      ) ?? [];
    },

    async getReachableRumors(chatId, regionId, opts) {
      const chat = await repo.getChat(chatId);
      if (!chat?.head_rev_id) return [];
      const head = await repo.getRevision(chat.head_rev_id);
      if (!head) return [];
      const reg = regionId !== undefined ? regionId : head.player_region_id;
      if (opts?.scope === 'public') {
        return publicKnowledge({ ...head, player_region_id: reg }, chat.comm_speed).revision.snapshot.rumors;
      }
      return collectReachableRumorsSSOT(
        head.snapshot.rumors,
        reg,
        head.snapshot.entities,
        head.story_day,
        chat.comm_speed,
      ).map(entry => entry.rumor);
    },

    async getRelations(chatId, entityId, opts) {
      const head = await getHead(chatId, opts?.scope);
      if (!head) return [];
      const list = head.snapshot.relations;
      if (!entityId) return list;
      const canonMap = buildEntityCanonicalMap(head.snapshot.entities);
      const target = canonicalizeEntityId(entityId, canonMap);
      return list.filter(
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
      const headers = await repo.listRevisionHeaders(chatId);
      const head = await repo.getRevision(chat.head_rev_id);
      if (!head) {
        return {
          hits: [],
          mode: 'fallback_local',
          degrade_reasons: [],
          radar: '尚无修订版',
        };
      }
      const isPublic = req.scope === 'public';
      const ancestorIds = collectAncestorRevIds(headers, head.rev_id);
      const rawMems = await repo.listMemories(chatId, {
        revIds: ancestorIds,
        maxRevealOrder: head.story_order,
      });
      const view = isPublic ? publicKnowledge(head, chat.comm_speed) : undefined;
      const mems = view ? rawMems.flatMap(view.projectMemory) : rawMems;
      const snapshot = (view?.revision ?? head).snapshot;
      return searchMemoriesL1(mems, snapshot.disclosure_edges, {
        query: req.query,
        entity_ids: req.entity_ids,
        entities: snapshot.entities,
        kinds: req.kinds,
        limit: req.limit,
        max_order: head.story_order,
        ancestor_rev_ids: ancestorIds,
      });
    },

    async getRecentScenes(chatId, limit = 10, opts) {
      // 纪要只有幕后原文，旧记录的公开标记也不能证明玩家已知。
      if (opts?.scope === 'public') return [];
      const chat = await repo.getChat(chatId);
      if (!chat?.head_rev_id) return [];
      const headers = await repo.listRevisionHeaders(chatId);
      if (!headers.some((r) => r.rev_id === chat.head_rev_id)) return [];
      const ancestorIds = collectAncestorRevIds(headers, chat.head_rev_id);
      return repo.listScenes(chatId, undefined, limit, ancestorIds);
    },
  };
}
