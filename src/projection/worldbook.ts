import { buildSecretNameFilter, publicKnowledge, unreadReaches } from '@/storage/visibility';
import { normalizeClues, normalizePlayerLabel } from '@/storage/clues';
import {
  activeResourceNote,
  computeBirthdayReminder,
  computeDisplayAge,
  collectReachablePublicRumors as reachableRumorsAt,
  formatPromiseTime,
  formatStoryTimeWithWeekday,
  resourceFieldName,
  formatThreadContent,
  hashText,
  isNarrativeRecord,
  isUncertainMemory,
  isEntityRecentlyRevealed,
  isEntityRomanceActive,
  resolveRegionChain,
  type AttachmentStyle,
  type CommSpeed,
  type EntityGender,
  type EntityRecord,
  type MemoryRecord,
  type ProtagonistState,
  type RelationEdge,
  type Revision,
  type WorldSnapshot,
  type ThreadRecord,
} from '@/storage/schema';

export interface WorldbookEntrySpec {
  id: string;
  comment: string;
  keys: string[];
  constant: boolean;
  content: string;
  role: 'overview' | 'detail' | 'archive' | 'reunion' | 'chronicle_index' | 'memory';
  /** 是否允许在开启「绿灯语义补亮」开关时参与未命中关键词的克制语义补亮（仅活跃人物明细/阔别重逢/重要物品详情） */
  semanticEligible?: boolean;
}

export const WORLDBOOK_PREFIX = '【彼方世界】';
export const CHRONICLE_INDEX_LIMIT = 250;
export const LOCAL_AMBIENT_RUMOR_LIMIT = 3;
export const UPCOMING_PUBLIC_THREAD_LIMIT = 3;

const GENDER_ZH: Record<EntityGender, string> = {
  female: '女',
  male: '男',
  other: '其他',
};

export function formatResources(p: ProtagonistState, forExtraction = false): string {
  const linked = p.resource_fields?.map(f => resourceFieldName(f) + ' ' + f.value).join('，');
  const story = p.story_resources?.map(r => r.name + ' ' + r.value).join('，');
  if (!linked && !story) return forExtraction ? '' : activeResourceNote(p);
  return [
    linked && (forExtraction ? '已关联变量（只读） ' : '') + linked,
    story && (forExtraction ? '按剧情记录 ' : '') + story,
  ].filter(Boolean).join('｜');
}

function formatNpcProfileLine(npc: EntityRecord, storyTime: string): string {
  const ageText = computeDisplayAge(npc.birth_date, storyTime, npc.age);
  const birthdayTip = computeBirthdayReminder(npc.birth_date, storyTime);
  const birthPart = npc.birth_date
    ? `生日:${npc.birth_date}${birthdayTip ? `（${birthdayTip}）` : ''}`
    : '';
  const parts = [
    npc.gender ? GENDER_ZH[npc.gender] : '',
    ageText,
    birthPart,
  ].filter(Boolean);
  return parts.length > 0 ? `档案：${parts.join('｜')}` : '';
}

const ATTACHMENT_LABEL: Record<AttachmentStyle, string> = {
  secure: '安全型',
  anxious: '焦虑型',
  avoidant: '回避型',
  disorganized: '混乱型',
};

function formatRelationAnchorLine(
  npc: EntityRecord,
  rel: RelationEdge | undefined,
  stanceEnabled = true,
  isSafe: (text?: string) => boolean = () => true,
): string {
  const romanceOn = isEntityRomanceActive(npc);
  const impression = rel?.impression?.trim();
  const safeImpression = impression && isSafe(impression) ? impression : '';
  if (!romanceOn && !stanceEnabled && !safeImpression) return '';
  if (!rel && !npc.core_boundary) return '';
  const attach = npc.attachment_style ? `（${ATTACHMENT_LABEL[npc.attachment_style]}）` : '';
  const parts: string[] = [];

  if (rel?.emotion_state === 'ruptured') {
    parts.push(
      `关系：已破局${rel.former_title ? `（原为${rel.former_title}）` : ''}｜需实质弥补才可能重开，严禁无因复好`,
    );
  } else if (romanceOn && rel?.affection_stage) {
    const title = rel.formal_title && rel.formal_title !== '无' ? `${rel.formal_title}·` : '';
    parts.push(`关系：${title}${rel.affection_stage}${attach}`);
  } else if (stanceEnabled && rel?.stance_stage) {
    parts.push(`立场：${rel.stance_stage}${attach}`);
  }

  if (rel && rel.emotion_state && rel.emotion_state !== 'normal' && rel.emotion_state !== 'ruptured') {
    if (rel.emotion_state === 'cold_war') {
      parts.push('当前态：冷战中，心存芥蒂不会主动先低头');
    } else if (rel.emotion_state === 'jealous') {
      parts.push('当前态：醋意未消，对偏心行为敏感');
    } else if (rel.emotion_state === 'solitude') {
      parts.push('当前态：独处缓冲，暂需空间静一静');
    } else if (rel.emotion_state === 'crisis') {
      parts.push('当前态：关系裂痕濒临摊牌，若继续敷衍或踩底线将面临决裂');
    }
  }
  if (rel?.trust_locked) {
    parts.push('戒备：因轻浮或失信暂不轻信甜言蜜语');
  }
  if (
    romanceOn &&
    rel?.emotion_state !== 'ruptured' &&
    (rel?.desire_stage === '想要' || rel?.desire_stage === '饥渴')
  ) {
    parts.push(`情欲倾向：${rel.desire_stage}`);
  }
  if (rel?.tags?.length) {
    parts.push(`关系印象：${rel.tags.slice(0, 4).join('、')}`);
  }
  if (safeImpression) {
    parts.push(`对主角印象：${safeImpression}`);
  }
  if (npc.core_boundary?.trim()) {
    parts.push(`底线：${npc.core_boundary.trim()}`);
  }
  return parts.join('｜');
}

function recentlyCompleted(t: ThreadRecord, day: number | null, floor?: number): boolean {
  if (t.status !== 'completed') return false;
  return day != null && t.ended_day != null
    ? day >= t.ended_day && day - t.ended_day <= 3
    : floor != null && t.ended_floor != null && floor >= t.ended_floor && floor - t.ended_floor <= 6;
}

const ongoing = (t: ThreadRecord) => t.status === 'active' || t.status === 'incubating' || t.status === 'converging';

/** 当地只留下能观察到的表象，不带出暗线内情。 */
function localSigns(snap: WorldSnapshot, regionIds: ReadonlySet<string>, day: number | null, floor?: number): string[] {
  const active: string[] = [];
  const completed: string[] = [];
  for (const t of snap.threads) {
    const sign = t.external_sign?.trim();
    if (!sign || !t.location_region_id || !regionIds.has(t.location_region_id)) continue;
    if (ongoing(t)) active.push(sign);
    else if (recentlyCompleted(t, day, floor)) completed.push(`近期残迹：${sign}`);
  }
  const signs = new Set([...active, ...completed.slice(-2)]);
  for (const r of snap.rumors) {
    if (r.status === 'ripe' && r.external_sign?.trim() && r.origin_region_id && regionIds.has(r.origin_region_id)) {
      signs.add(r.external_sign.trim());
    }
  }
  return [...signs].slice(0, 3);
}

