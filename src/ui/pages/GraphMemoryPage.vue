<script setup lang="ts">
import { computed, onUnmounted, reactive, ref, watch } from 'vue';
import { effectiveMemoryKind, isNarrativeRecord, isUncertainMemory, type EntityRecord, type MemoryKind, type MemoryRecord, type RelationEdge, type Revision } from '@/storage/schema';
import {
  ENTITY_STATUS_LABEL,
  MEMORY_KIND_LABEL,
  memoryKindLabel,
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
    patch: Partial<Pick<MemoryRecord, 'summary' | 'full_text' | 'key_dialogue' | 'location' | 'story_time' | 'kind' | 'owner_ids'>>,
  ): void;
  (e: 'delete-memory', memoryId: string): void;
  (
    e: 'add-memory',
    draft: {
      summary: string; full_text?: string; key_dialogue?: string; location?: string;
      story_time?: string; kind?: MemoryKind; pinned?: boolean; owner_ids?: string[];
    },
  ): void;
  (e: 'update-relation', fromId: string, toId: string, patch: { relation_type?: string; summary?: string }): void;
  (e: 'delete-relation', fromId: string, toId: string): void;
  (e: 'remove-relation-modifier', fromId: string, toId: string, modifierId: string): void;
  (e: 'toggle-disclosure-lock', edgeId: string): void;
}>();

type GraphTab = 'network' | 'know' | 'memories';
const activeTab = ref<GraphTab>('network');
const relMode = ref<'full' | 'bi'>('full');
const centerId = ref<string>('PLAYER');
const selectedPairKey = ref<string | null>(null);
const zoomOpen = ref(false);
const zScale = ref(1.05);
const zX = ref(0);
const zY = ref(0);

const editingMemId = ref<string | null>(null);
const showInvalidated = ref(false);
const memDraft = ref<{
  summary: string; full_text: string; key_dialogue: string; location: string;
  story_time: string; kind: MemoryKind; pinned: boolean; owner_ids: string[];
}>({ summary: '', full_text: '', key_dialogue: '', location: '', story_time: '', kind: 'chronicle', pinned: false, owner_ids: [] });

const editingRelKey = ref<string | null>(null);
const relDraft = ref({ fromId: '', toId: '', relation_type: '', summary: '' });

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
watch(kindFilter, () => { memoryPageLimit.value = MEMORY_PAGE_SIZE; });
const selectedMemoryId = ref<string | null>(null);
const showAllRows = ref(false);

watch(
  () => props.revision?.chat_id,
  () => {
    editingMemId.value = null;
    editingRelKey.value = null;
    selectedPairKey.value = null;
    centerId.value = 'PLAYER';
    resetNodePositions();
  },
);
watch(
  () => props.immersive,
  (on) => {
    if (on && kindFilter.value === 'reflection') kindFilter.value = 'all';
    if (on) showInvalidated.value = false;
  },
);

const visibleEntities = computed(() => (props.revision?.snapshot.entities ?? [])
  .filter(e => !props.immersive || e.visibility !== 'secret'));
const npcs = computed(() => visibleEntities.value.filter(e => e.kind === 'npc' && e.status !== 'archived'));
const graphEntities = computed(() =>
  visibleEntities.value.filter(
    e => (e.kind === 'npc' && e.status !== 'archived') || (e.kind === 'faction' && e.status === 'active'),
  ),
);
const entityById = computed(() => new Map(visibleEntities.value.map(e => [e.entity_id, e])));
const visibleEndpoint = (id: string) => id === 'PLAYER' || entityById.value.has(id);
const graphEntityById = computed(() => new Map(graphEntities.value.map((e) => [e.entity_id, e])));
const relations = computed(() =>
  (props.revision?.snapshot.relations ?? []).filter(r => !props.immersive ||
    (r.visibility !== 'secret' && visibleEndpoint(r.from_id) && visibleEndpoint(r.to_id))),
);

watch(graphEntities, (list) => {
  if (centerId.value !== 'PLAYER' && !list.some((e) => e.entity_id === centerId.value)) {
    centerId.value = 'PLAYER';
  }
});

interface NetNode {
  id: string;
  name: string;
  entity: EntityRecord | null;
  tone: 'accent' | 'gold' | 'rose' | 'sky';
}
const TONES: Array<'accent' | 'gold' | 'rose' | 'sky'> = ['accent', 'sky', 'gold', 'rose'];

function nodeOf(id: string): NetNode | null {
  if (id === 'PLAYER') return { id, name: '你', entity: null, tone: 'rose' };
  const e = graphEntityById.value.get(id);
  if (!e) return null;
  const idx = graphEntities.value.findIndex((x) => x.entity_id === id);
  return { id, name: e.name, entity: e, tone: TONES[Math.max(0, idx) % TONES.length] };
}
function nameOf(id: string): string {
  if (id === 'PLAYER') return '你';
  return entityById.value.get(id)?.name ?? id;
}

const centerNode = computed<NetNode>(() => nodeOf(centerId.value) ?? { id: 'PLAYER', name: '你', entity: null, tone: 'rose' });
const focused = computed(() =>
  centerId.value === 'PLAYER' ? null : (graphEntities.value.find((e) => e.entity_id === centerId.value) ?? null),
);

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
    .map((k) => nodeOf(k)!)
    .sort((a, b) => (best.get(b.id) ?? -1) - (best.get(a.id) ?? -1) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
});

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
    .flatMap(([id, deg]) => {
      const n = nodeOf(id);
      return n ? [{ ...n, degree: deg }] : [];
    });
});

/* 手账全景 & 双向箭头自定义可拖动坐标（viewBox 380x310） */
const customPos = reactive<Record<string, { x: number; y: number }>>({});
function resetNodePositions(): void {
  for (const k of Object.keys(customPos)) delete customPos[k];
}

const canvasNodes = computed<NetNode[]>(() => [centerNode.value, ...neighbors.value.slice(0, 8)]);

const nodePositions = computed(() => {
  const map = new Map<string, { x: number; y: number }>();
  const list = canvasNodes.value;
  const cx = 190;
  const cy = 155;
  const slotsBi = [
    { x: 64, y: 60 }, { x: 316, y: 60 }, { x: 64, y: 248 }, { x: 316, y: 248 },
    { x: 190, y: 38 }, { x: 190, y: 272 }, { x: 46, y: 154 }, { x: 334, y: 154 },
  ];
  const fullRing = relMode.value === 'full' && list.length <= 5;
  list.forEach((n, i) => {
    const key = `${relMode.value}:${centerId.value}:${n.id}`;
    if (customPos[key]) {
      map.set(n.id, customPos[key]);
      return;
    }
    if (fullRing) {
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, list.length);
      map.set(n.id, { x: Math.round(cx + 126 * Math.cos(angle)), y: Math.round(154 + 104 * Math.sin(angle)) });
    } else if (i === 0) {
      map.set(n.id, { x: cx, y: cy });
    } else if (relMode.value === 'bi' && slotsBi[i - 1]) {
      map.set(n.id, { ...slotsBi[i - 1] });
    } else {
      const count = list.length - 1;
      const angle = -Math.PI / 2 + (2 * Math.PI * (i - 1)) / Math.max(1, count);
      map.set(n.id, { x: Math.round(cx + 136 * Math.cos(angle)), y: Math.round(cy + 108 * Math.sin(angle)) });
    }
  });
  return map;
});

