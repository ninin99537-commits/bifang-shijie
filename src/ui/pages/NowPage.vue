<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  BootstrapLoreCandidate,
  BootstrapLoreCatalog,
  EntityRecord,
  KeyItemRecord,
  ProtagonistSkill,
  ProtagonistState,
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
  busy: boolean;
  theaterEnabled: boolean;
  skillsEnabled: boolean;
  bootstrapCatalog: BootstrapLoreCatalog | null;
  bootstrapSelectedKeys: string[];
  bootstrapExcludedReasons: Record<string, string>;
  bootstrapAiBusy: boolean;
  bootstrapHasSavedSelection: boolean;
  bootstrapBatchChars: number;
  bootstrapResumeInfo: { completed: number; total: number; error: string } | null;
  unprocessedAiFloors: number[];
}>();

const emit = defineEmits<{
  (e: 'run-update'): void;
  (e: 'open-bootstrap-picker'): void;
  (e: 'close-bootstrap-picker'): void;
  (e: 'update-bootstrap-selection', keys: string[]): void;
  (e: 'update-bootstrap-batch-chars', chars: number): void;
  (e: 'ai-filter-bootstrap', targetKeys: string[]): void;
  (e: 'confirm-bootstrap'): void;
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
  (e: 'expand-scene', payload: { participantIds: string[]; location: string; premise: string; commitMemories?: boolean }): void;
  (e: 'go-settings'): void;
}>();

const expandOpen = ref(false);
const selectedCast = ref<string[]>([]);
const sceneLoc = ref('');
const scenePremise = ref('');
const sceneCommitMemories = ref(true);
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
const protoDraft = ref<ProtagonistState>({ identity: '', outfit: '', status: '', resources: '' });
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

function openProtoEdit(): void {
  const p = protagonist.value;
  protoDraft.value = {
    identity: p?.identity ?? '',
    outfit: p?.outfit ?? '',
    status: p?.status ?? '',
    resources: p?.resources ?? '',
  };
  editingProto.value = true;
}

function saveProtoEdit(): void {
  emit('update-protagonist', { ...protoDraft.value });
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
  const quantity = Number.isFinite(rawQty) && rawQty >= 1 ? Math.round(rawQty) : 1;
  emit('upsert-item', { ...itemDraft.value, quantity });
  editingItemId.value = null;
}

