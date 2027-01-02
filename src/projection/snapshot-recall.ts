import { publicKnowledge } from '@/storage/visibility';
import {
  formatPromiseTime, formatThreadContent, hashText, resolveRegionChain,
  type CommSpeed, type MemoryRecord, type Revision, type ThreadRecord,
} from '@/storage/schema';

export const LOCAL_AMBIENT_RUMOR_LIMIT = 3;
export const UPCOMING_PUBLIC_THREAD_LIMIT = 3;

export function recentlyCompleted(t: ThreadRecord, day: number | null, floor?: number): boolean {
  if (t.status !== 'completed') return false;
  return day != null && t.ended_day != null
    ? day >= t.ended_day && day - t.ended_day <= 3
    : floor != null && t.ended_floor != null && floor >= t.ended_floor && floor - t.ended_floor <= 6;
}

export const ongoing = (t: ThreadRecord) => t.status === 'active' || t.status === 'incubating' || t.status === 'converging';

/** 公开传闻按实际所在地判断，地区路径只在展示时倒序。 */
export function collectReachablePublicRumors(rev: Revision, commSpeed?: CommSpeed) {
  return partitionRumors(publicKnowledge(rev, commSpeed));
}

function partitionRumors({ revision: rev, reachable }: ReturnType<typeof publicKnowledge>,
  entityById = new Map(rev.snapshot.entities.map(e => [e.entity_id, e]))) {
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

export function formatWorldThread(t: ThreadRecord): string {
  return t.status === 'completed' ? `【刚爆发】${t.title}：${t.result || t.content}`
    : `${t.title}${t.due_label ? `（${t.due_label}）` : ''}：${t.content}`;
}

/** 刚爆发的公开事件优先入蓝灯，其余按紧迫程度分配，超出名额的进入召回池。 */
export function partitionPublicWorldThreads(
  rev: Revision,
  playerRegionIdSet: ReadonlySet<string>,
): { ambientBlueLight: ThreadRecord[]; recallable: ThreadRecord[] } {
  const { ambientBlueLight, recallable } = partitionThreads(publicKnowledge(rev).revision, playerRegionIdSet);
  return { ambientBlueLight, recallable };
}

function partitionThreads(rev: Revision, playerRegionIdSet: ReadonlySet<string>) {
  const pending: ThreadRecord[] = [];
  const scored: { t: ThreadRecord; score: number }[] = [];
  for (const t of rev.snapshot.threads) {
    if (t.kind === 'promise' && t.status === 'active') pending.push(t);
    if (t.kind !== 'schedule' && t.kind !== 'world_plot') continue;
    if (!ongoing(t) && !(t.kind === 'world_plot' && recentlyCompleted(t, rev.story_day, rev.floor))) continue;
    let score = 0;
    if (t.status === 'converging') score += 50;
    if (t.location_region_id && playerRegionIdSet.has(t.location_region_id)) score += 20;
    if (t.due_day !== null && rev.story_day !== null) {
      const diff = t.due_day - rev.story_day;
      if (diff >= 0 && diff <= 5) score += 30 - diff * 4;
    }
    if (t.kind === 'schedule') score += 10;
    scored.push({ t, score });
  }
  scored.sort((a, b) => Number(b.t.status === 'completed') - Number(a.t.status === 'completed') || b.score - a.score);

  const ambientBlueLight = scored.slice(0, UPCOMING_PUBLIC_THREAD_LIMIT).map((x) => x.t);
  const recallable = scored.slice(UPCOMING_PUBLIC_THREAD_LIMIT).map((x) => x.t);
  return { ambientBlueLight, recallable, pending };
}

/** 世界书与记忆召回共用同一次分配。只展示环境时无需构造虚拟记忆。 */
export function partitionPublicSnapshot(view: ReturnType<typeof publicKnowledge>) {
  const entityById = new Map(view.entities.map(e => [e.entity_id, e]));
  const { playerRegionChain, ambientBlueLight: ambientRumors, recallable: recallRumors } =
    partitionRumors(view, entityById);
  const playerRegionIdSet = new Set(playerRegionChain.map(r => r.entity_id));
  const { ambientBlueLight, recallable: recallThreads, pending } = partitionThreads(view.revision, playerRegionIdSet);
  return { entityById, playerRegionChain, playerRegionIdSet, ambientRumors, ambientBlueLight, recallRumors, recallThreads, pending };
}

/** 将未入蓝灯的可达公开传闻与公开世界线投影为混合召回候选 */
export function buildSnapshotRecallCandidates(rev: Revision, commSpeed?: CommSpeed): MemoryRecord[] {
  return partitionSnapshotRecall(rev, commSpeed).candidates;
}

export function partitionSnapshotRecall(source: Revision, commSpeed?: CommSpeed) {
  const view = publicKnowledge(source, commSpeed);
  const rev = view.revision;
  const { entityById, ambientRumors, ambientBlueLight, recallRumors, recallThreads, pending } = partitionPublicSnapshot(view);
  const isPublicEntity = (id: string): boolean => {
    const e = entityById.get(id);
    return Boolean(e && e.status !== 'archived');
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

  const pendingIds = new Set<string>();
  for (const t of [...pending, ...recallThreads]) {
    const memoryId = 'vthr:' + t.thread_id;
    const promise = t.kind === 'promise';
    if (promise) {
      pendingIds.add(memoryId);
      if (t.source_memory_id) pendingIds.add(t.source_memory_id);
    }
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
      memory_id: memoryId,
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
      content_hash: hashText(JSON.stringify([t.thread_id, summary, t.catalyst, regName])),
      story_time: t.last_progress_time || rev.story_time,
      story_day: rev.story_day,
      created_at: rev.created_at,
    });
  }

  return { candidates: out, ambientRumors, ambientBlueLight, pendingIds };
}

export type SnapshotRecall = ReturnType<typeof partitionSnapshotRecall>;
