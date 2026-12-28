<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import type { EntityRecord, MemoryKind, MemoryRecord, RelationEdge, Revision } from '@/storage/schema';
import {
  ENTITY_STATUS_CLASS,
  ENTITY_STATUS_LABEL,
  MEMORY_KIND_LABEL,
  MEMORY_SOURCE_LABEL,
  isEntityRomanceActive,
  relationLabel,
} from '../labels';

const props = defineProps<{
  revision: Revision | null;
  memories: MemoryRecord[];
  immersive: boolean;
  busy?: boolean;
}>();

const emit = defineEmits<{
  (e: 'toggle-memory', memoryId: string, patch: { pinned?: boolean; locked?: boolean }): void;
  (
    e: 'update-memory',
    memoryId: string,
    patch: Partial<
      Pick<
        MemoryRecord,
        'summary' | 'full_text' | 'key_dialogue' | 'location' | 'story_time' | 'kind' | 'owner_ids'
      >
    >,
  ): void;
  (e: 'delete-memory', memoryId: string): void;
  (
    e: 'add-memory',
    draft: {
      summary: string;
      full_text?: string;
      key_dialogue?: string;
      location?: string;
      story_time?: string;
      kind?: MemoryKind;
      pinned?: boolean;
      owner_ids?: string[];
    },
  ): void;
  (e: 'update-relation', fromId: string, toId: string, patch: { relation_type?: string; summary?: string }): void;
  (e: 'delete-relation', fromId: string, toId: string): void;
  (e: 'remove-relation-modifier', fromId: string, toId: string, modifierId: string): void;
  (e: 'toggle-disclosure-lock', edgeId: string): void;
}>();

const editingMemId = ref<string | null>(null);
const showInvalidated = ref(false);
const memDraft = ref<{
  summary: string;
  full_text: string;
  key_dialogue: string;
  location: string;
  story_time: string;
  kind: MemoryKind;
  pinned: boolean;
  owner_ids: string[];
}>({
  summary: '',
  full_text: '',
  key_dialogue: '',
  location: '',
  story_time: '',
  kind: 'chronicle',
  pinned: false,
  owner_ids: [],
});

function openMemEdit(m?: MemoryRecord): void {
  editingMemId.value = m ? m.memory_id : '__new__';
  memDraft.value = {
    summary: m?.summary ?? '',
    full_text: m?.full_text ?? '',
    key_dialogue: m?.key_dialogue ?? '',
    location: m?.location ?? '',
    story_time: m?.story_time ?? props.revision?.story_time ?? '',
    kind: m?.kind ?? 'chronicle',
    pinned: m?.pinned ?? false,
    owner_ids: [...(m?.owner_ids ?? [])],
  };
}

function toggleDraftOwner(entityId: string): void {
  if (memDraft.value.owner_ids.includes(entityId)) {
    memDraft.value.owner_ids = memDraft.value.owner_ids.filter((id) => id !== entityId);
  } else {
    memDraft.value.owner_ids = [...memDraft.value.owner_ids, entityId];
  }
}

function saveMemEdit(): void {
  if (!memDraft.value.summary.trim()) return;
  if (editingMemId.value === '__new__') {
    emit('add-memory', {
      summary: memDraft.value.summary.trim(),
      full_text: memDraft.value.full_text.trim() || undefined,
      key_dialogue: memDraft.value.key_dialogue.trim() || undefined,
      location: memDraft.value.location.trim() || undefined,
      story_time: memDraft.value.story_time.trim() || undefined,
      kind: memDraft.value.kind,
      pinned: memDraft.value.pinned,
      owner_ids: memDraft.value.owner_ids.length > 0 ? [...memDraft.value.owner_ids] : undefined,
    });
  } else if (editingMemId.value) {
    emit('update-memory', editingMemId.value, {
      summary: memDraft.value.summary.trim(),
      full_text: memDraft.value.full_text.trim(),
      key_dialogue: memDraft.value.key_dialogue.trim(),
      location: memDraft.value.location.trim(),
      story_time: memDraft.value.story_time.trim(),
      kind: memDraft.value.kind,
      owner_ids: [...memDraft.value.owner_ids],
    });
  }
  editingMemId.value = null;
}

const editingRelKey = ref<string | null>(null);
const relDraft = ref({ fromId: '', toId: '', relation_type: '', summary: '' });

function openRelEdit(fromId: string, toId: string, relationType: string, summary: string): void {
  editingRelKey.value = `${fromId}->${toId}`;
  relDraft.value = { fromId, toId, relation_type: relationType, summary };
}

function saveRelEdit(): void {
  emit('update-relation', relDraft.value.fromId, relDraft.value.toId, {
    relation_type: relDraft.value.relation_type.trim() || undefined,
    summary: relDraft.value.summary.trim(),
  });
  editingRelKey.value = null;
}

const query = ref('');
const debouncedQuery = ref('');
let queryDebounceTimer: ReturnType<typeof setTimeout> | null = null;
const MEMORY_PAGE_SIZE = 50;
const memoryPageLimit = ref(MEMORY_PAGE_SIZE);
watch(query, (val) => {
  if (queryDebounceTimer) clearTimeout(queryDebounceTimer);
  queryDebounceTimer = setTimeout(() => {
    debouncedQuery.value = val;
    memoryPageLimit.value = MEMORY_PAGE_SIZE;
  }, 150);
});
onUnmounted(() => {
  if (queryDebounceTimer) clearTimeout(queryDebounceTimer);
});

