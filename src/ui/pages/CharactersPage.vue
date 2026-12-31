<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { publicKnowledge } from '@/storage/visibility';
import { computeBirthdayReminder, computeDisplayAge, formatPromiseTime, formatThreadContent, isEntityRecentlyRevealed, resolveRegionChain } from '@/storage/schema';
import type {
  AttachmentStyle,
  CommSpeed,
  EntityGender,
  EntityRecord,
  ManualPhysiologyPatch,
  MemoryRecord,
  RelationPoint,
  Revision,
  RomanceMode,
  RomanceTemperament,
  SimTier,
  ThreadRecord,
} from '@/storage/schema';
import {
  AFFECTION_STAGE_OPTIONS,
  ATTACHMENT_STYLE_LABEL,
  ATTACHMENT_STYLE_OPTIONS,
  AWARENESS_CONFIRMED,
  ENTITY_STATUS_CLASS,
  ENTITY_STATUS_LABEL,
  GENDER_LABEL,
  GENDER_OPTIONS,
  RELATION_EMOTION_LABEL,
  ROMANCE_MODE_LABEL,
  ROMANCE_MODE_OPTIONS,
  ROMANCE_TEMPERAMENT_OPTIONS,
  SIM_TIER_LABEL,
  STANCE_STAGE_OPTIONS,
  THREAD_KIND_LABEL,
  THREAD_STATUS_LABEL,
  isEntityRomanceActive,
  relationLabel,
} from '../labels';

const props = defineProps<{
  revision: Revision | null;
  memories: MemoryRecord[];
  immersive: boolean;
  commSpeed?: CommSpeed;
  physiologyEnabled: boolean;
  busy?: boolean;
  focusEntityId?: string | null;
}>();

const emit = defineEmits<{
  (
    e: 'update-entity',
    entityId: string,
    patch: Partial<
      Omit<EntityRecord, 'entity_id' | 'kind' | 'state'> & {
        state?: Partial<EntityRecord['state']>;
        player_impression?: string;
        stance_stage?: string;
        affection_stage?: string;
        manual_physiology?: ManualPhysiologyPatch;
      }
    >,
  ): void;
  (e: 'merge-entities', sourceId: string, targetId: string): void;
  (e: 'delete-entity', entityId: string): void;
  (e: 'update-thread', threadId: string, patch: Partial<ThreadRecord>): void;
  (e: 'delete-thread', threadId: string): void;
}>();

const tierFilter = ref<'all' | SimTier>('all');
const searchQuery = ref('');
const selectedId = ref<string | null>(null);
const mobileDetailOpen = ref(false);
const manageOpenId = ref<string | null>(null);
const editOpenId = ref<string | null>(null);
const mergeOpenId = ref<string | null>(null);
const mergeTargetId = ref('');
const confirmDeleteId = ref<string | null>(null);
const deceasedForm = ref<{ id: string | null; time: string; reason: string }>({ id: null, time: '', reason: '' });

const editDraft = ref({
  name: '', aliasesText: '', identity_anchor: '', appearance: '', personality: '',
  scarsText: '', background: '', speech_habit: '', core_boundary: '', location_detail: '',
  doing: '', mood_state: '', next_intent: '', current_goal: '', inner_burden: '',
  secret_scheme: '', resources: '', player_impression: '', relation_stage: '', visibility: 'public' as 'public' | 'secret',
  physio_mode: '' as '' | ManualPhysiologyPatch['mode'], physio_weeks: 0, physio_awareness: '未知' as '未知' | '疑似' | '已确认', physio_months: 0,
  physio_initial: '',
});

const STATUS_RANK: Record<EntityRecord['status'], number> = {
  active: 0,
  unintroduced: 1,
  sleeping_auto: 2,
  sleeping_manual: 3,
  deceased: 4,
  archived: 5,
};

const entityNameById = computed(
  () => new Map((props.revision?.snapshot.entities ?? []).map((e) => [e.entity_id, e.name])),
);
const hiddenEntityIds = computed(() => {
  const set = new Set<string>();
  for (const e of props.revision?.snapshot.entities ?? []) {
    if (e.status === 'archived' || (props.immersive && e.visibility === 'secret')) set.add(e.entity_id);
  }
  return set;
});
function regionNameFor(regionId: string | null | undefined): string {
  if (!regionId || hiddenEntityIds.value.has(regionId)) return '';
  return entityNameById.value.get(regionId) ?? '';
}

const view = computed(() => props.immersive && props.revision
  ? publicKnowledge(props.revision, props.commSpeed).revision : props.revision);
const allNpcs = computed(() => {
  const entities = view.value?.snapshot.entities ?? [];
  return entities.filter((e) => e.kind === 'npc' && e.status !== 'archived')
    .sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9));
});

const filteredNpcs = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return allNpcs.value.filter((n) => {
    if (tierFilter.value !== 'all' && (n.sim_tier ?? 'focus') !== tierFilter.value) return false;
    if (!q) return true;
    const region = regionNameFor(n.state.location_region_id);
    return (
      n.name.toLowerCase().includes(q) ||
      n.aliases.some((a) => a.toLowerCase().includes(q)) ||
      (n.identity_anchor ?? '').toLowerCase().includes(q) ||
      (n.state.location_detail ?? '').toLowerCase().includes(q) ||
      region.toLowerCase().includes(q) ||
      (n.state.doing ?? '').toLowerCase().includes(q)
    );
  });
});

const selectedIndex = computed(() =>
  filteredNpcs.value.findIndex((n) => n.entity_id === selectedId.value),
);
const selectedNpc = computed(() =>
  (selectedIndex.value >= 0 ? filteredNpcs.value[selectedIndex.value] : filteredNpcs.value[0]) ?? null,
);
const selectedToneClass = computed(() =>
  toneClass(Math.max(0, selectedIndex.value)),
);

watch(
  [() => props.revision?.chat_id, () => props.immersive],
  () => {
    searchQuery.value = '';
    mobileDetailOpen.value = false;
    manageOpenId.value = null;
    editOpenId.value = null;
    mergeOpenId.value = null;
    confirmDeleteId.value = null;
    deceasedForm.value.id = null;
  },
);

