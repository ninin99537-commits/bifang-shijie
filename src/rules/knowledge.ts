import { isMemoryInvalidatedInBranch } from '@/storage/repository';
import {
  buildEntityCanonicalMap,
  hashText,
  isNarrativeRecord,
  isUncertainMemory,
  makeId,
  type EntityRecord,
  type KnowledgePropagationInput,
  type MemoryRecord,
  type RelationEdge,
} from '@/storage/schema';
import { alreadyKnows, buildSocialContacts, findEntity, isOpenFact, isPlayerRef, ownsMemory } from './social-contact';

/** 仅接受明确的旧记录编号。更正只在当前分支生效，不能改变其他知情人的独立版本。 */
export function reconcileIncomingMemories(
  existingVisible: readonly MemoryRecord[],
  incoming: readonly { record: MemoryRecord; supersedesId?: string }[],
  revId: string,
  ancestorRevIds?: Set<string>,
  entities: readonly EntityRecord[] = [],
): { toUpsert: MemoryRecord[]; notes: string[] } {
  const writes = new Map<string, MemoryRecord>();
  const notes: string[] = [];
  const active = new Map(existingVisible.filter((m) => !isMemoryInvalidatedInBranch(m, ancestorRevIds) &&
    (!ancestorRevIds || ancestorRevIds.has(m.created_rev_id))).map((m) => [m.memory_id, m]));
  const canonical = buildEntityCanonicalMap(entities);
  const owner = (id: string) => canonical.get(id) ?? id;
  const corrected = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const { record, supersedesId } of incoming) {
    const old = supersedesId ? active.get(supersedesId) : undefined;
    if (old && old.chat_id === record.chat_id && !old.locked && !old.pinned &&
        !isNarrativeRecord(old) && !isNarrativeRecord(record) && old.kind !== 'reflection' && record.kind !== 'reflection' &&
        old.reveal_order <= record.reveal_order &&
        (old.visibility ?? 'public') === (record.visibility ?? 'public') &&
        record.owner_ids.length > 0 && record.owner_ids.every(id => old.owner_ids.some(prev => owner(prev) === owner(id)))) {
      const notified = corrected.get(old.memory_id) ?? new Set<string>();
      for (const id of record.owner_ids) notified.add(owner(id));
      corrected.set(old.memory_id, notified);
    } else if (supersedesId) {
      notes.push('未更正旧记忆：编号或权限不匹配');
    }
    // 同轮逐字段完全一致才去重，保留不同证人、来源、原话与相反的结论。
    const { memory_id, created_at, ...body } = record;
    const key = JSON.stringify(body);
    if (seen.has(key)) continue;
    seen.add(key);
    writes.set(memory_id, record);
  }
  // 一条旧认知可被分头纠正。只为未获通知者保留一个副本，回滚时仍读整条原记录。
  for (const [source, notified] of corrected) {
    const old = active.get(source)!;
    const remaining = old.owner_ids.filter((id) => !notified.has(owner(id)));
    if (remaining.length) {
      const id = makeId('mem');
      writes.set(id, { ...old, memory_id: id, created_rev_id: revId, invalidated_rev_ids: [],
        origin_memory_id: old.origin_memory_id ?? source, owner_ids: remaining,
        visibility: notified.has('PLAYER') ? 'secret' : old.visibility });
    }
    writes.set(source, { ...old, invalidated_rev_ids: [...new Set([...old.invalidated_rev_ids, revId])] });
    notes.push('旧记忆标失效:' + source);
  }
  return { toUpsert: [...writes.values()], notes };
}

/**
 * 传播只新增听者视角的记录，保留每一跳。幕后以本轮推演前的地点、关系和知情范围为准。
 */
