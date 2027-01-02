import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, createSSRApp, h, nextTick, ssrContextKey, type Component } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { MemoryWorldRepository } from '@/storage/repository';
import { BootstrapLoreCatalogSchema, GlobalSettingsSchema, MemoryRecordSchema, RevisionSchema, WorldDeltaSchema, createDefaultChatMeta, hashText } from '@/storage/schema';
import { buildFloorRangePayload, floorContentHash, packBranchFloor } from '@/engine/floors';
import { WorldEngine } from '@/engine/pipeline';
import { applyManualEntityPatch } from '@/engine/manual-ops';
import { createOpenAiCaller } from '@/engine/llm-client';
import { buildStage2Tools, buildStage2Turn0Messages } from '@/engine/prompts';
import { createWorldReadAPI } from '@/director-bridge/api';
import App from '@/ui/App.vue';
import CharactersPage from '@/ui/pages/CharactersPage.vue';
import GraphMemoryPage from '@/ui/pages/GraphMemoryPage.vue';
import NowPage from '@/ui/pages/NowPage.vue';
import TraceInspector from '@/ui/pages/TraceInspector.vue';
import TraceSettingsPage from '@/ui/pages/TraceSettingsPage.vue';
import WorldPage from '@/ui/pages/WorldPage.vue';

const chatId = 'port';
const settings = GlobalSettingsSchema.parse({ llm: { model: 'example', apiKey: '', baseUrl: 'https://unit.invalid/v1' } });
const messages = () => ['开场', '买票', '登船', '问路', '抵达', '取信', '回家'].map((text, floor) => ({
  floor, text, swipeId: 0, isUser: floor % 2 === 1,
}));
const source = { charKey: 'card', charName: '渡口', description: '沿海小镇', scenario: '', openingText: '开场', entries: [] };
const reply = (data: object) => ({ content: JSON.stringify(data), tool_calls: [], usage: { prompt: 1, completion: 1, cached: 0 } });
const bootReply = { initial_story_time: '第1天', npcs: [{ name: '水手', identity_anchor: '值班水手' }] };
const ctx = { chatId, title: '渡口', charKey: 'card', messages: messages() };
const writeJson = vi.fn(async () => {});
const readCatalog = vi.fn(async () => BootstrapLoreCatalogSchema.parse({
  char_key: ctx.charKey, char_name: ctx.title, description: source.description, scenario: '', opening_text: '开场',
}));
let events: {
  onMessageSwiped(floor: number, swipe: number): Promise<void>;
  onMessageDeleted(floor: number): Promise<void>;
};

vi.mock('@/host/st-host', () => ({
  loadGlobalSettings: () => settings, saveGlobalSettings: () => true,
  currentChatId: () => chatId, readCurrentChatContext: () => ({ ...ctx }),
  isCurrentChat: (id: string, key: string) => id === chatId && key === ctx.charKey,
  loadOrbPosition: () => null, mountHostMenuEntry: () => undefined,
  createStFilesTransport: () => ({ readJson: async () => null, writeJson }),
  saveOrbPosition: () => {}, readMessageResources: () => [], fillChatInput: () => true,
  applyWorldInjection: async () => {}, subscribeHostEvents: (handlers: typeof events) => { events = handlers; },
  readWorldLoreCatalog: () => readCatalog(),
  buildWorldLoreSourceFromCatalog: () => source,
}));

// 用 Vue 自己的挂载和更新周期测试切换顺序，不依赖浏览器或真实酒馆。
const renderer = createRenderer<object, object>({
  patchProp() {}, insert() {}, remove() {}, setText() {}, setElementText() {},
  createElement: () => new EventTarget(), createText: () => ({}), createComment: () => ({}),
  parentNode: () => null, nextSibling: () => null, insertStaticContent: () => [{}, {}],
});
const cleanups: (() => void)[] = [];
function mount(component: Component, props: Record<string, unknown>) {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', new EventTarget());
  const container = {};
  const app = renderer.createApp(component, props);
  app.provide(ssrContextKey, { modules: new Set<string>() });
  const root = h(component, props);
  root.appContext = app._context;
  renderer.render(root, container);
  cleanups.push(() => renderer.render(null, container));
  return {
    page: Reflect.get(root.component!, 'setupState'),
    update: (patch: object) => {
      const next = h(component, { ...props, ...patch });
      next.appContext = app._context;
      renderer.render(next, container);
    },
  };
}
afterEach(() => {
  cleanups.splice(0).forEach(dispose => dispose());
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  ctx.messages = messages();
});

