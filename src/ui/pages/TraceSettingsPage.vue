<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type {
  AutonomyMode,
  ChatMeta,
  GlobalSettings,
  Revision,
  RunTrace,
  WorldbookTarget,
} from '@/storage/schema';
import type { LlmConfig } from '@/engine/llm-client';
import type { MemoryRuntimeConfig } from '@/memory/hybrid-retriever';
import type { WorldbookEntrySpec } from '@/projection/worldbook';

const props = defineProps<{
  chat: ChatMeta | null;
  revisions: Revision[];
  traces: RunTrace[];
  globalSettings: GlobalSettings;
  llmConfig: LlmConfig;
  memoryConfig: MemoryRuntimeConfig;
  worldbookPreview: WorldbookEntrySpec[];
  lastSkip: { time: number; floor?: number; reason: string } | null;
  modelCandidates: string[];
  fetchingModels: boolean;
  syncStatusText: string;
  syncConflict: { local_head: string | null; remote_head: string | null } | null;
  busy: boolean;
}>();

const emit = defineEmits<{
  (e: 'save-llm', cfg: LlmConfig): void;
  (e: 'save-memory-cfg', cfg: MemoryRuntimeConfig): void;
  (e: 'save-worldbook-target', target: WorldbookTarget): void;
  (e: 'save-preset', name: string, cfg: LlmConfig): void;
  (e: 'load-preset', name: string): void;
  (e: 'delete-preset', name: string): void;
  (e: 'fetch-models', cfg: LlmConfig): void;
  (e: 'save-switches', switches: ChatMeta['switches']): void;
  (e: 'checkout-rev', revId: string): void;
  (e: 'gc-orphans'): void;
  (e: 'export-chat'): void;
  (e: 'import-chat', file: File): void;
  (e: 'clear-chat'): void;
  (e: 'clear-traces'): void;
  (e: 'copy-report'): void;
  (e: 'sync-pull'): void;
  (e: 'sync-push', force?: boolean): void;
  (e: 'test-llm', cfg: LlmConfig): void;
}>();

const form = reactive<LlmConfig>({
  ...props.llmConfig,
  temperature: props.llmConfig.temperature ?? 0.3,
  maxTokens: props.llmConfig.maxTokens ?? 4096,
  timeoutMs: props.llmConfig.timeoutMs ?? 120_000,
});
const timeoutSeconds = ref(Math.round((form.timeoutMs ?? 120_000) / 1000));
const showKey = ref(false);
const presetName = ref('');
const selectedPreset = ref('');

const memForm = reactive({
  embBaseUrl: props.memoryConfig.embedding?.baseUrl ?? '',
  embApiKey: props.memoryConfig.embedding?.apiKey ?? '',
  embModel: props.memoryConfig.embedding?.model ?? '',
  decBaseUrl: props.memoryConfig.decisions?.baseUrl ?? '',
  decKeysRaw: props.memoryConfig.decisions?.keysRaw ?? '',
  decModel: props.memoryConfig.decisions?.model ?? '',
});
const showAdvanced = ref(false);
const confirmClear = ref(false);
const importInput = ref<HTMLInputElement | null>(null);
const previewTabByRun = reactive<Record<string, 's1req' | 's1res' | 's2req' | 's2delta' | ''>>({});

const presetNames = computed(() => Object.keys(props.globalSettings.presets ?? {}));
const stripTagsText = computed(() => (props.chat?.switches.strip_tags ?? []).join(', '));
const wbTotalChars = computed(() =>
  props.worldbookPreview.reduce((sum, e) => sum + e.content.length, 0),
);

const autonomyOptions: Array<{ value: AutonomyMode; label: string }> = [
  { value: 'calm', label: '静水' },
  { value: 'living', label: '活水' },
  { value: 'wild', label: '野生' },
];

watch(
  () => props.llmConfig,
  (v) => {
    Object.assign(form, {
      ...v,
      temperature: v.temperature ?? 0.3,
      maxTokens: v.maxTokens ?? 4096,
      timeoutMs: v.timeoutMs ?? 120_000,
    });
    timeoutSeconds.value = Math.round((v.timeoutMs ?? 120_000) / 1000);
  },
  { deep: true },
);