export function applyKnowledgePropagations(
  existingVisible: readonly MemoryRecord[],
  newMemories: readonly MemoryRecord[],
  entities: EntityRecord[],
  propagations: readonly KnowledgePropagationInput[],
  ctx: {
    chatId: string;
    revId: string;
    storyTime: string;
    storyDay: number | null;
    storyOrder: number;
    /** 传入旧快照关系边并置 true 时启用幕后跨地传信依据闸 */
    priorRelations?: readonly RelationEdge[];
    enforceRemoteRelationGate?: boolean;
    allowedSceneIds?: ReadonlySet<string>;
    allowedOffscreenIds?: ReadonlySet<string>;
    factionTurnEnabled?: boolean;
    playerName?: string;
    ancestorRevIds?: Set<string>;
    /** 本轮刚被标为失效的旧记忆 ID 集合，防止传播复活刚失效事实 */
    invalidatedInRoundIds?: ReadonlySet<string>;
  },
): { mutatedOrAdded: MemoryRecord[]; notes: string[] } {
  const added: MemoryRecord[] = [];
  const notes: string[] = [];
  const invalidatedNow = new Set<string>(ctx.invalidatedInRoundIds ?? []);
  for (const m of newMemories) {
    if ((m.invalidated_rev_ids ?? []).includes(ctx.revId)) {
      invalidatedNow.add(m.memory_id);
    }
  }
  const isInvalidated = (m: MemoryRecord): boolean =>
    invalidatedNow.has(m.memory_id) || isMemoryInvalidatedInBranch(m, ctx.ancestorRevIds);
  const pool: MemoryRecord[] = [
    ...existingVisible.filter((m) => !isInvalidated(m) && (!ctx.ancestorRevIds || ctx.ancestorRevIds.has(m.created_rev_id))),
    ...newMemories.filter((m) => !isInvalidated(m)),
  ];
  const contacts = ctx.enforceRemoteRelationGate
    ? buildSocialContacts(entities, ctx.priorRelations ?? [], ctx)
    : null;
  // 同轮接力可复用起始编号，但每位转述者只能复述自己实际收到的版本。
  const received = new Map<string, Map<string, MemoryRecord>>();
  const resolveActor = (ref: string) => {
    if (isPlayerRef(ref, ctx.playerName)) return { id: 'PLAYER', label: '主角', entity: undefined };
    const e = findEntity(entities, ref);
    if (!e || e.status !== 'active' || e.kind === 'region') return null;
    return { id: e.entity_id, label: e.name, entity: e };
  };

  for (const prop of propagations) {
    const sourceId = prop.memory_id;
    const from = resolveActor(prop.from_name);
    const to = resolveActor(prop.to_name);
    if (!from || !to || from.id === to.id ||
        (ctx.allowedSceneIds && (!ctx.allowedSceneIds.has(from.id) || !ctx.allowedSceneIds.has(to.id)))) {
      notes.push(`传播拦截:${prop.from_name}→${prop.to_name}`);
      continue;
    }
    if (contacts && !contacts.between(from.id, to.id)) {
      notes.push(`跨地传信依据拦截:${from.label}→${to.label}（不在幕后名单或无联络依据）`);
      continue;
    }

    const src = received.get(sourceId)?.get(from.id) ?? pool.find((m) => m.memory_id === sourceId);
    // 不接受关键词，也不能拿整楼纪要替代实际听到的单项内容。
    if (!src || (ctx.allowedSceneIds && src.visibility === 'secret') ||
        src.kind === 'reflection' || isNarrativeRecord(src) || src.chat_id !== ctx.chatId ||
        src.reveal_order > ctx.storyOrder || (!isOpenFact(src) && !(from.entity
          ? ownsMemory(from.entity, src)
          : src.visibility !== 'secret' && src.owner_ids.includes('PLAYER')))) {
      notes.push(`传播拦截:${from.label}→${to.label}（发送方不知情或来源不明确）`);
      continue;
    }
    const medium = prop.medium.trim() || '口头转述';
    const altered = prop.distorted_summary?.trim();
    const summary = altered || src.summary;
    const distorted = Boolean(altered);
    const fallible = distorted || isUncertainMemory(src);
    const originId = src.origin_memory_id ?? src.memory_id;
    if (to.entity ? alreadyKnows(to.entity, src, pool) :
      pool.some((m) => (m.origin_memory_id ?? m.memory_id) === originId && m.owner_ids.includes('PLAYER'))) continue;

    const hop = { from_id: from.id, to_id: to.id, medium, story_time: ctx.storyTime, distorted };
    // 主角能看见原事件，不代表也能看见幕后两人的私聊。秘密不能靠自报公开渠道解密。
    const isPublic = (!contacts && to.id === 'PLAYER') ||
      (src.visibility !== 'secret' && (prop.is_public || (!contacts && from.id === 'PLAYER')));
    const derived: MemoryRecord = {
      memory_id: makeId('mem'),
      origin_memory_id: originId,
      chat_id: ctx.chatId,
      kind: distorted ? 'rumor' : 'episodic',
      owner_ids: [to.id],
      entity_ids: [...new Set([...src.entity_ids, to.id])],
      focal_entity_ids: to.id === 'PLAYER' ? [...src.focal_entity_ids] : [to.id],
      concepts: [...new Set([...src.concepts, distorted ? '走样转述' : '知情转述'])],
      open_hooks: distorted ? [] : [...src.open_hooks],
      location: src.location,
      summary,
      ...(!distorted ? { full_text: src.full_text, key_dialogue: src.key_dialogue } : {}),
      propagation_path: [...src.propagation_path, hop],
      source_type: 'told',
      source_detail: `经由${from.label}（${medium}）${distorted ? '得知（可能失真）' : '如实转述得知'}`,
      visibility: isPublic ? 'public' : 'secret',
      ...(fallible ? { is_fallible: true } : {}),
      salience: src.salience,
      pinned: false,
      locked: false,
      reveal_order: ctx.storyOrder,
      created_rev_id: ctx.revId,
      invalidated_rev_ids: [],
      content_hash: hashText(`${summary}|told|${to.id}|${src.memory_id}`),
      story_time: ctx.storyTime,
      story_day: ctx.storyDay,
      created_at: Date.now(),
    };
    added.push(derived);
    pool.push(derived);
    if (!received.has(sourceId)) received.set(sourceId, new Map());
    received.get(sourceId)!.set(to.id, derived);
    notes.push(`${distorted ? '走样' : '知情'}传播:${from.label}→${to.label}`);
  }

  return {
    mutatedOrAdded: added,
    notes,
  };
}
