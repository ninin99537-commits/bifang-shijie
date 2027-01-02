import type { EntityRecord, RelationEdge, Stage1Output, WorldSnapshot } from '@/storage/schema';
import { effectiveRomanceMode } from './relation-rules';
import { findEntity, isPlayerRef } from './social-contact';

// ── 角色经历留痕写入工具（上限 3 条 + 精确去重 + 不动原 personality 防 OOC） ──
export const MAX_ENTITY_SCARS = 3;

export function appendEntityScar(entity: EntityRecord, rawScar: string | undefined): boolean {
  if (entity.kind !== 'npc') return false;
  if (entity.locked_fields.includes('scars') || entity.locked_fields.includes('personality')) {
    return false;
  }
  const clean = String(rawScar ?? '').trim();
  if (!clean) return false;
  const list = Array.isArray(entity.scars) ? [...entity.scars] : [];
  if (list.includes(clean)) return false;
  list.push(clean);
  entity.scars = list.slice(-MAX_ENTITY_SCARS);
  return true;
}

/** 同步快照中按实体名称引用的外键（物品归属、线索名单、组织首领/控制者、传闻渠道） */
export function renameEntityNameRefs(snap: WorldSnapshot, oldNames: readonly string[], newName: string): void {
  const oldSet = new Set(oldNames.map((n) => n.trim()).filter((n) => n && n !== newName));
  if (oldSet.size === 0) return;
  const swapName = (v: string) => (oldSet.has(v.trim()) ? newName : v);
  const swapList = (list: readonly string[]) => [...new Set(list.map(swapName))];

  for (const item of snap.items ?? []) {
    if (oldSet.has(item.owner.trim())) item.owner = newName;
  }
  for (const clue of snap.clues ?? []) {
    if (clue.related_names?.length) clue.related_names = swapList(clue.related_names);
    if (clue.knowers?.length) clue.knowers = swapList(clue.knowers);
    if (clue.misinformed?.length) clue.misinformed = swapList(clue.misinformed);
  }
  for (const ent of snap.entities) {
    if (ent.leader_name && oldSet.has(ent.leader_name.trim())) ent.leader_name = newName;
    if (ent.controller && oldSet.has(ent.controller.trim())) ent.controller = newName;
  }
  for (const r of snap.rumors) {
    if (r.channels?.length) r.channels = swapList(r.channels);
  }
}

