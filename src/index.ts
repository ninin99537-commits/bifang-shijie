import { createApp, type App as VueApp } from 'vue';
import './ui/styles.css';
import App from './ui/App.vue';
import { createDirectorDelivery } from './ui/director-bridge-ui';
import { publicKnowledge } from './storage/visibility';
import { IndexedDbWorldRepository } from './storage/indexeddb';
import { collectAncestorRevIds } from './storage/repository';
import { WorldEngine, buildRecallQueriesFromMessages, mergedStripTags, stripReplyTags } from './engine/pipeline';
import { createOpenAiCaller } from './engine/llm-client';
import { floorBoundary, floorContentHash, isCompleteRevision, packBranchFloor } from './engine/floors';
import { createDirectorReader, createWorldReadAPI } from './director-bridge/api';
import { DirectorEngine } from './director/engine';
import { directorPublicAccess } from './director/evidence';
import { filterVisibleMemories } from './memory/retrieval';
import { resolveRecallTimeouts } from './memory/llm-reranker';
import { buildSnapshotRecallCandidates, CHRONICLE_INDEX_LIMIT, projectWorldbookEntries, WORLDBOOK_PREFIX, type WorldbookEntrySpec } from './projection/worldbook';
import {
  applyWorldInjection,
  createHostFetch,
  currentChatId,
  loadGlobalSettings,
  readCurrentChatContext,
  readMessageResources,
} from './host/st-host';

const GLOBAL_MOUNT_KEY = '__elsewhereWorldMountedApp';

