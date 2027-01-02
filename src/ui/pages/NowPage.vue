<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { publicKnowledge, unreadReaches } from '@/storage/visibility';
import { activeResourceNote, resourceFieldKey, resourceFieldName } from '@/storage/schema';
import ProtagonistEditor from './ProtagonistEditor.vue';
import BootstrapPicker, { type BootstrapPickerModel } from './BootstrapPicker.vue';
import type {
  CommSpeed,
  KeyItemRecord,
  ProtagonistSkill,
  ProtagonistState,
  ResourceField,
  Revision,
  SceneRecord,
} from '@/storage/schema';
import {
  REACH_ESCALATED,
  REACH_STAGE_LABEL,
  SCENE_KIND_LABEL,
  stateFieldLabel,
} from '../labels';

const props = defineProps<{
  revision: Revision | null;
  scenes: SceneRecord[];
  immersive: boolean;
  resourceOptions?: () => ResourceField[];
  commSpeed?: CommSpeed;
  busy: boolean;
  skillsEnabled: boolean;
  bootstrap?: BootstrapPickerModel;
  unprocessedAiFloors: number[];
  directorEnabled?: boolean;
  directorBusy?: boolean;
  directorAdoptedText?: string;
  directorTopInspiration?: { id: string; category: string; title: string; suggestion: string; public_reason: string } | null;
  directorOnStageLabel?: string;
}>();

const emit = defineEmits<{
  (e: 'run-update'): void;
  (e: 'batch-catchup', payload: { startFloor: number; batchSize: number }): void;
  (e: 'abort'): void;
  (e: 'fill-input', text: string): void;
  (e: 'clear-reach', entityId: string): void;
  (e: 'undo-entity', entityId: string): void;
  (e: 'update-protagonist', patch: Partial<ProtagonistState>): void;
  (e: 'update-continuations', points: string[]): void;
  (e: 'upsert-item', item: Partial<KeyItemRecord> & { name: string }): void;
  (e: 'remove-item', itemId: string): void;
  (e: 'upsert-skill', skill: Partial<ProtagonistSkill> & { name: string }): void;
  (e: 'remove-skill', skillId: string): void;
  (e: 'go-settings'): void;
  (e: 'go-characters', entityId?: string): void;
  (e: 'toggle-immersive'): void;
  (e: 'adopt-director-inspiration', id: string): void;
  (e: 'swap-director-inspiration', id: string): void;
  (e: 'snooze-director-inspiration'): void;
  (e: 'open-director-tab'): void;
}>();

type NowTab = 'todo' | 'me' | 'changes' | 'backstage';
const activeNowTab = ref<NowTab>('todo');
const meSubTab = ref<'profile' | 'items' | 'skills'>('profile');
const lettersOpen = ref(false);
const activeItemId = ref<string | null>(null);
const activeSkillId = ref<string | null>(null);

const catchupOpen = ref(false);
const catchupStartFloor = ref<number>(1);
const catchupBatchSize = ref<number>(1);

watch(
  () => props.unprocessedAiFloors,
  (floors) => {
    if (floors.length > 0 && !floors.includes(catchupStartFloor.value)) {
      catchupStartFloor.value = floors[0];
    }
  },
  { immediate: true },
);

const editingProto = ref(false);
const editingCont = ref(false);
const contDraftText = ref('');

const editingItemId = ref<string | null>(null);
const itemDraft = ref<{
  item_id?: string;
  name: string;
  owner: string;
  location: string;
  brief: string;
  detail: string;
  status: string;
  quantity: number;
}>({ name: '', owner: '主角', location: '', brief: '', detail: '', status: '', quantity: 1 });

const editingSkillId = ref<string | null>(null);
const skillDraft = ref<{
  skill_id?: string;
  name: string;
  kind: string;
  level: string;
  brief: string;
  effect: string;
}>({ name: '', kind: '', level: '', brief: '', effect: '' });

const knowledge = computed(() => props.immersive && props.revision
  ? publicKnowledge(props.revision, props.commSpeed) : null);
const view = computed(() => knowledge.value?.revision ?? props.revision);
const adoptedText = computed(() => !knowledge.value || knowledge.value.visible(props.directorAdoptedText)
  ? props.directorAdoptedText : undefined);
