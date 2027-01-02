import { isNarrativeRecord, isUncertainMemory, type EntityRecord, type MemoryRecord, type RelationEdge, type WorldDelta, type WorldSnapshot } from '@/storage/schema';

export function isPlayerRef(ref: string, playerName?: string): boolean {
  const clean = ref.trim();
  if (!clean) return false;
  if (clean === 'PLAYER' || clean === '主角' || clean === '玩家' || clean === '你') return true;
  return Boolean(playerName?.trim() && clean.toLowerCase() === playerName.trim().toLowerCase());
}

export function findEntity(
  entities: EntityRecord[],
  idOrName?: string | null,
  includeArchived = false,
): EntityRecord | undefined {
  if (!idOrName) return undefined;
  const q = idOrName.trim();
  if (!q) return undefined;
  const low = q.toLowerCase();
  const pool = includeArchived ? entities : entities.filter((e) => e.status !== 'archived');
  const exact = pool.find((e) => e.entity_id === q);
  if (exact) return exact;
  const named = pool.filter((e) => e.name.toLowerCase() === low);
  const hits = named.length ? named : pool.filter((e) => e.aliases.some((a) => a.toLowerCase() === low));
  return hits.length === 1 ? hits[0] : undefined;
}

export function isLiveNpc(e: EntityRecord): boolean {
  return e.kind === 'npc' && e.status !== 'unintroduced' && e.status !== 'deceased' && e.status !== 'archived';
}

/** 先解析人物身份，再核对资格，防止不合格的同名人物被别名顶替。 */
export function findLiveNpc(entities: readonly EntityRecord[], ref: string): EntityRecord | undefined {
  const npc = findEntity(entities.filter(e => e.kind === 'npc'), ref);
  return npc && isLiveNpc(npc) ? npc : undefined;
}

interface BackstageScope {
  allowedOffscreenIds?: ReadonlySet<string>;
  factionTurnEnabled?: boolean;
  authorizedFactions?: ReadonlySet<string>;
}

export function isBackstageEntity(e: EntityRecord, scope: BackstageScope): boolean {
  if (e.status !== 'active' || e.sim_tier === 'background') return false;
  if (e.kind === 'npc') return !scope.allowedOffscreenIds || scope.allowedOffscreenIds.has(e.entity_id);
  return e.kind !== 'faction' || (scope.factionTurnEnabled !== false &&
    (!scope.authorizedFactions || scope.authorizedFactions.has(e.entity_id)));
}

/** 人物独白、反思和投信的资格相同。显式外围即使进入候选集也不能细演。 */
export function isFocusNpc(e: EntityRecord, scope: BackstageScope, focus?: ReadonlySet<string>): boolean {
  return e.kind === 'npc' && e.sim_tier !== 'peripheral' && isBackstageEntity(e, scope) &&
    (!focus || focus.has(e.entity_id));
}

/** 提示与结算共用同一份离场代表名单。先在完整名册消歧，再核对离场资格。 */
export function factionRepresentatives(base: WorldSnapshot, group: EntityRecord, scope: BackstageScope) {
  const reps = new Map<string, { name: string; mandate?: string }>();
  if (group.kind !== 'faction' || !isBackstageEntity(group, scope)) return reps;
  const npcs = base.entities.filter(e => e.kind === 'npc');
  // 已归档的负责人仍是具名人选，不能绕过其资格限制改用集体决策。
  const leader = findEntity(npcs, group.leader_name, true);
  if (leader && (isBackstageEntity(leader, scope) || leader.status === 'unintroduced')) {
    reps.set(leader.entity_id, { name: leader.name });
  }
  for (const edge of base.relations) {
    if (edge.from_id !== group.entity_id || !edge.mandate?.trim()) continue;
    const actor = npcs.find(e => e.entity_id === edge.to_id);
    if (actor && isBackstageEntity(actor, scope)) reps.set(actor.entity_id, { name: actor.name, mandate: edge.mandate });
  }
  if (!leader && !reps.size) {
    reps.set(group.entity_id, { name: `${group.name}高层`, mandate: '组织集体决策' });
  }
  return reps;
}

