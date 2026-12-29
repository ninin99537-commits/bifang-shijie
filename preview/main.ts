/**
 * 预览台入口：用真实 App + 真实 WorldEngine + 内存仓库渲染工作台，
 * 宿主（酒馆上下文 / TavernHelper / LLM 接口）用本地替身顶替，仅供设计与截图验证。
 * 不参与扩展构建（lib 入口仍是 src/index.ts）。
 *
 * URL 参数：
 *   tab=now|characters|world|graph|trace   打开后落在哪一页（默认 now）
 *   open=0                                 保持收起（看悬浮球）
 *   bare=1                                 测量模式：隐藏假宿主，工作台铺满视口
 *   empty=1                                空世界（验证空状态）
 *   immersive=0                            上帝视角
 *   slow=3000                              每次模型调用延迟（验证推演中状态）
 *   crowd=40                               额外塞进 N 个路人与往来（验证人很多时界面不塌）
 */
import { createApp } from 'vue';
import '../src/ui/styles.css';
import App from '../src/ui/App.vue';
import { MemoryWorldRepository } from '@/storage/repository';
import { WorldEngine } from '@/engine/pipeline';
import { hashText, parseStoryDay } from '@/storage/schema';
import { readMessageResources } from '@/host/st-host';
import { createOpenAiCaller } from '@/engine/llm-client';
import { buildSeed, PREVIEW_CHAT_ID } from './seed';

const q = new URLSearchParams(location.search);
const bare = q.get('bare') === '1';
const empty = q.get('empty') === '1';
const slowMs = Math.max(0, Number(q.get('slow') ?? 0));
const startTab = q.get('tab') ?? 'now';
const startOpen = q.get('open') !== '0';
const startImmersive = q.get('immersive') !== '0';
const crowd = Math.max(0, Number(q.get('crowd') ?? 0));

if (bare) document.documentElement.dataset.bare = '1';

// ── 假宿主：SillyTavern 上下文 ────────────────────────────────
type Listener = (...args: unknown[]) => void;
const listeners = new Map<string, Set<Listener>>();

const SEED_CHAT: Array<{ is_user: boolean; mes: string }> = [
  { is_user: false, mes: '青石镇连着下了三天雨。渡口的灯笼在风里晃，河水比往年这个时节涨了半尺。' },
  { is_user: true, mes: '我撑着伞往茶棚走。' },
  { is_user: false, mes: '沈砚在茶棚底下核对货单，听见脚步声抬起头。' },
  { is_user: true, mes: '「货单怎么湿成这样？」' },
  { is_user: false, mes: '「昨夜没封好。」他把货单折起来，「雨还要下。」' },
  { is_user: true, mes: '我在他对面坐下。' },
  { is_user: false, mes: '茶棚外有人喊了一声渡口的名字，他没有应。' },
  { is_user: true, mes: '「医馆那边有消息吗？」' },
  { is_user: false, mes: '「林大夫让人捎话，说方子抄好了。」' },
  { is_user: true, mes: '我点点头，没再问。' },
  { is_user: false, mes: '顾长庚的船停在旧船坞，船篷破了一角。' },
  { is_user: true, mes: '「他今天出船吗？」' },
  { is_user: false, mes: '「封渡令还没撤。」沈砚说。' },
  { is_user: true, mes: '雨势小了些。' },
  { is_user: false, mes: '茶棚的炉子咕嘟了一声。' },
  { is_user: true, mes: '我把药方折好塞进袖袋，抬头看他。' },
  {
    is_user: false,
    mes: '雨还在下。他没有接话，只把伞往我这边偏了偏，目光落在码头方向。远处有人提着灯笼跑过石桥，灯光在积水里晃了一下，又被雨点打散。茶棚的炉火噼啪作响，檐角的雨水连成线，顺着青瓦落进排水沟里。他把货单压在茶盏底下，指节在纸面上敲了两下，像是在算一笔对不上的账。',
  },
];

let chatMessages = structuredClone(SEED_CHAT);
let injectedPrompt = '';

const stContext = {
  chatId: PREVIEW_CHAT_ID,
  name2: '青石镇 · 雨夜',
  get chat() {
    return chatMessages;
  },
  eventSource: {
    on(event: string, fn: Listener) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    },
    removeListener(event: string, fn: Listener) {
      listeners.get(event)?.delete(fn);
    },
  },
  event_types: {
    MESSAGE_RECEIVED: 'message_received',
    MESSAGE_DELETED: 'message_deleted',
    MESSAGE_SWIPED: 'message_swiped',
    MESSAGE_EDITED: 'message_edited',
    GENERATION_AFTER_COMMANDS: 'generation_after_commands',
    CHAT_CHANGED: 'chat_changed',
  },
  setExtensionPrompt(key: string, value: string) {
    injectedPrompt = `${key}:${value}`;
  },
};