const inspiration = computed(() => {
  const idea = props.directorTopInspiration;
  if (!idea || props.directorAdoptedText) return null;
  const access = knowledge.value;
  return !access || [idea.title, idea.suggestion, idea.public_reason].every(text => !text || access.visible(text)) ? idea : null;
});
const visibleEntities = computed(() => view.value?.snapshot.entities ?? []);

// 旧快照可能沿用上轮焦点，只有本次推演的纪要能证明归属。幕后原文没有逐条知情依据。
const currentScene = computed(() => {
  const rev = view.value;
  return rev?.stage2_status === 'ok' ? props.scenes.find((s) => s.rev_id === rev.rev_id) : undefined;
});
const highlights = computed(() => props.immersive ? [] : currentScene.value?.focal_highlights ?? []);
const continuationPoints = computed(() => view.value?.snapshot.continuation_points ?? []);
const protagonist = computed(() => view.value?.snapshot.protagonist ?? null);
const protagonistItems = computed(() => view.value?.snapshot.items ?? []);
const protagonistSkills = computed(() =>
  props.skillsEnabled ? (view.value?.snapshot.skills ?? []) : [],
);

watch(
  protagonistItems,
  (list) => {
    if (!list.length) activeItemId.value = null;
    else if (!activeItemId.value || !list.some((x) => x.item_id === activeItemId.value)) {
      activeItemId.value = list[0].item_id;
    }
  },
  { immediate: true },
);

watch(
  protagonistSkills,
  (list) => {
    if (!list.length) activeSkillId.value = null;
    else if (!activeSkillId.value || !list.some((x) => x.skill_id === activeSkillId.value)) {
      activeSkillId.value = list[0].skill_id;
    }
  },
  { immediate: true },
);

const activeItem = computed(
  () => protagonistItems.value.find((x) => x.item_id === activeItemId.value) ?? protagonistItems.value[0] ?? null,
);
const activeSkill = computed(
  () => protagonistSkills.value.find((x) => x.skill_id === activeSkillId.value) ?? protagonistSkills.value[0] ?? null,
);

watch(
  [() => props.revision?.rev_id, () => props.immersive],
  () => {
    editingProto.value = false;
    editingCont.value = false;
    editingItemId.value = null;
    editingSkillId.value = null;
    catchupOpen.value = false;
    lettersOpen.value = false;
  },
);

const proactiveList = computed(() => unreadReaches(visibleEntities.value));
const changedNpcs = computed(() =>
  visibleEntities.value.filter((e) => e.kind === 'npc' && e.state.changed_fields.length > 0),
);

const heroTitle = computed(() => view.value?.story_time || '此刻');
const heroSub = computed(() => {
  const rev = view.value;
  if (!rev) return '尚未运行幕后推演 · 可先读世界书或直接推演';
  const regionName = visibleEntities.value.find((e) => e.entity_id === rev.player_region_id)?.name;
  const weather = rev.snapshot.weather?.trim();
  const swipe = rev.swipe_id > 0 ? ` · 重 roll ${rev.swipe_id}` : '';
  return [
    regionName || '',
    weather || '',
    `第 ${rev.floor} 楼${swipe}`,
  ].filter(Boolean).join(' · ');
});

function toneClass(idx: number): string {
  return `is-t${(idx % 4) + 1}`;
}

// 编辑器读到的是可见副本。省去没改过的文字，避免用空白覆盖被隐藏的原文。
function changedFields<T extends object>(draft: T, shown?: Partial<T>): Partial<T> {
  if (!shown) return draft;
  const patch: Partial<T> = {};
  for (const key of Object.keys(draft) as (keyof T)[]) {
    if ((draft[key] ?? '') !== (shown[key] ?? '')) patch[key] = draft[key];
  }
  return patch;
}

function saveProtoEdit(patch: Partial<ProtagonistState>): void {
  const changes = changedFields(patch, protagonist.value ?? undefined);
  if (knowledge.value && changes.story_resources) {
    const hidden = props.revision?.snapshot.protagonist?.story_resources?.filter(
      row => !protagonist.value?.story_resources?.includes(row),
    );
    if (hidden?.length) changes.story_resources.push(...hidden);
  }
  emit('update-protagonist', changes);
  editingProto.value = false;
}

