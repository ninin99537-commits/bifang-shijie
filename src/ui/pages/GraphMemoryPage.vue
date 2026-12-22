<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MemoryKind, MemoryRecord, Revision } from '@/storage/schema';
import { MEMORY_KIND_LABEL, MEMORY_SOURCE_LABEL } from '../labels';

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

// 沉浸见闻下看不到「信念结晶」：切视角时把筛选退回「全部」，避免留下一条永远空白的筛选
watch(
  () => props.immersive,
  (on) => {
    if (on && kindFilter.value === 'reflection') kindFilter.value = 'all';
  },
);

const npcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter((e) => e.kind === 'npc'),
);

const selectedMemory = computed(() =>
  props.memories.find((m) => m.memory_id === selectedMemoryId.value) ?? null,
);

type Highlight = 'none' | 'owner' | 'mentioned' | 'fallible';

/** 知情状态 → 人话。图例、节点提示、右侧名单共用这一份。 */
const HIGHLIGHT_LABEL: Record<Highlight, string> = {
  owner: '亲历或知情',
  fallible: '可能误会',
  mentioned: '被提及',
  none: '蒙在鼓里',
};

// 环形确定性布局：坐标用百分比，节点是带提示的名字，边是 SVG
const nodes = computed(() => {
  const list = npcs.value;
  const cx = 240;
  const cy = 140;
  const r = Math.min(105, Math.max(60, list.length * 16));
  return list.map((npc, i) => {
    const angle = (Math.PI * 2 * i) / Math.max(1, list.length) - Math.PI / 2;
    const x = cx + r * Math.cos(angle);
    const y = cy + r * Math.sin(angle);
    let highlight: Highlight = 'none';
    const mem = selectedMemory.value;
    if (mem) {
      if (mem.owner_ids.includes(npc.entity_id)) {
        highlight = mem.is_fallible ? 'fallible' : 'owner';
      } else if (mem.entity_ids.includes(npc.entity_id)) {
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

const KNOW_GROUPS = (Object.keys(HIGHLIGHT_LABEL) as Highlight[]).map((key) => ({
  key,
  label: HIGHLIGHT_LABEL[key],
}));

const knowGroups = computed(() =>
  KNOW_GROUPS.map((g) => ({
    ...g,
    names: nodes.value.filter((n) => n.highlight === g.key).map((n) => n.npc.name),
  })),
);

function toggleMemory(id: string): void {
  selectedMemoryId.value = selectedMemoryId.value === id ? null : id;
}
</script>

<template>
  <div class="ew-page">
    <header class="ew-head">
      <div>
        <h1>关系与记忆</h1>
        <p class="ew-sub">点一条记忆，看谁知道、谁误会、谁还蒙在鼓里。</p>
      </div>
    </header>

    <section class="ew-card">
      <h2 class="ew-h">关系与知情传播网</h2>
      <p v-if="nodes.length === 0" class="ew-empty">暂无人物节点</p>
      <div v-else class="ew-graph-wrap">
        <div class="ew-graph" role="group" aria-label="人物关系网">
          <svg viewBox="0 0 480 280" preserveAspectRatio="none" aria-hidden="true">
            <line
              v-for="edge in graphEdges"
              :key="edge.key"
              :x1="edge.x1"
              :y1="edge.y1"
              :x2="edge.x2"
              :y2="edge.y2"
            >
              <title>{{ edge.label || '关系' }}</title>
            </line>
          </svg>
          <span
            v-for="n in nodes"
            :key="n.npc.entity_id"
            class="ew-node"
            :class="n.highlight === 'none' ? '' : `is-${n.highlight}`"
            :style="{ left: `${(n.x / 480) * 100}%`, top: `${(n.y / 280) * 100}%` }"
            :title="`${n.npc.name} · ${HIGHLIGHT_LABEL[n.highlight]}`"
          >
            {{ n.npc.name.slice(0, 3) }}
          </span>
        </div>
        <div class="ew-graph-side">
          <template v-if="selectedMemory">
            <p class="ew-lead">{{ selectedMemory.summary }}</p>
            <dl class="ew-kv">
              <template v-for="g in knowGroups" :key="g.key">
                <dt>{{ g.label }}</dt>
                <dd>{{ g.names.length ? g.names.join('、') : '—' }}</dd>
              </template>
            </dl>
          </template>
          <p v-else class="ew-note">
            点下方任意一条记忆，这里会列出谁亲历、谁误会、谁只是被提到、谁还蒙在鼓里。
          </p>
          <div class="ew-legend">
            <span><i class="is-owner" />亲历或知情</span>
            <span><i class="is-fallible" />可能误会</span>
            <span><i class="is-mentioned" />被提及</span>
            <span><i />蒙在鼓里</span>
          </div>
        </div>
      </div>
    </section>

    <section v-if="disclosures.length > 0" class="ew-card">
      <h2 class="ew-h">延迟揭晓边</h2>
      <p class="ew-note">到达揭晓序之前，关联的两端互不串名。</p>
      <div v-for="d in disclosures" :key="d.edge_id" class="ew-change">
        <div class="ew-row">
          <strong>{{ entityName(d.subject_id) }}</strong>
          <span class="ew-pill is-accent">{{ d.relation }}</span>
          <strong>{{ entityName(d.object_id) }}</strong>
          <span class="ew-muted">揭晓序 ≥ {{ d.reveal_order }}</span>
        </div>
        <button
          type="button"
          class="ew-btn ew-btn-sm"
          :aria-pressed="d.locked"
          @click="emit('toggle-disclosure-lock', d.edge_id)"
        >
          {{ d.locked ? '已锁' : '锁定' }}
        </button>
      </div>
    </section>

    <section class="ew-card">
      <div class="ew-head-row">
        <h2 class="ew-h">统一记忆库<span class="ew-count">{{ visibleMemories.length }}</span></h2>
        <div class="ew-toolbar">
          <div class="ew-search">
            <input
              v-model="query"
              class="ew-input"
              type="search"
              name="memory-query"
              autocomplete="off"
              aria-label="搜索记忆"
              placeholder="搜索记忆、来源或概念"
            />
            <button
              type="button"
              class="ew-clear"
              :class="{ 'is-on': query }"
              :tabindex="query ? 0 : -1"
              aria-label="清空搜索"
              @click="query = ''"
            >
              <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M5 5l6 6M11 5l-6 6" />
              </svg>
            </button>
          </div>
          <select v-model="kindFilter" class="ew-select" aria-label="按类型筛选">
            <option value="all">全部类型</option>
            <option
              v-for="(label, kind) in MEMORY_KIND_LABEL"
              :key="kind"
              :value="kind"
              :disabled="immersive && kind === 'reflection'"
            >
              {{ label }}
            </option>
          </select>
        </div>
      </div>

      <p v-if="visibleMemories.length === 0" class="ew-empty">暂无匹配记忆</p>
      <div v-else class="ew-stack">
        <article
          v-for="m in visibleMemories"
          :key="m.memory_id"
          class="ew-mem"
          :class="{ 'is-active': selectedMemoryId === m.memory_id }"
        >
          <div class="ew-mem-head">
            <span class="ew-pill" :class="m.pinned ? 'is-accent' : ''">{{ MEMORY_KIND_LABEL[m.kind] }}</span>
            <span class="ew-pill">{{ MEMORY_SOURCE_LABEL[m.source_type] }}</span>
            <span v-if="m.is_fallible" class="ew-pill is-warn">可能带偏见</span>
            <span class="ew-muted">{{ m.story_time }}</span>
            <span class="ew-mem-actions">
              <button
                type="button"
                class="ew-btn ew-btn-sm"
                :aria-pressed="m.pinned"
                @click="emit('toggle-memory', m.memory_id, { pinned: !m.pinned })"
              >
                {{ m.pinned ? '已铭刻' : '铭刻' }}
              </button>
              <button
                v-if="!immersive"
                type="button"
                class="ew-btn ew-btn-sm"
                :aria-pressed="m.locked"
                @click="emit('toggle-memory', m.memory_id, { locked: !m.locked })"
              >
                {{ m.locked ? '已锁' : '锁定' }}
              </button>
            </span>
          </div>
          <button
            type="button"
            class="ew-mem-toggle"
            :aria-pressed="selectedMemoryId === m.memory_id"
            @click="toggleMemory(m.memory_id)"
          >
            {{ m.summary }}
            <span v-if="m.source_detail" class="ew-mem-source">来源：{{ m.source_detail }}</span>
          </button>
        </article>
      </div>
    </section>
  </div>
</template>
