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
  SimTier,
  ThreadRecord,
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

const props = defineProps<{
  revision: Revision | null;
  memories: MemoryRecord[];
  immersive: boolean;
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
      }
    >,
  ): void;
  (e: 'merge-entities', sourceId: string, targetId: string): void;
  (e: 'delete-entity', entityId: string): void;
  (e: 'update-thread', threadId: string, patch: Partial<ThreadRecord>): void;
  (e: 'delete-thread', threadId: string): void;
}>();

const tierFilter = ref<'all' | SimTier>('all');
const deckEl = ref<HTMLElement | null>(null);
const selectedId = ref<string | null>(null);
const flippedIds = ref<Set<string>>(new Set());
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
  secret_scheme: '', resources: '', visibility: 'public' as 'public' | 'secret',
});

const allNpcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter(
    (e): e is EntityRecord =>
      e.kind === 'npc' && e.status !== 'archived' && (!props.immersive || e.visibility !== 'secret'),
  ),
);

const filteredNpcs = computed(() =>
  tierFilter.value === 'all'
    ? allNpcs.value
    : allNpcs.value.filter((n) => (n.sim_tier ?? 'focus') === tierFilter.value),
);

watch(
  () => props.revision?.chat_id,
  () => {
    flippedIds.value = new Set();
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
    if (!list.length) selectedId.value = null;
    else if (!selectedId.value || !list.some((n) => n.entity_id === selectedId.value)) {
      selectedId.value = list[0].entity_id;
    }
  },
  { immediate: true },
);

watch(
  () => props.focusEntityId,
  async (id) => {
    if (!id) return;
    if (allNpcs.value.some((n) => n.entity_id === id)) {
      tierFilter.value = 'all';
      selectedId.value = id;
      await nextTick();
      scrollToNpc(id);
    }
  },
  { immediate: true },
);

function scrollToNpc(entityId: string): void {
  selectedId.value = entityId;
  const idx = filteredNpcs.value.findIndex((n) => n.entity_id === entityId);
  if (idx < 0 || !deckEl.value) return;
  const slide = deckEl.value.children[idx] as HTMLElement | undefined;
  slide?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
}

let scrollRaf: number | null = null;
function onDeckScroll(): void {
  if (scrollRaf || !deckEl.value) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = null;
    const deck = deckEl.value;
    if (!deck) return;
    const center = deck.scrollLeft + deck.clientWidth / 2;
    let best = 0;
    let bestDist = Infinity;
    [...deck.children].forEach((el, i) => {
      const htmlEl = el as HTMLElement;
      const d = Math.abs(htmlEl.offsetLeft + htmlEl.clientWidth / 2 - center);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    const hit = filteredNpcs.value[best];
    if (hit) selectedId.value = hit.entity_id;
  });
}

function toggleFlip(entityId: string, ev?: MouseEvent): void {
  if (ev && (ev.target as HTMLElement | null)?.closest('button, select, input, label, a')) return;
  const next = new Set(flippedIds.value);
  if (next.has(entityId)) next.delete(entityId);
  else next.add(entityId);
  flippedIds.value = next;
  selectedId.value = entityId;
}

function toneClass(idx: number): string {
  return `is-t${(idx % 4) + 1}`;
}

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

