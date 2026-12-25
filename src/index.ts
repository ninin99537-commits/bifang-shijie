import { createApp, type App as VueApp } from 'vue';
import './ui/styles.css';
import App from './ui/App.vue';
import { IndexedDbWorldRepository } from './storage/indexeddb';
import { collectAncestorRevIds } from './storage/repository';
import { WorldEngine, mergedStripTags, stripReplyTags } from './engine/pipeline';
import { createOpenAiCaller } from './engine/llm-client';
import { createWorldReadAPI } from './director-bridge/api';
import { filterVisibleMemories } from './memory/retrieval';
import { CHRONICLE_INDEX_LIMIT, projectWorldbookEntries } from './projection/worldbook';
import {
  applyWorldInjection,
  canUseHostLlm,
  createHostLlmCaller,
  currentChatId,
  loadGlobalSettings,
  readCurrentChatContext,
} from './host/st-host';

const RECALL_TIMEOUT_MS = 4500;
let mountedApp: VueApp | null = null;

function bootstrap(): void {
  if (mountedApp && document.getElementById('elsewhere-world-root')) return;
  if (mountedApp) {
    mountedApp.unmount();
    mountedApp = null;
  }

  const initialSettings = loadGlobalSettings();
  const hasBackstage = Boolean(
    initialSettings.backstage_llm?.baseUrl?.trim() && initialSettings.backstage_llm?.model?.trim(),
  );
  const useHostLlm = Boolean(initialSettings.use_host_llm && canUseHostLlm());
  const repo = new IndexedDbWorldRepository();
  let commitSeq = 0;
  const engine = new WorldEngine({
    repo,
    llm: useHostLlm ? createHostLlmCaller() : createOpenAiCaller(initialSettings.llm),
    backstageLlm:
      hasBackstage && initialSettings.backstage_llm
        ? createOpenAiCaller(initialSettings.backstage_llm)
        : useHostLlm && initialSettings.llm.baseUrl.trim() && initialSettings.llm.model.trim()
          ? createOpenAiCaller(initialSettings.llm)
          : undefined,
    modelName: useHostLlm ? '酒馆当前主接口' : initialSettings.llm.model,
    stage2ModelName: hasBackstage
      ? initialSettings.backstage_llm?.model
      : useHostLlm && initialSettings.llm.model.trim()
        ? initialSettings.llm.model
        : undefined,
    memoryConfig: initialSettings.memory,
    onWorldCommitted: async (rev, chatId, options) => {
      const seq = ++commitSeq;
      try {
        // 防跨聊串书：仅当酒馆当前活跃聊天仍是该 chatId 时才注入
        if (currentChatId() !== chatId) return;
        const settings = loadGlobalSettings();
        // 全局总开关关闭时：零模型/向量/精排调用，立即清空内存注入并清扫本扩展写入的世界书条目（不删历史数据）
        if (settings.enabled === false) {
          await applyWorldInjection([], 'off', '', {
            sweepStaleBooks: true,
            deleteEmptyChatBook: true,
          });
          engine.events.emit('recall:updated', { chatId, cleared: true });
          return;
        }
        const target = settings.worldbook_target;
        const ctx = readCurrentChatContext();
        if (!ctx || ctx.chatId !== chatId) return;
        const chat = await repo.getChat(chatId);
        const stripTags = mergedStripTags(chat?.switches.strip_tags);
        const rawRecent = ctx.messages
          .slice(-4)
          .map((m) => stripReplyTags(m.text, stripTags))
          .filter(Boolean)
          .join('\n');
        const recentText = rawRecent.length > 4000 ? rawRecent.slice(-4000) : rawRecent;
        const placement = {
          position: settings.injection_position,
          depth: settings.injection_depth,
          role: settings.injection_role,
        };
        if (!rev) {
          if (seq === commitSeq && currentChatId() === chatId) {
            await applyWorldInjection([], target, recentText, { placement });
            engine.events.emit('recall:updated', { chatId, cleared: true });
          }
          return;
        }

        // 严格按需召回：仅当用户点击发送前（onBeforeGenerate）或手动点「刷新本轮召回」时才执行混合召回（L1/L2/L3），
        // 推演落盘与日常状态改写只同步基础世界态与纪要目录，零多余向量/精排请求。
        const shouldRecall = Boolean(options?.runRecall);
        if (!shouldRecall) {
          const allRevs = await repo.listRevisions(chatId);
          const anc = collectAncestorRevIds(allRevs, rev.rev_id);
          const allMems = await repo.listMemories(chatId, {
            revIds: anc,
            maxRevealOrder: rev.story_order,
          });
          const chronicleIndex = filterVisibleMemories(allMems, anc, rev.story_order, ['chronicle'])
            .sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at)
            .slice(-CHRONICLE_INDEX_LIMIT);
          if (seq !== commitSeq || currentChatId() !== chatId || loadGlobalSettings().enabled === false) {
            return;
          }
          await applyWorldInjection(
            projectWorldbookEntries(rev, {
              stanceEnabled: chat?.switches.stance ?? true,
              physiologyEnabled: chat?.switches.physiology ?? false,
              skillsEnabled: chat?.switches.skills ?? false,
              commSpeed: chat?.comm_speed,
              chronicleIndex,
              recalledMemories: [],
            }),
            target,
            recentText,
            { placement },
          );
          return;
        }

        // 生成前短超时护栏：L2/L3 慢接口超时自动降级 L1 本地召回，绝不长时间卡死主 AI 发送
        const recallCtrl = new AbortController();
        const recallTimer = setTimeout(() => recallCtrl.abort(new Error('召回超时')), RECALL_TIMEOUT_MS);
        let recall: Awaited<ReturnType<WorldEngine['prepareMainAiContext']>>;
        try {
          recall = await engine.prepareMainAiContext(chatId, recentText, {
            signal: recallCtrl.signal,
          });
        } catch (err) {
          recall = {
            chronicleIndex: [],
            recalledMemories: [],
            semanticGreenlightHits: [],
            mode: 'fallback_local',
            degradeReasons: [
              `召回超时或异常已降级: ${err instanceof Error ? err.message : String(err)}`,
            ],
            fixedIds: [],
          };
        } finally {
          clearTimeout(recallTimer);
        }
        // 异步召回完成后再次核对开关、当前聊天与单调序号，防止慢请求覆盖新聊天、关开关或新提交
        if (seq !== commitSeq || currentChatId() !== chatId || loadGlobalSettings().enabled === false) {
          return;
        }
        const forceActivateIds =
          recall.semanticGreenlightHits.length > 0
            ? new Set(recall.semanticGreenlightHits.map((h) => h.id))
            : undefined;
        const injected = await applyWorldInjection(
          projectWorldbookEntries(rev, {
            stanceEnabled: chat?.switches.stance ?? true,
            physiologyEnabled: chat?.switches.physiology ?? false,
            skillsEnabled: chat?.switches.skills ?? false,
            commSpeed: chat?.comm_speed,
            chronicleIndex: recall.chronicleIndex,
            recalledMemories: recall.recalledMemories,
          }),
          target,
          recentText,
          { placement, forceActivateIds },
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

  // 严格遵守 AGENTS.md 第 7 节：外部全局仅暴露只读查询 API 与事件总线，不暴露写权限 engine 或明文密钥配置
  (globalThis as unknown as Record<string, unknown>).ElsewhereWorld = {
    api: createWorldReadAPI(repo),
    events: engine.events,
  };

  let host = document.getElementById('elsewhere-world-root');
  if (!host) {
    host = document.createElement('div');
    host.id = 'elsewhere-world-root';
    document.body.appendChild(host);
  }
  mountedApp = createApp(App, { engine });
  mountedApp.mount(host);
  console.info('[彼方世界] 扩展已加载');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