function openContEdit(): void {
  contDraftText.value = continuationPoints.value.join('\n');
  editingCont.value = true;
}

function saveContEdit(): void {
  const lines = contDraftText.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const access = knowledge.value;
  const hidden = access ? props.revision?.snapshot.continuation_points.filter(text => !access.visible(text)) : [];
  emit('update-continuations', [...lines, ...(hidden ?? [])]);
  editingCont.value = false;
}

function openItemEdit(it?: KeyItemRecord): void {
  meSubTab.value = 'items';
  editingItemId.value = it ? it.item_id : '__new__';
  itemDraft.value = {
    item_id: it?.item_id,
    name: it?.name ?? '',
    owner: it?.owner ?? '主角',
    location: it?.location ?? '',
    brief: it?.brief ?? '',
    detail: it?.detail ?? '',
    status: it?.status ?? '',
    quantity: it?.quantity ?? 1,
  };
}

function saveItemEdit(): void {
  if (!itemDraft.value.name.trim()) return;
  const rawQty = Number(itemDraft.value.quantity);
  const quantity = Number.isFinite(rawQty) && rawQty >= 0 ? Math.round(rawQty) : 1;
  const { item_id, name, ...fields } = itemDraft.value;
  const current = protagonistItems.value.find(item => item.item_id === item_id);
  emit('upsert-item', { item_id, name, ...changedFields({ ...fields, quantity }, current) });
  editingItemId.value = null;
}

function openSkillEdit(sk?: ProtagonistSkill): void {
  meSubTab.value = 'skills';
  editingSkillId.value = sk ? sk.skill_id : '__new__';
  skillDraft.value = {
    skill_id: sk?.skill_id,
    name: sk?.name ?? '',
    kind: sk?.kind ?? '',
    level: sk?.level ?? '',
    brief: sk?.brief ?? '',
    effect: sk?.effect ?? '',
  };
}

function saveSkillEdit(): void {
  if (!skillDraft.value.name.trim()) return;
  const { skill_id, name, ...fields } = skillDraft.value;
  const current = protagonistSkills.value.find(skill => skill.skill_id === skill_id);
  emit('upsert-skill', { skill_id, name, ...changedFields(fields, current) });
  editingSkillId.value = null;
}

function replyToReach(npc: (typeof proactiveList.value)[number]): void {
  const reach = npc.state.proactive_reach;
  const medium = reach.medium?.trim() || '消息';
  const promptText = `（收到${npc.name}通过${medium}发来的消息：“${reach.message.trim()}”）\n我回复${npc.name}：`;
  emit('fill-input', promptText);
}

function submitCatchup(): void {
  emit('batch-catchup', {
    startFloor: catchupStartFloor.value,
    batchSize: Math.max(1, Math.min(10, Math.round(catchupBatchSize.value) || 1)),
  });
  catchupOpen.value = false;
}

function changedText(fields: string[]): string {
  return fields.map(stateFieldLabel).join('、');
}
</script>

