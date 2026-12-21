<script setup lang="ts">
import { computed } from 'vue';
import type { Revision } from '@/storage/schema';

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
</script>

<template>
  <div class="ew-page">
    <div v-if="metrics.length > 0" class="ew-card">
      <h3>宏观局势刻度（pressure / growth）</h3>
      <div class="ew-grid">
        <div v-for="m in metrics" :key="m.metric_id" class="ew-card" style="background: var(--ew-panel)">
          <div class="ew-between">
            <strong>{{ m.name }}</strong>
            <span class="ew-pill" :class="m.kind === 'pressure' ? 'is-warn' : 'is-ok'">
              {{ m.kind }} · {{ m.value }}/100
            </span>
          </div>
          <div class="ew-bar" :class="{ 'is-growth': m.kind === 'growth' }">
            <i :style="{ width: `${m.value}%` }"></i>
          </div>
          <div class="ew-muted" style="margin-top: 4px">{{ m.rationale || m.trend }}</div>
        </div>
      </div>
    </div>

    <div class="ew-grid">
      <div class="ew-card">
        <h3>地区（{{ regions.length }}）</h3>
        <div v-if="regions.length === 0" class="ew-muted">暂无地区档案</div>
        <div v-for="r in regions" :key="r.entity_id" style="margin-bottom: 6px">
          <strong>{{ r.name }}</strong>
          <div class="ew-muted">{{ r.identity_anchor }}</div>
        </div>
      </div>
      <div class="ew-card">
        <h3>组织（{{ factions.length }}）</h3>
        <div v-if="factions.length === 0" class="ew-muted">暂无组织档案</div>
        <div v-for="f in factions" :key="f.entity_id" style="margin-bottom: 8px">
          <strong>{{ f.name }}</strong>
          <div class="ew-muted">{{ f.identity_anchor }}</div>
          <div v-if="!immersive && (f.doctrine || f.leverage)" class="ew-muted">
            底线：{{ f.doctrine || '—' }} ｜ 筹码：{{ f.leverage || '—' }}
          </div>
        </div>
      </div>
    </div>

    <div class="ew-card">
      <h3>传闻流转（{{ rumors.length }}）</h3>
      <div v-if="rumors.length === 0" class="ew-muted">暂无可见传闻</div>
      <div v-for="rm in rumors" :key="rm.rumor_id" style="margin-bottom: 8px">
        <span class="ew-pill" style="margin-right: 6px">{{ rm.status }}</span>
        <span>{{ rm.mutated_text }}</span>
        <div v-if="!immersive && rm.core_fact !== rm.mutated_text" class="ew-muted">
          真相内核：{{ rm.core_fact }}
        </div>
      </div>
    </div>

    <div v-if="worldThreads.length > 0" class="ew-card">
      <h3>世界暗线与日程</h3>
      <div v-for="t in worldThreads" :key="t.thread_id" style="margin-bottom: 6px">
        <span class="ew-pill" style="margin-right: 6px">{{ t.status }}</span>
        <strong>{{ t.title }}</strong> — {{ t.content }}
        <span v-if="t.result" class="ew-muted">（结果：{{ t.result }}）</span>
      </div>
    </div>
  </div>
</template>
