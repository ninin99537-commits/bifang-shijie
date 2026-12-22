<script setup lang="ts">
import { computed } from 'vue';
import type { Revision } from '@/storage/schema';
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

const regions = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter((e) => e.kind === 'region'),
);
const factions = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter((e) => e.kind === 'faction'),
);
const metrics = computed(() =>
  (props.revision?.snapshot.metrics ?? []).filter(
    (m) => !props.immersive || m.visibility === 'public',
  ),
);
const rumors = computed(() =>
  (props.revision?.snapshot.rumors ?? []).filter((r) => {
    if (!props.immersive) return true;
    if (r.visibility !== 'public' || r.status !== 'ripe') return false;
    return (
      r.channels.length === 0 ||
      (props.revision?.player_region_id !== null &&
        r.channels.includes(props.revision?.player_region_id ?? ''))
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
        <p class="ew-sub">地区、组织、局势刻度与正在流传的话。</p>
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
          <h2 class="ew-h">地区<span class="ew-count">{{ regions.length }}</span></h2>
          <p v-if="regions.length === 0" class="ew-empty">暂无地区档案</p>
          <div v-for="r in regions" :key="r.entity_id" class="ew-entry">
            <b>{{ r.name }}</b>
            <p>{{ r.identity_anchor || '—' }}</p>
          </div>
        </section>

        <section class="ew-card">
          <h2 class="ew-h">组织<span class="ew-count">{{ factions.length }}</span></h2>
          <p v-if="factions.length === 0" class="ew-empty">暂无组织档案</p>
          <div v-for="f in factions" :key="f.entity_id" class="ew-entry">
            <b>{{ f.name }}</b>
            <p>{{ f.identity_anchor || '—' }}</p>
            <dl v-if="!immersive && (f.doctrine || f.leverage)" class="ew-kv">
              <dt>底线</dt>
              <dd>{{ f.doctrine || '—' }}</dd>
              <dt>筹码</dt>
              <dd>{{ f.leverage || '—' }}</dd>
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
