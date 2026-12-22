import { createApp } from 'vue';
import './ui/styles.css';
import App from './ui/App.vue';
import { IndexedDbWorldRepository } from './storage/indexeddb';
import { WorldEngine } from './engine/pipeline';
import { createOpenAiCaller } from './engine/llm-client';
import { createWorldReadAPI } from './director-bridge/api';
import { projectWorldbookEntries } from './projection/worldbook';
import {
  applyWorldInjection,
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
      try {
        const target = loadGlobalSettings().worldbook_target;
        const ctx = readCurrentChatContext();
        const recentText = ctx
          ? ctx.messages
              .slice(-4)
              .map((m) => m.text)
              .join('\n')
          : '';
        if (!rev) {
          await applyWorldInjection([], target, recentText);
          return;
        }
        const chat = await repo.getChat(chatId);
        const { chronicleIndex, recalledMemories } = await engine
          .prepareMainAiContext(chatId, recentText)
          .catch(() => ({ chronicleIndex: [], recalledMemories: [] }));
        await applyWorldInjection(
          projectWorldbookEntries(rev, {
            physiologyEnabled: chat?.switches.physiology ?? false,
            commSpeed: chat?.comm_speed,
            chronicleIndex,
            recalledMemories,
          }),
          target,
          recentText,
        );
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
