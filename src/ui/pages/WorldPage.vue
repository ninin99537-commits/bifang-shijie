<script setup lang="ts">
import { computed, ref } from 'vue';
import type { EntityRecord, Revision, RumorStatus, WorldMetric } from '@/storage/schema';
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
  busy?: boolean;
}>();

const emit = defineEmits<{
  (e: 'remove-clue', clueId: string): void;
}>();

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
  return new Set(rows.filter((r) => r.childCount > 0).map((r) => r.entity.entity_id));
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

const playerRegionChainIds = computed(() => {
  const byId = new Map(allEntities.value.map((e) => [e.entity_id, e]));
  const ids = new Set<string>();
  let cur = props.revision?.player_region_id ? byId.get(props.revision.player_region_id) : undefined;
  while (cur && !ids.has(cur.entity_id)) {
    ids.add(cur.entity_id);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return ids;
});

// ── 传闻：按状态分组，正在流传的排最前（沉浸模式下与 worldbook.ts 保持一致的区域可达过滤） ──
const rumors = computed(() =>
  (props.revision?.snapshot.rumors ?? []).filter((r) => {
    if (!props.immersive) return true;
    if (r.visibility !== 'public' || r.status !== 'ripe') return false;
    if (playerRegionChainIds.value.size === 0) {
      return r.spread_scope !== 'local';
    }
    const inOrigin = Boolean(r.origin_region_id && playerRegionChainIds.value.has(r.origin_region_id));
    const inChannels =
      r.channels.length === 0 ||
      r.channels.some(
        (ch) =>
          playerRegionChainIds.value.has(ch) ||
          [...playerRegionChainIds.value].some((rid) => {
            const rn = nameById.value.get(rid);
            return Boolean(rn && (ch === rn || ch.includes(rn)));
          }),
      );
    if (r.spread_scope === 'local') return inOrigin || (r.channels.length > 0 && inChannels);
    return inOrigin || inChannels || r.spread_scope === 'global';
  }),
);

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

const clues = computed(() =>
  (props.revision?.snapshot.clues ?? []).filter(
    (c) => !props.immersive || c.visibility !== 'secret',
  ),
);

function adjacentLabels(r: EntityRecord): string {
  const ids = r.adjacent_region_ids ?? [];
  return ids
    .filter((id) => !hiddenEntityIds.value.has(id))
    .map((id) => nameById.value.get(id) ?? id)
    .filter(Boolean)
    .join('、');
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
              <p v-if="openMetricId === m.metric_id" class="ew-note">
                {{ m.rationale || '这条刻度还没有说明。' }}
              </p>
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
              </button>
              <div v-if="openRegions.has(row.entity.entity_id)" class="ew-tree-body">
                <div v-if="row.parentName || row.entity.controller" class="ew-row">
                  <span v-if="row.parentName" class="ew-pill">属 {{ row.parentName }}</span>
                  <span v-if="row.entity.controller" class="ew-pill">主事：{{ row.entity.controller }}</span>
                </div>
                <p v-if="row.entity.identity_anchor">{{ row.entity.identity_anchor }}</p>
                <dl
                  v-if="
                    row.entity.appearance ||
                    row.entity.background ||
                    row.entity.situation ||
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
                  <template v-if="row.entity.external_relations">
                    <dt>外部关系</dt>
                    <dd>{{ row.entity.external_relations }}</dd>
                  </template>
                  <template v-if="adjacentLabels(row.entity)">
                    <dt>邻近地区</dt>
                    <dd>{{ adjacentLabels(row.entity) }}</dd>
                  </template>
                </dl>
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
            <p>{{ rm.mutated_text }}</p>
            <p v-if="!immersive && rm.core_fact !== rm.mutated_text" class="ew-note">
              真相内核：{{ rm.core_fact }}
            </p>
          </div>
        </div>
      </section>

      <section v-if="clues.length > 0" class="ew-card">
        <h2 class="ew-h">未解线索与信息差<span class="ew-count">{{ clues.length }}</span></h2>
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
            </div>
            <p>{{ t.content }}</p>
            <p v-if="t.result">结果：{{ t.result }}</p>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>
