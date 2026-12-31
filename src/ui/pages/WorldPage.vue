<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  buildEntityCanonicalMap,
  deadlineFields,
  formatPromiseTime,
  isCalendarDayMode,
  isEntityRecentlyRevealed,
  parseClockMinutes,
  parseStoryDay,
  threadClockPatch,
  type ClueRecord,
  type CommSpeed,
  type EntityRecord,
  type MemoryRecord,
  type Revision,
  type RumorRecord,
  type RumorStatus,
  type ThreadRecord,
  type WorldMetric,
} from '@/storage/schema';
import { buildSecretNameFilter, publicKnowledge } from '@/storage/visibility';
import { clueTitleKey } from '@/storage/clues';
import { collectReachablePublicRumors } from '@/projection/worldbook';
import {
  CLUE_KIND_LABEL,
  METRIC_KIND_LABEL,
  RUMOR_STATUS_LABEL,
  THREAD_KIND_LABEL,
  THREAD_STATUS_LABEL,
  TREND_LABEL,
} from '../labels';

const props = defineProps<{
  revision: Revision | null;
  decisions?: readonly MemoryRecord[];
  immersive: boolean;
  commSpeed?: CommSpeed;
  worldBaseline?: string;
  busy?: boolean;
}>();

const emit = defineEmits<{
  (e: 'save-world-baseline', patch: { world_baseline?: string; comm_speed?: CommSpeed }): void;
  (
    e: 'update-entity',
    entityId: string,
    patch: Partial<
      Omit<EntityRecord, 'entity_id' | 'kind' | 'state'> & {
        state?: Partial<EntityRecord['state']>;
      }
    >,
  ): void;
  (e: 'delete-entity', entityId: string): void;
  (e: 'update-metric', metricId: string, patch: Partial<WorldMetric>): void;
  (e: 'delete-metric', metricId: string): void;
  (e: 'update-rumor', rumorId: string, patch: Partial<RumorRecord>): void;
  (e: 'delete-rumor', rumorId: string): void;
  (e: 'upsert-clue', clue: Partial<ClueRecord> & { title: string; question: string }): void;
  (e: 'remove-clue', clueId: string): void;
  (e: 'update-thread', threadId: string, patch: Partial<ThreadRecord>): void;
  (e: 'delete-thread', threadId: string): void;
  (e: 'delete-relation', fromId: string, toId: string): void;
  (e: 'go-character', entityId: string): void;
}>();

type WorldTab = 'metrics' | 'regions' | 'factions' | 'rumors' | 'threads';
const activeTab = ref<WorldTab>('metrics');
const activeRegionId = ref<string | null>(null);
const activeFactionId = ref<string | null>(null);
const regionSearch = ref('');
const factionSearch = ref('');
const regionMobileDetail = ref(false);
const factionMobileDetail = ref(false);
const showAllResidents = ref(false);

const baselineOpen = ref(false);
const baselineEditing = ref(false);
const baselineDraft = ref({ world_baseline: '', comm_speed: 'modern' as CommSpeed });

const COMM_SPEED_LABEL: Record<CommSpeed, string> = {
  ancient: '古代（驿马/口耳，远方数日）',
  early_modern: '近代（电报/报馆，次日可达）',
  modern: '现代（手机/网络，近乎即时）',
};

function openBaselineEdit(): void {
  baselineOpen.value = true;
  baselineEditing.value = true;
  baselineDraft.value = {
    world_baseline: props.worldBaseline ?? '',
    comm_speed: props.commSpeed ?? 'modern',
  };
}
function saveBaselineEdit(): void {
  emit('save-world-baseline', {
    world_baseline: baselineDraft.value.world_baseline.trim(),
    comm_speed: baselineDraft.value.comm_speed,
  });
  baselineEditing.value = false;
}

const editingEntityId = ref<string | null>(null);
const entityDraft = ref({
  name: '', aliasesText: '', identity_anchor: '', controller: '', situation: '',
  leader_name: '', faction_goal: '', doing: '', doctrine: '', leverage: '',
  parent_id: '', visibility: 'public' as 'public' | 'secret',
});

const editingMetricId = ref<string | null>(null);
const metricDraft = ref<{ name: string; value: number; trend: WorldMetric['trend']; rationale: string }>({
  name: '', value: 50, trend: 'stable', rationale: '',
});

const editingRumorId = ref<string | null>(null);
const rumorDraft = ref<{ mutated_text: string; core_fact: string; status: RumorStatus }>({
  mutated_text: '', core_fact: '', status: 'ripe',
});

const editingClueId = ref<string | null>(null);
const clueDraft = ref<{
  clue_id?: string; title: string; kind: ClueRecord['kind']; question: string;
  knowersText: string; misinformedText: string; confirmedText: string; next_step: string;
}>({ title: '', kind: 'clue', question: '', knowersText: '', misinformedText: '', confirmedText: '', next_step: '' });

const editingThreadId = ref<string | null>(null);
const threadDraft = ref({
  title: '', content: '', status: 'active' as ThreadRecord['status'], due_label: '', result: '', day: '' as string | number, clock: '',
});
const calendar = computed(() => isCalendarDayMode(props.revision?.story_time, props.revision?.story_day ?? null));
const deadlineDay = computed(() => {
  const { day } = threadDraft.value;
  if (day === '') return null;
  if (calendar.value) return parseStoryDay(String(day));
  return Number.isSafeInteger(Number(day)) && Number(day) >= 0 ? Number(day) : null;
});
watch(deadlineDay, day => { if (day === null) threadDraft.value.clock = ''; });

watch(
  [() => props.revision?.rev_id, () => props.immersive],
  () => {
    baselineEditing.value = false;
    baselineOpen.value = false;
    regionSearch.value = '';
    factionSearch.value = '';
    regionMobileDetail.value = false;
    factionMobileDetail.value = false;
    editingEntityId.value = null;
    editingMetricId.value = null;
    editingRumorId.value = null;
    editingClueId.value = null;
    editingThreadId.value = null;
  },
);

watch(activeTab, () => {
  regionMobileDetail.value = false;
  factionMobileDetail.value = false;
});

const allEntities = computed(() => props.revision?.snapshot.entities ?? []);
const isSafePublicText = computed(() => buildSecretNameFilter(allEntities.value));
const hiddenText = (text?: string) => props.immersive && !!text && !isSafePublicText.value(text);
function mergeVisibleNames(edited: string[], original: string[] = []) {
  return [...new Set([...edited.filter(s => !hiddenText(s)), ...original.filter(hiddenText)])];
}
const nameById = computed(() => new Map(allEntities.value.map((e) => [e.entity_id, e.name])));
const hiddenEntityIds = computed(() => {
  const set = new Set<string>();
  for (const e of allEntities.value) {
    if (e.status === 'archived') set.add(e.entity_id);
    if (props.immersive && (e.kind === 'faction' || e.kind === 'region') && e.visibility === 'secret') {
      set.add(e.entity_id);
    }
  }
  return set;
});
function visibleNameOf(id: string | null | undefined): string {
  if (!id || hiddenEntityIds.value.has(id)) return '';
  return nameById.value.get(id) ?? '';
}

const reputationByEntityId = computed(() => {
  const map = new Map<string, string>();
  for (const r of props.revision?.snapshot.relations ?? []) {
    if (r.to_id !== 'PLAYER' || (props.immersive && r.visibility === 'secret') || map.has(r.from_id)) continue;
    const text = [r.relation_type?.trim(), r.summary?.trim()].filter(Boolean).join('·');
    if (text && !hiddenText(text)) map.set(r.from_id, text);
  }
  return map;
});
function reputationOf(entityId: string): string {
  return reputationByEntityId.value.get(entityId) ?? '';
}

