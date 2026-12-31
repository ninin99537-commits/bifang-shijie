import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRenderer, createSSRApp, h, nextTick, ssrContextKey, type Component } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { MemoryWorldRepository } from '@/storage/repository';
import { GlobalSettingsSchema, RevisionSchema, WorldDeltaSchema, createDefaultChatMeta, hashText } from '@/storage/schema';
import { buildFloorRangePayload, floorContentHash, packBranchFloor } from '@/engine/floors';
import { WorldEngine } from '@/engine/pipeline';
import { createOpenAiCaller } from '@/engine/llm-client';
import { buildStage2Tools, buildStage2Turn0Messages } from '@/engine/prompts';
import { createWorldReadAPI } from '@/director-bridge/api';
import App from '@/ui/App.vue';
import GraphMemoryPage from '@/ui/pages/GraphMemoryPage.vue';
import NowPage from '@/ui/pages/NowPage.vue';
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
let events: {
  onMessageSwiped(floor: number, swipe: number): Promise<void>;
  onMessageDeleted(floor: number): Promise<void>;
};

vi.mock('@/host/st-host', () => ({
  loadGlobalSettings: () => settings, saveGlobalSettings: () => true,
  currentChatId: () => chatId, readCurrentChatContext: () => ({ ...ctx }),
  isCurrentChat: (id: string, key: string) => id === chatId && key === ctx.charKey,
  loadOrbPosition: () => null, mountHostMenuEntry: () => undefined, createStFilesTransport: () => ({}),
  saveOrbPosition: () => {}, readMessageResources: () => [], fillChatInput: () => true,
  applyWorldInjection: async () => {}, subscribeHostEvents: (handlers: typeof events) => { events = handlers; },
  readWorldLoreCatalog: async () => ({ char_key: ctx.charKey, entries: [] }),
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
async function workbench() {
  const repo = new MemoryWorldRepository();
  const committed: (string | null)[] = [];
  const engine = new WorldEngine({
    repo, llm: async () => reply({ ...bootReply, story_time: '第1天' }),
    onWorldCommitted: async rev => { committed.push(rev?.rev_id ?? null); },
  });
  vi.spyOn(engine, 'setLlmCaller').mockImplementation(() => {});
  await engine.ensureChat(chatId);
  await repo.saveRevision(seed('opening', 0), true);
  const { page } = mount(App, { engine });
  await page.refresh();
  return { repo, engine, page, committed };
}

describe('回复分支与推演队列', () => {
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
    await page.onOpenBootstrapPicker();
    expect(page.bootstrapCatalog).toBeTruthy();
    const { revision } = await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: '登船' });
    expect(page.bootstrapCatalog).toBeNull();
    await page.onConfirmBootstrap();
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
      bootstrapCatalog: null, bootstrapSelectedKeys: [], bootstrapExcludedReasons: {},
      bootstrapAiBusy: false, bootstrapHasSavedSelection: false, bootstrapBatchChars: 60000,
      bootstrapResumeInfo: null, unprocessedAiFloors: [],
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
    if (job === '建档') await engine.clearChatData(chatId, null);
    ctx.messages = ctx.messages.slice(0, 3);
    const runs = vi.spyOn(engine, 'runRound');
    const running = job === '补录'
      ? page.onBatchCatchup({ startFloor: 2, batchSize: 1 })
      : page.executeBootstrapRun({ chatId, source });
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

  it('沉浸视角不显示幕后请求、记忆和变更，即便原预览页签已经选中', async () => {
    const trace = {
      run_id: 'run', created_at: 1, duration_ms: 10, stage1_usage: reply({}).usage, floor: 2,
      stage2_turns: [], notes: [], degrade_reasons: [], memory_mode: 'fallback_local',
      stage2_preview: { turn0_request: '幕后计划', hot_memories: ['私密记忆'], final_delta: '幕后行动' },
    };
    for (const immersive of [true, false]) {
      const html = await renderPage(TraceSettingsPage, {
        immersive, chat: createDefaultChatMeta(chatId), revisions: [], traces: [trace], globalSettings: settings,
        pluginEnabled: true, llmConfig: settings.llm, memoryConfig: settings.memory, worldbookPreview: [],
        lastRecall: null, recallRefreshing: false, lastSkip: null, modelCandidates: [], backstageModelCandidates: [],
        fetchingModels: false, fetchingBackstageModels: false, syncStatusText: '', syncConflict: null,
        remoteUpdateAvailable: false, busy: false,
      }, page => {
        page.activeArea = 'traces';
        for (const [key, content] of [['s2req', '幕后计划'], ['s2hot', '私密记忆'], ['s2delta', '幕后行动']]) {
          page.previewTabByRun.run = key;
          expect(page.previewContent(trace)).toBe(immersive ? '' : content);
        }
      });
      if (immersive) expect(html).not.toMatch(/主脑底座|预筛记忆|主脑变更集|幕后行动/);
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
