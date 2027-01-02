import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { compile, createRenderer, nextTick, ssrContextKey, type Component, type VNode } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import type { WorldEngine } from '@/engine/pipeline';
import type { DirectorEngine } from '@/director/engine';
import type { useDirectorUi } from '@/ui/director-bridge-ui';
import type { AutoSyncController } from '@/storage/sync';
import { buildFloorRangePayload } from '@/engine/floors';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { GENERATE_INTERCEPTOR_KEY, loadGlobalSettings, saveGlobalSettings } from '@/host/st-host';
import { MemoryWorldRepository } from '@/storage/repository';
import { GlobalSettingsSchema, RevisionSchema, createDefaultChatMeta, hashText, type DirectorSettings } from '@/storage/schema';

const chatId = 'quay';
const chapter = {
  theme: '寻回旧船', tone: '慢热', planned_climax: '未公布的结局', progress: '铺垫', weight: '推进',
  planned_scenes: 14, acts: [], current_act: 0, midpoint: { kind: '', content: '', passed: false },
};
const instruction = (action: string) => ({
  directive_id: action, beat: '阴影', beat_finished: false, tier: 2,
  hard_requirements: [action], public_reveals: [], avoid_list: [],
});
const modelReply = (value: unknown, tool_calls?: unknown[]) => Response.json({
  choices: [{ message: { role: 'assistant', content: JSON.stringify(value), tool_calls } }],
});
// Vitest 为 .vue 提供服务端渲染函数。额外编译原始工作台模板，以实际点击客户端导航。
const filename = 'src/ui/App.vue';
const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename });
const render = compile(descriptor.template!.content, {
  bindingMetadata: compileScript(descriptor, { id: 'workbench' }).bindings, prefixIdentifiers: true,
});
const renderer = createRenderer<object, object>({
  patchProp() {}, insert() {}, remove() {}, setText() {}, setElementText() {},
  createElement: () => Object.assign(new EventTarget(), { focus() {} }),
  createText: () => ({}), createComment: () => ({}),
  parentNode: () => null, nextSibling: () => null, insertStaticContent: () => [{}, {}],
});
type Root = { engine: WorldEngine; director: DirectorEngine };
type HostMessage = { mes: string; is_user?: boolean; swipe_id?: number };
type Workbench = {
  open: boolean; activeTab: string; ready: boolean; directorEnabled: boolean;
  directorState?: Awaited<ReturnType<DirectorEngine['getSnapshot']>>;
  directorRuntime: Awaited<ReturnType<DirectorEngine['getSnapshot']>>['runtime'];
  controls: ReturnType<typeof useDirectorUi>;
  syncCtrl: AutoSyncController;
  immersive: boolean; worldbookPreview: ReturnType<typeof projectWorldbookEntries>;
  directorModels: string[]; progressText: string;
  onImportSettings(file: File): Promise<void>;
  onImportChat(file: File): Promise<void>;
  onSyncPull(force?: boolean): Promise<void>;
  onSyncPush(force?: boolean): Promise<void>;
  refresh(): Promise<void>;
  visibleTabs: { id: string }[];
  onExportSettings(includeKeys: boolean): void;
  onSaveSwitches(patch: { director_enabled: boolean }): Promise<void>;
  saveDirectorSettings(settings: DirectorSettings): Promise<void>;
  saveDirectorLlm(config?: { model: string; baseUrl: string; apiKey: string }): void;
};
let unmount: (() => void) | undefined;

afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.doUnmock('@/storage/indexeddb');
  vi.doUnmock('vue');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function storage() {
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  });
  return items;
}

