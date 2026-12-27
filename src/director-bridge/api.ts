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

export type WorldReadScope = 'god' | 'public';

export interface WorldReadAPI {
  getCurrentRevision(chatId: string, opts?: { scope?: WorldReadScope }): Promise<Revision | null>;
  getActiveEntities(
    chatId: string,
    kind?: EntityKind,
    opts?: { scope?: WorldReadScope },
  ): Promise<EntityRecord[]>;
  getActiveThreads(chatId: string, opts?: { scope?: WorldReadScope }): Promise<ThreadRecord[]>;
  getReachableRumors(chatId: string, regionId?: string | null): Promise<RumorRecord[]>;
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
  const nextState = { ...e.state };
  delete nextState.secret_scheme;
  delete nextState.last_voice_snippet;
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
    state: nextState,
    ...(nextPhysio !== undefined ? { physiology: nextPhysio } : {}),
  };
  delete next.doctrine;
  delete next.leverage;
  return next;
}

function sanitizeRevisionForPublic(rev: Revision): Revision {
  const secretIds = new Set(
    rev.snapshot.entities.filter((e) => e.visibility === 'secret').map((e) => e.entity_id),
  );
  return {
    ...rev,
    snapshot: {
      ...rev.snapshot,
      entities: rev.snapshot.entities
        .filter((e) => e.visibility !== 'secret')
        .map(sanitizeEntityForPublic),
      relations: rev.snapshot.relations
        .filter(
          (r) =>
            r.visibility !== 'secret' &&
            !secretIds.has(r.from_id) &&
            !secretIds.has(r.to_id),
        )
        .map((r) => ({
          ...r,
          modifiers: (r.modifiers ?? []).filter((m) => m.visibility !== 'secret'),
        })),
      threads: rev.snapshot.threads.filter(
        (t) => t.visibility !== 'secret' && (!t.owner_id || !secretIds.has(t.owner_id)),
      ),
      metrics: rev.snapshot.metrics.filter((m) => m.visibility !== 'secret'),
      clues: rev.snapshot.clues.filter((c) => c.visibility !== 'secret'),
      disclosure_edges: rev.snapshot.disclosure_edges.filter(
        (d) => d.reveal_order <= rev.story_order,
      ),
    },
  };
}

export function createWorldReadAPI(repo: WorldRepository): WorldReadAPI {
  async function getHead(chatId: string): Promise<Revision | null> {
    const chat = await repo.getChat(chatId);
    if (!chat?.head_rev_id) return null;
    return repo.getRevision(chat.head_rev_id);
  }

  return {
    async getCurrentRevision(chatId, opts) {
      const head = await getHead(chatId);
      if (!head) return null;
      return opts?.scope === 'public' ? sanitizeRevisionForPublic(head) : head;
    },

    async getActiveEntities(chatId, kind, opts) {
      const head = await getHead(chatId);
      if (!head) return [];
      const isPublic = opts?.scope === 'public';
      return head.snapshot.entities
        .filter(
          (e) =>
            e.status === 'active' &&
            (kind === undefined || e.kind === kind) &&
            (!isPublic || e.visibility !== 'secret'),
        )
        .map((e) => (isPublic ? sanitizeEntityForPublic(e) : e));
    },

    async getActiveThreads(chatId, opts) {
      const head = await getHead(chatId);
      if (!head) return [];
      const isPublic = opts?.scope === 'public';
      const secretIds = isPublic
        ? new Set(
            head.snapshot.entities.filter((e) => e.visibility === 'secret').map((e) => e.entity_id),
          )
        : null;
      return head.snapshot.threads.filter(
        (t) =>
          (t.status === 'active' || t.status === 'incubating' || t.status === 'converging') &&
          (!isPublic ||
            (t.visibility !== 'secret' && (!t.owner_id || !secretIds!.has(t.owner_id)))),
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

    async getRelations(chatId, entityId, opts) {
      const head = await getHead(chatId);
      if (!head) return [];
      const isPublic = opts?.scope === 'public';
      const secretIds = isPublic
        ? new Set(
            head.snapshot.entities.filter((e) => e.visibility === 'secret').map((e) => e.entity_id),
          )
        : null;
      let list = head.snapshot.relations;
      if (isPublic) {
        list = list
          .filter(
            (r) =>
              r.visibility !== 'secret' &&
              !secretIds!.has(r.from_id) &&
              !secretIds!.has(r.to_id),
          )
          .map((r) => ({
            ...r,
            modifiers: (r.modifiers ?? []).filter((m) => m.visibility !== 'secret'),
          }));
      }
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
      const mems = isPublic
        ? rawMems.filter((m) => m.visibility !== 'secret' && m.kind !== 'reflection')
        : rawMems;
      return searchMemoriesL1(mems, head.snapshot.disclosure_edges, {
        query: req.query,
        entity_ids: req.entity_ids,
        entities: isPublic
          ? head.snapshot.entities.filter((e) => e.visibility !== 'secret')
          : head.snapshot.entities,
        kinds: isPublic ? req.kinds?.filter((k) => k !== 'reflection') : req.kinds,
        limit: req.limit,
        max_order: head.story_order,
        ancestor_rev_ids: ancestorIds,
      });
    },

    async getRecentScenes(chatId, limit = 10, opts) {
      const chat = await repo.getChat(chatId);
      if (!chat?.head_rev_id) return [];
      const headers = await repo.listRevisionHeaders(chatId);
      if (!headers.some((r) => r.rev_id === chat.head_rev_id)) return [];
      const ancestorIds = collectAncestorRevIds(headers, chat.head_rev_id);
      const scenes = await repo.listScenes(
        chatId,
        undefined,
        opts?.scope === 'public' ? undefined : limit,
        ancestorIds,
      );
      if (opts?.scope !== 'public') return scenes;
      return scenes.filter((s) => s.visibility === 'public').slice(0, limit);
    },
  };
}