function bootstrap(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  const existingApp = g[GLOBAL_MOUNT_KEY] as VueApp | undefined;
  if (existingApp && document.getElementById('elsewhere-world-root')) return;
  if (existingApp) {
    existingApp.unmount();
    delete g[GLOBAL_MOUNT_KEY];
  }

  const initialSettings = loadGlobalSettings();
  const hasBackstage = Boolean(
    initialSettings.backstage_llm?.baseUrl?.trim() && initialSettings.backstage_llm?.model?.trim(),
  );
  const repo = new IndexedDbWorldRepository();
  let commitSeq = 0;
  let recalling: { seq: number; chatId: string; revId: string } | null = null;
  // 只保留召回顺序，每次刷新从当前分支读取正文和可见范围。
  let lastRecallCache: {
    chatId: string;
    revId: string;
    memoryIds: string[];
    forceActivateIds?: Set<string>;
  } | null = null;
  const hostFetch = createHostFetch();
  const delivery = createDirectorDelivery();
  const directorReader = createDirectorReader({ repo, getMemoryConfig: () => loadGlobalSettings().memory, fetchFn: hostFetch });
  const engine: WorldEngine = new WorldEngine({
    readMessageResources,
    fetchFn: hostFetch,
    repo,
    llm: createOpenAiCaller(initialSettings.llm),
    backstageLlm:
      hasBackstage && initialSettings.backstage_llm
        ? createOpenAiCaller(initialSettings.backstage_llm)
        : undefined,
    modelName: initialSettings.llm.model,
    stage2ModelName: hasBackstage ? initialSettings.backstage_llm?.model : undefined,
    memoryConfig: initialSettings.memory,
    onWorldCommitted: async (rev, chatId, options) => {
      if (currentChatId() !== chatId) return;
      const seq = ++commitSeq;
      try {
        const settings = loadGlobalSettings();
        // 全局总开关关闭时：零模型/向量/精排调用，立即清空内存注入并清扫本扩展写入的世界书条目（不删历史数据）
        if (settings.enabled === false) {
          lastRecallCache = null;
          await applyWorldInjection([], 'off', '', {
            sweepStaleBooks: true,
            deleteEmptyChatBook: true,
            expectedChatId: chatId,
          });
          engine.events.emit('recall:updated', { chatId, cleared: true });
          return;
        }
        const target = settings.worldbook_target;
        const ctx = readCurrentChatContext();
        if (!ctx || ctx.chatId !== chatId) return;
        const chat = await repo.getChat(chatId);
        const stripTags = mergedStripTags(chat?.switches.strip_tags);
        // 严禁对自然语言做字数截断：连续取最近 4 条完整消息，按 L1/L2 与 L3/绿灯各自特性自然分层
        const recentMsgs = ctx.messages.slice(-4).map((m) => ({
          isUser: m.isUser,
          text: stripReplyTags(m.text, stripTags),
        }));
        const queryBundle = buildRecallQueriesFromMessages(recentMsgs);
        const placement = {
          position: settings.injection_position,
          depth: settings.injection_depth,
          role: settings.injection_role,
        };
        const revId = rev?.rev_id ?? null;
        const generation = options?.runRecall ? delivery.current(chatId) : undefined;
        const directorEnabled = Boolean(chat?.switches.director_enabled && target !== 'off');
        let guideId: string | undefined;
        const projectionOptions = async () => {
          if (directorEnabled && generation && !generation.guideId) {
            const state = await directorEngine.getSnapshot(chatId);
            const guide = state.runtime.adopted_oneshot_guide;
            if (guide && state.revId === revId && state.onStage.kind === '下令' &&
              directorPublicAccess(state.ledger, rev?.snapshot, rev ? publicKnowledge(rev, chat?.comm_speed).visible : undefined)
                .visible(guide.text)) guideId = guide.id;
          }
          return {
            stanceEnabled: chat?.switches.stance ?? true,
            physiologyEnabled: chat?.switches.physiology ?? false,
            skillsEnabled: chat?.switches.skills ?? false,
            commSpeed: chat?.comm_speed,
            directorEnabled,
            directorGuidance: directorEnabled ? await directorEngine.getActiveMainPrompt(chatId, revId) : '',
          };
        };
        const inject = async (entries: WorldbookEntrySpec[], forceActivateIds?: Set<string>) => {
          const ok = await applyWorldInjection(entries, target, queryBundle.scanText, {
            placement, forceActivateIds, expectedChatId: chatId,
          });
          if (ok && generation && guideId && generation === delivery.current(chatId) &&
            entries.some(e => e.id === 'director_guidance') &&
            directorEngine.markOneShotDelivered(chatId, guideId, revId)) generation.guideId = guideId;
          return ok;
        };
        if (!rev) {
          const { directorGuidance } = await projectionOptions();
          if (seq === commitSeq && currentChatId() === chatId && loadGlobalSettings().enabled) {
            lastRecallCache = null;
            await inject(directorGuidance ? [{
              id: 'director_guidance', comment: WORLDBOOK_PREFIX + '本幕导演指导',
              keys: [], constant: true, content: directorGuidance, role: 'memory',
            }] : []);
            engine.events.emit('recall:updated', { chatId, cleared: true });
          }
          return;
        }

        // 当前聊天的最新提交立即投影，其他聊天的在途召回不能阻塞它。
        if (!options?.runRecall) {
          const allHeaders = await repo.listRevisionHeaders(chatId);
          const anc = collectAncestorRevIds(allHeaders, rev.rev_id);
          const allMems = await repo.listMemories(chatId, {
            revIds: anc,
            maxRevealOrder: rev.story_order,
          });
          const visibleAll = filterVisibleMemories(allMems, anc, rev.story_order);
          const pinnedMemories = visibleAll
            .filter((m) => m.pinned && m.kind !== 'reflection' && m.visibility !== 'secret')
            .sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at);
          const chronicleIndex = visibleAll
            .filter((m) => m.kind === 'chronicle' && m.visibility !== 'secret')
            .sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at)
            .slice(-CHRONICLE_INDEX_LIMIT);
          const projection = await projectionOptions();
          if (
            seq !== commitSeq ||
            currentChatId() !== chatId ||
            loadGlobalSettings().enabled === false
          ) {
            return;
          }
          const preservedRecall =
            lastRecallCache &&
            lastRecallCache.chatId === chatId &&
            lastRecallCache.revId === rev.rev_id
              ? lastRecallCache
              : null;
          const candidates = new Map(visibleAll.map((m) => [m.memory_id, m]));
          if (preservedRecall) {
            for (const m of buildSnapshotRecallCandidates(rev, chat?.comm_speed)) candidates.set(m.memory_id, m);
          }
          const recalledMemories = (preservedRecall?.memoryIds ?? []).flatMap((id) => candidates.get(id) ?? []);
          await inject(
            projectWorldbookEntries(rev, {
              ...projection,
              pinnedMemories,
              chronicleIndex,
              recalledMemories,
            }),
            preservedRecall?.forceActivateIds,
          );
          return;
        }

        // 生成前分层超时护栏（由 resolveRecallTimeouts 统一按模型类型计算）；任何超时只降级网络层，永远完整保留铭刻+目录+本地L1
        const timeouts = resolveRecallTimeouts(settings.memory.decisions);
        const recallCtrl = new AbortController();
        const recallTimer = setTimeout(() => recallCtrl.abort(new Error('召回超时')), timeouts.totalTimeoutMs);
        const recallStartedAt = Date.now();
        recalling = { seq, chatId, revId: rev.rev_id };
        engine.events.emit('recall:progress', {
          chatId,
          active: true,
          stage: '准备查记忆',
          startedAt: recallStartedAt,
        });
        let recall: Awaited<ReturnType<WorldEngine['prepareMainAiContext']>>;
        try {
          recall = await engine.prepareMainAiContext(chatId, queryBundle.focusedQuery, {
            l3Query: queryBundle.fullContextQuery,
            scanText: queryBundle.scanText,
            skipRecentChronicles: options?.skipRecentChronicles,
            visibleFromFloor: options?.visibleFromFloor,
            l2TimeoutMs: timeouts.l2TimeoutMs,
            l3TimeoutMs: timeouts.l3TimeoutMs,
            onProgress: (stage) => {
              if (seq === commitSeq && currentChatId() === chatId) {
                engine.events.emit('recall:progress', {
                  chatId,
                  active: true,
                  stage,
                  startedAt: recallStartedAt,
                });
              }
            },
            signal: recallCtrl.signal,
          });
        } catch (err) {
          // 极端异常保底：调用引擎统一本地 L1 兜底，绝不向主 AI 输出空目录
          recall = await engine.prepareMainAiContextLocalFallback(
            chatId,
            rev,
            queryBundle.focusedQuery,
            `召回超时或异常已降级本地 L1: ${err instanceof Error ? err.message : String(err)}`,
            undefined,
            options?.skipRecentChronicles,
            queryBundle.scanText,
            options?.visibleFromFloor,
          );
        } finally {
          if (recalling?.seq === seq) recalling = null;
          clearTimeout(recallTimer);
          engine.events.emit('recall:progress', { chatId, active: false });
        }
        const projection = await projectionOptions();
        // 异步召回完成后再次核对开关、当前聊天与单调序号，防止慢请求覆盖新聊天、关开关或新提交
        if (seq !== commitSeq || currentChatId() !== chatId || loadGlobalSettings().enabled === false) {
          return;
        }
        const forceActivateIds =
          recall.semanticGreenlightHits.length > 0
            ? new Set(recall.semanticGreenlightHits.map((h) => h.id))
            : undefined;
        lastRecallCache = {
          chatId,
          revId: rev.rev_id,
          memoryIds: recall.recalledMemories.map((m) => m.memory_id),
          forceActivateIds,
        };
        const injected = await inject(
          projectWorldbookEntries(rev, {
            ...projection,
            pinnedMemories: recall.pinnedMemories,
            chronicleIndex: recall.chronicleIndex,
            recalledMemories: recall.recalledMemories,
          }),
          forceActivateIds,
        );
        const degradeReasons = [...recall.degradeReasons];
        if (!injected && target !== 'off') {
          const tip =
            target === 'memory'
              ? '宿主未提供内存提示词注入接口，世界状态未注入'
              : `世界书注入未生效（${target} 模式需安装酒馆助手并绑定目标世界书）`;
          degradeReasons.push(tip);
          console.warn(`[彼方世界] ${tip}`);
        }
        engine.events.emit('recall:updated', {
          chatId,
          revId: rev.rev_id,
          at: Date.now(),
          mode: recall.mode,
          degradeReasons,
          chronicleIndexCount: recall.chronicleIndex.length,
          fixedIds: recall.fixedIds,
          recalledMemories: recall.recalledMemories,
          semanticGreenlightHits: recall.semanticGreenlightHits,
        });
      } catch (err) {
        console.warn('[彼方世界] 注入世界状态失败（已跳过）:', err);
      }
    },
  });

  const directorEngine = new DirectorEngine({
    repo: {
      getChat: id => repo.getChat(id),
      resolveDirectorLedger: (id, rev) => repo.resolveDirectorLedger(id, rev),
      listRevisionHeaders: id => repo.listRevisionHeaders(id),
      async saveDirectorLedger(record, opts) {
        const saved = await repo.saveDirectorLedger(record, opts);
        if (saved) engine.events.emit('world:mutated', { chatId: record.chat_id });
        return saved;
      },
    },
    events: engine.events, reader: directorReader,
    get temperatureOverride() { return loadGlobalSettings().director_llm?.temperature; },
    getSettings: () => loadGlobalSettings().director,
    getLlmCaller: () => {
      const { director_llm, llm } = loadGlobalSettings();
      const config = director_llm?.baseUrl.trim() && director_llm.model.trim() ? director_llm : llm;
      return createOpenAiCaller(config, hostFetch);
    },
    getChatEnabled: async chatId => loadGlobalSettings().enabled !== false &&
      Boolean((await repo.getChat(chatId))?.switches.director_enabled),
    getFloorContext: async (chatId, rev) => {
      const chat = await repo.getChat(chatId);
      if (!chat || chat.head_rev_id !== rev.rev_id || !isCompleteRevision(rev)) return null;
      const headers = await repo.listRevisionHeaders(chatId);
      const ctx = readCurrentChatContext();
      if (!ctx || ctx.chatId !== chatId) return null;
      const reply = ctx.messages.find(m => m.floor === rev.floor && !m.isUser);
      if (!reply) return null;
      const boundary = floorBoundary(headers, chat, rev.floor);
      const payload = packBranchFloor(ctx.messages, boundary, rev.floor, { savedHash: rev.floor_content_hash });
      return {
        floor: reply.floor, swipe_id: reply.swipeId,
        floor_content_hash: floorContentHash(payload),
        text: stripReplyTags(reply.text, mergedStripTags(chat.switches.strip_tags)),
      };
    },
    onGuidanceUpdated: (chatId, revId) => {
      // 同一版本的生成前召回将在完成后读取最新指导，不能被轻量刷新抢先作废。
      if (recalling?.seq === commitSeq && recalling.chatId === chatId && recalling.revId === revId) return;
      if (currentChatId() === chatId && loadGlobalSettings().enabled) {
        void engine.syncWorldbookForChat(chatId).catch(() => console.warn('[彼方世界] 导演指导刷新失败'));
      }
    },
  });

  // 严格遵守 AGENTS.md 第 7 节：外部全局仅暴露只读查询 API 与只读事件订阅视图，不暴露写权限 engine / emit 或明文密钥配置
  g.ElsewhereWorld = {
    api: createWorldReadAPI(repo),
    events: engine.events.readonlyView(),
  };

  let host = document.getElementById('elsewhere-world-root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'elsewhere-world-root';
    document.body.appendChild(host);
  }
  const app = createApp(App, { engine, director: directorEngine, hostFetch, delivery });
  app.mount(host);
  g[GLOBAL_MOUNT_KEY] = app;
  console.info('[彼方世界] 扩展已加载');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