function seed(id: string, floor: number, snapshot: object = {}) {
  return RevisionSchema.parse({
    chat_id: chatId, rev_id: id, floor, created_at: 1, story_order: floor, stage1_ok: true,
    floor_content_hash: hashText(ctx.messages[floor].text), snapshot,
  });
}
async function workbench(options: Record<string, unknown> = {}) {
  const repo = new MemoryWorldRepository();
  const committed: (string | null)[] = [];
  const engine = new WorldEngine({
    repo, llm: async () => reply({ ...bootReply, story_time: '第1天' }),
    onWorldCommitted: async rev => { committed.push(rev?.rev_id ?? null); },
  });
  vi.spyOn(engine, 'setLlmCaller').mockImplementation(() => {});
  await engine.ensureChat(chatId);
  await repo.saveRevision(seed('opening', 0), true);
  const { page } = mount(App, { engine, ...options });
  await page.refresh();
  return { repo, engine, page, committed };
}

describe('回复分支与推演队列', () => {
  it('世界书只展示当前聊天当前版本找回的记忆', async () => {
    const { page } = await workbench();
    page.activeTab = 'trace';
    page.open = true;
    const recalled = MemoryRecordSchema.parse({
      chat_id: chatId, memory_id: 'boat', created_rev_id: 'opening', created_at: 1,
      summary: '旧渡船停在南岸', content_hash: 'boat', source_type: 'witnessed',
    });
    const preview = (revId: string, id = chatId) => {
      page.lastRecall = { chatId: id, revId, recalledMemories: [recalled] };
      return page.worldbookPreview.map((entry: { content: string }) => entry.content).join('');
    };
    expect(preview('opening')).toContain(recalled.summary);
    expect(preview('previous')).not.toContain(recalled.summary);
    expect(preview('opening', 'another')).not.toContain(recalled.summary);
  });

  it('仅筛选设定时排队的自动同步，在筛选结束后完成推送', async () => {
    vi.useFakeTimers();
    const { page, engine, repo } = await workbench();
    await engine.clearChatData(chatId, null);
    await vi.advanceTimersByTimeAsync(501); // 先完成工作台挂载后的首次补读。
    await page.refresh();
    const catalog = BootstrapLoreCatalogSchema.parse({
      ...await readCatalog(),
      entries: ['码头', '船行'].map(name => ({
        entry_key: name, book_name: '沿海小镇', source_kind: 'chat', uid: name, name, content: name, char_count: 40000,
      })),
    });
    readCatalog.mockResolvedValueOnce(catalog);
    await page.bootstrap.open();
    const html = await renderPage(NowPage, {
      revision: null, scenes: [], busy: false, skillsEnabled: false, immersive: true,
      bootstrap: page.bootstrap, unprocessedAiFloors: [],
    }, () => {});
    expect(html).toContain('沿海小镇');
    expect(html).toContain('约 2 批');
    let finish!: () => void;
    vi.spyOn(engine, 'selectBootstrapLoreWithAi').mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { finish = resolve; });
      return { selectedKeys: [], excludedReasonsByKey: { 码头: '已记载' }, totalCount: 1, keptCount: 0, usage: reply({}).usage };
    });
    page.globalSettings = { ...settings, auto_sync: true };
    writeJson.mockClear();
    const filtering = page.bootstrap.filter(['码头']);
    expect(page.bootstrapAiBusy).toBe(true);
    expect(page.busy).toBe(false);
    await repo.saveRevision(seed('new', 2), true);
    engine.events.emit('world:mutated', { chatId });
    await vi.advanceTimersByTimeAsync(3000);
    expect(writeJson).not.toHaveBeenCalled();
    finish();
    await filtering;
    expect(page.bootstrapAiBusy).toBe(false);
    expect(page.bootstrap.selectedKeys).toEqual(['船行']);
    await vi.advanceTimersByTimeAsync(3000);
    expect(writeJson).toHaveBeenCalledWith(expect.stringContaining('manifest.json'), expect.anything());
  });

  it('导演预览使用本版本实际生成的指导，分支变化后立即撤下旧内容', async () => {
    const getActiveMainPrompt = vi.fn(async () => '只展示已公开的登船约定');
    const director = {
      subscribe: () => () => {}, dispose() {}, invalidateChat() {},
      getSnapshot: async () => ({ chatId, revId: 'opening', ledger: null, busy: false }),
      getActiveMainPrompt,
    };
    const { page, engine, repo } = await workbench({ director });
    await engine.updateChatSwitches(chatId, { director_enabled: true });
    await page.refresh();
    page.activeTab = 'trace';
    page.open = true;
    const guidance = () => page.worldbookPreview.find((entry: { id: string }) => entry.id === 'director_guidance')?.content;
    await vi.waitFor(() => expect(guidance()).toBe('只展示已公开的登船约定'));
    expect(getActiveMainPrompt).toHaveBeenCalledWith(chatId, 'opening');
    const calls = getActiveMainPrompt.mock.calls.length;
    page.immersive = !page.immersive;
    expect(guidance()).toBe('只展示已公开的登船约定');
    expect(getActiveMainPrompt).toHaveBeenCalledTimes(calls);
    await repo.saveRevision(seed('new', 2), true);
    await page.refresh();
    expect(guidance()).toBeUndefined();
  });

  it('三个模型列表都通过宿主连接读取', async () => {
    const hostFetch = vi.fn(async () => Response.json({ data: [{ id: 'unit-model' }] }));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('不应直连')));
    const { page } = await workbench({ hostFetch });
    await page.onFetchModels(settings.llm);
    await page.onFetchBackstageModels(settings.llm);
    await page.controls.fetchModels(settings.llm);
    expect(hostFetch).toHaveBeenCalledTimes(3);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('删楼使正在等待读取的旧切换失效', async () => {
    const { repo, engine } = await workbench();
    await repo.saveRevision({ ...seed('deleted', 4), parent_rev_id: 'opening',
      floor_content_hash: floorContentHash(buildFloorRangePayload(ctx.messages, 0, 4)) }, true);
    const meta = await engine.ensureChat(chatId);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(engine, 'ensureChat').mockImplementationOnce(async () => { await gate; return meta; });
    const swipe = vi.spyOn(engine, 'switchSwipe');
    const waiting = events.onMessageSwiped(4, 0);
    ctx.messages = ctx.messages.slice(0, 3);
    await events.onMessageDeleted(2);
    release();
    await waiting;
    expect(swipe).not.toHaveBeenCalled();
    expect((await repo.getChat(chatId))?.head_rev_id).toBe('opening');
  });

  it('建档只允许写入选取设定时的分支，建档途中出现新进度也不能覆盖', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => {
      await repo.saveRevision(seed('new', 2), true);
      return reply(bootReply);
    } });
    const bootstrap = () => engine.bootstrapWorld({ chatId, source, expectedHeadRevId: null });
    await expect(bootstrap()).rejects.toMatchObject({ name: 'AbortError' });
    await expect(bootstrap()).rejects.toMatchObject({ name: 'AbortError' });
    expect((await repo.getChat(chatId))?.head_rev_id).toBe('new');
    expect(await repo.getBootstrapTemplate(source.charKey)).toBeNull();
  });

  it('勾选期间完成推演会收起旧预检清单', async () => {
    const { engine, repo, page } = await workbench();
    await engine.clearChatData(chatId, null);
    await page.refresh();
    await page.bootstrap.open();
    expect(page.bootstrap.catalog).toBeTruthy();
    const { revision } = await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: '登船' });
    expect(page.bootstrap.catalog).toBeNull();
    await page.bootstrap.confirm();
    expect((await repo.getChat(chatId))?.head_rev_id).toBe(revision.rev_id);
  });

  it.each([2, 4])('从第 %i 楼补录含首条玩家发言，切回时整批校验', async startFloor => {
    const { page, engine } = await workbench();
    const end = startFloor + 2;
    ctx.messages = ctx.messages.slice(0, end + 1);
    await page.onBatchCatchup({ startFloor, batchSize: 2 });
    const batch = packBranchFloor(ctx.messages, { parent: seed('opening', 0), from: 0 }, end, { firstAiFloor: startFloor });
    expect(batch.latestReply).toContain(ctx.messages[startFloor - 1].text);
    if (startFloor === 4) expect(batch.latestReply).not.toContain('登船');
    expect(page.revision.floor_content_hash).toBe(floorContentHash(batch));
    await engine.switchSwipe(chatId, end, 1, ctx.messages);
    expect((await engine.switchSwipe(chatId, end, 0, ctx.messages)).matched).toBe(true);
    ctx.messages[startFloor - 1].text = '改签';
    expect((await engine.switchSwipe(chatId, end, 0, ctx.messages)).matched).toBe(false);
  });

  it('清空锚点在首次提交后消失，切回仍按原来的补录范围核验', async () => {
    const { page, engine } = await workbench();
    await engine.clearChatData(chatId, 2);
    await page.onBatchCatchup({ startFloor: 4, batchSize: 2 });
    expect(page.revision.floor).toBe(6);
    ctx.messages[1].text = '清空前的剧情';
    expect((await engine.switchSwipe(chatId, 6, 0, ctx.messages)).matched).toBe(true);
  });

  it('旧表单不能在新回复创建或覆盖物品，删除的记录不能被编辑复活', async () => {
    const { engine, repo } = await workbench();
    const item = { name: '船票', item_id: 'ticket' };
    const old = seed('old', 2, { items: [item] });
    const next = seed('new', 2);
    await repo.saveRevision(old, true);
    const { page, update } = mount(NowPage, {
      revision: old, scenes: [], immersive: true, busy: false, skillsEnabled: true,
      unprocessedAiFloors: [],
    });
    page.openItemEdit(old.snapshot.items[0]);
    expect(page.editingItemId).toBe('ticket');
    await repo.saveRevision(next, true);
    update({ revision: next });
    await nextTick();
    expect(page.editingItemId).toBeNull();
    expect(await engine.upsertSnapshotRecord(chatId, 'item', { name: '旧草稿' }, old.rev_id)).toBeNull();
    expect(await engine.upsertSnapshotRecord(chatId, 'item', item, next.rev_id)).toBeNull();
    expect((await repo.getRevision(next.rev_id))?.snapshot.items).toEqual([]);
  });

  it.each(['回复编号', '正文'])('暂停时改变%s，恢复时绝不先注入旧分支', async change => {
    const { committed, page, repo } = await workbench();
    ctx.messages = ctx.messages.slice(0, 3);
    await repo.saveRevision({ ...seed('old', 2), parent_rev_id: 'opening' }, true);
    await page.onToggleEnabled(false);
    if (change === '回复编号') ctx.messages[2].swipeId++;
    else ctx.messages[2].text = '船已开走';
    await page.onToggleEnabled(true);
    expect(committed).toEqual(['opening']);
    expect(page.revision.rev_id).toBe('opening');
  });

  it('暂停期间切到已有回复时直接注入匹配分支', async () => {
    const { committed, page, repo } = await workbench();
    ctx.messages = ctx.messages.slice(0, 3);
    await repo.saveRevision({ ...seed('other', 2), swipe_id: 1, parent_rev_id: 'opening',
      floor_content_hash: floorContentHash(buildFloorRangePayload(ctx.messages, 0, 2)) }, false);
    await repo.saveRevision({ ...seed('old', 2), parent_rev_id: 'opening' }, true);
    await page.onToggleEnabled(false);
    ctx.messages[2].swipeId = 1;
    await page.onToggleEnabled(true);
    expect(committed).toEqual(['other']);
    expect(page.revision.rev_id).toBe('other');
  });

  it.each(['补录', '建档'])('%s期间的新回复在结束后自动处理一次', async job => {
    vi.useFakeTimers();
    const { page, engine } = await workbench();
    await engine.updateChatSwitches(chatId, { auto_update: true, lag_one_floor: false, min_reply_chars: 0, update_every_n: 1 });
    if (job === '建档') {
      await engine.clearChatData(chatId, null);
      await page.refresh();
      await page.bootstrap.open();
    }
    ctx.messages = ctx.messages.slice(0, 3);
    const runs = vi.spyOn(engine, 'runRound');
    const running = job === '补录'
      ? page.onBatchCatchup({ startFloor: 2, batchSize: 1 })
      : page.bootstrap.confirm();
    ctx.messages = messages().slice(0, 5);
    await page.runUpdate(false);
    await running;
    await vi.advanceTimersByTimeAsync(601);
    expect(runs.mock.calls.map(([req]) => req.floor)).toEqual(job === '补录' ? [2, 4] : [4]);
  });
});

