<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { WorldEngine } from '@/engine/pipeline';
import { createOpenAiCaller, type LlmConfig } from '@/engine/llm-client';
import type { MemoryRuntimeConfig } from '@/memory/hybrid-retriever';
import { collectAncestorRevIds } from '@/storage/repository';
import { createStFilesTransport, syncChatPull, syncChatPush } from '@/storage/sync';
import type { ChatMeta, EntityRecord, MemoryRecord, Revision, RunTrace, SceneRecord } from '@/storage/schema';
import {
  fillChatInput,
  loadLlmConfig,
  loadMemoryConfig,
  readCurrentChatContext,
  saveLlmConfig,
  saveMemoryConfig,
  subscribeHostEvents,
} from '@/host/st-host';
import NowPage from './pages/NowPage.vue';
import CharactersPage from './pages/CharactersPage.vue';
import WorldPage from './pages/WorldPage.vue';
import GraphMemoryPage from './pages/GraphMemoryPage.vue';
import TraceSettingsPage from './pages/TraceSettingsPage.vue';

const props = defineProps<{ engine: WorldEngine }>();

type TabId = 'now' | 'characters' | 'world' | 'graph' | 'trace';
const open = ref(false);
const activeTab = ref<TabId>('now');
const immersive = ref(true);
const busy = ref(false);
const progressText = ref('');
const llmConfig = ref<LlmConfig>(loadLlmConfig());
const memoryConfig = ref<MemoryRuntimeConfig>(loadMemoryConfig());
const syncStatusText = ref('');
const syncConflict = ref<{ local_head: string | null; remote_head: string | null } | null>(null);

const chat = ref<ChatMeta | null>(null);
const revision = ref<Revision | null>(null);
const memories = ref<MemoryRecord[]>([]);
const scenes = ref<SceneRecord[]>([]);
const traces = ref<RunTrace[]>([]);

let abortCtrl: AbortController | null = null;
const syncTransport = createStFilesTransport();

const hasUnreadReach = computed(() =>
  (revision.value?.snapshot.entities ?? []).some(
    (e) => e.kind === 'npc' && e.status === 'active' && Boolean(e.state.proactive_reach),
  ),
);

async function refresh(): Promise<void> {
  const ctx = readCurrentChatContext();
  if (!ctx) return;
  const meta = await props.engine.ensureChat(ctx.chatId, ctx.title);
  chat.value = meta;
  const revs = await props.engine.repo.listRevisions(ctx.chatId);
  const head = meta.head_rev_id ? (revs.find((r) => r.rev_id === meta.head_rev_id) ?? null) : null;
  revision.value = head;
  if (head) {
    const ancestors = collectAncestorRevIds(revs, head.rev_id);
    memories.value = await props.engine.repo.listMemories(ctx.chatId, {
      revIds: ancestors,
      maxRevealOrder: head.story_order,
    });
  } else {
    memories.value = [];
  }
  scenes.value = await props.engine.repo.listScenes(ctx.chatId, undefined, 25);
  traces.value = await props.engine.repo.listRunTraces(ctx.chatId, 25);
}

async function runUpdate(manual = true): Promise<void> {
  if (busy.value) return;
  const ctx = readCurrentChatContext();
  if (!ctx || ctx.messages.length === 0) return;
  const meta = await props.engine.ensureChat(ctx.chatId, ctx.title);
  if (!manual && !meta.switches.auto_update) return;
  if (!llmConfig.value.baseUrl.trim() || !llmConfig.value.model.trim()) {
    progressText.value = '请先在「轨迹与设置」填写主接口地址与模型名';
    activeTab.value = 'trace';
    return;
  }

  const aiMessages = ctx.messages.filter((m) => !m.isUser);
  const targetList =
    !manual && meta.switches.lag_one_floor ? aiMessages.slice(0, -1) : aiMessages;
  const latestAi = targetList[targetList.length - 1];
  if (!latestAi) return;

  // 自动触发走严格幂等守卫（屏蔽开场白、重复楼层与非最新楼层）
  if (!manual) {
    const guard = await props.engine.shouldAutoRun({
      chatId: ctx.chatId,
      floor: latestAi.floor,
      swipeId: latestAi.swipeId,
      text: latestAi.text,
    });
    if (!guard.ok) return;
  }

  const prevUser = [...ctx.messages].reverse().find((m) => m.isUser && m.floor < latestAi.floor);

  busy.value = true;
  progressText.value = '正在准备推演…';
  abortCtrl = new AbortController();
  props.engine.setLlmCaller(createOpenAiCaller(llmConfig.value));
  props.engine.setMemoryConfig(memoryConfig.value);

  try {
    await props.engine.runRound({
      chatId: ctx.chatId,
      floor: latestAi.floor,
      swipeId: latestAi.swipeId,
      latestReply: latestAi.text,
      userInput: prevUser?.text ?? '',
      signal: abortCtrl.signal,
      onProgress: (stage) => {
        progressText.value = stage;
      },
    });
    progressText.value = '本轮推演已完成';
    await refresh();
  } catch (err) {
    progressText.value = `推演失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busy.value = false;
    abortCtrl = null;
  }
}

async function onExpandScene(payload: {
  participantIds: string[];
  location: string;
  premise: string;
}): Promise<void> {
  if (!chat.value || busy.value) return;
  busy.value = true;
  progressText.value = '正在实演隔离幕间小剧场…';
  props.engine.setLlmCaller(createOpenAiCaller(llmConfig.value));
  try {
    await props.engine.expandSceneOnDemand({
      chatId: chat.value.chat_id,
      participantIds: payload.participantIds,
      location: payload.location,
      premise: payload.premise,
    });
    progressText.value = '幕间小剧场已生成';
    await refresh();
  } catch (err) {
    progressText.value = `小剧场失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    busy.value = false;
  }
}