function relFor(npc: EntityRecord) {
  return props.revision?.snapshot.relations.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER');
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

function visibleThreads(entityId: string) {
  return (props.revision?.snapshot.threads ?? []).filter(
    (t) =>
      t.owner_id === entityId &&
      (t.status === 'active' || t.status === 'incubating' || t.status === 'converging') &&
      (!props.immersive || t.visibility !== 'secret'),
  );
}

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
  <div class="ew-page ew-page-people">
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
      <span class="ew-muted" style="flex-shrink:0;">滑卡 · 点翻面</span>
    </div>

    <div v-if="filteredNpcs.length === 0" class="ew-card">
      <p class="ew-empty">
        {{ allNpcs.length === 0 ? '还没有追踪任何人物。先在「此刻」页运行一轮推演，让 AI 自动识别重要角色。' : '当前层级下暂无人物。' }}
      </p>
    </div>

    <template v-else>
      <div ref="deckEl" class="ew-char-deck" aria-label="人物立绘翻转卡册" @scroll="onDeckScroll">
        <div v-for="(npc, idx) in filteredNpcs" :key="npc.entity_id" class="ew-flip-slide">
          <div class="ew-flip-card" :class="{ 'is-flipped': flippedIds.has(npc.entity_id) }">
            <!-- 正面：全幅立绘收藏卡 / 姓氏海报 -->
            <div
              class="ew-flip-face ew-flip-front"
              :class="{ 'has-art': Boolean(npc.avatar_ref) }"
              @click="toggleFlip(npc.entity_id, $event)"
            >
              <template v-if="npc.avatar_ref">
                <img class="ew-card-art-bg" :src="npc.avatar_ref" width="352" height="460" :alt="npc.name" />
                <div class="ew-card-art-scrim" aria-hidden="true" />
              </template>
              <div v-else class="ew-card-surname-bg" :class="toneClass(idx)" aria-hidden="true">
                <div class="ew-card-surname-ring" />
                <div class="ew-card-surname-glyph">{{ npc.name.slice(0, 1) }}</div>
              </div>

              <div class="ew-card-front-inner">
                <div class="ew-card-front-top">
                  <span class="ew-pill">
                    📍 {{ regionNameFor(npc.state.location_region_id) || npc.state.location_detail || '位置未记' }}
                  </span>
                  <div class="ew-row" @click.stop>
                    <label class="ew-art-mini-btn" :title="npc.avatar_ref ? '更换立绘' : '导入立绘'">
                      <span>🖼 {{ npc.avatar_ref ? '换图' : '导入立绘' }}</span>
                      <input type="file" accept="image/*" class="ew-sr-only" :disabled="busy" @change="onAvatarPick(npc, $event)" />
                    </label>
                    <button
                      v-if="npc.avatar_ref"
                      type="button"
                      class="ew-art-mini-btn"
                      :disabled="busy"
                      aria-label="清除立绘"
                      title="清除立绘"
                      @click="emit('update-entity', npc.entity_id, { avatar_ref: '' })"
                    >
                      ×
                    </button>
                    <span v-if="relBadgeOf(npc)" class="ew-pill is-accent">{{ relBadgeOf(npc) }}</span>
                    <span v-else class="ew-pill" :class="ENTITY_STATUS_CLASS[npc.status]">{{ ENTITY_STATUS_LABEL[npc.status] }}</span>
                  </div>
                </div>

                <div style="flex:1;" />

                <div>
                  <div class="ew-row" style="justify-content:space-between; align-items:baseline; margin-bottom:6px;">
                    <div class="ew-card-front-name">{{ npc.name }}</div>
                    <div class="ew-card-front-meta">
                      {{ npc.gender ? `${GENDER_LABEL[npc.gender]} · ` : '' }}{{ ENTITY_STATUS_LABEL[npc.status] }} · 恋爱:{{ ROMANCE_MODE_LABEL[romanceModeOf(npc)] }}
                    </div>
                  </div>
                  <div class="ew-card-front-act">
                    {{ npc.state.doing || npc.state.current_goal || npc.identity_anchor || '暂无近况' }}
                  </div>
                  <div v-if="(!immersive && npc.state.last_voice_snippet) || npc.core_boundary || npc.identity_anchor" class="ew-card-front-quote">
                    “{{ (!immersive && npc.state.last_voice_snippet) || npc.core_boundary || npc.identity_anchor }}”
                  </div>
                  <div class="ew-flip-hint-bar">↻ 点击翻面查看完整档案与操作</div>
                </div>
              </div>
            </div>

            <!-- 背面：完整档案、走势图与角色管理 -->
            <article class="ew-flip-face ew-flip-back" :aria-label="`${npc.name} 完整档案`">
              <div class="ew-slide-head" style="padding-bottom:7px; margin-bottom:2px;">
                <div class="ew-row" style="min-width:0;">
                  <img v-if="npc.avatar_ref" :src="npc.avatar_ref" class="ew-avatar ew-avatar-sm" width="24" height="24" :alt="npc.name" />
                  <span v-else class="ew-avatar ew-avatar-sm" :class="toneClass(idx)">{{ npc.name.slice(0, 1) }}</span>
                  <b style="font-family:var(--ew-voice); font-size:15px;">{{ npc.name }}</b>
                </div>
                <div class="ew-row">
                  <button type="button" class="ew-btn ew-btn-sm" @click="manageOpenId = manageOpenId === npc.entity_id ? null : npc.entity_id">
                    ⚙ 管理
                  </button>
                  <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" @click="toggleFlip(npc.entity_id)">
                    ↻ 翻回
                  </button>
                </div>
              </div>

              <!-- 标签行 -->
              <div class="ew-row">
                <span class="ew-pill" :class="ENTITY_STATUS_CLASS[npc.status]">{{ ENTITY_STATUS_LABEL[npc.status] }}</span>
                <span v-if="!immersive && npc.visibility === 'secret'" class="ew-pill is-warn">保密</span>
                <span v-if="revision && isEntityRecentlyRevealed(npc, revision.floor, revision.story_day)" class="ew-pill is-accent">近期曝光</span>
                <span v-if="!immersive && npc.sim_tier" class="ew-pill">{{ SIM_TIER_LABEL[npc.sim_tier] }}</span>
                <span v-if="relBadgeOf(npc)" class="ew-pill is-accent">{{ relBadgeOf(npc) }}</span>
                <span v-if="relFor(npc)?.emotion_state && relFor(npc)?.emotion_state !== 'normal' && relFor(npc)?.emotion_state !== 'ruptured'" class="ew-pill is-warn">
                  {{ RELATION_EMOTION_LABEL[relFor(npc)!.emotion_state!] }}
                </span>
                <span v-if="computeDisplayAge(npc.birth_date, revision?.story_time, npc.age)" class="ew-pill">
                  {{ computeDisplayAge(npc.birth_date, revision?.story_time, npc.age) }}
                </span>
                <span v-if="computeBirthdayReminder(npc.birth_date, revision?.story_time)" class="ew-pill is-accent">
                  {{ computeBirthdayReminder(npc.birth_date, revision?.story_time) }}
                </span>
                <span v-if="physioDisplay(npc)" class="ew-pill">{{ physioDisplay(npc) }}</span>
              </div>

              <!-- 管理操作面板（点「⚙ 管理」展开） -->
              <div v-if="manageOpenId === npc.entity_id" class="ew-edit-box">
                <div class="ew-controls" style="border-top:0; padding-top:0;">
                  <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="editOpenId === npc.entity_id ? (editOpenId = null) : openEditForm(npc)">
                    {{ editOpenId === npc.entity_id ? '收起编辑' : '✎ 编辑档案' }}
                  </button>
                  <button v-if="allNpcs.length >= 2" type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="mergeOpenId = mergeOpenId === npc.entity_id ? null : npc.entity_id; mergeTargetId = ''">
                    🔗 合并重复
                  </button>
                  <select
                    class="ew-select"
                    aria-label="性别"
                    :disabled="busy"
                    :value="npc.gender || ''"
                    @change="emit('update-entity', npc.entity_id, { gender: (($event.target as HTMLSelectElement).value || undefined) as EntityGender | undefined })"
                  >
                    <option value="">性别未标</option>
                    <option v-for="g in GENDER_OPTIONS" :key="g" :value="g">{{ GENDER_LABEL[g] }}</option>
                  </select>
                  <select
                    class="ew-select"
                    aria-label="恋爱线控制"
                    :disabled="busy"
                    :value="romanceModeOf(npc)"
                    @change="emit('update-entity', npc.entity_id, { romance_mode: ($event.target as HTMLSelectElement).value as RomanceMode })"
                  >
                    <option v-for="m in ROMANCE_MODE_OPTIONS" :key="m" :value="m">恋爱：{{ ROMANCE_MODE_LABEL[m] }}</option>
                  </select>
                  <select
                    v-if="isRomanceOn(npc)"
                    class="ew-select"
                    aria-label="情感倾向"
                    :disabled="busy"
                    :value="npc.romance_temperament || '常规'"
                    @change="emit('update-entity', npc.entity_id, { romance_temperament: ($event.target as HTMLSelectElement).value as RomanceTemperament })"
                  >
                    <option v-for="t in ROMANCE_TEMPERAMENT_OPTIONS" :key="t" :value="t">{{ t }}</option>
                  </select>
                  <select
                    v-if="!immersive && isRomanceOn(npc)"
                    class="ew-select"
                    aria-label="依恋模式"
                    :disabled="busy"
                    :value="npc.attachment_style || ''"
                    @change="emit('update-entity', npc.entity_id, { attachment_style: (($event.target as HTMLSelectElement).value || undefined) as AttachmentStyle | undefined })"
                  >
                    <option value="">依恋未标</option>
                    <option v-for="a in ATTACHMENT_STYLE_OPTIONS" :key="a" :value="a">{{ ATTACHMENT_STYLE_LABEL[a] }}</option>
                  </select>
                  <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="toggleLock(npc, 'doing')">
                    {{ npc.locked_fields.includes('doing') ? '解除锁定' : '🔒 锁定在做' }}
                  </button>
                  <button
                    v-if="npc.status !== 'deceased'"
                    type="button"
                    class="ew-btn ew-btn-sm"
                    :disabled="busy"
                    @click="emit('update-entity', npc.entity_id, { status: npc.status === 'active' ? 'sleeping_manual' : 'active' })"
                  >
                    {{ npc.status === 'active' ? '休眠' : '唤醒' }}
                  </button>
                  <button v-if="npc.status !== 'deceased'" type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="openDeceasedForm(npc)">
                    标记已故
                  </button>
                  <button v-else type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="emit('update-entity', npc.entity_id, { status: 'active' })">
                    恢复在世
                  </button>
                  <button v-if="confirmDeleteId !== npc.entity_id" type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="confirmDeleteId = npc.entity_id">
                    删错建档
                  </button>
                  <template v-else>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="confirmDeleteId = null; emit('delete-entity', npc.entity_id)">
                      确认删除
                    </button>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="confirmDeleteId = null">取消</button>
                  </template>
                </div>

                <!-- 编辑档案表单 -->
                <div v-if="editOpenId === npc.entity_id" class="ew-soft-box">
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
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="submitEditForm(npc)">保存修改</button>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editOpenId = null">取消</button>
                  </div>
                </div>

                <!-- 合并重复表单 -->
                <div v-if="mergeOpenId === npc.entity_id" class="ew-soft-box">
                  <p class="ew-note" style="margin-bottom:6px;">将「{{ npc.name }}」合并进目标主档案（别名、关系与线索一并迁移）：</p>
                  <div class="ew-row">
                    <select v-model="mergeTargetId" class="ew-select ew-mid" aria-label="合并目标人物">
                      <option value="">选择保留的主档案…</option>
                      <option v-for="other in allNpcs.filter((x) => x.entity_id !== npc.entity_id)" :key="other.entity_id" :value="other.entity_id">
                        {{ other.name }}
                      </option>
                    </select>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy || !mergeTargetId" @click="submitMerge(npc)">确认合并</button>
                  </div>
                </div>

                <!-- 标记已故表单 -->
                <div v-if="deceasedForm.id === npc.entity_id" class="ew-soft-box">
                  <div class="ew-fields">
                    <input v-model="deceasedForm.time" class="ew-input" placeholder="死亡时间" aria-label="死亡时间" />
                    <input v-model="deceasedForm.reason" class="ew-input" placeholder="死因简述" aria-label="死因简述" />
                  </div>
                  <div class="ew-row ew-form-block" style="margin-bottom:0;">
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="submitDeceased(npc)">确认已故</button>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="deceasedForm.id = null">取消</button>
                  </div>
                </div>
              </div>

              <!-- 档案键值表 -->
              <div class="ew-kv-list">
                <div v-if="npc.identity_anchor" class="ew-kv-row"><span class="ew-kv-k">身份</span><span class="ew-kv-v">{{ npc.identity_anchor }}</span></div>
                <div class="ew-kv-row"><span class="ew-kv-k">位置</span><span class="ew-kv-v">{{ [regionNameFor(npc.state.location_region_id), npc.state.location_detail].filter(Boolean).join(' · ') || '未知' }}</span></div>
                <div class="ew-kv-row">
                  <span class="ew-kv-k">在做</span>
                  <span class="ew-kv-v">{{ npc.state.doing || '—' }} <span v-if="npc.locked_fields.includes('doing')" class="ew-pill">已锁</span></span>
                </div>
                <div v-if="npc.state.mood_state" class="ew-kv-row"><span class="ew-kv-k">状态</span><span class="ew-kv-v">{{ npc.state.mood_state }}</span></div>
                <div v-if="npc.state.next_intent" class="ew-kv-row"><span class="ew-kv-k">打算</span><span class="ew-kv-v">{{ npc.state.next_intent }}</span></div>
                <div v-if="npc.state.current_goal" class="ew-kv-row"><span class="ew-kv-k">当前目标</span><span class="ew-kv-v">{{ npc.state.current_goal }}</span></div>
                <div v-if="npc.state.inner_burden" class="ew-kv-row"><span class="ew-kv-k">心事</span><span class="ew-kv-v">{{ npc.state.inner_burden }}</span></div>
                <div v-if="!immersive && npc.state.secret_scheme" class="ew-kv-row"><span class="ew-kv-k">暗线账本</span><span class="ew-kv-v">{{ npc.state.secret_scheme }}</span></div>
                <div v-if="npc.state.anomaly_trace" class="ew-kv-row"><span class="ew-kv-k">异常痕迹</span><span class="ew-kv-v">{{ npc.state.anomaly_trace }}</span></div>
                <div v-if="npc.state.resources" class="ew-kv-row"><span class="ew-kv-k">资源/筹码</span><span class="ew-kv-v">{{ npc.state.resources }}</span></div>
                <div v-if="npc.core_boundary" class="ew-kv-row"><span class="ew-kv-k">核心底线</span><span class="ew-kv-v">{{ npc.core_boundary }}</span></div>
                <div v-if="npc.appearance" class="ew-kv-row"><span class="ew-kv-k">外貌特征</span><span class="ew-kv-v">{{ npc.appearance }}</span></div>
                <div v-if="npc.personality" class="ew-kv-row"><span class="ew-kv-k">核心性格</span><span class="ew-kv-v">{{ npc.personality }}</span></div>
                <div v-if="npc.scars?.length" class="ew-kv-row">
                  <span class="ew-kv-k">经历留痕</span>
                  <span class="ew-kv-v">
                    <span v-for="(sc, si) in npc.scars" :key="`${sc}-${si}`" class="ew-pill" style="margin:0 4px 4px 0;">
                      {{ sc }}
                      <button type="button" class="ew-pill-x" :disabled="busy" :aria-label="`移除留痕 ${sc}`" @click="removeScar(npc, si)">×</button>
                    </span>
                  </span>
                </div>
                <div v-if="npc.background" class="ew-kv-row"><span class="ew-kv-k">公开来历</span><span class="ew-kv-v">{{ npc.background }}</span></div>
                <div v-if="npc.speech_habit" class="ew-kv-row"><span class="ew-kv-k">言行习惯</span><span class="ew-kv-v">{{ npc.speech_habit }}</span></div>
                <div v-if="npc.birth_date" class="ew-kv-row"><span class="ew-kv-k">出生日期</span><span class="ew-kv-v">{{ npc.birth_date }}</span></div>
                <div v-if="npc.state.attire_items" class="ew-kv-row"><span class="ew-kv-k">随身穿着</span><span class="ew-kv-v">{{ npc.state.attire_items }}</span></div>
                <div v-if="npc.state.injury_stamina" class="ew-kv-row"><span class="ew-kv-k">伤势体力</span><span class="ew-kv-v">{{ npc.state.injury_stamina }}</span></div>
                <div v-if="npc.state.afterglow_note" class="ew-kv-row"><span class="ew-kv-k">近况余波</span><span class="ew-kv-v">{{ npc.state.afterglow_note }}</span></div>
                <div v-if="npc.status === 'deceased'" class="ew-kv-row"><span class="ew-kv-k">已故</span><span class="ew-kv-v">{{ npc.deceased_at || '时间未记' }} · {{ npc.deceased_reason || '原因未记' }}</span></div>
              </div>

              <!-- 立场/好感走势图 -->
              <figure v-if="curvePoints(npc).length >= 2" class="ew-chart">
                <figcaption class="ew-chart-head">
                  <span>{{ curveAxis(npc) === 'affection' ? '好感走势' : '立场走势' }}</span>
                  <b>{{ curveHead(npc, curvePoints(npc)) }}</b>
                </figcaption>
                <div class="ew-plot">
                  <div v-if="!immersive" class="ew-plot-y" aria-hidden="true"><span>100</span><span>50</span><span>0</span></div>
                  <svg class="ew-plot-svg" viewBox="0 0 220 100" preserveAspectRatio="none" role="img" :aria-label="`${npc.name}关系走势`">
                    <line x1="0" y1="0" x2="220" y2="0" />
                    <line x1="0" y1="50" x2="220" y2="50" />
                    <line x1="0" y1="100" x2="220" y2="100" />
                    <path class="ew-plot-area" :class="{ 'is-romance': curveAxis(npc) === 'affection' }" :d="areaPathFor(curvePoints(npc))" />
                    <polyline :class="{ 'is-romance': curveAxis(npc) === 'affection' }" :points="polylineFor(curvePoints(npc))" />
                  </svg>
                </div>
                <div class="ew-plot-x" aria-hidden="true">
                  <span>第 {{ floorRange(curvePoints(npc)).min }} 楼</span>
                  <span>第 {{ floorRange(curvePoints(npc)).max }} 楼</span>
                </div>
              </figure>

              <!-- 人际与隶属 -->
              <div v-if="peerRelationsFor(npc.entity_id).length > 0" class="ew-soft-box">
                <div class="ew-soft-label"><b>人际与隶属</b><span>{{ peerRelationsFor(npc.entity_id).length }}</span></div>
                <div v-for="pr in peerRelationsFor(npc.entity_id)" :key="pr.key" style="margin-top:5px; font-size:12px;">
                  <b>{{ pr.target }}</b> <span v-if="pr.type" class="ew-pill">{{ pr.type }}</span>
                  <div v-if="pr.summary" class="ew-note">{{ pr.summary }}</div>
                </div>
              </div>

              <!-- 未了推进项 -->
              <div v-if="visibleThreads(npc.entity_id).length > 0" class="ew-soft-box">
                <div class="ew-soft-label"><b>未了推进项</b></div>
                <div v-for="t in visibleThreads(npc.entity_id)" :key="t.thread_id" style="margin-top:6px;">
                  <div class="ew-row">
                    <b>{{ THREAD_KIND_LABEL[t.kind] }} · {{ t.title }}</b>
                    <span class="ew-pill">{{ THREAD_STATUS_LABEL[t.status] }}</span>
                    <span class="ew-spacer" />
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="emit('update-thread', t.thread_id, { status: 'completed', result: '玩家手动结案' })">结案</button>
                    <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="emit('delete-thread', t.thread_id)">删</button>
                  </div>
                  <p class="ew-note">{{ t.content }}</p>
                </div>
              </div>

              <!-- 信念结晶 -->
              <div v-if="!immersive && reflectionsFor(npc).length > 0" class="ew-soft-box is-secret">
                <div class="ew-soft-label"><b>✦ 信念结晶</b></div>
                <p v-for="rf in reflectionsFor(npc)" :key="rf.memory_id" class="ew-note">{{ rf.summary }}</p>
              </div>
            </article>
          </div>
        </div>
      </div>

      <!-- 底部人物快捷头像条 -->
      <div class="ew-avatar-rail" aria-label="人物快捷切换">
        <button
          v-for="(npc, idx) in filteredNpcs"
          :key="npc.entity_id"
          type="button"
          class="ew-rail-item"
          :class="{ 'is-active': selectedId === npc.entity_id }"
          @click="scrollToNpc(npc.entity_id)"
        >
          <img v-if="npc.avatar_ref" :src="npc.avatar_ref" class="ew-avatar ew-avatar-sm" width="20" height="20" :alt="npc.name" style="width:20px;height:20px;" />
          <span v-else class="ew-avatar ew-avatar-sm" :class="toneClass(idx)" style="width:20px;height:20px;font-size:10.5px;">
            {{ npc.name.slice(0, 1) }}
          </span>
          <span>{{ npc.name }}</span>
        </button>
      </div>
    </template>
  </div>
</template>