describe('流式响应', () => {
  it('未发送完成标记直接断流，不能将残缺的正文交给提取器', async () => {
    const stream = 'data: {"choices":[{"delta":{"content":"12"}}]}\n\n';
    const caller = createOpenAiCaller(settings.llm, async () => new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream' },
    }));
    await expect(caller({ messages: [] })).rejects.toThrow(/完成标记/);
  });

  it('拒绝夹在合法正文中的损坏数据帧', async () => {
    const stream = 'data: {"choices":[{"delta":{"content":"12"}}]}\n\ndata: {"choices":\n\ndata: [DONE]\n\n';
    const caller = createOpenAiCaller(settings.llm, async () => new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream' },
    }));
    await expect(caller({ messages: [] })).rejects.toThrow(/数据帧/);
  });

  it('收到分块的 DONE 后立即取消读取，忽略同块尾部，不等服务端断开', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"完成"}}]}\r\n\r\ndata: [DO'));
        controller.enqueue(encoder.encode('NE]\r\n\r\ndata: broken\n\n'));
      }, cancel,
    });
    const caller = createOpenAiCaller(settings.llm, async () => new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream' },
    }));
    expect((await caller({ messages: [] })).content).toBe('完成');
    expect(cancel).toHaveBeenCalledOnce();
  });
});

