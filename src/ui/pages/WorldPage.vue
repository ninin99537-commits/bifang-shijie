<script setup lang="ts">
import { computed } from 'vue';
import type { EntityRecord, Revision } from '@/storage/schema';
import {
  METRIC_KIND_LABEL,
  RUMOR_STATUS_LABEL,
  THREAD_KIND_LABEL,
  THREAD_STATUS_LABEL,
  TREND_LABEL,
} from '../labels';

const props = defineProps<{
  revision: Revision | null;
  immersive: boolean;
}>();

interface TreeRow {
  entity: EntityRecord;
  depth: number;
  parentName: string;
  regionName: string;
  childCount: number;
}

const allEntities = computed(() => props.revision?.snapshot.entities ?? []);
const nameById = computed(() => new Map(allEntities.value.map((e) => [e.entity_id, e.name])));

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
      parentName: node.parent_id ? (nameById.value.get(node.parent_id) ?? '') : '',
      regionName: node.state.location_region_id
        ? (nameById.value.get(node.state.location_region_id) ?? '')
        : '',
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
    (e) => e.kind === 'region' && (!props.immersive || e.visibility !== 'secret'),
  ),
);
const regionRows = computed(() => buildHierarchyRows(regions.value));

const factions = computed(() =>
  allEntities.value.filter(
    (e) => e.kind === 'faction' && (!props.immersive || e.visibility !== 'secret'),
  ),
);
const factionRows = computed(() => buildHierarchyRows(factions.value));

const metrics = computed(() =>
  (props.revision?.snapshot.metrics ?? []).filter(
    (m) => !props.immersive || m.visibility === 'public',
  ),
);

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

const rumors = computed(() =>
  (props.revision?.snapshot.rumors ?? []).filter((r) => {
    if (!props.immersive) return true;
    if (r.visibility !== 'public' || r.status !== 'ripe') return false;
    return (
      r.channels.length === 0 || r.channels.some((ch) => playerRegionChainIds.value.has(ch))
    );
  }),
);

const worldThreads = computed(() =>
  (props.revision?.snapshot.threads ?? []).filter(
    (t) =>
      (t.kind === 'world_plot' || t.kind === 'schedule') &&
      (!props.immersive || t.visibility === 'public'),
  ),
);

function adjacentLabels(r: EntityRecord): string {
  const ids = r.adjacent_region_ids ?? [];
  return ids
    .map((id) => nameById.value.get(id) ?? id)
    .filter(Boolean)
    .join('、');
}

function rumorClass(status: string): string {
  if (status === 'ripe') return 'is-warn';
  if (status === 'adopted') return 'is-ok';
  return '';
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
        <p class="ew-sub">地区层级、组织博弈、局势刻度与正在流传的话。</p>
      </div>
    </header>

    <p v-if="!revision" class="ew-empty">尚未运行幕后推演。完成一轮推演后，这里会出现地区与局势。</p>

    <template v-else>
      <section v-if="metrics.length > 0" class="ew-card">
        <h2 class="ew-h">宏观局势刻度</h2>
        <div class="ew-meters">
          <div v-for="m in metrics" :key="m.metric_id" class="ew-meter">
            <div class="ew-meter-head">
              <span>{{ m.name }}</span>
              <span class="ew-meter-value">{{ m.value }}<small>/100</small></span>
            </div>
            <div
              class="ew-bar"
              :class="{ 'is-growth': m.kind === 'growth' }"
              role="meter"
              :aria-label="m.name"
              :aria-valuenow="m.value"
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <i :style="{ width: `${m.value}%` }"></i>
            </div>
            <div class="ew-meter-scale">
              <span>{{ METRIC_KIND_LABEL[m.kind] }} · {{ TREND_LABEL[m.trend] }}</span>
              <span>{{ m.visibility === 'secret' ? '保密' : '公开' }}</span>
            </div>
            <p v-if="m.rationale" class="ew-note">{{ m.rationale }}</p>
          </div>
        </div>
      </section>

      <div class="ew-columns">
        <section class="ew-card">
          <h2 class="ew-h">地区层级<span class="ew-count">{{ regions.length }}</span></h2>
          <p v-if="regionRows.length === 0" class="ew-empty">暂无地区档案</p>
          <div
            v-for="row in regionRows"
            :key="row.entity.entity_id"
            class="ew-entry ew-tree-entry"
            :class="`is-depth-${row.depth}`"
          >
            <div class="ew-row">
              <b>{{ row.entity.name }}</b>
              <span v-if="row.entity.visibility === 'secret'" class="ew-pill is-warn">隐秘</span>
              <span v-if="row.parentName" class="ew-pill">属 {{ row.parentName }}</span>
              <span v-if="row.entity.controller" class="ew-pill">主事：{{ row.entity.controller }}</span>
              <span v-if="row.childCount > 0" class="ew-pill">含 {{ row.childCount }} 子区</span>
            </div>
            <p>{{ row.entity.identity_anchor || '—' }}</p>
            <dl
              v-if="row.entity.situation || row.entity.external_relations || adjacentLabels(row.entity)"
              class="ew-kv"
            >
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
        </section>

        <section class="ew-card">
          <h2 class="ew-h">组织势力<span class="ew-count">{{ factions.length }}</span></h2>
          <p v-if="factionRows.length === 0" class="ew-empty">暂无组织档案</p>
          <div
            v-for="row in factionRows"
            :key="row.entity.entity_id"
            class="ew-entry ew-tree-entry"
            :class="`is-depth-${row.depth}`"
          >
            <div class="ew-row">
              <b>{{ row.entity.name }}</b>
              <span v-if="row.entity.visibility === 'secret'" class="ew-pill is-warn">保密</span>
              <span v-if="row.parentName" class="ew-pill">隶属 {{ row.parentName }}</span>
              <span v-else-if="row.regionName" class="ew-pill">驻 {{ row.regionName }}</span>
              <span v-if="row.entity.state.mood_state" class="ew-pill">{{ row.entity.state.mood_state }}</span>
              <span v-if="row.entity.leader_name" class="ew-pill">首领：{{ row.entity.leader_name }}</span>
            </div>
            <p>{{ row.entity.identity_anchor || '—' }}</p>
            <dl
              v-if="
                row.entity.faction_goal ||
                row.entity.state.doing ||
                row.entity.territory ||
                row.entity.external_relations ||
                (!immersive && (row.entity.doctrine || row.entity.leverage))
              "
              class="ew-kv"
            >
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
        </section>
      </div>

      <section class="ew-card">
        <h2 class="ew-h">传闻流转<span class="ew-count">{{ rumors.length }}</span></h2>
        <p v-if="rumors.length === 0" class="ew-empty">暂无可见传闻</p>
        <div v-for="rm in rumors" :key="rm.rumor_id" class="ew-entry">
          <div class="ew-row">
            <span class="ew-pill" :class="rumorClass(rm.status)">{{ RUMOR_STATUS_LABEL[rm.status] }}</span>
            <span>{{ rm.mutated_text }}</span>
          </div>
          <p v-if="!immersive && rm.core_fact !== rm.mutated_text">真相内核：{{ rm.core_fact }}</p>
        </div>
      </section>

      <section v-if="worldThreads.length > 0" class="ew-card">
        <h2 class="ew-h">世界暗线与日程</h2>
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
      </section>
    </template>
  </div>
</template>
