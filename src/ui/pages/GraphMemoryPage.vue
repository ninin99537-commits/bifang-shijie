<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { EntityRecord, MemoryKind, MemoryRecord, RelationEdge, Revision } from '@/storage/schema';
import {
  ENTITY_STATUS_CLASS,
  ENTITY_STATUS_LABEL,
  MEMORY_KIND_LABEL,
  MEMORY_SOURCE_LABEL,
  relationLabel,
} from '../labels';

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
const focusedId = ref<string | null>(null);
const knowCardEl = ref<HTMLElement | null>(null);
const panelEl = ref<HTMLElement | null>(null);

// 沉浸见闻下看不到「信念结晶」：切视角时把筛选退回「全部」，避免留下一条永远空白的筛选
watch(
  () => props.immersive,
  (on) => {
    if (on && kindFilter.value === 'reflection') kindFilter.value = 'all';
  },
);

/** 结果都出现在页面上方的卡片里：点选后把结果滚进视野，免得手机上点了没反应 */
function reveal(el: HTMLElement | null): void {
  if (!el) return;
  el.scrollIntoView({
    block: 'nearest',
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });
}

watch(selectedMemoryId, async () => {
  await nextTick();
  reveal(knowCardEl.value);
});

watch(focusedId, async () => {
  await nextTick();
  reveal(panelEl.value);
});

const npcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter((e): e is EntityRecord => e.kind === 'npc'),
);
/** 关系网节点同时包含人物与活跃组织，形成真正的全实体社交/阵营网络 */
const graphEntities = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter(
    (e): e is EntityRecord =>
      (e.kind === 'npc' && e.status !== 'archived') ||
      (e.kind === 'faction' && e.status === 'active'),
  ),
);
const relations = computed(() => props.revision?.snapshot.relations ?? []);

/** 与主角的那条关系：关系网的排序、连线与人物面板都用它 */
function relToPlayer(npc: EntityRecord): RelationEdge | undefined {
  return relations.value.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER');
}

/** 沉浸见闻下不给玩家看信念结晶 */
function playerCanSee(m: MemoryRecord): boolean {
  return !props.immersive || m.kind !== 'reflection';
}