/** 将归档实体 srcId 的全部外键引用与缺失字段无损迁移到目标实体 targetId（游玩新进度优先于预载旧壳） */
export function migrateMergedEntityRefs(
  snap: WorldSnapshot,
  src: EntityRecord,
  dst: EntityRecord,
  dstWasUnintroduced = false,
): void {
  const srcId = src.entity_id;
  const dstId = dst.entity_id;
  const swap = (id: string) => (id === srcId ? dstId : id);

  // 记录不可变合并谱系：不原地篡改历史 MemoryRecord，由检索与投影层按 merged_from_ids 自动归并，保证分支回滚安全
  dst.merged_from_ids = [
    ...new Set([...(dst.merged_from_ids ?? []), srcId, ...(src.merged_from_ids ?? [])]),
  ].filter((id) => id !== dstId);

  // 判断 src 是否承载了比 dst 更新鲜的游玩动态（例如 dst 是冷启动 unintroduced 预载壳，而 src 刚在正文里互动过）
  const srcIsFresher =
    dstWasUnintroduced ||
    (src.last_mentioned_floor ?? 0) > (dst.last_mentioned_floor ?? 0) ||
    (src.last_mentioned_day != null &&
      (dst.last_mentioned_day == null || src.last_mentioned_day > dst.last_mentioned_day));

  // 合并实体元数据与状态字段
  if (!dst.identity_anchor.trim() && src.identity_anchor.trim()) {
    dst.identity_anchor = src.identity_anchor;
  }
  if (!dst.speech_habit && src.speech_habit) dst.speech_habit = src.speech_habit;
  if (!dst.appearance && src.appearance) dst.appearance = src.appearance;
  if (!dst.personality && src.personality) dst.personality = src.personality;
  if (!dst.background && src.background) dst.background = src.background;
  if (!dst.age && src.age) dst.age = src.age;
  if (!dst.birth_date && src.birth_date) dst.birth_date = src.birth_date;
  if (!dst.avatar_ref && src.avatar_ref) dst.avatar_ref = src.avatar_ref;
  if ((!dst.gender || dst.gender === 'other') && src.gender) dst.gender = src.gender;
  if (!dst.attachment_style && src.attachment_style) dst.attachment_style = src.attachment_style;
  if (!dst.core_boundary && src.core_boundary) dst.core_boundary = src.core_boundary;
  if (src.scars?.length) {
    for (const sc of src.scars) appendEntityScar(dst, sc);
  }
  // 按三态语义合并恋爱模式（保护既有 on/blocked）
  const dstMode = effectiveRomanceMode(dst);
  const srcMode = effectiveRomanceMode(src);
  if (dstMode === 'blocked' || (dstMode === 'auto' && srcMode === 'blocked')) {
    dst.romance_mode = 'blocked';
  } else if (dstMode === 'on' || srcMode === 'on') {
    dst.romance_mode = 'on';
  }
  if (!dst.romance_temperament && src.romance_temperament) {
    dst.romance_temperament = src.romance_temperament;
  }
  // 孕哺状态优先，同级才比较生理检查日。
  if (src.physiology) {
    const ongoing = (p: NonNullable<EntityRecord['physiology']>) =>
      p.conception_day != null || p.lactation_month !== undefined;
    const a = src.physiology, b = dst.physiology;
    if (!b || (ongoing(a) !== ongoing(b)
      ? ongoing(a)
      : (a.last_checked_day ?? -Infinity) > (b.last_checked_day ?? -Infinity))) {
      dst.physiology = structuredClone(a);
    }
  }
  for (const fk of [
    'doctrine',
    'leverage',
    'faction_goal',
    'territory',
    'leader_name',
    'external_relations',
    'controller',
    'situation',
  ] as const) {
    if ((!dst[fk] || srcIsFresher) && src[fk]) dst[fk] = src[fk];
  }
  if (!dst.ruler_faction_id && src.ruler_faction_id && src.ruler_faction_id !== dstId) {
    dst.ruler_faction_id = src.ruler_faction_id;
  }
  dst.last_mentioned_floor = Math.max(dst.last_mentioned_floor ?? 0, src.last_mentioned_floor ?? 0);
  if (src.last_mentioned_day != null && (dst.last_mentioned_day == null || src.last_mentioned_day > dst.last_mentioned_day)) {
    dst.last_mentioned_day = src.last_mentioned_day;
  }
  if (src.locked_fields.length) {
    dst.locked_fields = [...new Set([...dst.locked_fields, ...src.locked_fields])];
  }
  if (
    src.state.location_region_id &&
    src.state.location_region_id !== dstId &&
    (!dst.state.location_region_id || srcIsFresher)
  ) {
    dst.state.location_region_id = src.state.location_region_id;
  }
  if (src.state.proactive_reach && (!dst.state.proactive_reach || srcIsFresher)) {
    dst.state.proactive_reach = structuredClone(src.state.proactive_reach);
  }
  if (src.state.last_voice_snippet && (!dst.state.last_voice_snippet || srcIsFresher)) {
    dst.state.last_voice_snippet = src.state.last_voice_snippet;
  }
  // 动作和计划来自同一份进度，不能把预载壳的旧计划接到新动作后面。
  if (src.state.doing && (srcIsFresher || !dst.state.doing)) {
    dst.state.doing = src.state.doing;
    dst.state.next_intent = src.state.next_intent;
  } else if (src.state.next_intent && src.state.doing === dst.state.doing && !dst.state.next_intent) {
    dst.state.next_intent = src.state.next_intent;
  }
  for (const k of [
    'location_detail',
    'mood_state',
    'current_goal',
    'inner_burden',
    'secret_scheme',
    'anomaly_trace',
    'resources',
    'attire_items',
    'injury_stamina',
    'afterglow_note',
  ] as const) {
    if (src.state[k] && (!dst.state[k] || srcIsFresher)) {
      dst.state[k] = src.state[k] as never;
    }
  }

  for (const e of snap.entities) {
    if (e.parent_id === srcId) e.parent_id = e.entity_id === dstId ? null : dstId;
    if (e.ruler_faction_id === srcId) e.ruler_faction_id = e.entity_id === dstId ? null : dstId;
    if (e.state.location_region_id === srcId) {
      e.state.location_region_id = e.entity_id === dstId ? null : dstId;
    }
    if (e.adjacent_region_ids?.includes(srcId)) {
      e.adjacent_region_ids = [
        ...new Set(e.adjacent_region_ids.map(swap).filter((id) => id !== e.entity_id)),
      ];
    }
  }
  for (const t of snap.threads) {
    if (t.owner_id === srcId) t.owner_id = dstId;
    if (t.location_region_id === srcId) t.location_region_id = dstId;
    if (t.counterparty_ids.includes(srcId)) {
      t.counterparty_ids = [...new Set(t.counterparty_ids.map(swap))];
    }
  }
  for (const m of snap.metrics) {
    if (m.region_id === srcId) m.region_id = dstId;
    if (m.faction_id === srcId) m.faction_id = dstId;
  }
  for (const r of snap.rumors) {
    if (r.origin_region_id === srcId) r.origin_region_id = dstId;
    if (r.channels.includes(srcId)) r.channels = [...new Set(r.channels.map(swap))];
  }
  const seenDisclosures = new Set<string>();
  snap.disclosure_edges = snap.disclosure_edges
    .map((d) => ({
      ...d,
      subject_id: swap(d.subject_id),
      object_id: swap(d.object_id),
    }))
    .filter((d) => {
      if (d.subject_id === d.object_id) return false;
      const key = `${d.subject_id}|${d.relation}|${d.object_id}`;
      if (seenDisclosures.has(key)) return false;
      seenDisclosures.add(key);
      return true;
    });

  // 同步快照内所有按名称引用的外键（物品/线索/首领/控制者/传闻渠道）
  renameEntityNameRefs(snap, [src.name, ...src.aliases], dst.name);

  snap.relations = mergeRelations(snap.relations, swap);
}