const kindFilter = ref<'all' | MemoryKind>('all');
watch(kindFilter, () => {
  memoryPageLimit.value = MEMORY_PAGE_SIZE;
});
const selectedMemoryId = ref<string | null>(null);
const knowCardEl = ref<HTMLElement | null>(null);
const panelEl = ref<HTMLElement | null>(null);

// 沉浸见闻下看不到「信念结晶」和已失效旧账：切视角时归位筛选
watch(
  () => props.revision?.chat_id,
  () => {
    editingMemId.value = null;
    editingRelKey.value = null;
  },
);

watch(
  () => props.immersive,
  (on) => {
    if (on && kindFilter.value === 'reflection') kindFilter.value = 'all';
    if (on) showInvalidated.value = false;
  },
);

/** 结果都出现在页面上方的卡片里：点选后把结果滚进视野，免得手机上点了没反应 */
function reveal(el: HTMLElement | null): void {
  if (!el) return;
  const reduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({
    block: 'nearest',
    behavior: reduced ? 'auto' : 'smooth',
  });
}

watch(selectedMemoryId, async () => {
  await nextTick();
  reveal(knowCardEl.value);
});

const npcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter(
    (e): e is EntityRecord =>
      e.kind === 'npc' && e.status !== 'archived' && (!props.immersive || e.visibility !== 'secret'),
  ),
);
/** 关系网节点同时包含人物与活跃组织（沉浸见闻下屏蔽保密人物与保密组织），形成真正的全实体社交/阵营网络 */
const graphEntities = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter(
    (e): e is EntityRecord =>
      ((e.kind === 'npc' && e.status !== 'archived') ||
        (e.kind === 'faction' && e.status === 'active')) &&
      (!props.immersive || e.visibility !== 'secret'),
  ),
);
const entityById = computed(
  () => new Map((props.revision?.snapshot.entities ?? []).map((e) => [e.entity_id, e])),
);
const graphEntityById = computed(
  () => new Map(graphEntities.value.map((e) => [e.entity_id, e])),
);
const relations = computed(() =>
  (props.revision?.snapshot.relations ?? []).filter(
    (r) => !props.immersive || r.visibility !== 'secret',
  ),
);

/** 与主角的那条关系：关系网的排序、连线与人物面板都用它 */
function relToPlayer(npc: EntityRecord): RelationEdge | undefined {
  return relations.value.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER');
}

function isInvalidatedMem(m: MemoryRecord): boolean {
  return (m.invalidated_rev_ids?.length ?? 0) > 0;
}

const invalidatedCount = computed(() =>
  props.memories.filter((m) => isInvalidatedMem(m)).length,
);

/** 沉浸见闻下屏蔽信念结晶、保密记忆与已推翻失效旧账；上帝视角可按需开关查看已失效旧账 */
function playerCanSee(m: MemoryRecord, allowInvalidated = false): boolean {
  if (isInvalidatedMem(m)) {
    return !props.immersive && allowInvalidated;
  }
  if (!props.immersive) return true;
  return m.kind !== 'reflection' && m.visibility !== 'secret';
}

const visibleMemories = computed(() => {
  const q = debouncedQuery.value.trim().toLowerCase();
  return props.memories
    .filter((m) => {
      if (!playerCanSee(m, showInvalidated.value)) return false;
      if (kindFilter.value !== 'all' && m.kind !== kindFilter.value) return false;
      if (!q) return true;
      return (
        m.summary.toLowerCase().includes(q) ||
        (m.full_text?.toLowerCase().includes(q) ?? false) ||
        (m.key_dialogue?.toLowerCase().includes(q) ?? false) ||
        m.source_detail.toLowerCase().includes(q) ||
        m.concepts.some((c) => c.toLowerCase().includes(q))
      );
    })
    .slice()
    .reverse();
});
const pagedMemories = computed(() => visibleMemories.value.slice(0, memoryPageLimit.value));
const remainingMemoryCount = computed(() =>
  Math.max(0, visibleMemories.value.length - pagedMemories.value.length),
);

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

function entityIdSet(e: EntityRecord): Set<string> {
  return new Set([e.entity_id, ...(e.merged_from_ids ?? [])]);
}

function knowOf(npc: EntityRecord, mem: MemoryRecord | null): Know {
  if (!mem) return 'none';
  const ids = entityIdSet(npc);
  if (mem.owner_ids.some((id) => ids.has(id))) return mem.is_fallible ? 'fallible' : 'owner';
  if (mem.entity_ids.some((id) => ids.has(id))) return 'mentioned';
  return 'none';
}

const lanes = computed(() =>
  KNOW_ORDER.map((key) => ({
    key,
    label: KNOW_LABEL[key],
    people: npcs.value.filter((n) => knowOf(n, activeMemory.value) === key),
  })),
);