const regions = computed(() =>
  allEntities.value.filter(
    (e) => e.kind === 'region' && e.status !== 'archived' && (!props.immersive || e.visibility !== 'secret'),
  ),
);
const factionHistory = computed(() => {
  const latest = new Map<string, { record: MemoryRecord; signer: string; evidence: string }>();
  const hiddenActivity = new Set<string>();
  const rev = props.revision;
  if (!rev || !props.decisions?.length) return { latest, hiddenActivity };
  const view = props.immersive ? publicKnowledge(rev, props.commSpeed) : null;
  const canonical = buildEntityCanonicalMap(allEntities.value);
  const byId = new Map(allEntities.value.map(e => [e.entity_id, e]));
  const resolve = (id: string) => canonical.get(id) ?? id;
  for (const m of props.decisions) {
    if (m.owner_ids.length !== 1 || m.reveal_order > rev.story_order) continue;
    const id = resolve(m.owner_ids[0]);
    const faction = byId.get(id);
    if (faction?.kind !== 'faction') continue;
    const evidence = m.summary.replace(/^.+?（.+?拍板）：/u, '');
    const record = view ? view.projectMemory(m)[0] : m;
    if (!record || record.entity_ids.length !== m.entity_ids.length) {
      // 结算会把决策依据同步到动向。签署人转为保密后，两处须同时隐藏。
      if (evidence === faction.state.doing) hiddenActivity.add(id);
      continue;
    }
    const prev = latest.get(id)?.record;
    if (prev && (prev.reveal_order > m.reveal_order ||
        (prev.reveal_order === m.reveal_order && prev.created_at > m.created_at))) continue;
    const actorId = m.entity_ids.map(resolve).find(key => key !== id);
    const signer = actorId ? byId.get(actorId)?.name ?? '原签署人已归档' : '组织集体';
    latest.set(id, { record, signer, evidence });
  }
  return { latest, hiddenActivity };
});
function hiddenActivity(f?: EntityRecord) {
  return !!f && (hiddenText(f.state.doing) || factionHistory.value.hiddenActivity.has(f.entity_id));
}
const factions = computed(() =>
  allEntities.value.filter(
    (e) => e.kind === 'faction' && e.status !== 'archived' && (!props.immersive || e.visibility !== 'secret'),
  ).map(f => {
    if (!props.immersive) return f;
    const shown = { ...f, state: { ...f.state }, aliases: f.aliases.filter(isSafePublicText.value) };
    for (const field of ['leader_name', 'identity_anchor', 'faction_goal', 'territory', 'background', 'appearance', 'external_relations'] as const) {
      if (hiddenText(f[field])) shown[field] = '';
    }
    if (hiddenActivity(f)) shown.state.doing = '';
    if (hiddenText(f.state.mood_state)) shown.state.mood_state = '';
    return shown;
  }).sort((a, b) => Number(a.status === 'deceased') - Number(b.status === 'deceased')),
);
const visibleNpcs = computed(() =>
  allEntities.value.filter(
    (e) => e.kind === 'npc' && e.status !== 'archived' && (!props.immersive || e.visibility !== 'secret'),
  ),
);

/* 主区 + 归类子区顶部切换（与手机美化版一致） */
const regionGroups = computed(() => {
  const list = regions.value;
  const inSet = new Set(list.map((r) => r.entity_id));
  const childrenMap = new Map<string, EntityRecord[]>();
  const roots: EntityRecord[] = [];
  for (const r of list) {
    if (r.parent_id && inSet.has(r.parent_id)) {
      const arr = childrenMap.get(r.parent_id) ?? [];
      arr.push(r);
      childrenMap.set(r.parent_id, arr);
    } else {
      roots.push(r);
    }
  }
  const collectSubs = (rootId: string): EntityRecord[] => {
    const out: EntityRecord[] = [];
    const seen = new Set<string>([rootId]);
    const stack = [...(childrenMap.get(rootId) ?? [])];
    while (stack.length) {
      const cur = stack.shift()!;
      if (seen.has(cur.entity_id)) continue;
      seen.add(cur.entity_id);
      out.push(cur);
      const kids = childrenMap.get(cur.entity_id);
      if (kids?.length) stack.unshift(...kids);
    }
    return out;
  };
  return roots.map((root) => ({ root, subs: collectSubs(root.entity_id) }));
});

watch(
  regions,
  (list) => {
    if (!list.length) activeRegionId.value = null;
    else if (!activeRegionId.value || !list.some((r) => r.entity_id === activeRegionId.value)) {
      activeRegionId.value = list[0].entity_id;
    }
  },
  { immediate: true },
);
watch(
  factions,
  (list) => {
    if (!list.length) activeFactionId.value = null;
    else if (!activeFactionId.value || !list.some((f) => f.entity_id === activeFactionId.value)) {
      activeFactionId.value = list[0].entity_id;
    }
  },
  { immediate: true },
);

const activeRegion = computed(() => regions.value.find((r) => r.entity_id === activeRegionId.value) ?? regions.value[0] ?? null);
const activeRegionGroup = computed(() => {
  const curId = activeRegion.value?.entity_id;
  if (!curId) return null;
  return regionGroups.value.find((g) => g.root.entity_id === curId || g.subs.some((s) => s.entity_id === curId)) ?? regionGroups.value[0] ?? null;
});
const activeFaction = computed(() => factions.value.find((f) => f.entity_id === activeFactionId.value) ?? factions.value[0] ?? null);
const factionSource = computed(() => allEntities.value.find(e => e.entity_id === activeFaction.value?.entity_id));
const latestDecision = computed(() => activeFaction.value && factionHistory.value.latest.get(activeFaction.value.entity_id));

function matchesRegion(r: EntityRecord, q: string): boolean {
  return (
    r.name.toLowerCase().includes(q) ||
    r.aliases.some((a) => a.toLowerCase().includes(q)) ||
    (r.identity_anchor ?? '').toLowerCase().includes(q) ||
    visibleControllerOf(r).toLowerCase().includes(q) ||
    (r.situation ?? '').toLowerCase().includes(q)
  );
}

const filteredRegionGroups = computed(() => {
  const q = regionSearch.value.trim().toLowerCase();
  if (!q) return regionGroups.value;
  return regionGroups.value
    .map((g) => {
      const rootHit = matchesRegion(g.root, q);
      const hitSubs = rootHit ? g.subs : g.subs.filter((s) => matchesRegion(s, q));
      if (!rootHit && hitSubs.length === 0) return null;
      return { root: g.root, subs: hitSubs };
    })
    .filter((g): g is { root: EntityRecord; subs: EntityRecord[] } => Boolean(g));
});

const filteredRegionCount = computed(() =>
  filteredRegionGroups.value.reduce((acc, g) => acc + 1 + g.subs.length, 0),
);

const filteredFactions = computed(() => {
  const q = factionSearch.value.trim().toLowerCase();
  if (!q) return factions.value;
  return factions.value.filter((f) => {
    const loc = visibleNameOf(f.state.location_region_id);
    return (
      f.name.toLowerCase().includes(q) ||
      f.aliases.some((a) => a.toLowerCase().includes(q)) ||
      (f.leader_name ?? '').toLowerCase().includes(q) ||
      (f.identity_anchor ?? '').toLowerCase().includes(q) ||
      (f.faction_goal ?? '').toLowerCase().includes(q) ||
      loc.toLowerCase().includes(q)
    );
  });
});

function selectRegion(regionId: string): void {
  activeRegionId.value = regionId;
  regionMobileDetail.value = true;
  showAllResidents.value = false;
}

function selectFaction(factionId: string): void {
  activeFactionId.value = factionId;
  factionMobileDetail.value = true;
}