/** 以推演前的位置划分见闻，同一条消息只列一次，接触机会不产生知情记录。 */
export function projectBackstageEnvironment(
  { snapshot, storyDay, floor }: { snapshot: WorldSnapshot; storyDay: number | null; floor?: number },
  actors: readonly EntityRecord[],
  commSpeed?: CommSpeed,
): string {
  const byRegion = new Map<string | null, string[]>();
  for (const e of actors) {
    const id = e.state.location_region_id;
    byRegion.set(id, [...(byRegion.get(id) ?? []), e.name]);
  }
  const byId = new Map(snapshot.entities.map((e) => [e.entity_id, e]));
  const audiences = new Map<string, string[]>();
  for (const [regionId, names] of byRegion) {
    const add = (text: string) => audiences.set(text, [...(audiences.get(text) ?? []), ...names]);
    const ids = new Set(resolveRegionChain(regionId, byId).map((r) => r.entity_id));
    for (const sign of localSigns(snapshot, ids, storyDay, floor)) add(`当地可见：${sign}`);
    for (const { rumor } of reachableRumorsAt(snapshot.rumors, regionId, snapshot.entities, storyDay, commSpeed)) {
      const age = storyDay != null && rumor.created_day != null ? storyDay - rumor.created_day : null;
      const when = age == null || age < 0 ? '' : age === 0 ? '今日的消息，' : `${age}天前的消息，`;
      add(`可能听闻（${rumor.rumor_id}，${when}未经证实）：${rumor.mutated_text}`);
    }
  }
  return [...audiences].map(([text, names]) => `- ${names.join('、')}｜${text}`).join('\n');
}

/** 公开传闻按实际所在地判断，地区路径只在展示时倒序。 */
export function collectReachablePublicRumors(rev: Revision, commSpeed?: CommSpeed) {
  return partitionRumors(rev, reachableRumorsAt(rev.snapshot.rumors, rev.player_region_id, rev.snapshot.entities, rev.story_day, commSpeed));
}

function partitionRumors(rev: Revision, reachable: ReturnType<typeof reachableRumorsAt>) {
  const snap = rev.snapshot;
  const entityById = new Map(snap.entities.map((e) => [e.entity_id, e]));
  const playerRegionChain = resolveRegionChain(rev.player_region_id, entityById).reverse();

  // 蓝灯仅保底本地最新 3 条当街头环境底噪（无本地传闻且总数 <=3 时兜底显示），其余全部交给混合召回
  const localOnly = reachable.filter((x) => x.relation === 'local');
  const ambientBlueLight =
    localOnly.length > 0
      ? localOnly.slice(-LOCAL_AMBIENT_RUMOR_LIMIT)
      : reachable.length <= LOCAL_AMBIENT_RUMOR_LIMIT
        ? reachable
        : [];
  const ambientIds = new Set(ambientBlueLight.map((x) => x.rumor.rumor_id));
  const recallable = reachable.filter((x) => !ambientIds.has(x.rumor.rumor_id));

  return { playerRegionChain, reachable, ambientBlueLight, recallable };
}

function formatWorldThread(t: ThreadRecord): string {
  return t.status === 'completed' ? `【刚爆发】${t.title}：${t.result || t.content}`
    : `${t.title}${t.due_label ? `（${t.due_label}）` : ''}：${t.content}`;
}

/** 刚爆发的公开事件优先入蓝灯，其余按紧迫程度分配，超出名额的进入召回池。 */
export function partitionPublicWorldThreads(
  rev: Revision,
  playerRegionIdSet: ReadonlySet<string>,
): { ambientBlueLight: ThreadRecord[]; recallable: ThreadRecord[] } {
  const scored = rev.snapshot.threads
    .filter(t => t.visibility === 'public' && (t.kind === 'schedule' || t.kind === 'world_plot') &&
      (ongoing(t) || (t.kind === 'world_plot' && recentlyCompleted(t, rev.story_day, rev.floor))))
    .map((t) => {
      let score = 0;
      if (t.status === 'converging') score += 50;
      if (t.location_region_id && playerRegionIdSet.has(t.location_region_id)) score += 20;
      if (t.due_day !== null && rev.story_day !== null) {
        const diff = t.due_day - rev.story_day;
        if (diff >= 0 && diff <= 5) score += 30 - diff * 4;
      }
      if (t.kind === 'schedule') score += 10;
      return { t, score };
    })
    .sort((a, b) => Number(b.t.status === 'completed') - Number(a.t.status === 'completed') || b.score - a.score);

  const ambientBlueLight = scored.slice(0, UPCOMING_PUBLIC_THREAD_LIMIT).map((x) => x.t);
  const recallable = scored.slice(UPCOMING_PUBLIC_THREAD_LIMIT).map((x) => x.t);
  return { ambientBlueLight, recallable };
}

/** 将未入蓝灯的可达公开传闻与公开世界线投影为混合召回候选 */
export function buildSnapshotRecallCandidates(rev: Revision, commSpeed?: CommSpeed): MemoryRecord[] {
  return partitionSnapshotRecall(rev, commSpeed).candidates;
}

export function partitionSnapshotRecall(rev: Revision, commSpeed?: CommSpeed) {
  const { playerRegionChain, recallable: recallRumors } = collectReachablePublicRumors(rev, commSpeed);
  const playerRegionIdSet = new Set(playerRegionChain.map((r) => r.entity_id));
  const { recallable: recallThreads, ambientBlueLight } = partitionPublicWorldThreads(rev, playerRegionIdSet);
  const entityById = new Map(rev.snapshot.entities.map((e) => [e.entity_id, e]));
  const isPublicEntity = (id: string): boolean => {
    const e = entityById.get(id);
    return Boolean(e && e.status !== 'archived' && e.visibility !== 'secret');
  };
  const out: MemoryRecord[] = [];

  for (const { rumor, delayDays } of recallRumors) {
    const regionEnt =
      rumor.origin_region_id && isPublicEntity(rumor.origin_region_id)
        ? entityById.get(rumor.origin_region_id)
        : undefined;
    const entityIds = [
      ...new Set(
        [
          ...(rumor.origin_region_id && isPublicEntity(rumor.origin_region_id)
            ? [rumor.origin_region_id]
            : []),
          ...rumor.channels.filter((c) => isPublicEntity(c)),
        ].filter(Boolean),
      ),
    ];
    const delayLabel = delayDays > 0 ? `外地传闻（约${delayDays}天前）` : '公开传闻';
    out.push({
      memory_id: `vrum:${rumor.rumor_id}`,
      chat_id: rev.chat_id,
      kind: 'rumor',
      owner_ids: [],
      entity_ids: entityIds,
      focal_entity_ids: entityIds.slice(0, 2),
      concepts: ['传闻', ...(regionEnt ? [regionEnt.name] : [])],
      open_hooks: [],
      location: regionEnt?.name,
      summary: rumor.mutated_text,
      propagation_path: [],
      source_type: 'rumor',
      source_detail: delayLabel,
      visibility: 'public',
      salience: 'normal',
      pinned: false,
      locked: false,
      reveal_order: rev.story_order,
      created_rev_id: rev.rev_id,
      invalidated_rev_ids: [],
      content_hash: hashText(`rumor:${rumor.rumor_id}:${rumor.mutated_text}`),
      story_time: rev.story_time,
      story_day: rumor.created_day ?? rev.story_day,
      created_at: rev.created_at,
    });
  }

  const safe = buildSecretNameFilter(rev.snapshot.entities);
  const pending = rev.snapshot.threads.filter((t) => t.kind === 'promise' && t.status === 'active' &&
    t.visibility === 'public' && (!t.owner_id || isPublicEntity(t.owner_id)) &&
    t.counterparty_ids.every((id) => id === 'PLAYER' || isPublicEntity(id)) &&
    safe([t.title, t.content, t.due_label, t.result].join(' ')));
  for (const t of [...pending, ...recallThreads]) {
    const promise = t.kind === 'promise';
    const owner = t.owner_id ? entityById.get(t.owner_id)?.name : undefined;
    const summary = promise
      ? `未了约定·${owner || '主角'}「${t.title}」${formatThreadContent(t)}${formatPromiseTime(t)}`
      : formatWorldThread(t);
    const regName =
      t.location_region_id && isPublicEntity(t.location_region_id)
        ? entityById.get(t.location_region_id)?.name
        : undefined;
    const entityIds = [
      ...new Set([
        ...(t.owner_id && isPublicEntity(t.owner_id) ? [t.owner_id] : []),
        ...(t.location_region_id && isPublicEntity(t.location_region_id)
          ? [t.location_region_id]
          : []),
        ...t.counterparty_ids.filter((id) => isPublicEntity(id)),
      ]),
    ];
    out.push({
      memory_id: `vthr:${t.thread_id}`,
      chat_id: rev.chat_id,
      kind: 'episodic',
      owner_ids: t.owner_id && isPublicEntity(t.owner_id) ? [t.owner_id] : [],
      entity_ids: entityIds,
      focal_entity_ids: entityIds.slice(0, 2),
      concepts: [promise ? '未了约定' : t.kind === 'schedule' ? '公开日程' : '世界动态', t.title],
      open_hooks: t.catalyst ? [t.catalyst] : [],
      location: regName,
      summary,
      propagation_path: [],
      source_type: 'system',
      source_detail: promise ? '进行中的约定，不代表已经履行' : t.kind === 'schedule' ? '公开日程' : '公开世界事态',
      visibility: 'public',
      salience: t.status === 'converging' ? 'high' : 'normal',
      pinned: false,
      locked: false,
      reveal_order: rev.story_order,
      created_rev_id: rev.rev_id,
      invalidated_rev_ids: [],
      content_hash: hashText(`thread:${t.thread_id}:${summary}`),
      story_time: t.last_progress_time || rev.story_time,
      story_day: rev.story_day,
      created_at: rev.created_at,
    });
  }

  return { candidates: out, ambientBlueLight };
}

