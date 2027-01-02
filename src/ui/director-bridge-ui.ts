import { computed, onUnmounted, ref, shallowRef, watch, type Ref } from 'vue';
import type { DirectorAction, DirectorEngine } from '@/director/engine';
import { fetchModelList } from '@/engine/llm-client';
import { currentChatId, readCurrentChatContext } from '@/host/st-host';
import { DirectorRuntimeStateSchema, type ChatMeta, type GlobalSettings, type LlmConfig } from '@/storage/schema';

type Snapshot = Awaited<ReturnType<DirectorEngine['getSnapshot']>>;
type Operation = (director: DirectorEngine, chatId: string) => ReturnType<DirectorEngine['runManualOrchestrate']>;

/** 每次生成有独立回执，轻量刷新、取消或迟到的注入都不能替换它。 */
export function createDirectorDelivery() {
  let pending: { chatId: string; guideId?: string } | undefined;
  return {
    begin(chatId: string) { pending = { chatId }; },
    current(chatId: string) { return pending?.chatId === chatId ? pending : undefined; },
    cancel() { pending = undefined; },
  };
}

export function useDirectorUi(
  director: DirectorEngine | undefined, chat: Ref<ChatMeta | null>, settings: Ref<GlobalSettings>,
  progress: (message: string, failed?: boolean) => void,
  hostFetch?: typeof fetch, delivery = createDirectorDelivery(),
) {
  const snapshot = shallowRef<Snapshot>();
  const mainPrompt = ref('');
  const models = ref<string[]>([]);
  const fetching = ref(false);
  const enabled = computed(() => Boolean(director && chat.value?.switches.director_enabled));
  const activeId = computed(() => settings.value.enabled && enabled.value ? chat.value?.chat_id : undefined);
  const empty = DirectorRuntimeStateSchema.parse({});
  const runtime = computed(() => snapshot.value?.runtime ?? empty);
  let ticket = 0;

  async function refresh(id: string) {
    if (!director || id !== activeId.value) return;
    const seq = ++ticket;
    mainPrompt.value = '';
    try {
      const next = await director.getSnapshot(id);
      if (ticket !== seq || id !== currentChatId()) return;
      snapshot.value = next;
      const rendered = await director.getActiveMainPrompt(id, next.revId);
      if (ticket === seq && id === currentChatId()) mainPrompt.value = rendered;
    } catch {
      if (ticket === seq) progress('读取导演账本失败', true);
    }
  }

  const unsubscribe = director?.subscribe(refresh);
  // 保存开关、同步拉取都可能替换聊天记录而不改变版本号。
  watch([activeId, chat, () => settings.value.director], ([id], [previous]) => {
    ticket++;
    if (previous && previous !== id) {
      cancelGeneration();
      director?.invalidateChat(previous);
    }
    if (id !== snapshot.value?.chatId || chat.value?.head_rev_id !== snapshot.value?.revId) snapshot.value = undefined;
    if (id) void refresh(id);
    else mainPrompt.value = '';
  }, { immediate: true, flush: 'sync' });

  // 宿主适配器未单独转发正文编辑。仅导演等待期间核对原楼，编辑后取消旧请求。
  watch(() => snapshot.value?.busy && snapshot.value.chatId, (id, _, cleanup) => {
    if (!id) return;
    const before = readCurrentChatContext();
    if (before?.chatId !== id) return;
    const timer = setInterval(() => {
      const now = readCurrentChatContext();
      if (now?.chatId !== id || before.messages.some((m, i) =>
        m.text !== now.messages[i]?.text || m.swipeId !== now.messages[i]?.swipeId)) {
        director?.notifyHostActivity(id);
      }
    }, 300);
    cleanup(() => clearInterval(timer));
  });

  onUnmounted(() => {
    ticket++;
    unsubscribe?.();
    director?.dispose();
  });

  async function run(operation: Operation) {
    const id = activeId.value;
    if (!director || !id || id !== currentChatId()) return;
    try {
      const result = await operation(director, id);
      if (result.message && id === currentChatId()) progress(result.message, !result.ok);
    } catch {
      if (id === currentChatId()) progress('导演操作未完成，请检查设置后重试', true);
    }
  }

  async function fetchModels(config: LlmConfig) {
    if (fetching.value) return;
    fetching.value = true;
    models.value = [];
    try {
      models.value = await fetchModelList(config, hostFetch);
      progress('已获取导演模型列表');
    } catch {
      progress('获取导演模型失败，请检查连接设置', true);
    } finally {
      fetching.value = false;
    }
  }

  function cancelGeneration() { delivery.cancel(); }
  function beforeGenerate(chatId: string) {
    director?.notifyHostActivity(chatId);
    delivery.begin(chatId);
  }

  async function afterGenerate(chatId: string) {
    const sent = delivery.current(chatId);
    cancelGeneration();
    if (!director || !sent?.guideId || activeId.value !== chatId || currentChatId() !== chatId) return;
    try {
      await director.consumeOneShotAfterMainGen(chatId, sent.guideId);
    } catch {
      if (currentChatId() === chatId) progress('未能确认本轮导演建议的使用状态', true);
    }
  }

  function command(action: DirectorAction) {
    const displayed = snapshot.value;
    if (!displayed?.revId || displayed.chatId !== activeId.value) return progress('请先载入当前版本', true);
    return run((d, id) => d.runCommand(id, action, { expectedRevId: displayed.revId }));
  }

  return {
    snapshot, mainPrompt, runtime, enabled, models, fetching, fetchModels, beforeGenerate, afterGenerate, cancelGeneration,
    command, clearLedger: () => command({ type: 'clear-ledger' }),
    orchestrate: () => run((d, id) => d.runManualOrchestrate(id)),
    discuss: (text: string) => run((d, id) => d.sendDiscussion(id, text)),
    confirm: (key: string) => key === runtime.value.pending_proposal?.message_id && run((d, id) => d.confirmProposal(id)),
    discard: (key: string) => key === runtime.value.pending_proposal?.message_id && run((d, id) => d.discardProposal(id)),
    revoke: (key: string) => key === runtime.value.adopted_oneshot_guide?.id && run((d, id) => d.clearAdoptedGuide(id)),
    generate: () => run((d, id) => d.generateInspirations(id)),
    adopt: (key: string) => run((d, id) => d.adoptInspiration(id, key)),
    swap: (key: string) => run((d, id) => d.swapInspiration(id, key)),
    snooze: (rounds: number) => run((d, id) => d.snoozeInspirations(id, rounds)),
  };
}
