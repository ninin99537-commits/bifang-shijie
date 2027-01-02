<script setup lang="ts">
import { computed, ref } from 'vue';
import type { BootstrapLoreCandidate, BootstrapLoreCatalog } from '@/storage/schema';

export type BootstrapPickerModel = {
  catalog: BootstrapLoreCatalog | null;
  selectedKeys: string[];
  excludedReasons: Record<string, string>;
  aiBusy: boolean;
  hasSavedSelection: boolean;
  templateInfo?: { charName: string; npcs: number; regions: number; changed: boolean } | null;
  batchChars: number;
  resumeInfo: { completed: number; total: number; error: string } | null;
  open(): void;
  close(): void;
  select(keys: string[]): void;
  setBatchChars(chars: number): void;
  filter(keys: string[]): void;
  confirm(): void;
  reuse(): void;
  resume(): void;
  discard(): void;
};

const props = defineProps<{ bootstrap: BootstrapPickerModel; busy: boolean; hasRevision: boolean }>();
const emit = defineEmits<{ (e: 'go-settings'): void }>();
const loreSearch = ref('');
const showDisabledLore = ref(false);
const showGlobalLore = ref(false);

const selectedLoreSet = computed(() => new Set(props.bootstrap.selectedKeys));
const disabledLoreCount = computed(
  () => (props.bootstrap.catalog?.entries ?? []).filter((e) => !e.enabled).length,
);
const globalLoreCount = computed(
  () => (props.bootstrap.catalog?.entries ?? []).filter((e) => e.source_kind === 'global').length,
);