function factionSubOf(f: EntityRecord): string {
  if (f.status === 'deceased') return f.deceased_at || '消亡时间未知';
  const loc = visibleNameOf(f.state.location_region_id);
  const parts = [
    f.leader_name ? `首领：${f.leader_name}` : '',
    loc ? `驻 ${loc}` : '',
    f.identity_anchor || f.state.doing || '',
  ].filter(Boolean);
  return parts.join(' · ') || '暂无简述';
}

function residentsOf(regionId: string): EntityRecord[] {
  return visibleNpcs.value.filter((n) => n.state.location_region_id === regionId);
}
function adjacentRegionsOf(r: EntityRecord): EntityRecord[] {
  const map = new Map(regions.value.map((x) => [x.entity_id, x]));
  return (r.adjacent_region_ids ?? []).map((id) => map.get(id)).filter((x): x is EntityRecord => Boolean(x));
}

function openEntityEdit(e: EntityRecord): void {
  editingEntityId.value = e.entity_id;
  entityDraft.value = {
    name: e.name, aliasesText: e.aliases.join('、'), identity_anchor: e.identity_anchor || '',
    controller: visibleControllerOf(e), situation: e.situation || '', leader_name: e.leader_name || '',
    faction_goal: e.faction_goal || '', doing: e.state.doing || '', doctrine: e.doctrine || '',
    leverage: e.leverage || '', parent_id: e.parent_id || '', visibility: e.visibility ?? 'public',
  };
}
function saveEntityEdit(e: EntityRecord): void {
  const name = entityDraft.value.name.trim() || e.name;
  const aliases = entityDraft.value.aliasesText.split(/[,，、;；]/).map((s) => s.trim()).filter((s) => s && s !== name);
  const patch: Partial<Omit<EntityRecord, 'entity_id' | 'kind' | 'state'> & { state?: Partial<EntityRecord['state']> }> = {
    name, aliases, identity_anchor: entityDraft.value.identity_anchor.trim(),
    parent_id: entityDraft.value.parent_id || null,
    ...(!props.immersive ? { visibility: entityDraft.value.visibility } : {}),
  };
  if (e.kind === 'region') {
    if (!controllerHidden(e)) patch.controller = entityDraft.value.controller.trim() || undefined;
    patch.situation = entityDraft.value.situation.trim() || undefined;
  } else if (e.kind === 'faction') {
    const source = factionSource.value;
    patch.aliases = mergeVisibleNames(aliases, source?.aliases);
    if (hiddenText(source?.identity_anchor)) delete patch.identity_anchor;
    if (!hiddenText(source?.leader_name)) patch.leader_name = entityDraft.value.leader_name.trim() || undefined;
    if (!hiddenText(source?.faction_goal)) patch.faction_goal = entityDraft.value.faction_goal.trim() || undefined;
    if (!hiddenActivity(source)) patch.state = { doing: entityDraft.value.doing.trim() };
    if (!props.immersive) {
      patch.doctrine = entityDraft.value.doctrine.trim() || undefined;
      patch.leverage = entityDraft.value.leverage.trim() || undefined;
    }
  }
  emit('update-entity', e.entity_id, patch);
  editingEntityId.value = null;
}

function regionDescendants(rootId: string): Set<string> {
  const blocked = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of regions.value) {
      if (r.parent_id && blocked.has(r.parent_id) && !blocked.has(r.entity_id)) {
        blocked.add(r.entity_id);
        changed = true;
      }
    }
  }
  return blocked;
}
const editingRegionParentCandidates = computed(() => {
  const curId = editingEntityId.value;
  if (!curId) return [];
  const blocked = regionDescendants(curId);
  return regions.value.filter((r) => !blocked.has(r.entity_id));
});

/* 局势刻度 */
const metrics = computed(() =>
  (props.revision?.snapshot.metrics ?? []).filter((m) => !props.immersive || m.visibility === 'public'),
);
const metricGroups = computed(() => {
  const order: Array<WorldMetric['kind']> = ['pressure', 'growth'];
  return order
    .map((kind) => ({
      kind,
      label: METRIC_KIND_LABEL[kind],
      items: metrics.value.filter((m) => m.kind === kind).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-Hans-CN')),
    }))
    .filter((g) => g.items.length > 0);
});
const openMetricId = ref<string | null>(null);
const showAllMetrics = ref(false);
const hasMoreMetrics = computed(() => metricGroups.value.some((g) => g.items.length > 3));

function openMetricEdit(m: WorldMetric): void {
  editingMetricId.value = m.metric_id;
  metricDraft.value = { name: m.name, value: m.value, trend: m.trend, rationale: m.rationale };
}
function saveMetricEdit(m: WorldMetric): void {
  const parsedVal = Number.isFinite(Number(metricDraft.value.value)) ? Number(metricDraft.value.value) : m.value;
  emit('update-metric', m.metric_id, {
    name: metricDraft.value.name.trim() || m.name,
    value: Math.max(0, Math.min(100, Math.round(parsedVal))),
    trend: metricDraft.value.trend,
    rationale: metricDraft.value.rationale.trim(),
  });
  editingMetricId.value = null;
}

/* 传闻与线索 */
const rumors = computed(() => {
  if (!props.revision) return [];
  if (!props.immersive) return props.revision.snapshot.rumors ?? [];
  return collectReachablePublicRumors(props.revision, props.commSpeed).reachable.map((x) => x.rumor);
});
function controllerHidden(e: EntityRecord): boolean {
  return props.immersive && Boolean((e.ruler_faction_id && hiddenEntityIds.value.has(e.ruler_faction_id)) || hiddenText(e.controller));
}
function visibleControllerOf(e: EntityRecord): string {
  return controllerHidden(e) ? '' : e.controller ?? '';
}
const RUMOR_ORDER: RumorStatus[] = ['ripe', 'adopted', 'latent', 'dead'];
const rumorGroups = computed(() =>
  RUMOR_ORDER.map((status) => ({
    status, label: RUMOR_STATUS_LABEL[status], items: rumors.value.filter((r) => r.status === status),
  })).filter((g) => g.items.length > 0),
);
const clueGroups = computed(() => {
  const groups = new Map<string, ClueRecord[]>();
  const safe = isSafePublicText.value;
  for (const c of props.revision?.snapshot.clues ?? []) {
    if (props.immersive && c.visibility === 'secret') continue;
    const key = clueTitleKey(c.title);
    const group = groups.get(key) ?? [];
    if (c.visibility === 'secret') group.push(c);
    else group.unshift(props.immersive ? { ...c, knowers: c.knowers.filter(safe), misinformed: c.misinformed.filter(safe) } : c);
    groups.set(key, group);
  }
  return [...groups.values()];
});
const worldThreads = computed(() =>
  (props.revision?.snapshot.threads ?? []).filter((t) => {
    if (t.kind === 'personal_plot') return false;
    if (!props.immersive) return true;
    if (t.visibility !== 'public') return false;
    return t.kind !== 'promise' || isSafePublicText.value([t.title, t.content, t.due_label, t.result].join(' '));
  }),
);