(globalThis as Record<string, unknown>).SillyTavern = { getContext: () => stContext };

// ── 假宿主：TavernHelper（世界书） ────────────────────────────
const books = new Map<string, Array<Record<string, unknown>>>([['preview_wb', []]]);
(globalThis as Record<string, unknown>).TavernHelper = {
  getVariables: () => q.has('variables') ? { display_data: { 行囊: { 银两: [0, '示例'], 干粮: [6] } } } : {},
  getChatWorldbookName: () => 'preview_wb',
  getOrCreateChatWorldbook: async () => 'preview_wb',
  getCharWorldbookNames: () => ({ primary: 'preview_card_wb', additional: [] }),
  getWorldbook: async (name: string) => books.get(name) ?? [],
  replaceWorldbook: async (name: string, entries: Array<Record<string, unknown>>) => {
    books.set(name, entries);
  },
};

// ── 假宿主：模型接口（确定性应答，走真实的 OpenAI 兼容客户端代码路径） ──
const STAGE1_JSON = {
  story_time: '第3天 20:40',
  player_location: '青石镇 / 渡口茶棚',
  presence_map: [{ name: '沈砚', mode: 'on_scene' }],
  new_entities: [],
  on_scene_updates: [
    { name: '沈砚', doing: '核对被雨水泡皱的货单', mood_state: '表面平静，心里记挂旧案', next_intent: '雨停后去医馆接人' },
  ],
  new_promises: [],
  stance_events: [],
  romance_events: [],
  memory_events: [
    {
      owner_names: ['沈砚'],
      entity_names: ['沈砚'],
      summary: '雨夜茶棚，沈砚把伞偏向她一侧',
      source_type: 'witnessed',
      source_detail: '第3天 20:40 渡口茶棚',
      salience: 'normal',
    },
  ],
  world_ripples: [],
  deceased_reports: [],
};

const STAGE2_DELTA = {
  narrative_note:
    '医馆后院的药炉一直烧到亥时。林薇把半页残账凑近炉口，等最后一行字卷成灰，才把药方底册塞进墙缝。\n\n渡口那边，沈砚对着被雨水泡皱的货单核了三遍，数目对不上。他没声张，只让人去请顾长庚。',
  focal_highlights: ['林薇在医馆后院烧掉了半页旧账', '沈砚在渡口茶棚核对被泡皱的货单', '青石渡水位上涨，夜间封渡'],
  voice_snippets: [{ entity_name: '林薇', text: '这件事，绝不能让沈砚先察觉。' }],
  entity_updates: [
    { name: '林薇', doing: '焚烧半页残账', mood_state: '不安', next_intent: '把药方底册藏进夹层' },
  ],
  thread_ops: [
    {
      op: 'add',
      kind: 'personal_plot',
      owner_id: 'npc_lin',
      title: '残账',
      content: '林薇在医馆后院烧掉半页旧账，账上记着济世堂与黑风寨的药材往来。',
      visibility: 'secret',
      risk_level: 'high',
    },
  ],
  reflections: [{ entity_id: 'npc_lin', trigger: '独自焚账', insight: '往后不能再轻信任何外人。' }],
};