// 运行真正的入口和两个引擎。仅替换浏览器存储、酒馆、模型网络与渲染目标。
async function start(enabled = true, preWorld = false) {
  vi.resetModules();
  storage();
  const settings = GlobalSettingsSchema.parse({
    llm: { baseUrl: 'https://main.invalid/v1', model: 'main' },
    director_llm: { baseUrl: 'https://director.invalid/v1', model: 'director' },
    director: { onboarded: true, red_lines: ['不能沉船'] },
  });
  saveGlobalSettings(settings);
  const repo = new MemoryWorldRepository();
  const chat: HostMessage[] = [{ mes: '开场' }];
  if (!preWorld) await repo.saveRevision(RevisionSchema.parse({
    rev_id: 'start', chat_id: chatId, floor: 0, story_order: 0, created_at: 1, stage1_ok: true,
    floor_content_hash: hashText(chat[0].mes), snapshot: {
      threads: [{ thread_id: 'town', kind: 'world_plot', title: '港口', content: '开市' }],
    },
  }));
  const meta = await repo.getChat(chatId) ?? createDefaultChatMeta(chatId);
  Object.assign(meta.switches, { director_enabled: enabled, backstage_enabled: false, auto_update: false });
  await repo.saveChat(meta);
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  let prompt = '';
  const context = {
    chatId, chat, getRequestHeaders: () => ({ 'X-Test-Host': 'fixture' }),
    event_types: { MESSAGE_RECEIVED: 'reply', GENERATION_STOPPED: 'stop', CHAT_CHANGED: 'change', MESSAGE_SWIPED: 'swipe' },
    eventSource: {
      on: (key: string, fn: (...args: unknown[]) => unknown) => handlers.set(key, fn),
      removeListener: (key: string) => handlers.delete(key),
    },
    setExtensionPrompt: (_id: string, text: string) => { prompt = text; },
  };
  vi.stubGlobal('SillyTavern', { getContext: () => context });
  vi.stubGlobal('window', new EventTarget());
  window.confirm = () => true;
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    readyState: 'complete', getElementById: (id: string) => id === 'elsewhere-world-root' ? {} : null,
    createElement: () => ({ click() {} }),
  }));
  vi.stubGlobal('ElsewhereWorld', undefined);
  vi.stubGlobal('__elsewhereWorldMountedApp', undefined);
  vi.stubGlobal(GENERATE_INTERCEPTOR_KEY, undefined);
  const network = vi.fn<typeof fetch>(async () => modelReply({ chapter, directive: instruction('到岸边找船') }));
  const files = new Map<string, string>();
  vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url);
    if (path.startsWith('/user/files/')) {
      const file = files.get(decodeURIComponent(path.substring('/user/files/'.length).split('?')[0]));
      return file ? new Response(file) : new Response(null, { status: 404 });
    }
    if (path === '/api/files/upload') {
      const { name, data } = JSON.parse(String(init?.body));
      files.set(name, Buffer.from(data, 'base64').toString('utf8'));
      return Response.json({});
    }
    return network(url, init);
  });
  let root!: Root;
  let page!: Workbench;
  let vnode!: VNode;
  const failures: unknown[] = [];
  vi.doMock('@/storage/indexeddb', () => ({ IndexedDbWorldRepository: class { constructor() { return repo; } } }));
  vi.doMock('vue', async () => ({
    ...await vi.importActual<typeof import('vue')>('vue'),
    createApp(component: Component, props: Root) {
      root = props;
      const app = renderer.createApp({ ...component, render }, props);
      app.provide(ssrContextKey, { modules: new Set<string>() });
      app.config.errorHandler = error => failures.push(error);
      return {
        mount() {
          const vm = app.mount({});
          page = Reflect.get(vm.$, 'setupState') as Workbench;
          vnode = vm.$.vnode;
          unmount = () => app.unmount();
        },
      };
    },
  }));
  await import('@/index');
  await vi.waitFor(() => expect(page.ready).toBe(true));
  const { engine, director } = root;
  const stage1 = vi.fn(async () => ({
    content: JSON.stringify({ story_time: '第2天', days_elapsed: 1 }), tool_calls: [],
    usage: { prompt: 1, completion: 1, cached: 0 },
  }));
  const backstage = vi.fn(async () => { throw new Error('幕后未开启'); });
  engine.setLlmCaller(stage1);
  engine.setBackstageLlmCaller(backstage);
  const messages = () => chat.map((m, floor) => ({ floor, isUser: !!m.is_user, text: m.mes }));
  const round = async (text: string, swipeId = 0) => {
    const head = (await repo.getRevision((await repo.getChat(chatId))!.head_rev_id!))!;
    chat.splice(head.floor + 1, chat.length, { mes: '过河', is_user: true }, { mes: text, swipe_id: swipeId });
    const floor = chat.length - 1;
    return engine.runRound({ chatId, floor, swipeId, ...buildFloorRangePayload(messages(), head.floor, floor) });
  };
  const project = async () => {
    const chat = (await repo.getChat(chatId))!;
    const rev = (await repo.getRevision(chat.head_rev_id!))!;
    const directorEnabled = chat.switches.director_enabled;
    const directorGuidance = directorEnabled ? await director.getActiveMainPrompt(chatId, rev.rev_id) : '';
    return projectWorldbookEntries(rev, { directorEnabled, directorGuidance }).filter(e => e.id === 'director_guidance');
  };
  const generate = () => Reflect.get(globalThis, GENERATE_INTERCEPTOR_KEY)([], 0, undefined, 'normal') as Promise<void>;
  const event = (name: string, ...args: unknown[]) => handlers.get(name)!(...args);
  return { engine, director, repo, stage1, backstage, network, page, chat, round, messages, project, generate, event, context, files,
    prompt: () => prompt, settings, failures, rootNode: () => vnode.component!.subTree };
}