watch(
  filteredNpcs,
  (list) => {
    if (!list.length) {
      selectedId.value = null;
    } else if (!selectedId.value || !list.some((n) => n.entity_id === selectedId.value)) {
      selectedId.value = list[0].entity_id;
    }
  },
  { immediate: true },
);

watch(
  () => props.focusEntityId,
  (id) => {
    if (!id) return;
    if (allNpcs.value.some((n) => n.entity_id === id)) {
      tierFilter.value = 'all';
      searchQuery.value = '';
      selectedId.value = id;
      mobileDetailOpen.value = true;
    }
  },
  { immediate: true },
);

function selectNpc(entityId: string, openMobile = true): void {
  selectedId.value = entityId;
  if (openMobile) mobileDetailOpen.value = true;
}

function stepNpc(delta: -1 | 1): void {
  const list = filteredNpcs.value;
  if (list.length < 2) return;
  const cur = Math.max(0, selectedIndex.value);
  const next = (cur + delta + list.length) % list.length;
  selectedId.value = list[next].entity_id;
}

function toneClass(idx: number): string {
  return `is-t${(idx % 4) + 1}`;
}

function relFor(npc: EntityRecord) {
  return props.revision?.snapshot.relations.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER' && (!props.immersive || r.visibility !== 'secret'));
}
function romanceModeOf(npc: EntityRecord): RomanceMode {
  return npc.romance_mode ?? 'auto';
}
function isRomanceOn(npc: EntityRecord): boolean {
  return isEntityRomanceActive(npc);
}
function relBadgeOf(npc: EntityRecord): string {
  return relationLabel(relFor(npc), isRomanceOn(npc), props.immersive);
}
function rosterSubOf(npc: EntityRecord): string {
  const loc = regionNameFor(npc.state.location_region_id) || npc.state.location_detail;
  const act = npc.state.doing || npc.identity_anchor || ENTITY_STATUS_LABEL[npc.status];
  return [loc, act].filter(Boolean).join(' · ');
}
function curveAxis(npc: EntityRecord): 'stance' | 'affection' {
  return isRomanceOn(npc) ? 'affection' : 'stance';
}
function curvePoints(npc: EntityRecord): RelationPoint[] {
  const rel = relFor(npc);
  return rel ? rel.history_points.filter((p) => p.axis === curveAxis(npc)).slice(-16) : [];
}
function floorRange(pts: RelationPoint[]): { min: number; max: number } {
  const floors = pts.map((p) => p.floor);
  return { min: Math.min(...floors), max: Math.max(...floors) };
}
function pointCoordsFor(pts: RelationPoint[]): Array<{ x: number; y: number }> {
  if (pts.length < 2) return [];
  const { min, max } = floorRange(pts);
  const span = max - min;
  return pts.map((p, i) => ({
    x: +(4 + (span > 0 ? (p.floor - min) / span : i / (pts.length - 1)) * 212).toFixed(1),
    y: +(100 - p.value).toFixed(1),
  }));
}
function polylineFor(pts: RelationPoint[]): string {
  return pointCoordsFor(pts).map((p) => `${p.x},${p.y}`).join(' ');
}
function areaPathFor(pts: RelationPoint[]): string {
  const c = pointCoordsFor(pts);
  if (c.length < 2) return '';
  return `${c.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ')} L${c[c.length - 1].x},100 L${c[0].x},100 Z`;
}
function curveHead(npc: EntityRecord, pts: RelationPoint[]): string {
  const rel = relFor(npc);
  const stage = (curveAxis(npc) === 'affection' ? rel?.affection_stage : rel?.stance_stage) ?? pts[pts.length - 1]?.stage_label ?? '';
  if (props.immersive) return stage;
  const val = curveAxis(npc) === 'affection' ? rel?.affection_value : rel?.stance_value;
  return val === undefined ? stage : `${stage} · ${val}`;
}

function peerRelationsFor(entityId: string) {
  return (props.revision?.snapshot.relations ?? [])
    .filter(
      (r) =>
        r.from_id === entityId &&
        r.to_id !== 'PLAYER' &&
        (!props.immersive || r.visibility !== 'secret') &&
        !hiddenEntityIds.value.has(r.to_id) &&
        (r.relation_type || r.summary),
    )
    .map((r) => ({
      key: `${r.from_id}->${r.to_id}`,
      target: entityNameById.value.get(r.to_id) ?? r.to_id,
      type: r.relation_type ?? '',
      summary: r.summary,
    }));
}

const visibleThreads = computed(() => {
  const rev = view.value, npc = selectedNpc.value;
  if (!rev || !npc) return [];
  return rev.snapshot.threads.filter(t => t.owner_id === npc.entity_id &&
    (t.status === 'active' || t.status === 'incubating' || t.status === 'converging'));
});
const localRegions = computed(() => {
  const rev = view.value;
  const entities = new Map(rev?.snapshot.entities.map(e => [e.entity_id, e]));
  return new Set(resolveRegionChain(rev?.player_region_id, entities).map(e => e.entity_id));
});

function reflectionsFor(entity: EntityRecord) {
  const idSet = new Set([entity.entity_id, ...(entity.merged_from_ids ?? [])]);
  return props.memories
    .filter((m) => m.kind === 'reflection' && !(m.invalidated_rev_ids?.length) && m.owner_ids.some((id) => idSet.has(id)))
    .slice(-2);
}

function physioDisplay(npc: EntityRecord): string {
  const p = npc.physiology;
  if (!props.physiologyEnabled || !p?.applicable || !p.phase) return '';
  const unconfirmed = p.conception_day != null && p.awareness !== AWARENESS_CONFIRMED;
  if (unconfirmed && props.immersive) return p.awareness === '疑似' ? '近来经期推迟、偶有晨间不适' : '';
  return p.phase + (unconfirmed ? `（本人${p.awareness}）` : '');
}

