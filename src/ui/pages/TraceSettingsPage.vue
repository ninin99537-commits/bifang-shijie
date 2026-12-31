<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { DEFAULT_DECISIONS_MIN_SCORE, DEFAULT_LLM_RERANK_TIMEOUT_MS, EXTRA_RECALL_LIMIT } from '@/storage/schema';
import type {
  AutonomyMode,
  ChatMeta,
  ChatSwitches,
  GlobalSettings,
  InjectionPosition,
  InjectionRole,
  LlmConfig,
  MemoryRuntimeConfig,
  RevisionHeader,
  RomanceTargetGender,
  RunTrace,
  WorldbookTarget,
} from '@/storage/schema';
import type { MainAiRecallSnapshot } from '@/storage/events';
import type { WorldbookEntrySpec } from '@/projection/worldbook';
import {
  AUTONOMY_LABEL,
  INJECTION_POSITION_LABEL,
  INJECTION_POSITION_OPTIONS,
  INJECTION_ROLE_LABEL,
  INJECTION_ROLE_OPTIONS,
  memoryKindLabel,
  MEMORY_SOURCE_LABEL,
  recallCounts,
  MEMORY_MODE_LABEL,
  ROMANCE_TARGET_GENDER_LABEL,
  ROMANCE_TARGET_GENDER_OPTIONS,
  STAGE2_STATUS_LABEL,
  WORLDBOOK_TARGET_LABEL,
  toolLabel,
} from '../labels';

const props = defineProps<{
  chat: ChatMeta | null;
  revisions: RevisionHeader[];
  traces: RunTrace[];
  immersive: boolean;
  globalSettings: GlobalSettings;
  pluginEnabled: boolean;
  llmConfig: LlmConfig;
  backstageLlmConfig?: LlmConfig;
  memoryConfig: MemoryRuntimeConfig;
  worldbookPreview: WorldbookEntrySpec[];
  lastRecall: MainAiRecallSnapshot | null;
  recallRefreshing: boolean;
  lastSkip: { time: number; floor?: number; reason: string } | null;
  modelCandidates: string[];
  backstageModelCandidates: string[];
  fetchingModels: boolean;
  fetchingBackstageModels: boolean;
  syncStatusText: string;
  syncConflict: { local_head: string | null; remote_head: string | null } | null;
  remoteUpdateAvailable: boolean;
  busy: boolean;
}>();

const emit = defineEmits<{
  (e: 'toggle-enabled', enabled: boolean): void;
  (e: 'save-injection-placement', cfg: { position: InjectionPosition; depth: number; role: InjectionRole }): void;
  (e: 'save-bootstrap-batch-chars', chars: number): void;
  (e: 'toggle-hide-orb', hide: boolean): void;
  (e: 'reset-orb-pos'): void;
  (e: 'export-settings', includeKeys: boolean): void;
  (e: 'import-settings', file: File): void;
  (e: 'refresh-recall'): void;
  (e: 'save-llm', cfg: LlmConfig): void;
  (e: 'save-backstage-llm', cfg: LlmConfig | null): void;
  (e: 'save-memory-cfg', cfg: MemoryRuntimeConfig): void;
  (e: 'save-worldbook-target', target: WorldbookTarget): void;
  (e: 'save-preset', name: string, cfg: LlmConfig): void;
  (e: 'load-preset', name: string): void;
  (e: 'delete-preset', name: string): void;
  (e: 'fetch-models', cfg: LlmConfig): void;
  (e: 'fetch-backstage-models', cfg: LlmConfig): void;
  (e: 'save-switches', patch: Partial<ChatSwitches>): void;
  (e: 'save-default-switches', switches: ChatSwitches): void;
  (e: 'checkout-rev', revId: string): void;
  (e: 'gc-orphans'): void;
  (e: 'export-chat'): void;
  (e: 'import-chat', file: File): void;
  (e: 'clear-chat'): void;
  (e: 'clear-traces'): void;
  (e: 'copy-report'): void;
  (e: 'sync-pull', force?: boolean): void;
  (e: 'sync-push', force?: boolean): void;
  (e: 'toggle-auto-sync', enabled: boolean): void;
  (e: 'test-llm', cfg: LlmConfig): void;
}>();

const AREAS = [
  { id: 'api', label: '接口' },
  { id: 'rules', label: '规则' },
  { id: 'snapshots', label: '快照' },
  { id: 'traces', label: '轨迹' },
] as const;
type AreaId = (typeof AREAS)[number]['id'];
const activeArea = ref<AreaId>('api');

const form = reactive<LlmConfig>({
  ...props.llmConfig,
  temperature: props.llmConfig.temperature ?? 0.3,
  maxTokens: props.llmConfig.maxTokens ?? 4096,
  timeoutMs: props.llmConfig.timeoutMs ?? 300_000,
});
const timeoutSeconds = ref(Math.round((form.timeoutMs ?? 300_000) / 1000));
const showLlmKey = ref(false);
const showBackstageKey = ref(false);
const showEmbKey = ref(false);
const presetName = ref('');
const selectedPreset = ref('');
const selectedBackstagePreset = ref('');

const backstageEnabled = ref(
  Boolean(props.backstageLlmConfig?.baseUrl?.trim() && props.backstageLlmConfig?.model?.trim()),
);
const backstageForm = reactive<LlmConfig>({
  baseUrl: props.backstageLlmConfig?.baseUrl ?? props.llmConfig.baseUrl ?? '',
  apiKey: props.backstageLlmConfig?.apiKey ?? props.llmConfig.apiKey ?? '',
  model: props.backstageLlmConfig?.model ?? '',
  temperature: props.backstageLlmConfig?.temperature ?? 0.45,
  maxTokens: props.backstageLlmConfig?.maxTokens ?? 4096,
  timeoutMs: props.backstageLlmConfig?.timeoutMs ?? 300_000,
});
const backstageTimeoutSec = ref(Math.round((backstageForm.timeoutMs ?? 300_000) / 1000));

const memForm = reactive({
  embBaseUrl: props.memoryConfig.embedding?.baseUrl ?? '',
  embApiKey: props.memoryConfig.embedding?.apiKey ?? '',
  embModel: props.memoryConfig.embedding?.model ?? '',
  decEnabled: props.memoryConfig.decisions?.enabled !== false,
  decBaseUrl: props.memoryConfig.decisions?.baseUrl ?? '',
  decKeysRaw: props.memoryConfig.decisions?.keysRaw ?? '',
  decModel: props.memoryConfig.decisions?.model ?? '',
  fbBaseUrl: props.memoryConfig.decisions?.fallbackLlm?.baseUrl ?? '',
  fbApiKey: props.memoryConfig.decisions?.fallbackLlm?.apiKey ?? '',
  fbModel: props.memoryConfig.decisions?.fallbackLlm?.model ?? '',
  fbTimeoutSec: Math.round((props.memoryConfig.decisions?.fallbackLlm?.timeoutMs ?? DEFAULT_LLM_RERANK_TIMEOUT_MS) / 1000),
  decMinScore: props.memoryConfig.decisions?.minScore ?? DEFAULT_DECISIONS_MIN_SCORE,
  decSemanticGreenlight: Boolean(props.memoryConfig.decisions?.semanticGreenlight),
  detailLimit: props.memoryConfig.detailLimit ?? 20,
  visibleMessageLimit: props.memoryConfig.visibleMessageLimit ?? 0,
});
const confirmClear = ref(false);
const confirmGc = ref(false);
const confirmForce = ref(false);
const importInput = ref<HTMLInputElement | null>(null);
const importSettingsInput = ref<HTMLInputElement | null>(null);
const exportWithKeys = ref(false);
const previewTabByRun = reactive<Record<string, 's1req' | 's1res' | 's2req' | 's2delta' | 's2hot' | ''>>({});
const REV_PAGE_SIZE = 30;
const revPageLimit = ref(REV_PAGE_SIZE);
const pagedRevisions = computed(() => props.revisions.slice(0, revPageLimit.value));
const remainingRevCount = computed(() =>
  Math.max(0, props.revisions.length - pagedRevisions.value.length),
);

watch(
  [() => props.chat?.chat_id, () => props.immersive],
  () => {
    for (const k of Object.keys(previewTabByRun)) delete previewTabByRun[k];
    revPageLimit.value = REV_PAGE_SIZE;
    confirmClear.value = false;
    confirmGc.value = false;
    confirmForce.value = false;
  },
);