function visibleAliasesForEntity(
  entity: EntityRecord,
  rev: Revision,
  entityById?: ReadonlyMap<string, EntityRecord>,
): string[] {
  const names = new Set([entity.name, ...entity.aliases]);
  const map = entityById ?? new Map(rev.snapshot.entities.map((e) => [e.entity_id, e]));
  // 仅合并已到达 reveal_order 的身份等价揭晓边（实为/曝光为），严禁串触发隶属组织或泄露 secret/unintroduced/archived 实体名
  for (const edge of rev.snapshot.disclosure_edges) {
    if (edge.reveal_order > rev.story_order) continue;
    if (edge.relation !== '实为' && edge.relation !== '曝光为') continue;
    if (edge.subject_id === entity.entity_id) {
      const target = map.get(edge.object_id);
      if (
        target &&
        target.visibility !== 'secret' &&
        target.status !== 'archived' &&
        target.status !== 'unintroduced'
      ) {
        names.add(target.name);
      }
    } else if (edge.object_id === entity.entity_id) {
      const src = map.get(edge.subject_id);
      if (
        src &&
        src.visibility !== 'secret' &&
        src.status !== 'archived' &&
        src.status !== 'unintroduced'
      ) {
        names.add(src.name);
      }
    }
  }
  return [...names].filter(Boolean);
}

export interface WorldbookOptions {
  stanceEnabled?: boolean;
  physiologyEnabled?: boolean;
  skillsEnabled?: boolean;
  reunionFloorGap?: number;
  reunionDayGap?: number;
  /** 传讯速度（古代/近代/现代）：控制远方公开传闻的传播时滞 */
  commSpeed?: CommSpeed;
  /** 当前分支的祖先版本，当前版本始终计入。 */
  ancestorRevIds?: ReadonlySet<string>;
  /** 玩家铭刻或关系重大里程碑的公开常驻记忆（直通主 AI，不受关键词/L3 阈值漏掉） */
  pinnedMemories?: readonly MemoryRecord[];
  /** 宏观时间线目录（<=250 条全量注入，>250 条由混合召回精选 250 条按序注入） */
  chronicleIndex?: readonly MemoryRecord[];
  /** 混合召回后回流给主 AI 的相关历史记忆完整详情（自动过滤隐藏反思与未揭晓内容） */
  recalledMemories?: readonly MemoryRecord[];
}

