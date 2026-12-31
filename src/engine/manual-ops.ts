import {
  ClueRecordSchema,
  makeId,
  resourceFieldKey,
  resourceFieldName,
  threadClockPatch,
  type ClueRecord,
  type EntityRecord,
  type KeyItemRecord,
  type ManualPhysiologyPatch,
  type ProtagonistSkill,
  type ProtagonistState,
  type ResourceField,
  type RelationEdge,
  type Revision,
  type RumorRecord,
  type ThreadRecord,
  type WorldMetric,
} from '@/storage/schema';
import { migrateMergedEntityRefs, renameEntityNameRefs, selectResourceFields, updateActivity, updateStoryResources } from '@/rules/world-rules';
import { applyManualRelationStage } from '@/rules/relation-rules';
import { applyManualPhysiologyPatch } from '@/rules/physiology-rules';
import { normalizeClues } from '@/storage/clues';

export type ManualEntityPatch = Partial<
  Omit<EntityRecord, 'entity_id' | 'kind' | 'state'> & {
    state?: Partial<EntityRecord['state']>;
    player_impression?: string;
    stance_stage?: string;
    affection_stage?: string;
    manual_physiology?: ManualPhysiologyPatch;
  }
>;

export type ManualSnapshotUpsertRecord =
  | (Partial<KeyItemRecord> & { name: string })
  | (Partial<ProtagonistSkill> & { name: string })
  | (Partial<ClueRecord> & { title: string; question: string });

export function applyManualEntityPatch(
  head: Revision,
  entityId: string,
  patch: ManualEntityPatch,
): Revision {
  const { state: statePatch, player_impression, stance_stage, affection_stage, manual_physiology, ...restPatch } = patch;
  const name = restPatch.name?.trim();
  let oldName: string | undefined;
  const nextEntities = head.snapshot.entities.map((e) => {
    if (e.entity_id !== entityId) return e;
    if (name && name !== e.name) oldName = e.name;
    const merged: EntityRecord = {
      ...e,
      ...restPatch,
      name: name || e.name,
      ...(restPatch.aliases !== undefined
        ? {
            aliases: [
              ...new Set(
                restPatch.aliases
                  .map((a) => a.trim())
                  .filter((a) => a && a !== (name || e.name)),
              ),
            ],
          }
        : {}),
      state: statePatch ? { ...e.state, ...statePatch } : { ...e.state },
    };
    if (statePatch) {
      const changed = Object.keys(statePatch).filter(key =>
        statePatch[key as keyof typeof statePatch] !== e.state[key as keyof typeof statePatch]);
      updateActivity(merged, statePatch, changed, 'manual');
    }
    if (restPatch.status === 'deceased') {
      merged.deceased_at = restPatch.deceased_at?.trim() || head.story_time || merged.deceased_at;
      merged.state = { ...merged.state, proactive_reach: null };
    } else if (restPatch.status === 'active' && e.status === 'deceased') {
      delete merged.deceased_at;
      delete merged.deceased_reason;
    }
    if (restPatch.visibility === 'public' && e.visibility === 'secret') {
      merged.revealed_at_floor = head.floor;
      if (head.story_day !== null) merged.revealed_at_day = head.story_day;
      else delete merged.revealed_at_day;
      merged.reveal_note = restPatch.reveal_note?.trim() || '手动公开';
    } else if (restPatch.visibility === 'secret') {
      delete merged.revealed_at_floor;
      delete merged.revealed_at_day;
      delete merged.reveal_note;
    }
    if (manual_physiology) {
      const nextPhys = applyManualPhysiologyPatch(e.physiology, manual_physiology, head.story_day);
      if (nextPhys) merged.physiology = nextPhys;
      else delete merged.physiology;
    }
    return merged;
  });
  const nextThreads =
    restPatch.status === 'deceased'
      ? head.snapshot.threads.map((t) =>
          t.owner_id === entityId &&
          t.kind !== 'promise' &&
          (t.status === 'active' || t.status === 'incubating' || t.status === 'converging')
            ? {
                ...t,
                status: 'cancelled' as const,
                result: '因角色已故中止',
                ended_day: head.story_day,
                last_progress_time: head.story_time,
              }
            : t,
        )
      : head.snapshot.threads;
  let nextRelations = head.snapshot.relations;
  if (player_impression !== undefined || stance_stage || affection_stage) {
    nextRelations = head.snapshot.relations.map((r) => ({ ...r, history_points: [...r.history_points] }));
    if (stance_stage || affection_stage) {
      applyManualRelationStage(nextRelations, entityId, { stance_stage, affection_stage }, {
        revId: head.rev_id, floor: head.floor, storyTime: head.story_time,
      });
    }
    if (player_impression !== undefined) {
      const cleanImp = player_impression.trim();
      const idx = nextRelations.findIndex((r) => r.from_id === entityId && r.to_id === 'PLAYER');
      if (idx >= 0) {
        if (cleanImp) nextRelations[idx] = { ...nextRelations[idx], impression: cleanImp };
        else { const copy = { ...nextRelations[idx] }; delete copy.impression; nextRelations[idx] = copy; }
      } else if (cleanImp) {
        nextRelations.push({ from_id: entityId, to_id: 'PLAYER', summary: '', impression: cleanImp, tags: [], modifiers: [], history_points: [] });
      }
    }
  }
  let snapshot = { ...head.snapshot, entities: nextEntities, threads: nextThreads, relations: nextRelations };
  if (name && oldName !== undefined) {
    snapshot = structuredClone(snapshot);
    renameEntityNameRefs(snapshot, [oldName], name);
  }
  return { ...head, snapshot };
}