<template>
  <div class="ew-page ew-page-now">
    <!-- 顶部时间地点头区 -->
    <header class="ew-now-hero">
      <div>
        <h1 class="ew-now-day">{{ heroTitle }}</h1>
        <div class="ew-now-loc">{{ heroSub }}</div>
      </div>
      <div class="ew-now-btns">
        <button
          v-if="bootstrap && !revision && !bootstrap.catalog"
          type="button"
          class="ew-btn"
          :disabled="busy || bootstrap?.aiBusy"
          @click="bootstrap.open()"
        >
          读世界书
        </button>
        <button
          v-if="unprocessedAiFloors.length > 1"
          type="button"
          class="ew-btn"
          :aria-expanded="catchupOpen"
          :disabled="busy || bootstrap?.aiBusy"
          @click="catchupOpen = !catchupOpen"
        >
          补录（{{ unprocessedAiFloors.length }}楼）
        </button>
        <button v-if="busy || bootstrap?.aiBusy" type="button" class="ew-btn ew-btn-danger" @click="emit('abort')">
          中断
        </button>
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy || bootstrap?.aiBusy" @click="emit('run-update')">
          {{ busy ? '推演中…' : '推演' }}
        </button>
      </div>
    </header>

    <details v-if="directorEnabled" class="ew-soft-box">
      <summary style="cursor: pointer">
        <b>本幕建议</b>
        <span class="ew-pill" role="status">
          <i class="ew-status-dot" aria-hidden="true"></i>
          {{ directorBusy ? '排戏中…' : directorOnStageLabel || '待排戏' }}
        </span>
        <span v-if="adoptedText" class="ew-pill is-ok">已采纳</span>
      </summary>
      <p v-if="adoptedText" class="ew-prose">{{ adoptedText }}</p>
      <template v-else-if="inspiration">
        <p class="ew-prose"><b>{{ inspiration.title }}</b> · {{ inspiration.suggestion }}</p>
        <p class="ew-muted">因果依据：{{ inspiration.public_reason }}</p>
      </template>
      <p v-else class="ew-prose">还没有建议，去和导演聊聊吧。</p>
      <div class="ew-row" style="margin-top: 8px">
        <template v-if="!adoptedText && inspiration">
          <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="directorBusy"
            @click="emit('adopt-director-inspiration', inspiration.id)">采纳</button>
          <button type="button" class="ew-btn ew-btn-sm" :disabled="directorBusy"
            @click="emit('swap-director-inspiration', inspiration.id)">换一条</button>
          <button type="button" class="ew-btn ew-btn-sm" :disabled="directorBusy"
            @click="emit('snooze-director-inspiration')">暂缓</button>
        </template>
        <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="emit('open-director-tab')">进入导演</button>
      </div>
    </details>

    <!-- 彼方来信信笺卡 -->
    <div v-if="proactiveList.length > 0" class="ew-now-letter">
      <button type="button" class="ew-letter-bar" :aria-expanded="lettersOpen" @click="lettersOpen = !lettersOpen">
        <div class="ew-letter-bar-main">
          <div class="ew-letter-bar-head">
            <span>彼方来信</span>
            <span class="ew-pill is-accent">{{ proactiveList.length }} 封未读</span>
          </div>
          <div class="ew-letter-bar-txt">
            {{ proactiveList[0].name }}：{{ proactiveList[0].state.proactive_reach.message }}
          </div>
        </div>
        <span class="ew-pill">{{ lettersOpen ? '收起' : '打开' }}</span>
      </button>

      <section v-if="lettersOpen" class="ew-card" aria-label="彼方来信详情">
        <div class="ew-slide-head">
          <h2 class="ew-slide-title">彼方来信 <span class="ew-pill is-accent">{{ proactiveList.length }}</span></h2>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="lettersOpen = false">收起</button>
        </div>
        <div class="ew-stack">
          <article v-for="npc in proactiveList" :key="npc.entity_id" class="ew-soft-box">
            <div class="ew-soft-label">
              <b>{{ npc.name }} · {{ npc.state.proactive_reach.medium }}</b>
              <span v-if="npc.state.proactive_reach.stage === REACH_ESCALATED" class="ew-pill is-warn">
                {{ REACH_STAGE_LABEL[npc.state.proactive_reach.stage] }}
              </span>
            </div>
            <p class="ew-voice">“{{ npc.state.proactive_reach.message }}”</p>
            <div class="ew-row ew-form-block" style="margin-bottom:0">
              <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" @click="replyToReach(npc)">
                写回信进输入框
              </button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="emit('clear-reach', npc.entity_id)">
                已阅清除
              </button>
            </div>
          </article>
        </div>
      </section>
    </div>

    <!-- 批量补录历史楼层 -->
    <section v-if="catchupOpen && unprocessedAiFloors.length > 0" class="ew-card" aria-label="批量补录历史楼层">
      <div class="ew-slide-head">
        <h2 class="ew-slide-title">批量补录历史楼层</h2>
        <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="catchupOpen = false">取消</button>
      </div>
      <p class="ew-note">
        检测到 {{ unprocessedAiFloors.length }} 条未推演历史回复（第 {{ unprocessedAiFloors[0] }}–{{ unprocessedAiFloors[unprocessedAiFloors.length - 1] }} 楼）。
      </p>
      <div class="ew-fields ew-form-block">
        <div class="ew-field">
          <label for="ew-catchup-start">起始楼层</label>
          <select id="ew-catchup-start" v-model.number="catchupStartFloor" class="ew-select">
            <option v-for="fl in unprocessedAiFloors" :key="fl" :value="fl">第 {{ fl }} 楼起</option>
          </select>
        </div>
        <div class="ew-field">
          <label for="ew-catchup-batch">每批合并楼数</label>
          <select id="ew-catchup-batch" v-model.number="catchupBatchSize" class="ew-select">
            <option :value="1">逐楼精细补录（每批 1 楼）</option>
            <option :value="2">每批 2 楼合并</option>
            <option :value="3">每批 3 楼合并</option>
            <option :value="5">每批 5 楼合并（省流）</option>
          </select>
        </div>
      </div>
      <button type="button" class="ew-btn ew-btn-primary" :disabled="busy" @click="submitCatchup">开始补录</button>
    </section>

    <BootstrapPicker v-if="bootstrap" :bootstrap="bootstrap" :busy="busy" :has-revision="!!revision"
      @go-settings="emit('go-settings')" />

    <!-- 本轮焦点句 -->
    <section v-if="highlights.length > 0" class="ew-focus">
      <h2 class="ew-section-heading">本轮焦点</h2>
      <p class="ew-lead">{{ highlights[0] }}</p>
      <ul v-if="highlights.length > 1" class="ew-list">
        <li v-for="(h, i) in highlights.slice(1)" :key="i">{{ h }}</li>
      </ul>
    </section>

    <!-- 4 个可点入分页（待接续 / 主角近况 / 人物变动 / 幕后纪要） -->
    <div v-if="revision">
      <div class="ew-now-tabs" role="tablist" aria-label="此刻分区">
        <button type="button" role="tab" class="ew-now-tab" :class="{ 'is-active': activeNowTab === 'todo' }" :aria-selected="activeNowTab === 'todo'" @click="activeNowTab = 'todo'">
          待接续
        </button>
        <button type="button" role="tab" class="ew-now-tab" :class="{ 'is-active': activeNowTab === 'me' }" :aria-selected="activeNowTab === 'me'" @click="activeNowTab = 'me'">
          主角近况
        </button>
        <button type="button" role="tab" class="ew-now-tab" :class="{ 'is-active': activeNowTab === 'changes' }" :aria-selected="activeNowTab === 'changes'" @click="activeNowTab = 'changes'">
          人物变动
        </button>
        <button type="button" role="tab" class="ew-now-tab" :class="{ 'is-active': activeNowTab === 'backstage' }" :aria-selected="activeNowTab === 'backstage'" @click="activeNowTab = 'backstage'">
          幕后纪要
        </button>
      </div>

      <!-- 子页 0：待接续（宣纸便签风格） -->
      <section v-if="activeNowTab === 'todo'">
        <div class="ew-row" style="justify-content:space-between; margin-bottom:6px; padding:0 2px;">
          <span class="ew-muted"><b>待接续</b> <span class="ew-pill is-accent">{{ continuationPoints.length }}</span></span>
          <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="editingCont ? (editingCont = false) : openContEdit()">
            {{ editingCont ? '取消' : '编辑 / 新增' }}
          </button>
        </div>

        <div v-if="editingCont" class="ew-edit-box ew-form-block">
          <textarea
            v-model="contDraftText"
            class="ew-textarea"
            rows="4"
            placeholder="每行一条未回应的话茬或待接动作，清空保存即全部清除"
            aria-label="编辑待接续条目"
          />
          <div class="ew-row">
            <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveContEdit">保存便签</button>
          </div>
        </div>

        <div v-else-if="continuationPoints.length > 0" class="ew-sticky-stack">
          <article v-for="(pt, idx) in continuationPoints" :key="idx" class="ew-sticky-note">
            <div class="ew-note-head">
              <span class="ew-note-title">待接续 #{{ idx + 1 }}</span>
              <span class="ew-pill" :class="idx % 2 === 0 ? 'is-accent' : 'is-ok'">便签</span>
            </div>
            <p class="ew-note-body">{{ pt }}</p>
          </article>
        </div>
        <div v-else class="ew-card">
          <p class="ew-empty">暂无待接续事项，点右上角「编辑 / 新增」可手动贴一条便签。</p>
        </div>
      </section>

      <!-- 子页 1：主角近况与随身（近况档案 / 重要物品 / 技能） -->
      <section v-if="activeNowTab === 'me' || editingProto" v-show="activeNowTab === 'me'" class="ew-card">
        <div class="ew-slide-head">
          <div class="ew-mode-pills">
            <button type="button" class="ew-mode-btn" :class="{ 'is-active': meSubTab === 'profile' }" @click="meSubTab = 'profile'">
              近况档案
            </button>
            <button type="button" class="ew-mode-btn" :class="{ 'is-active': meSubTab === 'items' }" @click="meSubTab = 'items'">
              重要物品 ({{ protagonistItems.length }})
            </button>
            <button v-if="skillsEnabled" type="button" class="ew-mode-btn" :class="{ 'is-active': meSubTab === 'skills' }" @click="meSubTab = 'skills'">
              技能 ({{ protagonistSkills.length }})
            </button>
          </div>
          <button
            type="button"
            class="ew-btn ew-btn-sm"
            :disabled="busy"
            @click="meSubTab === 'profile' ? (editingProto = !editingProto) : meSubTab === 'items' ? openItemEdit() : openSkillEdit()"
          >
            {{ meSubTab === 'profile' ? (editingProto ? '取消' : '改近况') : meSubTab === 'items' ? '+ 物品' : '+ 技能' }}
          </button>
        </div>

        <!-- 近况档案 -->
        <ProtagonistEditor v-if="editingProto" v-show="meSubTab === 'profile'" :protagonist="protagonist" :busy="busy"
          :immersive="immersive" :resource-options="resourceOptions" @save="saveProtoEdit" />
        <template v-if="meSubTab === 'profile' && !editingProto">
          <div
            v-if="protagonist && (protagonist.identity || protagonist.outfit || protagonist.status || activeResourceNote(protagonist) || protagonist.resource_fields || protagonist.story_resources?.length)"
            class="ew-kv-list"
          >
            <div v-if="protagonist.identity" class="ew-kv-row"><span class="ew-kv-k">身份</span><span class="ew-kv-v">{{ protagonist.identity }}</span></div>
            <div v-if="protagonist.outfit" class="ew-kv-row"><span class="ew-kv-k">衣着</span><span class="ew-kv-v">{{ protagonist.outfit }}</span></div>
            <div v-if="protagonist.status" class="ew-kv-row">
              <span class="ew-kv-k">状态</span>
              <span class="ew-kv-v">
                {{ protagonist.status }}
                <span v-if="protagonist.status_until_label" class="ew-muted">（预计 {{ protagonist.status_until_label }} 恢复）</span>
              </span>
            </div>
            <p v-if="protagonist.resource_fields" class="ew-note">关联楼层变量</p>
            <div v-for="field in protagonist.resource_fields" :key="resourceFieldKey(field)" class="ew-kv-row">
              <span class="ew-kv-k">{{ resourceFieldName(field) }}</span><span class="ew-kv-v">{{ field.value }}</span>
            </div>
            <p v-if="protagonist.story_resources?.length" class="ew-note">按剧情记录</p>
            <div v-for="row in protagonist.story_resources" :key="row.name" class="ew-kv-row">
              <span class="ew-kv-k">{{ row.name }}</span><span class="ew-kv-v">{{ row.value }}</span>
            </div>
            <div v-if="activeResourceNote(protagonist)" class="ew-kv-row">
              <span class="ew-kv-k">资源</span><span class="ew-kv-v">{{ protagonist.resources }}</span>
            </div>
          </div>
          <p v-else class="ew-empty">暂无主角近况记录，点右上角「改近况」可补充。</p>
        </template>

        <!-- 重要物品（顶部静默横滑切换 + 原地展开卡） -->
        <template v-else-if="meSubTab === 'items'">
          <div v-if="editingItemId" class="ew-edit-box ew-form-block">
            <h3 class="ew-block-title">{{ editingItemId === '__new__' ? '新增重要物品' : '编辑重要物品' }}</h3>
            <div class="ew-fields">
              <div class="ew-field"><label for="ew-item-name">物品名</label><input id="ew-item-name" v-model="itemDraft.name" class="ew-input" /></div>
              <div class="ew-field"><label for="ew-item-owner">归属</label><input id="ew-item-owner" v-model="itemDraft.owner" class="ew-input" /></div>
              <div class="ew-field"><label for="ew-item-loc">存放处</label><input id="ew-item-loc" v-model="itemDraft.location" class="ew-input" /></div>
              <div class="ew-field"><label for="ew-item-status">状态</label><input id="ew-item-status" v-model="itemDraft.status" class="ew-input" /></div>
              <div class="ew-field"><label for="ew-item-qty">数量</label><input id="ew-item-qty" v-model.number="itemDraft.quantity" type="number" min="0" class="ew-input" /></div>
            </div>
            <div class="ew-fields">
              <div class="ew-field"><label for="ew-item-brief">一句话简介</label><input id="ew-item-brief" v-model="itemDraft.brief" class="ew-input" /></div>
              <div class="ew-field"><label for="ew-item-detail">详情（选填）</label><input id="ew-item-detail" v-model="itemDraft.detail" class="ew-input" /></div>
            </div>
            <div class="ew-row">
              <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveItemEdit">保存物品</button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingItemId = null">取消</button>
            </div>
          </div>

          <template v-if="protagonistItems.length > 0 && activeItem">
            <div class="ew-seg-bar" style="margin-bottom:8px;">
              <button
                v-for="it in protagonistItems"
                :key="it.item_id"
                type="button"
                class="ew-seg-pill"
                :class="{ 'is-active': activeItem.item_id === it.item_id }"
                @click="activeItemId = it.item_id"
              >
                {{ it.name }}<template v-if="it.quantity !== undefined && it.quantity !== 1">×{{ it.quantity }}</template>
              </button>
            </div>
            <div class="ew-soft-box">
              <div class="ew-row" style="justify-content:space-between; margin-bottom:7px;">
                <b style="font-family:var(--ew-voice); font-size:15px;">
                  {{ activeItem.name }}<template v-if="activeItem.quantity !== undefined && activeItem.quantity !== 1"> ×{{ activeItem.quantity }}</template>
                </b>
                <div class="ew-row">
                  <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="openItemEdit(activeItem)">编辑</button>
                  <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="emit('remove-item', activeItem.item_id)">移除</button>
                </div>
              </div>
              <div class="ew-row" style="margin-bottom:8px;">
                <span v-if="activeItem.owner" class="ew-pill">属：{{ activeItem.owner }}</span>
                <span v-if="activeItem.location" class="ew-pill is-sky">{{ activeItem.location }}</span>
                <span v-if="activeItem.status" class="ew-pill is-accent">{{ activeItem.status }}</span>
              </div>
              <div v-if="activeItem.brief || activeItem.detail" class="ew-kv-row" style="display:block;">
                <p v-if="activeItem.brief" style="margin:0;">{{ activeItem.brief }}</p>
                <p v-if="activeItem.detail" class="ew-note" style="margin-top:4px;">{{ activeItem.detail }}</p>
              </div>
            </div>
          </template>
          <p v-else class="ew-empty">暂无重要物品，点右上角「+ 物品」可手动登记。</p>
        </template>

        <!-- 主角技能 -->
        <template v-else-if="meSubTab === 'skills' && skillsEnabled">
          <div v-if="editingSkillId" class="ew-edit-box ew-form-block">
            <h3 class="ew-block-title">{{ editingSkillId === '__new__' ? '新增主角技能' : '编辑主角技能' }}</h3>
            <div class="ew-fields">
              <div class="ew-field"><label for="ew-skill-name">技能名</label><input id="ew-skill-name" v-model="skillDraft.name" class="ew-input" /></div>
              <div class="ew-field"><label for="ew-skill-kind">类别</label><input id="ew-skill-kind" v-model="skillDraft.kind" class="ew-input" /></div>
              <div class="ew-field"><label for="ew-skill-level">阶段/等级</label><input id="ew-skill-level" v-model="skillDraft.level" class="ew-input" /></div>
            </div>
            <div class="ew-fields">
              <div class="ew-field"><label for="ew-skill-brief">简介</label><input id="ew-skill-brief" v-model="skillDraft.brief" class="ew-input" /></div>
              <div class="ew-field"><label for="ew-skill-effect">详细效果</label><input id="ew-skill-effect" v-model="skillDraft.effect" class="ew-input" /></div>
            </div>
            <div class="ew-row">
              <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveSkillEdit">保存技能</button>
              <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingSkillId = null">取消</button>
            </div>
          </div>

          <template v-if="protagonistSkills.length > 0 && activeSkill">
            <div class="ew-seg-bar" style="margin-bottom:8px;">
              <button
                v-for="sk in protagonistSkills"
                :key="sk.skill_id"
                type="button"
                class="ew-seg-pill"
                :class="{ 'is-active': activeSkill.skill_id === sk.skill_id }"
                @click="activeSkillId = sk.skill_id"
              >
                {{ sk.name }}
              </button>
            </div>
            <div class="ew-soft-box">
              <div class="ew-row" style="justify-content:space-between; margin-bottom:7px;">
                <b style="font-family:var(--ew-voice); font-size:15px;">{{ activeSkill.name }}</b>
                <div class="ew-row">
                  <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="openSkillEdit(activeSkill)">编辑</button>
                  <button type="button" class="ew-btn ew-btn-sm ew-btn-danger" :disabled="busy" @click="emit('remove-skill', activeSkill.skill_id)">移除</button>
                </div>
              </div>
              <div class="ew-row" style="margin-bottom:8px;">
                <span v-if="activeSkill.kind" class="ew-pill">{{ activeSkill.kind }}</span>
                <span v-if="activeSkill.level" class="ew-pill is-accent">{{ activeSkill.level }}</span>
              </div>
              <p v-if="activeSkill.brief" class="ew-note">{{ activeSkill.brief }}</p>
              <p v-if="activeSkill.effect" class="ew-prose">{{ activeSkill.effect }}</p>
            </div>
          </template>
          <p v-else class="ew-empty">暂无主角技能，点右上角「+ 技能」可新增。</p>
        </template>
      </section>

      <!-- 子页 2：本轮人物变动 -->
      <section v-if="activeNowTab === 'changes'" class="ew-card">
        <div class="ew-slide-head">
          <h2 class="ew-slide-title">本轮人物变动 <span class="ew-pill is-sky">{{ changedNpcs.length }}</span></h2>
          <button type="button" class="ew-btn ew-btn-sm" @click="emit('go-characters')">全部人物 →</button>
        </div>
        <p v-if="changedNpcs.length === 0" class="ew-empty">本轮暂无人物状态变动。</p>
        <div v-else class="ew-stack">
          <div v-for="(npc, idx) in changedNpcs" :key="npc.entity_id" class="ew-soft-box ew-change-row">
            <img v-if="npc.avatar_ref" :src="npc.avatar_ref" class="ew-avatar" width="32" height="32" :alt="npc.name" style="cursor:pointer;" @click="emit('go-characters', npc.entity_id)" />
            <span v-else class="ew-avatar" :class="toneClass(idx)" style="cursor:pointer;" @click="emit('go-characters', npc.entity_id)">
              {{ npc.name.slice(0, 1) }}
            </span>
            <div class="ew-change-info" style="cursor:pointer;" @click="emit('go-characters', npc.entity_id)">
              <b>{{ npc.name }}</b>
              <div class="ew-note">
                {{ changedText(npc.state.changed_fields) || '状态变动' }}
              </div>
            </div>
            <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="emit('undo-entity', npc.entity_id)">
              撤销此人
            </button>
          </div>
        </div>
      </section>

      <!-- 子页 3：幕后纪要 -->
      <section v-else-if="activeNowTab === 'backstage'" class="ew-card">
        <div class="ew-slide-head">
          <h2 class="ew-slide-title">本轮幕后纪要</h2>
        </div>
        <p v-if="!currentScene" class="ew-empty">本轮暂无幕后纪要。</p>
        <div v-else-if="immersive" class="ew-soft-box ew-backstage-hint">
          <p class="ew-note" style="margin-bottom:10px;">
            本轮焦点和纪要可能涉及你还不知道的事，已在沉浸见闻中隐藏。
          </p>
          <button type="button" class="ew-btn ew-btn-sm" @click="emit('toggle-immersive')">切至上帝视角查阅</button>
        </div>
        <article v-else class="ew-soft-box is-secret">
          <div class="ew-soft-label">
            <b>{{ currentScene.title }}</b>
            <span class="ew-pill is-bad">{{ SCENE_KIND_LABEL[currentScene.kind] }}</span>
          </div>
          <p class="ew-prose">{{ currentScene.narrative_markdown }}</p>
        </article>
      </section>
    </div>
  </div>
</template>