async function renderPage(component: Component, props: Record<string, unknown>, inspect: (page: any) => void) {
  const app = createSSRApp(component, props);
  app.mixin({ created() { if (!this.$parent) inspect(Reflect.get(this.$, 'setupState')); } });
  return renderToString(app);
}

describe('公开视图与手改', () => {
  const revision = seed('public', 2, {
    entities: [
      { entity_id: 'crew', kind: 'npc', name: '船长', aliases: ['阿舟', '白鹭的弟弟'], background: '白鹭的家人' },
      { entity_id: 'hidden', kind: 'npc', name: '白鹭', visibility: 'secret' },
    ],
    protagonist: { identity: '白鹭的旅伴', outfit: '蓑衣' },
    continuation_points: ['等白鹭来', '去渡口'],
    relations: [{ from_id: 'crew', to_id: 'PLAYER', summary: '白鹭的朋友', impression: '酷似白鹭', tags: ['白鹭'] }],
    clues: [{ clue_id: 'wake', title: '船票', question: '白鹭上船了吗？', confirmed_facts: ['白鹭订了票'] }],
  });
  const memories = [MemoryRecordSchema.parse({
    chat_id: chatId, memory_id: 'arrival', created_rev_id: 'public', created_at: 1, source_type: 'witnessed',
    content_hash: 'arrival', summary: '客船到了', key_dialogue: '白鹭走下船', owner_ids: ['crew'],
  })];
  it.each([
    ['记忆', GraphMemoryPage, 'memories', '客船到了'],
    ['世界', WorldPage, 'rumors', '船票'],
    ['此刻', NowPage, '', '去渡口'],
    ['人物', CharactersPage, '', '船长'],
  ] as const)('%s页只在上帝视角显示公开材料里提到的保密姓名', async (_, component, tab, known) => {
    const render = (immersive: boolean) => renderPage(component, {
      revision, immersive, memories, scenes: [], busy: false, skillsEnabled: false,
      physiologyEnabled: false, unprocessedAiFloors: [],
    }, page => { if (tab) page.activeTab = tab; });
    const html = await render(true);
    expect(html).toContain(known);
    expect(html.includes('白鹭')).toBe(false);
    expect(await render(false)).toContain('白鹭');
  });

  it.each(['', '安心'])('人物编辑仅提交改动并保留隐藏别名和身世，心情为「%s」', async mood => {
    const onUpdateEntity = vi.fn();
    await renderPage(CharactersPage, { revision, memories, immersive: true, physiologyEnabled: false, onUpdateEntity }, page => {
      page.openEditForm(page.selectedNpc);
      expect(page.editDraft).toMatchObject({ aliasesText: '阿舟', background: '' });
      page.editDraft.mood_state = mood;
      page.submitEditForm(page.selectedNpc);
    });
    const patch = onUpdateEntity.mock.calls[0]?.[1] ?? {};
    expect(patch).toStrictEqual(mood ? { state: { mood_state: mood } } : {});
    expect(onUpdateEntity).toHaveBeenCalledTimes(mood ? 1 : 0);
    const saved = applyManualEntityPatch(revision, 'crew', patch);
    expect(saved.snapshot.entities[0]).toMatchObject({
      aliases: ['阿舟', '白鹭的弟弟'], background: '白鹭的家人',
    });
  });

  it('主角档案和表单都隐藏保密姓名，只改衣着不会清空身份', async () => {
    const onUpdateProtagonist = vi.fn();
    const props = { revision, scenes: [], busy: false, skillsEnabled: false, immersive: true,
      unprocessedAiFloors: [], onUpdateProtagonist };
    for (const editing of [false, true]) {
      const html = await renderPage(NowPage, props, page => {
        page.activeNowTab = 'me';
        page.editingProto = editing;
      });
      expect(html).toContain('蓑衣');
      expect(html).not.toContain('白鹭');
    }
    const { page } = mount(NowPage, props);
    page.saveProtoEdit({ identity: '', outfit: '雨衣' });
    expect(onUpdateProtagonist).toHaveBeenCalledWith({ outfit: '雨衣' });
  });

  it('全屏与普通关系图共用一张画布和同一份公开关系', async () => {
    const graph = (zoomOpen: boolean) => renderPage(GraphMemoryPage, { revision, immersive: true, memories }, page => {
      page.zoomOpen = zoomOpen;
      page.selectedPairKey = 'crew';
    });
    const normal = await graph(false);
    const full = await graph(true);
    expect(full).toContain('ew-zoom-modal');
    expect(normal).not.toContain('ew-zoom-modal');
    expect(full.split('<svg')).toHaveLength(2);
    expect(full.split('<svg')[1].split('</svg>')[0]).toBe(normal.split('<svg')[1].split('</svg>')[0]);
    expect(full).not.toContain('白鹭');
  });

  it('已揭晓的边在任一端转为保密后只在上帝视角可见', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => reply({}) });
    const api = createWorldReadAPI(repo);
    const rev = seed('rev', 2, {
      entities: [{ entity_id: 'a', name: '甲', kind: 'npc' }, { entity_id: 'b', name: '乙', kind: 'npc' }],
      disclosure_edges: [['a', 'b'], ['b', 'a']].map(([subject_id, object_id]) => ({
        edge_id: subject_id, subject_id, object_id, relation: '实为', reveal_order: 1,
      })),
    });
    await engine.ensureChat(chatId);
    await repo.saveRevision(rev, true);
    const visible = async () => (await api.getCurrentRevision(chatId, { scope: 'public' }))?.snapshot.disclosure_edges;
    expect(await visible()).toHaveLength(2);
    const revision = await engine.updateEntityPatch(chatId, 'b', { visibility: 'secret' });
    expect(await visible()).toEqual([]);
    expect((await api.getCurrentRevision(chatId))?.snapshot.disclosure_edges).toHaveLength(2);
    for (const immersive of [true, false]) {
      const html = await renderPage(GraphMemoryPage, { revision, immersive, memories: [] }, page => {
        page.activeTab = 'know';
        expect(page.disclosures).toHaveLength(immersive ? 0 : 2);
      });
      if (immersive) expect(html).not.toContain('乙');
    }
  });

  const traceSettings = {
    immersive: true, chat: createDefaultChatMeta(chatId), revisions: [], globalSettings: settings,
    pluginEnabled: true, llmConfig: settings.llm, memoryConfig: settings.memory,
    recallRefreshing: false, lastSkip: null, modelCandidates: [], backstageModelCandidates: [],
    fetchingModels: false, fetchingBackstageModels: false, syncStatusText: '', syncConflict: null,
    remoteUpdateAvailable: false, busy: false,
  };

  it('主接口和幕后模型各自保留选择，获取模型时共用参数校验', async () => {
    const onFetchModels = vi.fn(), onFetchBackstageModels = vi.fn();
    const html = await renderPage(TraceSettingsPage, {
      ...traceSettings, traces: [], worldbookPreview: [], lastRecall: null,
      backstageLlmConfig: { ...settings.llm, model: 'backstage' },
      modelCandidates: ['main-choice'], backstageModelCandidates: ['second-choice'],
      onFetchModels, onFetchBackstageModels,
    }, page => {
      for (const editor of page.editors) {
        editor.seconds = 1;
        editor.form.maxTokens = 100;
        page.requestModels(editor);
      }
    });
    expect(html).toContain('main-choice');
    expect(html).toContain('second-choice');
    expect(onFetchModels).toHaveBeenCalledWith(expect.objectContaining({
      model: 'example', timeoutMs: 5000, maxTokens: 256,
    }));
    expect(onFetchBackstageModels).toHaveBeenCalledWith(expect.objectContaining({
      model: 'backstage', timeoutMs: 5000, maxTokens: 256,
    }));
  });

  it('设置中的运行记录同时展示当前记忆、世界书预览与逐楼统计', async () => {
    const html = await renderPage(TraceSettingsPage, {
      ...traceSettings,
      traces: [{ run_id: 'run', floor: 2, duration_ms: 1234, stage1_usage: { prompt: 4, cached: 3, completion: 2 },
        stage2_turns: [], notes: [], degrade_reasons: [], memory_mode: 'fallback_local' }],
      worldbookPreview: [{ id: 'dock', comment: '渡口', constant: true, keys: [], content: '潮水回落' }],
      lastRecall: { at: 1, mode: 'fallback_local', degradeReasons: [], chronicleIndexCount: 0,
        fixedIds: ['arrival'], recalledMemories: [{ ...memories[0], key_dialogue: '' }] },
    }, page => { page.activeArea = 'traces'; });
    for (const label of ['客船到了', '近期记忆', '潮水回落', '第 2 楼', '1.2 秒', '75%']) expect(html).toContain(label);
  });

  it('沉浸视角不显示幕后请求、记忆和变更，即便原预览页签已经选中', async () => {
    const trace = {
      run_id: 'run', created_at: 1, duration_ms: 10, stage1_usage: reply({}).usage, floor: 2,
      stage2_turns: [], notes: [], degrade_reasons: [], memory_mode: 'fallback_local',
      stage2_preview: { turn0_request: '幕后计划', hot_memories: ['私密记忆'], final_delta: '幕后行动' },
    };
    for (const immersive of [true, false]) {
      const html = await renderPage(TraceInspector, {
        immersive, chat: createDefaultChatMeta(chatId), traces: [trace], pluginEnabled: true,
        worldbookPreview: [], lastRecall: null, recallRefreshing: false, lastSkip: null,
      }, page => {
        for (const [key, content] of [['s2req', '幕后计划'], ['s2hot', '私密记忆'], ['s2delta', '幕后行动']]) {
          page.previewTabByRun.run = key;
          expect(page.previewContent(trace)).toBe(immersive ? '' : content);
        }
      });
      if (immersive) {
        for (const label of ['幕后请求', '幕后记忆', '幕后变更', '幕后行动']) expect(html).not.toContain(label);
      }
      else expect(html).toContain('幕后行动');
    }
  });

  it('删除所属人物只终止未结个人线，移除知情、物品与负责人中的旧引用', async () => {
    const { engine, repo } = await workbench();
    const rev = seed('rev', 2, {
      entities: [{ entity_id: 'a', name: '甲', aliases: ['水手'], kind: 'npc' },
        { entity_id: 'f', kind: 'faction', name: '船队', leader_name: '甲' }],
      items: [{ item_id: 'i', name: '船票', owner: '甲' }],
      clues: [{ clue_id: 'c', title: '沉船', question: '去向', knowers: ['水手', 'PLAYER'], related_names: ['甲'] }],
      threads: ['active', 'incubating', 'converging', 'completed'].map(status => ({
        thread_id: status, owner_id: 'a', status, kind: 'personal_plot', title: '调查', content: '寻找线索',
      })),
    });
    await repo.saveRevision(rev, true);
    const snap = (await engine.deleteEntity(chatId, 'a'))!.snapshot;
    expect(snap.threads.map(t => t.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'completed']);
    expect(snap.threads.every(t => t.owner_id === null)).toBe(true);
    expect(snap.clues[0]).toMatchObject({ knowers: ['主角'], related_names: [] });
    expect(snap.items[0].owner).toBe('未知');
    expect(snap.entities[0].leader_name).toBeUndefined();
    expect(rev.snapshot.threads[0].status).toBe('active');
  });

  it('地区编辑和搜索不泄露保密主事方，保存不清空关联', async () => {
    const revision = seed('r', 2, { entities: [
      { entity_id: 'f', kind: 'faction', name: '密会', visibility: 'secret' },
      { entity_id: 'r', kind: 'region', name: '码头', controller: '幕后代理人', ruler_faction_id: 'f' },
    ] });
    const onUpdateEntity = vi.fn();
    const html = await renderPage(WorldPage, { revision, immersive: true, onUpdateEntity }, page => {
      page.activeTab = 'regions';
      page.regionSearch = '幕后代理人';
      expect(page.filteredRegionGroups).toHaveLength(0);
      page.regionSearch = '';
      page.openEntityEdit(page.activeRegion);
      expect(page.entityDraft.controller).toBe('');
      page.saveEntityEdit(page.activeRegion);
      page.openEntityEdit(page.activeRegion);
    });
    expect(html).not.toContain('幕后代理人');
    const patch = onUpdateEntity.mock.calls[0][1];
    expect(patch).not.toHaveProperty('controller');
    expect(patch).not.toHaveProperty('ruler_faction_id');
  });
});

it('幕后工具按公历日期或剧情日提交期限，只允许保密线索', () => {
  const tool = buildStage2Tools().find(t => t.function.name === 'commit_world_delta')!;
  expect(tool.function.parameters).toMatchObject({ properties: {
    thread_ops: { items: { properties: { due_day: { anyOf: [{ type: 'integer' }, { type: 'string' }] } } } },
    clue_ops: { items: { properties: { visibility: { enum: ['secret'] } } } },
  } });
  for (const due_day of ['2026-12-30', 3]) {
    const delta = WorldDeltaSchema.parse({ thread_ops: [{ op: 'add', due_day }] });
    expect(delta.thread_ops[0].due_day).toEqual(expect.any(Number));
  }
  const prompt = buildStage2Turn0Messages({
    chat: createDefaultChatMeta(chatId), snapshot: seed('r', 2).snapshot, storyTime: '第2天', storyDay: 2,
    storyOrder: 2, timeSpanHours: 3, focusNpcIds: [], hotMemories: [],
  })[0].content;
  expect(prompt).toContain('YYYY-MM-DD');
  expect(prompt).not.toMatch(/days_elapsed|due_minute/);
});