export function applyManualEntityMerge(
  head: Revision,
  sourceId: string,
  targetId: string,
): Revision | null {
  const snap = structuredClone(head.snapshot);
  const src = snap.entities.find((e) => e.entity_id === sourceId);
  const dst = snap.entities.find((e) => e.entity_id === targetId);
  if (!src || !dst || src.kind !== dst.kind) return null;

  if (src.name !== dst.name && !dst.aliases.includes(src.name)) {
    dst.aliases.push(src.name);
  }
  for (const a of src.aliases) {
    const clean = a.trim();
    if (clean && clean !== dst.name && !dst.aliases.includes(clean)) {
      dst.aliases.push(clean);
    }
  }
  const dstWasUnintroduced = dst.status === 'unintroduced';
  if (
    (dst.status === 'unintroduced' || dst.status === 'sleeping_auto') &&
    src.status === 'active'
  ) {
    dst.status = 'active';
  }
  dst.name_provisional = false;
  if (src.visibility !== 'secret' && dst.visibility === 'secret') {
    dst.visibility = 'public';
  }
  migrateMergedEntityRefs(snap, src, dst, dstWasUnintroduced);
  snap.entities = snap.entities.filter((e) => e.entity_id !== sourceId);
  return {
    ...head,
    player_region_id: head.player_region_id === sourceId ? targetId : head.player_region_id,
    snapshot: snap,
  };
}

export function applyManualEntityDelete(head: Revision, entityId: string): Revision | null {
  const removed = head.snapshot.entities.find(e => e.entity_id === entityId);
  if (!removed) return null;
  const remaining = head.snapshot.entities.filter(e => e !== removed);
  const refs = new Set([removed.name, ...removed.aliases, entityId, ...(removed.merged_from_ids ?? [])]);
  refs.delete('PLAYER');
  refs.delete('主角');
  for (const e of remaining) {
    for (const name of [e.name, ...e.aliases]) refs.delete(name);
  }
  const keep = (ref: string) => !refs.has(ref);
  const nextEntities = remaining
    .map((e) => ({
      ...e,
      ...(e.leader_name && refs.has(e.leader_name) ? { leader_name: undefined } : {}),
      ...(e.controller && refs.has(e.controller) ? { controller: undefined } : {}),
      parent_id: e.parent_id === entityId ? null : e.parent_id,
      ruler_faction_id: e.ruler_faction_id === entityId ? null : e.ruler_faction_id,
      adjacent_region_ids: e.adjacent_region_ids?.filter((id) => id !== entityId),
      state: {
        ...e.state,
        location_region_id:
          e.state.location_region_id === entityId ? null : e.state.location_region_id,
      },
    }));
  return {
    ...head,
    player_region_id: head.player_region_id === entityId ? null : head.player_region_id,
    snapshot: {
      ...head.snapshot,
      entities: nextEntities,
      items: head.snapshot.items.map(item => keep(item.owner) ? item : { ...item, owner: '未知' }),
      clues: head.snapshot.clues.map(c => ({
        ...c, related_names: c.related_names.filter(keep), knowers: c.knowers.filter(keep),
        misinformed: c.misinformed.filter(keep),
      })),
      relations: head.snapshot.relations.filter(
        (r) => r.from_id !== entityId && r.to_id !== entityId,
      ),
      threads: head.snapshot.threads.map(t => {
        const lostOwner = t.owner_id === entityId;
        const next = {
          ...t, owner_id: lostOwner ? null : t.owner_id,
          location_region_id: t.location_region_id === entityId ? null : t.location_region_id,
          counterparty_ids: t.counterparty_ids.filter(id => id !== entityId),
        };
        if (lostOwner && t.kind === 'personal_plot' && ['active', 'incubating', 'converging'].includes(t.status)) {
          next.status = 'cancelled';
          next.result = '因所属档案已删除中止';
          next.ended_day = head.story_day;
          next.ended_floor = head.floor;
          next.last_progress_time = head.story_time;
        }
        return next;
      }),
      disclosure_edges: head.snapshot.disclosure_edges.filter(
        (d) => d.subject_id !== entityId && d.object_id !== entityId,
      ),
      metrics: head.snapshot.metrics.map((m) => ({
        ...m,
        region_id: m.region_id === entityId ? null : m.region_id,
        faction_id: m.faction_id === entityId ? null : m.faction_id,
      })),
      rumors: head.snapshot.rumors.map((rm) => ({
        ...rm,
        origin_region_id: rm.origin_region_id === entityId ? null : rm.origin_region_id,
        channels: rm.channels.filter((c) => c !== entityId),
      })),
    },
  };
}