function canEditPhysiology(npc: EntityRecord) {
  return !props.immersive && props.physiologyEnabled && npc.gender !== 'male';
}
function openEditForm(npc: EntityRecord): void {
  editDraft.value = {
    name: npc.name,
    aliasesText: npc.aliases.join('、'),
    identity_anchor: npc.identity_anchor || '',
    appearance: npc.appearance || '',
    personality: npc.personality || '',
    scarsText: (npc.scars ?? []).join('；'),
    background: npc.background || '',
    speech_habit: npc.speech_habit || '',
    core_boundary: npc.core_boundary || '',
    location_detail: npc.state.location_detail || '',
    doing: npc.state.doing || '',
    mood_state: npc.state.mood_state || '',
    next_intent: npc.state.next_intent || '',
    current_goal: npc.state.current_goal || '',
    inner_burden: npc.state.inner_burden || '',
    secret_scheme: npc.state.secret_scheme || '',
    resources: npc.state.resources || '',
    player_impression: relFor(npc)?.impression || '',
    relation_stage: (isRomanceOn(npc) ? relFor(npc)?.affection_stage : relFor(npc)?.stance_stage) || '',
    visibility: npc.visibility ?? 'public',
    ...(() => {
      const p = canEditPhysiology(npc) ? npc.physiology : undefined;
      const mode: '' | ManualPhysiologyPatch['mode'] = !p ? ''
        : !p.applicable ? 'inapplicable'
        : p.conception_day != null ? 'pregnant'
        : p.lactation_month !== undefined ? 'lactation'
        : p.phase === '排卵期' ? 'ovulation' : 'cycle';
      const weeks = p?.pregnancy_week ?? 0;
      const awareness = p?.awareness ?? '未知';
      const months = p?.lactation_month ?? 0;
      return { physio_mode: mode, physio_weeks: weeks, physio_awareness: awareness, physio_months: months, physio_initial: `${mode}|${weeks}|${awareness}|${months}` };
    })(),
  };
  editOpenId.value = npc.entity_id;
}

function submitEditForm(npc: EntityRecord): void {
  const name = editDraft.value.name.trim() || npc.name;
  const aliases = editDraft.value.aliasesText.split(/[,，、;；]/).map((s) => s.trim()).filter((s) => s && s !== name);
  const statePatch: Partial<EntityRecord['state']> = {
    location_detail: editDraft.value.location_detail.trim(),
    doing: editDraft.value.doing.trim(),
    mood_state: editDraft.value.mood_state.trim(),
    next_intent: editDraft.value.next_intent.trim(),
    current_goal: editDraft.value.current_goal.trim() || undefined,
    inner_burden: editDraft.value.inner_burden.trim() || undefined,
    resources: editDraft.value.resources.trim() || undefined,
  };
  if (!props.immersive) statePatch.secret_scheme = editDraft.value.secret_scheme.trim() || undefined;
  // 只提交改动，避免把见闻视角中被隐藏的值写成空白。
  for (const key of Object.keys(statePatch) as (keyof typeof statePatch)[]) {
    if ((statePatch[key] ?? '') === (npc.state[key] ?? '')) delete statePatch[key];
  }
  const prevImp = relFor(npc)?.impression?.trim() || '';
  const nextImp = editDraft.value.player_impression.trim();
  const romanceNow = isRomanceOn(npc);
  const prevStage = (romanceNow ? relFor(npc)?.affection_stage : relFor(npc)?.stance_stage) || '';
  const nextStage = editDraft.value.relation_stage.trim();
  const physioSig = `${editDraft.value.physio_mode}|${editDraft.value.physio_weeks}|${editDraft.value.physio_awareness}|${editDraft.value.physio_months}`;
  const manualPhysio: ManualPhysiologyPatch | undefined =
    canEditPhysiology(npc) && editDraft.value.physio_mode && physioSig !== editDraft.value.physio_initial
      ? {
          mode: editDraft.value.physio_mode,
          ...(editDraft.value.physio_mode === 'pregnant' ? {
            ...(npc.physiology?.conception_day == null || Number(editDraft.value.physio_weeks) !== (npc.physiology.pregnancy_week ?? 0)
              ? { weeks: Number(editDraft.value.physio_weeks) || 0 } : {}),
            awareness: editDraft.value.physio_awareness,
          } : {}),
          ...(editDraft.value.physio_mode === 'lactation' ? { months: Number(editDraft.value.physio_months) || 0 } : {}),
        }
      : undefined;
  emit('update-entity', npc.entity_id, {
    name,
    aliases,
    identity_anchor: editDraft.value.identity_anchor.trim(),
    appearance: editDraft.value.appearance.trim() || undefined,
    personality: editDraft.value.personality.trim() || undefined,
    scars: editDraft.value.scarsText.split(/[;；\n]/).map((s) => s.trim()).filter(Boolean).slice(0, 3),
    background: editDraft.value.background.trim() || undefined,
    speech_habit: editDraft.value.speech_habit.trim() || undefined,
    core_boundary: editDraft.value.core_boundary.trim() || undefined,
    ...(nextImp !== prevImp ? { player_impression: nextImp } : {}),
    ...(nextStage && nextStage !== prevStage ? (romanceNow ? { affection_stage: nextStage } : { stance_stage: nextStage }) : {}),
    ...(manualPhysio ? { manual_physiology: manualPhysio } : {}),
    ...(!props.immersive ? { visibility: editDraft.value.visibility } : {}),
    state: statePatch,
  });
  editOpenId.value = null;
}

function removeScar(npc: EntityRecord, idx: number): void {
  emit('update-entity', npc.entity_id, { scars: (npc.scars ?? []).filter((_, i) => i !== idx) });
}

function submitMerge(npc: EntityRecord): void {
  if (!mergeTargetId.value || mergeTargetId.value === npc.entity_id) return;
  emit('merge-entities', npc.entity_id, mergeTargetId.value);
  mergeOpenId.value = null;
  mergeTargetId.value = '';
}

function openDeceasedForm(npc: EntityRecord): void {
  deceasedForm.value = {
    id: npc.entity_id,
    time: npc.deceased_at || props.revision?.story_time || '',
    reason: npc.deceased_reason || '',
  };
}