// ── 关系网：以当前这个人为中心，只画他这一圈往来 ────────────────
const NODE_W = 72; // 人物按钮宽（头像加名字）
const NODE_H = 61; // 人物按钮高
const CHORD = Math.ceil(Math.hypot(NODE_W, NODE_H)) + 2; // 相邻圆心距下限：大于按钮对角线，头像框才不会互相压住
const NODE_BOX = 96; // 画布四周留的余量
const MAX_NEIGHBORS_WIDE = 14; // 宽屏一圈最多放 14 个
const MAX_NEIGHBORS_NARROW = 7; // 窄屏画布放不下 14 个，只画最亲近的 7 个
const ROWS_PREVIEW = 12; // 面板里往来一览默认显示的条数
const FOCUSED_MEM_PREVIEW = 10; // 人物面板里「他知道的事 / 被提到」默认显示条数

/** 窄屏少画几个，画布才不用横向滚动；切窗口宽度时跟着变 */
const narrowMq =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 900px)')
    : null;
const isNarrow = ref(narrowMq?.matches ?? false);
const onNarrow = (e: MediaQueryListEvent) => {
  isNarrow.value = e.matches;
};
narrowMq?.addEventListener('change', onNarrow);
onUnmounted(() => narrowMq?.removeEventListener('change', onNarrow));

const maxNeighbors = computed(() => (isNarrow.value ? MAX_NEIGHBORS_NARROW : MAX_NEIGHBORS_WIDE));

/** 默认以你为中心；点你圈子里的人或组织，就换成它以它为中心 */
const centerId = ref<string>('PLAYER');
const showAllRows = ref(false);
const showAllOwned = ref(false);
const showAllMentioned = ref(false);

interface NetNode {
  id: string;
  name: string;
  entity: EntityRecord | null; // null 表示「你」
}

function nodeOf(id: string): NetNode | null {
  if (id === 'PLAYER') return { id, name: '你', entity: null };
  const e = graphEntityById.value.get(id);
  return e ? { id, name: e.name, entity: e } : null;
}

/** 与中心有往来的全部节点：按关系值从近到远，没有关系值的排后面，再按名字 */
const neighbors = computed<NetNode[]>(() => {
  const id = centerId.value;
  const best = new Map<string, number>();
  for (const r of relations.value) {
    const other = r.from_id === id ? r.to_id : r.to_id === id ? r.from_id : null;
    if (!other || other === id || !nodeOf(other)) continue;
    const v = r.affection_value ?? r.stance_value ?? r.trust_value ?? -1;
    best.set(other, Math.max(best.get(other) ?? -1, v));
  }
  return [...best.keys()]
    .map((k) => nodeOf(k) as NetNode)
    .sort(
      (a, b) =>
        (best.get(b.id) ?? -1) - (best.get(a.id) ?? -1) ||
        a.name.localeCompare(b.name, 'zh-Hans-CN'),
    );
});

const shownNeighbors = computed(() => neighbors.value.slice(0, maxNeighbors.value));
const hiddenCount = computed(() => Math.max(0, neighbors.value.length - maxNeighbors.value));
const centerNode = computed<NetNode>(
  () => nodeOf(centerId.value) ?? { id: 'PLAYER', name: '你', entity: null },
);

/** 「你」没有任何直接往来时，给几个往来最多的人/组织当入口；点它就以它为中心 */
const hubs = computed(() => {
  const degree = new Map<string, number>();
  for (const r of relations.value) {
    if (!nodeOf(r.from_id) || !nodeOf(r.to_id)) continue;
    degree.set(r.from_id, (degree.get(r.from_id) ?? 0) + 1);
    degree.set(r.to_id, (degree.get(r.to_id) ?? 0) + 1);
  }
  return [...degree.entries()]
    .filter(([id]) => id !== 'PLAYER')
    .sort((a, b) => b[1] - a[1] || nameOf(a[0]).localeCompare(nameOf(b[0]), 'zh-Hans-CN'))
    .slice(0, 6)
    .flatMap(([id, n]) => {
      const node = nodeOf(id);
      return node ? [{ ...node, degree: n }] : [];
    });
});

/** 以你为中心、但你一个直接往来都没有：图区域换成空状态与入口 */
const centerIsEmptyPlayer = computed(
  () => centerId.value === 'PLAYER' && shownNeighbors.value.length === 0,
);

/** 半径按「相邻圆心距 ≥ CHORD」反推；圆心与环上的人也不能压住，所以再兜一个下限 */
const radius = computed(() => {
  const n = shownNeighbors.value.length;
  if (n <= 1) return CHORD;
  return Math.max(CHORD, CHORD / (2 * Math.sin(Math.PI / n)));
});
const side = computed(() => Math.round(radius.value * 2 + NODE_BOX));
const center = computed(() => side.value / 2);

const nodes = computed(() =>
  shownNeighbors.value.map((node, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, shownNeighbors.value.length);
    return {
      ...node,
      x: center.value + radius.value * Math.cos(angle),
      y: center.value + radius.value * Math.sin(angle),
    };
  }),
);

const nodePosMap = computed(() => {
  const map = new Map<string, { x: number; y: number }>();
  map.set(centerId.value, { x: center.value, y: center.value });
  for (const n of nodes.value) {
    map.set(n.id, { x: n.x, y: n.y });
  }
  return map;
});