function toolCall(id: string, name: string, args: unknown) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function completion(message: Record<string, unknown>, usage: Record<string, unknown>) {
  return new Response(JSON.stringify({ choices: [{ message }], usage }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const originalFetch = globalThis.fetch.bind(globalThis);
// 假 SillyTavern Files：让跨端同步在预览里真的能跑，包括冲突分支
const remoteFiles = new Map<string, string>();
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.includes('/chat/completions')) {
    if (slowMs) await new Promise((r) => setTimeout(r, slowMs));
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      messages: Array<{ role: string; content?: string | null; tool_calls?: unknown[] }>;
    };
    const system = String(body.messages[0]?.content ?? '');
    const usage = { prompt_tokens: 6_480, completion_tokens: 320, prompt_tokens_details: { cached_tokens: 5_900 } };
    if (system.includes('Stage 1')) {
      return completion({ content: JSON.stringify(STAGE1_JSON) }, {
        prompt_tokens: 2_310,
        completion_tokens: 412,
        prompt_tokens_details: { cached_tokens: 1_980 },
      });
    }
    const alreadyQueried = body.messages.some((m) => m.role === 'assistant' && m.tool_calls?.length);
    if (!alreadyQueried) {
      return completion({ content: '', tool_calls: [toolCall('tc_1', 'query_memory', { query: '残账 药材' })] }, usage);
    }
    return completion({ content: '', tool_calls: [toolCall('tc_2', 'commit_world_delta', STAGE2_DELTA)] }, usage);
  }
  if (url.includes('/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('/user/files/')) {
    const rel = decodeURIComponent(url.split('/user/files/')[1].split('?')[0]);
    const body = remoteFiles.get(rel);
    return body === undefined
      ? new Response('not found', { status: 404 })
      : new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (url.includes('/api/files/upload')) {
    const { name, data } = JSON.parse(String(init?.body ?? '{}')) as { name: string; data: string };
    remoteFiles.set(name, decodeURIComponent(escape(atob(data))));
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  // 预览台不联网：向量、精排之类的外部请求一律给空结果，让引擎走降级路径而不是等网络超时
  if (!url.startsWith(location.origin)) {
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return originalFetch(input, init);
}) as typeof fetch;

// ── 全局设置种子（走 GlobalSettingsSchema 解析） ───────────────
if (!localStorage.getItem('elsewhere_world_settings_v2')) {
  localStorage.setItem(
    'elsewhere_world_settings_v2',
    JSON.stringify({
      llm: {
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-preview-key',
        model: 'deepseek-chat',
        temperature: 0.3,
        maxTokens: 4096,
        timeoutMs: 120_000,
      },
      presets: {
        DeepSeek: {
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-preview-key',
          model: 'deepseek-chat',
          temperature: 0.3,
          maxTokens: 4096,
        },
        硅基流动: {
          baseUrl: 'https://api.siliconflow.cn/v1',
          apiKey: 'sk-preview-key-2',
          model: 'deepseek-ai/DeepSeek-V3',
          temperature: 0.3,
          maxTokens: 8192,
        },
      },
      worldbook_target: 'memory',
      memory: {
        embedding: { baseUrl: 'https://api.siliconflow.cn/v1', apiKey: 'sk-preview-key-2', model: 'BAAI/bge-m3' },
        decisions: {
          baseUrl: 'https://generativelanguage.googleapis.com',
          keysRaw: 'preview-key-1\npreview-key-2',
          model: 'gemini-2.5-flash',
        },
      },
    }),
  );
}

// ── 仓库与引擎 ────────────────────────────────────────────────
const repo = new MemoryWorldRepository();
const settings = JSON.parse(localStorage.getItem('elsewhere_world_settings_v2') ?? '{}');

if (!empty) {
  const seed = buildSeed();
  const current = seed.revisions.find(r => r.rev_id === seed.chat.head_rev_id)!;
  current.floor_content_hash = hashText(chatMessages[current.floor].mes);
  if (q.has('variables')) {
    current.snapshot.protagonist = {
      identity: '', outfit: '', status: '', resources: '旧记载有银两十两、干粮三份',
      resource_note_reviewed: true,
      story_resources: [{ name: '银两', value: '十两' }, { name: '干粮', value: '三份' }],
    };
  }
  if (q.has('calendar')) {
    current.story_time = '2028-02-28 09:00';
    current.story_day = parseStoryDay(current.story_time);
    current.snapshot.threads = current.snapshot.threads.map(t => ({
      ...t, due_day: current.story_day, last_progress_time: current.story_time,
    }));
  }
  if (crowd > 0) addCrowd(seed, crowd);
  await repo.saveChat(seed.chat);
  for (const rev of seed.revisions) await repo.saveRevision(rev, rev.rev_id === seed.chat.head_rev_id);
  await repo.upsertMemories(seed.memories);
  for (const scene of seed.scenes) await repo.saveScene(scene);
  for (const trace of seed.traces) await repo.saveRunTrace(trace);
}

/**
 * 往种子世界里塞进 N 个路人和一堆往来。
 * 真实聊天里几十个人物是常态，预览台只有 6 个人时，关系网与列表的规模问题根本暴露不出来。
 */
function addCrowd(seed: ReturnType<typeof buildSeed>, n: number): void {
  const head =
    seed.revisions.find((r) => r.rev_id === seed.chat.head_rev_id) ??
    seed.revisions[seed.revisions.length - 1];
  const snap = head.snapshot;
  const npcs = snap.entities.filter((e) => e.kind === 'npc');
  const relTemplate = snap.relations[0];
  for (let i = 0; i < n; i++) {
    const id = `npc_crowd_${i}`;
    const base = npcs[i % Math.max(1, npcs.length)];
    const peer = npcs[(i * 7) % Math.max(1, npcs.length)];
    snap.entities.push({
      ...structuredClone(base),
      entity_id: id,
      name: `路人${String(i + 1).padStart(2, '0')}`,
      identity_anchor: '临时拉来凑数的人',
      status: 'active',
    });
    if (relTemplate) {
      snap.relations.push({
        ...structuredClone(relTemplate),
        from_id: id,
        to_id: 'PLAYER',
        summary: `与路人${i + 1}的往来`,
        stance_value: 60 - (i % 45),
        affection_value: undefined,
      });
      if (peer) {
        snap.relations.push({
          ...structuredClone(relTemplate),
          from_id: id,
          to_id: peer.entity_id,
          summary: '点头之交',
          stance_value: undefined,
          affection_value: undefined,
        });
      }
    }
  }
}

const engine = new WorldEngine({
  readMessageResources,
  repo,
  llm: createOpenAiCaller(settings.llm ?? { baseUrl: '', apiKey: '', model: '' }),
  modelName: settings.llm?.model ?? '',
});

const host = document.createElement('div');
host.id = 'elsewhere-world-root';
document.body.appendChild(host);
createApp(App, { engine }).mount(host);

// ── 预览驱动（不进入产品代码） ────────────────────────────────
const TAB_LABEL: Record<string, string> = {
  now: '此刻',
  characters: '人物',
  world: '世界',
  graph: '关系与记忆',
  trace: '轨迹与设置',
};

function clickByText(selector: string, text: string): boolean {
  const el = [...document.querySelectorAll<HTMLElement>(selector)].find((n) =>
    (n.textContent ?? '').includes(text),
  );
  if (!el) return false;
  el.click();
  return true;
}

/** 等 Vue 完成一次 DOM 提交（两次 rAF） */
const tick = (): Promise<void> =>
  new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

const api = {
  async open() {
    if (!document.querySelector('.ew-shell')) {
      document.querySelector<HTMLElement>('.ew-orb')?.click();
      await tick();
    }
    return Boolean(document.querySelector('.ew-shell'));
  },
  async close() {
    if (document.querySelector('.ew-shell')) {
      document.querySelector<HTMLElement>('.ew-orb')?.click();
      await tick();
    }
  },
  async go(tab: string) {
    if (!(await api.open())) return false;
    const ok = clickByText('.ew-nav-btn', TAB_LABEL[tab] ?? tab);
    await tick();
    return ok;
  },
  async immersive(on: boolean) {
    const shell = document.querySelector('.ew-shell');
    if (!shell) return false;
    const want = on ? '沉浸见闻' : '上帝视角';
    const segs = [...shell.querySelectorAll<HTMLElement>('.ew-seg-btn')];
    if (segs.length) {
      const pressed = segs.find(
        (b) => b.getAttribute('aria-pressed') === 'true' || b.classList.contains('is-active'),
      );
      if (pressed?.textContent?.includes(want)) return true;
      const hit = segs.some((b) => {
        if (!b.textContent?.includes(want)) return false;
        b.click();
        return true;
      });
      await tick();
      return hit;
    }
    const toggle = [...shell.querySelectorAll<HTMLElement>('button')].find((b) =>
      /见闻|上帝/.test(b.textContent ?? ''),
    );
    if (!toggle) return false;
    const isCurrentlyGod = /上帝/.test(toggle.textContent ?? '');
    if (on === !isCurrentlyGod) return true;
    toggle.click();
    await tick();
    return true;
  },
  emit(type: string, ...args: unknown[]) {
    for (const fn of listeners.get(type) ?? []) fn(...args);
  },
  /** 假远端：看得到有哪些文件，也能把远端改成「另一台设备抢先改过」的状态 */
  remote: {
    files: () => [...remoteFiles.keys()],
    read: (rel: string) => remoteFiles.get(rel) ?? null,
    diverge(): boolean {
      const key = [...remoteFiles.keys()].find((k) => k.endsWith('__manifest.json'));
      if (!key) return false;
      const manifest = JSON.parse(remoteFiles.get(key) as string);
      manifest.head_rev_id = 'rev_from_other_device';
      manifest.etag = 'etag_from_other_device';
      remoteFiles.set(key, JSON.stringify(manifest));
      return true;
    },
  },
  get injectedPrompt() {
    return injectedPrompt;
  },
};

(globalThis as Record<string, unknown>).__pv = api;

if (startOpen) {
  await api.open();
  if (startTab !== 'now') await api.go(startTab);
  if (!startImmersive) await api.immersive(false);
}
