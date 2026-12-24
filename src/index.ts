import { createApp } from 'vue';
import './ui/styles.css';
import App from './ui/App.vue';
import { IndexedDbWorldRepository } from './storage/indexeddb';
import { WorldEngine, mergedStripTags, stripReplyTags } from './engine/pipeline';
import { createOpenAiCaller } from './engine/llm-client';
import { createWorldReadAPI } from './director-bridge/api';
import { projectWorldbookEntries } from './projection/worldbook';
import {
  applyWorldInjection,
  currentChatId,
  loadGlobalSettings,
  readCurrentChatContext,
} from './host/st-host';

function bootstrap(): void {
  if (document.getElementById('elsewhere-world-root')) return;

  const initialSettings = loadGlobalSettings();
  const hasBackstage = Boolean(
    initialSettings.backstage_llm?.baseUrl?.trim() && initialSettings.backstage_llm?.model?.trim(),
  );
  const repo = new IndexedDbWorldRepository();
  let commitSeq = 0;
  const engine = new WorldEngine({
    repo,
    llm: createOpenAiCaller(initialSettings.llm),
    backstageLlm:
      hasBackstage && initialSettings.backstage_llm
        ? createOpenAiCaller(initialSettings.backstage_llm)
        : undefined,
    modelName: initialSettings.llm.model,
    stage2ModelName: hasBackstage ? initialSettings.backstage_llm?.model : undefined,
    memoryConfig: initialSettings.memory,
    onWorldCommitted: async (rev, chatId) => {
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
        if (!rev) {
          if (seq === commitSeq && currentChatId() === chatId) {
            await applyWorldInjection([], target, recentText);
            engine.events.emit('recall:updated', { chatId, cleared: true });
          }
          return;
        }
        const recall = await engine
          .prepareMainAiContext(chatId, recentText)
          .catch(() => ({
            chronicleIndex: [],
            recalledMemories: [],
            mode: 'fallback_local' as const,
            degradeReasons: [],
            fixedIds: [],
          }));
        // 异步召回完成后再次核对开关、当前聊天与单调序号，防止慢请求覆盖新聊天、关开关或新提交
        if (seq !== commitSeq || currentChatId() !== chatId || loadGlobalSettings().enabled === false) {
          return;
        }
        await applyWorldInjection(
          projectWorldbookEntries(rev, {
            physiologyEnabled: chat?.switches.physiology ?? false,
            skillsEnabled: chat?.switches.skills ?? false,
            commSpeed: chat?.comm_speed,
            chronicleIndex: recall.chronicleIndex,
            recalledMemories: recall.recalledMemories,
          }),
          target,
          recentText,
        );
        engine.events.emit('recall:updated', {
          chatId,
          revId: rev.rev_id,
          at: Date.now(),
          mode: recall.mode,
          degradeReasons: recall.degradeReasons,
          chronicleIndexCount: recall.chronicleIndex.length,
          fixedIds: recall.fixedIds,
          recalledMemories: recall.recalledMemories,
        });
      } catch (err) {
        console.warn('[彼方世界] 注入世界状态失败（已跳过）:', err);
      }
    },
  });

  (globalThis as unknown as Record<string, unknown>).ElsewhereWorld = {
    api: createWorldReadAPI(repo),
    events: engine.events,
    engine,
  };

  const host = document.createElement('div');
  host.id = 'elsewhere-world-root';
  document.body.appendChild(host);
  createApp(App, { engine }).mount(host);
  console.info('[彼方世界] 扩展已加载');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