function posOf(id: string): { x: number; y: number } | null {
  return nodePosMap.value.get(id) ?? null;
}

interface NetEdge {
  key: string;
  a: string;
  b: string;
  label: string;
  d: string;
  hot: boolean; // 牵着中心的那几条
}

/** 连线两端各缩进一个头像半径，不压在头像上；轻微弧线比直线柔和；箭头指向关系里的 to 方 */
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
    hot: boolean,
  ) => {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len <= pad * 2) return;
    const ux = dx / len;
    const uy = dy / len;
    const x1 = ax + ux * pad;
    const y1 = ay + uy * pad;
    const x2 = bx - ux * pad;
    const y2 = by - uy * pad;
    const bow = Math.min(18, len * 0.12);
    const cx = (x1 + x2) / 2 - uy * bow;
    const cy = (y1 + y2) / 2 + ux * bow;
    out.push({
      key: `${a}->${b}#${out.length}`,
      a,
      b,
      label,
      hot,
      d: `M${x1.toFixed(1)} ${y1.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    });
  };
  for (const rel of relations.value) {
    const from = posOf(rel.from_id);
    const to = posOf(rel.to_id);
    if (!from || !to) continue;
    const label = [rel.relation_type ? `[${rel.relation_type}]` : '', rel.summary]
      .filter(Boolean)
      .join(' ');
    const hot = rel.from_id === centerId.value || rel.to_id === centerId.value;
    link(from.x, from.y, to.x, to.y, rel.from_id, rel.to_id, label, hot);
  }
  return out;
});

function nameOf(id: string): string {
  if (id === 'PLAYER') return '你';
  return entityById.value.get(id)?.name ?? id;
}

/** 面板里那份往来一览：中心这个人的全部往来（图上只画了最亲近的一圈） */
const relationRows = computed(() => {
  const id = centerId.value;
  return relations.value
    .filter((r) => {
      if (r.from_id !== id && r.to_id !== id) return false;
      const otherId = r.from_id === id ? r.to_id : r.from_id;
      return Boolean(nodeOf(otherId));
    })
    .map((r, i) => {
      const outgoing = r.from_id === id;
      const otherId = outgoing ? r.to_id : r.from_id;
      return {
        key: `${r.from_id}->${r.to_id}#${i}`,
        fromId: r.from_id,
        toId: r.to_id,
        direction: `${outgoing ? '→' : '←'} ${nameOf(otherId)}`,
        relationType: r.relation_type ?? '',
        summary: r.summary,
        trust: !props.immersive && r.trust_value !== undefined ? r.trust_value : null,
      };
    });
});

const visibleRows = computed(() =>
  showAllRows.value ? relationRows.value : relationRows.value.slice(0, ROWS_PREVIEW),
);

const visiblePeers = computed(() =>
  showAllRows.value ? focusedPeers.value : focusedPeers.value.slice(0, ROWS_PREVIEW),
);

/** 面板主角：中心不是「你」时，就是那个人 */
const focused = computed(() =>
  centerId.value === 'PLAYER'
    ? null
    : (graphEntities.value.find((n) => n.entity_id === centerId.value) ?? null),
);

// 中心那个人被删档或归档后，回到「你」，不留一个空图
watch(graphEntities, (list) => {
  if (centerId.value !== 'PLAYER' && !list.some((e) => e.entity_id === centerId.value)) {
    centerId.value = 'PLAYER';
  }
});

function focusOn(id: string): void {
  centerId.value = id;
  showAllRows.value = false;
  showAllOwned.value = false;
  showAllMentioned.value = false;
  editingRelKey.value = null;
}

// centerId 声明在下面，watch 必须放在它之后，否则 setup 阶段就踩进暂时性死区
watch(centerId, async () => {
  await nextTick();
  reveal(panelEl.value);
});

// ── 人物面板 ──────────────────────────────────────────────────
const focusedPlayerRel = computed(() => (focused.value ? relToPlayer(focused.value) : undefined));
const focusedLabel = computed(() =>
  focused.value ? relationLabel(focusedPlayerRel.value, isEntityRomanceActive(focused.value), props.immersive) : '',
);
const focusedPlayerSummary = computed(() => {
  const rel = focusedPlayerRel.value;
  if (rel?.summary?.trim()) return rel.summary.trim();
  const latestPt = [...(rel?.history_points ?? [])].reverse().find((p) => p.reason?.trim());
  if (latestPt) return `第 ${latestPt.floor} 楼（${latestPt.stage_label}）：${latestPt.reason}`;
  return focusedLabel.value || '暂无往来记录';
});

const focusedPeers = computed(() => {
  const me = focused.value;
  if (!me) return [];
  return relations.value
    .filter((r) => {
      const match = (r.from_id === me.entity_id && r.to_id !== 'PLAYER') || (r.to_id === me.entity_id && r.from_id !== 'PLAYER');
      if (!match || (props.immersive && r.visibility === 'secret')) return false;
      return Boolean(nodeOf(r.from_id === me.entity_id ? r.to_id : r.from_id));
    })
    .map((r) => {
      const outgoing = r.from_id === me.entity_id;
      const otherId = outgoing ? r.to_id : r.from_id;
      const mods = (r.modifiers ?? []).filter((m) => m.unresolved && (!props.immersive || m.visibility !== 'secret'));
      return {
        key: `${r.from_id}->${r.to_id}`, fromId: r.from_id, toId: r.to_id,
        direction: outgoing ? `→ ${nameOf(otherId)}` : `← ${nameOf(otherId)}`,
        relationType: r.relation_type ?? '', summary: r.summary,
        trust: !props.immersive && r.trust_value !== undefined ? r.trust_value : null, modifiers: mods,
      };
    });
});
const focusedPlayerModifiers = computed(() =>
  (focusedPlayerRel.value?.modifiers ?? []).filter((m) => m.unresolved && (!props.immersive || m.visibility !== 'secret')),
);

