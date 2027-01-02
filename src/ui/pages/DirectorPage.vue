<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  DirectorGenreSchema, DirectorPresetSchema, DirectorSettingsSchema, DirectorTierSchema,
  LlmConfigSchema, LlmPresetSchema, type DirectorLedgerState, type DirectorOnStageKind,
  type DirectorPreset, type DirectorRuntimeState, type DirectorSettings, type DirectorTier,
  type EntityRecord, type LlmConfig,
} from '@/storage/schema';
import DirectorCoCreate, { type CoCreateEvents } from './DirectorCoCreate.vue';
import DirectorLedgerView, { type DirectorLedgerAction } from './DirectorLedgerView.vue';

const props = defineProps<{
  directorEnabled: boolean;
  busy: boolean;
  immersive: boolean;
  chatId: string | null;
  revId: string | null;
  settings: DirectorSettings;
  presetDefaults: Record<DirectorPreset, Pick<DirectorSettings, 'tier' | 'interval_rounds' | 'takeover_rounds' | 'auto_orchestrate'>>;
  runtime: DirectorRuntimeState;
  ledger: DirectorLedgerState | null;
  entities: readonly EntityRecord[];
  onStageKind: DirectorOnStageKind;
  directorLlm?: LlmConfig | null;
  directorModels?: readonly string[];
}>();
const emit = defineEmits<CoCreateEvents & {
  'update-enabled': [enabled: boolean];
  'orchestrate': [];
  'resume': [];
  'finish-onboarding': [settings: DirectorSettings];
  'save-settings': [settings: DirectorSettings];
  'save-director-llm': [config: LlmConfig | undefined];
  'fetch-models': [config: LlmConfig];
  'copy-report': [report: string];
  'clear-ledger': [];
  'ledger-action': [action: DirectorLedgerAction];
}>();

const tabs = ['共创', '账本', '设置与诊断'] as const;
const tab = ref<typeof tabs[number]>('共创');
const onboarding = computed(() => !props.settings.onboarded);
const confirmingClear = ref(false);
function clearLedger() {
  if (props.busy || !confirmingClear.value) return;
  confirmingClear.value = false;
  emit('clear-ledger');
}
const paused = computed(() => props.runtime.circuit_breaker.auto_paused);
const stageNames: Record<DirectorOnStageKind, string> = {
  下令: '本幕已安排', 只红线: '只守红线', 平静: '平静模式', 冷启动: '准备开场',
  待决死亡: '等待生死抉择', 已剧终: '已剧终', 关闭: '已关闭', 跳过: '本幕已跳过',
};
const presetNames: Record<DirectorPreset, string> = { light: '轻度日常', standard: '标准剧集', strict: '严密长篇' };
const tierNames: Record<DirectorTier, string> = { 1: '轻轻提示', 2: '顺势推动', 3: '兑现因果', 4: '步步紧逼' };
const tiers = DirectorTierSchema.options.map(option => option.value);
const draft = ref(DirectorSettingsSchema.parse(props.settings));
const redLines = ref('');
const characters = computed(() => props.entities.filter(e => e.kind === 'npc' && e.status !== 'archived' &&
  (!props.immersive || (e.visibility !== 'secret' && e.status !== 'unintroduced'))));
const preferences = {
  calm_mode: '平静模式，让故事歇一歇',
  pause_injection: '暂停把导演建议送入正文',
  spoiler_hide_secrets: '沉浸视角下隐藏未揭晓的秘密',
};

function resetSettings() {
  draft.value = DirectorSettingsSchema.parse(props.settings);
  redLines.value = props.settings.red_lines.join('\n');
}
function applyPreset(preset: DirectorPreset) {
  Object.assign(draft.value, props.presetDefaults[preset], { preset });
}
function saveSettings() {
  const result = DirectorSettingsSchema.safeParse({
    ...draft.value, red_lines: redLines.value.split('\n').map(s => s.trim()).filter(Boolean), onboarded: true,
  });
  if (props.busy || !result.success) return;
  if (onboarding.value) emit('finish-onboarding', result.data);
  else emit('save-settings', result.data);
}

const independent = ref(false);
const llm = ref<LlmConfig>(LlmConfigSchema.parse({}));
const keepKey = ref(false);
function safeOrigin(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : null;
  } catch {
    return null;
  }
}
const savedOrigin = computed(() => safeOrigin(props.directorLlm?.baseUrl ?? ''));
const canReuseKey = computed(() => !!props.directorLlm?.apiKey && !!savedOrigin.value &&
  savedOrigin.value === safeOrigin(llm.value.baseUrl));
