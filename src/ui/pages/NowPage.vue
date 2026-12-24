<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  BootstrapLoreCandidate,
  BootstrapLoreCatalog,
  EntityRecord,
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
}>();

const emit = defineEmits<{
  (e: 'run-update'): void;
  (e: 'open-bootstrap-picker'): void;
  (e: 'close-bootstrap-picker'): void;
  (e: 'update-bootstrap-selection', keys: string[]): void;
  (e: 'ai-filter-bootstrap', targetKeys: string[]): void;
  (e: 'confirm-bootstrap'): void;
  (e: 'abort'): void;
  (e: 'fill-input', text: string): void;
  (e: 'clear-reach', entityId: string): void;
  (e: 'undo-entity', entityId: string): void;
  (e: 'remove-item', itemId: string): void;
  (e: 'remove-skill', skillId: string): void;
  (e: 'expand-scene', payload: { participantIds: string[]; location: string; premise: string }): void;
  (e: 'go-settings'): void;
}>();

const expandOpen = ref(false);
const selectedCast = ref<string[]>([]);
const sceneLoc = ref('');
const scenePremise = ref('');
const loreSearch = ref('');
const showDisabledLore = ref(false);
const showGlobalLore = ref(false);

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
  const estBatches = Math.max(1, Math.ceil(totalChars / 10_000));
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
  (props.revision?.snapshot.entities ?? []).filter((e) => e.kind === 'npc' && e.status === 'active'),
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
  (props.revision?.snapshot.entities ?? []).filter(
    (e) => e.kind === 'npc' && e.state.changed_fields.length > 0,
  ),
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
          v-if="theaterEnabled && activeNpcs.length >= 2"
          type="button"
          class="ew-btn ew-btn-ghost"
          :aria-expanded="expandOpen"
          :disabled="busy"
          @click="expandOpen = !expandOpen"
        >
          展开这一幕
        </button>
        <button v-if="busy" type="button" class="ew-btn ew-btn-danger" @click="emit('abort')">
          中断
        </button>
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy" @click="emit('run-update')">
          {{ busy ? '推演中…' : '立即推演本楼' }}
        </button>
      </div>
    </header>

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
            {{ selectedLoreStats.totalChars }} 字，预计 {{ selectedLoreStats.estBatches }} 批无截断建档；仅在插件内部生效，不改动酒馆原世界书）
          </p>
        </div>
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

    <section v-if="continuationPoints.length > 0" class="ew-card">
      <h2 class="ew-h">待接续<span class="ew-count">{{ continuationPoints.length }}</span></h2>
      <ul class="ew-list">
        <li v-for="(pt, idx) in continuationPoints" :key="idx">{{ pt }}</li>
      </ul>
    </section>

    <section v-if="hasProtagonistSection" class="ew-card">
      <h2 class="ew-h">主角近况与随身</h2>
      <dl
        v-if="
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
              @click="emit('remove-item', it.item_id)"
            >
              移除
            </button>
          </div>
          <p v-if="it.brief">{{ it.brief }}</p>
          <p v-if="it.detail" class="ew-note">{{ it.detail }}</p>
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
              @click="emit('fill-input', npc.state.proactive_reach.message)"
            >
              回复写进输入框
            </button>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              :disabled="busy"
              @click="emit('clear-reach', npc.entity_id)"
            >
              清除
            </button>
          </div>
          <p class="ew-letter-body">“{{ npc.state.proactive_reach.message }}”</p>
        </article>
      </div>
    </section>

    <section v-if="!immersive && changedNpcs.length > 0" class="ew-card">
      <h2 class="ew-h">本轮人物变动</h2>
      <div v-for="npc in changedNpcs" :key="npc.entity_id" class="ew-change">
        <div>
          <strong>{{ npc.name }}</strong>
          <span class="ew-muted">　{{ changedText(npc.state.changed_fields) }}</span>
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
          theaterEnabled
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