function openSkillEdit(sk?: ProtagonistSkill): void {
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

function replyToReach(
  npc: EntityRecord & { state: { proactive_reach: NonNullable<EntityRecord['state']['proactive_reach']> } },
): void {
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
    if (!showDisabledLore.value && !e.enabled && !selectedLoreSet.value.has(e.entry_key)) {
      return false;
    }
    if (!showGlobalLore.value && e.source_kind === 'global' && !selectedLoreSet.value.has(e.entry_key)) {
      return false;
    }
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
    { bookName: string; sourceKind: BootstrapLoreCandidate['source_kind']; items: BootstrapLoreCandidate[] }
  >();
  for (const item of visibleLoreEntries.value) {
    const g = groups.get(item.book_name);
    if (g) g.items.push(item);
    else groups.set(item.book_name, { bookName: item.book_name, sourceKind: item.source_kind, items: [item] });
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
  const estBatches = Math.max(1, batches);
  return {
    selectedCount: picked.length,
    totalCount: entries.length,
    totalChars,
    estBatches,
  };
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
  const targetKeys = visibleLoreEntries.value.map((e) => e.entry_key);
  emit('ai-filter-bootstrap', targetKeys);
}

const highlights = computed(() => props.revision?.snapshot.last_round_highlights ?? []);
const continuationPoints = computed(() => props.revision?.snapshot.continuation_points ?? []);
const protagonist = computed(() => props.revision?.snapshot.protagonist ?? null);
const protagonistItems = computed(() => props.revision?.snapshot.items ?? []);
const protagonistSkills = computed(() =>
  props.skillsEnabled ? (props.revision?.snapshot.skills ?? []) : [],
);
const hasProtagonistSection = computed(
  () =>
    Boolean(
      protagonist.value &&
        (protagonist.value.identity ||
          protagonist.value.outfit ||
          protagonist.value.status ||
          protagonist.value.resources),
    ) ||
    protagonistItems.value.length > 0 ||
    protagonistSkills.value.length > 0,
);
const activeNpcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter(
    (e) =>
      e.kind === 'npc' &&
      e.status === 'active' &&
      (!props.immersive || e.visibility !== 'secret'),
  ),
);

watch(
  () => props.revision?.chat_id,
  () => {
    editingProto.value = false;
    editingCont.value = false;
    editingItemId.value = null;
    editingSkillId.value = null;
    catchupOpen.value = false;
    expandOpen.value = false;
  },
);

watch(
  () => [props.revision?.chat_id, activeNpcs.value.map((e) => e.entity_id).join(',')],
  () => {
    const valid = new Set(activeNpcs.value.map((e) => e.entity_id));
    selectedCast.value = selectedCast.value.filter((id) => valid.has(id));
  },
);

const proactiveList = computed(() =>
  activeNpcs.value.filter(
    (e): e is EntityRecord & { state: { proactive_reach: NonNullable<EntityRecord['state']['proactive_reach']> } } =>
      Boolean(e.state.proactive_reach),
  ),
);

const changedNpcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter((e) => {
    if (e.kind !== 'npc' || e.state.changed_fields.length === 0) return false;
    if (props.immersive) {
      if (e.visibility === 'secret') return false;
      return e.state.changed_fields.some((f) => f !== 'secret_scheme');
    }
    return true;
  }),
);

const visibleScenes = computed(() =>
  props.immersive ? props.scenes.filter((s) => s.visibility === 'public') : props.scenes,
);

const storyLine = computed(() => {
  const rev = props.revision;
  if (!rev) return '尚未运行幕后推演';
  const time = rev.story_time || '时刻未记';
  const swipe = rev.swipe_id > 0 ? ` · 重 roll ${rev.swipe_id}` : '';
  return `${time}　第 ${rev.floor} 楼${swipe}`;
});

function changedText(fields: string[]): string {
  return fields.map(stateFieldLabel).join('、');
}

function toggleCast(id: string): void {
  if (selectedCast.value.includes(id)) {
    selectedCast.value = selectedCast.value.filter((x) => x !== id);
  } else if (selectedCast.value.length < 3) {
    selectedCast.value = [...selectedCast.value, id];
  }
}

function submitExpand(): void {
  if (selectedCast.value.length < 2) return;
  emit('expand-scene', {
    participantIds: [...selectedCast.value],
    location: sceneLoc.value.trim() || '静处',
    premise: scenePremise.value.trim() || '私下聊起近况',
    commitMemories: sceneCommitMemories.value,
  });
  expandOpen.value = false;
  selectedCast.value = [];
  sceneLoc.value = '';
  scenePremise.value = '';
}
</script>