function edgeTone(r: RelationEdge): 'rose' | 'accent' | 'sky' | 'gold' {
  if (r.emotion_state === 'crisis' || r.emotion_state === 'cold_war' || r.visibility === 'secret') return 'gold';
  if ((r.affection_value ?? 0) >= 40) return 'rose';
  if ((r.stance_value ?? 50) >= 60 || (r.trust_value ?? 50) >= 65) return 'accent';
  return 'sky';
}
function toneVar(t: 'rose' | 'accent' | 'sky' | 'gold'): string {
  return `var(--ew-${t})`;
}
function nodeLabel(name: string): string {
  const chars = Array.from(name);
  return chars.length <= 7 ? name : chars.slice(0, 3).join('') + '…' + chars.slice(-3).join('');
}
function shortEdgeText(r: RelationEdge): string {
  const s = r.relation_type?.trim() || r.affection_stage?.trim() || r.stance_stage?.trim() || r.summary?.trim() || '暂无说明';
  return s.length > 7 ? `${s.slice(0, 6)}…` : s;
}

interface PairLink {
  key: string;
  aId: string;
  bId: string;
  edges: RelationEdge[];
  tone: 'rose' | 'accent' | 'sky' | 'gold';
  dashed: boolean;
  label: string;
  active: boolean;
}

const canvasPairs = computed<PairLink[]>(() => {
  const pos = nodePositions.value;
  const pairMap = new Map<string, PairLink>();
  for (const r of relations.value) {
    if (!pos.has(r.from_id) || !pos.has(r.to_id)) continue;
    const [u, v] = r.from_id < r.to_id ? [r.from_id, r.to_id] : [r.to_id, r.from_id];
    const key = `${u}<->${v}`;
    let p = pairMap.get(key);
    if (!p) {
      p = {
        key, aId: u, bId: v, edges: [], tone: edgeTone(r),
        dashed: r.visibility === 'secret' || r.emotion_state === 'cold_war' || r.emotion_state === 'crisis',
        label: shortEdgeText(r),
        active: u === centerId.value || v === centerId.value,
      };
      pairMap.set(key, p);
    }
    p.edges.push(r);
    if (p.active && r.from_id === centerId.value) p.label = shortEdgeText(r);
  }
  const all = [...pairMap.values()];
  return relMode.value === 'bi' ? all.filter((p) => p.active) : all;
});

// 一条可见记录对应一支箭头。全屏和普通视图共用方向、标注、颜色与虚实。
const arrows = computed(() => canvasPairs.value.flatMap(p => p.edges.map(r => {
  const from = nodePositions.value.get(r.from_id)!;
  const to = nodePositions.value.get(r.to_id)!;
  const dx = to.x - from.x, dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist, uy = dy / dist;
  const out = r.from_id === centerId.value;
  const off = p.edges.length === 2 ? 6.5 : 0;
  const start = out ? 26 : 24, end = out ? 24 : 26;
  return {
    key: r.from_id + '→' + r.to_id, otherId: out ? r.to_id : r.from_id,
    tone: edgeTone(r), dashed: r.visibility === 'secret' || r.emotion_state === 'cold_war' || r.emotion_state === 'crisis',
    x1: from.x + ux * start - uy * off, y1: from.y + uy * start + ux * off,
    x2: to.x - ux * end - uy * off, y2: to.y - uy * end + ux * off,
    mx: (from.x + to.x) / 2, my: (from.y + to.y) / 2 + (off ? (out ? -9 : 9) : 0),
    label: (out ? '→ ' : '← ') + shortEdgeText(r),
  };
})));

/* SVG 节点拖动与轻点切中心 */
let dragState: { id: string; moved: boolean; sx: number; sy: number; ox: number; oy: number; svg: SVGSVGElement } | null = null;
function clientToSvg(svg: SVGSVGElement, cx: number, cy: number) {
  const pt = svg.createSVGPoint();
  pt.x = cx; pt.y = cy;
  const ctm = svg.getScreenCTM();
  return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
}
function onNodeDown(id: string, ev: PointerEvent): void {
  const svg = (ev.currentTarget as Element | null)?.closest('svg') as SVGSVGElement | null;
  if (!svg) return;
  ev.stopPropagation();
  const cur = nodePositions.value.get(id);
  if (!cur) return;
  dragState = { id, moved: false, sx: ev.clientX, sy: ev.clientY, ox: cur.x, oy: cur.y, svg };
  try { svg.setPointerCapture(ev.pointerId); } catch {}
}
function onSvgMove(ev: PointerEvent): void {
  if (!dragState) return;
  if (Math.hypot(ev.clientX - dragState.sx, ev.clientY - dragState.sy) > 4) dragState.moved = true;
  if (!dragState.moved) return;
  const p0 = clientToSvg(dragState.svg, dragState.sx, dragState.sy);
  const p1 = clientToSvg(dragState.svg, ev.clientX, ev.clientY);
  const key = `${relMode.value}:${centerId.value}:${dragState.id}`;
  customPos[key] = {
    x: Math.max(28, Math.min(352, Math.round(dragState.ox + (p1.x - p0.x)))),
    y: Math.max(28, Math.min(282, Math.round(dragState.oy + (p1.y - p0.y)))),
  };
}
function onSvgUp(): void {
  if (!dragState) return;
  const clicked = dragState.id;
  const wasMoved = dragState.moved;
  dragState = null;
  if (!wasMoved) focusOn(clicked);
}

/* 全屏画布拖拽缩放 */
let panDrag: { sx: number; sy: number; ox: number; oy: number } | null = null;
function onZoomStageDown(ev: PointerEvent): void {
  if ((ev.target as HTMLElement | null)?.closest('.ew-rel-node')) return;
  panDrag = { sx: ev.clientX, sy: ev.clientY, ox: zX.value, oy: zY.value };
}
function onZoomStageMove(ev: PointerEvent): void {
  if (!panDrag) return;
  zX.value = panDrag.ox + (ev.clientX - panDrag.sx);
  zY.value = panDrag.oy + (ev.clientY - panDrag.sy);
}
function onZoomStageUp(): void { panDrag = null; }
function adjustZoom(d: number): void { zScale.value = Math.max(0.7, Math.min(2.4, +(zScale.value + d).toFixed(2))); }
function resetZoom(): void { zScale.value = 1; zX.value = 0; zY.value = 0; }

function focusOn(id: string): void {
  centerId.value = id;
  selectedPairKey.value = null;
  showAllRows.value = false;
  editingRelKey.value = null;
}

