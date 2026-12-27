<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { computeBirthdayReminder, computeDisplayAge, isEntityRecentlyRevealed } from '@/storage/schema';
import type {
  AttachmentStyle,
  EntityGender,
  EntityRecord,
  MemoryRecord,
  RelationPoint,
  Revision,
  RomanceMode,
  RomanceTemperament,
} from '@/storage/schema';
import {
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
  THREAD_KIND_LABEL,
  THREAD_STATUS_LABEL,
  isEntityRomanceActive,
  relationLabel,
} from '../labels';
import type { ThreadRecord } from '@/storage/schema';

const props = defineProps<{
  revision: Revision | null;
  memories: MemoryRecord[];
  immersive: boolean;
  physiologyEnabled: boolean;
  busy?: boolean;
}>();

const emit = defineEmits<{
  (
    e: 'update-entity',
    entityId: string,
    patch: Partial<
      Omit<EntityRecord, 'entity_id' | 'kind' | 'state'> & {
        state?: Partial<EntityRecord['state']>;
      }
    >,
  ): void;
  (e: 'merge-entities', sourceId: string, targetId: string): void;
  (e: 'delete-entity', entityId: string): void;
  (e: 'update-thread', threadId: string, patch: Partial<ThreadRecord>): void;
  (e: 'delete-thread', threadId: string): void;
}>();

const deceasedForm = ref<{ open: boolean; time: string; reason: string }>({
  open: false,
  time: '',
  reason: '',
});

const editOpen = ref(false);
const mergeOpen = ref(false);
const mergeTargetId = ref('');
const confirmDelete = ref(false);

const editDraft = ref({
  name: '',
  aliasesText: '',
  identity_anchor: '',
  appearance: '',
  personality: '',
  scarsText: '',
  background: '',
  speech_habit: '',
  core_boundary: '',
  location_detail: '',
  doing: '',
  mood_state: '',
  next_intent: '',
  current_goal: '',
  inner_burden: '',
  secret_scheme: '',
  resources: '',
  visibility: 'public' as 'public' | 'secret',
});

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
    visibility: npc.visibility ?? 'public',
  };
  editOpen.value = true;
}

