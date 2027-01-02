import { collectAncestorRevIds, type WorldRepository } from '@/storage/repository';
import { publicKnowledge } from '@/storage/visibility';
import { WorldEventBus, type WorldEventMap, type WorldEventSubscriber } from '@/storage/events';
import { filterVisibleMemories, searchMemoriesL1, type MemorySearchRequest, type MemorySearchResult } from '@/memory/retrieval';
import { searchMemoriesHybrid } from '@/memory/hybrid-retriever';
import {
  buildEntityCanonicalMap,
  canonicalizeEntityId,
  completeBranchIds,
  collectReachablePublicRumors as collectReachableRumorsSSOT,
  type EntityKind,
  type EntityRecord,
  type MemoryKind,
  type MemoryRecord,
  type MemoryRuntimeConfig,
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

function sanitizeRevisionForPublic({ revision, entities }: ReturnType<typeof publicKnowledge>): Revision {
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
    return head && scope === 'public' ? sanitizeRevisionForPublic(publicKnowledge(head, chat.comm_speed)) : head;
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

/** 打开时固定版本、祖先链和知情范围。后续查询不再读取当前头指针。 */
export function createDirectorReader({ repo, getMemoryConfig, fetchFn }: {
  repo: WorldRepository;
  getMemoryConfig?: () => MemoryRuntimeConfig | undefined;
  fetchFn?: typeof fetch;
}) {
  return {
    async open({ chatId, revId, scope, signal }: {
      chatId: string;
      revId?: string;
      scope: WorldReadScope;
      signal?: AbortSignal;
    }) {
      signal?.throwIfAborted();
      if (scope !== 'public' && scope !== 'god') throw new Error('必须明确指定导演读取范围');
      const chat = await repo.getChat(chatId);
      const target = revId ?? chat?.head_rev_id;
      if (!chat || !target) throw new Error('聊天尚无可读取的版本');
      const [raw, headers] = await Promise.all([repo.getRevision(target), repo.listRevisionHeaders(chatId)]);
      signal?.throwIfAborted();
      const ancestors = completeBranchIds(headers, target);
      if (!raw || raw.chat_id !== chatId || !ancestors) throw new Error('版本不属于当前聊天或祖先链不完整');

      const publicView = publicKnowledge(raw, chat.comm_speed);
      const view = scope === 'public' ? publicView : undefined;
      const revision = view ? sanitizeRevisionForPublic(view) : raw;
      const { snapshot, story_order } = revision;
      const meta = { ...chat, head_rev_id: target };
      if (view) {
        if (!view.visible(meta.world_baseline)) meta.world_baseline = '';
        const visibleIds = new Set(snapshot.entities.map(e => e.entity_id));
        meta.entity_avatars = Object.fromEntries(Object.entries(meta.entity_avatars).filter(([id]) => visibleIds.has(id)));
      }

      const readVisible = async (ids?: readonly string[]) => {
        signal?.throwIfAborted();
        const rows = ids
          ? await Promise.all([...new Set(ids)].map(id => repo.getMemory(chatId, id)))
          : await repo.listMemories(chatId, { revIds: ancestors, maxRevealOrder: story_order });
        signal?.throwIfAborted();
        const owned = rows.filter((m): m is MemoryRecord =>
          m?.chat_id === chatId && ancestors.has(m.created_rev_id));
        const visible = filterVisibleMemories(owned, ancestors, story_order);
        return view ? visible.flatMap(view.projectMemory) : visible;
      };

      // 同一读者的并发查询共享进行中的扫描，返回给调用者的记录不得改写缓存。
      let scan: Promise<MemoryRecord[]> | undefined;
      const visibleMemories = async () => {
        signal?.throwIfAborted();
        const rows = await (scan ??= readVisible());
        signal?.throwIfAborted();
        return rows;
      };

      return {
        getRevision: () => structuredClone(revision),
        getChatMeta: () => structuredClone(meta),
        async lookupMemoriesByIds(ids: readonly string[]) {
          if (!scan) return readVisible(ids);
          const byId = new Map((await visibleMemories()).map(m => [m.memory_id, m]));
          return structuredClone([...new Set(ids)].flatMap(id => byId.get(id) ?? []));
        },
        async getRecentChronicles(limit = 10) {
          const rows = (await visibleMemories()).filter(m => m.kind === 'chronicle');
          rows.sort((a, b) => b.reveal_order - a.reveal_order || b.created_at - a.created_at);
          return structuredClone(rows.slice(0, Math.max(0, limit)));
        },
        async recallMemories(req: Pick<MemorySearchRequest, 'query' | 'entity_ids' | 'kinds' | 'limit'>) {
          const allMemories = await visibleMemories();
          const request = { ...req, entities: snapshot.entities, max_order: story_order, ancestor_rev_ids: ancestors };
          const result = await searchMemoriesHybrid({
            repo, chatId, allMemories, disclosureEdges: snapshot.disclosure_edges, request,
            config: getMemoryConfig?.(), publicView, fetchFn, signal,
          });
          signal?.throwIfAborted();
          return structuredClone(result);
        },
      };
    },
  };
}