/** 纯函数：从不可变 Revision 快照投影出零剧透的世界书条目 */
export function projectWorldbookEntries(
  rev: Revision,
  opts?: WorldbookOptions,
): WorldbookEntrySpec[] {
  const snap = rev.snapshot;
  const entries: WorldbookEntrySpec[] = [];
  const entityById = new Map(snap.entities.map((e) => [e.entity_id, e]));
  const nameById = new Map(snap.entities.map((e) => [e.entity_id, e.name]));
  const secretEntityIds = new Set(
    snap.entities.filter((e) => e.visibility === 'secret').map((e) => e.entity_id),
  );
  const isSafePublicName = buildSecretNameFilter(snap.entities);
  const relationsByFrom = new Map<string, RelationEdge[]>();
  for (const r of snap.relations) {
    if (r.visibility === 'secret') continue;
    const arr = relationsByFrom.get(r.from_id) ?? [];
    arr.push(r);
    relationsByFrom.set(r.from_id, arr);
  }
  const isEntityPublicVisible = (id: string): boolean => {
    if (id === 'PLAYER') return true;
    if (secretEntityIds.has(id)) return false;
    const ent = entityById.get(id);
    return !ent || ent.status !== 'archived';
  };
  const nameOf = (id: string) => (id === 'PLAYER' ? '你' : (nameById.get(id) ?? id));
  const groupReputationOf = (entityId: string): string => {
    const edge = (relationsByFrom.get(entityId) ?? []).find(
      (r) => r.to_id === 'PLAYER',
    );
    if (!edge) return '';
    const parts = [edge.relation_type?.trim(), edge.summary?.trim()].filter(Boolean);
    return parts.join('·');
  };
  const { entities, reachable } = publicKnowledge(rev, opts?.commSpeed);
  const npcs = entities.filter((e) => e.kind === 'npc');
  const activeNpcs = npcs.filter((e) => e.status === 'active');
  const unintroducedNpcs = npcs.filter((e) => e.status === 'unintroduced');
  const sleepingNpcs = npcs.filter((e) => e.status === 'sleeping_auto' || e.status === 'sleeping_manual');
  const deceasedNpcs = npcs.filter((e) => e.status === 'deceased');
  const publicEntityById = new Map(entities.map((e) => [e.entity_id, e]));
  const playerRegion = rev.player_region_id ? publicEntityById.get(rev.player_region_id) : undefined;

  const { playerRegionChain, ambientBlueLight: ambientRumors } = partitionRumors(rev, reachable);
  const playerRegionIdSet = new Set(playerRegionChain.map((r) => r.entity_id));
  const { ambientBlueLight: publicThreads } = partitionPublicWorldThreads(rev, playerRegionIdSet);
  const publicMetrics = snap.metrics.filter((m) => m.visibility === 'public');
  const activeContinuation = (snap.continuation_points ?? []).map((s) => s.trim()).filter(Boolean);
  const proto = snap.protagonist;
  const activeProtoStatus =
    proto?.status &&
    !(
      rev.story_day !== null &&
      proto.status_until_day !== null &&
      proto.status_until_day !== undefined &&
      proto.status_until_day <= rev.story_day
    )
      ? proto.status
      : '';
  const resources = proto && formatResources(proto);
  const hasProtagonistInfo = proto && (proto.identity || proto.outfit || activeProtoStatus || resources);
  const keyItems = snap.items ?? [];
  const activeSkills = opts?.skillsEnabled ? (snap.skills ?? []) : [];
  const otherPublicRegions = entities.filter(
    (e) => e.kind === 'region' && e.status === 'active' && e.entity_id !== playerRegion?.entity_id,
  );
  const publicFactions = entities.filter((e) => e.kind === 'faction' && e.status === 'active');
  const deceasedFactions = entities.filter((e) => e.kind === 'faction' && e.status === 'deceased');
  const visibleController = (reg: EntityRecord) =>
    isSafePublicName(reg.controller) && (!reg.ruler_faction_id || publicEntityById.get(reg.ruler_faction_id)?.status === 'active')
      ? reg.controller : '';
  const letters = unreadReaches(activeNpcs);
  const quietNpcs = [...unintroducedNpcs, ...sleepingNpcs];
  const recentRevealTag = (e: EntityRecord): string =>
    isEntityRecentlyRevealed(e, rev.floor, rev.story_day)
      ? `【近期刚曝光${e.reveal_note ? `：${e.reveal_note}` : ''}】`
      : '';
  const hasAnyRecentReveal =
    (playerRegion ? isEntityRecentlyRevealed(playerRegion, rev.floor, rev.story_day) : false) ||
    otherPublicRegions.some((r) => isEntityRecentlyRevealed(r, rev.floor, rev.story_day)) ||
    publicFactions.some((f) => isEntityRecentlyRevealed(f, rev.floor, rev.story_day)) ||
    activeNpcs.some((n) => isEntityRecentlyRevealed(n, rev.floor, rev.story_day));

  const overviewLines: string[] = [];
  if (
    rev.story_time ||
    playerRegionChain.length > 0 ||
    activeContinuation.length > 0 ||
    hasProtagonistInfo ||
    keyItems.length > 0 ||
    activeSkills.length > 0 ||
    publicMetrics.length > 0 ||
    ambientRumors.length > 0 ||
    publicThreads.length > 0 ||
    otherPublicRegions.length > 0 ||
    publicFactions.length > 0 ||
    deceasedFactions.length > 0 ||
    activeNpcs.length > 0 ||
    letters.length > 0 ||
    quietNpcs.length > 0 ||
    deceasedNpcs.length > 0
  ) {
    overviewLines.push(
      '以下为当前世界动态与人物近况。所在地局势、本地异象与公开事态构成真实环境制约，叙事须尊重这些现实阻力并自然渗入环境或旁人口风；角色只能通过合理渠道得知，不可凭空全知。' +
        (hasAnyRecentReveal
          ? '标有【近期刚曝光】的人物/组织/地区系刚刚浮出水面，角色须自然呈现初闻、震惊或重新审视的反应，切勿当作早已熟知的常识。'
          : ''),
    );
  }
  const activeWeather =
    snap.weather &&
    !(rev.story_day !== null && snap.weather_day != null && rev.story_day > snap.weather_day)
      ? snap.weather
      : '';
  if (rev.story_time || activeWeather) {
    const timeParts = [
      rev.story_time ? `时刻：${formatStoryTimeWithWeekday(rev.story_time)}` : '',
      activeWeather ? `天时：${activeWeather}` : '',
    ].filter(Boolean);
    overviewLines.push(timeParts.join('｜'));
  }
  if (activeContinuation.length > 0) {
    overviewLines.push(`待接续：${activeContinuation.join('；')}`);
  }
  if (hasProtagonistInfo && proto) {
    const pLines: string[] = ['【主角近况】'];
    if (proto.identity) pLines.push(`- 身份：${proto.identity}`);
    if (proto.outfit) pLines.push(`- 衣着：${proto.outfit}`);
    if (activeProtoStatus) {
      pLines.push(
        `- 状态：${activeProtoStatus}${proto.status_until_label ? `（预计${proto.status_until_label}恢复）` : ''}`,
      );
    }
    if (resources) pLines.push(`- 资源：${resources}`);
    overviewLines.push(pLines.join('\n'));
  }
  const visiblePlayerRegionChain = playerRegionChain
    .map((r) => publicEntityById.get(r.entity_id))
    .filter((r): r is EntityRecord => r !== undefined && isEntityPublicVisible(r.entity_id));
  if (visiblePlayerRegionChain.length > 0) {
    const visibleCurrent =
      playerRegion && isEntityPublicVisible(playerRegion.entity_id) ? playerRegion : undefined;
    overviewLines.push(
      `所在：${visiblePlayerRegionChain.map((r) => r.name).join(' / ')}${visibleCurrent ? recentRevealTag(visibleCurrent) : ''}`,
    );
    if (visibleCurrent) {
      const visibleAdj = (visibleCurrent.adjacent_region_ids ?? []).filter((id) =>
        isEntityPublicVisible(id),
      );
      const controller = visibleController(visibleCurrent);
      const localParts = [
        visibleCurrent.identity_anchor ? `概况：${visibleCurrent.identity_anchor}` : '',
        visibleCurrent.appearance ? `风貌：${visibleCurrent.appearance}` : '',
        visibleCurrent.background ? `渊源：${visibleCurrent.background}` : '',
        controller ? `主事：${controller}` : '',
        visibleCurrent.situation ? `此地局势：${visibleCurrent.situation}` : '',
        groupReputationOf(visibleCurrent.entity_id)
          ? `此地对你的风评：${groupReputationOf(visibleCurrent.entity_id)}`
          : '',
        visibleCurrent.external_relations ? `外部关系：${visibleCurrent.external_relations}` : '',
        visibleAdj.length ? `邻近：${visibleAdj.map(nameOf).join('、')}` : '',
        visibleCurrent.state.location_detail &&
        visibleCurrent.state.location_detail !== visibleCurrent.name
          ? `细处：${visibleCurrent.state.location_detail}`
          : '',
      ].filter(Boolean);
      if (localParts.length > 0) overviewLines.push(localParts.join('｜'));
    }
  }

  const localAnomalies = localSigns(snap, playerRegionIdSet, rev.story_day, rev.floor);
  if (localAnomalies.length > 0) {
    overviewLines.push('【本地异象（仅表象，内情未明）】\n' + localAnomalies.map((s) => `- ${s}`).join('\n'));
  }
  if (publicMetrics.length > 0) {
    const metricTier = (v: number): string => (v >= 80 ? '高危临界' : v >= 60 ? '趋紧' : v >= 35 ? '中等' : '平稳');
    const trendZh: Record<string, string> = { rising: '走高', stable: '持平', falling: '回落' };
    overviewLines.push('局势风向：' + publicMetrics.map((m) => `${m.name}（${metricTier(m.value)}·${trendZh[m.trend] ?? '持平'}）`).join('；'));
  }
  if (ambientRumors.length > 0) {
    overviewLines.push('【本地风声】\n' + ambientRumors.map(({ rumor, delayDays }) => (delayDays > 0 ? `- ${rumor.mutated_text}（外地传来 · 约${delayDays}天前的消息）` : `- ${rumor.mutated_text}`)).join('\n'));
  }
  if (publicThreads.length > 0) {
    overviewLines.push('【近期公开日程与事态】\n' + publicThreads.map(t => `- ${formatWorldThread(t)}`).join('\n'));
  }

  const emitGroupedTree = (
    title: string,
    items: EntityRecord[],
    formatLine: (item: EntityRecord, pTag: string) => string,
  ) => {
    if (items.length === 0) return;
    overviewLines.push(title);
    const ids = new Set(items.map((x) => x.entity_id));
    const children = new Map<string, EntityRecord[]>();
    const roots: EntityRecord[] = [];
    for (const item of items) {
      if (item.parent_id && ids.has(item.parent_id)) {
        const list = children.get(item.parent_id);
        if (list) list.push(item);
        else children.set(item.parent_id, [item]);
      } else roots.push(item);
    }
    const extParentCount = new Map<string, number>();
    for (const r of roots) {
      if (r.parent_id && isEntityPublicVisible(r.parent_id)) {
        extParentCount.set(r.parent_id, (extParentCount.get(r.parent_id) ?? 0) + 1);
      }
    }
    const seen = new Set<string>();
    const pushNode = (item: EntityRecord, depth: number, omitParent: boolean) => {
      if (seen.has(item.entity_id)) return;
      seen.add(item.entity_id);
      const pTag = !omitParent && item.parent_id && isEntityPublicVisible(item.parent_id) ? `属:${nameOf(item.parent_id)}` : '';
      const prefix = depth === 0 ? '- ' : `${'  '.repeat(depth)}· `;
      overviewLines.push(`${prefix}${formatLine(item, pTag)}`);
      for (const ch of children.get(item.entity_id) ?? []) pushNode(ch, depth + 1, true);
    };
    const grouped = new Set<string>();
    for (const r of roots) {
      const pid = r.parent_id;
      if (pid && (extParentCount.get(pid) ?? 0) >= 2) {
        if (grouped.has(pid)) continue;
        grouped.add(pid);
        overviewLines.push(`- [${nameOf(pid)}]`);
        for (const gr of roots) if (gr.parent_id === pid) pushNode(gr, 1, true);
      } else pushNode(r, 0, false);
    }
    for (const item of items) pushNode(item, 0, false);
  };

  // 全部公开地区名录（父子缩进 + 同父归组，免去每行重复写「属:父地区」；除已在上方展开的当前所在地）
  emitGroupedTree('【已知地区】', otherPublicRegions, (reg, pTag) => {
    const ctrl = visibleController(reg);
    const meta = [pTag, ctrl ? `主事:${ctrl}` : ''].filter(Boolean).join('｜');
    const head = meta ? `${reg.name}（${meta}）` : reg.name;
    return reg.identity_anchor ? `${head}${recentRevealTag(reg)}：${reg.identity_anchor}` : `${head}${recentRevealTag(reg)}`;
  });

  // 全部公开组织名录（同属一地归组缩进 + 子派系挂母组织下；保密组织严禁泄出）
  emitGroupedTree('【已知组织】', publicFactions, (fac, pTag) => {
    const leader = isSafePublicName(fac.leader_name) ? fac.leader_name : '';
    const meta = [pTag, leader, fac.territory || ''].filter(Boolean).join('｜');
    const head = meta ? `${fac.name}（${meta}）` : fac.name;
    const tail = fac.state.doing || fac.faction_goal || fac.identity_anchor;
    const rep = groupReputationOf(fac.entity_id);
    const repPart = rep ? `｜对你的风评:${rep}` : '';
    return tail ? `${head}${recentRevealTag(fac)}：${tail}${repPart}` : `${head}${recentRevealTag(fac)}${repPart}`;
  });

  if (activeNpcs.length > 0) {
    overviewLines.push('【活跃众人近况】以下是各人最近一次记录，可能来自不同时间和地点。主角未亲见前不可凭空知晓，打算不代表已经发生。');
    for (const npc of activeNpcs) {
      const revTag = recentRevealTag(npc);
      const parts = [
        `${npc.name}${revTag}`,
        npc.state.location_detail,
        npc.state.doing,
        npc.state.next_intent ? `拟:${npc.state.next_intent}` : '',
        npc.state.afterglow_note ? `(${npc.state.afterglow_note})` : '',
      ].filter(Boolean);
      overviewLines.push(`- ${parts.join('｜')}`);
    }
  }

  // 未读「彼方来信」闭环注入主 AI（仅活跃公开人物，让主 AI 知道 NPC 主动发来过消息以便自然承接）
  if (letters.length > 0) {
    overviewLines.push('【彼方来信（尚未回应，可在合适时机自然写进剧情接收或回应）】');
    for (const npc of letters) {
      const reach = npc.state.proactive_reach;
      const stageTag = reach.stage === 'escalated' ? '·催促' : '';
      overviewLines.push(
        `- ${npc.name}（经${reach.medium || '口信'}${stageTag}）：“${reach.message.trim()}”`,
      );
    }
  }

  // 未照面与久未露面人物极简点名（只给名字+完整身份，不截断括号内容，不给过期动作/位置）
  if (quietNpcs.length > 0) {
    overviewLines.push(
      '【未照面/久未露面人物】（仅作存在备忘，剧情需要时可自然提及或安排登场，切勿强行全部塞入同一场景）',
    );
    for (const npc of quietNpcs) {
      const brief = npc.identity_anchor.trim();
      overviewLines.push(brief ? `- ${npc.name}：${brief}` : `- ${npc.name}`);
    }
  }

  if (deceasedFactions.length > 0) {
    overviewLines.push('【已消亡组织】');
    for (const f of deceasedFactions) overviewLines.push(`- ${f.name}｜消亡时间：${f.deceased_at || '未知'}｜原因：${f.deceased_reason || '未记录'}`);
  }
  if (deceasedNpcs.length > 0) {
    overviewLines.push('【已故人物·严禁当作在世角色写入出场】');
    for (const npc of deceasedNpcs) {
      overviewLines.push(`- ${npc.name}｜死亡时间：${npc.deceased_at || '未知'}｜死因：${npc.deceased_reason || '未记录'}`);
    }
  }

  if (keyItems.length > 0) {
    overviewLines.push('【重要物品】');
    for (const it of keyItems) {
      const ownerLabel = normalizePlayerLabel(it.owner);
      const meta = [
        isSafePublicName(ownerLabel) ? `属:${ownerLabel}` : '',
        isSafePublicName(it.location) ? `存:${it.location.trim()}` : '',
        it.status || '',
      ]
        .filter(Boolean)
        .join('｜');
      const qty = it.quantity !== undefined && it.quantity !== 1 ? `×${it.quantity}` : '';
      const head = meta ? `${it.name}${qty}（${meta}）` : `${it.name}${qty}`;
      overviewLines.push(it.brief ? `- ${head}：${it.brief}` : `- ${head}`);
    }
  }

  // 主角技能常驻极简目录（仅开关启用时生成，详情走绿灯）
  if (activeSkills.length > 0) {
    overviewLines.push('【主角技能】');
    for (const sk of activeSkills) {
      const meta = [sk.kind, sk.level].filter(Boolean).join('·');
      const head = meta ? `${sk.name}（${meta}）` : sk.name;
      overviewLines.push(sk.brief ? `- ${head}：${sk.brief}` : `- ${head}`);
    }
  }

  if (overviewLines.length > 0) {
    entries.push({
      id: 'overview',
      comment: `${WORLDBOOK_PREFIX}世界与众人概览`,
      keys: [],
      constant: true,
      content: overviewLines.join('\n'),
      role: 'overview',
    });
  }

  // 1.5 独立蓝灯：未解线索与信息差（严格过滤 secret 幕后秘密，仅输出公开/主角已察觉线索与知情边界）
  const publicClues = normalizeClues((snap.clues ?? []).filter(c => c.visibility === 'public'));
  if (publicClues.length > 0) {
    const clueKindZh: Record<string, string> = {
      clue: '线索',
      info_gap: '信息差',
      foreshadow: '伏笔',
    };
    const clueLines: string[] = [
      '以下为尚未结案的线索与角色间信息差。叙事须严格遵守「知情者 / 未知者」边界，切勿让不知情角色凭空知晓真相：',
    ];
    for (const c of publicClues) {
      const visibleKnowers = c.knowers.filter((n) => isSafePublicName(n));
      const visibleMisinformed = c.misinformed.filter((n) => isSafePublicName(n));
      const parts = [
        `[${clueKindZh[c.kind] ?? '线索'}] ${c.title}：${c.question}`,
        visibleKnowers.length ? `知情：${visibleKnowers.join('、')}` : '',
        visibleMisinformed.length ? `未知/误解：${visibleMisinformed.join('、')}` : '',
        c.confirmed_facts.length ? `已确认：${c.confirmed_facts.join('；')}` : '',
        c.next_step ? `待推进：${c.next_step}` : '',
      ].filter(Boolean);
      clueLines.push(`- ${parts.join('｜')}`);
    }
    entries.push({
      id: 'clues',
      comment: `${WORLDBOOK_PREFIX}未解线索与信息差`,
      keys: [],
      constant: true,
      content: clueLines.join('\n'),
      role: 'overview',
    });
  }

  // 2. 绿灯人物明细（严格屏蔽 secret 暗线、secret 关系边、保密势力/地区与内部数值）
  for (const npc of activeNpcs) {
    const npcRels = relationsByFrom.get(npc.entity_id) ?? [];
    const rel = npcRels.find((r) => r.to_id === 'PLAYER');
    const peerRels = npcRels.filter(
      (r) =>
        r.to_id !== 'PLAYER' &&
        isEntityPublicVisible(r.to_id) &&
        (r.relation_type || r.summary),
    );
    const unresolvedMods = npcRels
      .filter((r) => isEntityPublicVisible(r.to_id))
      .flatMap((r) =>
        (r.modifiers ?? [])
          .filter((m) => m.unresolved && m.visibility !== 'secret')
          .map((m) => `对${nameOf(r.to_id)}：${m.label}`),
      );
    const publicPromises = snap.threads.filter(
      (t) =>
        t.kind === 'promise' &&
        t.owner_id === npc.entity_id &&
        t.status === 'active' &&
        t.visibility === 'public' &&
        isSafePublicName(formatThreadContent(t)) && (!t.due_label || isSafePublicName(t.due_label)),
    );
    const rawSecretScheme = entityById.get(npc.entity_id)?.state.secret_scheme?.trim() || '';
    const directorScheme = rawSecretScheme && isSafePublicName(rawSecretScheme) ? rawSecretScheme : '';
    // 蓝灯【活跃众人近况】已包含 位置/在做/打算，绿灯只补充深度静态档案、深层状态与写手控场底牌，不再重复输出
    const lines = [
      `【${npc.name}】${npc.identity_anchor || ''}`,
      isEntityRecentlyRevealed(npc, rev.floor, rev.story_day)
        ? `曝光动态：近期刚刚浮出水面${npc.reveal_note ? `（${npc.reveal_note}）` : ''}（角色须体现初闻/重新审视感，勿当作早已熟知）`
        : '',
      formatNpcProfileLine(npc, rev.story_time),
      npc.appearance ? `外貌：${npc.appearance}` : '',
      npc.personality ? `性格：${npc.personality}` : '',
      npc.scars?.length ? `经历留痕：${npc.scars.join('；')}` : '',
      npc.background ? `来历：${npc.background}` : '',
      npc.speech_habit ? `言行：${npc.speech_habit}` : '',
      npc.state.mood_state ? `状态：${npc.state.mood_state}` : '',
      npc.state.current_goal ? `目标：${npc.state.current_goal}` : '',
      npc.state.inner_burden ? `心事：${npc.state.inner_burden}` : '',
      directorScheme
        ? `幕后底牌（仅限写手控场，主角尚不知情，严禁借旁白或无关角色提前泄底）：${directorScheme}`
        : '',
      npc.state.anomaly_trace ? `异常痕迹：${npc.state.anomaly_trace}` : '',
      npc.state.resources ? `筹码：${npc.state.resources}` : '',
      npc.state.injury_stamina ? `身体：${npc.state.injury_stamina}` : '',
      npc.state.attire_items ? `随身：${npc.state.attire_items}` : '',
      formatRelationAnchorLine(npc, rel, opts?.stanceEnabled !== false, isSafePublicName),
      peerRels.length > 0
        ? `人际：${peerRels.slice(0, 6).map((r) => `${nameOf(r.to_id)}(${r.relation_type || r.summary})`).join('；')}`
        : '',
      unresolvedMods.length > 0 ? `心结与印记：${unresolvedMods.slice(0, 6).join('；')}` : '',
      // 生理监测防全知：未知孕期绝不透出；疑似阶段只给纯体征线索不写“怀孕”，已确认才输出完整阶段
      opts?.physiologyEnabled && npc.physiology?.applicable && npc.physiology.phase
        ? npc.physiology.conception_day != null
          ? npc.physiology.awareness === '已确认'
            ? `生理：${npc.physiology.phase}`
            : npc.physiology.awareness === '疑似'
              ? '生理：近来经期推迟、偶有晨间不适（本人尚不确定原因）'
              : ''
          : `生理：${npc.physiology.phase}`
        : '',
      publicPromises.length > 0
        ? `未了约定：${publicPromises.map((p) => formatThreadContent(p) + formatPromiseTime(p)).join('；')}`
        : '',
    ].filter(Boolean);

    entries.push({
      id: `detail:${npc.entity_id}`,
      comment: `${WORLDBOOK_PREFIX}人物明细·${npc.name}`,
      keys: visibleAliasesForEntity(npc, rev, entityById),
      constant: false,
      content: lines.join('\n'),
      role: 'detail',
      semanticEligible: true,
    });

    // 阔别重逢桥接条目（仅提示重逢时间跨度，不重复搬运绿灯明细里已有的未了约定与蓝灯已有的近况）
    const floorGap = rev.floor - npc.last_mentioned_floor;
    const dayGap =
      rev.story_day !== null && npc.last_mentioned_day !== null
        ? rev.story_day - npc.last_mentioned_day
        : 0;
    const isReunion =
      floorGap >= (opts?.reunionFloorGap ?? 10) || dayGap >= (opts?.reunionDayGap ?? 5);
    if (isReunion && (npc.state.afterglow_note || publicPromises.length > 0)) {
      const rLines = [
        `【阔别重逢·${npc.name}】${dayGap > 0 ? `距上次交集已过 ${dayGap} 天` : '已有一阵未曾照面'}（重逢时可自然呼应久别变化与未了旧约）`,
        npc.state.afterglow_note ? `近来变化：${npc.state.afterglow_note}` : '',
      ].filter(Boolean);
      entries.push({
        id: `reunion:${npc.entity_id}`,
        comment: `${WORLDBOOK_PREFIX}阔别重逢·${npc.name}`,
        keys: visibleAliasesForEntity(npc, rev, entityById),
        constant: false,
        content: rLines.join('\n'),
        role: 'reunion',
        semanticEligible: true,
      });
    }
  }

  // 2.5 绿灯公开组织与地区深度档案（蓝灯已写明隶属/负责人/范围/风评，绿灯聚焦风格/渊源/筹码/局势/外部关系不重抄）
  for (const fac of publicFactions) {
    const blueAlreadyShowedGoal = !fac.state.doing && Boolean(fac.faction_goal);
    const lines = [
      `【组织·${fac.name}】${fac.identity_anchor || ''}`,
      isEntityRecentlyRevealed(fac, rev.floor, rev.story_day)
        ? `曝光动态：近期刚刚浮出水面${fac.reveal_note ? `（${fac.reveal_note}）` : ''}（角色须体现初闻/震惊感，勿当作早已熟知的公开势力）`
        : '',
      fac.appearance ? `风格标识：${fac.appearance}` : '',
      fac.background ? `渊源：${fac.background}` : '',
      !blueAlreadyShowedGoal && fac.faction_goal ? `诉求：${fac.faction_goal}` : '',
      fac.state.mood_state ? `现状：${fac.state.mood_state}` : '',
      fac.leverage ? `实力/筹码：${fac.leverage}` : '',
      fac.external_relations ? `外部关系：${fac.external_relations}` : '',
    ].filter(Boolean);
    const keys = visibleAliasesForEntity(fac, rev, entityById);
    entries.push({
      id: `detail:${fac.entity_id}`,
      comment: `${WORLDBOOK_PREFIX}组织动态·${fac.name}`,
      keys,
      constant: false,
      content: lines.join('\n'),
      role: 'detail',
    });
  }

  for (const reg of otherPublicRegions) {
    const visibleAdj = (reg.adjacent_region_ids ?? []).filter((id) => isEntityPublicVisible(id));
    const lines = [
      `【地区·${reg.name}】${reg.identity_anchor || ''}`,
      isEntityRecentlyRevealed(reg, rev.floor, rev.story_day)
        ? `曝光动态：近期刚刚曝光${reg.reveal_note ? `（${reg.reveal_note}）` : ''}（此前一直隐秘未为人知）`
        : '',
      reg.appearance ? `风貌：${reg.appearance}` : '',
      reg.background ? `渊源：${reg.background}` : '',
      reg.situation ? `当前局势：${reg.situation}` : '',
      groupReputationOf(reg.entity_id) ? `此地对你的风评：${groupReputationOf(reg.entity_id)}` : '',
      reg.external_relations ? `外部关系：${reg.external_relations}` : '',
      visibleAdj.length ? `邻近地区：${visibleAdj.map(nameOf).join('、')}` : '',
      reg.state.location_detail && reg.state.location_detail !== reg.name
        ? `细处：${reg.state.location_detail}`
        : '',
    ].filter(Boolean);
    entries.push({
      id: `detail:${reg.entity_id}`,
      comment: `${WORLDBOOK_PREFIX}地区动态·${reg.name}`,
      keys: visibleAliasesForEntity(reg, rev, entityById),
      constant: false,
      content: lines.join('\n'),
      role: 'detail',
    });
  }

  // 2.6 未照面人物的极简绿灯旧档（被提及时亮起持久身份与关系，绝不泄漏暗线账本与保密组织）
  for (const npc of unintroducedNpcs) {
    const peerRels = (relationsByFrom.get(npc.entity_id) ?? []).filter(
      (r) =>
        r.to_id !== 'PLAYER' &&
        r.visibility !== 'secret' &&
        isEntityPublicVisible(r.to_id) &&
        (r.relation_type || r.summary),
    );
    const lines = [
      `【人物初档·${npc.name}】（尚未正式照面，以下为已知公开身份与人际，具体当下动作由正文自然展开）`,
      npc.identity_anchor ? `身份：${npc.identity_anchor}` : '',
      formatNpcProfileLine(npc, rev.story_time),
      npc.appearance ? `外貌：${npc.appearance}` : '',
      npc.personality ? `性格：${npc.personality}` : '',
      npc.scars?.length ? `经历留痕：${npc.scars.join('；')}` : '',
      npc.background ? `来历：${npc.background}` : '',
      npc.speech_habit ? `言行：${npc.speech_habit}` : '',
      npc.state.current_goal ? `目标：${npc.state.current_goal}` : '',
      npc.state.resources ? `筹码：${npc.state.resources}` : '',
      peerRels.length > 0
        ? `人际：${peerRels.slice(0, 4).map((r) => `${nameOf(r.to_id)}(${r.relation_type || r.summary})`).join('；')}`
        : '',
    ].filter(Boolean);
    entries.push({
      id: `archive:${npc.entity_id}`,
      comment: `${WORLDBOOK_PREFIX}未照面档案·${npc.name}`,
      keys: visibleAliasesForEntity(npc, rev, entityById),
      constant: false,
      content: lines.join('\n'),
      role: 'archive',
    });
  }

  // 3. 绿灯冷档 / 已故档案
  for (const npc of npcs) {
    if (npc.status === 'deceased') {
      entries.push({
        id: `archive:${npc.entity_id}`,
        comment: `${WORLDBOOK_PREFIX}已故档案·${npc.name}`,
        keys: visibleAliasesForEntity(npc, rev, entityById),
        constant: false,
        content: [
          `【已故档案】${npc.name}`,
          `生前：${npc.identity_anchor || '未记录'}`,
          `死亡时间：${npc.deceased_at || '未知'}`,
          `死因：${npc.deceased_reason || '未知'}`,
        ].join('\n'),
        role: 'archive',
      });
    } else if (npc.status === 'sleeping_auto' || npc.status === 'sleeping_manual') {
      entries.push({
        id: `archive:${npc.entity_id}`,
        comment: `${WORLDBOOK_PREFIX}冷档案·${npc.name}`,
        keys: visibleAliasesForEntity(npc, rev, entityById),
        constant: false,
        content: `【久未出场·${npc.name}】${npc.identity_anchor}（已有一阵未在近景现身）`,
        role: 'archive',
      });
    }
  }

  // 3.5 绿灯重要物品与（可选）主角技能详情（蓝灯已列归属/存放/状态/简介，绿灯只补充详情/效果不重抄）
  for (const it of keyItems) {
    if (!it.detail?.trim()) continue;
    const keys = [...new Set([it.name, ...it.aliases].map((k) => k.trim()).filter((k) => k.length >= 2))];
    if (keys.length === 0) continue;
    const lines = [
      `【重要物品·${it.name}】`,
      `详情：${it.detail.trim()}`,
    ];
    entries.push({
      id: `detail:item:${it.item_id}`,
      comment: `${WORLDBOOK_PREFIX}重要物品·${it.name}`,
      keys,
      constant: false,
      content: lines.join('\n'),
      role: 'detail',
      semanticEligible: true,
    });
  }

  for (const sk of activeSkills) {
    if (!sk.effect?.trim()) continue;
    const keys = [...new Set([sk.name, ...sk.aliases].map((k) => k.trim()).filter((k) => k.length >= 2))];
    if (keys.length === 0) continue;
    const lines = [
      `【主角技能·${sk.name}】`,
      `效果：${sk.effect.trim()}`,
    ];
    entries.push({
      id: `detail:skill:${sk.skill_id}`,
      comment: `${WORLDBOOK_PREFIX}主角技能·${sk.name}`,
      keys,
      constant: false,
      content: lines.join('\n'),
      role: 'detail',
    });
  }

  const formatPublicNames = (ids: readonly string[]) => {
    const names = npcs.filter((e) => e.status !== 'archived' && e.status !== 'unintroduced' &&
      isSafePublicName(e.name) && (ids.includes(e.entity_id) || e.merged_from_ids?.some((mid) => ids.includes(mid)))).map((e) => e.name);
    if (ids.includes('PLAYER')) names.unshift('主角');
    return names.join('、');
  };
  const formatParticipants = (m: MemoryRecord) => formatPublicNames(m.focal_entity_ids);
  const formatMemoryBody = (m: MemoryRecord): string => {
    const sum = m.summary.trim(), full = m.full_text?.trim() ?? '';
    const body = !full ? sum : !sum || full.includes(sum) ? full : `${sum} — ${full}`;
    // 剧情纪要只标本楼实际出场的公开人物，不等于全员知情同楼私密细节；单项记忆标明确知情/听闻/推测者。
    if (isNarrativeRecord(m)) {
      const present = formatParticipants(m);
      return present ? `${body}（出场：${present}）` : body;
    }
    if (m.visibility !== 'public' || m.source_type === 'system') return body;
    if (m.kind !== 'episodic' && m.kind !== 'rumor') return body;
    const knowers = formatPublicNames(m.owner_ids);
    if (!knowers) return body;
    const tag = m.source_type === 'told' ? '仅听闻：' : m.source_type === 'inferred' ? '仅推测：' : m.source_type === 'rumor' ? '仅听闻传闻：' : '仅亲历人 · ';
    return `${body}（${tag}${knowers}）`;
  };
  const formatDialogue = (m: MemoryRecord) => {
    const text = m.key_dialogue?.trim();
    return !text ? '' : text.includes('\n') ? `\n  重要原话：\n${text}` : `\n  重要原话：「${text}」`;
  };

  // 3.9 铭刻记忆（玩家手动铭刻或关系重大里程碑，直通主 AI 常驻槽位；自带失效检查）
  const onBranch = (id: string) => id === rev.rev_id || opts?.ancestorRevIds?.has(id);
  const visibleMemory = (m: MemoryRecord) => m.kind !== 'reflection' && m.visibility !== 'secret' &&
    m.reveal_order <= rev.story_order && (!opts?.ancestorRevIds || onBranch(m.created_rev_id)) &&
    !m.invalidated_rev_ids.some(onBranch);
  const pinnedRows = (opts?.pinnedMemories ?? []).filter(m => m.pinned && visibleMemory(m));
  const pinnedIdSet = new Set(pinnedRows.map((m) => m.memory_id));
  if (pinnedRows.length > 0) {
    const pinnedLines = pinnedRows.map((m) => {
      const timeTag = m.story_time ? `[${m.story_time}${m.location ? `｜${m.location}` : ''}] ` : '';
      const body = (isUncertainMemory(m) ? '【未证实】' : m.source_type === 'told' ? '【转述】' : '') + formatMemoryBody(m);
      return `- ${timeTag}${body}${formatDialogue(m)}`;
    });
    entries.push({
      id: 'pinned_memories',
      comment: `${WORLDBOOK_PREFIX}铭刻记忆`,
      keys: [],
      constant: true,
      content: [
        '以下为作者核对前情的铭刻记忆与核心里程碑客观账本，绝非全员共享记忆；严禁角色全知：当时未出场或未列在知情名单中且事后未经转告的角色一律按不知情处理，未证实的内容只代表当事人当时的认知。',
        ...pinnedLines,
      ].join('\n'),
      role: 'chronicle_index',
    });
  }

  // 4. 宏观时间线目录索引（<=250 全量 / >250 混合精选，自带失效检查，跳过已在铭刻栏全量展开的纪要防重复）
  const chronicleRows = (opts?.chronicleIndex ?? [])
    .filter(m => isNarrativeRecord(m) && visibleMemory(m) && !pinnedIdSet.has(m.memory_id))
    .slice(-CHRONICLE_INDEX_LIMIT);
  if (chronicleRows.length > 0) {
    const indexLines = chronicleRows.map((m) => {
      const present = formatParticipants(m);
      const meta = [m.story_time || `序${m.reveal_order}`, m.location, present ? `出场:${present}` : ''].filter(Boolean).join('｜');
      return `- [${meta}] ${m.summary}`;
    });
    entries.push({
      id: 'chronicle_index',
      comment: `${WORLDBOOK_PREFIX}剧情纪要目录`,
      keys: [],
      constant: true,
      content: [
        '以下为已发生的剧情时间线目录（作者核对前情的客观账本，绝非全员共享记忆；格式：[时刻｜地点｜出场:当时在场的公开人物] 概要）。当时未出场且事后未经转告的角色一律按未知处理，传闻与推测仅代表当时认知，切勿重复演绎：',
        ...indexLines,
      ].join('\n'),
      role: 'chronicle_index',
    });
  }

  // 5. 相关历史记忆完整详情回流（含重要原话台词，零剧透过滤隐藏反思、保密记忆、失效旧账与超前揭晓序，并跳过已常驻铭刻项防重复）
  const recalled = (opts?.recalledMemories ?? []).filter(m => visibleMemory(m) && !pinnedIdSet.has(m.memory_id));
  if (recalled.length > 0) {
    const isUncertain = (m: MemoryRecord) => isUncertainMemory(m) || m.source_type === 'told' || m.memory_id.startsWith('vthr:');
    const formatLine = (m: MemoryRecord) => {
      const timeTag = m.story_time ? `[${m.story_time}${m.location ? `｜${m.location}` : ''}] ` : '';
      const body = formatMemoryBody(m);
      const srcTag = m.source_detail.trim() ? `（依据：${m.source_detail.trim()}）` : '';
      return `- ${timeTag}${body}${srcTag}${formatDialogue(m)}`;
    };
    const factLines = recalled.filter((m) => !isUncertain(m)).map(formatLine);
    const uncertainLines = recalled.filter(isUncertain).map(formatLine);
    entries.push({
      id: 'recalled_memories',
      comment: `${WORLDBOOK_PREFIX}相关历史记忆回溯`,
      keys: [],
      constant: true,
      content: [
        factLines.length > 0
          ? ['以下为与当前语境相关的过往历史记忆与原话回溯（作者核对前情的客观账本，绝非全员共享记忆；严禁角色全知：当时未出场或未列在知情名单中、且事后未经转告的角色一律按不知情处理，切勿重演）：', ...factLines].join('\n')
          : '',
        uncertainLines.length > 0
          ? ['以下为尚未证实的推测、转述、传闻或计划（同样严禁跨人全知：仅限所标听闻/推测者本人知晓，听过某种说法也不等于内容已获证实）：', ...uncertainLines].join('\n')
          : '',
      ].filter(Boolean).join('\n\n'),
      role: 'memory',
    });
  }

  return entries;
}