function submitDeceased(npc: EntityRecord): void {
  emit('update-entity', npc.entity_id, {
    status: 'deceased',
    deceased_at: deceasedForm.value.time.trim() || props.revision?.story_time || '',
    deceased_reason: deceasedForm.value.reason.trim(),
  });
  deceasedForm.value.id = null;
}

function toggleLock(npc: EntityRecord, field: string): void {
  const has = npc.locked_fields.includes(field);
  emit('update-entity', npc.entity_id, {
    locked_fields: has ? npc.locked_fields.filter((f) => f !== field) : [...npc.locked_fields, field],
  });
}

function onAvatarPick(npc: EntityRecord, ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || props.busy) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const maxSide = 720;
      let w = img.width;
      let h = img.height;
      if (Math.max(w, h) > maxSide) {
        const scale = maxSide / Math.max(w, h);
        w = Math.round(w * scale);
        h = Math.round(h * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/webp', 0.84);
      emit('update-entity', npc.entity_id, { avatar_ref: dataUrl.startsWith('data:image/webp') ? dataUrl : canvas.toDataURL('image/jpeg', 0.84) });
    };
    img.src = String(reader.result);
  };
  reader.readAsDataURL(file);
}
</script>

<template>
  <div class="ew-page ew-page-dir">
    <h1 class="ew-sr-only">人物</h1>
    <div class="ew-page-strip">
      <div class="ew-seg-bar" role="tablist" aria-label="人物层级筛选">
        <button type="button" class="ew-seg-pill" :class="{ 'is-active': tierFilter === 'all' }" @click="tierFilter = 'all'">
          全部 ({{ allNpcs.length }})
        </button>
        <button type="button" class="ew-seg-pill" :class="{ 'is-active': tierFilter === 'focus' }" @click="tierFilter = 'focus'">
          焦点 T1
        </button>
        <button type="button" class="ew-seg-pill" :class="{ 'is-active': tierFilter === 'peripheral' }" @click="tierFilter = 'peripheral'">
          外围 T2
        </button>
        <button type="button" class="ew-seg-pill" :class="{ 'is-active': tierFilter === 'background' }" @click="tierFilter = 'background'">
          静态 T3
        </button>
      </div>
    </div>

    <div v-if="allNpcs.length === 0" class="ew-card">
      <p class="ew-empty">
        还没有追踪任何人物。先在「此刻」页运行一轮推演，让 AI 自动识别重要角色。
      </p>
    </div>

    <div v-else class="ew-dir" :class="{ 'is-detail': mobileDetailOpen }">
      <!-- 左侧（手机为全屏列表）：可搜索纵向人物名录 -->
      <aside class="ew-dir-side" aria-label="人物名录">
        <div class="ew-dir-head">
          <div class="ew-search">
            <input
              v-model="searchQuery"
              type="search"
              class="ew-input"
              autocomplete="off"
              aria-label="搜索人物"
              placeholder="搜索姓名、别名、地点或近况…"
            />
            <button
              type="button"
              class="ew-clear ew-infield"
              :class="{ 'is-on': searchQuery }"
              :tabindex="searchQuery ? 0 : -1"
              aria-label="清空搜索"
              @click="searchQuery = ''"
            >
              <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 5l6 6M11 5l-6 6" /></svg>
            </button>
          </div>
          <div class="ew-dir-meta">
            <span>{{ searchQuery.trim() ? `匹配 ${filteredNpcs.length} / ${allNpcs.length} 人` : `共 ${filteredNpcs.length} 人` }}</span>
            <span>点击查看完整档案</span>
          </div>
        </div>

        <p v-if="filteredNpcs.length === 0" class="ew-empty">当前筛选下没有匹配的人物。</p>
        <div v-else class="ew-dir-list">
          <button
            v-for="(npc, idx) in filteredNpcs"
            :key="npc.entity_id"
            type="button"
            class="ew-dir-item"
            :class="{ 'is-active': selectedNpc?.entity_id === npc.entity_id }"
            :aria-current="selectedNpc?.entity_id === npc.entity_id ? 'true' : undefined"
            @click="selectNpc(npc.entity_id)"
          >
            <img v-if="npc.avatar_ref" :src="npc.avatar_ref" class="ew-avatar" width="34" height="34" :alt="npc.name" />
            <span v-else class="ew-avatar" :class="toneClass(idx)">{{ npc.name.slice(0, 1) }}</span>
            <div class="ew-dir-item-body">
              <div class="ew-dir-item-top">
                <span class="ew-dir-name">{{ npc.name }}</span>
                <span v-if="relBadgeOf(npc)" class="ew-pill is-accent">{{ relBadgeOf(npc) }}</span>
                <span v-else-if="npc.status !== 'active'" class="ew-pill" :class="ENTITY_STATUS_CLASS[npc.status]">
                  {{ ENTITY_STATUS_LABEL[npc.status] }}
                </span>
              </div>
              <span class="ew-dir-sub">{{ rosterSubOf(npc) }}</span>
            </div>
          </button>
        </div>
      </aside>

      <!-- 右侧（手机为全屏详情）：选中人物完整档案、立绘、走势与管理 -->
      <section v-if="selectedNpc" class="ew-dir-detail" :aria-label="`${selectedNpc.name} 完整档案`">
        <div class="ew-dir-mobile-bar">
          <button type="button" class="ew-btn ew-btn-sm" @click="mobileDetailOpen = false">
            ← 返回名录 ({{ filteredNpcs.length }})
          </button>
          <div v-if="filteredNpcs.length > 1" class="ew-row">
            <span class="ew-muted">{{ selectedIndex + 1 }} / {{ filteredNpcs.length }}</span>
            <button type="button" class="ew-btn ew-btn-sm" @click="stepNpc(-1)">上一位</button>
            <button type="button" class="ew-btn ew-btn-sm" @click="stepNpc(1)">下一位</button>
          </div>
        </div>

        <article class="ew-card ew-stack">
          <!-- 人物头卡：立绘框 + 基本标签 + 操作 -->
          <div class="ew-person-hero">
            <div class="ew-person-portrait" :class="selectedToneClass">
              <img v-if="selectedNpc.avatar_ref" :src="selectedNpc.avatar_ref" width="96" height="120" :alt="selectedNpc.name" />
              <span v-else class="ew-person-glyph" aria-hidden="true">{{ selectedNpc.name.slice(0, 1) }}</span>
            </div>
            <div class="ew-person-head-main">
              <div class="ew-person-title-row">
                <h2 class="ew-person-name">{{ selectedNpc.name }}</h2>
                <div class="ew-row">
                  <label class="ew-btn ew-btn-sm" :title="selectedNpc.avatar_ref ? '更换立绘' : '导入立绘'">
                    <span>{{ selectedNpc.avatar_ref ? '换立绘' : '导入立绘' }}</span>
                    <input type="file" accept="image/*" class="ew-sr-only" :disabled="busy" @change="onAvatarPick(selectedNpc, $event)" />
                  </label>
                  <button
                    v-if="selectedNpc.avatar_ref"
                    type="button"
                    class="ew-btn ew-btn-sm ew-btn-ghost"
                    :disabled="busy"
                    @click="emit('update-entity', selectedNpc.entity_id, { avatar_ref: '' })"
                  >
                    清除立绘
                  </button>
                  <button
                    type="button"
                    class="ew-btn ew-btn-sm"
                    :class="{ 'ew-btn-primary': manageOpenId === selectedNpc.entity_id }"
                    @click="manageOpenId = manageOpenId === selectedNpc.entity_id ? null : selectedNpc.entity_id"
                  >
                    {{ manageOpenId === selectedNpc.entity_id ? '收起管理' : '管理' }}
                  </button>
                </div>
              </div>

              <div class="ew-row">
                <span class="ew-pill" :class="ENTITY_STATUS_CLASS[selectedNpc.status]">{{ ENTITY_STATUS_LABEL[selectedNpc.status] }}</span>
                <span v-if="selectedNpc.gender" class="ew-pill">{{ GENDER_LABEL[selectedNpc.gender] }}</span>
                <span class="ew-pill">恋爱：{{ ROMANCE_MODE_LABEL[romanceModeOf(selectedNpc)] }}</span>
                <span v-if="!immersive && selectedNpc.visibility === 'secret'" class="ew-pill is-warn">保密</span>
                <span v-if="revision && isEntityRecentlyRevealed(selectedNpc, revision.floor, revision.story_day)" class="ew-pill is-accent">近期曝光</span>
                <span v-if="!immersive && selectedNpc.sim_tier" class="ew-pill">{{ SIM_TIER_LABEL[selectedNpc.sim_tier] }}</span>
                <span v-if="relBadgeOf(selectedNpc)" class="ew-pill is-accent">{{ relBadgeOf(selectedNpc) }}</span>
                <span v-if="relFor(selectedNpc)?.emotion_state && relFor(selectedNpc)?.emotion_state !== 'normal' && relFor(selectedNpc)?.emotion_state !== 'ruptured'" class="ew-pill is-warn">
                  {{ RELATION_EMOTION_LABEL[relFor(selectedNpc)!.emotion_state!] }}
                </span>
                <span v-if="computeDisplayAge(selectedNpc.birth_date, revision?.story_time, selectedNpc.age)" class="ew-pill">
                  {{ computeDisplayAge(selectedNpc.birth_date, revision?.story_time, selectedNpc.age) }}
                </span>
                <span v-if="computeBirthdayReminder(selectedNpc.birth_date, revision?.story_time)" class="ew-pill is-accent">
                  {{ computeBirthdayReminder(selectedNpc.birth_date, revision?.story_time) }}
                </span>
                <span v-if="physioDisplay(selectedNpc)" class="ew-pill">{{ physioDisplay(selectedNpc) }}</span>
              </div>

              <p v-if="(!immersive && selectedNpc.state.last_voice_snippet) || selectedNpc.core_boundary || selectedNpc.identity_anchor" class="ew-voice" style="margin-top:0;">
                “{{ (!immersive && selectedNpc.state.last_voice_snippet) || selectedNpc.core_boundary || selectedNpc.identity_anchor }}”
              </p>
            </div>
          </div>

          <!-- 管理操作面板 -->
          <div v-if="manageOpenId === selectedNpc.entity_id" class="ew-edit-box">
            <div class="ew-controls" style="border-top:0; padding-top:0;">
              <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="editOpenId === selectedNpc.entity_id ? (editOpenId = null) : openEditForm(selectedNpc)">
                {{ editOpenId === selectedNpc.entity_id ? '收起编辑' : '编辑档案' }}
              </button>
              <button v-if="allNpcs.length >= 2" type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="mergeOpenId = mergeOpenId === selectedNpc.entity_id ? null : selectedNpc.entity_id; mergeTargetId = ''">
                合并重复
              </button>
              <select
                class="ew-select"
                aria-label="性别"
                :disabled="busy"
                :value="selectedNpc.gender || ''"
                @change="emit('update-entity', selectedNpc.entity_id, { gender: (($event.target as HTMLSelectElement).value || undefined) as EntityGender | undefined })"
              >
                <option value="">性别未标</option>
                <option v-for="g in GENDER_OPTIONS" :key="g" :value="g">{{ GENDER_LABEL[g] }}</option>
              </select>
              <select
                class="ew-select"
                aria-label="恋爱线控制"
                :disabled="busy"
                :value="romanceModeOf(selectedNpc)"
                @change="emit('update-entity', selectedNpc.entity_id, { romance_mode: ($event.target as HTMLSelectElement).value as RomanceMode })"
              >
                <option v-for="m in ROMANCE_MODE_OPTIONS" :key="m" :value="m">恋爱：{{ ROMANCE_MODE_LABEL[m] }}</option>
              </select>
              <select
                v-if="isRomanceOn(selectedNpc)"
                class="ew-select"
                aria-label="情感倾向"
                :disabled="busy"
                :value="selectedNpc.romance_temperament || '常规'"
                @change="emit('update-entity', selectedNpc.entity_id, { romance_temperament: ($event.target as HTMLSelectElement).value as RomanceTemperament })"
              >
                <option v-for="t in ROMANCE_TEMPERAMENT_OPTIONS" :key="t" :value="t">{{ t }}</option>
              </select>
              <select
                v-if="!immersive && isRomanceOn(selectedNpc)"
                class="ew-select"
                aria-label="依恋模式"
                :disabled="busy"
                :value="selectedNpc.attachment_style || ''"
                @change="emit('update-entity', selectedNpc.entity_id, { attachment_style: (($event.target as HTMLSelectElement).value || undefined) as AttachmentStyle | undefined })"
              >
                <option value="">依恋未标</option>
                <option v-for="a in ATTACHMENT_STYLE_OPTIONS" :key="a" :value="a">{{ ATTACHMENT_STYLE_LABEL[a] }}</option>
              </select>
              <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="toggleLock(selectedNpc, 'doing')">
                {{ selectedNpc.locked_fields.includes('doing') ? '解除锁定' : '锁定在做' }}
              </button>
              <button
                v-if="selectedNpc.status !== 'deceased'"
                type="button"
                class="ew-btn ew-btn-sm"
                :disabled="busy"
                @click="emit('update-entity', selectedNpc.entity_id, { status: selectedNpc.status === 'active' ? 'sleeping_manual' : 'active' })"
              >
                {{ selectedNpc.status === 'active' ? '休眠' : '唤醒' }}
              </button>
              <button v-if="selectedNpc.status !== 'deceased'" type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="openDeceasedForm(selectedNpc)">
                标记已故
              </button>
              <button v-else type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="emit('update-entity', selectedNpc.entity_id, { status: 'active' })">
                恢复在世
              </button>
              <button v-if="confirmDeleteId !== selectedNpc.entity_id" type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="confirmDeleteId = selectedNpc.entity_id">
                删错建档
              </button>
              <template v-else>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="confirmDeleteId = null; emit('delete-entity', selectedNpc.entity_id)">
                  确认删除
                </button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="confirmDeleteId = null">取消</button>
              </template>
            </div>

            <!-- 编辑档案表单 -->
            <div v-if="editOpenId === selectedNpc.entity_id" class="ew-soft-box">
              <div class="ew-fields">
                <div class="ew-field"><label>正式名称<input v-model="editDraft.name" class="ew-input" /></label></div>
                <div class="ew-field"><label>别名/绿灯词<input v-model="editDraft.aliasesText" class="ew-input" /></label></div>
                <div class="ew-field"><label>身份锚点<input v-model="editDraft.identity_anchor" class="ew-input" /></label></div>
                <div class="ew-field"><label>位置<input v-model="editDraft.location_detail" class="ew-input" /></label></div>
                <div class="ew-field"><label>在做<input v-model="editDraft.doing" class="ew-input" /></label></div>
                <div class="ew-field"><label>状态/情绪<input v-model="editDraft.mood_state" class="ew-input" /></label></div>
                <div class="ew-field"><label>打算<input v-model="editDraft.next_intent" class="ew-input" /></label></div>
                <div class="ew-field"><label>当前目标<input v-model="editDraft.current_goal" class="ew-input" /></label></div>
                <div class="ew-field"><label>心事<input v-model="editDraft.inner_burden" class="ew-input" /></label></div>
                <div class="ew-field"><label>资源/筹码<input v-model="editDraft.resources" class="ew-input" /></label></div>
                <div class="ew-field"><label>对主角印象<input v-model="editDraft.player_impression" class="ew-input" placeholder="他眼里对主角的一句话印象/偏见" /></label></div>
                <div class="ew-field">
                  <label>{{ isRomanceOn(selectedNpc) ? '当前好感阶段' : '当前立场阶段' }}
                    <select v-model="editDraft.relation_stage" class="ew-select">
                      <option value="">保持当前</option>
                      <option v-for="st in (isRomanceOn(selectedNpc) ? AFFECTION_STAGE_OPTIONS : STANCE_STAGE_OPTIONS)" :key="st" :value="st">{{ st }}</option>
                    </select>
                  </label>
                </div>
                <div v-if="canEditPhysiology(selectedNpc)" class="ew-field">
                  <label>生理状态
                    <select v-model="editDraft.physio_mode" class="ew-select">
                      <option value="">保持当前</option>
                      <option value="cycle">正常周期</option>
                      <option value="ovulation">排卵期</option>
                      <option value="pregnant">已怀孕</option>
                      <option value="lactation">哺乳期</option>
                      <option value="inapplicable">不适用</option>
                      <option value="clear">清空记录</option>
                    </select>
                  </label>
                </div>
                <div v-if="canEditPhysiology(selectedNpc) && editDraft.physio_mode === 'pregnant'" class="ew-field">
                  <label>孕周（0~42）<input v-model.number="editDraft.physio_weeks" type="number" min="0" max="42" class="ew-input" /></label>
                </div>
                <div v-if="canEditPhysiology(selectedNpc) && editDraft.physio_mode === 'pregnant'" class="ew-field">
                  <label>怀孕知晓
                    <select v-model="editDraft.physio_awareness" class="ew-select">
                      <option value="未知">本人未知</option>
                      <option value="疑似">疑似</option>
                      <option value="已确认">已确认</option>
                    </select>
                  </label>
                </div>
                <div v-if="canEditPhysiology(selectedNpc) && editDraft.physio_mode === 'lactation'" class="ew-field">
                  <label>哺乳月数（0~36）<input v-model.number="editDraft.physio_months" type="number" min="0" max="36" step="0.5" class="ew-input" /></label>
                </div>
                <div class="ew-field"><label>核心底线<input v-model="editDraft.core_boundary" class="ew-input" /></label></div>
                <div class="ew-field"><label>外貌特征<input v-model="editDraft.appearance" class="ew-input" /></label></div>
                <div class="ew-field"><label>核心性格<input v-model="editDraft.personality" class="ew-input" /></label></div>
                <div class="ew-field"><label>经历留痕<input v-model="editDraft.scarsText" class="ew-input" /></label></div>
                <div class="ew-field"><label>言行习惯<input v-model="editDraft.speech_habit" class="ew-input" /></label></div>
                <div class="ew-field"><label>公开来历<input v-model="editDraft.background" class="ew-input" /></label></div>
                <div v-if="!immersive" class="ew-field"><label>暗线账本<input v-model="editDraft.secret_scheme" class="ew-input" /></label></div>
                <div v-if="!immersive" class="ew-field">
                  <label>公开性
                    <select v-model="editDraft.visibility" class="ew-select">
                      <option value="public">公开</option>
                      <option value="secret">保密</option>
                    </select>
                  </label>
                </div>
              </div>
              <div class="ew-row ew-form-block" style="margin-bottom:0;">
                <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="submitEditForm(selectedNpc)">保存修改</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editOpenId = null">取消</button>
              </div>
            </div>

            <!-- 合并重复表单 -->
            <div v-if="mergeOpenId === selectedNpc.entity_id" class="ew-soft-box">
              <p class="ew-note" style="margin-bottom:6px;">将「{{ selectedNpc.name }}」合并进目标主档案（别名、关系与线索一并迁移）：</p>
              <div class="ew-row">
                <select v-model="mergeTargetId" class="ew-select ew-mid" aria-label="合并目标人物">
                  <option value="">选择保留的主档案…</option>
                  <option v-for="other in allNpcs.filter((x) => x.entity_id !== selectedNpc.entity_id)" :key="other.entity_id" :value="other.entity_id">
                    {{ other.name }}
                  </option>
                </select>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy || !mergeTargetId" @click="submitMerge(selectedNpc)">确认合并</button>
              </div>
            </div>

            <!-- 标记已故表单 -->
            <div v-if="deceasedForm.id === selectedNpc.entity_id" class="ew-soft-box">
              <div class="ew-fields">
                <input v-model="deceasedForm.time" class="ew-input" placeholder="死亡时间" aria-label="死亡时间" />
                <input v-model="deceasedForm.reason" class="ew-input" placeholder="死因简述" aria-label="死因简述" />
              </div>
              <div class="ew-row ew-form-block" style="margin-bottom:0;">
                <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="submitDeceased(selectedNpc)">确认已故</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="deceasedForm.id = null">取消</button>
              </div>
            </div>
          </div>

          <!-- 档案键值表 -->
          <div class="ew-kv-list">
            <div v-if="selectedNpc.identity_anchor" class="ew-kv-row"><span class="ew-kv-k">身份</span><span class="ew-kv-v">{{ selectedNpc.identity_anchor }}</span></div>
            <div v-if="relFor(selectedNpc)?.impression" class="ew-kv-row"><span class="ew-kv-k">对主角印象</span><span class="ew-kv-v">{{ relFor(selectedNpc)?.impression }}</span></div>
            <div class="ew-kv-row"><span class="ew-kv-k">位置</span><span class="ew-kv-v">{{ [regionNameFor(selectedNpc.state.location_region_id), selectedNpc.state.location_detail].filter(Boolean).join(' · ') || '未知' }}</span></div>
            <div class="ew-kv-row">
              <span class="ew-kv-k">在做</span>
              <span class="ew-kv-v">{{ selectedNpc.state.doing || '—' }} <span v-if="selectedNpc.locked_fields.includes('doing')" class="ew-pill">已锁</span></span>
            </div>
            <div v-if="selectedNpc.state.mood_state" class="ew-kv-row"><span class="ew-kv-k">状态</span><span class="ew-kv-v">{{ selectedNpc.state.mood_state }}</span></div>
            <div v-if="selectedNpc.state.next_intent" class="ew-kv-row"><span class="ew-kv-k">打算</span><span class="ew-kv-v">{{ selectedNpc.state.next_intent }}</span></div>
            <div v-if="selectedNpc.state.current_goal" class="ew-kv-row"><span class="ew-kv-k">当前目标</span><span class="ew-kv-v">{{ selectedNpc.state.current_goal }}</span></div>
            <div v-if="selectedNpc.state.inner_burden" class="ew-kv-row"><span class="ew-kv-k">心事</span><span class="ew-kv-v">{{ selectedNpc.state.inner_burden }}</span></div>
            <div v-if="!immersive && selectedNpc.state.secret_scheme" class="ew-kv-row"><span class="ew-kv-k">暗线账本</span><span class="ew-kv-v">{{ selectedNpc.state.secret_scheme }}</span></div>
            <div v-if="selectedNpc.state.anomaly_trace" class="ew-kv-row"><span class="ew-kv-k">异常痕迹</span><span class="ew-kv-v">{{ selectedNpc.state.anomaly_trace }}</span></div>
            <div v-if="selectedNpc.state.resources" class="ew-kv-row"><span class="ew-kv-k">资源/筹码</span><span class="ew-kv-v">{{ selectedNpc.state.resources }}</span></div>
            <div v-if="selectedNpc.core_boundary" class="ew-kv-row"><span class="ew-kv-k">核心底线</span><span class="ew-kv-v">{{ selectedNpc.core_boundary }}</span></div>
            <div v-if="selectedNpc.appearance" class="ew-kv-row"><span class="ew-kv-k">外貌特征</span><span class="ew-kv-v">{{ selectedNpc.appearance }}</span></div>
            <div v-if="selectedNpc.personality" class="ew-kv-row"><span class="ew-kv-k">核心性格</span><span class="ew-kv-v">{{ selectedNpc.personality }}</span></div>
            <div v-if="selectedNpc.scars?.length" class="ew-kv-row">
              <span class="ew-kv-k">经历留痕</span>
              <span class="ew-kv-v">
                <span v-for="(sc, si) in selectedNpc.scars" :key="`${sc}-${si}`" class="ew-pill" style="margin:0 4px 4px 0;">
                  {{ sc }}
                  <button type="button" class="ew-pill-x" :disabled="busy" :aria-label="`移除留痕 ${sc}`" @click="removeScar(selectedNpc, si)">×</button>
                </span>
              </span>
            </div>
            <div v-if="selectedNpc.background" class="ew-kv-row"><span class="ew-kv-k">公开来历</span><span class="ew-kv-v">{{ selectedNpc.background }}</span></div>
            <div v-if="selectedNpc.speech_habit" class="ew-kv-row"><span class="ew-kv-k">言行习惯</span><span class="ew-kv-v">{{ selectedNpc.speech_habit }}</span></div>
            <div v-if="selectedNpc.birth_date" class="ew-kv-row"><span class="ew-kv-k">出生日期</span><span class="ew-kv-v">{{ selectedNpc.birth_date }}</span></div>
            <div v-if="selectedNpc.state.attire_items" class="ew-kv-row"><span class="ew-kv-k">随身穿着</span><span class="ew-kv-v">{{ selectedNpc.state.attire_items }}</span></div>
            <div v-if="selectedNpc.state.injury_stamina" class="ew-kv-row"><span class="ew-kv-k">伤势体力</span><span class="ew-kv-v">{{ selectedNpc.state.injury_stamina }}</span></div>
            <div v-if="selectedNpc.state.afterglow_note" class="ew-kv-row"><span class="ew-kv-k">近况余波</span><span class="ew-kv-v">{{ selectedNpc.state.afterglow_note }}</span></div>
            <div v-if="selectedNpc.status === 'deceased'" class="ew-kv-row"><span class="ew-kv-k">已故</span><span class="ew-kv-v">{{ selectedNpc.deceased_at || '时间未记' }} · {{ selectedNpc.deceased_reason || '原因未记' }}</span></div>
          </div>

          <!-- 立场/好感走势图 -->
          <figure v-if="curvePoints(selectedNpc).length >= 2" class="ew-chart">
            <figcaption class="ew-chart-head">
              <span>{{ curveAxis(selectedNpc) === 'affection' ? '好感走势' : '立场走势' }}</span>
              <b>{{ curveHead(selectedNpc, curvePoints(selectedNpc)) }}</b>
            </figcaption>
            <div class="ew-plot">
              <div v-if="!immersive" class="ew-plot-y" aria-hidden="true"><span>100</span><span>50</span><span>0</span></div>
              <svg class="ew-plot-svg" viewBox="0 0 220 100" preserveAspectRatio="none" role="img" :aria-label="`${selectedNpc.name}关系走势`">
                <line x1="0" y1="0" x2="220" y2="0" />
                <line x1="0" y1="50" x2="220" y2="50" />
                <line x1="0" y1="100" x2="220" y2="100" />
                <path class="ew-plot-area" :class="{ 'is-romance': curveAxis(selectedNpc) === 'affection' }" :d="areaPathFor(curvePoints(selectedNpc))" />
                <polyline :class="{ 'is-romance': curveAxis(selectedNpc) === 'affection' }" :points="polylineFor(curvePoints(selectedNpc))" />
              </svg>
            </div>
            <div class="ew-plot-x" aria-hidden="true">
              <span>第 {{ floorRange(curvePoints(selectedNpc)).min }} 楼</span>
              <span>第 {{ floorRange(curvePoints(selectedNpc)).max }} 楼</span>
            </div>
          </figure>

          <!-- 人际与隶属 -->
          <div v-if="peerRelationsFor(selectedNpc.entity_id).length > 0" class="ew-soft-box">
            <div class="ew-soft-label"><b>人际与隶属</b><span>{{ peerRelationsFor(selectedNpc.entity_id).length }}</span></div>
            <div v-for="pr in peerRelationsFor(selectedNpc.entity_id)" :key="pr.key" style="margin-top:5px; font-size:13px;">
              <b>{{ pr.target }}</b> <span v-if="pr.type" class="ew-pill">{{ pr.type }}</span>
              <div v-if="pr.summary" class="ew-note">{{ pr.summary }}</div>
            </div>
          </div>

          <!-- 未了推进项 -->
          <div v-if="visibleThreads.length" class="ew-soft-box">
            <div class="ew-soft-label"><b>未了推进项</b></div>
            <div v-for="t in visibleThreads" :key="t.thread_id" style="margin-top:6px;">
              <div class="ew-row">
                <b>{{ THREAD_KIND_LABEL[t.kind] }} · {{ t.title }}</b>
                <span class="ew-pill" :class="{ 'is-warn': t.status === 'converging' }">{{ THREAD_STATUS_LABEL[t.status] }}</span>
                <span v-if="t.visibility === 'secret'" class="ew-pill is-bad">保密</span>
                <span class="ew-spacer" />
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="emit('update-thread', t.thread_id, { status: 'completed', result: '玩家手动结案' })">结案</button>
                <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="emit('delete-thread', t.thread_id)">删</button>
              </div>
              <p class="ew-note">{{ formatThreadContent(t) }} {{ t.kind === 'promise' ? formatPromiseTime(t) : '' }}</p>
              <template v-if="t.kind === 'personal_plot'">
                <div v-if="t.clock_steps || t.due_label || t.due_day !== null" class="ew-row">
                  <span v-if="t.clock_steps" class="ew-dot-clock">
                    进度
                    <i v-for="k in t.clock_steps" :key="k" :class="{ on: k <= (t.clock_progress ?? 0), urgent: t.status === 'converging' }" />
                    {{ t.clock_progress ?? 0 }}/{{ t.clock_steps }}
                  </span>
                  <span v-if="t.due_label || t.due_day !== null" class="ew-note">期限{{ formatPromiseTime(t) }}</span>
                </div>
                <p v-if="t.external_sign && (!immersive || (t.location_region_id && localRegions.has(t.location_region_id)))" class="ew-note">
                  <b>外部征兆</b> {{ t.external_sign }}
                </p>
              </template>
            </div>
          </div>

          <!-- 信念结晶 -->
          <div v-if="!immersive && reflectionsFor(selectedNpc).length > 0" class="ew-soft-box is-secret">
            <div class="ew-soft-label"><b>信念结晶</b></div>
            <p v-for="rf in reflectionsFor(selectedNpc)" :key="rf.memory_id" class="ew-note">{{ rf.summary }}</p>
          </div>
        </article>
      </section>
      <div v-else class="ew-dir-detail">
        <div class="ew-card"><p class="ew-empty">从左侧名录中点选一位人物查看完整档案。</p></div>
      </div>
    </div>
  </div>
</template>
