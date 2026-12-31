import {
  collectReachablePublicRumors,
  effectiveMemoryKind,
  hashText,
  resolveRegionChain,
  type CommSpeed,
  type EntityRecord,
  type MemoryRecord,
  type Revision,
  type WorldSnapshot,
} from './schema';

const normalized = (s: string) => s.normalize('NFKC').trim().toLowerCase();

/** 已知的保密原文只按完整片段匹配，整项不展示，不在句中挖掉几个词。 */
export function buildSecretNameFilter(entities: readonly EntityRecord[], hidden: string[] = []) {
  const secret = entities.filter(e => e.visibility === 'secret');
  const names = secret.flatMap(e => [e.name, ...e.aliases]);
  const ids = secret.flatMap(e => [e.entity_id, ...(e.merged_from_ids ?? [])]);
  const phrases = new Set([...names, ...hidden].map(normalized).filter(Boolean));
  const words = new Set<string>();
  for (const id of ids.map(normalized).filter(Boolean)) {
    if (/^[a-z0-9_]+$/.test(id)) words.add(id);
    else phrases.add(id);
  }
  const fragments = [...phrases];
  return (text?: string): boolean => {
    if (!text?.trim()) return false;
    if (!words.size && !fragments.length) return true;
    const clean = normalized(text);
    return !fragments.some(s => clean.includes(s)) &&
      !(words.size && clean.match(/[a-z0-9_]+/g)?.some(word => words.has(word)));
  };
}

/** 同一份实体表决定公开引用和文本边界。只在公开输出与远程调用处投影，幕后本地检索仍读原件。 */
export function publicAccess(entities?: readonly EntityRecord[], hidden: string[] = []) {
  const privateText = [...hidden];
  for (const { state } of entities ?? []) {
    if (state.secret_scheme) privateText.push(state.secret_scheme);
    if (state.last_voice_snippet) privateText.push(state.last_voice_snippet);
  }
  const visible = buildSecretNameFilter(entities ?? [], privateText);
  const ids = new Set(['PLAYER']);
  for (const e of entities ?? []) {
    if (e.visibility === 'secret' || e.status === 'archived' || !visible(e.name)) continue;
    ids.add(e.entity_id);
    for (const id of e.merged_from_ids ?? []) if (visible(id)) ids.add(id);
  }
  const hasId = (id: string) => !entities || ids.has(id);
  function clean<T extends object>(row: T, fields: readonly (keyof T)[]): T {
    const copy = { ...row };
    for (const field of fields) {
      const value = row[field];
      if (typeof value === 'string' && value && !visible(value)) Object.assign(copy, { [field]: '' });
    }
    return copy;
  }
  function projectMemory(m: MemoryRecord): MemoryRecord[] {
    if (m.visibility === 'secret' || m.kind === 'reflection' || !visible(m.summary)) return [];
    const result = clean(m, ['story_time', 'location', 'full_text', 'key_dialogue', 'source_detail', 'origin_memory_id']);
    result.kind = effectiveMemoryKind(m);
    result.owner_ids = m.owner_ids.filter(hasId);
    result.entity_ids = m.entity_ids.filter(hasId);
    result.focal_entity_ids = m.focal_entity_ids.filter(hasId);
    result.concepts = m.concepts.filter(visible);
    result.open_hooks = m.open_hooks.filter(visible);
    result.propagation_path = m.propagation_path.filter(h => hasId(h.from_id) && hasId(h.to_id))
      .map(h => clean(h, ['medium', 'story_time']));
    if (result.full_text !== m.full_text || result.key_dialogue !== m.key_dialogue ||
        result.location !== m.location || result.source_detail !== m.source_detail || result.story_time !== m.story_time ||
        result.concepts.length !== m.concepts.length || result.open_hooks.length !== m.open_hooks.length) {
      result.content_hash = hashText(JSON.stringify([m.content_hash, result.full_text, result.key_dialogue,
        result.location, result.source_detail, result.story_time, result.concepts, result.open_hooks]));
    }
    return [result];
  }
  return { visible, hasId, clean, projectMemory };
}

