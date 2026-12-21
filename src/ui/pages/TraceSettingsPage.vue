<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import type { ChatMeta, RunTrace } from '@/storage/schema';
import type { LlmConfig } from '@/engine/llm-client';
import type { MemoryRuntimeConfig } from '@/memory/hybrid-retriever';

const props = defineProps<{
  chat: ChatMeta | null;
  traces: RunTrace[];
  llmConfig: LlmConfig;
  memoryConfig: MemoryRuntimeConfig;
  syncStatusText: string;
  syncConflict: { local_head: string | null; remote_head: string | null } | null;
}>();

const emit = defineEmits<{
  (e: 'save-llm', cfg: LlmConfig): void;
  (e: 'save-memory-cfg', cfg: MemoryRuntimeConfig): void;
  (e: 'save-switches', switches: ChatMeta['switches']): void;
  (e: 'sync-pull'): void;
  (e: 'sync-push', force?: boolean): void;
  (e: 'test-llm', cfg: LlmConfig): void;
}>();

const form = reactive<LlmConfig>({ ...props.llmConfig });
const memForm = reactive({
  embBaseUrl: props.memoryConfig.embedding?.baseUrl ?? '',
  embApiKey: props.memoryConfig.embedding?.apiKey ?? '',
  embModel: props.memoryConfig.embedding?.model ?? '',
  decBaseUrl: props.memoryConfig.decisions?.baseUrl ?? '',
  decKeysRaw: props.memoryConfig.decisions?.keysRaw ?? '',
  decModel: props.memoryConfig.decisions?.model ?? '',
});
const showAdvanced = ref(false);

watch(
  () => props.llmConfig,
  (v) => Object.assign(form, v),
  { deep: true },
);

function saveMem(): void {
  emit('save-memory-cfg', {
    embedding: memForm.embBaseUrl.trim() && memForm.embModel.trim()
      ? { baseUrl: memForm.embBaseUrl, apiKey: memForm.embApiKey, model: memForm.embModel }
      : undefined,
    decisions: memForm.decBaseUrl.trim() && memForm.decModel.trim()
      ? { baseUrl: memForm.decBaseUrl, keysRaw: memForm.decKeysRaw, model: memForm.decModel }
      : undefined,
  });
}

function cacheRate(t: RunTrace): string {
  const prompt = t.stage2_turns.reduce((s, x) => s + x.usage.prompt, 0);
  const cached = t.stage2_turns.reduce((s, x) => s + x.usage.cached, 0);
  if (!prompt) return '—';
  return `${Math.round((cached / prompt) * 100)}% (${cached}/${prompt})`;
}

function updateSwitch<K extends keyof ChatMeta['switches']>(
  key: K,
  value: ChatMeta['switches'][K],
) {
  if (!props.chat) return;
  emit('save-switches', { ...props.chat.switches, [key]: value });
}
</script>

<template>
  <div class="ew-page">
    <div class="ew-card">
      <h3>主接口配置（OpenAI 兼容，推荐支持前缀缓存的模型）</h3>
      <div class="ew-grid" style="margin-bottom: 10px">
        <label>
          <span class="ew-muted">Base URL</span>
          <input v-model="form.baseUrl" class="ew-input" placeholder="https://api.deepseek.com/v1" />
        </label>
        <label>
          <span class="ew-muted">API Key</span>
          <input v-model="form.apiKey" type="password" class="ew-input" placeholder="sk-..." />
        </label>
        <label>
          <span class="ew-muted">模型名</span>
          <input v-model="form.model" class="ew-input" placeholder="deepseek-chat" />
        </label>
      </div>
      <div class="ew-row">
        <button class="ew-btn ew-btn-primary" @click="emit('save-llm', { ...form })">保存主接口</button>
        <button class="ew-btn" @click="emit('test-llm', { ...form })">测试连接</button>
      </div>
    </div>

    <div class="ew-card">
      <div class="ew-between">
        <h3 style="margin: 0">三路记忆增强接口（L2 Embedding / L3 Decisions，留空自动降级）</h3>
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
      </div>
    </div>

    <div v-if="chat" class="ew-card">
      <h3>当前聊天开关</h3>
      <div class="ew-row" style="gap: 14px">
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
          隔离双人小剧场（自动）
        </label>
        <label class="ew-row">
          <input type="checkbox" :checked="chat.switches.physiology" @change="updateSwitch('physiology', ($event.target as HTMLInputElement).checked)" />
          女性生理监测
        </label>
        <label class="ew-row">
          <span class="ew-muted">主脑上限</span>
          <input
            type="number"
            min="2"
            max="12"
            class="ew-input"
            style="width: 64px"
            :value="chat.switches.max_turns"
            @change="updateSwitch('max_turns', Math.max(2, Math.min(12, Number(($event.target as HTMLInputElement).value) || 8)))"
          />
        </label>
      </div>
    </div>

    <div v-if="chat" class="ew-card">
      <h3>ST Files 跨端增量同步</h3>
      <div class="ew-row" style="margin-bottom: 8px">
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

    <div class="ew-card">
      <h3>Agent 推演轨迹（最近 {{ traces.length }} 条）</h3>
      <p v-if="traces.length === 0" class="ew-muted" style="margin: 0">暂无运行记录。</p>
      <div v-else style="display: flex; flex-direction: column; gap: 10px">
        <details v-for="t in traces" :key="t.run_id" class="ew-card" style="background: var(--ew-panel)">
          <summary class="ew-between" style="cursor: pointer">
            <span>
              第 {{ t.floor }} 楼 · {{ t.duration_ms }}ms · Stage 2 {{ t.stage2_turns.length }} 轮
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
            <div v-if="t.degrade_reasons.length" style="color: var(--ew-warn); font-size: 12px">
              降级：{{ t.degrade_reasons.join('；') }}
            </div>
            <div v-if="t.error" style="color: var(--ew-danger); font-size: 12px">
              错误：{{ t.error }}
            </div>
          </div>
        </details>
      </div>
    </div>
  </div>
</template>