const cumulativeStats = computed(() => {
  let runs = props.traces.length;
  let prompt = 0;
  let cached = 0;
  let completion = 0;
  let totalMs = 0;
  for (const t of props.traces) {
    prompt += t.stage1_usage?.prompt ?? 0;
    cached += t.stage1_usage?.cached ?? 0;
    completion += t.stage1_usage?.completion ?? 0;
    for (const turn of t.stage2_turns) {
      prompt += turn.usage.prompt;
      cached += turn.usage.cached;
      completion += turn.usage.completion;
    }
    totalMs += t.duration_ms ?? 0;
  }
  const hitRate = prompt > 0 ? Math.round((cached / prompt) * 100) : 0;
  const avgMs = runs > 0 ? Math.round(totalMs / runs) : 0;
  return { runs, prompt, cached, completion, hitRate, avgMs };
});

function onSettingsFileChange(ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) emit('import-settings', file);
  input.value = '';
}

function updateInjectionPlacement(patch: Partial<{ position: InjectionPosition; depth: number; role: InjectionRole }>): void {
  emit('save-injection-placement', {
    position: patch.position ?? props.globalSettings.injection_position ?? 'in_chat',
    depth: Math.max(0, Math.min(20, Math.round(patch.depth ?? props.globalSettings.injection_depth ?? 1))),
    role: patch.role ?? props.globalSettings.injection_role ?? 'system',
  });
}

const presetNames = computed(() => Object.keys(props.globalSettings.presets ?? {}));
const stripTagsText = computed(() => (props.chat?.switches.strip_tags ?? []).join(', '));
const wbTotalChars = computed(() =>
  props.worldbookPreview.reduce((sum, e) => sum + e.content.length, 0),
);
const recallFixedSet = computed(() => new Set(props.lastRecall?.fixedIds ?? []));

/** 每个自主度都要有一句说明：Schema 加了新档位而这里没写，编译直接报错 */
const AUTONOMY_HINT: Record<AutonomyMode, string> = {
  calm: '只推进日常，不制造个人转折',
  living: '允许换差事、失约、闹翻或结盟',
  wild: '允许暗线与危机在无人干预时摊牌',
};
const autonomyOptions = (Object.keys(AUTONOMY_LABEL) as AutonomyMode[]).map((value) => ({
  value,
  hint: AUTONOMY_HINT[value],
}));
const autonomyHint = computed(
  () => autonomyOptions.find((o) => o.value === props.chat?.switches.autonomy)?.hint ?? '',
);

const worldbookTargets = Object.keys(WORLDBOOK_TARGET_LABEL) as WorldbookTarget[];

// 冲突提示每次出现都要从「未确认」开始，避免上一次留下的确认态直接生效
watch(
  () => props.syncConflict,
  () => {
    confirmForce.value = false;
  },
);

// 换分区时把危险操作的确认态清掉，避免切回来时按钮已经处于「再点一次就执行」的状态
watch(activeArea, () => {
  confirmClear.value = false;
  confirmGc.value = false;
  confirmForce.value = false;
});

watch(
  () => props.llmConfig,
  (v) => {
    Object.assign(form, {
      ...v,
      temperature: v.temperature ?? 0.3,
      maxTokens: v.maxTokens ?? 4096,
      timeoutMs: v.timeoutMs ?? 300_000,
    });
    timeoutSeconds.value = Math.round((v.timeoutMs ?? 300_000) / 1000);
  },
  { deep: true },
);

watch(
  () => props.backstageLlmConfig,
  (v) => {
    const active = Boolean(v?.baseUrl?.trim() && v?.model?.trim());
    backstageEnabled.value = active;
    if (v) {
      Object.assign(backstageForm, {
        ...v,
        temperature: v.temperature ?? 0.45,
        maxTokens: v.maxTokens ?? 4096,
        timeoutMs: v.timeoutMs ?? 300_000,
      });
      backstageTimeoutSec.value = Math.round((v.timeoutMs ?? 300_000) / 1000);
    }
  },
  { deep: true },
);

watch(
  () => props.memoryConfig,
  (v) => {
    memForm.embBaseUrl = v.embedding?.baseUrl ?? '';
    memForm.embApiKey = v.embedding?.apiKey ?? '';
    memForm.embModel = v.embedding?.model ?? '';
    memForm.decEnabled = v.decisions?.enabled !== false;
    memForm.decBaseUrl = v.decisions?.baseUrl ?? '';
    memForm.decKeysRaw = v.decisions?.keysRaw ?? '';
    memForm.decModel = v.decisions?.model ?? '';
    memForm.fbBaseUrl = v.decisions?.fallbackLlm?.baseUrl ?? '';
    memForm.fbApiKey = v.decisions?.fallbackLlm?.apiKey ?? '';
    memForm.fbModel = v.decisions?.fallbackLlm?.model ?? '';
    memForm.fbTimeoutSec = Math.round((v.decisions?.fallbackLlm?.timeoutMs ?? DEFAULT_LLM_RERANK_TIMEOUT_MS) / 1000);
    memForm.decMinScore = v.decisions?.minScore ?? DEFAULT_DECISIONS_MIN_SCORE;
    memForm.decSemanticGreenlight = Boolean(v.decisions?.semanticGreenlight);
    memForm.detailLimit = v.detailLimit ?? 20;
    memForm.visibleMessageLimit = v.visibleMessageLimit ?? 0;
  },
  { deep: true },
);

function currentLlmPayload(): LlmConfig {
  const sec = Math.max(5, Math.min(600, Math.round(Number(timeoutSeconds.value) || 300)));
  return {
    baseUrl: form.baseUrl.trim(),
    apiKey: form.apiKey,
    model: form.model.trim(),
    temperature: Math.max(0, Math.min(2, Number(form.temperature ?? 0.3))),
    maxTokens: Math.max(256, Math.min(65536, Math.round(Number(form.maxTokens ?? 4096)))),
    timeoutMs: sec * 1000,
  };
}

function currentBackstagePayload(): LlmConfig {
  const sec = Math.max(5, Math.min(600, Math.round(Number(backstageTimeoutSec.value) || 300)));
  return {
    baseUrl: backstageForm.baseUrl.trim(),
    apiKey: backstageForm.apiKey,
    model: backstageForm.model.trim(),
    temperature: Math.max(0, Math.min(2, Number(backstageForm.temperature ?? 0.45))),
    maxTokens: Math.max(256, Math.min(65536, Math.round(Number(backstageForm.maxTokens ?? 4096)))),
    timeoutMs: sec * 1000,
  };
}

function toggleBackstageEnabled(on: boolean): void {
  backstageEnabled.value = on;
  if (!on) {
    emit('save-backstage-llm', null);
  } else if (!backstageForm.baseUrl.trim() && form.baseUrl.trim()) {
    backstageForm.baseUrl = form.baseUrl.trim();
    backstageForm.apiKey = form.apiKey;
  }
}

function saveBackstage(): void {
  const payload = currentBackstagePayload();
  if (!payload.baseUrl || !payload.model) {
    backstageEnabled.value = false;
    emit('save-backstage-llm', null);
    return;
  }
  emit('save-backstage-llm', payload);
}

function applyPresetToBackstage(name: string): void {
  const preset = props.globalSettings.presets[name];
  if (!preset) return;
  Object.assign(backstageForm, {
    ...preset,
    temperature: preset.temperature ?? 0.45,
    maxTokens: preset.maxTokens ?? 4096,
    timeoutMs: preset.timeoutMs ?? 300_000,
  });
  backstageTimeoutSec.value = Math.round((preset.timeoutMs ?? 300_000) / 1000);
  // 填入预设后同步保存，与主接口“加载预设”行为一致，避免用户误以为已生效
  saveBackstage();
}

function toggleDecisionsEnabled(on: boolean): void {
  memForm.decEnabled = on;
  saveMem();
}

function toggleSemanticGreenlight(on: boolean): void {
  memForm.decSemanticGreenlight = on;
  const savedDec = props.memoryConfig.decisions;
  const ready = Boolean((savedDec?.baseUrl?.trim() && savedDec?.model?.trim()) || (savedDec?.fallbackLlm?.baseUrl?.trim() && savedDec?.fallbackLlm?.model?.trim()));
  if (savedDec && ready) {
    const nextDec = { ...savedDec };
    if (on) nextDec.semanticGreenlight = true;
    else delete nextDec.semanticGreenlight;
    emit('save-memory-cfg', { ...props.memoryConfig, decisions: nextDec });
  }
}