/** 人物公开不等于其所在地、私下计划和听到的消息都已公开。只裁剪读出的副本。 */
export function publicKnowledge(rev: Revision, commSpeed?: CommSpeed) {
  const snap = rev.snapshot;
  const byId = new Map(snap.entities.map((e) => [e.entity_id, e]));
  const local = new Set(resolveRegionChain(rev.player_region_id, byId).map((r) => r.entity_id));
  const arrivals = collectReachablePublicRumors(snap.rumors, rev.player_region_id, snap.entities, rev.story_day, commSpeed);
  // 同一事实可能有几种流传版本。已传到本地的说法有时只比原文多了“听说”。
  const heard = new Set<string>();
  for (const { rumor } of arrivals) {
    heard.add(rumor.mutated_text);
    if (rumor.mutated_text.includes(rumor.core_fact)) heard.add(rumor.core_fact);
  }
  const hidden: string[] = [];
  for (const r of snap.rumors) {
    if (!heard.has(r.mutated_text)) hidden.push(r.mutated_text);
    if (!heard.has(r.core_fact)) hidden.push(r.core_fact);
    if (r.external_sign && !(r.status === 'ripe' && r.origin_region_id && local.has(r.origin_region_id))) {
      hidden.push(r.external_sign);
    }
  }
  const { visible, hasId, clean, projectMemory } = publicAccess(snap.entities, hidden);
  const ref = (id?: string | null) => id && !hasId(id) ? null : id;
  const entities = snap.entities.filter(e => e.visibility !== 'secret' && visible(e.name)).map((e) => {
    const state = { ...e.state };
    const redacted = new Set(['secret_scheme', 'last_voice_snippet']);
    delete state.secret_scheme;
    delete state.last_voice_snippet;
    if (state.location_region_id && !hasId(state.location_region_id)) {
      state.location_region_id = null;
      state.location_detail = '';
      redacted.add('location_region_id');
      redacted.add('location_detail');
    }
    for (const key of ['location_detail', 'doing', 'next_intent', 'mood_state', 'current_goal', 'inner_burden',
      'anomaly_trace', 'resources', 'attire_items', 'injury_stamina', 'afterglow_note'] as const) {
      if (state[key] && !visible(state[key])) {
        state[key] = '';
        redacted.add(key);
      }
    }
    const reach = state.proactive_reach;
    if (reach && (!visible(reach.message) || (reach.medium && !visible(reach.medium)))) {
      state.proactive_reach = null;
      redacted.add('proactive_reach');
    }
    state.changed_fields = state.changed_fields.filter(f => !redacted.has(f) && visible(f));
    const entity = clean(e, ['identity_anchor', 'appearance', 'personality', 'background', 'age', 'speech_habit',
      'birth_date', 'deceased_at', 'deceased_reason', 'reveal_note', 'doctrine', 'leverage', 'faction_goal',
      'territory', 'leader_name', 'external_relations', 'controller', 'situation', 'core_boundary']);
    entity.aliases = e.aliases.filter(visible);
    entity.locked_fields = e.locked_fields.filter(visible);
    entity.parent_id = ref(e.parent_id);
    entity.ruler_faction_id = ref(e.ruler_faction_id);
    if (e.ruler_faction_id && !entity.ruler_faction_id) delete entity.controller;
    if (e.adjacent_region_ids) entity.adjacent_region_ids = e.adjacent_region_ids.filter(hasId);
    if (e.merged_from_ids) entity.merged_from_ids = e.merged_from_ids.filter(hasId);
    if (e.scars) entity.scars = e.scars.filter(visible);
    if (e.physiology) entity.physiology = clean(e.physiology, ['phase', 'protection']);
    return { ...entity, state };
  });
  const reachable = arrivals.filter(({ rumor }) => visible(rumor.mutated_text)).map(entry => {
    const r = entry.rumor;
    return { ...entry, rumor: {
      ...r, core_fact: '', channels: r.channels.filter(hasId), origin_region_id: ref(r.origin_region_id),
      external_sign: entry.relation === 'local' && visible(r.external_sign) ? r.external_sign : undefined,
    } };
  });
  const snapshot: WorldSnapshot = {
    ...snap, entities, last_round_highlights: [], rumors: reachable.map(entry => entry.rumor),
    weather: visible(snap.weather) ? snap.weather : undefined,
    continuation_points: snap.continuation_points.filter(visible),
    disclosure_edges: snap.disclosure_edges.filter(d =>
      d.reveal_order <= rev.story_order && hasId(d.subject_id) && hasId(d.object_id)),
    threads: snap.threads
      .filter(t => t.visibility === 'public' && (!t.owner_id || hasId(t.owner_id)) &&
        visible(t.title) && (!t.content || visible(t.content)) && (!t.result || visible(t.result)) &&
        (!t.due_label || visible(t.due_label)))
      .map(t => ({
        ...clean(t, ['missed_outcome', 'last_progress_time', 'source_memory_id']),
        location_region_id: ref(t.location_region_id) ?? null,
        counterparty_ids: t.counterparty_ids.filter(hasId),
        catalyst: visible(t.catalyst) ? t.catalyst : undefined,
        external_sign: visible(t.external_sign) ? t.external_sign : undefined,
      })),
    relations: snap.relations.filter(r => r.visibility !== 'secret' && hasId(r.from_id) && hasId(r.to_id))
      .map(r => ({
        ...clean(r, ['mandate', 'relation_type', 'summary', 'impression', 'stance_stage', 'affection_stage',
          'desire_stage', 'formal_title', 'former_title', 'last_affection_type']),
        tags: r.tags.filter(visible), unlocked_milestones: r.unlocked_milestones?.filter(visible),
        modifiers: r.modifiers.filter(m => m.visibility !== 'secret' && visible(m.label))
          .map(m => clean(m, ['source_story_time'])),
        history_points: r.history_points.map(p => clean(p, ['stage_label', 'reason', 'story_time'])),
      })),
    clues: snap.clues.filter(c => c.visibility === 'public' && visible(c.title)).map(c => ({
      ...c, question: visible(c.question) ? c.question : '尚待查明',
      related_names: c.related_names.filter(visible), knowers: c.knowers.filter(visible),
      misinformed: c.misinformed.filter(visible), confirmed_facts: c.confirmed_facts.filter(visible),
      next_step: visible(c.next_step) ? c.next_step : undefined,
    })),
    metrics: snap.metrics.filter(m => m.visibility === 'public' && visible(m.name)).map(m => ({
      ...clean(m, ['rationale']), region_id: ref(m.region_id) ?? null, faction_id: ref(m.faction_id) ?? null,
    })),
    items: snap.items.filter(i => visible(i.name)).map(i => ({
      ...clean(i, ['owner', 'location', 'brief', 'detail', 'status']), aliases: i.aliases.filter(visible),
    })),
    skills: snap.skills.filter(s => visible(s.name)).map(s => ({
      ...clean(s, ['kind', 'level', 'brief', 'effect']), aliases: s.aliases.filter(visible),
    })),
  };
  if (snap.protagonist) {
    const p = clean(snap.protagonist, ['identity', 'outfit', 'status', 'status_until_label', 'resources']);
    p.story_resources = p.story_resources?.filter(r => visible(r.name) && visible(r.value));
    p.resource_fields = p.resource_fields?.filter(f => f.path.every(visible));
    if (!p.resource_fields?.length) delete p.resource_fields;
    p.resource_note_exclusions = p.resource_note_exclusions?.filter(visible);
    if (!p.resource_note_exclusions?.length) delete p.resource_note_exclusions;
    snapshot.protagonist = p;
  }
  const revision = { ...clean(rev, ['story_time']), player_region_id: ref(rev.player_region_id) ?? null, snapshot };
  return { revision, entities, reachable, visible, projectMemory };
}

export function unreadReaches(entities: readonly EntityRecord[]) {
  return entities.filter(
    (e): e is EntityRecord & { state: { proactive_reach: NonNullable<EntityRecord['state']['proactive_reach']> } } =>
      e.kind === 'npc' && e.status === 'active' && Boolean(e.state.proactive_reach?.message.trim()),
  );
}