export function applyManualProtagonistPatch(
  head: Revision,
  patch: Partial<ProtagonistState>,
  available: ResourceField[],
): Revision | null {
  const prev: ProtagonistState = head.snapshot.protagonist ?? {
    identity: '',
    outfit: '',
    status: '',
    resources: '',
  };
  const next: ProtagonistState = {
    ...prev,
    ...patch,
    identity: (patch.identity ?? prev.identity).trim(),
    outfit: (patch.outfit ?? prev.outfit).trim(),
    status: (patch.status ?? prev.status).trim(),
    resources: patch.resources?.trim() ?? prev.resources,
  };
  const released = [];
  if ('resource_fields' in patch) {
    const saved = prev.resource_fields ?? [];
    const keys = (patch.resource_fields ?? []).map(resourceFieldKey);
    const selected = selectResourceFields(saved, available, keys);
    if (selected.length !== keys.length || new Set(keys).size !== keys.length) return null;
    next.resource_fields = selected.length ? selected : undefined;
    // 解除关联时，把本回复核对后的数值交回剧情，不复用关联前的旧备注。
    for (const field of selectResourceFields(saved, available)) {
      if (!keys.includes(resourceFieldKey(field))) released.push({ name: resourceFieldName(field), value: String(field.value) });
    }
  }
  updateStoryResources(next, { resource_changes: released }, prev);
  return {
    ...head,
    snapshot: { ...head.snapshot, protagonist: next },
  };
}

export function applyManualSnapshotUpsert(
  head: Revision,
  kind: 'item' | 'skill' | 'clue',
  record: ManualSnapshotUpsertRecord,
): Revision | null {
  const snap = { ...head.snapshot };
  if (kind === 'item') {
    const patch = record as Partial<KeyItemRecord> & { name: string };
    const current = snap.items.find((row) => row.item_id === patch.item_id);
    if (patch.item_id && !current) return null;
    const rec = { ...current, ...patch };
    const name = rec.name.trim();
    if (!name) return null;
    const itemId = rec.item_id || makeId('itm');
    const nextItem: KeyItemRecord = {
      item_id: itemId,
      name,
      aliases: (rec.aliases ?? []).map((a) => a.trim()).filter((a) => a && a !== name),
      owner: (rec.owner ?? '主角').trim() || '主角',
      location: (rec.location ?? '').trim(),
      brief: (rec.brief ?? '').trim(),
      ...(rec.detail?.trim() ? { detail: rec.detail.trim() } : {}),
      ...(rec.status?.trim() ? { status: rec.status.trim() } : {}),
      ...(rec.quantity !== undefined ? { quantity: Math.max(0, Math.round(rec.quantity)) } : {}),
    };
    snap.items = current
      ? snap.items.map((x) => (x.item_id === itemId ? nextItem : x))
      : [...snap.items, nextItem];
  } else if (kind === 'skill') {
    const patch = record as Partial<ProtagonistSkill> & { name: string };
    const current = snap.skills.find((row) => row.skill_id === patch.skill_id);
    if (patch.skill_id && !current) return null;
    const rec = { ...current, ...patch };
    const name = rec.name.trim();
    if (!name) return null;
    const skillId = rec.skill_id || makeId('skl');
    const nextSkill: ProtagonistSkill = {
      skill_id: skillId,
      name,
      aliases: (rec.aliases ?? []).map((a) => a.trim()).filter((a) => a && a !== name),
      ...(rec.kind?.trim() ? { kind: rec.kind.trim() } : {}),
      ...(rec.level?.trim() ? { level: rec.level.trim() } : {}),
      brief: (rec.brief ?? '').trim(),
      ...(rec.effect?.trim() ? { effect: rec.effect.trim() } : {}),
    };
    snap.skills = current
      ? snap.skills.map((x) => (x.skill_id === skillId ? nextSkill : x))
      : [...snap.skills, nextSkill];
  } else {
    const patch = record as Partial<ClueRecord> & { title: string; question: string };
    const current = snap.clues.find((row) => row.clue_id === patch.clue_id);
    if (patch.clue_id && !current) return null;
    const rec = { ...current, ...patch };
    const title = rec.title.trim();
    const question = rec.question.trim();
    if (!title || !question) return null;
    const clueId = rec.clue_id || makeId('clu');
    const nextClue = ClueRecordSchema.parse({ ...rec, clue_id: clueId, title, question });
    snap.clues = normalizeClues(current
      ? snap.clues.map((x) => (x.clue_id === clueId ? nextClue : x))
      : [...snap.clues, nextClue]);
  }
  return { ...head, snapshot: snap };
}

