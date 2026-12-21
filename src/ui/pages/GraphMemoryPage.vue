<script setup lang="ts">
import { computed, ref } from 'vue';
import type { MemoryKind, MemoryRecord, Revision } from '@/storage/schema';

const props = defineProps<{
  revision: Revision | null;
  memories: MemoryRecord[];
  immersive: boolean;
}>();

const emit = defineEmits<{
  (e: 'toggle-memory', memoryId: string, patch: { pinned?: boolean; locked?: boolean }): void;
  (e: 'toggle-disclosure-lock', edgeId: string): void;
}>();

const query = ref('');
const kindFilter = ref<'all' | MemoryKind>('all');
const selectedMemoryId = ref<string | null>(null);

const npcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter((e) => e.kind === 'npc'),
);

const selectedMemory = computed(() =>
  props.memories.find((m) => m.memory_id === selectedMemoryId.value) ?? null,
);

// 环形确定性 SVG 节点布局
const nodes = computed(() => {
  const list = npcs.value;
  const cx = 240;
  const cy = 140;
  const r = Math.min(105, Math.max(60, list.length * 16));
  return list.map((npc, i) => {
    const angle = (Math.PI * 2 * i) / Math.max(1, list.length) - Math.PI / 2;
    const x = cx + r * Math.cos(angle);
    const y = cy + r * Math.sin(angle);
    let highlight: 'none' | 'owner' | 'mentioned' | 'fallible' = 'none';
    if (selectedMemory.value) {
      if (selectedMemory.value.owner_ids.includes(npc.entity_id)) {
        highlight = selectedMemory.value.is_fallible ? 'fallible' : 'owner';
      } else if (selectedMemory.value.entity_ids.includes(npc.entity_id)) {
        highlight = 'mentioned';
      }
    }
    return { npc, x, y, highlight };
  });
});

const nodeById = computed(() => new Map(nodes.value.map((n) => [n.npc.entity_id, n])));

