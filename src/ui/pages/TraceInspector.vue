<script setup lang="ts">
import { computed, reactive, watch } from 'vue';
import type { ChatMeta, MemoryMode, MemoryRecord, RunTrace } from '@/storage/schema';
import type { WorldbookEntrySpec } from '@/projection/worldbook';
import { memoryKindLabel, MEMORY_SOURCE_LABEL, MEMORY_MODE_LABEL, recallCounts, toolLabel } from '../labels';

export type RecallPreview = {
  at: number;
  mode: MemoryMode;
  degradeReasons: string[];
  chronicleIndexCount: number;
  fixedIds: string[];
  recalledMemories: MemoryRecord[];
  semanticGreenlightHits?: { comment: string; score: number }[];
};

const props = defineProps<{
  chat: ChatMeta | null;
  traces: RunTrace[];
  immersive: boolean;
  pluginEnabled: boolean;
  worldbookPreview: WorldbookEntrySpec[];
  lastRecall: RecallPreview | null;
  recallRefreshing: boolean;
  lastSkip: { time: number; floor?: number; reason: string } | null;
}>();
const emit = defineEmits<{ refresh: []; copy: []; clear: [] }>();

type PreviewTab = 's1req' | 's1res' | 's2req' | 's2delta' | 's2hot';
const previewTabByRun = reactive<Record<string, PreviewTab | ''>>({});
watch([() => props.chat?.chat_id, () => props.immersive], () => {
  for (const key of Object.keys(previewTabByRun)) delete previewTabByRun[key];
});

function usage(trace: RunTrace) {
  let { prompt, cached, completion } = trace.stage1_usage;
  for (const turn of trace.stage2_turns) {
    prompt += turn.usage.prompt;
    cached += turn.usage.cached;
    completion += turn.usage.completion;
  }
  return { prompt, cached, completion };
}
const cumulativeStats = computed(() => {
  const runs = props.traces.length;
  let prompt = 0, cached = 0, completion = 0, totalMs = 0;
  for (const t of props.traces) {
    const tokens = usage(t);
    prompt += tokens.prompt;
    cached += tokens.cached;
    completion += tokens.completion;
    totalMs += t.duration_ms;
  }
  const hitRate = prompt ? Math.round(cached / prompt * 100) : 0;
  const avgMs = runs ? Math.round(totalMs / runs) : 0;
  return { runs, prompt, completion, hitRate, avgMs };
});
function cacheRate(t: RunTrace): string {
  const { prompt, cached } = usage(t);
  if (!prompt) return '—';
  return `${Math.round((cached / prompt) * 100)}%`;
}

const wbTotalChars = computed(() =>
  props.worldbookPreview.reduce((sum, e) => sum + e.content.length, 0),
);
const recallFixedSet = computed(() => new Set(props.lastRecall?.fixedIds ?? []));

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

function fmtDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${ms} 毫秒`;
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

function togglePreview(runId: string, tab: PreviewTab): void {
  previewTabByRun[runId] = previewTabByRun[runId] === tab ? '' : tab;
}

function stage2Class(t: RunTrace): string {
  if (t.error) return 'is-bad';
  if (t.degrade_reasons.length) return 'is-warn';
  return 'is-ok';
}
</script>

<template>
  <section class="ew-set">
    <div class="ew-set-head">
      <h2>运行记录</h2>
      <p>查看每轮推演耗时、缓存使用情况和遇到的问题。</p>
    </div>
    <div class="ew-set-body">
      <div class="ew-row">
        <button
          type="button"
          class="ew-btn"
          :disabled="!pluginEnabled || !chat || recallRefreshing"
          @click="emit('refresh')"
        >
          {{ recallRefreshing ? '召回中…' : '刷新本轮召回' }}
        </button>
        <button type="button" class="ew-btn" @click="emit('copy')">复制排障报告</button>
        <button type="button" class="ew-btn ew-btn-ghost" @click="emit('clear')">清空日志</button>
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
        彼方世界已暂停，暂时不会调用模型或向对话添加世界书内容。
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
          本轮找回的记忆（{{ lastRecall ? recallCounts(lastRecall.recalledMemories) : '尚未触发' }}）
          <template v-if="lastRecall">
            · {{ MEMORY_MODE_LABEL[lastRecall.mode] }} · {{ fmtTime(lastRecall.at) }}
          </template>
        </summary>
        <div class="ew-preview-body">
          <p v-if="!lastRecall" class="ew-empty">
            发送消息前会自动查找相关记忆，也可以点「刷新本轮召回」提前查看。下方按楼层列出幕后推演记录。
          </p>
          <template v-else>
            <p class="ew-note">
              纪要和其他记忆分别计数，按剧情顺序列出。另有 {{ lastRecall.chronicleIndexCount }} 条目录，铭刻单独常驻。
            </p>
            <p v-if="lastRecall.degradeReasons.length" class="ew-turn-log is-warn">
              记忆查找受限：{{ lastRecall.degradeReasons.join('；') }}
            </p>
            <div
              v-if="lastRecall.semanticGreenlightHits?.length"
              class="ew-recall-item"
            >
              <div class="ew-rev-meta">
                <span class="ew-pill is-accent">按意思找到的条目</span>
                <span class="ew-muted">
                  这次还找到了 {{ lastRecall.semanticGreenlightHits.length }} 条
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
              这次没有找到其他相关记忆。
            </p>
            <div v-for="m in lastRecall.recalledMemories" :key="m.memory_id" class="ew-recall-item">
              <div class="ew-rev-meta">
                <span class="ew-pill" :class="recallFixedSet.has(m.memory_id) ? 'is-ok' : 'is-accent'">
                  {{ recallFixedSet.has(m.memory_id) ? '近期记忆' : '相关记忆' }}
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
        <summary>当前世界书预览（{{ worldbookPreview.length }} 条 · {{ wbTotalChars }} 字）</summary>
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
          <span v-if="t.swipe_id" class="ew-muted">重新生成 {{ t.swipe_id }}</span>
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
              ｜幕后推演 {{ t.stage2_model }}</template>
          </p>
          <div class="ew-turn-log">
            <b>{{ t.floor === 0 && t.stage2_turns.length === 0 ? '首次建档' : '现场书记员' }}</b>
            输入 {{ t.stage1_usage.prompt }} · 输出 {{ t.stage1_usage.completion }} · 命中缓存
            {{ t.stage1_usage.cached }}/{{ t.stage1_usage.prompt }}
            <template v-if="t.stage1_usage.prompt > 0">
              （{{ Math.round((t.stage1_usage.cached / t.stage1_usage.prompt) * 100) }}%）
            </template>
          </div>
          <div v-for="turn in t.stage2_turns" :key="turn.turn" class="ew-turn-log">
            <b>幕后第 {{ turn.turn }} 轮</b>
            {{ fmtDuration(turn.llm_ms) }} · 命中缓存 {{ turn.usage.cached }}/{{ turn.usage.prompt }}
            <span v-if="turn.calls.length">
              调用了 {{ turn.calls.map((c) => `${toolLabel(c.name)}（${c.summary}）`).join('、') }}
            </span>
          </div>
          <div v-if="t.notes && t.notes.length" class="ew-turn-log">规则备注：{{ t.notes.join('；') }}</div>
          <div v-if="t.degrade_reasons.length" class="ew-turn-log is-warn">
            推演受限：{{ t.degrade_reasons.join('；') }}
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
            <button v-if="!immersive && t.stage2_preview" type="button" class="ew-btn ew-btn-sm" :aria-pressed="previewTabByRun[t.run_id] === 's2req'" @click="togglePreview(t.run_id, 's2req')">幕后请求</button>
            <button v-if="!immersive && t.stage2_preview?.hot_memories" type="button" class="ew-btn ew-btn-sm" :aria-pressed="previewTabByRun[t.run_id] === 's2hot'" @click="togglePreview(t.run_id, 's2hot')">幕后记忆 ({{ t.stage2_preview.hot_memories.length }})</button>
            <button v-if="!immersive && t.stage2_preview" type="button" class="ew-btn ew-btn-sm" :aria-pressed="previewTabByRun[t.run_id] === 's2delta'" @click="togglePreview(t.run_id, 's2delta')">幕后变更</button>
          </div>
          <pre v-if="previewTabByRun[t.run_id]">{{ previewContent(t) }}</pre>
        </div>
      </details>
    </div>
  </section>
</template>
