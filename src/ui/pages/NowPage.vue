<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { publicKnowledge, unreadReaches } from '@/storage/visibility';
import { activeResourceNote, resourceFieldKey, resourceFieldName } from '@/storage/schema';
import ProtagonistEditor from './ProtagonistEditor.vue';
import type {
  BootstrapLoreCandidate,
  BootstrapLoreCatalog,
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
  bootstrapCatalog: BootstrapLoreCatalog | null;
  bootstrapSelectedKeys: string[];
  bootstrapExcludedReasons: Record<string, string>;
  bootstrapAiBusy: boolean;
  bootstrapHasSavedSelection: boolean;
  bootstrapTemplateInfo?: { charName: string; npcs: number; regions: number; createdAt: number; changed: boolean } | null;
  bootstrapBatchChars: number;
  bootstrapResumeInfo: { completed: number; total: number; error: string } | null;
  unprocessedAiFloors: number[];
  directorEnabled?: boolean;
  directorBusy?: boolean;
  directorAdoptedText?: string;
  directorTopInspiration?: { id: string; category: string; title: string; suggestion: string; public_reason: string } | null;
  directorOnStageLabel?: string;
}>();

const emit = defineEmits<{
  (e: 'run-update'): void;
  (e: 'open-bootstrap-picker'): void;
  (e: 'close-bootstrap-picker'): void;
  (e: 'update-bootstrap-selection', keys: string[]): void;
  (e: 'update-bootstrap-batch-chars', chars: number): void;
  (e: 'ai-filter-bootstrap', targetKeys: string[]): void;
  (e: 'confirm-bootstrap'): void;
  (e: 'reuse-bootstrap-template'): void;
  (e: 'resume-bootstrap'): void;
  (e: 'discard-bootstrap-resume'): void;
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

const loreSearch = ref('');
const showDisabledLore = ref(false);
const showGlobalLore = ref(false);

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

// 旧快照可能沿用上轮焦点，只有本次推演的纪要能证明归属。幕后原文没有逐条知情依据。
const currentScene = computed(() => {
  const rev = props.revision;
  return rev?.stage2_status === 'ok' ? props.scenes.find((s) => s.rev_id === rev.rev_id) : undefined;
});
const highlights = computed(() => props.immersive ? [] : currentScene.value?.focal_highlights ?? []);
const continuationPoints = computed(() => props.revision?.snapshot.continuation_points ?? []);
const protagonist = computed(() => props.revision?.snapshot.protagonist ?? null);
const protagonistItems = computed(() => props.revision?.snapshot.items ?? []);
const protagonistSkills = computed(() =>
  props.skillsEnabled ? (props.revision?.snapshot.skills ?? []) : [],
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

const visibleEntities = computed(() => {
  const rev = props.revision;
  if (!rev) return [];
  return props.immersive ? publicKnowledge(rev, props.commSpeed).entities : rev.snapshot.entities;
});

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

const heroTitle = computed(() => props.revision?.story_time || '此刻');
const heroSub = computed(() => {
  const rev = props.revision;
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

function saveProtoEdit(patch: Partial<ProtagonistState>): void {
  emit('update-protagonist', patch);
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
  emit('update-continuations', lines);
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
  emit('upsert-item', { ...itemDraft.value, quantity });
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
  emit('upsert-skill', { ...skillDraft.value });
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

const selectedLoreSet = computed(() => new Set(props.bootstrapSelectedKeys));
const disabledLoreCount = computed(
  () => (props.bootstrapCatalog?.entries ?? []).filter((e) => !e.enabled).length,
);
const globalLoreCount = computed(
  () => (props.bootstrapCatalog?.entries ?? []).filter((e) => e.source_kind === 'global').length,
);

const visibleLoreEntries = computed(() => {
  const entries = props.bootstrapCatalog?.entries ?? [];
  const q = loreSearch.value.trim().toLowerCase();
  return entries.filter((e) => {
    if (!showDisabledLore.value && !e.enabled && !selectedLoreSet.value.has(e.entry_key)) return false;
    if (!showGlobalLore.value && e.source_kind === 'global' && !selectedLoreSet.value.has(e.entry_key)) return false;
    if (!q) return true;
    return (
      e.name.toLowerCase().includes(q) ||
      e.book_name.toLowerCase().includes(q) ||
      e.preview.toLowerCase().includes(q) ||
      e.keys.some((k) => k.toLowerCase().includes(q))
    );
  });
});

const groupedVisibleLore = computed(() => {
  const groups = new Map<
    string,
    {
      bookName: string;
      sourceKind: BootstrapLoreCandidate['source_kind'];
      items: BootstrapLoreCandidate[];
      selectedCount: number;
      allSelected: boolean;
    }
  >();
  for (const item of visibleLoreEntries.value) {
    let g = groups.get(item.book_name);
    if (!g) {
      g = { bookName: item.book_name, sourceKind: item.source_kind, items: [], selectedCount: 0, allSelected: true };
      groups.set(item.book_name, g);
    }
    g.items.push(item);
    if (selectedLoreSet.value.has(item.entry_key)) g.selectedCount++;
    else g.allSelected = false;
  }
  return [...groups.values()];
});

const selectedLoreStats = computed(() => {
  const entries = props.bootstrapCatalog?.entries ?? [];
  const picked = entries.filter((e) => selectedLoreSet.value.has(e.entry_key));
  const totalChars = picked.reduce((acc, e) => acc + e.char_count, 0);
  const budget = Math.max(10_000, props.bootstrapBatchChars || 60_000);
  let batches = 0;
  let cur = 0;
  for (const e of picked) {
    const len = e.name.length + e.char_count + 24;
    if (cur > 0 && cur + len > budget) {
      batches++;
      cur = 0;
    }
    cur += len;
  }
  if (cur > 0) batches++;
  return { selectedCount: picked.length, totalCount: entries.length, totalChars, estBatches: Math.max(1, batches) };
});

function sourceKindLabel(kind: BootstrapLoreCandidate['source_kind']): string {
  if (kind === 'char_primary') return '角色主书';
  if (kind === 'char_additional') return '角色附加书';
  if (kind === 'chat') return '聊天书';
  return '全局书';
}

function toggleLoreEntry(key: string): void {
  const next = new Set(props.bootstrapSelectedKeys);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  emit('update-bootstrap-selection', [...next]);
}

function toggleBookAll(items: BootstrapLoreCandidate[]): void {
  const allSelected = items.every((e) => selectedLoreSet.value.has(e.entry_key));
  const next = new Set(props.bootstrapSelectedKeys);
  for (const e of items) {
    if (allSelected) next.delete(e.entry_key);
    else next.add(e.entry_key);
  }
  emit('update-bootstrap-selection', [...next]);
}

function selectAllVisibleLore(): void {
  const next = new Set(props.bootstrapSelectedKeys);
  for (const e of visibleLoreEntries.value) next.add(e.entry_key);
  emit('update-bootstrap-selection', [...next]);
}

function resetDefaultLore(): void {
  const defaults = (props.bootstrapCatalog?.entries ?? [])
    .filter((e) => e.default_selected)
    .map((e) => e.entry_key);
  emit('update-bootstrap-selection', defaults);
}

function clearAllLore(): void {
  emit('update-bootstrap-selection', []);
}

function triggerAiFilter(): void {
  emit('ai-filter-bootstrap', visibleLoreEntries.value.map((e) => e.entry_key));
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
          v-if="!revision && !bootstrapCatalog"
          type="button"
          class="ew-btn"
          :disabled="busy || bootstrapAiBusy"
          @click="emit('open-bootstrap-picker')"
        >
          读世界书
        </button>
        <button
          v-if="unprocessedAiFloors.length > 1"
          type="button"
          class="ew-btn"
          :aria-expanded="catchupOpen"
          :disabled="busy || bootstrapAiBusy"
          @click="catchupOpen = !catchupOpen"
        >
          补录（{{ unprocessedAiFloors.length }}楼）
        </button>
        <button v-if="busy || bootstrapAiBusy" type="button" class="ew-btn ew-btn-danger" @click="emit('abort')">
          中断
        </button>
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy || bootstrapAiBusy" @click="emit('run-update')">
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
        <span v-if="directorAdoptedText" class="ew-pill is-ok">已采纳</span>
      </summary>
      <p v-if="directorAdoptedText" class="ew-prose">{{ directorAdoptedText }}</p>
      <template v-else-if="directorTopInspiration">
        <p class="ew-prose"><b>{{ directorTopInspiration.title }}</b> · {{ directorTopInspiration.suggestion }}</p>
        <p class="ew-muted">因果依据：{{ directorTopInspiration.public_reason }}</p>
      </template>
      <p v-else class="ew-prose">还没有建议，去和导演聊聊吧。</p>
      <div class="ew-row" style="margin-top: 8px">
        <template v-if="!directorAdoptedText && directorTopInspiration">
          <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="directorBusy"
            @click="emit('adopt-director-inspiration', directorTopInspiration.id)">采纳</button>
          <button type="button" class="ew-btn ew-btn-sm" :disabled="directorBusy"
            @click="emit('swap-director-inspiration', directorTopInspiration.id)">换一条</button>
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

    <!-- 冷启动断点恢复 -->
    <section v-if="bootstrapResumeInfo" class="ew-card ew-notice-card">
      <h2 class="ew-h">冷启动中断 · 已保留 {{ bootstrapResumeInfo.completed }} / {{ bootstrapResumeInfo.total }} 批</h2>
      <p class="ew-note">{{ bootstrapResumeInfo.error }}</p>
      <div class="ew-row ew-form-block" style="margin-bottom:0">
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy || bootstrapAiBusy" @click="emit('resume-bootstrap')">
          继续剩余批次
        </button>
        <button type="button" class="ew-btn ew-btn-ghost" :disabled="busy || bootstrapAiBusy" @click="emit('discard-bootstrap-resume')">
          放弃断点
        </button>
      </div>
    </section>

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

    <!-- 首次运行引导 -->
    <section v-if="!revision && !bootstrapCatalog" class="ew-card ew-firstrun">
      <h2 class="ew-h">这个世界还没有被推演过</h2>
      <p class="ew-note">
        首次初始化前可先预览全部世界书条目，支持 AI 剔除文风/格式脚本杂音，由你确认后再无截断建档（绝不修改酒馆原世界书）。
      </p>
      <ol class="ew-steps">
        <li>在「设置」页填好主接口地址与模型名。</li>
        <li>点下方「读取世界书初始化世界」挑选设定建档，或点右上角「推演」直接开始。</li>
      </ol>
      <div class="ew-row">
        <button v-if="bootstrapTemplateInfo" type="button" class="ew-btn ew-btn-primary" :disabled="busy || bootstrapAiBusy" @click="emit('reuse-bootstrap-template')">
          直接复用同卡初档（{{ bootstrapTemplateInfo.npcs }}人·{{ bootstrapTemplateInfo.regions }}地）
        </button>
        <button type="button" class="ew-btn" :class="{ 'ew-btn-primary': !bootstrapTemplateInfo }" :disabled="busy || bootstrapAiBusy" @click="emit('open-bootstrap-picker')">
          {{ busy ? '初始化中…' : (bootstrapTemplateInfo ? '重新冷启动 / 选条目' : '读取世界书初始化世界') }}
        </button>
        <button type="button" class="ew-btn" @click="emit('go-settings')">去配置接口</button>
      </div>
    </section>

    <!-- 世界书冷启动预检清单 -->
    <section v-if="bootstrapCatalog" class="ew-card ew-lore-picker" aria-label="世界冷启动条目预检清单">
      <div class="ew-slide-head">
        <h2 class="ew-slide-title">
          冷启动设定预检
          <span v-if="bootstrapHasSavedSelection" class="ew-pill is-accent">已记本卡</span>
        </h2>
        <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy || bootstrapAiBusy" @click="emit('close-bootstrap-picker')">
          收起
        </button>
      </div>
      <div v-if="bootstrapTemplateInfo" class="ew-soft-box" style="margin-bottom:8px;">
        <p class="ew-note" style="margin:0 0 6px;">
          已找到「{{ bootstrapTemplateInfo.charName }}」上次冷启动初档（{{ bootstrapTemplateInfo.npcs }} 个人物 · {{ bootstrapTemplateInfo.regions }} 个地区）。
          {{ bootstrapTemplateInfo.changed ? '检测到当前世界书或开场白略有变动（如只改了错别字可直接复用，大幅改动可点下方重新冷启动）。' : '与当前勾选设定一致，可直接零消耗秒开。' }}
        </p>
        <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy || bootstrapAiBusy" @click="emit('reuse-bootstrap-template')">
          直接复用同卡初档（零消耗秒开）
        </button>
      </div>
      <p class="ew-note">
        角色卡「{{ bootstrapCatalog.char_name || bootstrapCatalog.char_key }}」：设定 {{ bootstrapCatalog.description.length }} 字 ·
        已选 <b>{{ selectedLoreStats.selectedCount }}</b>/{{ selectedLoreStats.totalCount }} 条（共 {{ selectedLoreStats.totalChars }} 字，约 {{ selectedLoreStats.estBatches }} 批）
      </p>
      <div class="ew-row">
        <label for="ew-boot-budget" class="ew-muted">单批字数上限</label>
        <select
          id="ew-boot-budget"
          class="ew-select ew-narrow"
          :value="bootstrapBatchChars"
          :disabled="busy || bootstrapAiBusy"
          @change="emit('update-bootstrap-batch-chars', Number(($event.target as HTMLSelectElement).value))"
        >
          <option :value="30000">3 万字 / 批</option>
          <option :value="60000">6 万字 / 批（默认）</option>
          <option :value="100000">10 万字 / 批</option>
          <option :value="150000">15 万字 / 批</option>
          <option :value="250000">25 万字 / 批</option>
        </select>
      </div>
      <div class="ew-lore-toolbar">
        <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy || bootstrapAiBusy || visibleLoreEntries.length === 0" @click="triggerAiFilter">
          {{ bootstrapAiBusy ? 'AI 筛选中…' : 'AI 剔除杂音' }}
        </button>
        <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || bootstrapAiBusy" @click="selectAllVisibleLore">全选可见</button>
        <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || bootstrapAiBusy" @click="resetDefaultLore">恢复默认</button>
        <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy || bootstrapAiBusy" @click="clearAllLore">全不选</button>
        <input v-model="loreSearch" type="search" class="ew-input ew-lore-search" placeholder="搜索条目名 / 书名…" aria-label="搜索世界书条目" />
      </div>
      <div class="ew-row">
        <label v-if="disabledLoreCount > 0" class="ew-check-inline">
          <input v-model="showDisabledLore" type="checkbox" />
          <span>显示已停用（{{ disabledLoreCount }}）</span>
        </label>
        <label v-if="globalLoreCount > 0" class="ew-check-inline">
          <input v-model="showGlobalLore" type="checkbox" />
          <span>显示全局书（{{ globalLoreCount }}）</span>
        </label>
      </div>
      <p v-if="groupedVisibleLore.length === 0" class="ew-empty">当前条件下无可显示条目，仍可直接基于角色卡建档。</p>
      <div v-else class="ew-lore-list">
        <div v-for="group in groupedVisibleLore" :key="group.bookName" class="ew-lore-group">
          <div class="ew-lore-group-head">
            <span class="ew-lore-book">{{ group.bookName }}</span>
            <span class="ew-pill">{{ sourceKindLabel(group.sourceKind) }}</span>
            <span class="ew-muted">{{ group.selectedCount }}/{{ group.items.length }}</span>
            <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy || bootstrapAiBusy" @click="toggleBookAll(group.items)">
              {{ group.allSelected ? '取消本组' : '全选本组' }}
            </button>
          </div>
          <label
            v-for="item in group.items"
            :key="item.entry_key"
            class="ew-lore-item"
            :class="{ 'is-unchecked': !selectedLoreSet.has(item.entry_key) }"
          >
            <input type="checkbox" :checked="selectedLoreSet.has(item.entry_key)" :disabled="busy || bootstrapAiBusy" @change="toggleLoreEntry(item.entry_key)" />
            <div class="ew-lore-item-body">
              <div class="ew-lore-item-top">
                <strong>{{ item.name }}</strong>
                <span v-if="item.constant" class="ew-pill">常驻</span>
                <span v-if="item.has_script" class="ew-pill is-warn">含脚本</span>
                <span v-if="!item.enabled" class="ew-pill">已停用</span>
                <span v-if="bootstrapExcludedReasons[item.entry_key] && !selectedLoreSet.has(item.entry_key)" class="ew-pill is-warn">
                  AI 排除：{{ bootstrapExcludedReasons[item.entry_key] }}
                </span>
                <span class="ew-lore-len">{{ item.char_count }} 字</span>
              </div>
              <p v-if="item.preview" class="ew-lore-preview">{{ item.preview }}</p>
            </div>
          </label>
        </div>
      </div>
      <div class="ew-row">
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy || bootstrapAiBusy" @click="emit('confirm-bootstrap')">
          {{ busy ? '建档中…' : '确认勾选并建立世界' }}
        </button>
        <button type="button" class="ew-btn ew-btn-ghost" :disabled="busy || bootstrapAiBusy" @click="emit('close-bootstrap-picker')">取消</button>
      </div>
    </section>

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