const ASCII_WORD_RE = /^[a-z0-9_]+$/;
const ASCII_CHAR_RE = /[a-z0-9_]/;

/** 关键词匹配：强制最小长度 >= 2（防单字别名常驻误触发）；纯 ASCII 词强制独立词边界，中文走子串匹配 */
export function matchesKeywordInText(haystackLower: string, rawKeyword: string): boolean {
  const needle = rawKeyword.trim().toLowerCase();
  if (needle.length < 2) return false;
  if (!ASCII_WORD_RE.test(needle)) {
    return haystackLower.includes(needle);
  }
  let idx = haystackLower.indexOf(needle);
  while (idx >= 0) {
    const before = idx > 0 ? haystackLower[idx - 1] : '';
    const after = idx + needle.length < haystackLower.length ? haystackLower[idx + needle.length] : '';
    if ((!before || !ASCII_CHAR_RE.test(before)) && (!after || !ASCII_CHAR_RE.test(after))) {
      return true;
    }
    idx = haystackLower.indexOf(needle, idx + 1);
  }
  return false;
}

/** 收集未被最近文本关键词命中的高价值绿灯候选（供 L3 可选语义补亮使用） */
export function collectUnmatchedGreenlightCandidates(
  entries: readonly WorldbookEntrySpec[],
  recentText: string,
): WorldbookEntrySpec[] {
  const haystack = String(recentText ?? '').toLowerCase();
  return entries.filter(
    (entry) =>
      !entry.constant &&
      entry.semanticEligible &&
      entry.content.trim().length > 0 &&
      !entry.keys.some((k) => matchesKeywordInText(haystack, k)),
  );
}

/** 纯函数：将投影条目按常驻蓝灯 + 最近正文关键词命中（及可选 L3 语义补亮 ID）拼装为原生内存注入文本 */
export function renderMemoryPrompt(
  entries: WorldbookEntrySpec[],
  recentText: string,
  forceActivateIds?: ReadonlySet<string>,
): string {
  if (!entries.length) return '';
  const haystack = String(recentText ?? '').toLowerCase();
  const picked: string[] = [];
  for (const entry of entries) {
    if (entry.constant || forceActivateIds?.has(entry.id)) {
      if (entry.content.trim()) picked.push(`### ${entry.comment}\n${entry.content.trim()}`);
      continue;
    }
    const matched = entry.keys.some((k) => matchesKeywordInText(haystack, k));
    if (matched && entry.content.trim()) {
      picked.push(`### ${entry.comment}\n${entry.content.trim()}`);
    }
  }
  if (!picked.length) return '';
  return `[彼方世界·幕后状态]\n${picked.join('\n\n')}`;
}