function saveMem(): void {
  const prevEmb = props.memoryConfig.embedding;
  const prevDec = props.memoryConfig.decisions;
  const embBaseUrl = memForm.embBaseUrl.trim();
  const embModel = memForm.embModel.trim();
  const decBaseUrl = memForm.decBaseUrl.trim();
  const decModel = memForm.decModel.trim();
  const fbBaseUrl = memForm.fbBaseUrl.trim();
  const fbModel = memForm.fbModel.trim();
  const fbSecRaw = Number(memForm.fbTimeoutSec);
  const fbTimeoutMs = Number.isFinite(fbSecRaw) ? Math.max(5, Math.min(120, Math.round(fbSecRaw))) * 1000 : DEFAULT_LLM_RERANK_TIMEOUT_MS;
  const fallbackLlm = fbBaseUrl && fbModel
    ? { baseUrl: fbBaseUrl, apiKey: memForm.fbApiKey.trim(), model: fbModel, timeoutMs: fbTimeoutMs }
    : undefined;
  const hasDecisions = Boolean((decBaseUrl && decModel) || fallbackLlm);
  const minScoreRaw = Number(memForm.decMinScore);
  const minScore = Number.isFinite(minScoreRaw) ? Math.max(0, Math.min(3, Math.round(minScoreRaw * 10) / 10)) : DEFAULT_DECISIONS_MIN_SCORE;
  const detailRaw = Number(memForm.detailLimit);
  const detailLimit = Number.isFinite(detailRaw) ? Math.max(1, Math.min(50, Math.round(detailRaw))) : 20;
  const visibleRaw = Number(memForm.visibleMessageLimit);
  const visibleMessageLimit = Number.isFinite(visibleRaw) ? Math.max(0, Math.min(200, Math.round(visibleRaw))) : 0;
  emit('save-memory-cfg', {
    detailLimit,
    ...(visibleMessageLimit > 0 ? { visibleMessageLimit } : {}),
    embedding: embBaseUrl && embModel
      ? { baseUrl: embBaseUrl, apiKey: memForm.embApiKey.trim(), model: embModel, ...(prevEmb?.timeoutMs !== undefined ? { timeoutMs: prevEmb.timeoutMs } : {}) }
      : undefined,
    decisions: hasDecisions
      ? {
          ...(memForm.decEnabled ? {} : { enabled: false }),
          baseUrl: decBaseUrl, keysRaw: memForm.decKeysRaw.trim(), model: decModel, minScore,
          ...(fallbackLlm ? { fallbackLlm } : {}),
          ...(memForm.decSemanticGreenlight ? { semanticGreenlight: true } : {}),
          ...(prevDec?.timeoutMs !== undefined ? { timeoutMs: prevDec.timeoutMs } : {}),
        }
      : undefined,
  });
}

function onSavePreset(): void {
  const name = presetName.value.trim();
  if (!name) return;
  emit('save-preset', name, currentLlmPayload());
  selectedPreset.value = name;
  presetName.value = '';
}

function onFileChange(ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) emit('import-chat', file);
  input.value = '';
}