/* 中心节点的往来配对列表（双向汇总，方便 2 列卡片渲染） */
const centerPairCards = computed(() => {
  const id = centerId.value;
  const map = new Map<string, { otherId: string; otherName: string; outRel?: RelationEdge; inRel?: RelationEdge; tone: 'rose' | 'accent' | 'sky' | 'gold' }>();
  for (const r of relations.value) {
    if (r.from_id !== id && r.to_id !== id) continue;
    const otherId = r.from_id === id ? r.to_id : r.from_id;
    if (!nodeOf(otherId)) continue;
    let entry = map.get(otherId);
    if (!entry) {
      entry = { otherId, otherName: nameOf(otherId), tone: edgeTone(r) };
      map.set(otherId, entry);
    }
    if (r.from_id === id) entry.outRel = r;
    else entry.inRel = r;
  }
  return [...map.values()];
});

const selectedPairDetail = computed(() => {
  if (!selectedPairKey.value) return null;
  return centerPairCards.value.find((p) => p.otherId === selectedPairKey.value) ?? null;
});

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

/* 记忆与知情链 */
function isInvalidatedMem(m: MemoryRecord): boolean { return (m.invalidated_rev_ids?.length ?? 0) > 0; }
const invalidatedCount = computed(() => props.memories.filter((m) => isInvalidatedMem(m)).length);
function playerCanSee(m: MemoryRecord, allowInvalidated = false): boolean {
  if (isInvalidatedMem(m)) return !props.immersive && allowInvalidated;
  if (!props.immersive) return true;
  return m.kind !== 'reflection' && m.visibility !== 'secret';
}
const visibleMemories = computed(() => {
  const q = debouncedQuery.value.trim().toLowerCase();
  return props.memories
    .filter((m) => {
      if (!playerCanSee(m, showInvalidated.value)) return false;
      if (kindFilter.value !== 'all' && effectiveMemoryKind(m) !== kindFilter.value) return false;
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
const remainingMemoryCount = computed(() => Math.max(0, visibleMemories.value.length - pagedMemories.value.length));
const activeMemory = computed(() => visibleMemories.value.find((m) => m.memory_id === selectedMemoryId.value) ?? visibleMemories.value[0] ?? null);

type Know = 'owner' | 'fallible' | 'mentioned' | 'none';
const KNOW_LABEL: Record<Know, string> = { owner: '亲历或知情', fallible: '可能误会', mentioned: '被提及', none: '蒙在鼓里' };
const KNOW_ORDER: Know[] = ['owner', 'fallible', 'mentioned', 'none'];
function entityIdSet(e: EntityRecord): Set<string> { return new Set([e.entity_id, ...(e.merged_from_ids ?? [])]); }
function knowOf(npc: EntityRecord, mem: MemoryRecord | null): Know {
  if (!mem) return 'none';
  const ids = entityIdSet(npc);
  if (isNarrativeRecord(mem)) return mem.entity_ids.some((id) => ids.has(id)) ? 'mentioned' : 'none';
  if (mem.owner_ids.some((id) => ids.has(id))) return isUncertainMemory(mem) ? 'fallible' : 'owner';
  if (mem.entity_ids.some((id) => ids.has(id))) return 'mentioned';
  return 'none';
}
const lanes = computed(() => {
  const mem = activeMemory.value;
  if (mem && isNarrativeRecord(mem)) {
    const inIds = (npc: EntityRecord, list: string[]) => {
      const ids = entityIdSet(npc);
      return list.some((id) => ids.has(id));
    };
    return [
      { key: 'owner' as const, label: '出场 / 当事人', people: npcs.value.filter((n) => inIds(n, mem.focal_entity_ids)) },
      { key: 'mentioned' as const, label: '仅被提及', people: npcs.value.filter((n) => !inIds(n, mem.focal_entity_ids) && inIds(n, mem.entity_ids)) },
      { key: 'none' as const, label: '未涉及', people: npcs.value.filter((n) => !inIds(n, mem.focal_entity_ids) && !inIds(n, mem.entity_ids)) },
    ];
  }
  return KNOW_ORDER.map((key) => ({ key, label: KNOW_LABEL[key], people: npcs.value.filter((n) => knowOf(n, mem) === key) }));
});
const visiblePropagationPath = computed(() => {
  const hops = activeMemory.value?.propagation_path ?? [];
  if (!props.immersive) return hops;
  return hops.filter((h) => (h.from_id === 'PLAYER' || h.to_id === 'PLAYER') && (h.from_id === 'PLAYER' || Boolean(nodeOf(h.from_id))) && (h.to_id === 'PLAYER' || Boolean(nodeOf(h.to_id))));
});
const disclosures = computed(() => {
  const order = props.revision?.story_order ?? 0;
  return (props.revision?.snapshot.disclosure_edges ?? []).filter(d => !props.immersive ||
    (d.reveal_order <= order && visibleEndpoint(d.subject_id) && visibleEndpoint(d.object_id)));
});

const focusedOwned = computed(() => {
  const me = focused.value;
  if (!me) return [];
  const ids = entityIdSet(me);
  return props.memories.filter((m) => playerCanSee(m) && !isNarrativeRecord(m) && m.owner_ids.some((id) => ids.has(id))).slice().reverse().slice(0, 8);
});
const focusedChronicles = computed(() => {
  const me = focused.value;
  if (!me) return [];
  const ids = entityIdSet(me);
  return props.memories
    .filter((m) => playerCanSee(m) && isNarrativeRecord(m) && m.focal_entity_ids.some((id) => ids.has(id)))
    .slice()
    .reverse()
    .slice(0, 8);
});
const focusedMentioned = computed(() => {
  const me = focused.value;
  if (!me) return [];
  const ids = entityIdSet(me);
  return props.memories
    .filter((m) =>
      playerCanSee(m) &&
      m.entity_ids.some((id) => ids.has(id)) &&
      (isNarrativeRecord(m) ? !m.focal_entity_ids.some((id) => ids.has(id)) : !m.owner_ids.some((id) => ids.has(id))),
    )
    .slice()
    .reverse()
    .slice(0, 8);
});
const focusedPlayerRel = computed(() =>
  focused.value ? relations.value.find((r) => r.from_id === focused.value!.entity_id && r.to_id === 'PLAYER') : undefined,
);
const focusedLabel = computed(() =>
  focused.value ? relationLabel(focusedPlayerRel.value, isEntityRomanceActive(focused.value), props.immersive) : '',
);

function openMemEdit(m?: MemoryRecord): void {
  activeTab.value = 'memories';
  editingMemId.value = m ? m.memory_id : '__new__';
  memDraft.value = {
    summary: m?.summary ?? '', full_text: m?.full_text ?? '', key_dialogue: m?.key_dialogue ?? '',
    location: m?.location ?? '', story_time: m?.story_time ?? props.revision?.story_time ?? '',
    kind: m?.kind ?? 'chronicle', pinned: m?.pinned ?? false, owner_ids: [...(m?.owner_ids ?? [])],
  };
}
function toggleDraftOwner(entityId: string): void {
  memDraft.value.owner_ids = memDraft.value.owner_ids.includes(entityId)
    ? memDraft.value.owner_ids.filter((id) => id !== entityId)
    : [...memDraft.value.owner_ids, entityId];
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
      kind: memDraft.value.kind, pinned: memDraft.value.pinned,
      owner_ids: memDraft.value.owner_ids.length ? [...memDraft.value.owner_ids] : undefined,
    });
  } else if (editingMemId.value) {
    emit('update-memory', editingMemId.value, {
      summary: memDraft.value.summary.trim(), full_text: memDraft.value.full_text.trim(),
      key_dialogue: memDraft.value.key_dialogue.trim(), location: memDraft.value.location.trim(),
      story_time: memDraft.value.story_time.trim(),
    });
  }
  editingMemId.value = null;
}
function sourceText(m: MemoryRecord): string {
  const detail = m.source_detail.trim();
  const time = m.story_time.trim();
  if (!detail) return '';
  return time && detail.startsWith(time) ? detail.slice(time.length).trim() : detail;
}
function inspectMemoryInKnow(id: string): void {
  selectedMemoryId.value = id;
  activeTab.value = 'know';
}
</script>

<template>
  <div class="ew-page">
    <h1 class="ew-sr-only">关系与记忆</h1>
    <div class="ew-page-strip">
      <div class="ew-seg-bar" role="tablist" aria-label="关系与记忆分栏">
        <button type="button" role="tab" class="ew-seg-pill" :class="{ 'is-active': activeTab === 'network' }" :aria-selected="activeTab === 'network'" @click="activeTab = 'network'">关系网</button>
        <button type="button" role="tab" class="ew-seg-pill" :class="{ 'is-active': activeTab === 'know' }" :aria-selected="activeTab === 'know'" @click="activeTab = 'know'">知情链</button>
        <button type="button" role="tab" class="ew-seg-pill" :class="{ 'is-active': activeTab === 'memories' }" :aria-selected="activeTab === 'memories'" @click="activeTab = 'memories'">统一记忆库 ({{ visibleMemories.length }})</button>
      </div>
    </div>

    <!-- 0. 关系图（全景 / 双向箭头 + 全屏缩放 + 2列往来卡） -->
    <section v-if="activeTab === 'network'" class="ew-card">
      <div class="ew-rel-mode-bar">
        <div class="ew-mode-pills">
          <button type="button" class="ew-mode-btn" :class="{ 'is-active': relMode === 'full' }" @click="relMode = 'full'">关系全景</button>
          <button type="button" class="ew-mode-btn" :class="{ 'is-active': relMode === 'bi' }" @click="relMode = 'bi'">双向箭头</button>
        </div>
        <div class="ew-row">
          <button v-if="centerId !== 'PLAYER'" type="button" class="ew-pill ew-pill-btn is-ok" @click="focusOn('PLAYER')">回「你」</button>
          <button type="button" class="ew-pill ew-pill-btn" @click="resetNodePositions()">↺ 复位</button>
          <button type="button" class="ew-pill ew-pill-btn" @click="zoomOpen = true; resetZoom()">⤢ 全屏</button>
        </div>
      </div>

      <p v-if="graphEntities.length === 0" class="ew-empty">暂无人物或组织。跑一轮推演后，这里会出现关系网图。</p>

      <template v-else>
        <!-- 若中心是「你」且暂无直接往来，给出枢纽人物入口 -->
        <div v-if="centerId === 'PLAYER' && neighbors.length === 0" class="ew-soft-box">
          <p class="ew-note" style="margin-bottom:8px;">你还没有与任何人或组织建立直接往来。点下方往来最多的人物以 TA 为中心查看：</p>
          <div class="ew-row">
            <button v-for="h in hubs" :key="h.id" type="button" class="ew-rail-item" @click="focusOn(h.id)">
              <span>{{ h.name }}</span>
              <span class="ew-muted">({{ h.degree }})</span>
            </button>
          </div>
        </div>

        <div v-else class="ew-rel-canvas-card">
          <div class="ew-soft-label" style="padding:0 4px;">
            <span>聚焦「{{ centerNode.name }}」· 拖动头像可自由挪位</span>
            <span>{{ relMode === 'bi' ? '→ 中心看对方 · ← 对方看中心' : '实线=明面 · 虚线=暗涌' }}</span>
          </div>
          <div class="ew-rel-graph-wrap">
            <svg class="ew-rel-svg" viewBox="0 0 380 310" @pointermove="onSvgMove" @pointerup="onSvgUp" @pointercancel="onSvgUp">
              <defs>
                <marker v-for="t in (['accent', 'rose', 'sky', 'gold'] as const)" :key="t" :id="`ew-m-${t}`" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M0 1 L7 4 L0 7 Z" :fill="toneVar(t)" />
                </marker>
                <clipPath v-for="n in canvasNodes" :key="`cp-${n.id}`" :id="`ew-cp-${n.id}`">
                  <circle :cx="nodePositions.get(n.id)?.x ?? 0" :cy="nodePositions.get(n.id)?.y ?? 0" :r="n.id === centerId ? 22 : 19" />
                </clipPath>
              </defs>

              <!-- 模式 A：手账全景 -->
              <template v-if="relMode === 'full'">
                <g v-for="p in canvasPairs" :key="p.key">
                  <line
                    :x1="nodePositions.get(p.aId)?.x" :y1="nodePositions.get(p.aId)?.y"
                    :x2="nodePositions.get(p.bId)?.x" :y2="nodePositions.get(p.bId)?.y"
                    :stroke="toneVar(p.tone)" :stroke-width="p.active ? 2 : 1.2"
                    :stroke-dasharray="p.dashed ? '5 4' : undefined" :opacity="p.active ? 0.9 : 0.28"
                  />
                  <g
                    v-if="p.active"
                    style="cursor:pointer;"
                    @click="selectedPairKey = p.aId === centerId ? p.bId : p.aId"
                  >
                    <rect
                      :x="((nodePositions.get(p.aId)!.x + nodePositions.get(p.bId)!.x) / 2) - Math.max(26, p.label.length * 5.2 + 8)"
                      :y="((nodePositions.get(p.aId)!.y + nodePositions.get(p.bId)!.y) / 2) - 9"
                      :width="Math.max(52, p.label.length * 10.4 + 16)" height="18" rx="9"
                      fill="var(--ew-surface)" :stroke="toneVar(p.tone)" stroke-width="1.2"
                    />
                    <text
                      :x="(nodePositions.get(p.aId)!.x + nodePositions.get(p.bId)!.x) / 2"
                      :y="(nodePositions.get(p.aId)!.y + nodePositions.get(p.bId)!.y) / 2 + 0.5"
                      text-anchor="middle" dominant-baseline="middle" font-size="9.5" font-weight="600" :fill="toneVar(p.tone)"
                    >{{ p.label }}</text>
                  </g>
                </g>
              </template>

              <!-- 模式 B：双向箭头 -->
              <template v-else>
                <g v-for="a in arrows" :key="a.key" style="cursor:pointer;" @click="selectedPairKey = a.otherId">
                  <line :x1="a.x1" :y1="a.y1" :x2="a.x2" :y2="a.y2" :stroke="toneVar(a.tone)" stroke-width="1.5"
                    :stroke-dasharray="a.dashed ? '4 3' : undefined" :marker-end="`url(#ew-m-${a.tone})`" />
                  <rect :x="a.mx - 36" :y="a.my - 7" width="72" height="14" rx="7" fill="var(--ew-surface)" :stroke="toneVar(a.tone)" stroke-width="1" />
                  <text :x="a.mx" :y="a.my" text-anchor="middle" dominant-baseline="middle" font-size="8.5" font-weight="600" :fill="toneVar(a.tone)">{{ a.label }}</text>
                </g>
              </template>

              <!-- 头像节点 -->
              <g
                v-for="n in canvasNodes"
                :key="n.id"
                class="ew-rel-node"
                @pointerdown="onNodeDown(n.id, $event)"
              >
                <title>{{ n.name }}</title>
                <circle v-if="n.id === centerId" :cx="nodePositions.get(n.id)?.x" :cy="nodePositions.get(n.id)?.y" r="29" :fill="toneVar(n.tone)" opacity="0.18" />
                <circle :cx="nodePositions.get(n.id)?.x" :cy="nodePositions.get(n.id)?.y" :r="n.id === centerId ? 24 : 21" fill="var(--ew-surface)" :stroke="toneVar(n.tone)" :stroke-width="n.id === centerId ? 2.5 : 1.8" />
                <image
                  v-if="n.entity?.avatar_ref"
                  :href="n.entity.avatar_ref"
                  :x="(nodePositions.get(n.id)?.x ?? 0) - (n.id === centerId ? 22 : 19)"
                  :y="(nodePositions.get(n.id)?.y ?? 0) - (n.id === centerId ? 22 : 19)"
                  :width="n.id === centerId ? 44 : 38"
                  :height="n.id === centerId ? 44 : 38"
                  preserveAspectRatio="xMidYMin slice"
                  :clip-path="`url(#ew-cp-${n.id})`"
                />
                <text
                  v-else
                  :x="nodePositions.get(n.id)?.x" :y="(nodePositions.get(n.id)?.y ?? 0) + 1"
                  text-anchor="middle" dominant-baseline="middle" font-family="var(--ew-voice)" font-weight="700"
                  :font-size="n.id === centerId ? 16 : 14" :fill="toneVar(n.tone)"
                >{{ n.name.slice(0, 1) }}</text>
                <rect
                  :x="(nodePositions.get(n.id)?.x ?? 0) - 28" :y="(nodePositions.get(n.id)?.y ?? 0) + (n.id === centerId ? 22 : 19)"
                  width="56" height="16" rx="8" fill="var(--ew-surface)" stroke="var(--ew-border)" stroke-width="1"
                />
                <text
                  :x="nodePositions.get(n.id)?.x" :y="(nodePositions.get(n.id)?.y ?? 0) + (n.id === centerId ? 30.5 : 27.5)"
                  text-anchor="middle" dominant-baseline="middle" font-size="9.5" font-weight="600" fill="var(--ew-text)"
                  :textLength="n.name.length > 5 ? 52 : undefined" lengthAdjust="spacingAndGlyphs"
                >{{ nodeLabel(n.name) }}</text>
              </g>
            </svg>
          </div>
          <div class="ew-rel-legend">
            <span><i style="background:var(--ew-rose)" />羁绊/恋爱</span>
            <span><i style="background:var(--ew-accent)" />信赖/盟友</span>
            <span><i style="background:var(--ew-sky)" />合作/往来</span>
            <span><i style="background:var(--ew-gold)" />试探/暗流</span>
          </div>
        </div>

        <!-- 中心人物的 2 列往来卡片 -->
        <div class="ew-soft-label" style="margin:2px 2px 6px;">
          <span>{{ centerNode.name }}的往来 ({{ centerPairCards.length }})</span>
          <span>点卡片查看或编辑各自态度</span>
        </div>
        <div class="ew-rel-pair-grid">
          <button
            v-for="pc in (showAllRows ? centerPairCards : centerPairCards.slice(0, 12))"
            :key="pc.otherId"
            type="button"
            class="ew-rel-pair-card"
            @click="selectedPairKey = selectedPairKey === pc.otherId ? null : pc.otherId"
          >
            <div class="ew-rel-pair-top">
              <span>{{ pc.otherName }}<small v-if="graphEntityById.get(pc.otherId)?.name_provisional" class="ew-muted"> · 暂代名</small></span>
              <span class="ew-pill" :class="pc.tone === 'rose' ? 'is-bad' : pc.tone === 'accent' ? 'is-ok' : pc.tone === 'sky' ? 'is-sky' : 'is-accent'">
                {{ pc.outRel && pc.inRel ? '双向' : '单向' }}
              </span>
            </div>
            <div class="ew-rel-pair-arrows">
              <div v-if="pc.outRel">→ {{ shortEdgeText(pc.outRel) }}</div>
              <div v-if="pc.inRel">← {{ shortEdgeText(pc.inRel) }}</div>
            </div>
          </button>
        </div>
        <button v-if="centerPairCards.length > 12" type="button" class="ew-btn ew-btn-sm ew-btn-ghost" style="margin-top:6px;" @click="showAllRows = !showAllRows">
          {{ showAllRows ? '收起' : `展开全部 ${centerPairCards.length} 条` }}
        </button>

        <!-- 选中一对关系的双向详情与编辑 -->
        <div v-if="selectedPairDetail" class="ew-edit-box ew-form-block" style="margin-top:10px;">
          <div class="ew-row" style="justify-content:space-between;">
            <b style="font-family:var(--ew-voice); font-size:15px;">{{ centerNode.name }} {{ selectedPairDetail.outRel ? (selectedPairDetail.inRel ? '⇄' : '→') : '←' }} {{ selectedPairDetail.otherName }}</b>
            <div class="ew-row">
              <button type="button" class="ew-btn ew-btn-sm" @click="focusOn(selectedPairDetail.otherId)">以 {{ selectedPairDetail.otherName }} 为中心</button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="selectedPairKey = null">收起</button>
            </div>
          </div>
          <p v-if="!selectedPairDetail.outRel || !selectedPairDetail.inRel" class="ew-note">另一方向暂无记录。</p>
          <p v-else-if="selectedPairDetail.outRel.summary && selectedPairDetail.outRel.summary === selectedPairDetail.inRel.summary" class="ew-note">两边的说明相同，无法据此区分各自的态度。</p>
          <div v-for="edge in [selectedPairDetail.outRel, selectedPairDetail.inRel].filter((x): x is RelationEdge => Boolean(x))" :key="`${edge.from_id}->${edge.to_id}`" class="ew-soft-box" style="background:var(--ew-surface);">
            <div v-if="editingRelKey === `${edge.from_id}->${edge.to_id}`">
              <div class="ew-fields">
                <div class="ew-field"><label>关系定位<input v-model="relDraft.relation_type" class="ew-input" /></label></div>
                <div class="ew-field"><label>摘要<input v-model="relDraft.summary" class="ew-input" /></label></div>
              </div>
              <div class="ew-row ew-form-block" style="margin-bottom:0;">
                <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveRelEdit">保存</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingRelKey = null">取消</button>
              </div>
            </div>
            <template v-else>
              <div class="ew-row">
                <b>{{ nameOf(edge.from_id) }} → {{ nameOf(edge.to_id) }}</b>
                <span v-if="edge.relation_type" class="ew-pill is-accent">{{ edge.relation_type }}</span>
                <span v-if="!immersive && edge.trust_value !== undefined" class="ew-muted">信任 {{ edge.trust_value }}</span>
                <span class="ew-spacer" />
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="openRelEdit(edge.from_id, edge.to_id, edge.relation_type ?? '', edge.summary)">改</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="emit('delete-relation', edge.from_id, edge.to_id)">删</button>
              </div>
              <p class="ew-note" style="margin-top:4px;">{{ edge.summary || '暂无详细说明' }}</p>
              <div v-if="(edge.modifiers ?? []).some((m) => m.unresolved && (!immersive || m.visibility !== 'secret'))" class="ew-row" style="margin-top:6px;">
                <span
                  v-for="mod in (edge.modifiers ?? []).filter((m) => m.unresolved && (!immersive || m.visibility !== 'secret'))"
                  :key="mod.modifier_id"
                  class="ew-pill"
                  :class="mod.polarity === 'negative' ? 'is-warn' : mod.polarity === 'positive' ? 'is-ok' : ''"
                >
                  {{ mod.label }}
                  <button type="button" class="ew-pill-x" :disabled="busy" aria-label="移除印记" @click="emit('remove-relation-modifier', edge.from_id, edge.to_id, mod.modifier_id)">×</button>
                </span>
              </div>
            </template>
          </div>
        </div>

        <!-- 聚焦人物简介与他知道的事 -->
        <div v-if="focused" class="ew-soft-box" style="margin-top:10px;">
          <div class="ew-soft-label">
            <b>{{ focused.name }}{{ focused.name_provisional ? ' · 暂代名' : '' }} · {{ ENTITY_STATUS_LABEL[focused.status] }}</b>
            <span v-if="focusedLabel" class="ew-pill is-accent">{{ focusedLabel }}</span>
          </div>
          <p class="ew-note">{{ focused.identity_anchor || '暂无身份锚点' }}</p>
          <div v-if="focusedOwned.length > 0" style="margin-top:8px;">
            <div class="ew-block-title">他知道的事 ({{ focusedOwned.length }})</div>
            <div class="ew-row">
              <button v-for="m in focusedOwned" :key="m.memory_id" type="button" class="ew-pill ew-pill-btn" @click="inspectMemoryInKnow(m.memory_id)">
                {{ m.summary.slice(0, 18) }}{{ m.summary.length > 18 ? '…' : '' }}
              </button>
            </div>
          </div>
          <div v-if="focusedChronicles.length > 0" style="margin-top:8px;">
            <div class="ew-block-title">出场的纪要 ({{ focusedChronicles.length }})</div>
            <div class="ew-row">
              <button v-for="m in focusedChronicles" :key="m.memory_id" type="button" class="ew-pill ew-pill-btn" @click="inspectMemoryInKnow(m.memory_id)">
                {{ m.summary.slice(0, 18) }}{{ m.summary.length > 18 ? '…' : '' }}
              </button>
            </div>
          </div>
          <div v-if="focusedMentioned.length > 0" style="margin-top:8px;">
            <div class="ew-block-title">只是被提到 ({{ focusedMentioned.length }})</div>
            <div class="ew-row">
              <button v-for="m in focusedMentioned" :key="m.memory_id" type="button" class="ew-pill ew-pill-btn" @click="inspectMemoryInKnow(m.memory_id)">
                {{ m.summary.slice(0, 18) }}{{ m.summary.length > 18 ? '…' : '' }}
              </button>
            </div>
          </div>
        </div>
      </template>
    </section>

    <!-- 1. 知情链（谁知道这条记忆 + 延迟揭晓边） -->
    <section v-else-if="activeTab === 'know'" class="ew-card">
      <div class="ew-slide-head">
        <h2 class="ew-slide-title">谁知道这条记忆</h2>
        <span class="ew-pill is-sky">信息差视图</span>
      </div>

      <p v-if="!activeMemory" class="ew-empty">暂无可查看的记忆。完成一轮推演后，这里会呈现每条记忆的知情范围与传播链路。</p>
      <template v-else>
        <div class="ew-seg-bar" style="margin-bottom:9px;">
          <button
            v-for="m in visibleMemories.slice(0, 12)"
            :key="m.memory_id"
            type="button"
            class="ew-seg-pill"
            :class="{ 'is-active': activeMemory.memory_id === m.memory_id }"
            @click="selectedMemoryId = m.memory_id"
          >
            {{ m.summary.slice(0, 12) }}{{ m.summary.length > 12 ? '…' : '' }}
          </button>
        </div>

        <div class="ew-soft-box">
          <div class="ew-soft-label">
            <b>{{ activeMemory.summary }}</b>
            <span class="ew-pill is-ok">{{ memoryKindLabel(activeMemory) }}</span>
          </div>
          <p v-if="activeMemory.full_text" class="ew-note">{{ activeMemory.full_text }}</p>
          <p v-if="activeMemory.key_dialogue" class="ew-voice">{{ activeMemory.key_dialogue }}</p>
          <div class="ew-row" style="margin-top:7px;">
            <span v-if="!isNarrativeRecord(activeMemory)" class="ew-pill">{{ MEMORY_SOURCE_LABEL[activeMemory.source_type] }}</span>
            <span v-if="activeMemory.location" class="ew-pill is-sky">{{ activeMemory.location }}</span>
            <span v-if="isUncertainMemory(activeMemory)" class="ew-pill is-warn">未证实</span>
            <span v-if="isNarrativeRecord(activeMemory)" class="ew-muted">整楼纪要只列涉及人物，具体知情范围见单项记忆。</span>
            <span class="ew-muted">{{ activeMemory.story_time }}</span>
          </div>
        </div>

        <div v-if="visiblePropagationPath.length > 0" class="ew-soft-box">
          <div class="ew-soft-label"><b>知情传播链</b></div>
          <p v-for="(hop, idx) in visiblePropagationPath" :key="idx" class="ew-note">
            {{ nameOf(hop.from_id) }} —[{{ hop.medium }}]→ {{ nameOf(hop.to_id) }}{{ !immersive && hop.distorted ? '（已走样）' : '' }}{{ hop.story_time ? ` · ${hop.story_time}` : '' }}
          </p>
        </div>

        <template v-if="!immersive">
          <div v-for="lane in lanes" :key="lane.key" class="ew-soft-box">
            <div class="ew-soft-label">
              <span class="ew-row"><span class="ew-lane-dot" :class="`is-${lane.key}`" /><b>{{ lane.label }}</b></span>
              <span>{{ lane.people.length }}</span>
            </div>
            <div class="ew-row">
              <button
                v-for="p in lane.people"
                :key="p.entity_id"
                type="button"
                class="ew-rail-item"
                @click="focusOn(p.entity_id); activeTab = 'network'"
              >
                <img v-if="p.avatar_ref" :src="p.avatar_ref" class="ew-avatar ew-avatar-sm" width="20" height="20" :alt="p.name" style="width:20px;height:20px;" />
                <span v-else class="ew-avatar ew-avatar-sm" style="width:20px;height:20px;font-size:10px;">{{ p.name.slice(0, 1) }}</span>
                <span>{{ p.name }}</span>
              </button>
              <span v-if="lane.people.length === 0" class="ew-muted">—</span>
            </div>
          </div>
        </template>
        <div v-else class="ew-soft-box is-secret">
          <p class="ew-note">沉浸见闻下已隐藏上帝视角的全员知情矩阵（防剧透），切至顶栏「上帝」可查看四档知情分组。</p>
        </div>
      </template>

      <div v-if="disclosures.length > 0" class="ew-block">
        <div class="ew-block-title">延迟揭晓边（到达揭晓序前互不串名）</div>
        <div v-for="d in disclosures" :key="d.edge_id" class="ew-soft-box ew-row" style="justify-content:space-between;">
          <div class="ew-row">
            <b>{{ nameOf(d.subject_id) }}</b>
            <span class="ew-pill is-accent">{{ d.relation }}</span>
            <b>{{ nameOf(d.object_id) }}</b>
            <span class="ew-muted">序 ≥ {{ d.reveal_order }}</span>
          </div>
          <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" :aria-pressed="d.locked" @click="emit('toggle-disclosure-lock', d.edge_id)">
            {{ d.locked ? '已锁' : '锁定' }}
          </button>
        </div>
      </div>
    </section>

    <!-- 2. 统一记忆库 -->
    <section v-else class="ew-card">
      <div class="ew-slide-head">
        <h2 class="ew-slide-title">统一记忆库 <span class="ew-pill">{{ visibleMemories.length }}</span></h2>
        <button v-if="revision" type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="openMemEdit()">+ 补录</button>
      </div>

      <p class="ew-note">纪要记录整段经过。单项记忆只记录具体的人知道了什么。点一条记忆可查看知情人。</p>
      <div class="ew-mem-toolbar">
        <div class="ew-search">
          <input v-model="query" class="ew-input" type="search" autocomplete="off" aria-label="搜索记忆" placeholder="搜索记忆内容、原话或概念…" />
          <button type="button" class="ew-clear ew-infield" :class="{ 'is-on': query }" :tabindex="query ? 0 : -1" aria-label="清空搜索" @click="query = ''">
            <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6" /></svg>
          </button>
        </div>
        <select v-model="kindFilter" class="ew-select" aria-label="按类型筛选">
          <option value="all">全部类型</option>
          <option v-for="(label, kind) in MEMORY_KIND_LABEL" :key="kind" :value="kind" :disabled="immersive && kind === 'reflection'">{{ label }}</option>
        </select>
        <label v-if="!immersive && invalidatedCount > 0" class="ew-check-inline">
          <input v-model="showInvalidated" type="checkbox" />
          <span>含失效旧账({{ invalidatedCount }})</span>
        </label>
      </div>

      <!-- 补录 / 编辑记忆盒 -->
      <div v-if="editingMemId === '__new__'" class="ew-edit-box ew-form-block">
        <h3 class="ew-block-title">手动补录记忆</h3>
        <div class="ew-fields">
          <div class="ew-field">
            <label>类型
              <select v-model="memDraft.kind" class="ew-select">
                <option value="chronicle">剧情纪要</option>
                <option value="episodic">{{ MEMORY_KIND_LABEL.episodic }}</option>
                <option value="pinned">铭刻</option>
                <option value="rumor">传闻</option>
              </select>
            </label>
          </div>
          <div class="ew-field"><label>时刻<input v-model="memDraft.story_time" class="ew-input" /></label></div>
          <div class="ew-field"><label>地点<input v-model="memDraft.location" class="ew-input" /></label></div>
        </div>
        <div class="ew-field"><label>概要<input v-model="memDraft.summary" class="ew-input" placeholder="一句话概括发生了什么" /></label></div>
        <div class="ew-field"><label>完整经过（选填）<textarea v-model="memDraft.full_text" class="ew-textarea" rows="2" /></label></div>
        <div class="ew-field"><label>重要原话（选填）<textarea v-model="memDraft.key_dialogue" class="ew-textarea" rows="3" placeholder="每行一句，写上说话人和原话" /></label></div>
        <div v-if="npcs.length > 0" class="ew-field">
          <span>知情人物</span>
          <div class="ew-row">
            <button v-for="npc in npcs" :key="npc.entity_id" type="button" class="ew-btn ew-btn-sm ew-chip" :aria-pressed="memDraft.owner_ids.includes(npc.entity_id)" @click="toggleDraftOwner(npc.entity_id)">
              {{ npc.name }}
            </button>
          </div>
        </div>
        <div class="ew-row">
          <label class="ew-check-inline"><input v-model="memDraft.pinned" type="checkbox" /><span>直接铭刻</span></label>
          <span class="ew-spacer" />
          <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveMemEdit">保存补录</button>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingMemId = null">取消</button>
        </div>
      </div>

      <p v-if="visibleMemories.length === 0" class="ew-empty">暂无匹配记忆。</p>
      <div v-else class="ew-stack">
        <article v-for="m in pagedMemories" :key="m.memory_id" class="ew-mem-card" :class="{ 'is-active': activeMemory?.memory_id === m.memory_id }">
          <div class="ew-mem-head">
            <div class="ew-row">
              <span class="ew-pill" :class="m.pinned ? 'is-accent' : 'is-ok'">{{ memoryKindLabel(m) }}</span>
              <span v-if="!isNarrativeRecord(m)" class="ew-pill">{{ MEMORY_SOURCE_LABEL[m.source_type] }}</span>
              <span v-if="isInvalidatedMem(m)" class="ew-pill is-warn">已失效</span>
              <span v-if="isUncertainMemory(m)" class="ew-pill is-warn">未证实</span>
              <span class="ew-muted">{{ m.story_time }}</span>
            </div>
            <div class="ew-row">
              <button type="button" class="ew-mem-act-btn" :class="{ 'is-on': m.pinned }" :disabled="busy" @click="emit('toggle-memory', m.memory_id, { pinned: !m.pinned })">
                {{ m.pinned ? '★ 铭刻' : '铭刻' }}
              </button>
              <button type="button" class="ew-mem-act-btn" :class="{ 'is-on': m.locked }" :disabled="busy" @click="emit('toggle-memory', m.memory_id, { locked: !m.locked })">
                {{ m.locked ? '已锁' : '锁' }}
              </button>
              <button type="button" class="ew-mem-act-btn" :disabled="busy" @click="openMemEdit(m)">改</button>
              <button type="button" class="ew-mem-act-btn is-danger" :disabled="busy" @click="emit('delete-memory', m.memory_id)">删</button>
            </div>
          </div>

          <div v-if="editingMemId === m.memory_id" class="ew-edit-box ew-form-block">
            <div class="ew-fields">
              <div class="ew-field"><label>时刻<input v-model="memDraft.story_time" class="ew-input" /></label></div>
              <div class="ew-field"><label>地点<input v-model="memDraft.location" class="ew-input" /></label></div>
            </div>
            <div class="ew-field"><label>概要<input v-model="memDraft.summary" class="ew-input" /></label></div>
            <div class="ew-field"><label>完整经过<textarea v-model="memDraft.full_text" class="ew-textarea" rows="2" /></label></div>
            <div class="ew-field"><label>重要原话<textarea v-model="memDraft.key_dialogue" class="ew-textarea" rows="3" placeholder="每行一句，写上说话人和原话" /></label></div>
            <div class="ew-row">
              <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveMemEdit">保存</button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingMemId = null">取消</button>
            </div>
          </div>
          <template v-else>
            <button type="button" class="ew-mem-toggle" @click="inspectMemoryInKnow(m.memory_id)">
              {{ m.summary }}
            </button>
            <p v-if="m.key_dialogue" class="ew-voice">{{ m.key_dialogue }}</p>
            <div v-if="sourceText(m)" class="ew-mem-source">来源：{{ sourceText(m) }}</div>
          </template>
        </article>
        <button v-if="remainingMemoryCount > 0" type="button" class="ew-btn ew-btn-sm" @click="memoryPageLimit += MEMORY_PAGE_SIZE">
          加载更多记忆（剩余 {{ remainingMemoryCount }} 条）
        </button>
      </div>
    </section>

    <!-- 全屏关系图缩放弹窗 -->
    <div v-if="zoomOpen" class="ew-zoom-modal" role="dialog" aria-modal="true" aria-label="全屏关系图">
      <div class="ew-zoom-head">
        <b style="font-size:15px;">全屏关系图（可拖拽缩放）</b>
        <button type="button" class="ew-pill ew-pill-btn" @click="zoomOpen = false">收起 ×</button>
      </div>
      <div class="ew-zoom-stage" @pointerdown="onZoomStageDown" @pointermove="onZoomStageMove" @pointerup="onZoomStageUp" @pointercancel="onZoomStageUp">
        <div class="ew-zoom-inner" :style="{ transform: `translate(${zX}px, ${zY}px) scale(${zScale})` }">
          <svg class="ew-rel-svg" viewBox="0 0 380 310" @pointermove="onSvgMove" @pointerup="onSvgUp" @pointercancel="onSvgUp">
            <defs>
              <marker v-for="t in (['accent', 'rose', 'sky', 'gold'] as const)" :key="`zm-${t}`" :id="`ew-zm-${t}`" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M0 1 L7 4 L0 7 Z" :fill="toneVar(t)" />
              </marker>
              <clipPath v-for="n in canvasNodes" :key="`zcp-${n.id}`" :id="`ew-zcp-${n.id}`">
                <circle :cx="nodePositions.get(n.id)?.x ?? 0" :cy="nodePositions.get(n.id)?.y ?? 0" :r="n.id === centerId ? 22 : 19" />
              </clipPath>
            </defs>
            <template v-if="relMode === 'full'">
              <g v-for="p in canvasPairs" :key="`z-${p.key}`">
                <line :x1="nodePositions.get(p.aId)?.x" :y1="nodePositions.get(p.aId)?.y" :x2="nodePositions.get(p.bId)?.x" :y2="nodePositions.get(p.bId)?.y" :stroke="toneVar(p.tone)" :stroke-width="p.active ? 2 : 1.2" :stroke-dasharray="p.dashed ? '5 4' : undefined" :opacity="p.active ? 0.9 : 0.28" />
                <rect v-if="p.active" :x="((nodePositions.get(p.aId)!.x + nodePositions.get(p.bId)!.x) / 2) - 32" :y="((nodePositions.get(p.aId)!.y + nodePositions.get(p.bId)!.y) / 2) - 9" width="64" height="18" rx="9" fill="var(--ew-surface)" :stroke="toneVar(p.tone)" stroke-width="1.2" />
                <text v-if="p.active" :x="(nodePositions.get(p.aId)!.x + nodePositions.get(p.bId)!.x) / 2" :y="(nodePositions.get(p.aId)!.y + nodePositions.get(p.bId)!.y) / 2 + 0.5" text-anchor="middle" dominant-baseline="middle" font-size="9.5" font-weight="600" :fill="toneVar(p.tone)">{{ p.label }}</text>
              </g>
            </template>
            <template v-else>
              <g v-for="a in arrows" :key="a.key" style="cursor:pointer;" @click="selectedPairKey = a.otherId">
                <line :x1="a.x1" :y1="a.y1" :x2="a.x2" :y2="a.y2" :stroke="toneVar(a.tone)" stroke-width="1.5"
                  :stroke-dasharray="a.dashed ? '4 3' : undefined" :marker-end="`url(#ew-zm-${a.tone})`" />
                <rect :x="a.mx - 36" :y="a.my - 7" width="72" height="14" rx="7" fill="var(--ew-surface)" :stroke="toneVar(a.tone)" stroke-width="1" />
                <text :x="a.mx" :y="a.my" text-anchor="middle" dominant-baseline="middle" font-size="8.5" font-weight="600" :fill="toneVar(a.tone)">{{ a.label }}</text>
              </g>
            </template>
            <g v-for="n in canvasNodes" :key="`zn-${n.id}`" class="ew-rel-node" @pointerdown="onNodeDown(n.id, $event)">
              <title>{{ n.name }}</title>
              <circle :cx="nodePositions.get(n.id)?.x" :cy="nodePositions.get(n.id)?.y" :r="n.id === centerId ? 24 : 21" fill="var(--ew-surface)" :stroke="toneVar(n.tone)" stroke-width="2" />
              <image v-if="n.entity?.avatar_ref" :href="n.entity.avatar_ref" :x="(nodePositions.get(n.id)?.x ?? 0) - (n.id === centerId ? 22 : 19)" :y="(nodePositions.get(n.id)?.y ?? 0) - (n.id === centerId ? 22 : 19)" :width="n.id === centerId ? 44 : 38" :height="n.id === centerId ? 44 : 38" preserveAspectRatio="xMidYMin slice" :clip-path="`url(#ew-zcp-${n.id})`" />
              <text v-else :x="nodePositions.get(n.id)?.x" :y="(nodePositions.get(n.id)?.y ?? 0) + 1" text-anchor="middle" dominant-baseline="middle" font-family="var(--ew-voice)" font-weight="700" font-size="14" :fill="toneVar(n.tone)">{{ n.name.slice(0, 1) }}</text>
              <text :x="nodePositions.get(n.id)?.x" :y="(nodePositions.get(n.id)?.y ?? 0) + 30" text-anchor="middle" font-size="10" font-weight="600" fill="var(--ew-text)" :textLength="n.name.length > 5 ? 58 : undefined" lengthAdjust="spacingAndGlyphs">{{ nodeLabel(n.name) }}</text>
            </g>
          </svg>
        </div>
      </div>
      <div class="ew-zoom-foot">
        <div class="ew-row">
          <button type="button" class="ew-btn ew-btn-sm" @click="adjustZoom(-0.2)">－ 缩小</button>
          <button type="button" class="ew-btn ew-btn-sm" @click="resetZoom()">100%</button>
          <button type="button" class="ew-btn ew-btn-sm" @click="adjustZoom(0.2)">＋ 放大</button>
        </div>
        <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" @click="zoomOpen = false">完成</button>
      </div>
    </div>
  </div>
</template>