const visibleLoreEntries = computed(() => {
  const entries = props.bootstrap.catalog?.entries ?? [];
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
  const entries = props.bootstrap.catalog?.entries ?? [];
  const picked = entries.filter((e) => selectedLoreSet.value.has(e.entry_key));
  const totalChars = picked.reduce((acc, e) => acc + e.char_count, 0);
  const budget = Math.max(10_000, props.bootstrap.batchChars || 60_000);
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
  const next = new Set(props.bootstrap.selectedKeys);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  props.bootstrap.select([...next]);
}

function toggleBookAll(items: BootstrapLoreCandidate[]): void {
  const allSelected = items.every((e) => selectedLoreSet.value.has(e.entry_key));
  const next = new Set(props.bootstrap.selectedKeys);
  for (const e of items) {
    if (allSelected) next.delete(e.entry_key);
    else next.add(e.entry_key);
  }
  props.bootstrap.select([...next]);
}

function selectAllVisibleLore(): void {
  const next = new Set(props.bootstrap.selectedKeys);
  for (const e of visibleLoreEntries.value) next.add(e.entry_key);
  props.bootstrap.select([...next]);
}

function resetDefaultLore(): void {
  const defaults = (props.bootstrap.catalog?.entries ?? [])
    .filter((e) => e.default_selected)
    .map((e) => e.entry_key);
  props.bootstrap.select(defaults);
}

function clearAllLore(): void {
  props.bootstrap.select([]);
}

function triggerAiFilter(): void {
  props.bootstrap.filter(visibleLoreEntries.value.map((e) => e.entry_key));
}
</script>

<template>
  <!-- 冷启动断点恢复 -->
  <section v-if="bootstrap.resumeInfo" class="ew-card ew-notice-card">
    <h2 class="ew-h">建档中断 · 已保留 {{ bootstrap.resumeInfo.completed }} / {{ bootstrap.resumeInfo.total }} 批</h2>
    <p class="ew-note">{{ bootstrap.resumeInfo.error }}</p>
    <div class="ew-row ew-form-block" style="margin-bottom:0">
      <button type="button" class="ew-btn ew-btn-primary" :disabled="busy || bootstrap.aiBusy" @click="bootstrap.resume()">
        继续剩余批次
      </button>
      <button type="button" class="ew-btn ew-btn-ghost" :disabled="busy || bootstrap.aiBusy" @click="bootstrap.discard()">
        放弃本次进度
      </button>
    </div>
  </section>

  <!-- 首次运行引导 -->
  <section v-if="!hasRevision && !bootstrap.catalog" class="ew-card ew-firstrun">
    <h2 class="ew-h">这个世界还没有被推演过</h2>
    <p class="ew-note">
      你可以先看看世界书，让助手筛掉文风和格式说明。确认后会按完整条目建档，原世界书保持不变。
    </p>
    <ol class="ew-steps">
      <li>在「设置」页填好主接口地址与模型名。</li>
      <li>点下方「读取世界书并建档」挑选设定建档，或点右上角「推演」直接开始。</li>
    </ol>
    <div class="ew-row">
      <button v-if="bootstrap.templateInfo" type="button" class="ew-btn ew-btn-primary" :disabled="busy || bootstrap.aiBusy" @click="bootstrap.reuse()">
        使用这张角色卡的初档（{{ bootstrap.templateInfo.npcs }}人·{{ bootstrap.templateInfo.regions }}地）
      </button>
      <button type="button" class="ew-btn" :class="{ 'ew-btn-primary': !bootstrap.templateInfo }" :disabled="busy || bootstrap.aiBusy" @click="bootstrap.open()">
        {{ busy ? '初始化中…' : (bootstrap.templateInfo ? '重新选择条目' : '读取世界书并建档') }}
      </button>
      <button type="button" class="ew-btn" @click="emit('go-settings')">去配置接口</button>
    </div>
  </section>

  <!-- 世界书冷启动预检清单 -->
  <section v-if="bootstrap.catalog" class="ew-card ew-lore-picker" aria-label="选择建档用的世界书条目">
    <div class="ew-slide-head">
      <h2 class="ew-slide-title">
        选择建档设定
        <span v-if="bootstrap.hasSavedSelection" class="ew-pill is-accent">已记住上次选择</span>
      </h2>
      <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy || bootstrap.aiBusy" @click="bootstrap.close()">
        收起
      </button>
    </div>
    <div v-if="bootstrap.templateInfo" class="ew-soft-box" style="margin-bottom:8px;">
      <p class="ew-note" style="margin:0 0 6px;">
        已找到「{{ bootstrap.templateInfo.charName }}」上次的初档（{{ bootstrap.templateInfo.npcs }} 个人物 · {{ bootstrap.templateInfo.regions }} 个地区）。
        {{ bootstrap.templateInfo.changed ? '设定或开场白有变动。若改动较大，建议重新建档。' : '与当前勾选的设定一致，可以直接使用。' }}
      </p>
      <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy || bootstrap.aiBusy" @click="bootstrap.reuse()">
        使用这张角色卡的初档（无需调用模型）
      </button>
    </div>
    <p class="ew-note">
      角色卡「{{ bootstrap.catalog.char_name || bootstrap.catalog.char_key }}」：设定 {{ bootstrap.catalog.description.length }} 字 ·
      已选 <b>{{ selectedLoreStats.selectedCount }}</b>/{{ selectedLoreStats.totalCount }} 条（共 {{ selectedLoreStats.totalChars }} 字，约 {{ selectedLoreStats.estBatches }} 批）
    </p>
    <div class="ew-row">
      <label for="ew-boot-budget" class="ew-muted">单批字数上限</label>
      <select
        id="ew-boot-budget"
        class="ew-select ew-narrow"
        :value="bootstrap.batchChars"
        :disabled="busy || bootstrap.aiBusy"
        @change="bootstrap.setBatchChars(Number(($event.target as HTMLSelectElement).value))"
      >
        <option :value="30000">3 万字 / 批</option>
        <option :value="60000">6 万字 / 批（默认）</option>
        <option :value="100000">10 万字 / 批</option>
        <option :value="150000">15 万字 / 批</option>
        <option :value="250000">25 万字 / 批</option>
      </select>
    </div>
    <div class="ew-lore-toolbar">
      <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy || bootstrap.aiBusy || visibleLoreEntries.length === 0" @click="triggerAiFilter">
        {{ bootstrap.aiBusy ? '正在筛选…' : '帮我筛选' }}
      </button>
      <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || bootstrap.aiBusy" @click="selectAllVisibleLore">全选可见</button>
      <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || bootstrap.aiBusy" @click="resetDefaultLore">恢复默认</button>
      <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy || bootstrap.aiBusy" @click="clearAllLore">全不选</button>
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
    <p v-if="groupedVisibleLore.length === 0" class="ew-empty">没有找到符合条件的条目。你也可以直接用角色卡建档。</p>
    <div v-else class="ew-lore-list">
      <div v-for="group in groupedVisibleLore" :key="group.bookName" class="ew-lore-group">
        <div class="ew-lore-group-head">
          <span class="ew-lore-book">{{ group.bookName }}</span>
          <span class="ew-pill">{{ sourceKindLabel(group.sourceKind) }}</span>
          <span class="ew-muted">{{ group.selectedCount }}/{{ group.items.length }}</span>
          <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" :disabled="busy || bootstrap.aiBusy" @click="toggleBookAll(group.items)">
            {{ group.allSelected ? '取消本组' : '全选本组' }}
          </button>
        </div>
        <label
          v-for="item in group.items"
          :key="item.entry_key"
          class="ew-lore-item"
          :class="{ 'is-unchecked': !selectedLoreSet.has(item.entry_key) }"
        >
          <input type="checkbox" :checked="selectedLoreSet.has(item.entry_key)" :disabled="busy || bootstrap.aiBusy" @change="toggleLoreEntry(item.entry_key)" />
          <div class="ew-lore-item-body">
            <div class="ew-lore-item-top">
              <strong>{{ item.name }}</strong>
              <span v-if="item.constant" class="ew-pill">常驻</span>
              <span v-if="item.has_script" class="ew-pill is-warn">含脚本</span>
              <span v-if="!item.enabled" class="ew-pill">已停用</span>
              <span v-if="bootstrap.excludedReasons[item.entry_key] && !selectedLoreSet.has(item.entry_key)" class="ew-pill is-warn">
                未选原因：{{ bootstrap.excludedReasons[item.entry_key] }}
              </span>
              <span class="ew-lore-len">{{ item.char_count }} 字</span>
            </div>
            <p v-if="item.preview" class="ew-lore-preview">{{ item.preview }}</p>
          </div>
        </label>
      </div>
    </div>
    <div class="ew-row">
      <button type="button" class="ew-btn ew-btn-primary" :disabled="busy || bootstrap.aiBusy" @click="bootstrap.confirm()">
        {{ busy ? '建档中…' : '确认勾选并建立世界' }}
      </button>
      <button type="button" class="ew-btn ew-btn-ghost" :disabled="busy || bootstrap.aiBusy" @click="bootstrap.close()">取消</button>
    </div>
  </section>
</template>