function openRumorEdit(rm: RumorRecord): void {
  editingRumorId.value = rm.rumor_id;
  rumorDraft.value = { mutated_text: rm.mutated_text, core_fact: rm.core_fact, status: rm.status };
}
function saveRumorEdit(rm: RumorRecord): void {
  const patch: Partial<RumorRecord> = { mutated_text: rumorDraft.value.mutated_text.trim() || rm.mutated_text, status: rumorDraft.value.status };
  if (!props.immersive) patch.core_fact = rumorDraft.value.core_fact.trim() || rm.core_fact;
  emit('update-rumor', rm.rumor_id, patch);
  editingRumorId.value = null;
}
function openClueEdit(c?: ClueRecord): void {
  editingClueId.value = c ? c.clue_id : '__new__';
  clueDraft.value = {
    clue_id: c?.clue_id, title: c?.title ?? '', kind: c?.kind ?? 'clue', question: c?.question ?? '',
    knowersText: (c?.knowers ?? []).join('、'), misinformedText: (c?.misinformed ?? []).join('、'),
    confirmedText: (c?.confirmed_facts ?? []).join('；'), next_step: c?.next_step ?? '',
  };
}
function saveClueEdit(): void {
  if (!clueDraft.value.title.trim() || !clueDraft.value.question.trim()) return;
  const source = props.revision?.snapshot.clues.find(c => c.clue_id === clueDraft.value.clue_id);
  const splitList = (s: string) => s.split(/[,，、;；]/).map((x) => x.trim()).filter(Boolean);
  emit('upsert-clue', {
    clue_id: clueDraft.value.clue_id, title: clueDraft.value.title.trim(), kind: clueDraft.value.kind,
    question: clueDraft.value.question.trim(),
    knowers: mergeVisibleNames(splitList(clueDraft.value.knowersText), source?.knowers),
    misinformed: mergeVisibleNames(splitList(clueDraft.value.misinformedText), source?.misinformed),
    confirmed_facts: clueDraft.value.confirmedText.split(/[;；\n]/).map((x) => x.trim()).filter(Boolean),
    next_step: clueDraft.value.next_step.trim() || undefined,
  });
  editingClueId.value = null;
}
function openThreadEdit(t: ThreadRecord): void {
  editingThreadId.value = t.thread_id;
  threadDraft.value = {
    title: t.title, content: t.content, status: t.status, due_label: t.due_label ?? '', result: t.result ?? '',
    ...deadlineFields(t, calendar.value),
  };
}
function clearDeadline(): void {
  Object.assign(threadDraft.value, { day: '', clock: '' });
}
function saveThreadEdit(t: ThreadRecord): void {
  emit('update-thread', t.thread_id, {
    title: threadDraft.value.title.trim() || t.title,
    content: threadDraft.value.content.trim() || t.content,
    status: threadDraft.value.status,
    due_label: threadDraft.value.due_label.trim() || undefined,
    ...(t.kind === 'promise' ? { due_day: deadlineDay.value, due_minute: parseClockMinutes(threadDraft.value.clock) } : {}),
    result: threadDraft.value.result.trim() || undefined,
  });
  editingThreadId.value = null;
}
function canAdvanceClock(t: ThreadRecord) {
  return !props.busy && !t.frozen && ['active', 'incubating', 'converging'].includes(t.status);
}
function advanceClock(t: ThreadRecord): void {
  if (!t.clock_steps || !canAdvanceClock(t)) return;
  const next = ((t.clock_progress ?? 0) % t.clock_steps) + 1;
  emit('update-thread', t.thread_id, threadClockPatch(t, next, t.clock_steps));
}
function threadClass(status: string): string {
  if (status === 'missed') return 'is-bad';
  if (status === 'converging') return 'is-warn';
  return 'is-ok';
}
</script>

