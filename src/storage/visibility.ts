import {
  collectReachablePublicRumors,
  NpcActivityField,
  resolveRegionChain,
  type CommSpeed,
  type EntityRecord,
  type Revision,
} from './schema';

/** 默认放行公开人物的日常近况；仅私下保密行动按项记入 secret_fields，公开更新时自动解除。 */
export function markNpcFieldVisibility(e: EntityRecord, fields: readonly string[], secret: boolean) {
  if (e.kind !== 'npc') return;
  const touched = new Set(fields);
  const hidden = NpcActivityField.options.filter(key => e.state[key] &&
    (touched.has(key) ? secret : e.state.secret_fields?.includes(key)));
  if (hidden.length) e.state.secret_fields = hidden;
  else delete e.state.secret_fields;
}

/** 已知的保密原文只按完整片段匹配，整项不展示，不在句中挖掉几个词。 */
export function buildSecretNameFilter(entities: readonly EntityRecord[], hidden: string[] = []) {
  const names = entities.filter((e) => e.visibility === 'secret').flatMap((e) => [e.name, ...e.aliases]);
  const exact = new Set([...names, ...hidden].map((s) => s.trim().toLowerCase()).filter(Boolean));
  const phrases = [...exact].filter((s) => s.length >= 2);
  return (text?: string): boolean => {
    const clean = (text ?? '').trim().toLowerCase();
    return Boolean(clean) && !exact.has(clean) && !phrases.some((s) => clean.includes(s));
  };
}

/** 人物公开不等于其所在地、私下计划和听到的消息都已公开。只裁剪读出的副本。 */
export function publicKnowledge(rev: Revision, commSpeed?: CommSpeed) {
  const snap = rev.snapshot;
  const byId = new Map(snap.entities.map((e) => [e.entity_id, e]));
  const local = new Set(resolveRegionChain(rev.player_region_id, byId).map((r) => r.entity_id));
  const reachable = collectReachablePublicRumors(snap.rumors, rev.player_region_id, snap.entities, rev.story_day, commSpeed);
  const heard = new Set(reachable.map(({ rumor }) => rumor.mutated_text));
  const hidden: string[] = [];
  for (const r of snap.rumors) {
    if (!heard.has(r.mutated_text)) hidden.push(r.mutated_text);
    if (!heard.has(r.core_fact)) hidden.push(r.core_fact);
    if (r.external_sign && !(r.status === 'ripe' && r.origin_region_id && local.has(r.origin_region_id))) {
      hidden.push(r.external_sign);
    }
  }
  for (const e of snap.entities) {
    if (e.state.secret_scheme) hidden.push(e.state.secret_scheme);
    if (e.state.last_voice_snippet) hidden.push(e.state.last_voice_snippet);
  }
  const visible = buildSecretNameFilter(snap.entities, hidden);
  const entities = snap.entities.filter((e) => e.visibility !== 'secret').map((e) => {
    const state = { ...e.state };
    const redacted = new Set(['secret_scheme', 'last_voice_snippet']);
    delete state.secret_scheme;
    delete state.last_voice_snippet;
    if (state.location_region_id && byId.get(state.location_region_id)?.visibility === 'secret') {
      state.location_region_id = null;
      state.location_detail = '';
      redacted.add('location_region_id');
      redacted.add('location_detail');
    }
    if (e.kind === 'npc' && state.secret_fields?.length) {
      for (const key of state.secret_fields) {
        if (key === 'location_region_id') state.location_region_id = null;
        else if (state[key]) state[key] = '';
        redacted.add(key);
      }
      delete state.secret_fields;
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
    state.changed_fields = state.changed_fields.filter((f) => !redacted.has(f));
    return { ...e, state };
  });
  return { entities, reachable };
}

export function unreadReaches(entities: readonly EntityRecord[]) {
  return entities.filter(
    (e): e is EntityRecord & { state: { proactive_reach: NonNullable<EntityRecord['state']['proactive_reach']> } } =>
      e.kind === 'npc' && e.status === 'active' && Boolean(e.state.proactive_reach?.message.trim()),
  );
}