function resetModel() {
  independent.value = !!props.directorLlm;
  keepKey.value = !!props.directorLlm?.apiKey;
  llm.value = { ...LlmPresetSchema.parse({ ...props.directorLlm, apiKey: '' }), temperature: props.directorLlm?.temperature };
}
function modelConfig() {
  const config = llm.value;
  return LlmConfigSchema.safeParse({
    ...config, timeoutMs: config.timeoutMs || undefined,
    temperature: typeof config.temperature === 'number' ? config.temperature : undefined,
    apiKey: config.apiKey.trim() || (canReuseKey.value && keepKey.value ? props.directorLlm?.apiKey : ''),
  });
}
function saveModel() {
  if (props.busy) return;
  if (!independent.value) return emit('save-director-llm', undefined);
  const result = modelConfig();
  if (result.success) emit('save-director-llm', result.data);
}
function fetchModels() {
  const result = modelConfig();
  if (!props.busy && result.success) emit('fetch-models', result.data);
}

watch(() => props.settings, resetSettings, { deep: true });
watch(() => props.directorLlm, resetModel, { deep: true });
watch([() => props.chatId, () => props.directorEnabled], () => {
  tab.value = '共创';
  resetSettings();
  resetModel();
}, { immediate: true });
watch([tab, () => props.chatId, () => props.revId, () => props.directorEnabled], () => {
  confirmingClear.value = false;
}, { flush: 'sync' });

const trace = computed(() => props.runtime.last_trace);
// 报告只列出运行数字和固定标签，原文、报错详情和连接信息都不带出。
const report = computed(() => {
  const t = trace.value;
  if (!t) return '';
  return [
    '剧情导演 · ' + stageNames[t.on_stage],
    new Date(t.at).toLocaleString('zh-CN') + (t.floor == null ? '' : ' · 第 ' + t.floor + ' 楼'),
    '用时 ' + t.duration_ms + ' 毫秒 · 送入正文 ' + t.injected_chars + ' 字',
    (t.used_lookup ? '查阅了往事' : '未查阅往事') + ' · ' + (t.error ? '本轮未完成' : '本轮已完成'),
    '连续失败 ' + props.runtime.circuit_breaker.failures + ' 次' + (paused.value ? ' · 已自动暂停' : ''),
  ].join('\n');
});
</script>