/** 组织权限可以向上逐级核验，签署人只记录在本人通过核验的原决策上。 */
export function authorizeFactionDecisions(
  base: WorldSnapshot, decisions: WorldDelta['faction_decisions'], scope: BackstageScope,
  decisionActors?: Map<NonNullable<WorldDelta['faction_decisions']>[number], string>,
): Set<string> {
  const allowed = new Set<string>();
  for (const d of decisions ?? []) {
    if (!d.evidence.trim()) continue;
    const visited = new Set<string>();
    let id: string | null | undefined = d.faction_id;
    while (id && !visited.has(id)) {
      const group = base.entities.find(e => e.entity_id === id && e.kind === 'faction');
      if (!group) break;
      const actor = factionRepresentatives(base, group, scope).get(d.actor_id);
      if (!actor) break;
      if (id === d.faction_id) decisionActors?.set(d, actor.name);
      allowed.add(id);
      visited.add(id);
      id = group.parent_id;
    }
  }
  return allowed;
}

/** 主角可见不等于人人皆知。街头传闻须按地区与时间判断，不能从个人记忆推断传播范围。 */
export function isOpenFact(m: MemoryRecord): boolean {
  return !m.owner_ids.length && m.visibility !== 'secret' && m.kind === 'episodic' &&
    m.source_type === 'witnessed' && !isUncertainMemory(m) && !m.propagation_path.length;
}

function matchesEntity(e: EntityRecord, id: string): boolean {
  return id === e.entity_id || !!e.merged_from_ids?.includes(id);
}

export function ownsMemory(e: EntityRecord, m: MemoryRecord): boolean {
  return !isNarrativeRecord(m) && m.owner_ids.some((id) => matchesEntity(e, id));
}

export function alreadyKnows(e: EntityRecord, source: MemoryRecord, memories: readonly MemoryRecord[]): boolean {
  return memories.some((m) => (m.origin_memory_id ?? m.memory_id) === (source.origin_memory_id ?? source.memory_id)
    && m.kind !== 'reflection' && ownsMemory(e, m));
}

/** 用推演前的地点和关系确认接触机会。关系有方向，联络渠道可双向使用。 */
export function buildSocialContacts(
  entities: readonly EntityRecord[],
  relations: readonly RelationEdge[],
  scope: BackstageScope,
) {
  const actors = entities.filter((e) => e.kind !== 'region' && isBackstageEntity(e, scope));
  const byId = new Map(actors.map((e) => [e.entity_id, e]));
  const links = new Map(actors.map((e) => [e.entity_id, new Map<string, RelationEdge[]>()]));
  for (const r of relations) {
    if (!byId.has(r.from_id) || !byId.has(r.to_id)) continue;
    for (const [a, b] of [[r.from_id, r.to_id], [r.to_id, r.from_id]]) {
      const neighbors = links.get(a)!;
      neighbors.set(b, [...(neighbors.get(b) ?? []), r]);
    }
  }
  const parents = new Set(entities.filter((e) => e.kind === 'region').map((e) => e.parent_id));
  const broad = new Set(entities.filter((e) => parents.has(e.entity_id)).map((e) => e.name));
  const places = new Map(actors.map((e) => {
    // 保留场所层级，不能把不同地区的同名房间当作同一间。
    const place = e.state.location_detail.trim();
    return [e.entity_id, broad.has(place) ? '' : place];
  }));

  function between(a: string, b: string) {
    const left = byId.get(a);
    const right = byId.get(b);
    if (!left || !right || a === b) return;
    const region = left.state.location_region_id;
    const other = right.state.location_region_id;
    const place = (region === other) && places.get(a) === places.get(b) ? places.get(a) : '';
    const edges = links.get(a)!.get(b) ?? [];
    if (place || edges.length) return { place: place || '已有往来，可尝试联络', edges };
    for (const id of links.get(a)!.keys()) {
      const via = byId.get(id)!;
      if (via.kind === 'faction' && links.get(b)!.has(id)) return { place: `可经${via.name}联络`, edges };
    }
    return undefined;
  }
  return { actors, between };
}

