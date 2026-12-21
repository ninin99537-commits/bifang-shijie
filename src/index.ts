import { createApp } from 'vue';
import './ui/styles.css';
import App from './ui/App.vue';
import { IndexedDbWorldRepository } from './storage/indexeddb';
import { WorldEngine } from './engine/pipeline';
import { createOpenAiCaller } from './engine/llm-client';
import { createWorldReadAPI } from './director-bridge/api';
import { projectWorldbookEntries } from './projection/worldbook';
import { loadLlmConfig, loadMemoryConfig, syncWorldbookEntries } from './host/st-host';

function bootstrap(): void {
  if (document.getElementById('elsewhere-world-root')) return;

  const repo = new IndexedDbWorldRepository();
  const engine = new WorldEngine({
    repo,
    llm: createOpenAiCaller(loadLlmConfig()),
    memoryConfig: loadMemoryConfig(),
    onWorldCommitted: async (rev) => {
      try {
        const chat = await repo.getChat(rev.chat_id);
        await syncWorldbookEntries(
          projectWorldbookEntries(rev, {
            physiologyEnabled: chat?.switches.physiology ?? false,
          }),
        );
      } catch (err) {
        console.warn('[彼方世界] 写入世界书失败（已跳过）:', err);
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