<template>
  <div class="ew-page">
    <header class="ew-head">
      <div>
        <h1>此刻</h1>
        <p class="ew-sub">{{ storyLine }}</p>
      </div>
      <div class="ew-row">
        <button
          v-if="unprocessedAiFloors.length > 1"
          type="button"
          class="ew-btn ew-btn-ghost"
          :aria-expanded="catchupOpen"
          :disabled="busy || bootstrapAiBusy"
          @click="catchupOpen = !catchupOpen"
        >
          补录历史（{{ unprocessedAiFloors.length }}楼）
        </button>
        <button
          v-if="theaterEnabled && activeNpcs.length >= 2"
          type="button"
          class="ew-btn ew-btn-ghost"
          :aria-expanded="expandOpen"
          :disabled="busy"
          @click="expandOpen = !expandOpen"
        >
          展开这一幕
        </button>
        <button v-if="busy || bootstrapAiBusy" type="button" class="ew-btn ew-btn-danger" @click="emit('abort')">
          中断
        </button>
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy || bootstrapAiBusy" @click="emit('run-update')">
          {{ busy ? '推演中…' : '立即推演本楼' }}
        </button>
      </div>
    </header>

    <section v-if="bootstrapResumeInfo" class="ew-card ew-notice-card">
      <div class="ew-head-row">
        <h2 class="ew-h">
          冷启动中断 · 已保留 {{ bootstrapResumeInfo.completed }} / {{ bootstrapResumeInfo.total }} 批
        </h2>
      </div>
      <p class="ew-note">{{ bootstrapResumeInfo.error }}</p>
      <div class="ew-row">
        <button
          type="button"
          class="ew-btn ew-btn-primary"
          :disabled="busy || bootstrapAiBusy"
          @click="emit('resume-bootstrap')"
        >
          继续剩余批次
        </button>
        <button
          type="button"
          class="ew-btn ew-btn-ghost"
          :disabled="busy || bootstrapAiBusy"
          @click="emit('discard-bootstrap-resume')"
        >
          放弃断点
        </button>
      </div>
    </section>

    <section v-if="catchupOpen && unprocessedAiFloors.length > 0" class="ew-card" aria-label="批量补录历史楼层">
      <h2 class="ew-h">批量补录历史楼层</h2>
      <p class="ew-note">
        检测到 {{ unprocessedAiFloors.length }} 条尚未推演的历史 AI 回复（第 {{ unprocessedAiFloors[0] }} 楼至第
        {{ unprocessedAiFloors[unprocessedAiFloors.length - 1] }} 楼）。可逐楼或按每批多楼合并追平，随时可点「中断」保留已完成进度。
      </p>
      <div class="ew-fields ew-form-block">
        <div class="ew-field">
          <label for="ew-catchup-start">起始楼层</label>
          <select id="ew-catchup-start" v-model.number="catchupStartFloor" class="ew-select">
            <option v-for="fl in unprocessedAiFloors" :key="fl" :value="fl">第 {{ fl }} 楼起</option>
          </select>
        </div>
        <div class="ew-field">
          <label for="ew-catchup-batch">每批合并 AI 楼数</label>
          <select id="ew-catchup-batch" v-model.number="catchupBatchSize" class="ew-select">
            <option :value="1">逐楼精细补录（每批 1 楼）</option>
            <option :value="2">每批 2 楼合并</option>
            <option :value="3">每批 3 楼合并</option>
            <option :value="5">每批 5 楼合并（省流快速）</option>
          </select>
        </div>
      </div>
      <div class="ew-row">
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy" @click="submitCatchup">
          开始补录
        </button>
        <button type="button" class="ew-btn ew-btn-ghost" @click="catchupOpen = false">取消</button>
      </div>
    </section>

    <section v-if="!revision && !bootstrapCatalog" class="ew-card ew-firstrun">
      <h2 class="ew-h">这个世界还没有被推演过</h2>
      <p class="ew-note">
        首次初始化前可先预览全部世界书条目，支持调用 AI 一键剔除文风、格式、MVU 变量脚本等无关条目，由你确认后再无截断建档（按角色卡记忆，绝不修改酒馆原世界书）。
      </p>
      <ol class="ew-steps">
        <li>在「轨迹与设置」里填好主接口地址与模型名。</li>
        <li>点下方「读取世界书初始化世界」挑选设定条目并建档，或直接点「立即推演本楼」自动筛选建档。</li>
      </ol>
      <div class="ew-row">
        <button
          type="button"
          class="ew-btn ew-btn-primary"
          :disabled="busy || bootstrapAiBusy"
          @click="emit('open-bootstrap-picker')"
        >
          {{ busy ? '初始化中…' : '读取世界书初始化世界' }}
        </button>
        <button type="button" class="ew-btn" @click="emit('go-settings')">去配置接口</button>
      </div>
    </section>

    <section v-if="bootstrapCatalog" class="ew-card ew-lore-picker" aria-label="世界冷启动条目预检清单">
      <div>
        <div>
          <h2 class="ew-h">
            世界冷启动 · 设定条目预检
            <span v-if="bootstrapHasSavedSelection" class="ew-pill is-accent">已加载本卡记忆</span>
          </h2>
          <p class="ew-note">
            角色卡「{{ bootstrapCatalog.char_name || bootstrapCatalog.char_key }}」：设定
            {{ bootstrapCatalog.description.length }} 字 · 场景 {{ bootstrapCatalog.scenario.length }} 字 ·
            开场白 {{ bootstrapCatalog.opening_text.length }} 字
          </p>
          <p class="ew-note">
            世界书已选 <strong>{{ selectedLoreStats.selectedCount }}</strong> / {{ selectedLoreStats.totalCount }} 条（共
            {{ selectedLoreStats.totalChars }} 字，按单批 {{ Math.round(bootstrapBatchChars / 1000) }}k 字预计
            {{ selectedLoreStats.estBatches }} 批，绝不截断任何单条；仅在插件内部生效，不改动酒馆原世界书）
          </p>
        </div>
      </div>

      <div class="ew-row ew-lore-budget">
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
          <option :value="250000">25 万字 / 批（几乎单批扫完）</option>
        </select>
      </div>

      <div class="ew-lore-toolbar">
        <button
          type="button"
          class="ew-btn ew-btn-primary"
          :disabled="busy || bootstrapAiBusy || visibleLoreEntries.length === 0"
          @click="triggerAiFilter"
        >
          {{ bootstrapAiBusy ? 'AI 筛选中…' : 'AI 智能剔除杂音' }}
        </button>
        <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || bootstrapAiBusy" @click="selectAllVisibleLore">
          全选可见
        </button>
        <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || bootstrapAiBusy" @click="resetDefaultLore">
          恢复默认
        </button>
        <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy || bootstrapAiBusy" @click="clearAllLore">
          全不选
        </button>
        <input
          v-model="loreSearch"
          type="search"
          class="ew-input ew-lore-search"
          placeholder="搜索条目名 / 关键词 / 书名…"
          aria-label="搜索世界书条目"
        />
      </div>

      <div class="ew-lore-toggles">
        <label v-if="disabledLoreCount > 0" class="ew-check-inline">
          <input v-model="showDisabledLore" type="checkbox" />
          <span>显示酒馆已停用条目（{{ disabledLoreCount }}）</span>
        </label>
        <label v-if="globalLoreCount > 0" class="ew-check-inline">
          <input v-model="showGlobalLore" type="checkbox" />
          <span>显示全局启用世界书（{{ globalLoreCount }}，通常为文风/常识）</span>
        </label>
      </div>

      <p v-if="groupedVisibleLore.length === 0" class="ew-empty">
        当前条件下无可显示的世界书条目（仍可直接基于角色卡设定与开场白建档）。
      </p>

      <div v-else class="ew-lore-list">
        <div v-for="group in groupedVisibleLore" :key="group.bookName" class="ew-lore-group">
          <div class="ew-lore-group-head">
            <span class="ew-lore-book">{{ group.bookName }}</span>
            <span class="ew-pill">{{ sourceKindLabel(group.sourceKind) }}</span>
            <span class="ew-muted">
              {{ group.items.filter((e) => selectedLoreSet.has(e.entry_key)).length }} / {{ group.items.length }}
            </span>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              :disabled="busy || bootstrapAiBusy"
              @click="toggleBookAll(group.items)"
            >
              {{ group.items.every((e) => selectedLoreSet.has(e.entry_key)) ? '取消本组' : '全选本组' }}
            </button>
          </div>
          <label
            v-for="item in group.items"
            :key="item.entry_key"
            class="ew-lore-item"
            :class="{ 'is-unchecked': !selectedLoreSet.has(item.entry_key) }"
          >
            <input
              type="checkbox"
              :checked="selectedLoreSet.has(item.entry_key)"
              :disabled="busy || bootstrapAiBusy"
              @change="toggleLoreEntry(item.entry_key)"
            />
            <div class="ew-lore-item-body">
              <div class="ew-lore-item-top">
                <strong class="ew-lore-name">{{ item.name }}</strong>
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

      <div class="ew-row ew-lore-foot">
        <button
          type="button"
          class="ew-btn ew-btn-primary"
          :disabled="busy || bootstrapAiBusy"
          @click="emit('confirm-bootstrap')"
        >
          {{ busy ? '建档中…' : '确认勾选并建立世界' }}
        </button>
        <button
          type="button"
          class="ew-btn ew-btn-ghost"
          :disabled="busy || bootstrapAiBusy"
          @click="emit('close-bootstrap-picker')"
        >
          取消
        </button>
      </div>
    </section>

    <section v-if="theaterEnabled && expandOpen" class="ew-card" aria-label="按需触发隔离幕间小剧场">
      <h2 class="ew-h">按需触发 · 隔离幕间小剧场</h2>
      <p class="ew-note">选 2 到 3 位在场人物，指定地点与缘由，实演一场镜头之外的对手戏。</p>
      <div class="ew-row ew-cast" role="group" aria-label="出场人物">
        <button
          v-for="npc in activeNpcs"
          :key="npc.entity_id"
          type="button"
          class="ew-btn ew-chip"
          :aria-pressed="selectedCast.includes(npc.entity_id)"
          @click="toggleCast(npc.entity_id)"
        >
          {{ npc.name }}
        </button>
      </div>
      <div class="ew-fields ew-form-block">
        <div class="ew-field">
          <label for="ew-scene-loc">地点</label>
          <input
            id="ew-scene-loc"
            v-model="sceneLoc"
            class="ew-input"
            name="scene-location"
            autocomplete="off"
            placeholder="医馆后院"
          />
        </div>
        <div class="ew-field">
          <label for="ew-scene-premise">缘由</label>
          <input
            id="ew-scene-premise"
            v-model="scenePremise"
            class="ew-input"
            name="scene-premise"
            autocomplete="off"
            placeholder="对质旧账"
          />
        </div>
      </div>
      <div class="ew-row">
        <label class="ew-check-inline">
          <input v-model="sceneCommitMemories" type="checkbox" />
          <span>将本幕主观印象沉淀给参演角色</span>
        </label>
        <span class="ew-spacer"></span>
        <button
          type="button"
          class="ew-btn ew-btn-primary"
          :disabled="busy || selectedCast.length < 2"
          @click="submitExpand"
        >
          开始实演
        </button>
        <button type="button" class="ew-btn ew-btn-ghost" @click="expandOpen = false">取消</button>
      </div>
    </section>

    <section v-if="highlights.length > 0" class="ew-focus">
      <p class="ew-lead">{{ highlights[0] }}</p>
      <ul v-if="highlights.length > 1" class="ew-list">
        <li v-for="(h, i) in highlights.slice(1)" :key="i">{{ h }}</li>
      </ul>
    </section>

    <section v-if="revision && (continuationPoints.length > 0 || editingCont)" class="ew-card">
      <div class="ew-head-row">
        <h2 class="ew-h">待接续<span class="ew-count">{{ continuationPoints.length }}</span></h2>
        <button
          type="button"
          class="ew-btn ew-btn-sm ew-btn-ghost"
          :disabled="busy"
          @click="editingCont ? (editingCont = false) : openContEdit()"
        >
          {{ editingCont ? '取消' : '编辑' }}
        </button>
      </div>
      <div v-if="editingCont" class="ew-form-block">
        <textarea
          v-model="contDraftText"
          class="ew-textarea"
          rows="3"
          placeholder="每行一条未回应的话茬或待接动作，清空保存即全部清除"
          aria-label="编辑待接续条目"
        />
        <div class="ew-row">
          <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveContEdit">
            保存
          </button>
        </div>
      </div>
      <ul v-else class="ew-list">
        <li v-for="(pt, idx) in continuationPoints" :key="idx">{{ pt }}</li>
      </ul>
    </section>

    <section v-if="revision" class="ew-card">
      <div class="ew-head-row">
        <h2 class="ew-h">主角近况与随身</h2>
        <div class="ew-row">
          <button
            type="button"
            class="ew-btn ew-btn-sm ew-btn-ghost"
            :disabled="busy"
            @click="editingProto ? (editingProto = false) : openProtoEdit()"
          >
            {{ editingProto ? '取消' : '改近况' }}
          </button>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy" @click="openItemEdit()">
            + 物品
          </button>
          <button
            v-if="skillsEnabled"
            type="button"
            class="ew-btn ew-btn-sm ew-btn-ghost"
            :disabled="busy"
            @click="openSkillEdit()"
          >
            + 技能
          </button>
        </div>
      </div>

      <div v-if="editingProto" class="ew-form-block">
        <div class="ew-fields">
          <div class="ew-field">
            <label>当前身份</label>
            <input v-model="protoDraft.identity" class="ew-input" placeholder="如：游历账房" />
          </div>
          <div class="ew-field">
            <label>衣着</label>
            <input v-model="protoDraft.outfit" class="ew-input" placeholder="如：湿透的青布长衫" />
          </div>
          <div class="ew-field">
            <label>身体/状态</label>
            <input v-model="protoDraft.status" class="ew-input" placeholder="留空表示正常" />
          </div>
          <div class="ew-field">
            <label>随身资源</label>
            <input v-model="protoDraft.resources" class="ew-input" placeholder="如：碎银三两" />
          </div>
        </div>
        <div class="ew-row">
          <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveProtoEdit">
            保存主角近况
          </button>
        </div>
      </div>

      <dl
        v-else-if="
          protagonist &&
          (protagonist.identity || protagonist.outfit || protagonist.status || protagonist.resources)
        "
        class="ew-kv"
      >
        <template v-if="protagonist.identity">
          <dt>身份</dt>
          <dd>{{ protagonist.identity }}</dd>
        </template>
        <template v-if="protagonist.outfit">
          <dt>衣着</dt>
          <dd>{{ protagonist.outfit }}</dd>
        </template>
        <template v-if="protagonist.status">
          <dt>状态</dt>
          <dd>
            {{ protagonist.status }}
            <span v-if="protagonist.status_until_label" class="ew-muted">
              （预计 {{ protagonist.status_until_label }} 恢复）
            </span>
          </dd>
        </template>
        <template v-if="protagonist.resources">
          <dt>资源</dt>
          <dd>{{ protagonist.resources }}</dd>
        </template>
      </dl>

      <div v-if="editingItemId" class="ew-form-block ew-edit-box">
        <h3 class="ew-block-title">{{ editingItemId === '__new__' ? '新增重要物品' : '编辑重要物品' }}</h3>
        <div class="ew-fields">
          <div class="ew-field">
            <label>物品名</label>
            <input v-model="itemDraft.name" class="ew-input" placeholder="如：青铜钥匙" />
          </div>
          <div class="ew-field">
            <label>归属</label>
            <input v-model="itemDraft.owner" class="ew-input" placeholder="主角" />
          </div>
          <div class="ew-field">
            <label>存放处</label>
            <input v-model="itemDraft.location" class="ew-input" placeholder="随身/行囊" />
          </div>
          <div class="ew-field">
            <label>状态</label>
            <input v-model="itemDraft.status" class="ew-input" placeholder="如：已装备/破损" />
          </div>
          <div class="ew-field">
            <label>数量</label>
            <input v-model.number="itemDraft.quantity" type="number" min="0" class="ew-input" />
          </div>
        </div>
        <div class="ew-fields">
          <div class="ew-field">
            <label>一句话简介（入蓝灯）</label>
            <input v-model="itemDraft.brief" class="ew-input" />
          </div>
          <div class="ew-field">
            <label>详情（选填，入绿灯）</label>
            <input v-model="itemDraft.detail" class="ew-input" />
          </div>
        </div>
        <div class="ew-row">
          <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveItemEdit">
            保存物品
          </button>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingItemId = null">取消</button>
        </div>
      </div>

      <div v-if="protagonistItems.length > 0" class="ew-block">
        <h3 class="ew-block-title">重要物品<span class="ew-count">{{ protagonistItems.length }}</span></h3>
        <div v-for="it in protagonistItems" :key="it.item_id" class="ew-entry">
          <div class="ew-row">
            <strong>{{ it.name }}<template v-if="it.quantity !== undefined && it.quantity !== 1">×{{ it.quantity }}</template></strong>
            <span v-if="it.owner" class="ew-pill">属：{{ it.owner }}</span>
            <span v-if="it.location" class="ew-pill">{{ it.location }}</span>
            <span v-if="it.status" class="ew-pill is-accent">{{ it.status }}</span>
            <span class="ew-spacer"></span>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              :disabled="busy"
              @click="openItemEdit(it)"
            >
              编辑
            </button>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              :disabled="busy"
              @click="emit('remove-item', it.item_id)"
            >
              移除
            </button>
          </div>
          <p v-if="it.brief">{{ it.brief }}</p>
          <p v-if="it.detail" class="ew-note">{{ it.detail }}</p>
        </div>
      </div>

      <div v-if="skillsEnabled && editingSkillId" class="ew-form-block ew-edit-box">
        <h3 class="ew-block-title">{{ editingSkillId === '__new__' ? '新增主角技能' : '编辑主角技能' }}</h3>
        <div class="ew-fields">
          <div class="ew-field">
            <label>技能名</label>
            <input v-model="skillDraft.name" class="ew-input" />
          </div>
          <div class="ew-field">
            <label>类别</label>
            <input v-model="skillDraft.kind" class="ew-input" placeholder="主动/被动" />
          </div>
          <div class="ew-field">
            <label>阶段/等级</label>
            <input v-model="skillDraft.level" class="ew-input" />
          </div>
        </div>
        <div class="ew-fields">
          <div class="ew-field">
            <label>简介（入蓝灯）</label>
            <input v-model="skillDraft.brief" class="ew-input" />
          </div>
          <div class="ew-field">
            <label>详细效果（选填，入绿灯）</label>
            <input v-model="skillDraft.effect" class="ew-input" />
          </div>
        </div>
        <div class="ew-row">
          <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="saveSkillEdit">
            保存技能
          </button>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="editingSkillId = null">取消</button>
        </div>
      </div>

      <div v-if="protagonistSkills.length > 0" class="ew-block">
        <h3 class="ew-block-title">主角技能<span class="ew-count">{{ protagonistSkills.length }}</span></h3>
        <div v-for="sk in protagonistSkills" :key="sk.skill_id" class="ew-entry">
          <div class="ew-row">
            <strong>{{ sk.name }}</strong>
            <span v-if="sk.kind" class="ew-pill">{{ sk.kind }}</span>
            <span v-if="sk.level" class="ew-pill is-accent">{{ sk.level }}</span>
            <span class="ew-spacer"></span>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              :disabled="busy"
              @click="openSkillEdit(sk)"
            >
              编辑
            </button>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              :disabled="busy"
              @click="emit('remove-skill', sk.skill_id)"
            >
              移除
            </button>
          </div>
          <p v-if="sk.brief">{{ sk.brief }}</p>
          <p v-if="sk.effect" class="ew-note">{{ sk.effect }}</p>
        </div>
      </div>
    </section>

    <section v-if="proactiveList.length > 0" class="ew-card">
      <h2 class="ew-h">彼方来信<span class="ew-count">{{ proactiveList.length }}</span></h2>
      <div class="ew-stack">
        <article v-for="npc in proactiveList" :key="npc.entity_id" class="ew-letter">
          <div class="ew-letter-head">
            <strong>{{ npc.name }}</strong>
            <span class="ew-pill">{{ npc.state.proactive_reach.medium }}</span>
            <span
              v-if="npc.state.proactive_reach.stage === REACH_ESCALATED"
              class="ew-pill is-warn"
            >
              {{ REACH_STAGE_LABEL[npc.state.proactive_reach.stage] }}
            </span>
            <span class="ew-spacer"></span>
            <button
              type="button"
              class="ew-btn ew-btn-sm"
              @click="replyToReach(npc)"
            >
              写回信进输入框
            </button>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              :disabled="busy"
              @click="emit('clear-reach', npc.entity_id)"
            >
              已阅清除
            </button>
          </div>
          <p class="ew-letter-body">“{{ npc.state.proactive_reach.message }}”</p>
        </article>
      </div>
    </section>

    <section v-if="changedNpcs.length > 0" class="ew-card">
      <h2 class="ew-h">本轮人物变动</h2>
      <div v-for="npc in changedNpcs" :key="npc.entity_id" class="ew-change">
        <div>
          <strong>{{ npc.name }}</strong>
          <span class="ew-muted">
            　{{
              changedText(
                immersive
                  ? npc.state.changed_fields.filter((f) => f !== 'secret_scheme')
                  : npc.state.changed_fields,
              ) || '状态变动'
            }}
          </span>
        </div>
        <button
          type="button"
          class="ew-btn ew-btn-sm"
          :disabled="busy"
          @click="emit('undo-entity', npc.entity_id)"
        >
          撤销此人
        </button>
      </div>
    </section>

    <section class="ew-card">
      <h2 class="ew-h">{{ theaterEnabled ? '幕后纪要与小剧场' : '幕后纪要' }}</h2>
      <p v-if="visibleScenes.length === 0" class="ew-empty">
        {{
          immersive && scenes.length > 0
            ? '沉浸见闻下已隐藏幕后完整台账（防剧透），镜头外的变化将通过「彼方来信」与「世界」自然渗入；切至顶栏「上帝视角」可查阅全部幕后纪要。'
            : theaterEnabled
              ? '暂无幕后纪要。完成一轮推演或点「展开这一幕」后，这里会记录镜头之外发生了什么。'
              : '暂无幕后纪要。完成一轮推演后，这里会简明记录镜头之外发生了什么。'
        }}
      </p>
      <div v-else class="ew-stack">
        <article v-for="sc in visibleScenes" :key="sc.scene_id" class="ew-scene">
          <div class="ew-scene-head">
            <h3>{{ sc.title }}</h3>
            <span class="ew-pill" :class="sc.kind !== 'round_note' ? 'is-accent' : ''">
              {{ SCENE_KIND_LABEL[sc.kind] }}
            </span>
          </div>
          <div v-if="sc.turns && sc.turns.length > 0" class="ew-turns">
            <div v-for="(turn, idx) in sc.turns" :key="idx" class="ew-turn">
              <div class="ew-turn-name">{{ turn.speaker_name }}</div>
              <p>{{ turn.text }}</p>
              <p v-if="!immersive && turn.private_reflection" class="ew-voice">
                内心：{{ turn.private_reflection }}
              </p>
            </div>
          </div>
          <p v-else class="ew-prose">{{ sc.narrative_markdown }}</p>
        </article>
      </div>
    </section>
  </div>
</template>