const visibleMemories = computed(() => {
  const q = query.value.trim().toLowerCase();
  return props.memories
    .filter((m) => {
      if (!playerCanSee(m)) return false;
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

/** 当前这条记忆：点过的那条；没点过就是最新的一条，页面一进来就有内容可看 */
const activeMemory = computed(
  () =>
    visibleMemories.value.find((m) => m.memory_id === selectedMemoryId.value) ??
    visibleMemories.value[0] ??
    null,
);

// ── 知情：四档泳道 ────────────────────────────────────────────
type Know = 'owner' | 'fallible' | 'mentioned' | 'none';

const KNOW_LABEL: Record<Know, string> = {
  owner: '亲历或知情',
  fallible: '可能误会',
  mentioned: '被提及',
  none: '蒙在鼓里',
};
const KNOW_ORDER: Know[] = ['owner', 'fallible', 'mentioned', 'none'];

function knowOf(npc: EntityRecord, mem: MemoryRecord | null): Know {
  if (!mem) return 'none';
  if (mem.owner_ids.includes(npc.entity_id)) return mem.is_fallible ? 'fallible' : 'owner';
  if (mem.entity_ids.includes(npc.entity_id)) return 'mentioned';
  return 'none';
}

const lanes = computed(() =>
  KNOW_ORDER.map((key) => ({
    key,
    label: KNOW_LABEL[key],
    people: npcs.value.filter((n) => knowOf(n, activeMemory.value) === key),
  })),
);

// ── 关系网：你在正中，人物按与你的远近顺时针排一圈 ──────────────
const NODE_W = 72; // 人物按钮宽（头像加名字）
const NODE_H = 61; // 人物按钮高
const CHORD = Math.ceil(Math.hypot(NODE_W, NODE_H)) + 2; // 相邻圆心距下限：大于按钮对角线，头像框才不会互相压住
const NODE_BOX = 96; // 画布四周留的余量

/** 远近用关系值衡量：恋爱轴优先，否则立场轴；没有关系的人排到最后 */
function closeness(npc: EntityRecord): number {
  const rel = relToPlayer(npc);
  if (!rel) return -1;
  return npc.romance_enabled ? (rel.affection_value ?? 0) : (rel.stance_value ?? 50);
}

const ringed = computed(() =>
  [...graphEntities.value].sort(
    (a, b) => closeness(b) - closeness(a) || a.name.localeCompare(b.name, 'zh-Hans-CN'),
  ),
);

/** 半径按「相邻圆心距 ≥ CHORD」反推；圆心与环上的人也不能压住，所以再兜一个下限 */
const radius = computed(() => {
  const n = ringed.value.length;
  if (n <= 1) return CHORD;
  return Math.max(CHORD, CHORD / (2 * Math.sin(Math.PI / n)));
});
const side = computed(() => Math.round(radius.value * 2 + NODE_BOX));
const center = computed(() => side.value / 2);

const nodes = computed(() =>
  ringed.value.map((npc, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, ringed.value.length);
    return {
      npc,
      x: center.value + radius.value * Math.cos(angle),
      y: center.value + radius.value * Math.sin(angle),
    };
  }),
);

const nodeById = computed(() => new Map(nodes.value.map((n) => [n.npc.entity_id, n])));

interface NetEdge {
  key: string;
  a: string;
  b: string;
  label: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 连线两端各缩进一个头像半径，不压在头像上；箭头指向关系里的 to 方 */
const edges = computed<NetEdge[]>(() => {
  const out: NetEdge[] = [];
  const pad = 26;
  const link = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    a: string,
    b: string,
    label: string,
  ) => {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len <= pad * 2) return;
    const ux = dx / len;
    const uy = dy / len;
    out.push({
      key: `${a}->${b}#${out.length}`,
      a,
      b,
      label,
      x1: ax + ux * pad,
      y1: ay + uy * pad,
      x2: bx - ux * pad,
      y2: by - uy * pad,
    });
  };
  const me = { x: center.value, y: center.value };
  for (const rel of relations.value) {
    const fromMe = rel.from_id === 'PLAYER';
    const toMe = rel.to_id === 'PLAYER';
    const label = [rel.relation_type ? `[${rel.relation_type}]` : '', rel.summary]
      .filter(Boolean)
      .join(' ');
    if (fromMe || toMe) {
      const other = nodeById.value.get(fromMe ? rel.to_id : rel.from_id);
      if (!other) continue;
      if (fromMe) link(me.x, me.y, other.x, other.y, rel.from_id, rel.to_id, label);
      else link(other.x, other.y, me.x, me.y, rel.from_id, rel.to_id, label);
      continue;
    }
    const a = nodeById.value.get(rel.from_id);
    const b = nodeById.value.get(rel.to_id);
    if (!a || !b) continue;
    link(a.x, a.y, b.x, b.y, rel.from_id, rel.to_id, label);
  }
  return out;
});

function nameOf(id: string): string {
  if (id === 'PLAYER') return '你';
  return props.revision?.snapshot.entities.find((e) => e.entity_id === id)?.name ?? id;
}

/** 图上每条线的文字版：没人被点中时，右侧就列这份往来一览 */
const relationRows = computed(() =>
  edges.value.map((e) => ({ key: e.key, from: nameOf(e.a), to: nameOf(e.b), summary: e.label })),
);

const focused = computed(
  () => graphEntities.value.find((n) => n.entity_id === focusedId.value) ?? null,
);

/** 聚焦某个人时，与他有往来的人保持醒目，其余退后 */
const linkedIds = computed(() => {
  const set = new Set<string>();
  const me = focused.value;
  if (!me) return set;
  set.add(me.entity_id);
  for (const e of edges.value) {
    if (e.a === me.entity_id) set.add(e.b);
    if (e.b === me.entity_id) set.add(e.a);
  }
  return set;
});

function nodeClass(npc: EntityRecord): Record<string, boolean> {
  return {
    'is-away': npc.status !== 'active',
    'is-dim': Boolean(focused.value) && !linkedIds.value.has(npc.entity_id),
  };
}

function edgeClass(e: NetEdge): Record<string, boolean> {
  const hot = Boolean(focused.value) && (e.a === focusedId.value || e.b === focusedId.value);
  return { 'is-hot': hot, 'is-dim': Boolean(focused.value) && !hot };
}

function toggleFocus(entityId: string): void {
  focusedId.value = focusedId.value === entityId ? null : entityId;
}

// ── 人物面板 ──────────────────────────────────────────────────
const focusedPlayerRel = computed(() => (focused.value ? relToPlayer(focused.value) : undefined));
const focusedLabel = computed(() =>
  focused.value
    ? relationLabel(focusedPlayerRel.value, Boolean(focused.value.romance_enabled), props.immersive)
    : '',
);

const focusedPeers = computed(() => {
  const me = focused.value;
  if (!me) return [];
  return relations.value
    .filter(
      (r) =>
        (r.from_id === me.entity_id && r.to_id !== 'PLAYER') ||
        (r.to_id === me.entity_id && r.from_id !== 'PLAYER'),
    )
    .map((r) => {
      const outgoing = r.from_id === me.entity_id;
      const otherId = outgoing ? r.to_id : r.from_id;
      const mods = (r.modifiers ?? []).filter((m) => m.unresolved);
      return {
        key: `${r.from_id}->${r.to_id}`,
        direction: outgoing ? `→ ${nameOf(otherId)}` : `← ${nameOf(otherId)}`,
        relationType: r.relation_type ?? '',
        summary: r.summary,
        trust: !props.immersive && r.trust_value !== undefined ? r.trust_value : null,
        modifiers: mods,
      };
    });
});

const focusedPlayerModifiers = computed(() =>
  (focusedPlayerRel.value?.modifiers ?? []).filter((m) => m.unresolved),
);

const focusedOwned = computed(() => {
  const me = focused.value;
  if (!me) return [];
  return props.memories
    .filter((m) => playerCanSee(m) && m.owner_ids.includes(me.entity_id))
    .slice()
    .reverse();
});

const focusedMentioned = computed(() => {
  const me = focused.value;
  if (!me) return [];
  return props.memories
    .filter(
      (m) =>
        playerCanSee(m) && !m.owner_ids.includes(me.entity_id) && m.entity_ids.includes(me.entity_id),
    )
    .slice()
    .reverse();
});

const disclosures = computed(() => {
  const order = props.revision?.story_order ?? 0;
  return (props.revision?.snapshot.disclosure_edges ?? []).filter(
    (d) => !props.immersive || d.reveal_order <= order,
  );
});

/** 来源里若已经带着时刻，就不重复显示一遍 */
function sourceText(m: MemoryRecord): string {
  const detail = m.source_detail.trim();
  const time = m.story_time.trim();
  if (!detail) return '';
  return time && detail.startsWith(time) ? detail.slice(time.length).trim() : detail;
}
</script>

<template>
  <div class="ew-page">
    <header class="ew-head">
      <div>
        <h1>关系与记忆</h1>
        <p class="ew-sub">你在正中，人物按与你的远近排开；点一个人或一条记忆，看谁和谁有往来、谁知道什么。</p>
      </div>
    </header>

    <!-- 关系网 -->
    <section class="ew-card">
      <h2 class="ew-h">关系网</h2>
      <p v-if="nodes.length === 0" class="ew-empty">
        暂无人物。跑一轮推演后，这里会出现人物与他们的往来。
      </p>
      <div v-else class="ew-net-wrap">
        <div class="ew-net">
          <div class="ew-net-canvas" :style="{ width: `${side}px`, height: `${side}px` }">
            <svg :viewBox="`0 0 ${side} ${side}`" aria-hidden="true">
              <defs>
                <marker
                  id="ew-net-arrow"
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M0 0.5 7 4 0 7.5z" />
                </marker>
              </defs>
              <circle class="ew-net-ring" :cx="center" :cy="center" :r="radius" />
              <line
                v-for="e in edges"
                :key="e.key"
                class="ew-net-edge"
                :class="edgeClass(e)"
                :x1="e.x1"
                :y1="e.y1"
                :x2="e.x2"
                :y2="e.y2"
                marker-end="url(#ew-net-arrow)"
              >
                <title>{{ e.label || '关系' }}</title>
              </line>
            </svg>

            <div class="ew-net-node is-me" :style="{ left: `${center}px`, top: `${center}px` }">
              <span class="ew-avatar ew-avatar-fallback" aria-hidden="true">你</span>
              <span class="ew-net-name">你</span>
            </div>

            <button
              v-for="n in nodes"
              :key="n.npc.entity_id"
              type="button"
              class="ew-net-node"
              :class="nodeClass(n.npc)"
              :style="{ left: `${n.x}px`, top: `${n.y}px` }"
              :title="n.npc.name"
              :aria-pressed="focusedId === n.npc.entity_id"
              @click="toggleFocus(n.npc.entity_id)"
            >
              <img
                v-if="n.npc.avatar_ref"
                :src="n.npc.avatar_ref"
                class="ew-avatar"
                width="40"
                height="40"
                alt=""
              />
              <span v-else class="ew-avatar ew-avatar-fallback" aria-hidden="true">
                {{ n.npc.name.slice(0, 1) }}
              </span>
              <span class="ew-net-name">{{ n.npc.name }}</span>
            </button>
          </div>
        </div>

        <aside
          ref="panelEl"
          class="ew-net-panel"
          :aria-label="focused ? `${focused.name} 的关系与知情` : '人物详情'"
        >
          <template v-if="focused">
            <div class="ew-person-head">
              <img
                v-if="focused.avatar_ref"
                :src="focused.avatar_ref"
                class="ew-avatar ew-avatar-lg"
                width="56"
                height="56"
                alt=""
              />
              <span v-else class="ew-avatar ew-avatar-lg ew-avatar-fallback" aria-hidden="true">
                {{ focused.name.slice(0, 1) }}
              </span>
              <div>
                <h3 class="ew-net-title">{{ focused.name }}</h3>
                <p class="ew-note">{{ focused.identity_anchor || '暂无身份锚点' }}</p>
                <div class="ew-row">
                  <span class="ew-pill" :class="ENTITY_STATUS_CLASS[focused.status]">
                    {{ ENTITY_STATUS_LABEL[focused.status] }}
                  </span>
                  <span v-if="focusedLabel" class="ew-pill is-accent">{{ focusedLabel }}</span>
                </div>
              </div>
            </div>

            <dl class="ew-kv">
              <dt>与你</dt>
              <dd>{{ focusedPlayerRel?.summary || '暂无往来记录' }}</dd>
            </dl>
            <div v-if="focusedPlayerModifiers.length > 0" class="ew-row">
              <span
                v-for="mod in focusedPlayerModifiers"
                :key="mod.modifier_id"
                class="ew-pill"
                :class="mod.polarity === 'negative' ? 'is-warn' : mod.polarity === 'positive' ? 'is-ok' : ''"
              >
                {{ mod.label }}
              </span>
            </div>

            <div v-if="focusedPeers.length > 0">
              <h4 class="ew-block-title">非对称人际与阵营网</h4>
              <div v-for="p in focusedPeers" :key="p.key" class="ew-thread">
                <div class="ew-row">
                  <b>{{ p.direction }}</b>
                  <span v-if="p.relationType" class="ew-pill">{{ p.relationType }}</span>
                  <span v-if="p.trust !== null" class="ew-muted">信任 {{ p.trust }}</span>
                </div>
                <p>{{ p.summary || '—' }}</p>
                <div v-if="p.modifiers.length > 0" class="ew-row">
                  <span
                    v-for="mod in p.modifiers"
                    :key="mod.modifier_id"
                    class="ew-pill"
                    :class="mod.polarity === 'negative' ? 'is-warn' : mod.polarity === 'positive' ? 'is-ok' : ''"
                  >
                    {{ mod.label }}
                  </span>
                </div>
              </div>
            </div>

            <div v-if="focusedOwned.length > 0">
              <h4 class="ew-block-title">他知道的事<span class="ew-count">{{ focusedOwned.length }}</span></h4>
              <button
                v-for="m in focusedOwned"
                :key="m.memory_id"
                type="button"
                class="ew-net-mem"
                :aria-current="activeMemory?.memory_id === m.memory_id ? 'true' : undefined"
                @click="selectedMemoryId = m.memory_id"
              >
                {{ m.summary }}
                <span class="ew-mem-source">{{ MEMORY_KIND_LABEL[m.kind] }} · {{ m.story_time }}</span>
              </button>
            </div>

            <div v-if="focusedMentioned.length > 0">
              <h4 class="ew-block-title">
                只是被提到<span class="ew-count">{{ focusedMentioned.length }}</span>
              </h4>
              <button
                v-for="m in focusedMentioned"
                :key="m.memory_id"
                type="button"
                class="ew-net-mem"
                :aria-current="activeMemory?.memory_id === m.memory_id ? 'true' : undefined"
                @click="selectedMemoryId = m.memory_id"
              >
                {{ m.summary }}
                <span class="ew-mem-source">{{ MEMORY_KIND_LABEL[m.kind] }} · {{ m.story_time }}</span>
              </button>
            </div>

            <p v-if="focusedOwned.length === 0 && focusedMentioned.length === 0" class="ew-note">
              他还没被任何记忆提到。
            </p>
          </template>
          <template v-else>
            <div>
              <h3 class="ew-block-title">往来一览<span class="ew-count">{{ relationRows.length }}</span></h3>
              <p v-if="relationRows.length === 0" class="ew-note">还没有记录到任何往来。</p>
              <div v-for="r in relationRows" :key="r.key" class="ew-thread">
                <b>{{ r.from }} → {{ r.to }}</b>
                <p>{{ r.summary || '—' }}</p>
              </div>
            </div>
            <p class="ew-note">点图上任意一个人，看他与你的关系、他和谁有往来、他知道什么。</p>
          </template>
        </aside>
      </div>
    </section>

    <!-- 知情 -->
    <section ref="knowCardEl" class="ew-card">
      <h2 class="ew-h">谁知道这条记忆</h2>
      <template v-if="activeMemory">
        <p class="ew-lead">{{ activeMemory.summary }}</p>
        <p v-if="activeMemory.full_text" class="ew-note">{{ activeMemory.full_text }}</p>
        <p v-if="activeMemory.key_dialogue" class="ew-voice">原话：“{{ activeMemory.key_dialogue }}”</p>
        <div class="ew-row ew-net-meta">
          <span class="ew-pill" :class="activeMemory.pinned ? 'is-accent' : ''">
            {{ MEMORY_KIND_LABEL[activeMemory.kind] }}
          </span>
          <span class="ew-pill">{{ MEMORY_SOURCE_LABEL[activeMemory.source_type] }}</span>
          <span v-if="activeMemory.location" class="ew-pill">{{ activeMemory.location }}</span>
          <span v-if="activeMemory.is_fallible" class="ew-pill is-warn">可能带偏见</span>
          <span class="ew-muted">{{ activeMemory.story_time }}</span>
          <span v-if="sourceText(activeMemory)" class="ew-muted">{{ sourceText(activeMemory) }}</span>
        </div>
        <div v-if="activeMemory.propagation_path?.length" class="ew-thread">
          <b>知情传播链</b>
          <p v-for="(hop, idx) in activeMemory.propagation_path" :key="idx">
            {{ nameOf(hop.from_id) }} —[{{ hop.medium }}]→ {{ nameOf(hop.to_id)
            }}{{ hop.distorted ? '（已走样）' : '' }}{{ hop.story_time ? ` · ${hop.story_time}` : '' }}
          </p>
        </div>
        <div class="ew-lanes">
          <div v-for="lane in lanes" :key="lane.key" class="ew-lane">
            <div class="ew-lane-head">
              <span class="ew-lane-label">{{ lane.label }}</span>
              <span class="ew-count">{{ lane.people.length }}</span>
            </div>
            <div class="ew-lane-body" role="group" :aria-label="lane.label">
              <button
                v-for="p in lane.people"
                :key="p.entity_id"
                type="button"
                class="ew-chip-person"
                :class="{ 'is-away': p.status !== 'active' }"
                :aria-pressed="focusedId === p.entity_id"
                @click="toggleFocus(p.entity_id)"
              >
                <img
                  v-if="p.avatar_ref"
                  :src="p.avatar_ref"
                  class="ew-avatar ew-avatar-sm"
                  width="28"
                  height="28"
                  alt=""
                />
                <span v-else class="ew-avatar ew-avatar-sm ew-avatar-fallback" aria-hidden="true">
                  {{ p.name.slice(0, 1) }}
                </span>
                <span>{{ p.name }}</span>
              </button>
              <span v-if="lane.people.length === 0" class="ew-muted">—</span>
            </div>
          </div>
        </div>
      </template>
      <p v-else class="ew-empty">
        {{
          memories.length === 0
            ? '还没有记忆。跑一轮推演后，这里会分出谁亲历、谁误会、谁只是被提到、谁还蒙在鼓里。'
            : '当前筛选下没有可看的记忆，换个搜索词或类型试试。'
        }}
      </p>
    </section>

    <section v-if="disclosures.length > 0" class="ew-card">
      <h2 class="ew-h">延迟揭晓边</h2>
      <p class="ew-note">到达揭晓序之前，关联的两端互不串名。</p>
      <div v-for="d in disclosures" :key="d.edge_id" class="ew-change">
        <div class="ew-row">
          <strong>{{ nameOf(d.subject_id) }}</strong>
          <span class="ew-pill is-accent">{{ d.relation }}</span>
          <strong>{{ nameOf(d.object_id) }}</strong>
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
              class="ew-clear ew-infield"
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
          :class="{ 'is-active': activeMemory?.memory_id === m.memory_id }"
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
            :aria-current="activeMemory?.memory_id === m.memory_id ? 'true' : undefined"
            @click="selectedMemoryId = m.memory_id"
          >
            {{ m.summary }}
            <span v-if="m.key_dialogue" class="ew-mem-source">原话：“{{ m.key_dialogue }}”</span>
            <span v-if="sourceText(m)" class="ew-mem-source">来源：{{ sourceText(m) }}</span>
          </button>
        </article>
      </div>
    </section>
  </div>
</template>