function mergeRelations(relations: RelationEdge[], swap: (id: string) => string): RelationEdge[] {
  // 合并关系边（迁移端点并去重同向边，以最后互动更新鲜/含游玩历史点的一方优先，防止预载空壳吞掉游玩进度）
  const EMOTION_RANK: Record<NonNullable<RelationEdge['emotion_state']>, number> = {
    normal: 0,
    solitude: 1,
    jealous: 2,
    cold_war: 3,
    crisis: 4,
    ruptured: 5,
  };
  const edgeFreshness = (rel: RelationEdge): number => {
    const maxPtFloor = (rel.history_points ?? []).reduce((m, p) => Math.max(m, p.floor), -1);
    const dayScore = rel.last_interaction_day != null ? rel.last_interaction_day : -1_000_000;
    return maxPtFloor * 10_000_000 + dayScore + (rel.history_points?.length ?? 0);
  };
  // 合并后的方向相同才比较授权。先保留明确授权，再按互动日、正式身份优先。
  const mandates = new Map<string, RelationEdge>();
  const deduped = new Map<string, RelationEdge>();
  for (let rel of relations) {
    const fromId = swap(rel.from_id);
    const toId = swap(rel.to_id);
    if (fromId === toId) continue;
    const key = JSON.stringify([fromId, toId]);
    if (rel.mandate?.trim()) {
      const prev = mandates.get(key);
      const newer = (rel.last_interaction_day ?? -Infinity) > (prev?.last_interaction_day ?? -Infinity);
      if (!prev || newer || (rel.last_interaction_day == prev.last_interaction_day &&
          rel.from_id === fromId && rel.to_id === toId)) mandates.set(key, rel);
    }
    let existing = deduped.get(key);
    if (existing) {
      // 同一对端点只能保留一条边。公开面沿用公开记录，秘密面只迁移内部历史和带保密标记的印记。
      if ((existing.visibility === 'secret') !== (rel.visibility === 'secret')) {
        if (existing.visibility === 'secret') {
          const hidden = existing;
          existing = { ...rel, from_id: fromId, to_id: toId };
          deduped.set(key, existing);
          rel = hidden;
        }
        rel = {
          from_id: fromId, to_id: toId, summary: '', tags: [], history_points: rel.history_points,
          modifiers: rel.modifiers.map(m => ({ ...m, visibility: 'secret' as const })),
        };
      }
      const relIsNewer = edgeFreshness(rel) > edgeFreshness(existing);
      if (rel.relation_type && (!existing.relation_type || relIsNewer)) {
        existing.relation_type = rel.relation_type;
      }
      if (rel.summary && (!existing.summary || relIsNewer)) {
        existing.summary = rel.summary;
      }
      if (rel.impression && (!existing.impression || relIsNewer)) {
        existing.impression = rel.impression;
      }
      if (rel.stance_value !== undefined && (existing.stance_value === undefined || relIsNewer)) {
        existing.stance_value = rel.stance_value;
        existing.stance_stage = rel.stance_stage;
        existing.stance_daily_gain = rel.stance_daily_gain;
        existing.stance_daily_key = rel.stance_daily_key;
      }
      if (rel.trust_value !== undefined && (existing.trust_value === undefined || relIsNewer)) {
        existing.trust_value = rel.trust_value;
      }
      if (
        rel.affection_value !== undefined &&
        (existing.affection_value === undefined || relIsNewer)
      ) {
        existing.affection_value = rel.affection_value;
        existing.affection_stage = rel.affection_stage;
        existing.affection_daily_gain = rel.affection_daily_gain;
        existing.affection_daily_key = rel.affection_daily_key;
      }
      if (rel.desire_value !== undefined && (existing.desire_value === undefined || relIsNewer)) {
        existing.desire_value = rel.desire_value;
        existing.desire_stage = rel.desire_stage;
      }
      if (rel.formal_title && (!existing.formal_title || relIsNewer)) {
        existing.formal_title = rel.formal_title;
      }
      if (rel.former_title && (!existing.former_title || relIsNewer)) {
        existing.former_title = rel.former_title;
      }
      existing.private_interaction_count =
        (existing.private_interaction_count ?? 0) + (rel.private_interaction_count ?? 0) || undefined;
      existing.neglect_rounds = Math.max(existing.neglect_rounds ?? 0, rel.neglect_rounds ?? 0) || undefined;
      const eRank = EMOTION_RANK[existing.emotion_state ?? 'normal'];
      const rRank = EMOTION_RANK[rel.emotion_state ?? 'normal'];
      if (rRank > eRank) {
        existing.emotion_state = rel.emotion_state;
        existing.emotion_turns_left = rel.emotion_turns_left;
      }
      existing.crisis_strikes = Math.max(existing.crisis_strikes ?? 0, rel.crisis_strikes ?? 0) || undefined;
      if (rel.trust_locked) existing.trust_locked = true;
      existing.trust_unlock_progress =
        Math.max(existing.trust_unlock_progress ?? 0, rel.trust_unlock_progress ?? 0) || undefined;
      if (rel.ever_reached_intimate) existing.ever_reached_intimate = true;
      const mergedMs = [...new Set([...(existing.unlocked_milestones ?? []), ...(rel.unlocked_milestones ?? [])])];
      if (mergedMs.length > 0) existing.unlocked_milestones = mergedMs;
      if (rel.last_affection_type && (!existing.last_affection_type || relIsNewer)) {
        existing.last_affection_type = rel.last_affection_type;
        existing.repeat_affection_streak = rel.repeat_affection_streak;
      }
      if (
        rel.last_interaction_day != null &&
        (existing.last_interaction_day == null || rel.last_interaction_day > existing.last_interaction_day)
      ) {
        existing.last_interaction_day = rel.last_interaction_day;
      }
      if (
        rel.last_desire_decay_day != null &&
        (existing.last_desire_decay_day == null || rel.last_desire_decay_day > existing.last_desire_decay_day)
      ) {
        existing.last_desire_decay_day = rel.last_desire_decay_day;
      }
      if (
        rel.last_stance_decay_day != null &&
        (existing.last_stance_decay_day == null || rel.last_stance_decay_day > existing.last_stance_decay_day)
      ) {
        existing.last_stance_decay_day = rel.last_stance_decay_day;
      }
      existing.tags = [...new Set([...(existing.tags ?? []), ...(rel.tags ?? [])])];
      if (!Array.isArray(existing.modifiers)) existing.modifiers = [];
      for (const mod of rel.modifiers ?? []) {
        if (!existing.modifiers.some((x) => x.label === mod.label)) existing.modifiers.push(mod);
      }
      const seenPts = new Set<string>();
      existing.history_points = [...(existing.history_points ?? []), ...(rel.history_points ?? [])]
        .sort((a, b) => a.floor - b.floor)
        .filter((pt) => {
          const key = `${pt.rev_id}|${pt.axis}|${pt.value}|${pt.reason}`;
          if (seenPts.has(key)) return false;
          seenPts.add(key);
          return true;
        })
        .slice(-60);
    } else {
      deduped.set(key, { ...rel, from_id: fromId, to_id: toId });
    }
  }
  for (const [key, edge] of deduped) {
    const granted = mandates.get(key);
    if (granted) edge.mandate = granted.mandate;
  }
  return [...deduped.values()];
}

