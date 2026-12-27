<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  isEntityRecentlyRevealed,
  type ClueRecord,
  type CommSpeed,
  type EntityRecord,
  type Revision,
  type RumorRecord,
  type RumorStatus,
  type ThreadRecord,
  type WorldMetric,
} from '@/storage/schema';
import { buildSecretNameFilter, collectReachablePublicRumors } from '@/projection/worldbook';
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
}>();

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

// 切聊时自动退出全部行内编辑态，防止把旧聊天的世界观基线或草稿串写到新聊天
watch(
  () => props.revision?.chat_id,
  () => {
    baselineEditing.value = false;
    baselineOpen.value = false;
    editingEntityId.value = null;
    editingMetricId.value = null;
    editingRumorId.value = null;
    editingClueId.value = null;
    editingThreadId.value = null;
  },
);

const reputationByEntityId = computed(() => {
  const map = new Map<string, string>();
  for (const r of props.revision?.snapshot.relations ?? []) {
    if (r.to_id !== 'PLAYER') continue;
    if (props.immersive && r.visibility === 'secret') continue;
    if (map.has(r.from_id)) continue;
    const text = [r.relation_type?.trim(), r.summary?.trim()].filter(Boolean).join('·');
    if (text) map.set(r.from_id, text);
  }
  return map;
});

function reputationOf(entityId: string): string {
  return reputationByEntityId.value.get(entityId) ?? '';
}

const editingEntityId = ref<string | null>(null);
const entityDraft = ref({
  name: '',
  aliasesText: '',
  identity_anchor: '',
  controller: '',
  situation: '',
  leader_name: '',
  faction_goal: '',
  doing: '',
  doctrine: '',
  leverage: '',
  parent_id: '',
  visibility: 'public' as 'public' | 'secret',
});

function openEntityEdit(e: EntityRecord): void {
  editingEntityId.value = e.entity_id;
  entityDraft.value = {
    name: e.name,
    aliasesText: e.aliases.join('、'),
    identity_anchor: e.identity_anchor || '',
    controller: e.controller || '',
    situation: e.situation || '',
    leader_name: e.leader_name || '',
    faction_goal: e.faction_goal || '',
    doing: e.state.doing || '',
    doctrine: e.doctrine || '',
    leverage: e.leverage || '',
    parent_id: e.parent_id || '',
    visibility: e.visibility ?? 'public',
  };
}

function saveEntityEdit(e: EntityRecord): void {
  const name = entityDraft.value.name.trim() || e.name;
  const aliases = entityDraft.value.aliasesText
    .split(/[,，、;；]/)
    .map((s) => s.trim())
    .filter((s) => s && s !== name);
  const patch: Partial<
    Omit<EntityRecord, 'entity_id' | 'kind' | 'state'> & { state?: Partial<EntityRecord['state']> }
  > = {
    name,
    aliases,
    identity_anchor: entityDraft.value.identity_anchor.trim(),
    parent_id: entityDraft.value.parent_id || null,
    ...(!props.immersive ? { visibility: entityDraft.value.visibility } : {}),
  };
  if (e.kind === 'region') {
    patch.controller = entityDraft.value.controller.trim() || undefined;
    patch.situation = entityDraft.value.situation.trim() || undefined;
  } else if (e.kind === 'faction') {
    patch.leader_name = entityDraft.value.leader_name.trim() || undefined;
    patch.faction_goal = entityDraft.value.faction_goal.trim() || undefined;
    patch.state = { doing: entityDraft.value.doing.trim() };
    if (!props.immersive) {
      patch.doctrine = entityDraft.value.doctrine.trim() || undefined;
      patch.leverage = entityDraft.value.leverage.trim() || undefined;
    }
  }
  emit('update-entity', e.entity_id, patch);
  editingEntityId.value = null;
}

const editingMetricId = ref<string | null>(null);
const metricDraft = ref<{ name: string; value: number; trend: WorldMetric['trend']; rationale: string }>({
  name: '',
  value: 50,
  trend: 'stable',
  rationale: '',
});

function openMetricEdit(m: WorldMetric): void {
  editingMetricId.value = m.metric_id;
  metricDraft.value = { name: m.name, value: m.value, trend: m.trend, rationale: m.rationale };
}