export interface CoLocationCollision {
  place: string;
  actors: Array<{ id: string; name: string; kind: EntityRecord['kind'] }>;
  tension: string;
}

/** 只提示有接触依据的组合，事实、动机与是否采取行动分开。 */
export function detectCoLocationCollisions(
  snapshot: WorldSnapshot,
  offscreenNpcIds: readonly string[],
  maxItems = 4,
  factionTurnEnabled = true,
  context?: {
    focusNpcIds: readonly string[];
    hotMemories: readonly MemoryRecord[];
    knownMemories: readonly MemoryRecord[];
  },
): CoLocationCollision[] {
  const { actors, between } = buildSocialContacts(snapshot.entities, snapshot.relations, {
    allowedOffscreenIds: new Set(offscreenNpcIds), factionTurnEnabled,
  });
  const focus = new Set(context?.focusNpcIds ?? offscreenNpcIds);
  const candidates: Array<CoLocationCollision & { priority: number }> = [];
  for (const [i, a] of actors.entries()) {
    for (let j = i + 1; j < actors.length; j++) {
      const b = actors[j];
      const left = a.entity_id;
      const right = b.entity_id;
      const focused = Number(focus.has(left)) + Number(focus.has(right));
      if (!focused && a.kind === 'npc' && b.kind === 'npc') continue;
      const contact = between(left, right);
      if (!contact) continue;
      const { place, edges } = contact;
      const reasons: string[] = [];
      let priority = focused;
      for (const r of edges) {
        const from = r.from_id === left ? a : b;
        const mod = r.modifiers.find((m) => m.unresolved);
        const tense = (r.trust_value ?? 50) < 35 || (r.stance_value ?? 50) < 35;
        const reason = mod ? `${mod.polarity === 'positive' ? '人情' : '心结'}「${mod.label}」` : tense ? '心存戒备' : r.relation_type;
        if (reason) reasons.push(`${from.name}→${from === a ? b.name : a.name}：${reason}`);
        priority += mod || tense ? 4 : 1;
      }
      const shared = snapshot.threads.find((t) => !t.frozen && t.kind !== 'promise' &&
        ['active', 'incubating', 'converging'].includes(t.status) &&
        ((t.owner_id === left && t.counterparty_ids.includes(right)) ||
         (t.owner_id === right && t.counterparty_ids.includes(left))));
      if (shared) {
        reasons.push(`共同牵涉${shared.thread_id}`);
        priority += 4;
      }
      if (context) {
        for (const m of context.hotMemories) {
          if (m.kind === 'reflection' || ownsMemory(a, m) === ownsMemory(b, m)) continue;
          const [source, other] = ownsMemory(a, m) ? [a, b] : [b, a];
          if (![...m.entity_ids, ...m.focal_entity_ids].some((id) => matchesEntity(other, id))) continue;
          if (m.propagation_path.some((hop) => matchesEntity(other, hop.from_id) || matchesEntity(other, hop.to_id))) continue;
          if (alreadyKnows(other, m, context.knownMemories)) continue;
          reasons.push(`${source.name}知悉${m.memory_id}，涉及${other.name}，权衡告知或保密`);
          priority += 6;
          break;
        }
      }
      candidates.push({
        place, priority,
        actors: [a, b].map((e) => ({ id: e.entity_id, name: e.name, kind: e.kind })),
        tension: reasons.join('；') || (edges.length ? '结合既有关系核对彼此诉求' : '先判断是否有共同事务'),
      });
    }
  }
  return candidates.sort((a, b) => b.priority - a.priority).slice(0, maxItems)
    .map(({ place, actors, tension }) => ({ place, actors, tension }));
}