function onSaveLlm(cfg: LlmConfig): void {
  llmConfig.value = cfg;
  saveLlmConfig(cfg);
  props.engine.setLlmCaller(createOpenAiCaller(cfg));
  progressText.value = '主接口配置已保存';
}

function onSaveMemoryCfg(cfg: MemoryRuntimeConfig): void {
  memoryConfig.value = cfg;
  saveMemoryConfig(cfg);
  props.engine.setMemoryConfig(cfg);
  progressText.value = '记忆增强配置已保存';
}

async function onTestLlm(cfg: LlmConfig): Promise<void> {
  try {
    const caller = createOpenAiCaller(cfg);
    await caller({
      messages: [{ role: 'user', content: '回复OK' }],
      maxTokens: 8,
    });
    progressText.value = '连接测试成功';
  } catch (err) {
    progressText.value = `连接测试失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

async function onSaveSwitches(switches: ChatMeta['switches']): Promise<void> {
  if (!chat.value) return;
  const next = { ...chat.value, switches, updated_at: Date.now() };
  await props.engine.repo.saveChat(next);
  chat.value = next;
}

async function onUpdateEntity(
  entityId: string,
  patch: Partial<Pick<EntityRecord, 'avatar_ref' | 'romance_enabled' | 'romance_temperament' | 'locked_fields' | 'status'>>,
): Promise<void> {
  if (!chat.value) return;
  await props.engine.updateEntityPatch(chat.value.chat_id, entityId, patch);
  await refresh();
}

async function onToggleMemory(memoryId: string, patch: { pinned?: boolean; locked?: boolean }): Promise<void> {
  if (!chat.value) return;
  await props.engine.toggleMemoryFlag(chat.value.chat_id, memoryId, patch);
  await refresh();
}

async function onToggleDisclosureLock(edgeId: string): Promise<void> {
  if (!chat.value) return;
  await props.engine.toggleDisclosureLock(chat.value.chat_id, edgeId);
  await refresh();
}

async function onSyncPull(): Promise<void> {
  if (!chat.value) return;
  try {
    const res = await syncChatPull(props.engine.repo, syncTransport, chat.value.chat_id);
    syncConflict.value = null;
    syncStatusText.value =
      res.status === 'noop' ? '已是最新' : `已拉取 ${res.status === 'synced' ? res.files_count : 0} 个文件`;
    await refresh();
  } catch (err) {
    syncStatusText.value = `拉取失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

async function onSyncPush(force = false): Promise<void> {
  if (!chat.value) return;
  try {
    const res = await syncChatPush(props.engine.repo, syncTransport, chat.value.chat_id, { force });
    if (res.status === 'conflict') {
      syncConflict.value = { local_head: res.local_head, remote_head: res.remote_head };
      syncStatusText.value = '检测到冲突';
      return;
    }
    syncConflict.value = null;
    syncStatusText.value =
      res.status === 'noop' ? '无可推送内容' : `已推送 ${res.files_count} 个文件`;
  } catch (err) {
    syncStatusText.value = `推送失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

async function onUndoEntity(entityId: string): Promise<void> {
  if (!chat.value) return;
  await props.engine.undoEntityInHead(chat.value.chat_id, entityId);
  await refresh();
}

async function onClearReach(entityId: string): Promise<void> {
  if (!chat.value) return;
  await props.engine.clearProactiveReach(chat.value.chat_id, entityId);
  await refresh();
}

let autoTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleAutoRun(): void {
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = setTimeout(() => {
    autoTimer = null;
    void runUpdate(false);
  }, 600);
}

onMounted(() => {
  void refresh();
  subscribeHostEvents({
    onMessageReceived: () => scheduleAutoRun(),
    onMessageDeleted: async (maxFloor) => {
      const ctx = readCurrentChatContext();
      if (!ctx) return;
      await props.engine.rollbackFloorDelete(ctx.chatId, maxFloor);
      await refresh();
    },
    onMessageSwiped: async (floor, swipeId) => {
      const ctx = readCurrentChatContext();
      if (!ctx) return;
      await props.engine.switchSwipe(ctx.chatId, floor, swipeId);
      await refresh();
    },
    onChatChanged: () => {
      if (autoTimer) {
        clearTimeout(autoTimer);
        autoTimer = null;
      }
      void refresh();
    },
  });
});
</script>

<template>
  <button
    type="button"
    class="ew-orb"
    :class="{ 'is-busy': busy }"
    title="打开彼方世界工作台"
    @click="open = !open"
  >
    彼方
    <span v-if="hasUnreadReach" class="ew-orb-dot" />
  </button>

  <div v-if="open" class="ew-overlay" @click.self="open = false">
    <section class="ew-shell" role="dialog" aria-label="彼方世界工作台">
      <header class="ew-header">
        <div class="ew-brand">
          <strong>彼方世界</strong>
          <span>ElsewhereWorld</span>
        </div>
        <div class="ew-head-actions">
          <button type="button" class="ew-btn" @click="immersive = !immersive">
            {{ immersive ? '沉浸见闻' : '上帝视角' }}
          </button>
          <button type="button" class="ew-btn" @click="open = false">收起</button>
        </div>
      </header>

      <nav class="ew-nav" aria-label="主导航">
        <button class="ew-nav-btn" :class="{ 'is-active': activeTab === 'now' }" @click="activeTab = 'now'">
          此刻
        </button>
        <button class="ew-nav-btn" :class="{ 'is-active': activeTab === 'characters' }" @click="activeTab = 'characters'">
          人物
        </button>
        <button class="ew-nav-btn" :class="{ 'is-active': activeTab === 'world' }" @click="activeTab = 'world'">
          世界
        </button>
        <button class="ew-nav-btn" :class="{ 'is-active': activeTab === 'graph' }" @click="activeTab = 'graph'">
          关系与记忆
        </button>
        <button class="ew-nav-btn" :class="{ 'is-active': activeTab === 'trace' }" @click="activeTab = 'trace'">
          轨迹与设置
        </button>
      </nav>

      <main class="ew-main">
        <NowPage
          v-if="activeTab === 'now'"
          :revision="revision"
          :scenes="scenes"
          :immersive="immersive"
          :busy="busy"
          :progress-text="progressText"
          @run-update="runUpdate(true)"
          @abort="abortCtrl?.abort()"
          @fill-input="fillChatInput"
          @clear-reach="onClearReach"
          @undo-entity="onUndoEntity"
          @expand-scene="onExpandScene"
        />
        <CharactersPage
          v-else-if="activeTab === 'characters'"
          :revision="revision"
          :memories="memories"
          :immersive="immersive"
          :physiology-enabled="Boolean(chat?.switches.physiology)"
          @update-entity="onUpdateEntity"
        />
        <WorldPage v-else-if="activeTab === 'world'" :revision="revision" :immersive="immersive" />
        <GraphMemoryPage
          v-else-if="activeTab === 'graph'"
          :revision="revision"
          :memories="memories"
          :immersive="immersive"
          @toggle-memory="onToggleMemory"
          @toggle-disclosure-lock="onToggleDisclosureLock"
        />
        <TraceSettingsPage
          v-else
          :chat="chat"
          :traces="traces"
          :llm-config="llmConfig"
          :memory-config="memoryConfig"
          :sync-status-text="syncStatusText"
          :sync-conflict="syncConflict"
          @save-llm="onSaveLlm"
          @save-memory-cfg="onSaveMemoryCfg"
          @save-switches="onSaveSwitches"
          @sync-pull="onSyncPull"
          @sync-push="onSyncPush"
          @test-llm="onTestLlm"
        />
      </main>
    </section>
  </div>
</template>