watch(
  () => props.memoryConfig,
  (v) => {
    memForm.embBaseUrl = v.embedding?.baseUrl ?? '';
    memForm.embApiKey = v.embedding?.apiKey ?? '';
    memForm.embModel = v.embedding?.model ?? '';
    memForm.decBaseUrl = v.decisions?.baseUrl ?? '';
    memForm.decKeysRaw = v.decisions?.keysRaw ?? '';
    memForm.decModel = v.decisions?.model ?? '';
  },
  { deep: true },
);

function currentLlmPayload(): LlmConfig {
  const sec = Math.max(5, Math.min(300, Math.round(Number(timeoutSeconds.value) || 120)));
  return {
    baseUrl: form.baseUrl.trim(),
    apiKey: form.apiKey,
    model: form.model.trim(),
    temperature: Math.max(0, Math.min(2, Number(form.temperature ?? 0.3))),
    maxTokens: Math.max(256, Math.min(32768, Math.round(Number(form.maxTokens ?? 4096)))),
    timeoutMs: sec * 1000,
  };
}

function saveMem(): void {
  emit('save-memory-cfg', {
    embedding:
      memForm.embBaseUrl.trim() && memForm.embModel.trim()
        ? { baseUrl: memForm.embBaseUrl, apiKey: memForm.embApiKey, model: memForm.embModel }
        : undefined,
    decisions:
      memForm.decBaseUrl.trim() && memForm.decModel.trim()
        ? { baseUrl: memForm.decBaseUrl, keysRaw: memForm.decKeysRaw, model: memForm.decModel }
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
  const prompt = t.stage2_turns.reduce((s, x) => s + x.usage.prompt, 0);
  const cached = t.stage2_turns.reduce((s, x) => s + x.usage.cached, 0);
  if (!prompt) return '—';
  return `${Math.round((cached / prompt) * 100)}% (${cached}/${prompt})`;
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

function updateSwitch<K extends keyof ChatMeta['switches']>(
  key: K,
  value: ChatMeta['switches'][K],
) {
  if (!props.chat) return;
  emit('save-switches', { ...props.chat.switches, [key]: value });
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
  if (tab === 's2req') return t.stage2_preview?.turn0_request ?? '（无记录）';
  if (tab === 's2delta') return t.stage2_preview?.final_delta ?? '（无记录）';
  return '';
}

function confirmClearChat(): void {
  confirmClear.value = false;
  emit('clear-chat');
}
</script>

<template>
  <div class="ew-page">
    <!-- 1. 主接口与预设 -->
    <div class="ew-card">
      <h3>主接口与预设</h3>
      <div class="ew-row" style="margin-bottom: 8px">
        <input
          v-model="presetName"
          class="ew-input"
          style="max-width: 180px"
          placeholder="新预设名（如 DeepSeek）"
          @keyup.enter="onSavePreset"
        />
        <button class="ew-btn" @click="onSavePreset">存为预设</button>
        <template v-if="presetNames.length">
          <select v-model="selectedPreset" class="ew-input" style="max-width: 160px">
            <option value="">选择预设…</option>
            <option v-for="name in presetNames" :key="name" :value="name">{{ name }}</option>
          </select>
          <button class="ew-btn" :disabled="!selectedPreset" @click="emit('load-preset', selectedPreset)">
            加载
          </button>
          <button class="ew-btn" :disabled="!selectedPreset" @click="emit('delete-preset', selectedPreset); selectedPreset = ''">
            删除
          </button>
        </template>
      </div>

      <div class="ew-grid" style="margin-bottom: 8px">
        <label>
          <span class="ew-muted">Base URL</span>
          <input v-model="form.baseUrl" class="ew-input" placeholder="https://api.deepseek.com/v1" />
        </label>
        <label>
          <span class="ew-muted">API Key</span>
          <div class="ew-row" style="gap: 4px; flex-wrap: nowrap">
            <input v-model="form.apiKey" :type="showKey ? 'text' : 'password'" class="ew-input" placeholder="sk-..." />
            <button type="button" class="ew-btn" @click="showKey = !showKey">{{ showKey ? '隐' : '显' }}</button>
          </div>
        </label>
        <label>
          <span class="ew-muted">模型名</span>
          <div class="ew-row" style="gap: 4px; flex-wrap: nowrap">
            <input v-model="form.model" class="ew-input" placeholder="deepseek-chat" />
            <button
              type="button"
              class="ew-btn"
              :disabled="fetchingModels"
              @click="emit('fetch-models', currentLlmPayload())"
            >
              {{ fetchingModels ? '…' : '列表' }}
            </button>
          </div>
        </label>
      </div>

      <div v-if="modelCandidates.length" class="ew-row" style="margin-bottom: 8px">
        <span class="ew-muted">候选模型：</span>
        <select
          class="ew-input"
          style="max-width: 280px"
          :value="form.model"
          @change="form.model = ($event.target as HTMLSelectElement).value"
        >
          <option v-for="m in modelCandidates" :key="m" :value="m">{{ m }}</option>
        </select>
      </div>

      <div class="ew-grid" style="margin-bottom: 10px">
        <label>
          <span class="ew-muted">温度 (0~2)</span>
          <input v-model.number="form.temperature" type="number" step="0.05" min="0" max="2" class="ew-input" />
        </label>
        <label>
          <span class="ew-muted">Max Tokens</span>
          <input v-model.number="form.maxTokens" type="number" step="256" min="256" max="32768" class="ew-input" />
        </label>
        <label>
          <span class="ew-muted">超时（秒）</span>
          <input v-model.number="timeoutSeconds" type="number" min="5" max="300" class="ew-input" />
        </label>
      </div>

      <div class="ew-row">
        <button class="ew-btn ew-btn-primary" @click="emit('save-llm', currentLlmPayload())">保存主接口</button>
        <button class="ew-btn" @click="emit('test-llm', currentLlmPayload())">测试连接</button>
      </div>
    </div>

    <!-- 2. 更新规则、世界书与模块开关 -->
    <div v-if="chat" class="ew-card">
      <h3>更新规则、世界书与模块开关</h3>
      <div class="ew-row" style="gap: 14px; margin-bottom: 10px">
        <label class="ew-row">
          <input type="checkbox" :checked="chat.switches.auto_update" @change="updateSwitch('auto_update', ($event.target as HTMLInputElement).checked)" />
          自动更新
        </label>
        <label class="ew-row">
          <input type="checkbox" :checked="chat.switches.lag_one_floor" @change="updateSwitch('lag_one_floor', ($event.target as HTMLInputElement).checked)" />
          慢一步（N-1 层）
        </label>
        <label class="ew-row">
          <input type="checkbox" :checked="chat.switches.stance" @change="updateSwitch('stance', ($event.target as HTMLInputElement).checked)" />
          立场单轴
        </label>
        <label class="ew-row">
          <input type="checkbox" :checked="chat.switches.faction_turn" @change="updateSwitch('faction_turn', ($event.target as HTMLInputElement).checked)" />
          势力博弈回合
        </label>
        <label class="ew-row">
          <input type="checkbox" :checked="chat.switches.backstage_theater" @change="updateSwitch('backstage_theater', ($event.target as HTMLInputElement).checked)" />
          隔离小剧场
        </label>
        <label class="ew-row">
          <input type="checkbox" :checked="chat.switches.physiology" @change="updateSwitch('physiology', ($event.target as HTMLInputElement).checked)" />
          女性生理监测
        </label>
      </div>

      <div class="ew-grid" style="margin-bottom: 10px">
        <label>
          <span class="ew-muted">每 N 条回复更新</span>
          <input
            type="number"
            min="1"
            max="20"
            class="ew-input"
            :value="chat.switches.update_every_n"
            @change="updateSwitch('update_every_n', Math.max(1, Math.min(20, Number(($event.target as HTMLInputElement).value) || 1)))"
          />
        </label>
        <label>
          <span class="ew-muted">最小字数闸（0=不限）</span>
          <input
            type="number"
            min="0"
            max="5000"
            class="ew-input"
            :value="chat.switches.min_reply_chars"
            @change="updateSwitch('min_reply_chars', Math.max(0, Math.min(5000, Number(($event.target as HTMLInputElement).value) || 0)))"
          />
        </label>
        <label>
          <span class="ew-muted">主脑轮数上限</span>
          <input
            type="number"
            min="2"
            max="12"
            class="ew-input"
            :value="chat.switches.max_turns"
            @change="updateSwitch('max_turns', Math.max(2, Math.min(12, Number(($event.target as HTMLInputElement).value) || 8)))"
          />
        </label>
        <label>
          <span class="ew-muted">世界信息注入方式</span>
          <select
            class="ew-input"
            :value="globalSettings.worldbook_target"
            @change="emit('save-worldbook-target', ($event.target as HTMLSelectElement).value as WorldbookTarget)"
          >
            <option value="memory">原生内存注入（推荐，不写世界书文件）</option>
            <option value="chat">当前聊天世界书（供第三方插件读取）</option>
            <option value="char_primary">角色卡主世界书（供第三方插件读取）</option>
            <option value="off">关闭注入</option>
          </select>
        </label>
        <label>
          <span class="ew-muted">幕后自主度</span>
          <div class="ew-row" style="gap: 4px">
            <button
              v-for="opt in autonomyOptions"
              :key="opt.value"
              type="button"
              class="ew-btn"
              :class="{ 'ew-btn-primary': chat.switches.autonomy === opt.value }"
              @click="updateSwitch('autonomy', opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </label>
        <label>
          <span class="ew-muted">过滤标签（逗号分隔）</span>
          <input
            class="ew-input"
            :value="stripTagsText"
            placeholder="think, thought, aftertalk"
            @change="updateStripTags(($event.target as HTMLInputElement).value)"
          />
        </label>
      </div>
    </div>

    <!-- 3. 快照与数据管理 -->
    <div v-if="chat" class="ew-card">
      <div class="ew-between" style="margin-bottom: 8px">
        <h3 style="margin: 0">快照与数据管理（{{ revisions.length }} 个快照）</h3>
        <div class="ew-row">
          <button class="ew-btn" :disabled="busy" @click="emit('gc-orphans')">清理孤儿分支</button>
          <button class="ew-btn" @click="emit('export-chat')">导出 JSON</button>
          <button class="ew-btn" :disabled="busy" @click="importInput?.click()">导入 JSON</button>
          <input ref="importInput" type="file" accept="application/json" style="display: none" @change="onFileChange" />
          <button v-if="!confirmClear" class="ew-btn ew-btn-danger" :disabled="busy" @click="confirmClear = true">
            清空本聊
          </button>
          <template v-else>
            <button class="ew-btn ew-btn-danger" :disabled="busy" @click="confirmClearChat">确认清空</button>
            <button class="ew-btn" @click="confirmClear = false">取消</button>
          </template>
        </div>
      </div>
      <p v-if="revisions.length === 0" class="ew-muted" style="margin: 0">暂无快照。</p>
      <div v-else style="max-height: 200px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px">
        <div
          v-for="rev in revisions"
          :key="rev.rev_id"
          class="ew-between"
          style="padding: 6px 8px; border-radius: 6px; background: var(--ew-panel)"
        >
          <div class="ew-muted">
            <strong style="color: var(--ew-text)">第 {{ rev.floor }} 楼</strong>
            · swipe {{ rev.swipe_id }}
            · {{ rev.story_time || '无时刻' }}
            <span class="ew-pill" style="margin-left: 6px">{{ rev.stage2_status }}</span>
            <span v-if="rev.rev_id === chat.head_rev_id" class="ew-pill is-accent" style="margin-left: 4px">
              HEAD
            </span>
          </div>
          <button
            v-if="rev.rev_id !== chat.head_rev_id"
            class="ew-btn"
            :disabled="busy"
            @click="emit('checkout-rev', rev.rev_id)"
          >
            切到此快照
          </button>
        </div>
      </div>
    </div>

    <!-- 4. 三路记忆增强与 ST Files 同步 -->
    <div class="ew-card">
      <div class="ew-between">
        <h3 style="margin: 0">三路记忆增强与跨端同步</h3>
        <button class="ew-btn" @click="showAdvanced = !showAdvanced">
          {{ showAdvanced ? '收起' : '展开配置' }}
        </button>
      </div>
      <div v-if="showAdvanced" style="margin-top: 10px; display: flex; flex-direction: column; gap: 10px">
        <div class="ew-grid">
          <label>
            <span class="ew-muted">Embedding URL</span>
            <input v-model="memForm.embBaseUrl" class="ew-input" placeholder="https://api.siliconflow.cn/v1" />
          </label>
          <label>
            <span class="ew-muted">Embedding Key</span>
            <input v-model="memForm.embApiKey" type="password" class="ew-input" placeholder="sk-..." />
          </label>
          <label>
            <span class="ew-muted">Embedding 模型</span>
            <input v-model="memForm.embModel" class="ew-input" placeholder="BAAI/bge-m3" />
          </label>
        </div>
        <div class="ew-grid">
          <label>
            <span class="ew-muted">Decisions URL</span>
            <input v-model="memForm.decBaseUrl" class="ew-input" placeholder="https://generativelanguage.googleapis.com" />
          </label>
          <label>
            <span class="ew-muted">Decisions 模型</span>
            <input v-model="memForm.decModel" class="ew-input" placeholder="gemini-decision-1" />
          </label>
          <label>
            <span class="ew-muted">Decisions Key 池（支持多行 / 逗号 / # 注释）</span>
            <textarea v-model="memForm.decKeysRaw" class="ew-input" rows="2" placeholder="key1&#10;key2" />
          </label>
        </div>
        <div>
          <button class="ew-btn ew-btn-primary" @click="saveMem">保存记忆增强配置</button>
        </div>
        <div v-if="chat" style="border-top: 1px solid var(--ew-border); padding-top: 10px">
          <div class="ew-row" style="margin-bottom: 6px">
            <button class="ew-btn" @click="emit('sync-pull')">从远端拉取</button>
            <button class="ew-btn" @click="emit('sync-push', false)">推送到远端</button>
            <span class="ew-muted">{{ syncStatusText || '未同步' }}</span>
          </div>
          <div v-if="syncConflict" class="ew-progress">
            检测到双端离线分叉（本地 {{ syncConflict.local_head }} / 远端 {{ syncConflict.remote_head }}），已阻止静默覆盖：
            <div class="ew-row" style="margin-top: 6px">
              <button class="ew-btn" @click="emit('sync-pull')">以远端为准</button>
              <button class="ew-btn ew-btn-danger" @click="emit('sync-push', true)">强制覆盖远端</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 5. 运行日志与排障 -->
    <div class="ew-card">
      <div class="ew-between" style="margin-bottom: 8px">
        <h3 style="margin: 0">运行日志与排障（最近 {{ traces.length }} 条）</h3>
        <div class="ew-row">
          <button class="ew-btn" @click="emit('copy-report')">复制排障报告</button>
          <button class="ew-btn" @click="emit('clear-traces')">清空日志</button>
        </div>
      </div>

      <div v-if="lastSkip" class="ew-progress" style="margin-bottom: 8px">
        最近自动跳过（{{ fmtTime(lastSkip.time) }}
        <span v-if="lastSkip.floor !== undefined"> · 第 {{ lastSkip.floor }} 楼</span>）：{{ lastSkip.reason }}
      </div>

      <details class="ew-card" style="background: var(--ew-panel); margin-bottom: 8px">
        <summary style="cursor: pointer">
          当前注入预览（{{ worldbookPreview.length }} 条 · {{ wbTotalChars }} 字）
        </summary>
        <div v-if="worldbookPreview.length === 0" class="ew-muted" style="margin-top: 6px">当前无世界书条目。</div>
        <div v-else style="margin-top: 6px; display: flex; flex-direction: column; gap: 6px">
          <div v-for="entry in worldbookPreview" :key="entry.id">
            <div class="ew-muted">
              <strong style="color: var(--ew-text)">{{ entry.comment }}</strong>
              · {{ entry.constant ? '蓝灯常驻' : `绿灯 [${entry.keys.join('/')}]` }}
            </div>
            <pre style="margin: 2px 0 0; white-space: pre-wrap; font-size: 12px">{{ entry.content }}</pre>
          </div>
        </div>
      </details>

      <p v-if="traces.length === 0" class="ew-muted" style="margin: 0">暂无运行记录。</p>
      <div v-else style="display: flex; flex-direction: column; gap: 10px">
        <details v-for="t in traces" :key="t.run_id" class="ew-card" style="background: var(--ew-panel)">
          <summary class="ew-between" style="cursor: pointer">
            <span>
              第 {{ t.floor }} 楼<span v-if="t.swipe_id !== undefined"> (s{{ t.swipe_id }})</span>
              · {{ t.duration_ms }}ms · Stage 2 {{ t.stage2_turns.length }} 轮
              <span v-if="t.model" class="ew-muted"> · {{ t.model }}</span>
              <span class="ew-pill" style="margin-left: 6px">{{ t.memory_mode }}</span>
            </span>
            <span class="ew-muted">缓存命中：{{ cacheRate(t) }}</span>
          </summary>
          <div style="margin-top: 8px; display: flex; flex-direction: column; gap: 4px">
            <div class="ew-muted">
              Stage 1 token: prompt={{ t.stage1_usage.prompt }}, completion={{ t.stage1_usage.completion }}
            </div>
            <div v-for="turn in t.stage2_turns" :key="turn.turn" class="ew-muted">
              T{{ turn.turn }} [{{ turn.kind }}] {{ turn.llm_ms }}ms · cached={{ turn.usage.cached }}/{{ turn.usage.prompt }}
              <span v-if="turn.calls.length">
                → {{ turn.calls.map((c) => `${c.name}(${c.summary})`).join(' · ') }}
              </span>
            </div>
            <div v-if="t.notes && t.notes.length" class="ew-muted">
              规则备注：{{ t.notes.join('；') }}
            </div>
            <div v-if="t.degrade_reasons.length" style="color: var(--ew-warn); font-size: 12px">
              降级：{{ t.degrade_reasons.join('；') }}
            </div>
            <div v-if="t.error" style="color: var(--ew-danger); font-size: 12px">
              错误：{{ t.error }}
            </div>
            <div class="ew-row" style="margin-top: 4px">
              <button
                v-if="t.stage1_preview"
                class="ew-btn"
                :class="{ 'ew-btn-primary': previewTabByRun[t.run_id] === 's1req' }"
                @click="previewTabByRun[t.run_id] = previewTabByRun[t.run_id] === 's1req' ? '' : 's1req'"
              >
                S1 请求
              </button>
              <button
                v-if="t.stage1_preview"
                class="ew-btn"
                :class="{ 'ew-btn-primary': previewTabByRun[t.run_id] === 's1res' }"
                @click="previewTabByRun[t.run_id] = previewTabByRun[t.run_id] === 's1res' ? '' : 's1res'"
              >
                S1 响应
              </button>
              <button
                v-if="t.stage2_preview"
                class="ew-btn"
                :class="{ 'ew-btn-primary': previewTabByRun[t.run_id] === 's2req' }"
                @click="previewTabByRun[t.run_id] = previewTabByRun[t.run_id] === 's2req' ? '' : 's2req'"
              >
                S2 底座
              </button>
              <button
                v-if="t.stage2_preview"
                class="ew-btn"
                :class="{ 'ew-btn-primary': previewTabByRun[t.run_id] === 's2delta' }"
                @click="previewTabByRun[t.run_id] = previewTabByRun[t.run_id] === 's2delta' ? '' : 's2delta'"
              >
                S2 Delta
              </button>
            </div>
            <pre
              v-if="previewTabByRun[t.run_id]"
              style="margin: 4px 0 0; max-height: 220px; overflow: auto; white-space: pre-wrap; font-size: 11px; padding: 8px; border-radius: 6px; background: var(--ew-bg)"
            >{{ previewContent(t) }}</pre>
          </div>
        </details>
      </div>
    </div>
  </div>
</template>