const jsonFile = (value: unknown) => new File([JSON.stringify(value)], 'fixture.json');

async function delayedRun(f: Awaited<ReturnType<typeof start>>) {
  let release!: (r: Response) => void;
  f.network.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
  const result = f.director.runManualOrchestrate(chatId);
  await vi.waitFor(() => expect(release).toBeDefined());
  const signal = f.network.mock.calls.at(-1)![1]!.signal!;
  return { signal, finish: async () => {
    release(modelReply({ chapter, directive: instruction('迟到的安排') }));
    expect((await result).ok).toBe(false);
  } };
}

describe('内置导演总装', () => {
  it('建档前注入红线，支持讨论、采纳、灵感和空版本送达回执，实时读取导演温度', async () => {
    const f = await start(true, true);
    const ui = f.page.controls;
    expect((await f.repo.getChat(chatId))?.head_rev_id).toBeNull();
    await vi.waitFor(() => expect(f.prompt()).toContain('不能沉船'));
    saveGlobalSettings({ ...f.settings, director_llm: { ...f.settings.director_llm!, temperature: 0 } });
    f.network.mockResolvedValueOnce(modelReply({ reply: '讨论', summary: '听见岸上的钟声' }));
    await ui.discuss('如何开场？');
    expect(JSON.parse(String(f.network.mock.calls[0][1]?.body)).temperature).toBe(0);
    await vi.waitFor(() => expect(f.page.directorRuntime.pending_proposal).toBeTruthy());
    const mark = vi.spyOn(f.director, 'markOneShotDelivered');
    await ui.confirm(f.page.directorRuntime.pending_proposal!.message_id);
    await vi.waitFor(() => expect(f.prompt()).toContain('听见岸上的钟声'));
    expect(mark).not.toHaveBeenCalled();
    await f.generate();
    expect(f.prompt()).toContain('不能沉船');
    expect(mark).toHaveBeenCalledWith(chatId, f.page.directorRuntime.adopted_oneshot_guide!.id, null);
    f.chat.push({ mes: '渡口开门了。' });
    await f.event('reply', 1);
    expect((await f.director.getSnapshot(chatId)).runtime.adopted_oneshot_guide).toBeNull();
    f.network.mockImplementationOnce(async (_, options) => {
      const { categories } = JSON.parse(JSON.parse(String(options?.body)).messages[1].content) as { categories: string[] };
      return modelReply({ candidates: categories.map(category => ({
        category, title: '启航', suggestion: '水手解开缆绳', public_reason: '潮水已涨',
      })) });
    });
    await ui.generate();
    await vi.waitFor(() => expect(f.page.directorRuntime.inspiration_candidates).toHaveLength(3));
    await ui.adopt(f.page.directorRuntime.inspiration_candidates[0].id);
    await vi.waitFor(() => expect(f.prompt()).toContain('水手解开缆绳'));
    expect(await f.repo.listDirectorLedgers(chatId)).toEqual([]);
  });

  it('世界书未绑定时零回执，收到回复仍保留建议，恢复注入后仅有效正文能消费', async () => {
    const f = await start();
    f.network.mockResolvedValueOnce(modelReply({ reply: '讨论', summary: '举起船灯' }));
    await f.page.controls.discuss('给一个动作');
    await vi.waitFor(() => expect(f.page.directorRuntime.pending_proposal).toBeTruthy());
    await f.page.controls.confirm(f.page.directorRuntime.pending_proposal!.message_id);
    await vi.waitFor(() => expect(f.prompt()).toContain('举起船灯'));
    const mark = vi.spyOn(f.director, 'markOneShotDelivered');
    const consume = vi.spyOn(f.director, 'consumeOneShotAfterMainGen');
    saveGlobalSettings({ ...f.settings, worldbook_target: 'char_primary' });
    await f.generate();
    expect(f.prompt()).toBe('');
    f.chat.push({ mes: '船靠岸了。' });
    await f.event('reply', 1);
    expect(mark).not.toHaveBeenCalled();
    expect(consume).not.toHaveBeenCalled();
    const guide = (await f.director.getSnapshot(chatId)).runtime.adopted_oneshot_guide!;
    expect(guide.text).toBe('举起船灯');
    saveGlobalSettings(f.settings);
    await f.generate();
    expect(mark).toHaveBeenCalledWith(chatId, guide.id, 'start');
    f.chat.push({ mes: '玩家', is_user: true }, { mes: '  ' });
    await f.event('reply', 2);
    await f.event('reply', 3);
    expect(consume).not.toHaveBeenCalled();
    f.chat[3].mes = '船灯亮了。';
    await f.event('reply', 3);
    expect(consume).toHaveBeenCalledWith(chatId, guide.id);
  });

  it.each(['import', 'pull'])('%s 替换相同版本也立即中止旧编排，恢复的账本不被覆盖', async kind => {
    const f = await start();
    await f.director.runManualOrchestrate(chatId);
    const bundle = (await f.repo.exportChatBundle(chatId))!;
    const saved = await f.repo.getDirectorLedger(chatId, 'start');
    expect(saved?.state?.directive?.hard_requirements).toEqual(['到岸边找船']);
    if (kind === 'pull') await f.page.onSyncPush();
    await f.director.runCommand(chatId, { type: 'clear-ledger' });
    expect((await f.repo.getDirectorLedger(chatId, 'start'))?.state).toBeNull();
    const delayed = await delayedRun(f);
    if (kind === 'pull') await f.page.onSyncPull(true);
    else await f.page.onImportChat(jsonFile(bundle));
    expect(delayed.signal.aborted).toBe(true);
    await delayed.finish();
    expect(await f.repo.getDirectorLedger(chatId, 'start')).toEqual(saved);
    expect(f.prompt()).toContain('到岸边找船');
  });

  it('导入全局停用配置，主动清理已注入指导并取消在途编排', async () => {
    const f = await start();
    await f.generate();
    expect(f.prompt()).toContain('不能沉船');
    const delayed = await delayedRun(f);
    await f.page.onImportSettings(jsonFile({ ...f.settings, enabled: false }));
    expect(delayed.signal.aborted).toBe(true);
    await delayed.finish();
    expect(f.prompt()).toBe('');
    expect(f.page.directorState).toBeUndefined();
    expect(await f.repo.listDirectorLedgers(chatId)).toEqual([]);
  });

  it('同一份档案在沉浸预览隐藏底牌，上帝视角保留完整多行原文', async () => {
    const f = await start();
    const secret_scheme = '调包信物\n再从密道离开';
    const rev = (await f.repo.getRevision('start'))!;
    await f.repo.saveRevision(RevisionSchema.parse({
      ...rev, snapshot: { entities: [{ entity_id: 'npc', name: '阿青', kind: 'npc', state: { secret_scheme } }] },
    }));
    await f.page.refresh();
    // 直接读取工作台交给预览页的条目，不在无浏览器的测试渲染器中挂载设置页。
    f.page.open = true;
    f.page.activeTab = 'trace';
    const detail = () => f.page.worldbookPreview.find(e => e.id === 'detail:npc')?.content;
    const immersive = detail();
    f.page.immersive = false;
    const god = detail();
    f.page.open = false;
    expect(immersive).toContain('阿青');
    for (const text of ['幕后底牌', ...secret_scheme.split('\n')]) expect(immersive).not.toContain(text);
    expect(god).toContain('幕后底牌');
    expect(god).toContain(secret_scheme);
  });

  it('独立编排与清空账本均加入自动推送，讨论不触发写盘', async () => {
    const f = await start();
    await f.page.onImportSettings(jsonFile({ ...f.settings, auto_sync: true }));
    const scheduled = vi.spyOn(f.page.syncCtrl, 'schedulePush');
    await f.director.runManualOrchestrate(chatId);
    expect(scheduled).toHaveBeenCalledTimes(1);
    f.network.mockResolvedValueOnce(modelReply({ reply: '好', summary: '落帆' }));
    await f.page.controls.discuss('如何停船？');
    expect(scheduled).toHaveBeenCalledTimes(1);
    await f.page.controls.clearLedger();
    expect(scheduled).toHaveBeenCalledTimes(2);
    expect(scheduled.mock.calls.at(-1)?.[0]).toBe(chatId);
    expect((await f.repo.getDirectorLedger(chatId, 'start'))?.state).toBeNull();
    await f.page.syncCtrl.flushPending();
    const remote = [...f.files].find(([path]) => path.endsWith('__director_ledgers.json'));
    expect(JSON.parse(remote![1])).toMatchObject([{ rev_id: 'start', state: null }]);
  });

  it('切换回复后界面尚未刷新，清空命令携带旧版本并被拒绝', async () => {
    const f = await start();
    await f.director.runManualOrchestrate(chatId);
    await vi.waitFor(() => expect(f.page.directorState?.revId).toBe('start'));
    const original = (await f.repo.getRevision('start'))!;
    await f.repo.saveRevision({ ...original, rev_id: 'alternate', swipe_id: 1 });
    const row = { ...(await f.repo.getDirectorLedger(chatId, 'start'))!, rev_id: 'alternate' };
    await f.repo.saveDirectorLedger(row);
    const run = vi.spyOn(f.director, 'runCommand');
    await f.page.controls.clearLedger();
    expect(run).toHaveBeenCalledWith(chatId, { type: 'clear-ledger' }, { expectedRevId: 'start' });
    expect(f.page.progressText).toContain('版本已变化');
    expect(await f.repo.getDirectorLedger(chatId, 'alternate')).toEqual(row);
  });

  it('切换聊天同步清除上个聊天的导演快照，读取期间不展示旧讨论', async () => {
    const f = await start();
    f.network.mockResolvedValueOnce(modelReply({ reply: '旧讨论', summary: '旧提议' }));
    await f.page.controls.discuss('问候');
    await vi.waitFor(() => expect(f.page.directorState?.runtime.history.length).toBeGreaterThan(0));
    f.context.chatId = 'other';
    f.event('change');
    expect(f.page.directorState).toBeUndefined();
    expect(f.page.directorRuntime.history).toEqual([]);
    await vi.waitFor(() => expect(f.page.directorEnabled).toBe(false));
  });

  it('查询导演模型直连受阻时使用酒馆代理和宿主请求头', async () => {
    const f = await start();
    vi.stubGlobal('location', { origin: 'https://tavern.invalid' });
    f.network.mockRejectedValueOnce(new TypeError('CORS')).mockResolvedValueOnce(Response.json({ data: [{ id: 'new-director' }] }));
    await f.page.controls.fetchModels(f.settings.director_llm!);
    expect(f.page.directorModels).toEqual(['new-director']);
    const [direct, proxy] = f.network.mock.calls;
    expect(proxy[0]).toBe('/proxy/' + encodeURIComponent(String(direct[0])));
    expect(new Headers(proxy[1]?.headers).get('X-Test-Host')).toBe('fixture');
  });

  it('等待导演时原楼被编辑，宿主活动会中止编排', async () => {
    const f = await start();
    const delayed = await delayedRun(f);
    f.chat[0].mes = '新开场';
    await vi.waitFor(() => expect(delayed.signal.aborted).toBe(true));
    await delayed.finish();
    expect(await f.repo.listDirectorLedgers(chatId)).toEqual([]);
  });

  it('导演关闭时删楼只投影一次，工作台仍收到分支变动', async () => {
    const f = await start(false);
    await f.round('船已靠岸。');
    const notify = vi.fn();
    const stop = f.director.subscribe(notify);
    const inject = vi.spyOn(f.context, 'setExtensionPrompt');
    const sync = vi.spyOn(f.engine, 'syncWorldbookForChat');
    f.chat.length = 1;
    await f.engine.rollbackFloorDelete(chatId, 0);
    expect(notify).toHaveBeenCalledWith(chatId);
    expect(sync).not.toHaveBeenCalled();
    expect(inject).toHaveBeenCalledTimes(1);
    expect((await f.director.getSnapshot(chatId)).revId).toBe('start');
    stop();
  });

  it.each(['stream_broken', 'truncated', 'http'])('导演收到 %s 后不发起第二次无工具请求', async kind => {
    const f = await start();
    const response = kind === 'stream_broken'
      ? new Response('data: {"choices":[{"delta":{"content":"未完成"}}]}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
      : kind === 'truncated' ? Response.json({ choices: [{ finish_reason: 'length', message: { content: '{}' } }] })
        : Response.json({ error: { code: 'unsupported_parameter', param: 'temperature' } }, { status: 400 });
    f.network.mockResolvedValueOnce(response);
    expect((await f.director.runManualOrchestrate(chatId)).ok).toBe(false);
    expect(f.network).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(f.network.mock.calls[0][1]?.body)).tools).toHaveLength(1);
    expect(await f.repo.getDirectorLedger(chatId, 'start')).toBeNull();
  });

  it('只有接口明确拒绝工具才以普通消息重试', async () => {
    const f = await start();
    f.network.mockResolvedValueOnce(Response.json({
      error: { code: 'unsupported_parameter', param: 'tools' },
    }, { status: 400 }));
    expect((await f.director.runManualOrchestrate(chatId)).ok).toBe(true);
    expect(f.network).toHaveBeenCalledTimes(2);
    const [first, second] = f.network.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(first.tools).toHaveLength(1);
    expect(second.tools).toBeUndefined();
  });

  it('关闭时轻量刷新与完整召回均不访问导演提示，也不写账本或创建条目', async () => {
    const f = await start(false);
    const prompt = vi.spyOn(f.director, 'getActiveMainPrompt');
    const save = vi.spyOn(f.repo, 'saveDirectorLedger');
    await f.round('摆渡人到了。');
    await f.engine.syncWorldbookForChat(chatId);
    await f.generate();
    expect(f.stage1).toHaveBeenCalledTimes(1);
    expect(f.network).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(await f.project()).toEqual([]);
    expect(f.prompt()).not.toContain('不能沉船');
  });

  it('独立于幕后，在已提交楼层用清理过的正文编排，完整与轻量投影保留章约、指令、红线', async () => {
    const f = await start();
    const recall = vi.spyOn(f.engine, 'prepareMainAiContext');
    const { revision } = await f.round('<think>不应传入</think>渡船靠岸。');
    expect(revision.stage2_status).toBe('skipped');
    expect(f.backstage).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(f.prompt()).toContain('到岸边找船'));
    expect(recall).not.toHaveBeenCalled();
    expect(f.network).toHaveBeenCalledTimes(1);
    const request = JSON.parse(String(f.network.mock.calls[0][1]?.body));
    expect(request.model).toBe('director');
    expect(JSON.parse(request.messages[1].content).currentFloorText).toBe('渡船靠岸。');
    const entries = await f.project();
    expect(entries).toHaveLength(1);
    await f.generate();
    expect(recall).toHaveBeenCalledTimes(1);
    for (const text of ['寻回旧船', '慢热', '到岸边找船', '不能沉船']) {
      expect(entries[0].content).toContain(text);
      expect(f.prompt()).toContain(text);
    }
    expect(f.prompt()).not.toContain('未公布的结局');
    await f.page.onSaveSwitches({ director_enabled: false });
    expect(f.prompt()).not.toContain('到岸边找船');
    expect(f.page.directorEnabled).toBe(false);
  });

  it('召回进行中完成编排，仍只查一次记忆并在本次生成前合入最新指令', async () => {
    const f = await start();
    const prepare = f.engine.prepareMainAiContext.bind(f.engine);
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const recall = vi.spyOn(f.engine, 'prepareMainAiContext').mockImplementationOnce(async (...args) => {
      await wait;
      return prepare(...args);
    });
    const completed = vi.fn();
    f.engine.events.on('recall:updated', completed);
    const generation = f.generate();
    await vi.waitFor(() => expect(recall).toHaveBeenCalledTimes(1));
    const result = await f.director.runManualOrchestrate(chatId);
    finish();
    await generation;
    expect(result.ok).toBe(true);
    expect(recall).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(f.prompt()).toContain('到岸边找船');
  });

  it('独立模型缺项时沿用主模型，查阅一次记忆后关闭工具，正文被改则拒绝调用', async () => {
    const f = await start();
    saveGlobalSettings({ ...f.settings, director_llm: { ...f.settings.director_llm!, baseUrl: ' ' } });
    f.network.mockResolvedValueOnce(modelReply({}, [{
      id: 'read', type: 'function', function: { name: 'lookup_evidence', arguments: JSON.stringify({ memory_ids: ['M'] }) },
    }]));
    await f.round('船沿湿漉漉的。');
    await vi.waitFor(() => expect(f.prompt()).toContain('到岸边找船'));
    const [first, last] = f.network.mock.calls.map(([, options]) => JSON.parse(String(options?.body)));
    expect(first.model).toBe('main');
    expect(first.tools[0].function.name).toBe('lookup_evidence');
    expect(last.tools).toBeUndefined();
    expect(last.messages.at(-1).role).toBe('tool');
    expect(f.network).toHaveBeenCalledTimes(2);
    f.chat[1].mes = '上游改道';
    await f.director.runManualOrchestrate(chatId);
    expect(f.network).toHaveBeenCalledTimes(2);
  });

  it('切换候选恢复原分支，删楼立即中止仍在等待的编排，旧请求不能写回', async () => {
    const f = await start();
    const first = (await f.round('船已靠岸。')).revision;
    await vi.waitFor(() => expect(f.prompt()).toContain('到岸边找船'));
    await f.engine.switchSwipe(chatId, 2, 1, f.messages());
    f.network.mockResolvedValueOnce(modelReply({ chapter, directive: instruction('去找水手') }));
    await f.round('水手来了。', 1);
    await vi.waitFor(() => expect(f.prompt()).toContain('去找水手'));
    f.chat[2] = { mes: '船已靠岸。', swipe_id: 0 };
    expect((await f.engine.switchSwipe(chatId, 2, 0, f.messages())).matched).toBe(true);
    await vi.waitFor(() => expect(f.prompt()).toContain('到岸边找船'));
    expect((await f.director.getSnapshot(chatId)).revId).toBe(first.rev_id);
    let late!: (r: Response) => void;
    f.network.mockImplementationOnce(() => new Promise<Response>(resolve => { late = resolve; }));
    const waiting = (await f.round('风吹动了帆。')).revision;
    await vi.waitFor(() => expect(late).toBeDefined());
    f.chat.length = 3;
    await f.engine.rollbackFloorDelete(chatId, 2);
    expect(f.network.mock.calls.at(-1)![1]?.signal?.aborted).toBe(true);
    late(modelReply({ directive: instruction('迟到的安排') }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await f.repo.getDirectorLedger(chatId, waiting.rev_id)).toBeNull();
    expect((await f.director.getSnapshot(chatId)).ledger!.directive!.hard_requirements).toEqual(['到岸边找船']);
    expect(f.prompt()).not.toContain('迟到的安排');
  });

  it.each(['discussion', 'inspiration'])('采纳 %s 后立即重投，中止保留，成功收到正文才消耗一次', async source => {
    const f = await start();
    const recall = vi.spyOn(f.engine, 'prepareMainAiContext');
    const guide = '在码头等人';
    if (source === 'discussion') {
      f.network.mockResolvedValueOnce(modelReply({ reply: '讨论口吻', summary: guide }));
      await f.director.sendDiscussion(chatId, '去哪儿？');
      await f.director.confirmProposal(chatId);
    } else {
      f.network.mockImplementationOnce(async (_, options) => {
        const body = JSON.parse(String(options?.body));
        const { categories } = JSON.parse(body.messages[1].content) as { categories: string[] };
        return modelReply({ candidates: categories.map(category => ({ category, title: '等候', suggestion: guide, public_reason: '旧约' })) });
      });
      await f.director.generateInspirations(chatId);
      await vi.waitFor(() => expect(f.page.directorRuntime.inspiration_candidates).toHaveLength(3));
      await f.director.adoptInspiration(chatId, f.page.directorRuntime.inspiration_candidates[0].id);
    }
    await vi.waitFor(() => expect(f.prompt()).toContain(guide));
    expect(f.prompt()).not.toContain('讨论口吻');
    expect(recall).not.toHaveBeenCalled();
    await f.generate();
    await f.event('stop');
    f.chat.push({ mes: '玩家输入', is_user: true }, { mes: '未完成' });
    await f.event('reply', 2);
    expect((await f.director.getSnapshot(chatId)).runtime.adopted_oneshot_guide).not.toBeNull();
    await f.generate();
    expect(f.prompt()).toContain(guide);
    f.chat[2].mes = '码头传来脚步声。';
    await f.event('reply', 2);
    expect((await f.director.getSnapshot(chatId)).runtime.adopted_oneshot_guide).toBeNull();
    await f.round('码头传来脚步声。');
    await vi.waitFor(() => expect(f.prompt()).toContain('到岸边找船'));
    expect(f.prompt()).not.toContain(guide);
    expect(recall).toHaveBeenCalledTimes(2);
  });

  it('正文生成期间替换了建议，迟到的旧回复不能消耗新建议', async () => {
    const f = await start();
    const adopt = async (summary: string) => {
      f.network.mockResolvedValueOnce(modelReply({ reply: '讨论', summary }));
      await f.director.sendDiscussion(chatId, '提供建议');
      await f.director.confirmProposal(chatId);
      await vi.waitFor(() => expect(f.prompt()).toContain(summary));
    };
    await adopt('第一条建议');
    await f.generate();
    await adopt('第二条建议');
    f.chat.push({ mes: '刚收到的回复' });
    await f.event('reply', 1);
    expect((await f.director.getSnapshot(chatId)).runtime.adopted_oneshot_guide?.text).toBe('第二条建议');
  });

  it('入口传入两个引擎，工作台可进入导演页、编辑偏好和模型、脱敏导出', async () => {
    const f = await start();
    expect(f.engine.repo).toBe(f.repo);
    expect(f.page.visibleTabs.some(t => t.id === 'director')).toBe(true);
    f.page.open = true;
    await nextTick();
    const find = (node: VNode, test: (n: VNode) => boolean): VNode | undefined => {
      if (test(node)) return node;
      if (Array.isArray(node.children)) {
        for (const item of node.children) {
          if (item && typeof item === 'object' && 'type' in item) {
            const hit = find(item as VNode, test);
            if (hit) return hit;
          }
        }
      }
      return undefined;
    };
    const tab = find(f.rootNode(), node => node.props?.['aria-label'] === '导演');
    expect(tab).toBeDefined();
    tab!.props!.onClick();
    await nextTick();
    expect(f.page.activeTab).toBe('director');
    expect(f.page.open).toBe(true);
    expect(find(f.rootNode(), node => node.props?.presetDefaults !== undefined ||
      node.props?.['preset-defaults'] !== undefined)?.component).toBeTruthy();
    await f.page.onSaveSwitches({ director_enabled: false });
    await f.page.onSaveSwitches({ director_enabled: true });
    await vi.waitFor(() => expect(f.page.directorState?.enabled).toBe(true));
    await f.page.saveDirectorSettings({ ...f.settings.director, red_lines: ['尊重选择'] });
    expect(loadGlobalSettings().director.red_lines).toEqual(['尊重选择']);
    expect(f.prompt()).toContain('尊重选择');
    f.page.saveDirectorLlm({ baseUrl: 'https://unit.invalid', model: 'new-model', apiKey: 'fixture-only' });
    expect(loadGlobalSettings().director_llm?.model).toBe('new-model');
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
    f.page.onExportSettings(false);
    const exported = JSON.parse(await (url.mock.calls[0][0] as Blob).text());
    expect(exported.director_llm.apiKey).toBe('');
    expect(loadGlobalSettings().director_llm?.apiKey).toBe('fixture-only');
    f.page.saveDirectorLlm();
    expect(loadGlobalSettings().director_llm).toBeUndefined();
    expect(f.failures).toEqual([]);
  });

  it('配置损坏时保留有效导演字段和独立模型，不覆盖原存储', () => {
    const items = storage();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw = JSON.stringify({
      injection_depth: -2, director_llm: { model: 'director', temperature: 9, baseUrl: 'https://unit.invalid' },
      director: { tier: 7, red_lines: ['保留'], auto_orchestrate: false },
    });
    items.set('elsewhere_world_settings_v2', raw);
    const saved = loadGlobalSettings();
    expect(saved.director_llm).toMatchObject({ model: 'director', temperature: 2 });
    expect(saved.director).toMatchObject({ tier: 2, red_lines: ['保留'], auto_orchestrate: false });
    expect(items.get('elsewhere_world_settings_v2')).toBe(raw);
  });
});