const visiblePropagationPath = computed(() => {
  const hops = activeMemory.value?.propagation_path ?? [];
  if (!props.immersive) return hops;
  // 沉浸见闻下仅展示涉及主角本人的已知传讯跳，屏蔽纯 NPC 间幕后传话链路
  return hops.filter(
    (h) =>
      (h.from_id === 'PLAYER' || h.to_id === 'PLAYER') &&
      (h.from_id === 'PLAYER' || Boolean(nodeOf(h.from_id))) &&
      (h.to_id === 'PLAYER' || Boolean(nodeOf(h.to_id))),
  );
});

const focusedOwned = computed(() => {
  const me = focused.value;
  if (!me) return [];
  const ids = entityIdSet(me);
  return props.memories
    .filter((m) => playerCanSee(m) && m.owner_ids.some((id) => ids.has(id)))
    .slice()
    .reverse();
});
const visibleFocusedOwned = computed(() =>
  showAllOwned.value ? focusedOwned.value : focusedOwned.value.slice(0, FOCUSED_MEM_PREVIEW),
);

const focusedMentioned = computed(() => {
  const me = focused.value;
  if (!me) return [];
  const ids = entityIdSet(me);
  return props.memories
    .filter(
      (m) =>
        playerCanSee(m) &&
        !m.owner_ids.some((id) => ids.has(id)) &&
        m.entity_ids.some((id) => ids.has(id)),
    )
    .slice()
    .reverse();
});
const visibleFocusedMentioned = computed(() =>
  showAllMentioned.value
    ? focusedMentioned.value
    : focusedMentioned.value.slice(0, FOCUSED_MEM_PREVIEW),
);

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
        <p class="ew-sub">以你为中心，只画你这一圈的往来；点你圈子里的人或组织，就换成它当中心。</p>
      </div>
    </header>

    <!-- 关系网 -->
    <section class="ew-card">
      <div class="ew-head-row">
        <h2 class="ew-h">关系网</h2>
        <button
          v-if="centerId !== 'PLAYER'"
          type="button"
          class="ew-btn ew-btn-sm"
          @click="focusOn('PLAYER')"
        >
          回到你
        </button>
      </div>
      <p v-if="graphEntities.length === 0" class="ew-empty">
        暂无人物。跑一轮推演后，这里会出现人物与他们的往来。
      </p>
      <div v-else class="ew-net-wrap">
        <div class="ew-net">
          <div v-if="centerIsEmptyPlayer" class="ew-net-empty">
            <p class="ew-empty">你还没有与任何人或组织建立直接往来。</p>
            <template v-if="hubs.length > 0">
              <p class="ew-note">先从往来最多的人或组织看起——点一个就换它当中心：</p>
              <div class="ew-row">
                <button
                  v-for="h in hubs"
                  :key="h.id"
                  type="button"
                  class="ew-chip-person"
                  @click="focusOn(h.id)"
                >
                  <img
                    v-if="h.entity?.avatar_ref"
                    :src="h.entity.avatar_ref"
                    class="ew-avatar ew-avatar-sm"
                    width="28"
                    height="28"
                    alt=""
                  />
                  <span v-else class="ew-avatar ew-avatar-sm ew-avatar-fallback" aria-hidden="true">
                    {{ h.name.slice(0, 1) }}
                  </span>
                  <span>{{ h.name }}</span>
                  <span class="ew-muted">{{ h.degree }} 条往来</span>
                </button>
              </div>
            </template>
          </div>
          <div v-else class="ew-net-canvas" :style="{ width: `${side}px`, height: `${side}px` }">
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
              <circle class="ew-net-ring-inner" :cx="center" :cy="center" :r="Math.round(radius * 0.56)" />
              <path
                v-for="e in edges"
                :key="e.key"
                class="ew-net-edge"
                :class="{ 'is-hot': e.hot, 'is-dim': !e.hot }"
                :d="e.d"
                marker-end="url(#ew-net-arrow)"
              >
                <title>{{ e.label || '关系' }}</title>
              </path>
            </svg>

            <div
              class="ew-net-node is-center"
              :class="{ 'is-me': centerNode.entity === null }"
              :style="{ left: `${center}px`, top: `${center}px` }"
            >
              <img
                v-if="centerNode.entity?.avatar_ref"
                :src="centerNode.entity.avatar_ref"
                class="ew-avatar"
                width="40"
                height="40"
                alt=""
              />
              <span v-else class="ew-avatar ew-avatar-fallback" aria-hidden="true">
                {{ centerNode.name.slice(0, 1) }}
              </span>
              <span class="ew-net-name">{{ centerNode.name }}</span>
            </div>

            <button
              v-for="n in nodes"
              :key="n.id"
              type="button"
              class="ew-net-node"
              :class="{ 'is-away': n.entity !== null && n.entity.status !== 'active' }"
              :style="{ left: `${n.x}px`, top: `${n.y}px` }"
              :title="`${n.name}：看他的往来`"
              @click="focusOn(n.id)"
            >
              <img
                v-if="n.entity?.avatar_ref"
                :src="n.entity.avatar_ref"
                class="ew-avatar"
                width="40"
                height="40"
                alt=""
              />
              <span v-else class="ew-avatar ew-avatar-fallback" aria-hidden="true">
                {{ n.name.slice(0, 1) }}
              </span>
              <span class="ew-net-name">{{ n.name }}</span>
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
              <dd>{{ focusedPlayerSummary }}</dd>
            </dl>
            <div v-if="focusedPlayerModifiers.length > 0" class="ew-row">
              <span
                v-for="mod in focusedPlayerModifiers"
                :key="mod.modifier_id"
                class="ew-pill"
                :class="mod.polarity === 'negative' ? 'is-warn' : mod.polarity === 'positive' ? 'is-ok' : ''"
              >
                {{ mod.label }}
                <button
                  type="button"
                  class="ew-pill-x"
                  :disabled="busy"
                  :aria-label="`移除印记 ${mod.label}`"
                  @click="emit('remove-relation-modifier', focused.entity_id, 'PLAYER', mod.modifier_id)"
                >
                  ×
                </button>
              </span>
            </div>

            <div v-if="focusedPeers.length > 0">
              <h4 class="ew-block-title">
                非对称人际与阵营网<span class="ew-count">{{ focusedPeers.length }}</span>
              </h4>
              <div v-for="p in visiblePeers" :key="p.key" class="ew-thread">
                <div v-if="editingRelKey === `${p.fromId}->${p.toId}`" class="ew-edit-box ew-form-block">
                  <div class="ew-fields">
                    <div class="ew-field">
                      <label for="ew-rel-type">关系定位</label>
                      <input id="ew-rel-type" v-model="relDraft.relation_type" class="ew-input" placeholder="如：闺蜜/死对头" />
                    </div>
                    <div class="ew-field">
                      <label for="ew-rel-summary">摘要</label>
                      <input id="ew-rel-summary" v-model="relDraft.summary" class="ew-input" />
                    </div>
                  </div>
                  <div class="ew-row">
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveRelEdit">
                      保存
                    </button>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingRelKey = null">
                      取消
                    </button>
                  </div>
                </div>
                <template v-else>
                  <div class="ew-row">
                    <b>{{ p.direction }}</b>
                    <span v-if="p.relationType" class="ew-pill">{{ p.relationType }}</span>
                    <span v-if="p.trust !== null" class="ew-muted">信任 {{ p.trust }}</span>
                    <span class="ew-spacer"></span>
                    <button
                      type="button"
                      class="ew-btn ew-btn-sm ew-btn-ghost"
                      :disabled="busy"
                      @click="openRelEdit(p.fromId, p.toId, p.relationType, p.summary)"
                    >
                      改
                    </button>
                    <button
                      type="button"
                      class="ew-btn ew-btn-sm ew-btn-ghost"
                      :disabled="busy"
                      @click="emit('delete-relation', p.fromId, p.toId)"
                    >
                      删
                    </button>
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
                      <button
                        type="button"
                        class="ew-pill-x"
                        :disabled="busy"
                        :aria-label="`移除印记 ${mod.label}`"
                        @click="emit('remove-relation-modifier', p.fromId, p.toId, mod.modifier_id)"
                      >
                        ×
                      </button>
                    </span>
                  </div>
                </template>
              </div>
              <button
                v-if="focusedPeers.length > ROWS_PREVIEW"
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                @click="showAllRows = !showAllRows"
              >
                {{ showAllRows ? '收起' : `展开全部 ${focusedPeers.length} 条` }}
              </button>
            </div>

            <div v-if="focusedOwned.length > 0">
              <h4 class="ew-block-title">他知道的事<span class="ew-count">{{ focusedOwned.length }}</span></h4>
              <button
                v-for="m in visibleFocusedOwned"
                :key="m.memory_id"
                type="button"
                class="ew-net-mem"
                :aria-current="activeMemory?.memory_id === m.memory_id ? 'true' : undefined"
                @click="selectedMemoryId = m.memory_id"
              >
                {{ m.summary }}
                <span class="ew-mem-source">{{ MEMORY_KIND_LABEL[m.kind] }} · {{ m.story_time }}</span>
              </button>
              <button
                v-if="focusedOwned.length > FOCUSED_MEM_PREVIEW"
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                @click="showAllOwned = !showAllOwned"
              >
                {{ showAllOwned ? '收起' : `展开全部 ${focusedOwned.length} 条` }}
              </button>
            </div>

            <div v-if="focusedMentioned.length > 0">
              <h4 class="ew-block-title">
                只是被提到<span class="ew-count">{{ focusedMentioned.length }}</span>
              </h4>
              <button
                v-for="m in visibleFocusedMentioned"
                :key="m.memory_id"
                type="button"
                class="ew-net-mem"
                :aria-current="activeMemory?.memory_id === m.memory_id ? 'true' : undefined"
                @click="selectedMemoryId = m.memory_id"
              >
                {{ m.summary }}
                <span class="ew-mem-source">{{ MEMORY_KIND_LABEL[m.kind] }} · {{ m.story_time }}</span>
              </button>
              <button
                v-if="focusedMentioned.length > FOCUSED_MEM_PREVIEW"
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                @click="showAllMentioned = !showAllMentioned"
              >
                {{ showAllMentioned ? '收起' : `展开全部 ${focusedMentioned.length} 条` }}
              </button>
            </div>

            <p v-if="focusedOwned.length === 0 && focusedMentioned.length === 0" class="ew-note">
              他还没被任何记忆提到。
            </p>
          </template>
          <template v-else>
            <div>
              <h3 class="ew-block-title">你的往来<span class="ew-count">{{ relationRows.length }}</span></h3>
              <p v-if="relationRows.length === 0" class="ew-note">还没有与「你」直接相连的往来。</p>
              <div v-for="r in visibleRows" :key="r.key" class="ew-thread">
                <div class="ew-row">
                  <b>{{ r.direction }}</b>
                  <span v-if="r.relationType" class="ew-pill">{{ r.relationType }}</span>
                  <span v-if="r.trust !== null" class="ew-muted">信任 {{ r.trust }}</span>
                </div>
                <p>{{ r.summary || '—' }}</p>
              </div>
              <button
                v-if="relationRows.length > ROWS_PREVIEW"
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                @click="showAllRows = !showAllRows"
              >
                {{ showAllRows ? '收起' : `展开全部 ${relationRows.length} 条` }}
              </button>
            </div>
            <p v-if="!centerIsEmptyPlayer" class="ew-note">
              点图上任意一个人，就以他为中心看他那一圈往来、他知道什么。
            </p>
          </template>
        </aside>
      </div>
      <p v-if="hiddenCount > 0" class="ew-note">
        图上只画了最亲近的 {{ maxNeighbors }} 个；这个人一共和 {{ neighbors.length }} 个有往来，其余在右侧列表里。
      </p>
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
          <span v-if="!immersive && activeMemory.is_fallible" class="ew-pill is-warn">可能带偏见</span>
          <span class="ew-muted">{{ activeMemory.story_time }}</span>
          <span v-if="sourceText(activeMemory)" class="ew-muted">{{ sourceText(activeMemory) }}</span>
        </div>
        <div v-if="visiblePropagationPath.length" class="ew-thread">
          <b>知情传播链</b>
          <p v-for="(hop, idx) in visiblePropagationPath" :key="idx">
            {{ nameOf(hop.from_id) }} —[{{ hop.medium }}]→ {{ nameOf(hop.to_id)
            }}{{ !immersive && hop.distorted ? '（已走样）' : '' }}{{ hop.story_time ? ` · ${hop.story_time}` : '' }}
          </p>
        </div>
        <div v-if="!immersive" class="ew-lanes">
          <div v-for="lane in lanes" :key="lane.key" class="ew-lane" :class="`is-${lane.key}`">
            <div class="ew-lane-head">
              <span class="ew-lane-dot" aria-hidden="true" />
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
                :aria-current="centerId === p.entity_id ? 'true' : undefined"
                @click="focusOn(p.entity_id)"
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
          :disabled="busy"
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
          <button
            v-if="revision"
            type="button"
            class="ew-btn ew-btn-sm"
            :disabled="busy"
            @click="openMemEdit()"
          >
            + 补录记忆
          </button>
          <div class="ew-search">
            <input
              v-model="query"
              class="ew-input"
              type="search"
              name="memory-query"
              autocomplete="off"
              aria-label="搜索记忆"
              placeholder="搜索概要、详情、原话或概念"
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
          <label v-if="!immersive && invalidatedCount > 0" class="ew-check-inline">
            <input v-model="showInvalidated" type="checkbox" />
            <span>含已失效旧账（{{ invalidatedCount }}）</span>
          </label>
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

      <div v-if="editingMemId === '__new__'" class="ew-edit-box ew-form-block">
        <h3 class="ew-block-title">手动补录记忆</h3>
        <div class="ew-fields">
          <div class="ew-field">
            <label for="ew-new-mem-kind">类型</label>
            <select id="ew-new-mem-kind" v-model="memDraft.kind" class="ew-select">
              <option value="chronicle">剧情纪要</option>
              <option value="episodic">亲历</option>
              <option value="pinned">铭刻</option>
              <option value="rumor">传闻</option>
            </select>
          </div>
          <div class="ew-field">
            <label for="ew-new-mem-time">时刻</label>
            <input id="ew-new-mem-time" v-model="memDraft.story_time" class="ew-input" />
          </div>
          <div class="ew-field">
            <label for="ew-new-mem-loc">地点</label>
            <input id="ew-new-mem-loc" v-model="memDraft.location" class="ew-input" />
          </div>
        </div>
        <div class="ew-field">
          <label for="ew-new-mem-summary">概要</label>
          <input id="ew-new-mem-summary" v-model="memDraft.summary" class="ew-input" placeholder="一句话概括发生了什么" />
        </div>
        <div class="ew-field">
          <label for="ew-new-mem-full">完整经过（选填）</label>
          <textarea id="ew-new-mem-full" v-model="memDraft.full_text" class="ew-textarea" rows="2" />
        </div>
        <div class="ew-field">
          <label for="ew-new-mem-quote">重要原话（选填）</label>
          <input id="ew-new-mem-quote" v-model="memDraft.key_dialogue" class="ew-input" />
        </div>
        <div v-if="npcs.length > 0" class="ew-field">
          <span>知情人物（选填，不选则按文本自动识别）</span>
          <div class="ew-row">
            <button
              v-for="npc in npcs"
              :key="npc.entity_id"
              type="button"
              class="ew-btn ew-btn-sm ew-chip"
              :aria-pressed="memDraft.owner_ids.includes(npc.entity_id)"
              @click="toggleDraftOwner(npc.entity_id)"
            >
              {{ npc.name }}
            </button>
          </div>
        </div>
        <div class="ew-row">
          <label class="ew-check-inline">
            <input v-model="memDraft.pinned" type="checkbox" />
            <span>直接铭刻</span>
          </label>
          <span class="ew-spacer"></span>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveMemEdit">
            保存补录
          </button>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingMemId = null">取消</button>
        </div>
      </div>

      <p v-if="visibleMemories.length === 0" class="ew-empty">暂无匹配记忆</p>
      <div v-else class="ew-stack">
        <article
          v-for="m in pagedMemories"
          :key="m.memory_id"
          class="ew-mem"
          :class="{ 'is-active': activeMemory?.memory_id === m.memory_id }"
        >
          <div class="ew-mem-head">
            <span class="ew-pill" :class="m.pinned ? 'is-accent' : ''">{{ MEMORY_KIND_LABEL[m.kind] }}</span>
            <span class="ew-pill">{{ MEMORY_SOURCE_LABEL[m.source_type] }}</span>
            <span v-if="isInvalidatedMem(m)" class="ew-pill is-warn">已失效</span>
            <span v-if="!immersive && m.is_fallible" class="ew-pill is-warn">可能带偏见</span>
            <span class="ew-muted">{{ m.story_time }}</span>
            <span class="ew-mem-actions">
              <button
                type="button"
                class="ew-btn ew-btn-sm"
                :disabled="busy"
                :aria-pressed="m.pinned"
                @click="emit('toggle-memory', m.memory_id, { pinned: !m.pinned })"
              >
                {{ m.pinned ? '已铭刻' : '铭刻' }}
              </button>
              <button
                type="button"
                class="ew-btn ew-btn-sm"
                :disabled="busy"
                :aria-pressed="m.locked"
                @click="emit('toggle-memory', m.memory_id, { locked: !m.locked })"
              >
                {{ m.locked ? '已锁' : '锁定' }}
              </button>
              <button
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                :disabled="busy"
                @click="openMemEdit(m)"
              >
                编辑
              </button>
              <button
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                :disabled="busy"
                @click="emit('delete-memory', m.memory_id)"
              >
                删除
              </button>
            </span>
          </div>
          <div v-if="editingMemId === m.memory_id" class="ew-edit-box ew-form-block">
            <div class="ew-fields">
              <div class="ew-field">
                <label for="ew-edit-mem-time">时刻</label>
                <input id="ew-edit-mem-time" v-model="memDraft.story_time" class="ew-input" />
              </div>
              <div class="ew-field">
                <label for="ew-edit-mem-loc">地点</label>
                <input id="ew-edit-mem-loc" v-model="memDraft.location" class="ew-input" />
              </div>
            </div>
            <div class="ew-field">
              <label for="ew-edit-mem-summary">概要</label>
              <input id="ew-edit-mem-summary" v-model="memDraft.summary" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-edit-mem-full">完整经过</label>
              <textarea id="ew-edit-mem-full" v-model="memDraft.full_text" class="ew-textarea" rows="2" />
            </div>
            <div class="ew-field">
              <label for="ew-edit-mem-quote">重要原话</label>
              <input id="ew-edit-mem-quote" v-model="memDraft.key_dialogue" class="ew-input" />
            </div>
            <div v-if="npcs.length > 0" class="ew-field">
              <span>知情人物</span>
              <div class="ew-row">
                <button
                  v-for="npc in npcs"
                  :key="npc.entity_id"
                  type="button"
                  class="ew-btn ew-btn-sm ew-chip"
                  :aria-pressed="memDraft.owner_ids.includes(npc.entity_id)"
                  @click="toggleDraftOwner(npc.entity_id)"
                >
                  {{ npc.name }}
                </button>
              </div>
            </div>
            <div class="ew-row">
              <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveMemEdit">
                保存
              </button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingMemId = null">取消</button>
            </div>
          </div>
          <button
            v-else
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
        <button
          v-if="remainingMemoryCount > 0"
          type="button"
          class="ew-btn ew-btn-sm"
          @click="memoryPageLimit += MEMORY_PAGE_SIZE"
        >
          加载更多记忆（剩余 {{ remainingMemoryCount }} 条）
        </button>
      </div>
    </section>
  </div>
</template>