function submitEditForm(npc: EntityRecord): void {
  const name = editDraft.value.name.trim() || npc.name;
  const aliases = editDraft.value.aliasesText
    .split(/[,，、;；]/)
    .map((s) => s.trim())
    .filter((s) => s && s !== name);
  const statePatch: Partial<EntityRecord['state']> = {
    location_detail: editDraft.value.location_detail.trim(),
    doing: editDraft.value.doing.trim(),
    mood_state: editDraft.value.mood_state.trim(),
    next_intent: editDraft.value.next_intent.trim(),
    current_goal: editDraft.value.current_goal.trim() || undefined,
    inner_burden: editDraft.value.inner_burden.trim() || undefined,
    resources: editDraft.value.resources.trim() || undefined,
  };
  if (!props.immersive) {
    statePatch.secret_scheme = editDraft.value.secret_scheme.trim() || undefined;
  }
  emit('update-entity', npc.entity_id, {
    name,
    aliases,
    identity_anchor: editDraft.value.identity_anchor.trim(),
    appearance: editDraft.value.appearance.trim() || undefined,
    personality: editDraft.value.personality.trim() || undefined,
    scars: editDraft.value.scarsText
      .split(/[;；\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 3),
    background: editDraft.value.background.trim() || undefined,
    speech_habit: editDraft.value.speech_habit.trim() || undefined,
    core_boundary: editDraft.value.core_boundary.trim() || undefined,
    ...(!props.immersive ? { visibility: editDraft.value.visibility } : {}),
    state: statePatch,
  });
  editOpen.value = false;
}

function removeScar(npc: EntityRecord, idx: number): void {
  const next = (npc.scars ?? []).filter((_, i) => i !== idx);
  emit('update-entity', npc.entity_id, { scars: next });
}

function submitMerge(npc: EntityRecord): void {
  if (!mergeTargetId.value || mergeTargetId.value === npc.entity_id) return;
  emit('merge-entities', npc.entity_id, mergeTargetId.value);
  mergeOpen.value = false;
  mergeTargetId.value = '';
}

function openDeceasedForm(npc: EntityRecord): void {
  deceasedForm.value = {
    open: true,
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
  deceasedForm.value.open = false;
}

const selectedId = ref<string | null>(null);
const detailOpen = ref(false);
const detailEl = ref<HTMLElement | null>(null);

const npcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter(
    (e): e is EntityRecord =>
      e.kind === 'npc' && e.status !== 'archived' && (!props.immersive || e.visibility !== 'secret'),
  ),
);

watch(
  () => props.revision?.chat_id,
  () => {
    deceasedForm.value.open = false;
    editOpen.value = false;
    mergeOpen.value = false;
    confirmDelete.value = false;
  },
);

watch(
  npcs,
  (list) => {
    if (!list.length) {
      selectedId.value = null;
      return;
    }
    if (!selectedId.value || !list.some((n) => n.entity_id === selectedId.value)) {
      selectedId.value = list[0].entity_id;
    }
  },
  { immediate: true },
);

const selected = computed(() => npcs.value.find((n) => n.entity_id === selectedId.value) ?? null);

// 换一个人时详情回到顶部；列表自己滚动，不再带着整页上下跑
watch(selectedId, async () => {
  deceasedForm.value.open = false;
  editOpen.value = false;
  mergeOpen.value = false;
  confirmDelete.value = false;
  await nextTick();
  if (detailEl.value) detailEl.value.scrollTop = 0;
});

const entityNameById = computed(
  () => new Map((props.revision?.snapshot.entities ?? []).map((e) => [e.entity_id, e.name])),
);

const hiddenEntityIds = computed(() => {
  const set = new Set<string>();
  for (const e of props.revision?.snapshot.entities ?? []) {
    if (e.status === 'archived') set.add(e.entity_id);
    if (props.immersive && e.visibility === 'secret') {
      set.add(e.entity_id);
    }
  }
  return set;
});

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

function regionNameFor(regionId: string | null | undefined): string {
  if (!regionId || hiddenEntityIds.value.has(regionId)) return '';
  return entityNameById.value.get(regionId) ?? '';
}

function select(npc: EntityRecord): void {
  selectedId.value = npc.entity_id;
  detailOpen.value = true;
}

function relFor(npc: EntityRecord) {
  return props.revision?.snapshot.relations.find(
    (r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER',
  );
}

const AXIS_LABEL = { stance: '立场', affection: '好感' } as const;

function romanceModeOf(npc: EntityRecord): RomanceMode {
  return npc.romance_mode ?? 'auto';
}

function isRomanceOn(npc: EntityRecord): boolean {
  return isEntityRomanceActive(npc);
}

function curveAxis(npc: EntityRecord): 'stance' | 'affection' {
  return isRomanceOn(npc) ? 'affection' : 'stance';
}

function curvePoints(npc: EntityRecord): RelationPoint[] {
  const rel = relFor(npc);
  if (!rel) return [];
  return rel.history_points.filter((p) => p.axis === curveAxis(npc)).slice(-16);
}

/** viewBox 固定 220×100、y = 100 - 值；容器拉伸时用 non-scaling-stroke 保持线宽 */
/** 横轴按楼层等比排布；同一楼里有多个点（楼层跨度为 0）时才退回按序号等分 */
function pointCoordsFor(pts: RelationPoint[]): Array<{ x: number; y: number }> {
  if (pts.length < 2) return [];
  const { min, max } = floorRange(pts);
  const span = max - min;
  return pts.map((p, i) => {
    const t = span > 0 ? (p.floor - min) / span : i / (pts.length - 1);
    return { x: +(4 + t * 212).toFixed(1), y: +(100 - p.value).toFixed(1) };
  });
}

function polylineFor(pts: RelationPoint[]): string {
  return pointCoordsFor(pts)
    .map((p) => `${p.x},${p.y}`)
    .join(' ');
}

function areaPathFor(pts: RelationPoint[]): string {
  const coords = pointCoordsFor(pts);
  if (coords.length < 2) return '';
  const line = coords.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
  const first = coords[0];
  const last = coords[coords.length - 1];
  return `${line} L${last.x},100 L${first.x},100 Z`;
}

function floorRange(pts: RelationPoint[]): { min: number; max: number } {
  const floors = pts.map((p) => p.floor);
  return { min: Math.min(...floors), max: Math.max(...floors) };
}

function curveHead(npc: EntityRecord, pts: RelationPoint[]): string {
  const rel = relFor(npc);
  const stage =
    (curveAxis(npc) === 'affection' ? rel?.affection_stage : rel?.stance_stage) ??
    pts[pts.length - 1]?.stage_label ??
    '';
  if (props.immersive) return stage;
  const value = curveAxis(npc) === 'affection' ? rel?.affection_value : rel?.stance_value;
  return value === undefined ? stage : `${stage} · ${value}`;
}

function visibleThreads(entityId: string) {
  return (props.revision?.snapshot.threads ?? []).filter((t) => {
    if (t.owner_id !== entityId) return false;
    if (t.status !== 'active' && t.status !== 'incubating' && t.status !== 'converging') return false;
    if (props.immersive && t.visibility === 'secret') return false;
    return true;
  });
}

function reflectionsFor(entity: EntityRecord) {
  const idSet = new Set([entity.entity_id, ...(entity.merged_from_ids ?? [])]);
  return props.memories
    .filter(
      (m) =>
        m.kind === 'reflection' &&
        !(m.invalidated_rev_ids?.length) &&
        m.owner_ids.some((id) => idSet.has(id)),
    )
    .slice(-2);
}

const mergeTargets = computed(() => {
  const curId = selected.value?.entity_id;
  return curId ? npcs.value.filter((x) => x.entity_id !== curId) : [];
});

const selectedRel = computed(() => (selected.value ? relFor(selected.value) : undefined));
const selectedRomanceOn = computed(() =>
  selected.value ? isRomanceOn(selected.value) : false,
);
const selectedRelationLabel = computed(() =>
  selected.value
    ? relationLabel(selectedRel.value, selectedRomanceOn.value, props.immersive)
    : '',
);
const selectedCurveAxis = computed<'stance' | 'affection'>(() =>
  selected.value ? curveAxis(selected.value) : 'stance',
);
const selectedCurvePoints = computed(() =>
  selected.value ? curvePoints(selected.value) : [],
);
const selectedCurveHead = computed(() =>
  selected.value ? curveHead(selected.value, selectedCurvePoints.value) : '',
);
const selectedAreaPath = computed(() => areaPathFor(selectedCurvePoints.value));
const selectedPolyline = computed(() => polylineFor(selectedCurvePoints.value));
const selectedFloorRange = computed(() =>
  selectedCurvePoints.value.length > 0
    ? floorRange(selectedCurvePoints.value)
    : { min: 0, max: 0 },
);
const selectedAge = computed(() =>
  selected.value
    ? computeDisplayAge(selected.value.birth_date, props.revision?.story_time, selected.value.age)
    : '',
);
const selectedBirthday = computed(() =>
  selected.value
    ? computeBirthdayReminder(selected.value.birth_date, props.revision?.story_time)
    : '',
);
const selectedPhysio = computed(() =>
  selected.value ? physioDisplay(selected.value) : '',
);
const selectedRegionName = computed(() =>
  selected.value ? regionNameFor(selected.value.state.location_region_id) : '',
);
const selectedPeerRelations = computed(() =>
  selected.value ? peerRelationsFor(selected.value.entity_id) : [],
);
const selectedThreads = computed(() =>
  selected.value ? visibleThreads(selected.value.entity_id) : [],
);
const selectedReflections = computed(() =>
  selected.value ? reflectionsFor(selected.value) : [],
);

function physioDisplay(npc: EntityRecord): string {
  const p = npc.physiology;
  if (!props.physiologyEnabled || !p?.applicable || !p.phase) return '';
  const unconfirmed = p.conception_day != null && p.awareness !== AWARENESS_CONFIRMED;
  if (unconfirmed && props.immersive) {
    return p.awareness === '疑似' ? '近来经期推迟、偶有晨间不适' : '';
  }
  return p.phase + (unconfirmed ? `（本人${p.awareness}）` : '');
}

function toggleLock(npc: EntityRecord, field: string): void {
  const has = npc.locked_fields.includes(field);
  const next = has ? npc.locked_fields.filter((f) => f !== field) : [...npc.locked_fields, field];
  emit('update-entity', npc.entity_id, { locked_fields: next });
}

function onAvatarPick(npc: EntityRecord, ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || props.busy) return;
  const reader = new FileReader();
  reader.onerror = () => {
    console.warn('[彼方世界] 头像文件读取失败');
  };
  reader.onload = () => {
    const img = new Image();
    img.onerror = () => {
      console.warn('[彼方世界] 头像图片解码失败');
    };
    img.onload = () => {
      const size = 96;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const min = Math.min(img.width, img.height);
      const sx = (img.width - min) / 2;
      const sy = (img.height - min) / 2;
      ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
      emit('update-entity', npc.entity_id, { avatar_ref: canvas.toDataURL('image/jpeg', 0.78) });
    };
    img.src = String(reader.result);
  };
  reader.readAsDataURL(file);
}
</script>

<template>
  <div class="ew-page ew-page-people">
    <header class="ew-head">
      <div>
        <h1>人物</h1>
        <p class="ew-sub">镜头之外，他们各自在做什么、打算做什么。</p>
      </div>
    </header>

    <p v-if="npcs.length === 0" class="ew-empty">
      还没有追踪任何人物。先在「此刻」页运行一轮推演，让 AI 自动识别重要角色。
    </p>

    <div v-else class="ew-people" :class="{ 'is-detail': detailOpen }">
      <div class="ew-people-list" aria-label="人物列表">
        <button
          v-for="npc in npcs"
          :key="npc.entity_id"
          type="button"
          class="ew-person"
          :class="{ 'is-active': npc.entity_id === selectedId }"
          :aria-current="npc.entity_id === selectedId ? 'true' : undefined"
          @click="select(npc)"
        >
          <img
            v-if="npc.avatar_ref"
            :src="npc.avatar_ref"
            class="ew-avatar"
            width="36"
            height="36"
            :alt="npc.name"
          />
          <span v-else class="ew-avatar ew-avatar-fallback" aria-hidden="true">
            {{ npc.name.slice(0, 1) }}
          </span>
          <span class="ew-person-text">
            <span class="ew-person-name">
              {{ npc.name }}
              <span v-if="npc.state.proactive_reach" class="ew-person-dot" aria-hidden="true" />
              <span v-if="npc.state.proactive_reach" class="ew-sr-only">有未读来信</span>
            </span>
            <span class="ew-person-line">
              {{ npc.state.doing || npc.state.current_goal || npc.state.location_detail || '—' }}
            </span>
          </span>
        </button>
      </div>

      <article v-if="selected" ref="detailEl" class="ew-person-detail" :aria-label="selected.name">
        <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost ew-back" @click="detailOpen = false">
          返回列表
        </button>

        <div class="ew-person-head">
          <label class="ew-avatar-wrap" title="点击更换头像">
            <img
              v-if="selected.avatar_ref"
              :src="selected.avatar_ref"
              class="ew-avatar ew-avatar-lg"
              width="56"
              height="56"
              alt=""
            />
            <span v-else class="ew-avatar ew-avatar-lg ew-avatar-fallback" aria-hidden="true">
              {{ selected.name.slice(0, 1) }}
            </span>
            <span class="ew-sr-only">更换 {{ selected.name }} 的头像</span>
            <input
              type="file"
              accept="image/*"
              class="ew-sr-only"
              :disabled="busy"
              @change="onAvatarPick(selected, $event)"
            />
          </label>
          <div>
            <h2>{{ selected.name }}</h2>
            <p class="ew-note">{{ selected.identity_anchor || '暂无身份锚点' }}</p>
            <div class="ew-row">
              <span class="ew-pill" :class="ENTITY_STATUS_CLASS[selected.status]">
                {{ ENTITY_STATUS_LABEL[selected.status] }}
              </span>
              <span v-if="!immersive && selected.visibility === 'secret'" class="ew-pill is-warn">
                保密
              </span>
              <span
                v-if="revision && isEntityRecentlyRevealed(selected, revision.floor, revision.story_day)"
                class="ew-pill is-accent"
              >
                近期刚曝光
              </span>
              <span v-if="!immersive && selected.sim_tier" class="ew-pill">
                {{ SIM_TIER_LABEL[selected.sim_tier] }}
              </span>
              <span v-if="selectedRelationLabel" class="ew-pill is-accent">
                {{ selectedRelationLabel }}
              </span>
              <span
                v-if="
                  selectedRel?.emotion_state &&
                  selectedRel.emotion_state !== 'normal' &&
                  selectedRel.emotion_state !== 'ruptured'
                "
                class="ew-pill"
                :class="selectedRel.emotion_state === 'crisis' ? 'is-bad' : 'is-warn'"
              >
                {{ RELATION_EMOTION_LABEL[selectedRel.emotion_state] }}
                <template v-if="!immersive && selectedRel.emotion_turns_left">
                  ({{ selectedRel.emotion_turns_left }}轮)
                </template>
              </span>
              <span
                v-if="!immersive && selectedRomanceOn && (selectedRel?.private_interaction_count ?? 0) > 0"
                class="ew-pill is-accent"
              >
                恋爱线·已激活
              </span>
              <span v-if="!immersive && selected.attachment_style" class="ew-pill">
                {{ ATTACHMENT_STYLE_LABEL[selected.attachment_style] }}
              </span>
              <span v-if="selected.gender" class="ew-pill">
                {{ GENDER_LABEL[selected.gender] }}
              </span>
              <span v-if="selectedAge" class="ew-pill">
                {{ selectedAge }}
              </span>
              <span v-if="selectedBirthday" class="ew-pill is-accent">
                {{ selectedBirthday }}
              </span>
              <span v-if="selectedPhysio" class="ew-pill">{{ selectedPhysio }}</span>
            </div>
          </div>
        </div>

        <dl class="ew-kv">
          <dt>位置</dt>
          <dd>
            <span v-if="selectedRegionName" class="ew-pill">
              {{ selectedRegionName }}
            </span>
            {{ selected.state.location_detail || '未知' }}
          </dd>
          <dt>在做</dt>
          <dd>
            {{ selected.state.doing || '—' }}
            <span v-if="selected.locked_fields.includes('doing')" class="ew-pill">已锁定</span>
          </dd>
          <dt>状态</dt>
          <dd>{{ selected.state.mood_state || '—' }}</dd>
          <template v-if="selected.state.next_intent">
            <dt>打算</dt>
            <dd>{{ selected.state.next_intent }}</dd>
          </template>
          <template v-if="selected.state.current_goal">
            <dt>当前目标</dt>
            <dd>{{ selected.state.current_goal }}</dd>
          </template>
          <template v-if="selected.state.inner_burden">
            <dt>心事</dt>
            <dd>{{ selected.state.inner_burden }}</dd>
          </template>
          <template v-if="!immersive && selected.state.secret_scheme">
            <dt>暗线账本</dt>
            <dd>{{ selected.state.secret_scheme }}</dd>
          </template>
          <template v-if="selected.state.anomaly_trace">
            <dt>异常痕迹</dt>
            <dd>{{ selected.state.anomaly_trace }}</dd>
          </template>
          <template v-if="selected.state.resources">
            <dt>资源/筹码</dt>
            <dd>{{ selected.state.resources }}</dd>
          </template>
          <template v-if="selected.core_boundary">
            <dt>核心底线</dt>
            <dd>{{ selected.core_boundary }}</dd>
          </template>
          <template v-if="selected.appearance">
            <dt>外貌特征</dt>
            <dd>{{ selected.appearance }}</dd>
          </template>
          <template v-if="selected.personality">
            <dt>核心性格</dt>
            <dd>{{ selected.personality }}</dd>
          </template>
          <template v-if="selected.scars?.length">
            <dt>经历留痕</dt>
            <dd>
              <div class="ew-row">
                <span v-for="(sc, idx) in selected.scars" :key="`${sc}-${idx}`" class="ew-pill">
                  {{ sc }}
                  <button
                    type="button"
                    class="ew-pill-x"
                    :disabled="busy"
                    :aria-label="`移除经历留痕 ${sc}`"
                    @click="removeScar(selected, idx)"
                  >
                    ×
                  </button>
                </span>
              </div>
            </dd>
          </template>
          <template v-if="selected.background">
            <dt>公开来历</dt>
            <dd>{{ selected.background }}</dd>
          </template>
          <template v-if="selected.speech_habit">
            <dt>言行习惯</dt>
            <dd>{{ selected.speech_habit }}</dd>
          </template>
          <template v-if="selected.birth_date">
            <dt>出生日期</dt>
            <dd>{{ selected.birth_date }}</dd>
          </template>
          <template v-if="selected.state.attire_items">
            <dt>随身穿着</dt>
            <dd>{{ selected.state.attire_items }}</dd>
          </template>
          <template v-if="selected.state.injury_stamina">
            <dt>伤势体力</dt>
            <dd>{{ selected.state.injury_stamina }}</dd>
          </template>
          <template v-if="selected.state.afterglow_note">
            <dt>近况余波</dt>
            <dd>{{ selected.state.afterglow_note }}</dd>
          </template>
          <template v-if="selected.status === 'deceased'">
            <dt>已故</dt>
            <dd>{{ selected.deceased_at || '时间未记' }} · {{ selected.deceased_reason || '原因未记' }}</dd>
          </template>
        </dl>

        <section v-if="selectedPeerRelations.length > 0">
          <h3 class="ew-block-title">人际与隶属</h3>
          <div v-for="pr in selectedPeerRelations" :key="pr.key" class="ew-thread">
            <div class="ew-row">
              <b>{{ pr.target }}</b>
              <span v-if="pr.type" class="ew-pill">{{ pr.type }}</span>
            </div>
            <p v-if="pr.summary">{{ pr.summary }}</p>
          </div>
        </section>

        <figure v-if="selectedCurvePoints.length >= 2" class="ew-chart">
          <figcaption class="ew-chart-head">
            <span>{{ AXIS_LABEL[selectedCurveAxis] }}走势</span>
            <b>{{ selectedCurveHead }}</b>
          </figcaption>
          <div class="ew-plot">
            <div v-if="!immersive" class="ew-plot-y" aria-hidden="true"><span>100</span><span>50</span><span>0</span></div>
            <svg class="ew-plot-svg" viewBox="0 0 220 100" preserveAspectRatio="none" role="img"
              :aria-label="`${selected.name}的${AXIS_LABEL[selectedCurveAxis]}走势，共 ${selectedCurvePoints.length} 个拐点`">
              <defs>
                <linearGradient id="ew-grad-stance" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#e6ba6c" stop-opacity="0.28" />
                  <stop offset="100%" stop-color="#e6ba6c" stop-opacity="0" />
                </linearGradient>
                <linearGradient id="ew-grad-romance" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#f27c90" stop-opacity="0.3" />
                  <stop offset="100%" stop-color="#f27c90" stop-opacity="0" />
                </linearGradient>
              </defs>
              <line x1="0" y1="0" x2="220" y2="0" />
              <line x1="0" y1="50" x2="220" y2="50" />
              <line x1="0" y1="100" x2="220" y2="100" />
              <path
                class="ew-plot-area"
                :class="{ 'is-romance': selectedCurveAxis === 'affection' }"
                :d="selectedAreaPath"
              />
              <polyline
                :class="{ 'is-romance': selectedCurveAxis === 'affection' }"
                :points="selectedPolyline"
              />
            </svg>
          </div>
          <div class="ew-plot-x" aria-hidden="true">
            <span>第 {{ selectedFloorRange.min }} 楼</span>
            <span>第 {{ selectedFloorRange.max }} 楼</span>
          </div>
        </figure>

        <p v-if="!immersive && selected.state.last_voice_snippet" class="ew-voice">“{{ selected.state.last_voice_snippet }}”</p>

        <section v-if="selectedThreads.length > 0">
          <h3 class="ew-block-title">未了推进项</h3>
          <div v-for="t in selectedThreads" :key="t.thread_id" class="ew-thread">
            <div class="ew-row">
              <b>{{ THREAD_KIND_LABEL[t.kind] }} · {{ t.title }}</b>
              <span class="ew-pill">{{ THREAD_STATUS_LABEL[t.status] }}</span>
              <span v-if="t.clock_steps" class="ew-pill">
                时钟 {{ t.clock_progress ?? 0 }}/{{ t.clock_steps }}
              </span>
              <span v-if="t.due_label" class="ew-pill">限 {{ t.due_label }}</span>
              <span class="ew-spacer"></span>
              <button
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                :disabled="busy"
                @click="emit('update-thread', t.thread_id, { status: 'completed', result: '玩家手动结案' })"
              >
                结案
              </button>
              <button
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                :disabled="busy"
                @click="emit('delete-thread', t.thread_id)"
              >
                删除
              </button>
            </div>
            <p>{{ t.content }}</p>
          </div>
        </section>

        <section v-if="!immersive && selectedReflections.length > 0">
          <h3 class="ew-block-title">信念结晶</h3>
          <div v-for="ref in selectedReflections" :key="ref.memory_id" class="ew-thread">
            <p>{{ ref.summary }}</p>
          </div>
        </section>

        <div class="ew-controls">
          <button
            type="button"
            class="ew-btn ew-btn-sm"
            :disabled="busy"
            @click="editOpen ? (editOpen = false) : openEditForm(selected)"
          >
            {{ editOpen ? '收起编辑' : '编辑档案' }}
          </button>
          <button
            v-if="npcs.length >= 2"
            type="button"
            class="ew-btn ew-btn-sm"
            :disabled="busy"
            @click="mergeOpen = !mergeOpen; mergeTargetId = ''"
          >
            合并重复
          </button>
          <select
            class="ew-select"
            aria-label="性别"
            :disabled="busy"
            :value="selected.gender || ''"
            @change="
              emit('update-entity', selected.entity_id, {
                gender: (($event.target as HTMLSelectElement).value || undefined) as EntityGender | undefined,
              })
            "
          >
            <option value="">性别未标</option>
            <option v-for="g in GENDER_OPTIONS" :key="g" :value="g">{{ GENDER_LABEL[g] }}</option>
          </select>
          <select
            class="ew-select"
            aria-label="恋爱线控制"
            :disabled="busy"
            :value="romanceModeOf(selected)"
            @change="
              emit('update-entity', selected.entity_id, {
                romance_mode: ($event.target as HTMLSelectElement).value as RomanceMode,
              })
            "
          >
            <option v-for="m in ROMANCE_MODE_OPTIONS" :key="m" :value="m">
              恋爱：{{ ROMANCE_MODE_LABEL[m] }}
            </option>
          </select>
          <select
            v-if="isRomanceOn(selected)"
            class="ew-select"
            aria-label="情感倾向"
            :disabled="busy"
            :value="selected.romance_temperament || '常规'"
            @change="
              emit('update-entity', selected.entity_id, {
                romance_temperament: ($event.target as HTMLSelectElement).value as RomanceTemperament,
              })
            "
          >
            <option v-for="t in ROMANCE_TEMPERAMENT_OPTIONS" :key="t" :value="t">{{ t }}</option>
          </select>
          <select
            v-if="!immersive && isRomanceOn(selected)"
            class="ew-select"
            aria-label="依恋模式"
            :disabled="busy"
            :value="selected.attachment_style || ''"
            @change="
              emit('update-entity', selected.entity_id, {
                attachment_style: (($event.target as HTMLSelectElement).value || undefined) as AttachmentStyle | undefined,
              })
            "
          >
            <option value="">依恋未标</option>
            <option v-for="a in ATTACHMENT_STYLE_OPTIONS" :key="a" :value="a">
              {{ ATTACHMENT_STYLE_LABEL[a] }}
            </option>
          </select>
          <button
            type="button"
            class="ew-btn ew-btn-sm"
            :disabled="busy"
            :aria-pressed="selected.locked_fields.includes('doing')"
            @click="toggleLock(selected, 'doing')"
          >
            {{ selected.locked_fields.includes('doing') ? '解除锁定' : '锁定在做' }}
          </button>
          <button
            v-if="selected.status !== 'deceased'"
            type="button"
            class="ew-btn ew-btn-sm"
            :disabled="busy"
            @click="
              emit('update-entity', selected.entity_id, {
                status: selected.status === 'active' ? 'sleeping_manual' : 'active',
              })
            "
          >
            {{ selected.status === 'active' ? '休眠' : '唤醒' }}
          </button>
          <button
            v-if="selected.status !== 'deceased'"
            type="button"
            class="ew-btn ew-btn-sm ew-btn-danger"
            :disabled="busy"
            @click="openDeceasedForm(selected)"
          >
            标记已故
          </button>
          <button
            v-else
            type="button"
            class="ew-btn ew-btn-sm"
            :disabled="busy"
            @click="emit('update-entity', selected.entity_id, { status: 'active' })"
          >
            恢复在世
          </button>
          <button
            v-if="!confirmDelete"
            type="button"
            class="ew-btn ew-btn-sm ew-btn-ghost"
            :disabled="busy"
            @click="confirmDelete = true"
          >
            删错建档
          </button>
          <template v-else>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-danger"
              :disabled="busy"
              @click="confirmDelete = false; emit('delete-entity', selected.entity_id)"
            >
              确认删除此人
            </button>
            <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="confirmDelete = false">
              取消
            </button>
          </template>
        </div>

        <div v-if="editOpen" class="ew-edit-box ew-form-block">
          <h3 class="ew-block-title">手动纠错 · {{ selected.name }}</h3>
          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-npc-name">正式名称</label>
              <input id="ew-npc-name" v-model="editDraft.name" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-aliases">别名/绿灯词（顿号或逗号分隔）</label>
              <input id="ew-npc-aliases" v-model="editDraft.aliasesText" class="ew-input" placeholder="如：小薇、林大夫" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-anchor">身份锚点</label>
              <input id="ew-npc-anchor" v-model="editDraft.identity_anchor" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-loc">位置</label>
              <input id="ew-npc-loc" v-model="editDraft.location_detail" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-doing">在做</label>
              <input id="ew-npc-doing" v-model="editDraft.doing" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-mood">状态/情绪</label>
              <input id="ew-npc-mood" v-model="editDraft.mood_state" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-intent">打算</label>
              <input id="ew-npc-intent" v-model="editDraft.next_intent" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-goal">当前目标</label>
              <input id="ew-npc-goal" v-model="editDraft.current_goal" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-burden">心事</label>
              <input id="ew-npc-burden" v-model="editDraft.inner_burden" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-res">资源/筹码</label>
              <input id="ew-npc-res" v-model="editDraft.resources" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-boundary">核心底线</label>
              <input id="ew-npc-boundary" v-model="editDraft.core_boundary" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-appear">外貌特征</label>
              <input id="ew-npc-appear" v-model="editDraft.appearance" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-persona">核心性格</label>
              <input id="ew-npc-persona" v-model="editDraft.personality" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-scars">经历留痕（分号分隔，最多 3 条）</label>
              <input id="ew-npc-scars" v-model="editDraft.scarsText" class="ew-input" placeholder="如：断指后改用左手执剑；不再轻信誓言" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-speech">言行习惯</label>
              <input id="ew-npc-speech" v-model="editDraft.speech_habit" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-npc-bg">公开来历</label>
              <input id="ew-npc-bg" v-model="editDraft.background" class="ew-input" />
            </div>
            <div v-if="!immersive" class="ew-field">
              <label for="ew-npc-secret">暗线账本（仅上帝视角）</label>
              <input id="ew-npc-secret" v-model="editDraft.secret_scheme" class="ew-input" />
            </div>
            <div v-if="!immersive" class="ew-field">
              <label for="ew-npc-vis">公开性（仅上帝视角）</label>
              <select id="ew-npc-vis" v-model="editDraft.visibility" class="ew-select">
                <option value="public">公开（主 AI 与沉浸见闻可见）</option>
                <option value="secret">保密（仅幕后与上帝视角可见）</option>
              </select>
            </div>
          </div>
          <div class="ew-row">
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-primary"
              :disabled="busy"
              @click="submitEditForm(selected)"
            >
              保存修改
            </button>
            <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editOpen = false">
              取消
            </button>
          </div>
        </div>

        <div v-if="mergeOpen" class="ew-edit-box ew-form-block">
          <p class="ew-note">
            把「{{ selected.name }}」合并进下方目标人物：本名与别名会自动并入对方绿灯词，历史关系与线索一并迁移。
          </p>
          <div class="ew-row">
            <select v-model="mergeTargetId" class="ew-select ew-mid" aria-label="选择合并目标人物">
              <option value="">选择保留的主档案…</option>
              <option
                v-for="other in mergeTargets"
                :key="other.entity_id"
                :value="other.entity_id"
              >
                {{ other.name }}
              </option>
            </select>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-primary"
              :disabled="busy || !mergeTargetId"
              @click="submitMerge(selected)"
            >
              确认合并
            </button>
            <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="mergeOpen = false">
              取消
            </button>
          </div>
        </div>

        <div v-if="deceasedForm.open" class="ew-thread">
          <div class="ew-row">
            <input
              v-model="deceasedForm.time"
              class="ew-input"
              placeholder="死亡时间（如 2018-09-05）"
              aria-label="死亡时间"
            />
            <input
              v-model="deceasedForm.reason"
              class="ew-input"
              placeholder="死因简述"
              aria-label="死因简述"
            />
          </div>
          <div class="ew-row">
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-danger"
              :disabled="busy"
              @click="submitDeceased(selected)"
            >
              确认已故
            </button>
            <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="deceasedForm.open = false">
              取消
            </button>
          </div>
        </div>
      </article>
    </div>
  </div>
</template>