const graphEdges = computed(() => {
  const list = props.revision?.snapshot.relations ?? [];
  return list
    .map((rel) => {
      const a = nodeById.value.get(rel.from_id);
      const b = nodeById.value.get(rel.to_id);
      if (!a || !b) return null;
      return { key: `${rel.from_id}-${rel.to_id}`, x1: a.x, y1: a.y, x2: b.x, y2: b.y, label: rel.summary };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
});

const visibleMemories = computed(() => {
  const q = query.value.trim().toLowerCase();
  return props.memories
    .filter((m) => {
      if (props.immersive && m.kind === 'reflection') return false;
      if (kindFilter.value !== 'all' && m.kind !== kindFilter.value) return false;
      if (!q) return true;
      return (
        m.summary.toLowerCase().includes(q) ||
        m.source_detail.toLowerCase().includes(q) ||
        m.concepts.some((c) => c.toLowerCase().includes(q))
      );
    })
    .slice()
    .reverse();
});

const disclosures = computed(() => {
  const order = props.revision?.story_order ?? 0;
  return (props.revision?.snapshot.disclosure_edges ?? []).filter(
    (d) => !props.immersive || d.reveal_order <= order,
  );
});

function entityName(id: string): string {
  return props.revision?.snapshot.entities.find((e) => e.entity_id === id)?.name ?? id;
}

function nodeColor(h: 'none' | 'owner' | 'mentioned' | 'fallible'): string {
  if (h === 'owner') return '#4cc38a';
  if (h === 'fallible') return '#f0b44c';
  if (h === 'mentioned') return '#e09153';
  return '#363b4d';
}
</script>

<template>
  <div class="ew-page">
    <div class="ew-card">
      <div class="ew-between" style="margin-bottom: 6px">
        <h3>关系与知情传播网</h3>
        <span class="ew-muted">
          {{ selectedMemory ? '绿=亲历/知情 · 黄=可能误会 · 橙=被提及' : '点击下方记忆可高亮谁知道 / 谁误会' }}
        </span>
      </div>
      <div v-if="nodes.length === 0" class="ew-muted">暂无人物节点</div>
      <svg v-else viewBox="0 0 480 280" style="width: 100%; max-height: 280px; background: #14161e; border-radius: 10px">
        <line
          v-for="edge in graphEdges"
          :key="edge.key"
          :x1="edge.x1"
          :y1="edge.y1"
          :x2="edge.x2"
          :y2="edge.y2"
          stroke="rgba(255,255,255,0.22)"
          stroke-width="1.5"
        />
        <g v-for="n in nodes" :key="n.npc.entity_id">
          <circle
            :cx="n.x"
            :cy="n.y"
            :r="n.highlight !== 'none' ? 22 : 18"
            :fill="nodeColor(n.highlight)"
            stroke="rgba(255,255,255,0.35)"
            stroke-width="1.2"
          />
          <text
            :x="n.x"
            :y="n.y + 4"
            text-anchor="middle"
            fill="#f4f6fa"
            font-size="11"
            font-weight="600"
          >
            {{ n.npc.name.slice(0, 3) }}
          </text>
        </g>
      </svg>
    </div>

    <div v-if="disclosures.length > 0" class="ew-card">
      <h3>延迟揭晓边（disclosure_edges）</h3>
      <div v-for="d in disclosures" :key="d.edge_id" class="ew-between" style="margin-bottom: 6px">
        <span>
          <strong>{{ entityName(d.subject_id) }}</strong>
          <span class="ew-pill is-accent" style="margin: 0 6px">{{ d.relation }}</span>
          <strong>{{ entityName(d.object_id) }}</strong>
          <span class="ew-muted" style="margin-left: 8px">揭晓序 ≥ {{ d.reveal_order }}</span>
        </span>
        <button class="ew-btn" @click="emit('toggle-disclosure-lock', d.edge_id)">
          {{ d.locked ? '🔒 已锁' : '锁' }}
        </button>
      </div>
    </div>

    <div class="ew-card">
      <div class="ew-between" style="margin-bottom: 8px; flex-wrap: wrap">
        <h3 style="margin: 0">统一记忆库（{{ visibleMemories.length }}）</h3>
        <div class="ew-row">
          <input v-model="query" class="ew-input" style="width: 180px" placeholder="搜索记忆 / 来源…" />
          <select v-model="kindFilter" class="ew-select" style="width: 110px">
            <option value="all">全部类型</option>
            <option value="episodic">亲历</option>
            <option value="rumor">传闻</option>
            <option value="reflection" v-if="!immersive">信念结晶</option>
            <option value="pinned">铭刻</option>
          </select>
        </div>
      </div>
      <div v-if="visibleMemories.length === 0" class="ew-muted">暂无匹配记忆</div>
      <div v-else style="display: flex; flex-direction: column; gap: 6px">
        <article
          v-for="m in visibleMemories"
          :key="m.memory_id"
          class="ew-card"
          :style="{
            background: selectedMemoryId === m.memory_id ? 'var(--ew-accent-soft)' : 'var(--ew-panel)',
            cursor: 'pointer',
            padding: '8px 10px',
          }"
          @click="selectedMemoryId = selectedMemoryId === m.memory_id ? null : m.memory_id"
        >
          <div class="ew-between">
            <div class="ew-row">
              <span class="ew-pill" :class="m.pinned ? 'is-accent' : ''">{{ m.kind }}</span>
              <span class="ew-pill">{{ m.source_type }}</span>
              <span v-if="m.is_fallible" class="ew-pill is-warn">偏见/流言</span>
              <span class="ew-muted">{{ m.story_time }}</span>
            </div>
            <div class="ew-row" @click.stop>
              <button
                class="ew-btn"
                style="padding: 2px 8px"
                @click="emit('toggle-memory', m.memory_id, { pinned: !m.pinned })"
              >
                {{ m.pinned ? '★ 已铭刻' : '☆ 铭刻' }}
              </button>
              <button
                v-if="!immersive"
                class="ew-btn"
                style="padding: 2px 8px"
                @click="emit('toggle-memory', m.memory_id, { locked: !m.locked })"
              >
                {{ m.locked ? '🔒' : '解锁' }}
              </button>
            </div>
          </div>
          <div style="margin-top: 4px; font-size: 12px">{{ m.summary }}</div>
          <div v-if="m.source_detail" class="ew-muted" style="margin-top: 2px">
            来源：{{ m.source_detail }}
          </div>
        </article>
      </div>
    </div>
  </div>
</template>