<template>
  <div class="ew-page ew-director">
    <header class="ew-row">
      <label class="ew-inline">
        <input class="ew-switch" type="checkbox" role="switch" :checked="directorEnabled" :disabled="busy"
          @change="emit('update-enabled', !directorEnabled)">
        <b>本聊启用剧情导演</b>
      </label>
      <template v-if="directorEnabled">
        <span role="status" class="ew-pill" :class="paused ? 'is-warn' : 'is-ok'">
          {{ busy ? '排戏中…' : stageNames[onStageKind] }}
        </span>
        <span class="ew-spacer"></span>
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy || paused" @click="emit('orchestrate')">立即排一轮</button>
      </template>
    </header>

    <section v-if="!directorEnabled" class="ew-card ew-firstrun">
      <h2 class="ew-slide-title">让导演陪你想想下一幕</h2>
      <p class="ew-note">关闭时零请求、零注入，与幕后推演互不影响。</p>
      <div class="ew-row">
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy" @click="emit('update-enabled', true)">开启本聊导演</button>
      </div>
    </section>

    <template v-else>
      <div v-if="paused" class="ew-notice ew-row" role="alert">
        连续几次排戏没成功，导演已自动暂停。
        <button type="button" class="ew-btn" :disabled="busy" @click="emit('resume')">恢复运行</button>
      </div>

      <div v-if="!onboarding" class="ew-page-strip">
        <div class="ew-seg-bar" role="tablist" aria-label="剧情导演">
          <button v-for="name in tabs" :key="name" class="ew-seg-pill" type="button" role="tab"
            :aria-selected="tab === name" @click="tab = name">{{ name }}</button>
        </div>
      </div>

      <form v-if="onboarding || tab === '设置与诊断'" class="ew-card ew-stack" :class="{ 'ew-firstrun': onboarding }"
        @submit.prevent="saveSettings">
        <h2 class="ew-slide-title">{{ onboarding ? '三步开启剧情导演' : '导演偏好' }}</h2>
        <p v-if="onboarding" class="ew-note">完成引导后，导演才会按你的设置在后台自动排戏。</p>
        <h3 class="ew-lead"><span v-if="onboarding" class="ew-pill is-accent">第 1 步</span> 选风格与强度</h3>
        <div class="ew-row">
          <button v-for="preset in DirectorPresetSchema.options" :key="preset" type="button" class="ew-chip"
            :aria-pressed="draft.preset === preset" @click="applyPreset(preset)">{{ presetNames[preset] }}</button>
        </div>
        <div class="ew-fields">
          <label class="ew-field"><span>推动强度</span>
            <select v-model="draft.tier" class="ew-select">
              <option v-for="tier in tiers" :key="tier" :value="tier">{{ tier }} 档 · {{ tierNames[tier] }}</option>
            </select>
          </label>
          <label class="ew-field"><span>故事风味</span>
            <select v-model="draft.genre" class="ew-select">
              <option v-for="genre in DirectorGenreSchema.options" :key="genre">{{ genre }}</option>
            </select>
          </label>
        </div>

        <h3 class="ew-lead ew-block"><span v-if="onboarding" class="ew-pill is-accent">第 2 步</span> 设禁区与保护</h3>
        <label class="ew-field"><span>故事红线（每行一条）</span>
          <textarea v-model="redLines" class="ew-textarea" placeholder="哪些情节是你不愿看到的？"></textarea>
        </label>
        <div class="ew-field">
          <span>保护角色</span>
          <div v-if="characters.length" class="ew-row characters">
            <label v-for="e in characters" :key="e.entity_id" class="ew-check-inline">
              <input v-model="draft.protected_entity_ids" type="checkbox" :value="e.entity_id">{{ e.name }}
            </label>
          </div>
          <p v-else class="ew-note">等角色登场后，可以回来勾选想保护的人。</p>
        </div>

        <h3 class="ew-lead ew-block"><span v-if="onboarding" class="ew-pill is-accent">第 3 步</span> 自动编排设置</h3>
        <label class="ew-switch-row">
          <span class="ew-switch-text"><b>后台自动编排</b><span>关闭后，需要时可以手动排戏。</span></span>
          <input v-model="draft.auto_orchestrate" class="ew-switch" type="checkbox">
        </label>
        <div class="ew-fields">
          <label class="ew-field"><span>每隔几轮安排一次</span>
            <input v-model.number="draft.interval_rounds" type="number" min="1" required class="ew-input">
          </label>
          <label v-if="!onboarding" class="ew-field"><span>前 N 轮观察后再自动开演（填 0 立即开演）</span>
            <input v-model.number="draft.takeover_rounds" type="number" min="0" required class="ew-input">
          </label>
        </div>
        <template v-if="!onboarding">
          <label v-for="(name, key) in preferences" :key="key" class="ew-switch-row">
            <span class="ew-switch-text"><b>{{ name }}</b></span>
            <input v-model="draft[key]" class="ew-switch" type="checkbox">
          </label>
          <label class="ew-field"><span>导演的性格和说话方式</span>
            <textarea v-model="draft.persona_prompt" class="ew-textarea" placeholder="希望导演怎么和你商量？"></textarea>
          </label>
        </template>
        <div class="ew-row">
          <button type="submit" class="ew-btn ew-btn-primary" :disabled="busy">{{ onboarding ? '完成引导并开始' : '保存偏好' }}</button>
          <button v-if="!onboarding" type="button" class="ew-btn ew-btn-ghost" @click="resetSettings">取消更改</button>
        </div>
      </form>

      <template v-if="!onboarding">
        <DirectorCoCreate v-if="tab === '共创'" :key="chatId ?? ''" :rev-id="revId" :runtime="runtime" :busy="busy"
          @send-discussion="emit('send-discussion', $event)"
          @confirm-proposal="emit('confirm-proposal', $event)"
          @discard-proposal="emit('discard-proposal', $event)"
          @revoke-guide="emit('revoke-guide', $event)"
          @generate-inspirations="emit('generate-inspirations')"
          @adopt-inspiration="emit('adopt-inspiration', $event)"
          @swap-inspiration="emit('swap-inspiration', $event)"
          @snooze-inspiration="emit('snooze-inspiration', $event)"
          @save-note="emit('save-note', $event)" />
        <DirectorLedgerView v-else-if="tab === '账本'" :chat-id="chatId" :rev-id="revId" :ledger="ledger"
          :settings="settings" :immersive="immersive" :busy="busy" :entities="entities"
          @ledger-action="emit('ledger-action', $event)" />

        <template v-else>
          <form class="ew-card ew-stack" @submit.prevent="saveModel">
            <label class="ew-switch-row">
              <span class="ew-switch-text"><b>为导演单独选择模型</b><span>关闭后沿用主模型。</span></span>
              <input v-model="independent" class="ew-switch" type="checkbox">
            </label>
            <template v-if="independent">
              <label class="ew-field"><span>服务地址</span>
                <input v-model.trim="llm.baseUrl" class="ew-input" type="url" required autocomplete="off">
              </label>
              <label class="ew-field"><span>访问密钥</span>
                <input v-model="llm.apiKey" class="ew-input" type="password" autocomplete="new-password"
                  :placeholder="canReuseKey && keepKey ? '留空沿用已保存的密钥' : '按服务商要求填写'">
              </label>
              <p v-if="directorLlm?.apiKey && !canReuseKey" class="ew-note" role="status">接口地址已切换，请填写新服务商密钥；留空将不沿用旧密钥</p>
              <label v-if="canReuseKey && !llm.apiKey" class="ew-check-inline">
                <input v-model="keepKey" type="checkbox">沿用已保存的密钥
              </label>
              <div class="ew-field">
                <label for="ew-director-model">模型名称</label>
                <div class="ew-inline">
                  <input id="ew-director-model" v-model.trim="llm.model" class="ew-input" list="ew-director-models" required>
                  <datalist id="ew-director-models">
                    <option v-for="model in directorModels" :key="model" :value="model"></option>
                  </datalist>
                  <button type="button" class="ew-btn" :disabled="busy || !llm.baseUrl" @click="fetchModels">获取模型</button>
                </div>
              </div>
              <div class="ew-fields">
                <label class="ew-field"><span>创意温度（留空按场景自动调节）</span>
                  <input v-model.number="llm.temperature" class="ew-input" type="number" min="0" max="2" step="any" placeholder="0 到 2">
                </label>
                <label class="ew-field"><span>回复长度上限</span>
                  <input v-model.number="llm.maxTokens" class="ew-input" type="number" min="256" max="65536" required>
                </label>
                <label class="ew-field"><span>最长等待（毫秒）</span>
                  <input v-model.number="llm.timeoutMs" class="ew-input" type="number" min="5000" max="600000" placeholder="沿用默认">
                </label>
              </div>
            </template>
            <div class="ew-row">
              <button type="submit" class="ew-btn" :disabled="busy">保存模型设置</button>
              <button type="button" class="ew-btn ew-btn-ghost" @click="resetModel">取消更改</button>
            </div>
          </form>

          <section class="ew-card ew-stack">
            <h2 class="ew-slide-title">最近一次排戏</h2>
            <template v-if="trace">
              <p class="ew-prose">{{ report }}</p>
              <p v-if="trace.note && (!immersive || !settings.spoiler_hide_secrets)" class="ew-note">{{ trace.note }}</p>
              <div class="ew-row">
                <button type="button" class="ew-btn" @click="emit('copy-report', report)">复制脱敏报告</button>
                <span class="ew-muted">不含剧情原文、人物姓名或密钥。</span>
              </div>
            </template>
            <p v-else class="ew-note">还没有排戏记录。</p>
          </section>

          <section class="ew-card ew-stack">
            <h2 class="ew-slide-title">清空导演账本</h2>
            <p class="ew-note">本聊的导演账本、商议记录、灵感和纸条都会清空。</p>
            <div class="ew-row">
              <button v-if="!confirmingClear" type="button" class="ew-btn ew-btn-danger" :disabled="busy"
                @click="confirmingClear = true">清空账本</button>
              <template v-else>
                <button type="button" class="ew-btn ew-btn-danger" :disabled="busy"
                  @click="clearLedger">确认清空</button>
                <button type="button" class="ew-btn" @click="confirmingClear = false">取消</button>
              </template>
            </div>
          </section>
        </template>
      </template>
    </template>
  </div>
</template>

<style scoped>
.ew-director { font-variant-numeric: tabular-nums; }
.characters { max-height: 11rem; overflow-y: auto; overscroll-behavior: contain; }
#elsewhere-world-root .ew-director :deep(:is(button, summary, .ew-switch):focus-visible) {
  outline: 2px solid var(--ew-accent);
  outline-offset: 2px;
}
@media (pointer: coarse) {
  #elsewhere-world-root .ew-director :deep(:is(.ew-btn, .ew-chip, .ew-seg-pill, .ew-check-inline, summary)) { min-height: 44px; }
}
</style>