function saveMetricEdit(m: WorldMetric): void {
  const rawVal = metricDraft.value.value;
  const parsedVal =
    typeof rawVal === 'number' && Number.isFinite(rawVal)
      ? rawVal
      : String(rawVal).trim() !== '' && Number.isFinite(Number(rawVal))
        ? Number(rawVal)
        : m.value;
  emit('update-metric', m.metric_id, {
    name: metricDraft.value.name.trim() || m.name,
    value: Math.max(0, Math.min(100, Math.round(parsedVal))),
    trend: metricDraft.value.trend,
    rationale: metricDraft.value.rationale.trim(),
  });
  editingMetricId.value = null;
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

const editingRumorId = ref<string | null>(null);
const rumorDraft = ref<{ mutated_text: string; core_fact: string; status: RumorStatus }>({
  mutated_text: '',
  core_fact: '',
  status: 'ripe',
});

function openRumorEdit(rm: RumorRecord): void {
  editingRumorId.value = rm.rumor_id;
  rumorDraft.value = {
    mutated_text: rm.mutated_text,
    core_fact: rm.core_fact,
    status: rm.status,
  };
}

function saveRumorEdit(rm: RumorRecord): void {
  const patch: Partial<RumorRecord> = {
    mutated_text: rumorDraft.value.mutated_text.trim() || rm.mutated_text,
    status: rumorDraft.value.status,
  };
  if (!props.immersive) {
    patch.core_fact = rumorDraft.value.core_fact.trim() || rm.core_fact;
  }
  emit('update-rumor', rm.rumor_id, patch);
  editingRumorId.value = null;
}

const editingClueId = ref<string | null>(null);
const clueDraft = ref<{
  clue_id?: string;
  title: string;
  kind: ClueRecord['kind'];
  question: string;
  knowersText: string;
  misinformedText: string;
  confirmedText: string;
  next_step: string;
}>({
  title: '',
  kind: 'clue',
  question: '',
  knowersText: '',
  misinformedText: '',
  confirmedText: '',
  next_step: '',
});

function openClueEdit(c?: ClueRecord): void {
  editingClueId.value = c ? c.clue_id : '__new__';
  clueDraft.value = {
    clue_id: c?.clue_id,
    title: c?.title ?? '',
    kind: c?.kind ?? 'clue',
    question: c?.question ?? '',
    knowersText: (c?.knowers ?? []).join('、'),
    misinformedText: (c?.misinformed ?? []).join('、'),
    confirmedText: (c?.confirmed_facts ?? []).join('；'),
    next_step: c?.next_step ?? '',
  };
}

function saveClueEdit(): void {
  if (!clueDraft.value.title.trim() || !clueDraft.value.question.trim()) return;
  const splitList = (s: string) =>
    s
      .split(/[,，、;；]/)
      .map((x) => x.trim())
      .filter(Boolean);
  emit('upsert-clue', {
    clue_id: clueDraft.value.clue_id,
    title: clueDraft.value.title.trim(),
    kind: clueDraft.value.kind,
    question: clueDraft.value.question.trim(),
    knowers: splitList(clueDraft.value.knowersText),
    misinformed: splitList(clueDraft.value.misinformedText),
    confirmed_facts: clueDraft.value.confirmedText
      .split(/[;；\n]/)
      .map((x) => x.trim())
      .filter(Boolean),
    next_step: clueDraft.value.next_step.trim() || undefined,
  });
  editingClueId.value = null;
}

const editingThreadId = ref<string | null>(null);
const threadDraft = ref<{
  title: string;
  content: string;
  status: ThreadRecord['status'];
  due_label: string;
  result: string;
}>({
  title: '',
  content: '',
  status: 'active',
  due_label: '',
  result: '',
});

function openThreadEdit(t: ThreadRecord): void {
  editingThreadId.value = t.thread_id;
  threadDraft.value = {
    title: t.title,
    content: t.content,
    status: t.status,
    due_label: t.due_label ?? '',
    result: t.result ?? '',
  };
}

function saveThreadEdit(t: ThreadRecord): void {
  emit('update-thread', t.thread_id, {
    title: threadDraft.value.title.trim() || t.title,
    content: threadDraft.value.content.trim() || t.content,
    status: threadDraft.value.status,
    due_label: threadDraft.value.due_label.trim() || undefined,
    result: threadDraft.value.result.trim() || undefined,
  });
  editingThreadId.value = null;
}

interface TreeRow {
  entity: EntityRecord;
  depth: number;
  parentId: string | null;
  parentName: string;
  regionName: string;
  childCount: number;
}

const allEntities = computed(() => props.revision?.snapshot.entities ?? []);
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

function buildHierarchyRows(items: EntityRecord[]): TreeRow[] {
  const inSet = new Set(items.map((e) => e.entity_id));
  const childrenMap = new Map<string, EntityRecord[]>();
  const roots: EntityRecord[] = [];
  for (const item of items) {
    if (item.parent_id && inSet.has(item.parent_id)) {
      const list = childrenMap.get(item.parent_id) ?? [];
      list.push(item);
      childrenMap.set(item.parent_id, list);
    } else {
      roots.push(item);
    }
  }
  const rows: TreeRow[] = [];
  const visited = new Set<string>();
  const walk = (node: EntityRecord, depth: number) => {
    if (visited.has(node.entity_id)) return;
    visited.add(node.entity_id);
    const kids = childrenMap.get(node.entity_id) ?? [];
    rows.push({
      entity: node,
      depth: Math.min(depth, 3),
      parentId: node.parent_id && inSet.has(node.parent_id) ? node.parent_id : null,
      parentName: visibleNameOf(node.parent_id),
      regionName: visibleNameOf(node.state.location_region_id),
      childCount: kids.length,
    });
    for (const k of kids) walk(k, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  for (const item of items) {
    if (!visited.has(item.entity_id)) walk(item, 0);
  }
  return rows;
}

const regions = computed(() =>
  allEntities.value.filter(
    (e) =>
      e.kind === 'region' &&
      e.status !== 'archived' &&
      (!props.immersive || e.visibility !== 'secret'),
  ),
);
const regionRows = computed(() => buildHierarchyRows(regions.value));

const factions = computed(() =>
  allEntities.value.filter(
    (e) =>
      e.kind === 'faction' &&
      e.status !== 'archived' &&
      (!props.immersive || e.visibility !== 'secret'),
  ),
);
const factionRows = computed(() => buildHierarchyRows(factions.value));

// ── 树：默认全收起，只看名字与关键标签；点开才看详情与下级 ──────
const openRegions = ref<Set<string>>(new Set());
const openFactions = ref<Set<string>>(new Set());

function toggled(set: Set<string>, id: string): Set<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function expandableIds(rows: TreeRow[]): Set<string> {
  return new Set(rows.map((r) => r.entity.entity_id));
}

/** 收起的节点连同它的后代一起隐藏（行是深度优先排的，父节点一定在子节点前面） */
function visibleRows(rows: TreeRow[], open: Set<string>): TreeRow[] {
  const out: TreeRow[] = [];
  const hidden = new Set<string>();
  for (const row of rows) {
    const id = row.entity.entity_id;
    if (row.parentId && hidden.has(row.parentId)) {
      hidden.add(id);
      continue;
    }
    out.push(row);
    if (!open.has(id)) hidden.add(id);
  }
  return out;
}

const visibleRegionRows = computed(() => visibleRows(regionRows.value, openRegions.value));
const visibleFactionRows = computed(() => visibleRows(factionRows.value, openFactions.value));

// ── 局势刻度：按压力 / 积累分组，组内从高到低；说明点开才看 ────────
const metrics = computed(() =>
  (props.revision?.snapshot.metrics ?? []).filter(
    (m) => !props.immersive || m.visibility === 'public',
  ),
);

const metricGroups = computed(() => {
  const order: Array<WorldMetric['kind']> = ['pressure', 'growth'];
  return order
    .map((kind) => ({
      kind,
      label: METRIC_KIND_LABEL[kind],
      items: metrics.value
        .filter((m) => m.kind === kind)
        .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'zh-Hans-CN')),
    }))
    .filter((g) => g.items.length > 0);
});

const openMetricId = ref<string | null>(null);
const METRIC_PREVIEW = 3;
const showAllMetrics = ref(false);
const hasMoreMetrics = computed(() =>
  metricGroups.value.some((g) => g.items.length > METRIC_PREVIEW),
);

function visibleMetrics(items: WorldMetric[]): WorldMetric[] {
  return showAllMetrics.value ? items : items.slice(0, METRIC_PREVIEW);
}

// ── 传闻：按状态分组，正在流传的排最前（沉浸模式直接复用 worldbook.ts 同一可达与传播时滞函数） ──
const rumors = computed(() => {
  if (!props.revision) return [];
  if (!props.immersive) return props.revision.snapshot.rumors ?? [];
  return collectReachablePublicRumors(props.revision, props.commSpeed).reachable.map((x) => x.rumor);
});

const isSafePublicText = computed(() => buildSecretNameFilter(allEntities.value));
function visibleControllerOf(e: EntityRecord): string {
  if (!e.controller) return '';
  if (props.immersive && ((e.ruler_faction_id && hiddenEntityIds.value.has(e.ruler_faction_id)) || !isSafePublicText.value(e.controller))) return '';
  return e.controller;
}

const RUMOR_ORDER: RumorStatus[] = ['ripe', 'adopted', 'latent', 'dead'];

const rumorGroups = computed(() =>
  RUMOR_ORDER.map((status) => ({
    status,
    label: RUMOR_STATUS_LABEL[status],
    items: rumors.value.filter((r) => r.status === status),
  })).filter((g) => g.items.length > 0),
);

const worldThreads = computed(() =>
  (props.revision?.snapshot.threads ?? []).filter(
    (t) =>
      (t.kind === 'world_plot' || t.kind === 'schedule') &&
      (!props.immersive || t.visibility === 'public'),
  ),
);

const clues = computed(() => {
  const list = (props.revision?.snapshot.clues ?? []).filter((c) => !props.immersive || c.visibility !== 'secret');
  if (!props.immersive) return list;
  const safe = isSafePublicText.value;
  return list.map((c) => ({ ...c, knowers: c.knowers.filter(safe), misinformed: c.misinformed.filter(safe) }));
});

const editingRegionParentCandidates = computed(() => {
  const curId = editingEntityId.value;
  if (!curId) return [];
  const blocked = regionDescendants(curId);
  return regions.value.filter((r) => !blocked.has(r.entity_id));
});

const adjacentLabelsByRegionId = computed(() => {
  const map = new Map<string, string>();
  for (const r of regions.value) {
    const ids = r.adjacent_region_ids ?? [];
    if (!ids.length) continue;
    const text = ids
      .filter((id) => !hiddenEntityIds.value.has(id))
      .map((id) => nameById.value.get(id) ?? id)
      .filter(Boolean)
      .join('、');
    if (text) map.set(r.entity_id, text);
  }
  return map;
});

function adjacentLabels(r: EntityRecord): string {
  return adjacentLabelsByRegionId.value.get(r.entity_id) ?? '';
}

function threadClass(status: string): string {
  if (status === 'missed') return 'is-bad';
  if (status === 'converging') return 'is-warn';
  return '';
}

function clockDots(progress: number | undefined, steps: number): string {
  const filled = Math.max(0, Math.min(steps, progress ?? 0));
  return `${'●'.repeat(filled)}${'○'.repeat(steps - filled)} ${filled}/${steps}`;
}
</script>

<template>
  <div class="ew-page">
    <header class="ew-head">
      <div>
        <h1>世界</h1>
        <p class="ew-sub">地区层级、组织博弈、局势刻度与正在流传的话。默认只看骨架，点开才看细节。</p>
      </div>
    </header>

    <p v-if="!revision" class="ew-empty">尚未运行幕后推演。完成一轮推演后，这里会出现地区与局势。</p>

    <template v-else>
      <section v-if="metrics.length > 0" class="ew-card">
        <div class="ew-head-row">
          <h2 class="ew-h">宏观局势刻度<span class="ew-count">{{ metrics.length }}</span></h2>
          <button
            v-if="hasMoreMetrics"
            type="button"
            class="ew-btn ew-btn-sm ew-btn-ghost"
            @click="showAllMetrics = !showAllMetrics"
          >
            {{ showAllMetrics ? '只看重点' : `查看全部 ${metrics.length} 条` }}
          </button>
        </div>
        <div v-for="g in metricGroups" :key="g.kind" class="ew-metric-group">
          <h3 class="ew-block-title">{{ g.label }}<span class="ew-count">{{ g.items.length }}</span></h3>
          <div class="ew-meters">
            <div v-for="m in visibleMetrics(g.items)" :key="m.metric_id" class="ew-meter">
              <button
                type="button"
                class="ew-meter-head"
                :aria-expanded="openMetricId === m.metric_id"
                @click="openMetricId = openMetricId === m.metric_id ? null : m.metric_id"
              >
                <span class="ew-meter-name">{{ m.name }}</span>
                <span class="ew-meter-meta">
                  {{ TREND_LABEL[m.trend] }}<template v-if="m.visibility === 'secret'"> · 保密</template>
                </span>
                <span class="ew-meter-value">{{ m.value }}<small>/100</small></span>
              </button>
              <div
                class="ew-bar"
                :class="{ 'is-growth': m.kind === 'growth' }"
                role="meter"
                :aria-label="`${m.name}（${g.label}）`"
                :aria-valuenow="m.value"
                aria-valuemin="0"
                aria-valuemax="100"
              >
                <i :style="{ width: `${m.value}%` }"></i>
              </div>
              <div v-if="openMetricId === m.metric_id" class="ew-form-block">
                <p class="ew-note">{{ m.rationale || '这条刻度还没有说明。' }}</p>
                <div v-if="editingMetricId === m.metric_id" class="ew-edit-box">
                  <div class="ew-fields">
                    <div class="ew-field">
                      <label for="ew-metric-name">名称</label>
                      <input id="ew-metric-name" v-model="metricDraft.name" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-metric-val">数值（0–100）</label>
                      <input id="ew-metric-val" v-model.number="metricDraft.value" type="number" min="0" max="100" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-metric-trend">趋势</label>
                      <select id="ew-metric-trend" v-model="metricDraft.trend" class="ew-select">
                        <option value="rising">上升</option>
                        <option value="stable">平稳</option>
                        <option value="falling">回落</option>
                      </select>
                    </div>
                  </div>
                  <div class="ew-field">
                    <label for="ew-metric-rat">说明</label>
                    <input id="ew-metric-rat" v-model="metricDraft.rationale" class="ew-input" />
                  </div>
                  <div class="ew-row">
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveMetricEdit(m)">
                      保存
                    </button>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingMetricId = null">
                      取消
                    </button>
                  </div>
                </div>
                <div v-else class="ew-row">
                  <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="openMetricEdit(m)">
                    编辑
                  </button>
                  <button
                    type="button"
                    class="ew-btn ew-btn-sm ew-btn-ghost"
                    :disabled="busy"
                    @click="emit('delete-metric', m.metric_id)"
                  >
                    删除
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div class="ew-columns">
        <section class="ew-card">
          <div class="ew-head-row">
            <h2 class="ew-h">地区层级<span class="ew-count">{{ regions.length }}</span></h2>
            <button
              v-if="regionRows.length > 1"
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              @click="openRegions = openRegions.size === 0 ? expandableIds(regionRows) : new Set()"
            >
              {{ openRegions.size > 0 ? '全部收起' : '全部展开' }}
            </button>
          </div>
          <p v-if="regionRows.length === 0" class="ew-empty">暂无地区档案</p>
          <div v-else class="ew-scroll">
            <div
              v-for="row in visibleRegionRows"
              :key="row.entity.entity_id"
              class="ew-tree-row"
              :class="`is-depth-${row.depth}`"
            >
              <button
                type="button"
                class="ew-tree-head"
                :aria-expanded="openRegions.has(row.entity.entity_id)"
                @click="openRegions = toggled(openRegions, row.entity.entity_id)"
              >
                <span
                  class="ew-tree-caret"
                  :class="{ 'is-open': openRegions.has(row.entity.entity_id) }"
                  aria-hidden="true"
                ></span>
                <span class="ew-tree-name">{{ row.entity.name }}</span>
                <span v-if="row.childCount > 0" class="ew-pill">含 {{ row.childCount }} 子区</span>
                <span v-if="row.entity.visibility === 'secret'" class="ew-pill is-warn">隐秘</span>
                <span
                  v-else-if="revision && isEntityRecentlyRevealed(row.entity, revision.floor, revision.story_day)"
                  class="ew-pill is-accent"
                >
                  近期刚曝光
                </span>
              </button>
              <div v-if="openRegions.has(row.entity.entity_id)" class="ew-tree-body">
                <div v-if="row.parentName || visibleControllerOf(row.entity)" class="ew-row">
                  <span v-if="row.parentName" class="ew-pill">属 {{ row.parentName }}</span>
                  <span v-if="visibleControllerOf(row.entity)" class="ew-pill">主事：{{ visibleControllerOf(row.entity) }}</span>
                </div>
                <p v-if="row.entity.identity_anchor">{{ row.entity.identity_anchor }}</p>
                <dl
                  v-if="
                    row.entity.appearance ||
                    row.entity.background ||
                    row.entity.situation ||
                    reputationOf(row.entity.entity_id) ||
                    row.entity.external_relations ||
                    adjacentLabels(row.entity)
                  "
                  class="ew-kv"
                >
                  <template v-if="row.entity.appearance">
                    <dt>风貌</dt>
                    <dd>{{ row.entity.appearance }}</dd>
                  </template>
                  <template v-if="row.entity.background">
                    <dt>渊源</dt>
                    <dd>{{ row.entity.background }}</dd>
                  </template>
                  <template v-if="row.entity.situation">
                    <dt>局势</dt>
                    <dd>{{ row.entity.situation }}</dd>
                  </template>
                  <template v-if="reputationOf(row.entity.entity_id)">
                    <dt>对你的风评</dt>
                    <dd>
                      <span class="ew-pill is-accent">
                        {{ reputationOf(row.entity.entity_id) }}
                        <button
                          type="button"
                          class="ew-pill-x"
                          :disabled="busy"
                          :aria-label="`清除 ${row.entity.name} 对你的风评`"
                          @click="emit('delete-relation', row.entity.entity_id, 'PLAYER')"
                        >
                          ×
                        </button>
                      </span>
                    </dd>
                  </template>
                  <template v-if="row.entity.external_relations">
                    <dt>外部关系</dt>
                    <dd>{{ row.entity.external_relations }}</dd>
                  </template>
                  <template v-if="adjacentLabels(row.entity)">
                    <dt>邻近地区</dt>
                    <dd>{{ adjacentLabels(row.entity) }}</dd>
                  </template>
                </dl>
                <div v-if="editingEntityId === row.entity.entity_id" class="ew-edit-box ew-form-block">
                  <div class="ew-fields">
                    <div class="ew-field">
                      <label for="ew-reg-name">地区名</label>
                      <input id="ew-reg-name" v-model="entityDraft.name" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-reg-aliases">别名/绿灯词</label>
                      <input id="ew-reg-aliases" v-model="entityDraft.aliasesText" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-reg-parent">上级地区</label>
                      <select id="ew-reg-parent" v-model="entityDraft.parent_id" class="ew-select">
                        <option value="">顶层地区</option>
                        <option
                          v-for="cand in editingRegionParentCandidates"
                          :key="cand.entity_id"
                          :value="cand.entity_id"
                        >
                          {{ cand.name }}
                        </option>
                      </select>
                    </div>
                    <div class="ew-field">
                      <label for="ew-reg-ctrl">主事方</label>
                      <input id="ew-reg-ctrl" v-model="entityDraft.controller" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-reg-anchor">概况</label>
                      <input id="ew-reg-anchor" v-model="entityDraft.identity_anchor" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-reg-sit">局势</label>
                      <input id="ew-reg-sit" v-model="entityDraft.situation" class="ew-input" />
                    </div>
                    <div v-if="!immersive" class="ew-field">
                      <label for="ew-reg-vis">公开性（仅上帝视角）</label>
                      <select id="ew-reg-vis" v-model="entityDraft.visibility" class="ew-select">
                        <option value="public">公开（主 AI 与沉浸见闻可见）</option>
                        <option value="secret">隐秘（仅幕后与上帝视角可见）</option>
                      </select>
                    </div>
                  </div>
                  <div class="ew-row">
                    <button
                      type="button"
                      class="ew-btn ew-btn-sm ew-btn-primary"
                      :disabled="busy"
                      @click="saveEntityEdit(row.entity)"
                    >
                      保存
                    </button>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingEntityId = null">
                      取消
                    </button>
                  </div>
                </div>
                <div v-else class="ew-row">
                  <button
                    type="button"
                    class="ew-btn ew-btn-sm ew-btn-ghost"
                    :disabled="busy"
                    @click="openEntityEdit(row.entity)"
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    class="ew-btn ew-btn-sm ew-btn-ghost"
                    :disabled="busy"
                    @click="emit('delete-entity', row.entity.entity_id)"
                  >
                    删除
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="ew-card">
          <div class="ew-head-row">
            <h2 class="ew-h">组织势力<span class="ew-count">{{ factions.length }}</span></h2>
            <button
              v-if="factionRows.length > 1"
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              @click="openFactions = openFactions.size === 0 ? expandableIds(factionRows) : new Set()"
            >
              {{ openFactions.size > 0 ? '全部收起' : '全部展开' }}
            </button>
          </div>
          <p v-if="factionRows.length === 0" class="ew-empty">暂无组织档案</p>
          <div v-else class="ew-scroll">
            <div
              v-for="row in visibleFactionRows"
              :key="row.entity.entity_id"
              class="ew-tree-row"
              :class="`is-depth-${row.depth}`"
            >
              <button
                type="button"
                class="ew-tree-head"
                :aria-expanded="openFactions.has(row.entity.entity_id)"
                @click="openFactions = toggled(openFactions, row.entity.entity_id)"
              >
                <span
                  class="ew-tree-caret"
                  :class="{ 'is-open': openFactions.has(row.entity.entity_id) }"
                  aria-hidden="true"
                ></span>
                <span class="ew-tree-name">{{ row.entity.name }}</span>
                <span v-if="row.childCount > 0" class="ew-pill">下辖 {{ row.childCount }}</span>
                <span v-if="row.entity.visibility === 'secret'" class="ew-pill is-warn">保密</span>
                <span
                  v-else-if="revision && isEntityRecentlyRevealed(row.entity, revision.floor, revision.story_day)"
                  class="ew-pill is-accent"
                >
                  近期刚曝光
                </span>
              </button>
              <div v-if="openFactions.has(row.entity.entity_id)" class="ew-tree-body">
                <div
                  v-if="row.parentName || row.regionName || row.entity.state.mood_state || row.entity.leader_name"
                  class="ew-row"
                >
                  <span v-if="row.parentName" class="ew-pill">隶属 {{ row.parentName }}</span>
                  <span v-else-if="row.regionName" class="ew-pill">驻 {{ row.regionName }}</span>
                  <span v-if="row.entity.state.mood_state" class="ew-pill">{{ row.entity.state.mood_state }}</span>
                  <span v-if="row.entity.leader_name" class="ew-pill">首领：{{ row.entity.leader_name }}</span>
                </div>
                <p v-if="row.entity.identity_anchor">{{ row.entity.identity_anchor }}</p>
                <dl
                  v-if="
                    row.entity.appearance ||
                    row.entity.background ||
                    row.entity.faction_goal ||
                    row.entity.state.doing ||
                    row.entity.territory ||
                    reputationOf(row.entity.entity_id) ||
                    row.entity.external_relations ||
                    (!immersive && (row.entity.doctrine || row.entity.leverage))
                  "
                  class="ew-kv"
                >
                  <template v-if="row.entity.appearance">
                    <dt>风格标识</dt>
                    <dd>{{ row.entity.appearance }}</dd>
                  </template>
                  <template v-if="row.entity.background">
                    <dt>渊源</dt>
                    <dd>{{ row.entity.background }}</dd>
                  </template>
                  <template v-if="row.entity.faction_goal">
                    <dt>诉求</dt>
                    <dd>{{ row.entity.faction_goal }}</dd>
                  </template>
                  <template v-if="row.entity.state.doing">
                    <dt>动向</dt>
                    <dd>{{ row.entity.state.doing }}</dd>
                  </template>
                  <template v-if="row.entity.territory">
                    <dt>范围</dt>
                    <dd>{{ row.entity.territory }}</dd>
                  </template>
                  <template v-if="reputationOf(row.entity.entity_id)">
                    <dt>对你的风评</dt>
                    <dd>
                      <span class="ew-pill is-accent">
                        {{ reputationOf(row.entity.entity_id) }}
                        <button
                          type="button"
                          class="ew-pill-x"
                          :disabled="busy"
                          :aria-label="`清除 ${row.entity.name} 对你的风评`"
                          @click="emit('delete-relation', row.entity.entity_id, 'PLAYER')"
                        >
                          ×
                        </button>
                      </span>
                    </dd>
                  </template>
                  <template v-if="row.entity.external_relations">
                    <dt>对外关系</dt>
                    <dd>{{ row.entity.external_relations }}</dd>
                  </template>
                  <template v-if="!immersive && row.entity.doctrine">
                    <dt>底线</dt>
                    <dd>{{ row.entity.doctrine }}</dd>
                  </template>
                  <template v-if="!immersive && row.entity.leverage">
                    <dt>筹码</dt>
                    <dd>{{ row.entity.leverage }}</dd>
                  </template>
                </dl>
                <div v-if="editingEntityId === row.entity.entity_id" class="ew-edit-box ew-form-block">
                  <div class="ew-fields">
                    <div class="ew-field">
                      <label for="ew-fac-name">组织名</label>
                      <input id="ew-fac-name" v-model="entityDraft.name" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-fac-aliases">别名/绿灯词</label>
                      <input id="ew-fac-aliases" v-model="entityDraft.aliasesText" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-fac-leader">负责人</label>
                      <input id="ew-fac-leader" v-model="entityDraft.leader_name" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-fac-anchor">定位</label>
                      <input id="ew-fac-anchor" v-model="entityDraft.identity_anchor" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-fac-goal">诉求</label>
                      <input id="ew-fac-goal" v-model="entityDraft.faction_goal" class="ew-input" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-fac-doing">近期动向</label>
                      <input id="ew-fac-doing" v-model="entityDraft.doing" class="ew-input" />
                    </div>
                    <div v-if="!immersive" class="ew-field">
                      <label for="ew-fac-doc">底线</label>
                      <input id="ew-fac-doc" v-model="entityDraft.doctrine" class="ew-input" />
                    </div>
                    <div v-if="!immersive" class="ew-field">
                      <label for="ew-fac-lev">筹码</label>
                      <input id="ew-fac-lev" v-model="entityDraft.leverage" class="ew-input" />
                    </div>
                    <div v-if="!immersive" class="ew-field">
                      <label for="ew-fac-vis">公开性（仅上帝视角）</label>
                      <select id="ew-fac-vis" v-model="entityDraft.visibility" class="ew-select">
                        <option value="public">公开（主 AI 与沉浸见闻可见）</option>
                        <option value="secret">保密（仅幕后与上帝视角可见）</option>
                      </select>
                    </div>
                  </div>
                  <div class="ew-row">
                    <button
                      type="button"
                      class="ew-btn ew-btn-sm ew-btn-primary"
                      :disabled="busy"
                      @click="saveEntityEdit(row.entity)"
                    >
                      保存
                    </button>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingEntityId = null">
                      取消
                    </button>
                  </div>
                </div>
                <div v-else class="ew-row">
                  <button
                    type="button"
                    class="ew-btn ew-btn-sm ew-btn-ghost"
                    :disabled="busy"
                    @click="openEntityEdit(row.entity)"
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    class="ew-btn ew-btn-sm ew-btn-ghost"
                    :disabled="busy"
                    @click="emit('delete-entity', row.entity.entity_id)"
                  >
                    删除
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <section v-if="rumors.length > 0" class="ew-card">
        <h2 class="ew-h">传闻流转<span class="ew-count">{{ rumors.length }}</span></h2>
        <p v-if="rumorGroups.length === 0" class="ew-empty">暂无可见传闻</p>
        <div v-for="g in rumorGroups" :key="g.status" class="ew-rumor-group">
          <h3 class="ew-block-title">{{ g.label }}<span class="ew-count">{{ g.items.length }}</span></h3>
          <div v-for="rm in g.items" :key="rm.rumor_id" class="ew-entry">
            <div v-if="editingRumorId === rm.rumor_id" class="ew-edit-box ew-form-block">
              <div class="ew-field">
                <label for="ew-rumor-text">流传文本</label>
                <input id="ew-rumor-text" v-model="rumorDraft.mutated_text" class="ew-input" />
              </div>
              <div v-if="!immersive" class="ew-field">
                <label for="ew-rumor-fact">真相内核</label>
                <input id="ew-rumor-fact" v-model="rumorDraft.core_fact" class="ew-input" />
              </div>
              <div class="ew-row">
                <select v-model="rumorDraft.status" class="ew-select ew-narrow" aria-label="传闻状态">
                  <option value="latent">未传开</option>
                  <option value="ripe">正在流传</option>
                  <option value="adopted">已采信</option>
                  <option value="dead">已平息</option>
                </select>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveRumorEdit(rm)">
                  保存
                </button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingRumorId = null">
                  取消
                </button>
              </div>
            </div>
            <template v-else>
              <div class="ew-row">
                <p>{{ rm.mutated_text }}</p>
                <span class="ew-spacer"></span>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="openRumorEdit(rm)">
                  编辑
                </button>
                <button
                  type="button"
                  class="ew-btn ew-btn-sm ew-btn-ghost"
                  :disabled="busy"
                  @click="emit('delete-rumor', rm.rumor_id)"
                >
                  删除
                </button>
              </div>
              <p v-if="!immersive && rm.core_fact !== rm.mutated_text" class="ew-note">
                真相内核：{{ rm.core_fact }}
              </p>
            </template>
          </div>
        </div>
      </section>

      <section v-if="revision" class="ew-card">
        <div class="ew-head-row">
          <h2 class="ew-h">未解线索与信息差<span class="ew-count">{{ clues.length }}</span></h2>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="openClueEdit()">
            + 线索
          </button>
        </div>
        <div v-if="editingClueId" class="ew-edit-box ew-form-block">
          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-clue-title">标题</label>
              <input id="ew-clue-title" v-model="clueDraft.title" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-clue-kind">类型</label>
              <select id="ew-clue-kind" v-model="clueDraft.kind" class="ew-select">
                <option value="clue">线索</option>
                <option value="info_gap">信息差</option>
                <option value="foreshadow">伏笔</option>
              </select>
            </div>
          </div>
          <div class="ew-field">
            <label for="ew-clue-q">核心问题</label>
            <input id="ew-clue-q" v-model="clueDraft.question" class="ew-input" />
          </div>
          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-clue-know">知情者（顿号分隔）</label>
              <input id="ew-clue-know" v-model="clueDraft.knowersText" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-clue-mis">未知/误解者（顿号分隔）</label>
              <input id="ew-clue-mis" v-model="clueDraft.misinformedText" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-clue-next">待推进</label>
              <input id="ew-clue-next" v-model="clueDraft.next_step" class="ew-input" />
            </div>
          </div>
          <div class="ew-field">
            <label for="ew-clue-conf">已确认事实（分号分隔）</label>
            <input id="ew-clue-conf" v-model="clueDraft.confirmedText" class="ew-input" />
          </div>
          <div class="ew-row">
            <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveClueEdit">
              保存线索
            </button>
            <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingClueId = null">取消</button>
          </div>
        </div>
        <div class="ew-scroll">
          <div v-for="c in clues" :key="c.clue_id" class="ew-entry">
            <div class="ew-row">
              <span class="ew-pill">{{ CLUE_KIND_LABEL[c.kind] }}</span>
              <span v-if="c.visibility === 'secret'" class="ew-pill is-warn">幕后保密</span>
              <b>{{ c.title }}</b>
              <span class="ew-spacer"></span>
              <button
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                :disabled="busy"
                @click="openClueEdit(c)"
              >
                编辑
              </button>
              <button
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                :disabled="busy"
                @click="emit('remove-clue', c.clue_id)"
              >
                移除
              </button>
            </div>
            <p>{{ c.question }}</p>
            <dl
              v-if="
                c.knowers.length ||
                c.misinformed.length ||
                c.confirmed_facts.length ||
                c.next_step
              "
              class="ew-kv"
            >
              <template v-if="c.knowers.length">
                <dt>知情者</dt>
                <dd>{{ c.knowers.join('、') }}</dd>
              </template>
              <template v-if="c.misinformed.length">
                <dt>未知/误解</dt>
                <dd>{{ c.misinformed.join('、') }}</dd>
              </template>
              <template v-if="c.confirmed_facts.length">
                <dt>已确认</dt>
                <dd>{{ c.confirmed_facts.join('；') }}</dd>
              </template>
              <template v-if="c.next_step">
                <dt>待推进</dt>
                <dd>{{ c.next_step }}</dd>
              </template>
            </dl>
          </div>
        </div>
      </section>

      <section v-if="worldThreads.length > 0" class="ew-card">
        <h2 class="ew-h">世界暗线与日程<span class="ew-count">{{ worldThreads.length }}</span></h2>
        <div class="ew-scroll">
          <div v-for="t in worldThreads" :key="t.thread_id" class="ew-entry">
            <div v-if="editingThreadId === t.thread_id" class="ew-edit-box ew-form-block">
              <div class="ew-fields">
                <div class="ew-field">
                  <label for="ew-th-title">标题</label>
                  <input id="ew-th-title" v-model="threadDraft.title" class="ew-input" />
                </div>
                <div class="ew-field">
                  <label for="ew-th-status">状态</label>
                  <select id="ew-th-status" v-model="threadDraft.status" class="ew-select">
                    <option value="active">进行中</option>
                    <option value="incubating">酝酿中</option>
                    <option value="converging">将至</option>
                    <option value="completed">已了结</option>
                    <option value="missed">已错过</option>
                    <option value="cancelled">已作废</option>
                  </select>
                </div>
                <div class="ew-field">
                  <label for="ew-th-due">期限标签</label>
                  <input id="ew-th-due" v-model="threadDraft.due_label" class="ew-input" />
                </div>
              </div>
              <div class="ew-field">
                <label for="ew-th-content">内容</label>
                <input id="ew-th-content" v-model="threadDraft.content" class="ew-input" />
              </div>
              <div class="ew-field">
                <label for="ew-th-result">结果（选填）</label>
                <input id="ew-th-result" v-model="threadDraft.result" class="ew-input" />
              </div>
              <div class="ew-row">
                <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveThreadEdit(t)">
                  保存
                </button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingThreadId = null">
                  取消
                </button>
              </div>
            </div>
            <template v-else>
              <div class="ew-row">
                <span class="ew-pill">{{ THREAD_KIND_LABEL[t.kind] }}</span>
                <span class="ew-pill" :class="threadClass(t.status)">{{ THREAD_STATUS_LABEL[t.status] }}</span>
                <span
                  v-if="t.clock_steps"
                  class="ew-pill"
                  :class="(t.clock_progress ?? 0) >= t.clock_steps ? 'is-warn' : ''"
                >
                  时钟 {{ clockDots(t.clock_progress, t.clock_steps) }}
                </span>
                <span v-if="t.due_label" class="ew-pill">限 {{ t.due_label }}</span>
                <b>{{ t.title }}</b>
                <span class="ew-spacer"></span>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="openThreadEdit(t)">
                  编辑
                </button>
                <button
                  type="button"
                  class="ew-btn ew-btn-sm ew-btn-ghost"
                  :disabled="busy"
                  @click="emit('delete-thread', t.thread_id)"
                >
                  删除
                </button>
              </div>
              <p>{{ t.content }}</p>
              <p v-if="t.result">结果：{{ t.result }}</p>
            </template>
          </div>
        </div>
      </section>

      <section class="ew-card">
        <div class="ew-head-row">
          <h2 class="ew-h">
            幕后世界观基线
            <span v-if="commSpeed" class="ew-pill">{{ COMM_SPEED_LABEL[commSpeed].split('（')[0] }}传讯</span>
          </h2>
          <div class="ew-row">
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              :aria-expanded="baselineOpen"
              @click="baselineOpen = !baselineOpen"
            >
              {{ baselineOpen ? '收起' : '展开查看' }}
            </button>
            <button
              v-if="baselineOpen && !baselineEditing"
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              :disabled="busy"
              @click="openBaselineEdit"
            >
              编辑
            </button>
          </div>
        </div>
        <template v-if="baselineOpen">
          <p class="ew-note">
            仅喂给后台推演模型（Stage 1 / Stage 2）以锚定时代常识与社会法则，不重复注入酒馆主 AI；平时保持稳定可稳吃前缀缓存，遇冷启动偏差或时代巨变时可手动修正。
          </p>
          <div v-if="baselineEditing" class="ew-form-block ew-edit-box">
            <div class="ew-field">
              <label for="ew-comm-speed">世界传讯速度（影响远方公开传闻时滞）</label>
              <select id="ew-comm-speed" v-model="baselineDraft.comm_speed" class="ew-select">
                <option value="ancient">{{ COMM_SPEED_LABEL.ancient }}</option>
                <option value="early_modern">{{ COMM_SPEED_LABEL.early_modern }}</option>
                <option value="modern">{{ COMM_SPEED_LABEL.modern }}</option>
              </select>
            </div>
            <div class="ew-field">
              <label for="ew-world-baseline">常驻世界观底稿</label>
              <textarea
                id="ew-world-baseline"
                v-model="baselineDraft.world_baseline"
                class="ew-textarea"
                rows="5"
                placeholder="例如：时代背景、科技/魔法水平、社会基本法则与常识…"
              />
            </div>
            <div class="ew-row">
              <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveBaselineEdit">
                保存基线
              </button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="baselineEditing = false">
                取消
              </button>
            </div>
          </div>
          <p v-else class="ew-prose">
            {{ worldBaseline?.trim() || '暂无世界观基线（点击「编辑」可手动补充，或先执行冷启动初始化）。' }}
          </p>
        </template>
      </section>
    </template>
  </div>
</template>