export const canReveal = (e: EntityRecord) => e.visibility === 'secret' && !e.locked_fields.includes('visibility');

/** 合档前保留预载状态，以便迁移时区分游玩进度与初始资料。只改调用方提供的快照。 */
export function mergeEntityIdentity(
  snap: WorldSnapshot,
  src: EntityRecord,
  dst: EntityRecord,
  playerName?: string,
): boolean {
  if (src.entity_id === dst.entity_id || src.kind !== dst.kind) return false;
  const wasUnintroduced = dst.status === 'unintroduced';
  const aliases = new Set(dst.aliases);
  for (const raw of [src.name, ...src.aliases]) {
    const name = raw.trim();
    if (name && !(dst.kind === 'npc' && isPlayerRef(name, playerName))) aliases.add(name);
  }
  aliases.delete(dst.name);
  dst.aliases = [...aliases];
  if (wasUnintroduced || dst.status === 'sleeping_auto') dst.status = 'active';
  dst.name_provisional = false;
  if (src.visibility !== 'secret' && canReveal(dst)) dst.visibility = 'public';
  migrateMergedEntityRefs(snap, src, dst, wasUnintroduced);
  src.status = 'archived';
  return true;
}

/** 按输入顺序揭名，后续指令可沿旧称继续定位同一实体。 */
export function applyEntityRenames(
  snap: WorldSnapshot,
  renames: Stage1Output['entity_renames'],
  { playerName, playerRegionId }: { playerName?: string; playerRegionId: string | null },
) {
  const notes: string[] = [];
  for (const ren of renames ?? []) {
    const fromName = ren.from_name.trim();
    const toName = ren.to_name.trim();
    if (!fromName || !toName || fromName === toName) continue;
    const src = findEntity(snap.entities, fromName);
    if (!src || src.status === 'deceased' || src.locked_fields.includes('name')) continue;
    if (src.kind === 'npc' && isPlayerRef(toName, playerName)) {
      notes.push(`拦截将NPC改名为主角:${fromName}→${toName}`);
      continue;
    }
    const target = findEntity(snap.entities, toName);
    if (target && target !== src) {
      if (target.status === 'deceased' || !mergeEntityIdentity(snap, src, target, playerName)) continue;
      if (playerRegionId === src.entity_id) playerRegionId = target.entity_id;
      notes.push(`实体合并:${fromName}→${toName}`);
    } else {
      const oldName = src.name;
      src.name = toName;
      src.name_provisional = false;
      src.aliases = [...new Set([...src.aliases, oldName])].filter(name => name !== toName);
      renameEntityNameRefs(snap, [oldName], toName);
      notes.push(`揭名转正:${oldName}→${toName}`);
    }
  }
  return { playerRegionId, notes };
}