<template>
  <div class="ew-page" :class="{ 'ew-page-dir': Boolean(revision) && (activeTab === 'regions' || activeTab === 'factions') }">
    <h1 class="ew-sr-only">世界</h1>
    <div class="ew-page-strip">
      <div class="ew-seg-bar" role="tablist" aria-label="世界分栏">
        <button type="button" role="tab" class="ew-seg-pill" :class="{ 'is-active': activeTab === 'metrics' }" :aria-selected="activeTab === 'metrics'" @click="activeTab = 'metrics'">局势刻度</button>
        <button type="button" role="tab" class="ew-seg-pill" :class="{ 'is-active': activeTab === 'regions' }" :aria-selected="activeTab === 'regions'" @click="activeTab = 'regions'">地区层级</button>
        <button type="button" role="tab" class="ew-seg-pill" :class="{ 'is-active': activeTab === 'factions' }" :aria-selected="activeTab === 'factions'" @click="activeTab = 'factions'">组织势力</button>
        <button type="button" role="tab" class="ew-seg-pill" :class="{ 'is-active': activeTab === 'rumors' }" :aria-selected="activeTab === 'rumors'" @click="activeTab = 'rumors'">传闻线索</button>
        <button type="button" role="tab" class="ew-seg-pill" :class="{ 'is-active': activeTab === 'threads' }" :aria-selected="activeTab === 'threads'" @click="activeTab = 'threads'">暗线与约定</button>
      </div>
    </div>

    <div v-if="!revision" class="ew-card">
      <p class="ew-empty">尚未运行幕后推演。完成一轮推演后，这里会出现局势刻度、地区与势力档案。</p>
    </div>

    <!-- 0. 局势刻度 + 幕后世界观基线 -->
    <section v-else-if="activeTab === 'metrics'" class="ew-card">
      <div class="ew-slide-head">
        <h2 class="ew-slide-title">宏观局势刻度 <span class="ew-pill">{{ metrics.length }}</span></h2>
        <button v-if="hasMoreMetrics" type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="showAllMetrics = !showAllMetrics">
          {{ showAllMetrics ? '只看重点' : `全部 ${metrics.length} 条` }}
        </button>
        <span v-else class="ew-pill is-ok">双类监测</span>
      </div>

      <p v-if="metricGroups.length === 0" class="ew-empty">暂无宏观局势刻度。</p>
      <div v-for="g in metricGroups" :key="g.kind" class="ew-soft-box">
        <div class="ew-soft-label">
          <span>{{ g.label }}刻度 ({{ g.items.length }})</span>
          <span>{{ g.kind === 'pressure' ? '越高越紧迫' : '正向积累' }}</span>
        </div>
        <div v-for="m in (showAllMetrics ? g.items : g.items.slice(0, 3))" :key="m.metric_id" class="ew-meter-row">
          <button
            type="button"
            class="ew-meter-head"
            :aria-expanded="openMetricId === m.metric_id"
            @click="openMetricId = openMetricId === m.metric_id ? null : m.metric_id"
          >
            <span class="ew-meter-name">{{ m.name }}</span>
            <span>
              <span class="ew-muted" style="margin-right:5px;">{{ TREND_LABEL[m.trend] }}<template v-if="m.visibility === 'secret'"> · 保密</template></span>
              <span class="ew-meter-value">{{ m.value }}<small>/100</small></span>
            </span>
          </button>
          <div
            class="ew-bar"
            :class="{ 'is-growth': m.kind === 'growth', 'is-danger': m.kind === 'pressure' && m.value >= 70 }"
            role="meter"
            :aria-label="`${m.name}（${g.label}）`"
            :aria-valuenow="m.value"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <i :style="{ width: `${m.value}%` }" />
          </div>
          <div v-if="openMetricId === m.metric_id" class="ew-form-block">
            <p class="ew-note">{{ m.rationale || '这条刻度还没有说明。' }}</p>
            <div v-if="editingMetricId === m.metric_id" class="ew-edit-box ew-form-block">
              <div class="ew-fields">
                <div class="ew-field"><label>名称<input v-model="metricDraft.name" class="ew-input" /></label></div>
                <div class="ew-field"><label>数值(0-100)<input v-model.number="metricDraft.value" type="number" min="0" max="100" class="ew-input" /></label></div>
                <div class="ew-field">
                  <label>趋势
                    <select v-model="metricDraft.trend" class="ew-select">
                      <option value="rising">上升</option>
                      <option value="stable">平稳</option>
                      <option value="falling">回落</option>
                    </select>
                  </label>
                </div>
              </div>
              <div class="ew-field"><label>说明<input v-model="metricDraft.rationale" class="ew-input" /></label></div>
              <div class="ew-row">
                <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveMetricEdit(m)">保存</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingMetricId = null">取消</button>
              </div>
            </div>
            <div v-else class="ew-row" style="margin-top:6px;">
              <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="openMetricEdit(m)">编辑</button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="emit('delete-metric', m.metric_id)">删除</button>
            </div>
          </div>
        </div>
      </div>

      <!-- 幕后世界观基线 -->
      <div class="ew-soft-box" style="margin-top:10px;">
        <div class="ew-soft-label">
          <span>
            <b>幕后世界观基线</b>
            <span v-if="commSpeed" class="ew-pill is-sky" style="margin-left:6px;">{{ COMM_SPEED_LABEL[commSpeed].split('（')[0] }}传讯</span>
          </span>
          <div class="ew-row">
            <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :aria-expanded="baselineOpen" @click="baselineOpen = !baselineOpen">
              {{ baselineOpen ? '收起' : '展开查看' }}
            </button>
            <button v-if="baselineOpen && !baselineEditing" type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="openBaselineEdit">编辑</button>
          </div>
        </div>
        <p v-if="!baselineOpen" class="ew-note">仅喂给后台推演模型以锚定时代常识与社会法则，不重复注入主 AI。</p>
        <template v-else>
          <div v-if="baselineEditing" class="ew-edit-box ew-form-block">
            <div class="ew-field">
              <label for="ew-comm-speed">世界传讯速度</label>
              <select id="ew-comm-speed" v-model="baselineDraft.comm_speed" class="ew-select">
                <option value="ancient">{{ COMM_SPEED_LABEL.ancient }}</option>
                <option value="early_modern">{{ COMM_SPEED_LABEL.early_modern }}</option>
                <option value="modern">{{ COMM_SPEED_LABEL.modern }}</option>
              </select>
            </div>
            <div class="ew-field">
              <label for="ew-world-baseline">常驻世界观底稿</label>
              <textarea id="ew-world-baseline" v-model="baselineDraft.world_baseline" class="ew-textarea" rows="4" />
            </div>
            <div class="ew-row">
              <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveBaselineEdit">保存基线</button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="baselineEditing = false">取消</button>
            </div>
          </div>
          <p v-else class="ew-prose">{{ worldBaseline?.trim() || '暂无世界观基线（点击「编辑」可手动补充）。' }}</p>
        </template>
      </div>
    </section>

    <!-- 1. 地区层级（可搜索树状目录 + 详情工作区） -->
    <template v-else-if="activeTab === 'regions'">
      <div v-if="regions.length === 0" class="ew-card">
        <p class="ew-empty">暂无地区档案。</p>
      </div>
      <div v-else class="ew-dir" :class="{ 'is-detail': regionMobileDetail }">
        <aside class="ew-dir-side" aria-label="地区层级目录">
          <div class="ew-dir-head">
            <div class="ew-search">
              <input
                v-model="regionSearch"
                type="search"
                class="ew-input"
                autocomplete="off"
                aria-label="搜索地区"
                placeholder="搜索地区、主事方或别名…"
              />
              <button
                type="button"
                class="ew-clear ew-infield"
                :class="{ 'is-on': regionSearch }"
                :tabindex="regionSearch ? 0 : -1"
                aria-label="清空搜索"
                @click="regionSearch = ''"
              >
                <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6" /></svg>
              </button>
            </div>
            <div class="ew-dir-meta">
              <span>{{ regionSearch.trim() ? `匹配 ${filteredRegionCount} / ${regions.length} 个地区` : `共 ${regions.length} 个地区` }}</span>
              <span>{{ regionGroups.length }} 主区</span>
            </div>
          </div>

          <p v-if="filteredRegionGroups.length === 0" class="ew-empty">没有匹配的地区。</p>
          <div v-else class="ew-dir-list">
            <div v-for="g in filteredRegionGroups" :key="g.root.entity_id" class="ew-dir-group">
              <button
                type="button"
                class="ew-dir-item"
                :class="{ 'is-active': activeRegion?.entity_id === g.root.entity_id }"
                :aria-current="activeRegion?.entity_id === g.root.entity_id ? 'true' : undefined"
                @click="selectRegion(g.root.entity_id)"
              >
                <div class="ew-dir-item-body">
                  <div class="ew-dir-item-top">
                    <span class="ew-dir-name">{{ g.root.name }}</span>
                    <span v-if="g.subs.length" class="ew-pill">{{ g.subs.length }}子区</span>
                    <span v-else-if="residentsOf(g.root.entity_id).length" class="ew-pill is-ok">{{ residentsOf(g.root.entity_id).length }}人</span>
                  </div>
                  <span class="ew-dir-sub">{{ visibleControllerOf(g.root) || g.root.identity_anchor || '顶层主区' }}</span>
                </div>
              </button>
              <button
                v-for="sub in g.subs"
                :key="sub.entity_id"
                type="button"
                class="ew-dir-item is-child"
                :class="{ 'is-active': activeRegion?.entity_id === sub.entity_id }"
                :aria-current="activeRegion?.entity_id === sub.entity_id ? 'true' : undefined"
                @click="selectRegion(sub.entity_id)"
              >
                <div class="ew-dir-item-body">
                  <div class="ew-dir-item-top">
                    <span class="ew-dir-name">{{ sub.name }}</span>
                    <span v-if="residentsOf(sub.entity_id).length" class="ew-pill is-ok">{{ residentsOf(sub.entity_id).length }}人</span>
                  </div>
                  <span class="ew-dir-sub">{{ visibleControllerOf(sub) || sub.identity_anchor || `属 ${g.root.name}` }}</span>
                </div>
              </button>
            </div>
          </div>
        </aside>

        <section v-if="activeRegion && activeRegionGroup" class="ew-dir-detail" :aria-label="`${activeRegion.name} 地区详情`">
          <div class="ew-dir-mobile-bar">
            <button type="button" class="ew-btn ew-btn-sm" @click="regionMobileDetail = false">
              ← 返回地区列表 ({{ regions.length }})
            </button>
            <span class="ew-pill is-ok">
              {{ activeRegion.entity_id === activeRegionGroup.root.entity_id ? '主区' : `属 ${activeRegionGroup.root.name}` }}
            </span>
          </div>

          <article class="ew-card">
            <div class="ew-slide-head">
              <h2 class="ew-slide-title">
                {{ activeRegion.name }}
                <span v-if="visibleNameOf(activeRegion.parent_id)" class="ew-pill is-ok">属 {{ visibleNameOf(activeRegion.parent_id) }}</span>
                <span v-else class="ew-pill is-sky">顶层主区</span>
              </h2>
              <div class="ew-row">
                <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="openEntityEdit(activeRegion)">编辑</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="emit('delete-entity', activeRegion.entity_id)">删除</button>
              </div>
            </div>

            <div class="ew-row" style="margin-bottom:8px;">
              <span v-if="visibleControllerOf(activeRegion)" class="ew-pill">主事：{{ visibleControllerOf(activeRegion) }}</span>
              <span v-if="activeRegion.visibility === 'secret'" class="ew-pill is-warn">隐秘</span>
              <span v-else-if="isEntityRecentlyRevealed(activeRegion, revision.floor, revision.story_day)" class="ew-pill is-accent">近期曝光</span>
            </div>

            <p v-if="activeRegion.identity_anchor" class="ew-note" style="margin-bottom:10px;">{{ activeRegion.identity_anchor }}</p>

            <div v-if="editingEntityId === activeRegion.entity_id" class="ew-edit-box ew-form-block">
              <div class="ew-fields">
                <div class="ew-field"><label>地区名<input v-model="entityDraft.name" class="ew-input" /></label></div>
                <div class="ew-field"><label>别名/绿灯词<input v-model="entityDraft.aliasesText" class="ew-input" /></label></div>
                <div class="ew-field">
                  <label>上级地区
                    <select v-model="entityDraft.parent_id" class="ew-select">
                      <option value="">顶层地区</option>
                      <option v-for="cand in editingRegionParentCandidates" :key="cand.entity_id" :value="cand.entity_id">{{ cand.name }}</option>
                    </select>
                  </label>
                </div>
                <div v-if="!controllerHidden(activeRegion)" class="ew-field"><label>主事方<input v-model="entityDraft.controller" class="ew-input" /></label></div>
                <div class="ew-field"><label>概况<input v-model="entityDraft.identity_anchor" class="ew-input" /></label></div>
                <div class="ew-field"><label>局势<input v-model="entityDraft.situation" class="ew-input" /></label></div>
                <div v-if="!immersive" class="ew-field">
                  <label>公开性
                    <select v-model="entityDraft.visibility" class="ew-select">
                      <option value="public">公开</option>
                      <option value="secret">隐秘</option>
                    </select>
                  </label>
                </div>
              </div>
              <div class="ew-row">
                <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveEntityEdit(activeRegion)">保存</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingEntityId = null">取消</button>
              </div>
            </div>

            <div class="ew-kv-list" style="margin-bottom:10px;">
              <div v-if="activeRegion.appearance" class="ew-kv-row"><span class="ew-kv-k">风貌</span><span class="ew-kv-v">{{ activeRegion.appearance }}</span></div>
              <div v-if="activeRegion.background" class="ew-kv-row"><span class="ew-kv-k">渊源</span><span class="ew-kv-v">{{ activeRegion.background }}</span></div>
              <div v-if="activeRegion.situation" class="ew-kv-row"><span class="ew-kv-k">局势</span><span class="ew-kv-v">{{ activeRegion.situation }}</span></div>
              <div v-if="reputationOf(activeRegion.entity_id)" class="ew-kv-row">
                <span class="ew-kv-k">对你的风评</span>
                <span class="ew-kv-v">
                  <span class="ew-pill is-accent">
                    {{ reputationOf(activeRegion.entity_id) }}
                    <button type="button" class="ew-pill-x" :disabled="busy" aria-label="清除风评" @click="emit('delete-relation', activeRegion.entity_id, 'PLAYER')">×</button>
                  </span>
                </span>
              </div>
              <div v-if="activeRegion.external_relations" class="ew-kv-row"><span class="ew-kv-k">外部关系</span><span class="ew-kv-v">{{ activeRegion.external_relations }}</span></div>
            </div>

            <div v-if="residentsOf(activeRegion.entity_id).length > 0" class="ew-row" style="margin-bottom:8px;">
              <span class="ew-muted">驻留 ({{ residentsOf(activeRegion.entity_id).length }})：</span>
              <button
                v-for="npc in (showAllResidents ? residentsOf(activeRegion.entity_id) : residentsOf(activeRegion.entity_id).slice(0, 12))"
                :key="npc.entity_id"
                type="button"
                class="ew-pill ew-pill-btn is-ok"
                @click="emit('go-character', npc.entity_id)"
              >
                {{ npc.name }} →
              </button>
              <button
                v-if="residentsOf(activeRegion.entity_id).length > 12"
                type="button"
                class="ew-pill ew-pill-btn"
                @click="showAllResidents = !showAllResidents"
              >
                {{ showAllResidents ? '收起' : `其余 ${residentsOf(activeRegion.entity_id).length - 12} 人` }}
              </button>
            </div>
            <div v-if="adjacentRegionsOf(activeRegion).length > 0" class="ew-row">
              <span class="ew-muted">相邻跳转：</span>
              <button
                v-for="adj in adjacentRegionsOf(activeRegion)"
                :key="adj.entity_id"
                type="button"
                class="ew-pill ew-pill-btn is-sky"
                @click="selectRegion(adj.entity_id)"
              >
                {{ adj.name }}
              </button>
            </div>
          </article>
        </section>
      </div>
    </template>

    <!-- 2. 组织势力（可搜索名录 + 详情工作区） -->
    <template v-else-if="activeTab === 'factions'">
      <div v-if="factions.length === 0" class="ew-card">
        <p class="ew-empty">暂无组织档案。</p>
      </div>
      <div v-else class="ew-dir" :class="{ 'is-detail': factionMobileDetail }">
        <aside class="ew-dir-side" aria-label="组织势力目录">
          <div class="ew-dir-head">
            <div class="ew-search">
              <input
                v-model="factionSearch"
                type="search"
                class="ew-input"
                autocomplete="off"
                aria-label="搜索组织"
                placeholder="搜索组织、首领、驻地或别名…"
              />
              <button
                type="button"
                class="ew-clear ew-infield"
                :class="{ 'is-on': factionSearch }"
                :tabindex="factionSearch ? 0 : -1"
                aria-label="清空搜索"
                @click="factionSearch = ''"
              >
                <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6" /></svg>
              </button>
            </div>
            <div class="ew-dir-meta">
              <span>{{ factionSearch.trim() ? `匹配 ${filteredFactions.length} / ${factions.length} 个组织` : `共 ${factions.length} 个组织` }}</span>
              <span>点击查看档案</span>
            </div>
          </div>

          <p v-if="filteredFactions.length === 0" class="ew-empty">没有匹配的组织。</p>
          <div v-else class="ew-dir-list">
            <button
              v-for="f in filteredFactions"
              :key="f.entity_id"
              type="button"
              class="ew-dir-item"
              :class="{ 'is-active': activeFaction?.entity_id === f.entity_id }"
              :aria-current="activeFaction?.entity_id === f.entity_id ? 'true' : undefined"
              @click="selectFaction(f.entity_id)"
            >
              <div class="ew-dir-item-body">
                <div class="ew-dir-item-top">
                  <span class="ew-dir-name">{{ f.name }}</span>
                  <span v-if="f.status === 'deceased'" class="ew-pill is-warn">已消亡</span>
                  <span v-else-if="f.state.mood_state" class="ew-pill is-ok">{{ f.state.mood_state }}</span>
                  <span v-else-if="f.visibility === 'secret'" class="ew-pill is-warn">保密</span>
                </div>
                <span class="ew-dir-sub">{{ factionSubOf(f) }}</span>
              </div>
            </button>
          </div>
        </aside>

        <section v-if="activeFaction" class="ew-dir-detail" :aria-label="`${activeFaction.name} 组织详情`">
          <div class="ew-dir-mobile-bar">
            <button type="button" class="ew-btn ew-btn-sm" @click="factionMobileDetail = false">
              ← 返回组织列表 ({{ factions.length }})
            </button>
            <span v-if="activeFaction.status === 'deceased'" class="ew-pill is-warn">已消亡</span>
            <span v-else-if="activeFaction.state.mood_state" class="ew-pill is-ok">{{ activeFaction.state.mood_state }}</span>
          </div>

          <article class="ew-card">
            <div class="ew-slide-head">
              <h2 class="ew-slide-title">
                {{ activeFaction.name }}
                <span v-if="activeFaction.status === 'deceased'" class="ew-pill is-warn">已消亡</span>
                <span v-else-if="activeFaction.state.mood_state" class="ew-pill is-ok">{{ activeFaction.state.mood_state }}</span>
              </h2>
              <div class="ew-row">
                <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="openEntityEdit(activeFaction)">编辑</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="emit('delete-entity', activeFaction.entity_id)">删除</button>
              </div>
            </div>

            <div v-if="activeFaction.status === 'deceased'" class="ew-kv-list">
              <div class="ew-kv-row"><span class="ew-kv-k">消亡时间</span><span class="ew-kv-v">{{ activeFaction.deceased_at || '未知' }}</span></div>
              <div class="ew-kv-row"><span class="ew-kv-k">消亡原因</span><span class="ew-kv-v">{{ activeFaction.deceased_reason || '未记录' }}</span></div>
              <p class="ew-muted">以下为消亡前的档案。</p>
            </div>
            <div class="ew-row" style="margin-bottom:8px;">
              <span v-if="visibleNameOf(activeFaction.parent_id)" class="ew-pill">隶属 {{ visibleNameOf(activeFaction.parent_id) }}</span>
              <span v-else-if="visibleNameOf(activeFaction.state.location_region_id)" class="ew-pill">驻 {{ visibleNameOf(activeFaction.state.location_region_id) }}</span>
              <span v-if="activeFaction.leader_name" class="ew-pill is-accent">首领：{{ activeFaction.leader_name }}</span>
              <span v-if="activeFaction.visibility === 'secret'" class="ew-pill is-warn">保密</span>
            </div>

            <p v-if="activeFaction.identity_anchor" class="ew-note" style="margin-bottom:10px;">{{ activeFaction.identity_anchor }}</p>

            <div v-if="editingEntityId === activeFaction.entity_id" class="ew-edit-box ew-form-block">
              <div class="ew-fields">
                <div class="ew-field"><label>组织名<input v-model="entityDraft.name" class="ew-input" /></label></div>
                <div class="ew-field"><label>别名/绿灯词<input v-model="entityDraft.aliasesText" class="ew-input" /></label></div>
                <div v-if="!hiddenText(factionSource?.leader_name)" class="ew-field"><label>负责人<input v-model="entityDraft.leader_name" class="ew-input" /></label></div>
                <div v-if="!hiddenText(factionSource?.identity_anchor)" class="ew-field"><label>定位<input v-model="entityDraft.identity_anchor" class="ew-input" /></label></div>
                <div v-if="!hiddenText(factionSource?.faction_goal)" class="ew-field"><label>诉求<input v-model="entityDraft.faction_goal" class="ew-input" /></label></div>
                <div v-if="!hiddenActivity(factionSource)" class="ew-field"><label>近期动向<input v-model="entityDraft.doing" class="ew-input" /></label></div>
                <div v-if="!immersive" class="ew-field"><label>底线<input v-model="entityDraft.doctrine" class="ew-input" /></label></div>
                <div v-if="!immersive" class="ew-field"><label>筹码<input v-model="entityDraft.leverage" class="ew-input" /></label></div>
                <div v-if="!immersive" class="ew-field">
                  <label>公开性
                    <select v-model="entityDraft.visibility" class="ew-select">
                      <option value="public">公开</option>
                      <option value="secret">保密</option>
                    </select>
                  </label>
                </div>
              </div>
              <div class="ew-row">
                <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveEntityEdit(activeFaction)">保存</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingEntityId = null">取消</button>
              </div>
            </div>

            <div class="ew-kv-list">
              <div v-if="activeFaction.appearance" class="ew-kv-row"><span class="ew-kv-k">风格标识</span><span class="ew-kv-v">{{ activeFaction.appearance }}</span></div>
              <div v-if="activeFaction.background" class="ew-kv-row"><span class="ew-kv-k">渊源</span><span class="ew-kv-v">{{ activeFaction.background }}</span></div>
              <div v-if="activeFaction.faction_goal" class="ew-kv-row"><span class="ew-kv-k">诉求</span><span class="ew-kv-v">{{ activeFaction.faction_goal }}</span></div>
              <div v-if="activeFaction.state.doing" class="ew-kv-row"><span class="ew-kv-k">动向</span><span class="ew-kv-v">{{ activeFaction.state.doing }}</span></div>
              <div v-if="activeFaction.territory" class="ew-kv-row"><span class="ew-kv-k">范围</span><span class="ew-kv-v">{{ activeFaction.territory }}</span></div>
              <div v-if="reputationOf(activeFaction.entity_id)" class="ew-kv-row">
                <span class="ew-kv-k">对你的风评</span>
                <span class="ew-kv-v">
                  <span class="ew-pill is-accent">
                    {{ reputationOf(activeFaction.entity_id) }}
                    <button type="button" class="ew-pill-x" :disabled="busy" aria-label="清除风评" @click="emit('delete-relation', activeFaction.entity_id, 'PLAYER')">×</button>
                  </span>
                </span>
              </div>
              <div v-if="activeFaction.external_relations" class="ew-kv-row"><span class="ew-kv-k">对外关系</span><span class="ew-kv-v">{{ activeFaction.external_relations }}</span></div>
              <div v-if="!immersive && activeFaction.doctrine" class="ew-kv-row"><span class="ew-kv-k">底线</span><span class="ew-kv-v">{{ activeFaction.doctrine }}</span></div>
              <div v-if="!immersive && activeFaction.leverage" class="ew-kv-row"><span class="ew-kv-k">筹码</span><span class="ew-kv-v">{{ activeFaction.leverage }}</span></div>
            </div>
            <div v-if="latestDecision" class="ew-soft-box">
              <div class="ew-soft-label"><b>最近决策</b><span>{{ latestDecision.record.story_time }}</span></div>
              <div class="ew-kv-row"><span class="ew-kv-k">签署人</span><span class="ew-kv-v">{{ latestDecision.signer }}</span></div>
              <div class="ew-kv-row"><span class="ew-kv-k">决策依据</span><span class="ew-kv-v">{{ latestDecision.evidence }}</span></div>
            </div>
          </article>
        </section>
      </div>
    </template>

    <!-- 3. 传闻与未解线索 -->
    <section v-else-if="activeTab === 'rumors'" class="ew-card">
      <div class="ew-slide-head">
        <h2 class="ew-slide-title">传闻与未解线索</h2>
        <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="openClueEdit()">+ 线索</button>
      </div>

      <div v-if="editingClueId" class="ew-edit-box ew-form-block">
        <div class="ew-fields">
          <div class="ew-field"><label>标题<input v-model="clueDraft.title" class="ew-input" /></label></div>
          <div class="ew-field">
            <label>类型
              <select v-model="clueDraft.kind" class="ew-select">
                <option value="clue">线索</option>
                <option value="info_gap">信息差</option>
                <option value="foreshadow">伏笔</option>
              </select>
            </label>
          </div>
        </div>
        <div class="ew-field"><label>核心问题<input v-model="clueDraft.question" class="ew-input" /></label></div>
        <div class="ew-fields">
          <div class="ew-field"><label>知情者<input v-model="clueDraft.knowersText" class="ew-input" /></label></div>
          <div class="ew-field"><label>未知/误解者<input v-model="clueDraft.misinformedText" class="ew-input" /></label></div>
          <div class="ew-field"><label>待推进<input v-model="clueDraft.next_step" class="ew-input" /></label></div>
        </div>
        <div class="ew-field"><label>已确认事实<input v-model="clueDraft.confirmedText" class="ew-input" /></label></div>
        <div class="ew-row">
          <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveClueEdit">保存线索</button>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingClueId = null">取消</button>
        </div>
      </div>

      <div class="ew-soft-label" style="margin:2px 2px 6px;"><span>传闻流转 ({{ rumors.length }})</span><span>本地可达</span></div>
      <p v-if="rumorGroups.length === 0" class="ew-note" style="margin-bottom:10px;">暂无可见传闻。</p>
      <template v-for="g in rumorGroups" :key="g.status">
        <div v-for="rm in g.items" :key="rm.rumor_id" class="ew-soft-box">
          <div v-if="editingRumorId === rm.rumor_id" class="ew-edit-box">
            <div class="ew-field"><label>流传文本<input v-model="rumorDraft.mutated_text" class="ew-input" /></label></div>
            <div v-if="!immersive" class="ew-field"><label>真相内核<input v-model="rumorDraft.core_fact" class="ew-input" /></label></div>
            <div class="ew-row">
              <select v-model="rumorDraft.status" class="ew-select ew-narrow" aria-label="传闻状态">
                <option value="latent">未传开</option>
                <option value="ripe">正在流传</option>
                <option value="adopted">已采信</option>
                <option value="dead">已平息</option>
              </select>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveRumorEdit(rm)">保存</button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingRumorId = null">取消</button>
            </div>
          </div>
          <template v-else>
            <div class="ew-soft-label">
              <span class="ew-pill is-ok">{{ g.label }}</span>
              <div class="ew-row">
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="openRumorEdit(rm)">编辑</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="emit('delete-rumor', rm.rumor_id)">删除</button>
              </div>
            </div>
            <p style="margin:0; font-size:12.5px;">{{ rm.mutated_text }}</p>
            <p v-if="!immersive && rm.core_fact !== rm.mutated_text" class="ew-note" style="margin-top:4px;">真相内核：{{ rm.core_fact }}</p>
          </template>
        </div>
      </template>

      <div class="ew-soft-label" style="margin:12px 2px 6px;"><span>未解线索与信息差 ({{ clueGroups.length }})</span><span>追查中</span></div>
      <p v-if="!clueGroups.length" class="ew-empty">暂无未解线索，点右上角「+ 线索」可记录。</p>
      <div v-for="group in clueGroups" :key="group[0].clue_id" class="ew-soft-box ew-stack" :class="{ 'is-secret': group[0].visibility === 'secret' }">
        <b>{{ group[0].title }}</b>
        <section v-for="c in group" :key="c.clue_id" :aria-label="c.visibility === 'secret' ? '幕后保密' : '主角已知'">
          <div class="ew-soft-label">
            <div class="ew-row">
              <span class="ew-pill" :class="c.visibility === 'secret' ? 'is-bad' : 'is-accent'">{{ CLUE_KIND_LABEL[c.kind] }}</span>
              <span v-if="c.visibility === 'secret'" class="ew-pill is-warn">幕后保密</span>
              <span v-else-if="group.length > 1" class="ew-pill is-ok">主角已知</span>
            </div>
            <div class="ew-row">
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="openClueEdit(c)">编辑</button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="emit('remove-clue', c.clue_id)">移除</button>
            </div>
          </div>
          <p style="margin:0 0 6px; font-size:12.5px;">{{ c.question }}</p>
          <div v-if="c.knowers.length || c.misinformed.length || c.confirmed_facts.length || c.next_step" class="ew-kv-list">
            <div v-if="c.knowers.length" class="ew-kv-row"><span class="ew-kv-k">知情者</span><span class="ew-kv-v">{{ c.knowers.join('、') }}</span></div>
            <div v-if="c.misinformed.length" class="ew-kv-row"><span class="ew-kv-k">未知/误解</span><span class="ew-kv-v">{{ c.misinformed.join('、') }}</span></div>
            <div v-if="c.confirmed_facts.length" class="ew-kv-row"><span class="ew-kv-k">已确认</span><span class="ew-kv-v">{{ c.confirmed_facts.join('；') }}</span></div>
            <div v-if="c.next_step" class="ew-kv-row"><span class="ew-kv-k">待推进</span><span class="ew-kv-v">{{ c.next_step }}</span></div>
          </div>
        </section>
      </div>
    </section>

    <!-- 约定、日程与世界暗线 -->
    <section v-else class="ew-card">
      <div class="ew-slide-head">
        <h2 class="ew-slide-title">约定、日程与世界暗线 <span class="ew-pill">{{ worldThreads.length }}</span></h2>
        <span v-if="worldThreads.some((t) => t.clock_steps)" class="ew-pill is-bad">点时钟可调格</span>
      </div>

      <p v-if="worldThreads.length === 0" class="ew-empty">暂无约定、日程或世界暗线。</p>
      <div v-for="t in worldThreads" :key="t.thread_id" class="ew-soft-box" :class="{ 'is-secret': t.visibility === 'secret' }">
        <form v-if="editingThreadId === t.thread_id" class="ew-edit-box" @submit.prevent="saveThreadEdit(t)">
          <div class="ew-fields">
            <div class="ew-field"><label>标题<input v-model="threadDraft.title" class="ew-input" /></label></div>
            <div class="ew-field">
              <label>状态
                <select v-model="threadDraft.status" class="ew-select">
                  <option value="active">进行中</option>
                  <option v-if="t.kind !== 'promise'" value="incubating">酝酿中</option>
                  <option v-if="t.kind !== 'promise'" value="converging">将至</option>
                  <option value="completed">已了结</option>
                  <option value="missed">已错过</option>
                  <option value="cancelled">已作废</option>
                </select>
              </label>
            </div>
            <div class="ew-field"><label>期限原话<input v-model="threadDraft.due_label" class="ew-input" /></label></div>
          </div>
          <template v-if="t.kind === 'promise'">
            <div class="ew-fields">
              <div v-if="calendar" class="ew-field">
                <label>截止日期<input v-model="threadDraft.day" type="date" class="ew-input" /></label>
              </div>
              <div v-else class="ew-field">
                <label>截止剧情日（第几天）<input v-model="threadDraft.day" type="number" min="0" step="1" class="ew-input" /></label>
              </div>
              <div class="ew-field">
                <label>截止时间（选填）<input v-model="threadDraft.clock" type="time" class="ew-input" :disabled="deadlineDay === null" /></label>
              </div>
              <button type="button" class="ew-btn ew-btn-sm" :disabled="threadDraft.day === ''" @click="clearDeadline">清除日期和时间</button>
            </div>
            <p class="ew-note">只按填写的日期和时间判断是否错过。日期留空时仅保留原话。</p>
          </template>
          <div class="ew-field"><label>内容<input v-model="threadDraft.content" class="ew-input" /></label></div>
          <div class="ew-field"><label>进展或结果（选填）<input v-model="threadDraft.result" class="ew-input" /></label></div>
          <div class="ew-row">
            <button type="submit" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy || (threadDraft.day !== '' && deadlineDay === null)">保存</button>
            <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingThreadId = null">取消</button>
          </div>
        </form>
        <template v-else>
          <div class="ew-row" style="margin-bottom:6px;">
            <span class="ew-pill" :class="t.visibility === 'secret' ? 'is-bad' : 'is-sky'">{{ THREAD_KIND_LABEL[t.kind] }}</span>
            <span class="ew-pill" :class="threadClass(t.status)">{{ THREAD_STATUS_LABEL[t.status] }}</span>
            <button
              v-if="t.clock_steps"
              type="button"
              class="ew-pill ew-pill-btn"
              title="点此推进时钟"
              :disabled="!canAdvanceClock(t)"
              @click="advanceClock(t)"
            >
              <span class="ew-dot-clock">
                时钟
                <i
                  v-for="k in t.clock_steps"
                  :key="k"
                  :class="{ on: k <= (t.clock_progress ?? 0), urgent: (t.clock_progress ?? 0) >= t.clock_steps - 1 }"
                />
                {{ t.clock_progress ?? 0 }}/{{ t.clock_steps }}
              </span>
            </button>
            <span v-if="t.kind === 'promise' && (t.due_label || t.due_day !== null)" class="ew-note">{{ formatPromiseTime(t) }}</span>
            <span v-else-if="t.due_label" class="ew-pill is-accent">限 {{ t.due_label }}</span>
          </div>
          <div class="ew-row" style="justify-content:space-between; margin-bottom:4px;">
            <b>{{ t.title }}</b>
            <div class="ew-row">
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="openThreadEdit(t)">编辑</button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="emit('delete-thread', t.thread_id)">删除</button>
            </div>
          </div>
          <p class="ew-note">{{ t.content }}</p>
          <p v-if="t.result" class="ew-note" style="margin-top:4px;">{{ t.kind === 'promise' && t.status === 'active' ? '当前进展' : '结果' }} · {{ t.result }}</p>
        </template>
      </div>
    </section>
  </div>
</template>