function cacheRate(t: RunTrace): string {
  const s1Prompt = t.stage1_usage?.prompt ?? 0;
  const s1Cached = t.stage1_usage?.cached ?? 0;
  const s2Prompt = t.stage2_turns.reduce((s, x) => s + x.usage.prompt, 0);
  const s2Cached = t.stage2_turns.reduce((s, x) => s + x.usage.cached, 0);
  const prompt = s1Prompt + s2Prompt;
  const cached = s1Cached + s2Cached;
  if (!prompt) return '—';
  return `${Math.round((cached / prompt) * 100)}%`;
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

function fmtDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${ms} 毫秒`;
}

function updateSwitch<K extends keyof ChatSwitches>(key: K, value: ChatSwitches[K]) {
  if (!props.chat) return;
  emit('save-switches', { [key]: value });
}

function updateStripTags(raw: string): void {
  const tags = raw
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  updateSwitch('strip_tags', tags);
}

function previewContent(t: RunTrace): string {
  const tab = previewTabByRun[t.run_id];
  if (tab === 's1req') return t.stage1_preview?.request ?? '（无记录）';
  if (tab === 's1res') return t.stage1_preview?.response ?? '（无记录）';
  if (props.immersive) return '';
  if (tab === 's2req') return t.stage2_preview?.turn0_request ?? '（无记录）';
  if (tab === 's2delta') return t.stage2_preview?.final_delta ?? '（无记录）';
  if (tab === 's2hot') {
    const items = t.stage2_preview?.hot_memories;
    return items?.length ? items.join('\n') : '（本轮开场未命中相关幕后记忆）';
  }
  return '';
}

function togglePreview(runId: string, tab: 's1req' | 's1res' | 's2req' | 's2delta' | 's2hot'): void {
  previewTabByRun[runId] = previewTabByRun[runId] === tab ? '' : tab;
}

function confirmClearChat(): void {
  confirmClear.value = false;
  emit('clear-chat');
}

function stage2Class(t: RunTrace): string {
  if (t.error) return 'is-bad';
  if (t.degrade_reasons.length) return 'is-warn';
  return 'is-ok';
}
</script>

<template>
  <div class="ew-page">
    <h1 class="ew-sr-only">轨迹与设置</h1>
    <div class="ew-page-strip">
      <div class="ew-seg-bar" role="tablist" aria-label="设置分区">
        <button
          v-for="area in AREAS"
          :key="area.id"
          type="button"
          role="tab"
          class="ew-seg-pill"
          :class="{ 'is-active': activeArea === area.id }"
          :aria-selected="activeArea === area.id"
          @click="activeArea = area.id"
        >
          {{ area.label }}
        </button>
      </div>
    </div>

    <!-- 接口 -->
    <template v-if="activeArea === 'api'">
      <section class="ew-set">
        <div class="ew-set-head">
          <h2>主接口（填记忆 / 纪要 / 冷启动）</h2>
          <p>Stage 1 现场书记员与世界冷启动用模型。若未启用下方独立幕后模型，Stage 2 也会共用此接口。</p>
        </div>
        <div class="ew-set-body">
          <div class="ew-row">
            <input
              v-model="presetName"
              class="ew-input ew-narrow"
              name="preset-name"
              autocomplete="off"
              aria-label="新预设名"
              placeholder="新预设名"
              @keyup.enter="onSavePreset"
            />
            <button type="button" class="ew-btn" @click="onSavePreset">存为预设</button>
            <template v-if="presetNames.length">
              <select v-model="selectedPreset" class="ew-select ew-narrow" aria-label="选择预设">
                <option value="">选择预设</option>
                <option v-for="name in presetNames" :key="name" :value="name">{{ name }}</option>
              </select>
              <button
                type="button"
                class="ew-btn ew-btn-ghost"
                :disabled="!selectedPreset"
                @click="emit('load-preset', selectedPreset)"
              >
                加载
              </button>
              <button
                type="button"
                class="ew-btn ew-btn-ghost"
                :disabled="!selectedPreset"
                @click="emit('delete-preset', selectedPreset); selectedPreset = ''"
              >
                删除
              </button>
            </template>
          </div>

          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-llm-base">接口地址</label>
              <input
                id="ew-llm-base"
                v-model="form.baseUrl"
                class="ew-input"
                name="llm-base-url"
                type="url"
                inputmode="url"
                autocomplete="off"
                spellcheck="false"
                placeholder="https://api.deepseek.com/v1"
              />
            </div>
            <div class="ew-field">
              <label for="ew-llm-key">密钥</label>
              <div class="ew-secret">
                <input
                  id="ew-llm-key"
                  v-model="form.apiKey"
                  :type="showLlmKey ? 'text' : 'password'"
                  class="ew-input"
                  name="llm-api-key"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="sk-…"
                />
                <button
                  type="button"
                  class="ew-infield"
                  :class="{ 'is-revealed': showLlmKey }"
                  :aria-label="showLlmKey ? '隐藏密钥' : '显示密钥'"
                  @click="showLlmKey = !showLlmKey"
                >
                  <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
                    <circle cx="8" cy="8" r="2" />
                    <path class="ew-eye-slash" d="M2.5 13.5 13.5 2.5" />
                  </svg>
                </button>
              </div>
            </div>
            <div class="ew-field">
              <label for="ew-llm-model">模型名</label>
              <div class="ew-inline">
                <input
                  id="ew-llm-model"
                  v-model="form.model"
                  class="ew-input"
                  name="llm-model"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="deepseek-chat"
                />
                <button
                  type="button"
                  class="ew-btn"
                  :disabled="fetchingModels"
                  @click="emit('fetch-models', currentLlmPayload())"
                >
                  {{ fetchingModels ? '拉取中…' : '拉取列表' }}
                </button>
              </div>
            </div>
          </div>

          <div v-if="modelCandidates.length" class="ew-field">
            <label for="ew-llm-candidates">候选模型</label>
            <select
              id="ew-llm-candidates"
              class="ew-select ew-mid"
              :value="form.model"
              @change="
                ($event.target as HTMLSelectElement).value &&
                  (form.model = ($event.target as HTMLSelectElement).value)
              "
            >
              <option value="">选择候选模型…</option>
              <option v-for="m in modelCandidates" :key="m" :value="m">{{ m }}</option>
            </select>
          </div>

          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-llm-temp">温度（0 到 2）</label>
              <input
                id="ew-llm-temp"
                v-model.number="form.temperature"
                type="number"
                name="llm-temperature"
                inputmode="decimal"
                step="0.05"
                min="0"
                max="2"
                class="ew-input"
              />
            </div>
            <div class="ew-field">
              <label for="ew-llm-max">最大输出 token</label>
              <input
                id="ew-llm-max"
                v-model.number="form.maxTokens"
                type="number"
                name="llm-max-tokens"
                inputmode="numeric"
                step="256"
                min="256"
                max="65536"
                class="ew-input"
              />
            </div>
            <div class="ew-field">
              <label for="ew-llm-timeout">超时（秒）</label>
              <input
                id="ew-llm-timeout"
                v-model.number="timeoutSeconds"
                type="number"
                name="llm-timeout"
                inputmode="numeric"
                min="5"
                max="600"
                class="ew-input"
              />
            </div>
          </div>

          <div class="ew-row">
            <button type="button" class="ew-btn ew-btn-primary" @click="emit('save-llm', currentLlmPayload())">
              保存主接口
            </button>
            <button type="button" class="ew-btn" @click="emit('test-llm', currentLlmPayload())">测试连接</button>
          </div>
        </div>
      </section>

      <section class="ew-set">
        <div class="ew-set-head">
          <h2>幕后推演模型（Stage 2）</h2>
          <p>可选单独指定更强推理/叙事模型做幕后推演；关闭时自动沿用主接口。</p>
        </div>
        <div class="ew-set-body">
          <label class="ew-check-inline">
            <input
              type="checkbox"
              :checked="backstageEnabled"
              @change="toggleBackstageEnabled(($event.target as HTMLInputElement).checked)"
            />
            <span>为幕后推演单独指定模型</span>
          </label>

          <template v-if="backstageEnabled">
            <div v-if="presetNames.length" class="ew-row">
              <select
                v-model="selectedBackstagePreset"
                class="ew-select ew-narrow"
                aria-label="从预设填充幕后模型"
              >
                <option value="">从已有预设填充…</option>
                <option v-for="name in presetNames" :key="name" :value="name">{{ name }}</option>
              </select>
              <button
                type="button"
                class="ew-btn ew-btn-ghost"
                :disabled="!selectedBackstagePreset"
                @click="applyPresetToBackstage(selectedBackstagePreset)"
              >
                填入
              </button>
            </div>

            <div class="ew-fields">
              <div class="ew-field">
                <label for="ew-bs-base">接口地址</label>
                <input
                  id="ew-bs-base"
                  v-model="backstageForm.baseUrl"
                  class="ew-input"
                  type="url"
                  inputmode="url"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="可同主接口，或填另一家代理"
                />
              </div>
              <div class="ew-field">
                <label for="ew-bs-key">密钥</label>
                <div class="ew-secret">
                  <input
                    id="ew-bs-key"
                    v-model="backstageForm.apiKey"
                    :type="showBackstageKey ? 'text' : 'password'"
                    class="ew-input"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="sk-…"
                  />
                  <button
                    type="button"
                    class="ew-infield"
                    :class="{ 'is-revealed': showBackstageKey }"
                    :aria-label="showBackstageKey ? '隐藏幕后密钥' : '显示幕后密钥'"
                    @click="showBackstageKey = !showBackstageKey"
                  >
                    <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
                      <circle cx="8" cy="8" r="2" />
                      <path class="ew-eye-slash" d="M2.5 13.5 13.5 2.5" />
                    </svg>
                  </button>
                </div>
              </div>
              <div class="ew-field">
                <label for="ew-bs-model">模型名</label>
                <div class="ew-inline">
                  <input
                    id="ew-bs-model"
                    v-model="backstageForm.model"
                    class="ew-input"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="如 claude-sonnet / deepseek-reasoner"
                  />
                  <button
                    type="button"
                    class="ew-btn"
                    :disabled="fetchingBackstageModels"
                    @click="emit('fetch-backstage-models', currentBackstagePayload())"
                  >
                    {{ fetchingBackstageModels ? '拉取中…' : '拉取列表' }}
                  </button>
                </div>
              </div>
            </div>

            <div v-if="backstageModelCandidates.length" class="ew-field">
              <label for="ew-bs-candidates">候选模型</label>
              <select
                id="ew-bs-candidates"
                class="ew-select ew-mid"
                :value="backstageForm.model"
                @change="
                  ($event.target as HTMLSelectElement).value &&
                    (backstageForm.model = ($event.target as HTMLSelectElement).value)
                "
              >
                <option value="">选择候选模型…</option>
                <option v-for="m in backstageModelCandidates" :key="m" :value="m">{{ m }}</option>
              </select>
            </div>

            <div class="ew-fields">
              <div class="ew-field">
                <label for="ew-bs-temp">温度（0 到 2）</label>
                <input
                  id="ew-bs-temp"
                  v-model.number="backstageForm.temperature"
                  type="number"
                  step="0.05"
                  min="0"
                  max="2"
                  class="ew-input"
                />
              </div>
              <div class="ew-field">
                <label for="ew-bs-max">最大输出 token</label>
                <input
                  id="ew-bs-max"
                  v-model.number="backstageForm.maxTokens"
                  type="number"
                  step="256"
                  min="256"
                  max="65536"
                  class="ew-input"
                />
              </div>
              <div class="ew-field">
                <label for="ew-bs-timeout">超时（秒）</label>
                <input
                  id="ew-bs-timeout"
                  v-model.number="backstageTimeoutSec"
                  type="number"
                  min="5"
                  max="600"
                  class="ew-input"
                />
              </div>
            </div>

            <div class="ew-row">
              <button
                type="button"
                class="ew-btn ew-btn-primary"
                @click="saveBackstage"
              >
                保存幕后模型
              </button>
              <button
                type="button"
                class="ew-btn"
                @click="emit('test-llm', currentBackstagePayload())"
              >
                测试连接
              </button>
            </div>
          </template>
        </div>
      </section>

      <section class="ew-set">
        <div class="ew-set-head">
          <h2>记忆增强</h2>
          <p>两项都留空时，只用本地混合召回，不会断线。</p>
        </div>
        <div class="ew-set-body">
          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-emb-base">向量接口地址</label>
              <input id="ew-emb-base" v-model="memForm.embBaseUrl" class="ew-input" name="embedding-base-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://api.siliconflow.cn/v1" />
            </div>
            <div class="ew-field">
              <label for="ew-emb-key">向量接口密钥</label>
              <div class="ew-secret">
                <input id="ew-emb-key" v-model="memForm.embApiKey" :type="showEmbKey ? 'text' : 'password'" class="ew-input" name="embedding-api-key" autocomplete="off" spellcheck="false" placeholder="sk-…" />
                <button type="button" class="ew-infield" :class="{ 'is-revealed': showEmbKey }" :aria-label="showEmbKey ? '隐藏向量接口密钥' : '显示向量接口密钥'" @click="showEmbKey = !showEmbKey">
                  <svg class="ew-icon" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
                    <circle cx="8" cy="8" r="2" />
                    <path class="ew-eye-slash" d="M2.5 13.5 13.5 2.5" />
                  </svg>
                </button>
              </div>
            </div>
            <div class="ew-field">
              <label for="ew-emb-model">向量模型</label>
              <input id="ew-emb-model" v-model="memForm.embModel" class="ew-input" name="embedding-model" autocomplete="off" spellcheck="false" placeholder="BAAI/bge-m3" />
            </div>
          </div>
          <label class="ew-switch-row">
            <span class="ew-switch-text">
              <b>启用语义精排（谷歌 / 备用快速模型）</b>
              <span>关闭后暂停全部精排与绿灯语义补亮（仅用本地+向量，零额外请求），下方已填的密钥和地址完整保留，记忆多了随时再开。</span>
            </span>
            <input type="checkbox" class="ew-switch" :checked="memForm.decEnabled" @change="toggleDecisionsEnabled(($event.target as HTMLInputElement).checked)" />
          </label>
          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-dec-base">精排接口地址</label>
              <input id="ew-dec-base" v-model="memForm.decBaseUrl" class="ew-input" name="rerank-base-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://generativelanguage.googleapis.com" />
            </div>
            <div class="ew-field">
              <label for="ew-dec-model">精排模型</label>
              <input id="ew-dec-model" v-model="memForm.decModel" class="ew-input" name="rerank-model" autocomplete="off" spellcheck="false" placeholder="gemini-2.5-flash" />
            </div>
            <div class="ew-field">
              <label for="ew-dec-min-score">最低入选分（0–3，默认 {{ DEFAULT_DECISIONS_MIN_SCORE }}）</label>
              <input id="ew-dec-min-score" v-model.number="memForm.decMinScore" type="number" step="0.1" min="0" max="3" class="ew-input" />
            </div>
            <div class="ew-field">
              <label for="ew-mem-detail-limit">详细纪要上限（含近期保底，默认 20）</label>
              <input aria-describedby="ew-mem-detail-hint" id="ew-mem-detail-limit" v-model.number="memForm.detailLimit" type="number" step="1" min="1" max="50" class="ew-input" />
              <span id="ew-mem-detail-hint" class="ew-note">可设 1–50 条。单项记忆、传闻、未了约定和公开日程等合计另取最多 {{ EXTRA_RECALL_LIMIT }} 条。目录和铭刻另计。</span>
            </div>
            <div class="ew-field">
              <label for="ew-mem-visible-limit">仅发给 AI 最近几条消息（0 不限制；开启后请关酒馆远楼层正则）</label>
              <input id="ew-mem-visible-limit" v-model.number="memForm.visibleMessageLimit" type="number" step="1" min="0" max="200" class="ew-input" />
            </div>
          </div>
          <div class="ew-field">
            <label for="ew-dec-keys">精排密钥池（一行一个，# 开头为注释）</label>
            <textarea id="ew-dec-keys" v-model="memForm.decKeysRaw" class="ew-textarea" name="rerank-keys" autocomplete="off" spellcheck="false" rows="3" placeholder="key1&#10;key2" />
          </div>
          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-fb-base">备用/替代精排地址（SystemOne 决策模型 / 通用接口 / 本地模型，可选）</label>
              <input id="ew-fb-base" v-model="memForm.fbBaseUrl" class="ew-input" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="如 https://app.vllm-sr.ai/v1/systemone 或 https://api.deepseek.com" />
            </div>
            <div class="ew-field">
              <label for="ew-fb-key">备用快速精排密钥（本地模型可留空）</label>
              <input id="ew-fb-key" v-model="memForm.fbApiKey" class="ew-input" type="password" autocomplete="off" spellcheck="false" placeholder="本地模型可留空" />
            </div>
            <div class="ew-field">
              <label for="ew-fb-model">备用精排模型（安全拦截/故障自动接力；上方留空则直接主力）</label>
              <input id="ew-fb-model" v-model="memForm.fbModel" class="ew-input" autocomplete="off" spellcheck="false" placeholder="如 vllm-sr/mobius-1 / deepseek-chat / qwen3:8b" />
            </div>
            <div class="ew-field">
              <label for="ew-fb-timeout">备用/替代精排超时（秒，默认 45，最高 120）</label>
              <input id="ew-fb-timeout" v-model.number="memForm.fbTimeoutSec" type="number" min="5" max="120" class="ew-input" />
            </div>
          </div>
          <label class="ew-switch-row">
            <span class="ew-switch-text">
              <b>绿灯档案语义补亮（实验性）</b>
              <span>
                默认关闭（零请求）。开启后发送前与记忆召回并行扫描未命中关键词的活跃人物明细、阔别重逢与重要物品详情，采用高门槛（≥2.4）且每轮最多补亮 2 条，避免过度加戏。
              </span>
            </span>
            <input
              type="checkbox"
              class="ew-switch"
              :checked="memForm.decSemanticGreenlight"
              @change="toggleSemanticGreenlight(($event.target as HTMLInputElement).checked)"
            />
          </label>
          <div class="ew-row">
            <button type="button" class="ew-btn ew-btn-primary" @click="saveMem">保存记忆增强</button>
          </div>
        </div>
      </section>

      <section class="ew-set">
        <div class="ew-set-head">
          <h2>跨端同步与全局配置搬家</h2>
          <p>通过 SillyTavern 文件同步当前聊天数据，或导出/导入全局预设与规则。</p>
        </div>
        <div class="ew-set-body">
          <label class="ew-switch-row">
            <span class="ew-switch-text">
              <b>自动同步（增量推送 + 切聊安全拉取）</b>
              <span>开启后，每轮推演或手动修改停手片刻自动推送至酒馆 user/files，并同步角色卡冷启动初档；换设备切聊时自动拉取最新进度，遇双端分叉绝不自动覆盖。关闭后零后台请求。</span>
            </span>
            <input type="checkbox" class="ew-switch" :checked="Boolean(globalSettings.auto_sync)" @change="emit('toggle-auto-sync', ($event.target as HTMLInputElement).checked)" />
          </label>
          <p v-if="!chat" class="ew-empty">尚未进入聊天。</p>
          <template v-else>
            <div v-if="remoteUpdateAvailable" class="ew-notice">
              检测到远端有比本机更新的世界进度，建议先拉取再继续聊天，避免两端分叉。
              <div class="ew-row">
                <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy" @click="emit('sync-pull', false)">
                  立即拉取远端进度
                </button>
              </div>
            </div>
            <div class="ew-row">
              <button type="button" class="ew-btn" :disabled="busy" @click="emit('sync-pull', false)">从远端拉取</button>
              <button type="button" class="ew-btn" :disabled="busy" @click="emit('sync-push', false)">推送到远端</button>
              <span class="ew-muted">{{ syncStatusText || '尚未同步' }}</span>
            </div>
            <div v-if="syncConflict" class="ew-notice">
              本地或远端存档有新变化。为防静默覆盖，已停止同步，请先确认要保留哪一份。
              <div class="ew-row">
                <button type="button" class="ew-btn ew-btn-sm" @click="emit('sync-pull', true)">以远端为准</button>
                <button
                  v-if="!confirmForce"
                  type="button"
                  class="ew-btn ew-btn-sm ew-btn-danger"
                  @click="confirmForce = true"
                >
                  强制覆盖远端
                </button>
                <template v-else>
                  <button
                    type="button"
                    class="ew-btn ew-btn-sm ew-btn-danger"
                    @click="confirmForce = false; emit('sync-push', true)"
                  >
                    确认覆盖远端
                  </button>
                  <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="confirmForce = false">
                    取消
                  </button>
                </template>
              </div>
            </div>
          </template>
          <div class="ew-row">
            <button type="button" class="ew-btn ew-btn-sm" @click="emit('export-settings', exportWithKeys)">
              导出全局配置
            </button>
            <button type="button" class="ew-btn ew-btn-sm" @click="importSettingsInput?.click()">
              导入全局配置
            </button>
            <label class="ew-check-inline">
              <input v-model="exportWithKeys" type="checkbox" />
              <span>导出时包含 API 密钥</span>
            </label>
            <input
              ref="importSettingsInput"
              type="file"
              accept="application/json"
              class="ew-sr-only"
              aria-label="导入全局配置文件"
              tabindex="-1"
              @change="onSettingsFileChange"
            />
          </div>
        </div>
      </section>
    </template>

    <!-- 规则 -->
    <template v-else-if="activeArea === 'rules'">
      <section class="ew-set">
        <div class="ew-set-head">
          <h2>全局总开关</h2>
          <p>跨所有角色卡与聊天生效，关闭后完整保留本地数据库。</p>
        </div>
        <div class="ew-set-body">
          <label class="ew-switch-row">
            <span class="ew-switch-text">
              <b>启用彼方世界</b>
              <span>关闭后彻底暂停本扩展：不再调用任何模型/向量/精排接口，并立即清空内存注入与已写入的世界书条目（若聊天世界书仅含本扩展条目则一并删除空书）；重新开启后自动从本地数据库恢复当前聊天。</span>
            </span>
            <input
              type="checkbox"
              class="ew-switch"
              :checked="pluginEnabled"
              @change="emit('toggle-enabled', ($event.target as HTMLInputElement).checked)"
            />
          </label>
        </div>
      </section>
      <section class="ew-set">
        <div class="ew-set-head">
          <h2>世界信息注入</h2>
          <p>全局设置：决定把投影出的世界状态送到主 AI 的哪条通道（未进聊天也可修改）。</p>
        </div>
        <div class="ew-set-body">
          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-wb-target">注入方式</label>
              <select
                id="ew-wb-target"
                class="ew-select"
                :value="globalSettings.worldbook_target"
                @change="emit('save-worldbook-target', ($event.target as HTMLSelectElement).value as WorldbookTarget)"
              >
                <option v-for="t in worldbookTargets" :key="t" :value="t">{{ WORLDBOOK_TARGET_LABEL[t] }}</option>
              </select>
            </div>
            <div class="ew-field">
              <label for="ew-inj-pos">注入位置</label>
              <select
                id="ew-inj-pos"
                class="ew-select"
                :value="globalSettings.injection_position ?? 'in_chat'"
                @change="updateInjectionPlacement({ position: ($event.target as HTMLSelectElement).value as InjectionPosition })"
              >
                <option v-for="p in INJECTION_POSITION_OPTIONS" :key="p" :value="p">
                  {{ INJECTION_POSITION_LABEL[p] }}
                </option>
              </select>
            </div>
            <div v-if="(globalSettings.injection_position ?? 'in_chat') === 'in_chat'" class="ew-field">
              <label for="ew-inj-depth">注入深度（0=最底，1=最新消息前）</label>
              <input
                id="ew-inj-depth"
                type="number"
                min="0"
                max="20"
                class="ew-input"
                :value="globalSettings.injection_depth ?? 1"
                @change="updateInjectionPlacement({ depth: Number(($event.target as HTMLInputElement).value) })"
              />
            </div>
            <div class="ew-field">
              <label for="ew-inj-role">注入角色</label>
              <select
                id="ew-inj-role"
                class="ew-select"
                :value="globalSettings.injection_role ?? 'system'"
                @change="updateInjectionPlacement({ role: ($event.target as HTMLSelectElement).value as InjectionRole })"
              >
                <option v-for="r in INJECTION_ROLE_OPTIONS" :key="r" :value="r">
                  {{ INJECTION_ROLE_LABEL[r] }}
                </option>
              </select>
            </div>
          </div>
          <p class="ew-note">
            默认「聊天流内 @ 深度 1」可避免每轮更新击穿主 AI 的长上下文 Prompt Cache；混合记忆召回仅在你点击发送时触发。
          </p>
          <div class="ew-fields">
            <div class="ew-field">
              <label for="ew-boot-chars">冷启动单批字数上限（绝不截断单条）</label>
              <select
                id="ew-boot-chars"
                class="ew-select"
                :value="globalSettings.bootstrap_batch_chars ?? 60000"
                @change="emit('save-bootstrap-batch-chars', Number(($event.target as HTMLSelectElement).value))"
              >
                <option :value="30000">3 万字 / 批</option>
                <option :value="60000">6 万字 / 批（默认）</option>
                <option :value="100000">10 万字 / 批</option>
                <option :value="150000">15 万字 / 批</option>
                <option :value="250000">25 万字 / 批</option>
              </select>
            </div>
          </div>
          <label class="ew-switch-row">
            <span class="ew-switch-text">
              <b>隐藏页面悬浮球</b>
              <span>隐藏后仍可从酒馆扩展菜单打开「彼方世界」（悬浮球未隐藏时可直接拖拽移动位置）。</span>
            </span>
            <input
              type="checkbox"
              class="ew-switch"
              :checked="Boolean(globalSettings.hide_orb)"
              @change="emit('toggle-hide-orb', ($event.target as HTMLInputElement).checked)"
            />
          </label>
          <div v-if="!globalSettings.hide_orb" class="ew-row">
            <button type="button" class="ew-btn ew-btn-sm ew-btn-ghost" @click="emit('reset-orb-pos')">
              重置悬浮球位置
            </button>
          </div>
        </div>
      </section>
      <p v-if="!chat" class="ew-empty">尚未进入聊天（下方单聊规则进入聊天后可配置）。</p>
      <template v-else>
        <section class="ew-set">
          <div class="ew-set-head">
            <h2>更新规则</h2>
            <p>决定什么时候在幕后推演一次。</p>
            <button type="button" class="ew-btn ew-btn-sm" @click="emit('save-default-switches', chat.switches)">
              存为新聊天默认
            </button>
          </div>
          <div class="ew-set-body">
            <label class="ew-switch-row">
              <span class="ew-switch-text">
                <b>自动更新</b>
                <span>每收到一条 AI 回复，就在幕后推演一次。</span>
              </span>
              <input
                type="checkbox"
                class="ew-switch"
                :checked="chat.switches.auto_update"
                @change="updateSwitch('auto_update', ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <label class="ew-switch-row">
              <span class="ew-switch-text">
                <b>慢一步</b>
                <span>只推演到倒数第二条回复，等下一条到来再补上。</span>
              </span>
              <input
                type="checkbox"
                class="ew-switch"
                :checked="chat.switches.lag_one_floor"
                @change="updateSwitch('lag_one_floor', ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <div class="ew-fields">
              <div class="ew-field">
                <label for="ew-every-n">每 N 条回复更新一次</label>
                <input
                  id="ew-every-n"
                  type="number"
                  name="update-every-n"
                  inputmode="numeric"
                  min="1"
                  max="20"
                  class="ew-input"
                  :value="chat.switches.update_every_n"
                  @change="updateSwitch('update_every_n', Math.max(1, Math.min(20, Number(($event.target as HTMLInputElement).value) || 1)))"
                />
              </div>
              <div class="ew-field">
                <label for="ew-min-chars">最小字数闸（0 为不限）</label>
                <input
                  id="ew-min-chars"
                  type="number"
                  name="min-reply-chars"
                  inputmode="numeric"
                  min="0"
                  max="5000"
                  class="ew-input"
                  :value="chat.switches.min_reply_chars"
                  @change="updateSwitch('min_reply_chars', Math.max(0, Math.min(5000, Number(($event.target as HTMLInputElement).value) || 0)))"
                />
              </div>
              <div class="ew-field">
                <label for="ew-max-turns">主脑轮数上限</label>
                <input
                  id="ew-max-turns"
                  type="number"
                  name="max-turns"
                  inputmode="numeric"
                  min="2"
                  max="12"
                  class="ew-input"
                  :value="chat.switches.max_turns"
                  @change="updateSwitch('max_turns', Math.max(2, Math.min(12, Number(($event.target as HTMLInputElement).value) || 8)))"
                />
              </div>
              <div class="ew-field">
                <label for="ew-strip-tags">过滤标签（逗号分隔，新聊天自动沿用）</label>
                <input
                  id="ew-strip-tags" class="ew-input" name="strip-tags"
                  autocomplete="off"
                  spellcheck="false"
                  :value="stripTagsText"
                  placeholder="think, thought, aftertalk"
                  @change="updateStripTags(($event.target as HTMLInputElement).value)"
                />
              </div>
            </div>
          </div>
        </section>

        <section class="ew-set">
          <div class="ew-set-head">
            <h2>模块开关</h2>
            <p>关掉的模块不会下发工具、不拼提示词、不进世界书。</p>
          </div>
          <div class="ew-set-body">
            <label class="ew-switch-row">
              <span class="ew-switch-text">
                <b>幕后推演</b>
                <span>开启后离场人物与世界暗线会随时间自主演化；关闭后仅保留现场纪要、档案更新与记忆召回。</span>
              </span>
              <input
                type="checkbox"
                class="ew-switch"
                :checked="chat.switches.backstage_enabled ?? true"
                @change="updateSwitch('backstage_enabled', ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <label class="ew-switch-row">
              <span class="ew-switch-text">
                <b>立场单轴</b>
                <span>记录没有恋爱标记的人物对主角的距离。</span>
              </span>
              <input
                type="checkbox"
                class="ew-switch"
                :checked="chat.switches.stance"
                @change="updateSwitch('stance', ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <label class="ew-switch-row">
              <span class="ew-switch-text">
                <b>自主恋爱线</b>
                <span>满足自然私聊或明确暧昧信号时自动激活情感线，含冷战、缓冲与底线摊牌。</span>
              </span>
              <input
                type="checkbox"
                class="ew-switch"
                :checked="chat.switches.romance_auto ?? true"
                @change="updateSwitch('romance_auto', ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <div v-if="chat.switches.romance_auto ?? true" class="ew-field">
              <label for="ew-romance-gender">自主恋爱对象性别护栏</label>
              <select
                id="ew-romance-gender"
                class="ew-select"
                :value="chat.switches.romance_target_gender ?? 'opposite'"
                @change="
                  updateSwitch(
                    'romance_target_gender',
                    ($event.target as HTMLSelectElement).value as RomanceTargetGender,
                  )
                "
              >
                <option v-for="g in ROMANCE_TARGET_GENDER_OPTIONS" :key="g" :value="g">
                  {{ ROMANCE_TARGET_GENDER_LABEL[g] }}
                </option>
              </select>
            </div>
            <label class="ew-switch-row">
              <span class="ew-switch-text">
                <b>势力博弈回合</b>
                <span>每三天或局势压力达到 75 时，组织之间博弈一轮。</span>
              </span>
              <input
                type="checkbox"
                class="ew-switch"
                :checked="chat.switches.faction_turn"
                @change="updateSwitch('faction_turn', ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <label class="ew-switch-row">
              <span class="ew-switch-text">
                <b>女性生理监测</b>
                <span>记录生理周期；未确认的孕期不会透给主 AI。</span>
              </span>
              <input
                type="checkbox"
                class="ew-switch"
                :checked="chat.switches.physiology"
                @change="updateSwitch('physiology', ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <label class="ew-switch-row">
              <span class="ew-switch-text">
                <b>主角技能表</b>
                <span>适合异能/西幻/修仙等题材：蓝灯列简表、绿灯按名触发详情；关闭时零提示词与世界书开销。</span>
              </span>
              <input
                type="checkbox"
                class="ew-switch"
                :checked="chat.switches.skills ?? false"
                @change="updateSwitch('skills', ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <div v-if="chat.switches.backstage_enabled !== false" class="ew-field">
              <span>幕后自主度</span>
              <div class="ew-row" role="group" aria-label="幕后自主度">
                <button
                  v-for="opt in autonomyOptions"
                  :key="opt.value"
                  type="button"
                  class="ew-btn ew-chip"
                  :aria-pressed="chat.switches.autonomy === opt.value"
                  @click="updateSwitch('autonomy', opt.value)"
                >
                  {{ AUTONOMY_LABEL[opt.value] }}
                </button>
                <span class="ew-muted">{{ autonomyHint }}</span>
              </div>
            </div>
          </div>
        </section>
      </template>
    </template>

    <!-- 快照 -->
    <template v-else-if="activeArea === 'snapshots'">
      <p v-if="!chat" class="ew-empty">尚未进入聊天。</p>
      <template v-else>
        <section class="ew-set">
          <div class="ew-set-head">
            <h2>快照</h2>
            <p>每次推演落一份整包快照。切回旧快照只是移动指针，随时可以再切回来。</p>
          </div>
          <div class="ew-set-body">
            <div class="ew-row">
              <button type="button" class="ew-btn" @click="emit('export-chat')">导出 JSON</button>
              <button type="button" class="ew-btn" :disabled="busy" @click="importInput?.click()">导入 JSON</button>
              <input
                ref="importInput"
                type="file"
                accept="application/json"
                class="ew-sr-only"
                aria-label="导入聊天快照文件"
                tabindex="-1"
                @change="onFileChange"
              />
            </div>
            <p v-if="revisions.length === 0" class="ew-empty">暂无快照。</p>
            <div v-else class="ew-revs">
              <div v-for="rev in pagedRevisions" :key="rev.rev_id" class="ew-rev">
                <div class="ew-rev-meta">
                  <b>第 {{ rev.floor }} 楼</b>
                  <span v-if="rev.swipe_id > 0" class="ew-muted">重 roll {{ rev.swipe_id }}</span>
                  <span class="ew-muted">{{ rev.story_time || '无时刻' }}</span>
                  <span class="ew-pill" :class="rev.stage2_status === 'ok' ? 'is-ok' : 'is-warn'">
                    {{ STAGE2_STATUS_LABEL[rev.stage2_status] }}
                  </span>
                  <span v-if="rev.rev_id === chat.head_rev_id" class="ew-pill is-accent">当前</span>
                </div>
                <button
                  v-if="rev.rev_id !== chat.head_rev_id"
                  type="button"
                  class="ew-btn ew-btn-sm"
                  :disabled="busy"
                  @click="emit('checkout-rev', rev.rev_id)"
                >
                  切到此快照
                </button>
              </div>
              <button
                v-if="remainingRevCount > 0"
                type="button"
                class="ew-btn ew-btn-sm ew-btn-ghost"
                @click="revPageLimit += REV_PAGE_SIZE"
              >
                加载更多快照（剩余 {{ remainingRevCount }} 个）
              </button>
            </div>
          </div>
        </section>

        <section class="ew-set">
          <div class="ew-set-head">
            <h2>清理</h2>
            <p>不可撤销的操作放在这里。</p>
          </div>
          <div class="ew-set-body">
            <div class="ew-danger">
              <p>保留当前分支和所有铭刻记忆所在的快照及其祖先。其余快照、记忆与纪要将永久删除。</p>
              <button
                v-if="!confirmGc"
                type="button"
                class="ew-btn"
                :disabled="busy"
                @click="confirmGc = true"
              >
                清理孤儿分支
              </button>
              <template v-else>
                <button
                  type="button"
                  class="ew-btn ew-btn-danger"
                  :disabled="busy"
                  @click="confirmGc = false; emit('gc-orphans')"
                >
                  确认清理
                </button>
                <button type="button" class="ew-btn ew-btn-ghost" @click="confirmGc = false">取消</button>
              </template>
            </div>
            <div class="ew-danger">
              <p>清空本聊会删除当前聊天的全部世界数据与记忆，并忽略清空前的旧楼层，等待新的 AI 回复或你手动重新推演。</p>
              <button
                v-if="!confirmClear"
                type="button"
                class="ew-btn ew-btn-danger"
                :disabled="busy"
                @click="confirmClear = true"
              >
                清空本聊
              </button>
              <template v-else>
                <button type="button" class="ew-btn ew-btn-danger" :disabled="busy" @click="confirmClearChat">
                  确认清空本聊
                </button>
                <button type="button" class="ew-btn ew-btn-ghost" @click="confirmClear = false">取消</button>
              </template>
            </div>
          </div>
        </section>
      </template>
    </template>

    <!-- 轨迹 -->
    <template v-else>
      <section class="ew-set">
        <div class="ew-set-head">
          <h2>运行记录</h2>
          <p>每轮推演的耗时、缓存命中与降级原因。</p>
        </div>
        <div class="ew-set-body">
          <div class="ew-row">
            <button
              type="button"
              class="ew-btn"
              :disabled="!pluginEnabled || !chat || recallRefreshing"
              @click="emit('refresh-recall')"
            >
              {{ recallRefreshing ? '召回中…' : '刷新本轮召回' }}
            </button>
            <button type="button" class="ew-btn" @click="emit('copy-report')">复制排障报告</button>
            <button type="button" class="ew-btn ew-btn-ghost" @click="emit('clear-traces')">清空日志</button>
          </div>

          <div v-if="cumulativeStats.runs > 0" class="ew-stats-bar">
            <div>
              <span class="ew-muted">近期推演</span>
              <b>{{ cumulativeStats.runs }} 次</b>
            </div>
            <div>
              <span class="ew-muted">累计输入</span>
              <b>{{ cumulativeStats.prompt.toLocaleString() }}</b>
            </div>
            <div>
              <span class="ew-muted">缓存命中</span>
              <b>{{ cumulativeStats.hitRate }}%</b>
            </div>
            <div>
              <span class="ew-muted">累计输出</span>
              <b>{{ cumulativeStats.completion.toLocaleString() }}</b>
            </div>
            <div>
              <span class="ew-muted">平均耗时</span>
              <b>{{ fmtDuration(cumulativeStats.avgMs) }}</b>
            </div>
          </div>

          <p v-if="!pluginEnabled" class="ew-notice">
            彼方世界当前已全局关闭：已停止一切模型调用与世界书/内存注入。
          </p>

          <p v-if="lastSkip" class="ew-notice">
            最近自动跳过（{{ fmtTime(lastSkip.time) }}<template v-if="lastSkip.floor !== undefined">
              · 第 {{ lastSkip.floor }} 楼</template
            >）：{{ lastSkip.reason }}
          </p>

          <details
            class="ew-preview"
            :open="
              Boolean(
                lastRecall &&
                  (lastRecall.recalledMemories.length > 0 ||
                    (lastRecall.semanticGreenlightHits?.length ?? 0) > 0),
              )
            "
          >
            <summary>
              本轮主 AI 记忆召回（{{ lastRecall ? recallCounts(lastRecall.recalledMemories) : '尚未触发' }}）
              <template v-if="lastRecall">
                · {{ MEMORY_MODE_LABEL[lastRecall.mode] }} · {{ fmtTime(lastRecall.at) }}
              </template>
            </summary>
            <div class="ew-preview-body">
              <p v-if="!lastRecall" class="ew-empty">
                这里只显示当前页面最近一次主 AI 召回，重新加载后会清空。发送消息前会自动查找，也可以点「刷新本轮召回」试跑。下方逐楼记录显示的是幕后检索。
              </p>
              <template v-else>
                <p class="ew-note">
                  纪要和其他记忆分别计数，按剧情顺序列出。另有 {{ lastRecall.chronicleIndexCount }} 条目录，铭刻单独常驻。
                </p>
                <p v-if="lastRecall.degradeReasons.length" class="ew-turn-log is-warn">
                  召回降级：{{ lastRecall.degradeReasons.join('；') }}
                </p>
                <div
                  v-if="lastRecall.semanticGreenlightHits?.length"
                  class="ew-recall-item"
                >
                  <div class="ew-rev-meta">
                    <span class="ew-pill is-accent">绿灯语义补亮</span>
                    <span class="ew-muted">
                      本轮无关键词补亮 {{ lastRecall.semanticGreenlightHits.length }} 条
                    </span>
                  </div>
                  <p class="ew-note" style="color:var(--ew-text); margin-top:4px;">
                    {{
                      lastRecall.semanticGreenlightHits
                        .map((h) => `${h.comment}（${h.score}分）`)
                        .join('；')
                    }}
                  </p>
                </div>
                <p v-if="lastRecall.recalledMemories.length === 0" class="ew-empty">
                  本轮未命中额外历史记忆条目（可能刚开局、当前对话为纯寒暄，或暂无可回溯旧账）。
                </p>
                <div v-for="m in lastRecall.recalledMemories" :key="m.memory_id" class="ew-recall-item">
                  <div class="ew-rev-meta">
                    <span class="ew-pill" :class="recallFixedSet.has(m.memory_id) ? 'is-ok' : 'is-accent'">
                      {{ recallFixedSet.has(m.memory_id) ? '近期保底' : '混合召回' }}
                    </span>
                    <span class="ew-pill">{{ memoryKindLabel(m) }}</span>
                    <span v-if="m.kind === 'episodic' && m.source_type !== 'system'" class="ew-pill">{{ MEMORY_SOURCE_LABEL[m.source_type] }}</span>
                    <span v-if="m.story_time" class="ew-muted">{{ m.story_time }}</span>
                    <span v-if="m.location" class="ew-muted">{{ m.location }}</span>
                    <span v-if="m.source_detail" class="ew-muted">（{{ m.source_detail }}）</span>
                  </div>
                  <p class="ew-note" style="color:var(--ew-text); margin-top:4px;">
                    {{ m.full_text?.trim() ? `${m.summary} — ${m.full_text.trim()}` : m.summary }}
                  </p>
                  <p v-if="m.key_dialogue?.trim()" class="ew-voice">{{ m.key_dialogue.trim() }}</p>
                </div>
              </template>
            </div>
          </details>

          <details class="ew-preview">
            <summary>当前注入预览（{{ worldbookPreview.length }} 条 · {{ wbTotalChars }} 字）</summary>
            <div class="ew-preview-body">
              <p v-if="worldbookPreview.length === 0" class="ew-empty">当前无世界书条目。</p>
              <div v-for="entry in worldbookPreview" :key="entry.id">
                <b>{{ entry.comment }}</b>
                <span class="ew-muted">
                  {{ entry.constant ? '常驻' : `按关键词触发：${entry.keys.join(' / ')}` }}
                </span>
                <pre>{{ entry.content }}</pre>
              </div>
            </div>
          </details>

          <p v-if="traces.length === 0" class="ew-empty">暂无运行记录。</p>
          <details v-for="t in traces" :key="t.run_id" class="ew-trace">
            <summary>
              <b>第 {{ t.floor }} 楼</b>
              <span v-if="t.swipe_id" class="ew-muted">重 roll {{ t.swipe_id }}</span>
              <span class="ew-muted">{{ fmtDuration(t.duration_ms) }}</span>
              <span class="ew-muted">幕后 {{ t.stage2_turns.length }} 轮</span>
              <span v-if="t.stage2_turns.length || t.error" class="ew-pill" :class="stage2Class(t)">
                {{ t.error ? '运行异常' : MEMORY_MODE_LABEL[t.memory_mode] }}
              </span>
              <span class="ew-spacer"></span>
              <span class="ew-muted">缓存命中 {{ cacheRate(t) }}</span>
            </summary>
            <div class="ew-trace-body">
              <p v-if="t.model || t.stage2_model" class="ew-note">
                模型：书记员 {{ t.model || '—'
                }}<template v-if="t.stage2_model && t.stage2_model !== t.model">
                  ｜幕后主脑 {{ t.stage2_model }}</template>
              </p>
              <div class="ew-turn-log">
                <b>{{ t.floor === 0 && t.stage2_turns.length === 0 ? '冷启动建档' : '现场书记员' }}</b>
                输入 {{ t.stage1_usage.prompt }} · 输出 {{ t.stage1_usage.completion }} · 命中缓存
                {{ t.stage1_usage.cached }}/{{ t.stage1_usage.prompt }}
                <template v-if="t.stage1_usage.prompt > 0">
                  （{{ Math.round((t.stage1_usage.cached / t.stage1_usage.prompt) * 100) }}%）
                </template>
              </div>
              <div v-for="turn in t.stage2_turns" :key="turn.turn" class="ew-turn-log">
                <b>主脑第 {{ turn.turn }} 轮</b>
                {{ fmtDuration(turn.llm_ms) }} · 命中缓存 {{ turn.usage.cached }}/{{ turn.usage.prompt }}
                <span v-if="turn.calls.length">
                  调用了 {{ turn.calls.map((c) => `${toolLabel(c.name)}（${c.summary}）`).join('、') }}
                </span>
              </div>
              <div v-if="t.notes && t.notes.length" class="ew-turn-log">规则备注：{{ t.notes.join('；') }}</div>
              <div v-if="t.degrade_reasons.length" class="ew-turn-log is-warn">
                降级：{{ t.degrade_reasons.join('；') }}
              </div>
              <div v-if="t.error" class="ew-turn-log is-bad">错误：{{ t.error }}</div>
              <div class="ew-row">
                <button
                  v-if="t.stage1_preview"
                  type="button"
                  class="ew-btn ew-btn-sm"
                  :aria-pressed="previewTabByRun[t.run_id] === 's1req'"
                  @click="togglePreview(t.run_id, 's1req')"
                >
                  书记员请求
                </button>
                <button
                  v-if="t.stage1_preview"
                  type="button"
                  class="ew-btn ew-btn-sm"
                  :aria-pressed="previewTabByRun[t.run_id] === 's1res'"
                  @click="togglePreview(t.run_id, 's1res')"
                >
                  书记员响应
                </button>
                <button v-if="!immersive && t.stage2_preview" type="button" class="ew-btn ew-btn-sm" :aria-pressed="previewTabByRun[t.run_id] === 's2req'" @click="togglePreview(t.run_id, 's2req')">主脑底座</button>
                <button v-if="!immersive && t.stage2_preview?.hot_memories" type="button" class="ew-btn ew-btn-sm" :aria-pressed="previewTabByRun[t.run_id] === 's2hot'" @click="togglePreview(t.run_id, 's2hot')">预筛记忆 ({{ t.stage2_preview.hot_memories.length }})</button>
                <button v-if="!immersive && t.stage2_preview" type="button" class="ew-btn ew-btn-sm" :aria-pressed="previewTabByRun[t.run_id] === 's2delta'" @click="togglePreview(t.run_id, 's2delta')">主脑变更集</button>
              </div>
              <pre v-if="previewTabByRun[t.run_id]">{{ previewContent(t) }}</pre>
            </div>
          </details>
        </div>
      </section>
    </template>
  </div>
</template>