export function applyManualThreadPatch(
  head: Revision,
  threadId: string,
  patch: Partial<
    Pick<
      ThreadRecord,
      | 'title'
      | 'content'
      | 'status'
      | 'visibility'
      | 'due_label'
      | 'due_day'
      | 'due_minute'
      | 'clock_progress'
      | 'clock_steps'
      | 'result'
    >
  >,
): Revision {
  return {
    ...head,
    snapshot: {
      ...head.snapshot,
      threads: head.snapshot.threads.map((t) => {
        if (t.thread_id !== threadId) return t;
        const nextStatus = patch.status ?? t.status;
        const isEnded =
          nextStatus === 'completed' || nextStatus === 'missed' || nextStatus === 'cancelled';
        const next: ThreadRecord = { ...t, ...patch };
        if (!isEnded && !t.frozen && t.kind !== 'promise' && next.clock_steps != null &&
            (patch.clock_progress !== undefined || patch.clock_steps !== undefined)) {
          const steps = Math.max(2, Math.min(12, Math.round(next.clock_steps)));
          Object.assign(next, threadClockPatch(next, Math.round(next.clock_progress ?? 0), steps));
        }
        if (t.kind === 'promise' && (next.due_label !== t.due_label || next.due_day !== t.due_day || next.due_minute !== t.due_minute)) {
          // 手填的是绝对日期/剧情日。只更换原话时清除旧锚点，不能把旧钟点移到新日期。
          if (next.due_label !== t.due_label && patch.due_day === undefined) next.due_day = null;
          if (next.due_day != null && !Number.isSafeInteger(next.due_day)) return t;
          if (next.due_day == null || (next.due_day !== t.due_day && patch.due_minute === undefined)) next.due_minute = null;
          if (next.due_minute != null && (!Number.isInteger(next.due_minute) || next.due_minute < 0 || next.due_minute >= 1440)) return t;
          next.last_progress_time = head.story_time;
        }
        if (isEnded) {
          next.ended_day = t.ended_day ?? head.story_day;
          next.ended_floor = t.ended_floor ?? head.floor;
        } else if (patch.status !== undefined) {
          delete next.ended_day;
          delete next.ended_floor;
        }
        return next;
      }),
    },
  };
}

export function applyManualMetricPatch(
  head: Revision,
  metricId: string,
  patch: Partial<Pick<WorldMetric, 'name' | 'value' | 'trend' | 'visibility' | 'rationale'>>,
): Revision {
  return {
    ...head,
    snapshot: {
      ...head.snapshot,
      metrics: head.snapshot.metrics.map((m) =>
        m.metric_id === metricId
          ? {
              ...m,
              ...patch,
              ...(patch.value !== undefined
                ? { value: Math.max(0, Math.min(100, Math.round(patch.value))) }
                : {}),
            }
          : m,
      ),
    },
  };
}

export function applyManualRumorPatch(
  head: Revision,
  rumorId: string,
  patch: Partial<Pick<RumorRecord, 'mutated_text' | 'core_fact' | 'status' | 'visibility'>>,
): Revision {
  return {
    ...head,
    snapshot: {
      ...head.snapshot,
      rumors: head.snapshot.rumors.map((rm) =>
        rm.rumor_id === rumorId ? { ...rm, ...patch } : rm,
      ),
    },
  };
}

export function applyManualRelationPatch(
  head: Revision,
  fromId: string,
  toId: string,
  patch: Partial<Pick<RelationEdge, 'relation_type' | 'summary'>>,
): Revision {
  return {
    ...head,
    snapshot: {
      ...head.snapshot,
      relations: head.snapshot.relations.map((r) =>
        r.from_id === fromId && r.to_id === toId ? { ...r, ...patch } : r,
      ),
    },
  };
}
