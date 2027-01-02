import { describe, expect, it } from 'vitest';
import { mergeBootstrapOutputs } from '@/engine/bootstrap-merge';
import { LlmError, type LlmRequest } from '@/engine/llm-client';
import { buildRecallQueriesFromMessages, prepareMainAiContext } from '@/engine/main-recall';
import { buildStage2Tools, parseStage2Commit, toolArgumentError } from '@/engine/stage2-tools';
import {
  createHostFetch, GENERATE_INTERCEPTOR_KEY, readCurrentChatContext, subscribeHostEvents,
  syncMemoryPrompt, syncWorldbookEntries,
} from '@/host/st-host';
import { isTaggedWorldbookEntry, planWorldbookDiff } from '@/host/worldbook-diff';
import { clearVectorCaches, cosineSimilarity, searchMemoryVectors } from '@/memory/vector-search';
import { partitionSnapshotRecall } from '@/projection/snapshot-recall';
import type { WorldbookEntrySpec } from '@/projection/worldbook';
import { appendEntityScar, applyEntityRenames, mergeEntityIdentity } from '@/rules/entity-identity';
import { applyKnowledgePropagations, reconcileIncomingMemories } from '@/rules/knowledge';
import { resolveModulePolicy } from '@/rules/plugins';
import {
  computeBirthdayReminder, computeDisplayAge, deadlineFields, deriveBirthDateFromAge,
  formatStoryTimeWithWeekday, parseStoryDay, utcDateToEpochDay,
} from '@/storage/calendar';
import { compareRevisionHeaders, completeBranchIds, ownershipChecks, recordIntegrityError, revisionTreeIds } from '@/storage/record-integrity';
import { BootstrapBatchOutputSchema, hashText, KnowledgePropagationInputSchema, SceneRecordSchema } from '@/storage/schema';
import { installMockSillyTavernHost } from './helpers/mock-host';
import { createMockFetch, createQueuedLlmCaller } from './helpers/mock-llm';
import {
  makeChatMeta, makeClock, makeClue, makeDirectorLedger, makeEntity, makeMemory, makeRelation,
  makeRevision, makeRumor, makeSeededRng, makeSnapshot, makeTestRepo, makeThread,
} from './helpers/world-fixtures';

const spec: WorldbookEntrySpec = { id: 'pier', comment: '渡口', constant: false, keys: ['渡口'], content: '末班船已开', role: 'detail' };
const branches = ['root', 'side', { rev_id: 'head', parent_rev_id: 'root' }];

describe('可复现的世界数据', () => {
  it('时钟和随机序列互相独立，零种子也能推进', () => {
    const a = makeClock(100), b = makeClock(100);
    expect([a.advance(5), a.advance(), a.now(), b.now()]).toEqual([105, 106, 106, 100]);
    const sequence = (seed: number) => Array.from({ length: 8 }, makeSeededRng(seed));
    const first = sequence(0);
    expect(sequence(0)).toEqual(first);
    expect(sequence(1)).not.toEqual(first);
    expect(new Set(first).size).toBe(8);
    expect(first.every(x => x >= 0 && x < 1)).toBe(true);
  });

  it('嵌套字段由正式契约补全和校验，每个快照持有独立数据', () => {
    const person = makeEntity({ state: { doing: '撑船' } });
    const snap = makeSnapshot({ entities: [person] });
    snap.entities[0].state.changed_fields.push('doing');
    expect(person.state.changed_fields).toEqual([]);
    expect(makeEntity().state.changed_fields).toEqual([]);
    expect(makeChatMeta({ switches: { skills: true } }).switches).toMatchObject({ skills: true, stance: true });
    expect(() => makeThread({ due_minute: 1440 })).toThrow();
    expect(() => makeDirectorLedger({ state: { finale_step: 6 } })).toThrow();
  });

  it('版本、记忆和导演账本一次入库，分叉沿各自祖先读取', async () => {
    const repo = await makeTestRepo({
      chat: { chat_id: 'harbor' }, revisions: branches, memories: [{ summary: '靠岸' }],
      director_ledgers: [{ rev_id: 'root', state: { tension: 4 } }],
    });
    expect((await repo.getChat('harbor'))?.head_rev_id).toBe('head');
    const rows = await repo.listRevisionHeaders('harbor');
    expect(revisionTreeIds(rows, 'head')).toEqual({ ancestors: new Set(['head', 'root']), all: new Set(['root', 'side', 'head']) });
    expect(await repo.listMemories('harbor')).toMatchObject([{ created_rev_id: 'head', summary: '靠岸' }]);
    expect(await repo.resolveDirectorLedger('harbor', 'head')).toMatchObject({ rev_id: 'root', state: { tension: 4 } });
    const chain = await makeTestRepo({ revisions: 3 });
    expect(completeBranchIds(await chain.listRevisionHeaders('chat'), 'r3')).toEqual(new Set(['r1', 'r2', 'r3']));
    await expect(makeTestRepo({ revisions: [{ parent_rev_id: 'missing' }] })).rejects.toThrow(/祖先链/);
  });
});

describe('模型与宿主隔离', () => {
  it('逐轮返回文本、JSON、工具、跨块流和原始异常，保存调用当时的请求', async () => {
    const tool = { id: 'c1', type: 'function' as const, function: { name: '查船', arguments: '{}' } };
    const error = new LlmError('rate_limit', '超限', 429);
    const sse = [
      'data: {"choices":[{"delta":{"content":"渡', '口"}}]}\r\ndata: {"choices":[{"delta":{"content":"见"}}]}\n\n',
      'data: {"usage":{"completion_tokens":3}}\n\ndata: [DONE]\n\n',
    ];
    const call = createQueuedLlmCaller(['好', { json: { ready: true } }, { tool_calls: [tool] }, { sse }, error]);
    const tools: LlmRequest['tools'] = [{ type: 'function', function: { name: '查船', description: '查询', parameters: {} } }];
    const req: LlmRequest = { messages: [{ role: 'user', content: '查时刻' }], temperature: 0, tools };
    const before = structuredClone(req);
    expect((await call(req)).content).toBe('好');
    req.messages[0].content = '修改后';
    tools.pop();
    expect(call.requests[0]).toEqual(before);
    expect(JSON.parse((await call(req)).content)).toEqual({ ready: true });
    expect((await call(req)).tool_calls).toEqual([tool]);
    expect(await call(req)).toMatchObject({ content: '渡口见', usage: { completion: 3 } });
    await expect(call(req)).rejects.toBe(error);
    await expect(call(req)).rejects.toThrow(/队列已耗尽/);
    expect(call.requests).toHaveLength(6);
  });

  it('已取消的请求仍被记录，不消耗下一轮结果，截断的流按客户端契约报错', async () => {
    const call = createQueuedLlmCaller(['下一轮', { sse: ['data: {"choices":[{"delta":{"content":"半句"}}]}\n'] }]);
    const signal = AbortSignal.abort();
    await expect(call({ messages: [], signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(call.requests[0].signal).toBe(signal);
    expect((await call({ messages: [] })).content).toBe('下一轮');
    await expect(call({ messages: [] })).rejects.toMatchObject({ kind: 'stream_broken' });
  });

  it('按方法和地址路由，保留 Request 的原始正文，未声明的地址直接报错', async () => {
    const url = 'https://model.test/rank';
    const send = createMockFetch([
      { url, method: 'GET', reply: { text: 'ready' } },
      { url: /\/rank$/, method: 'POST', reply: { json: { scores: [1] }, status: 201 } },
    ]);
    const text = '{ "query": "船" }';
    const response = await send(new Request(url, { method: 'POST', headers: { 'x-test': 'one' }, body: text }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ scores: [1] });
    expect(send.requests[0]).toMatchObject({ method: 'POST', url, text, body: { query: '船' } });
    expect(send.requests[0].headers.get('X-Test')).toBe('one');
    expect(await (await send(url)).text()).toBe('ready');
    await expect(send(url, { method: 'DELETE' })).rejects.toThrow(/DELETE/);
  });

  it('跨域失败后同源后续请求直接走代理，宿主头只发给代理', async ({ onTestFinished }) => {
    onTestFinished(installMockSillyTavernHost({ requestHeaders: { 'x-host': 'tavern' } }).cleanup);
    const url = 'https://model.test/v1/embeddings';
    const proxy = '/proxy/' + encodeURIComponent(url);
    const send = createMockFetch([
      { url, reply: new TypeError('CORS') }, { url: proxy, method: 'POST', reply: { json: { ok: true } } },
    ]);
    const request = createHostFetch(send);
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"input":["舟"]}' };
    await request(url, init);
    await request(url, init);
    expect(send.requests.map(r => r.url)).toEqual([url, proxy, proxy]);
    expect(send.requests.map(r => r.headers.get('x-host'))).toEqual([null, 'tavern', 'tavern']);
    expect(send.requests[1].body).toEqual({ input: ['舟'] });
    expect(send.requests[1].headers.get('content-type')).toBe('application/json');
  });

  it('隔离聊天、世界书、提示和事件，嵌套安装后完整还原全局属性', async () => {
    const keys = ['SillyTavern', 'TavernHelper', 'localStorage', 'location', GENERATE_INTERCEPTOR_KEY];
    const globals = () => keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
    const before = globals();
    const manual = { name: '原文', content: '原有记录' };
    const mock = installMockSillyTavernHost({ chatBook: 'log', worldbooks: { log: [manual] }, chat: [{ swipe_id: 2 }] });
    try {
      const seen: number[] = [];
      const off = subscribeHostEvents({
        onMessageSwiped: async (_, swipe) => { await Promise.resolve(); seen.push(swipe); },
        onBeforeGenerate: () => {},
      });
      await mock.emit(mock.host.event_types.MESSAGE_SWIPED, 0);
      expect(seen).toEqual([2]);
      syncMemoryPrompt('约定', { position: 'in_chat', depth: 3, role: 'user' });
      expect([...mock.extensionPrompts.values()]).toMatchObject([{ value: '约定', depth: 3, role: 1 }]);
      await syncWorldbookEntries([spec]);
      expect(mock.worldbooks.get('log')).toMatchObject([manual, { content: spec.content }]);
      await syncWorldbookEntries([]);
      expect(mock.worldbooks.get('log')).toEqual([manual]);
      const inner = installMockSillyTavernHost({ chatId: 'inner' });
      try {
        expect(readCurrentChatContext()?.chatId).toBe('inner');
        expect(inner.worldbooks.size).toBe(0);
      } finally { inner.cleanup(); }
      expect(readCurrentChatContext()?.chatId).toBe(mock.host.chatId);
      expect(Reflect.get(globalThis, GENERATE_INTERCEPTOR_KEY)).toBeTypeOf('function');
      off();
      expect(mock.events.size).toBe(0);
    } finally { mock.cleanup(); }
    expect(globals()).toEqual(before);
  });
});

describe('版本与记录完整性', () => {
  it('主线完整时仍检查旁支的断链、循环和重复编号', () => {
    const root = makeRevision();
    const side = makeRevision({ rev_id: 'side', parent_rev_id: 'bad' });
    expect(completeBranchIds([root, side], 'r1')).toEqual(new Set(['r1']));
    expect(revisionTreeIds([root, side], 'r1')).toBeNull();
    expect(revisionTreeIds([root, side, makeRevision({ rev_id: 'bad', parent_rev_id: 'side' })], 'r1')).toBeNull();
    expect(completeBranchIds([root, root], 'r1')).toBeNull();
  });

  it('分别校验记忆的创建和失效版本、场景归属与重复主键', () => {
    const ids = new Set(['r1', 'r2']), m = makeMemory({ invalidated_rev_ids: ['r2'] });
    const s = { scene_id: 's', rev_id: 'r2' };
    expect(recordIntegrityError(ids, [m], [s])).toBeNull();
    expect(recordIntegrityError(ids, [{ ...m, created_rev_id: 'x' }], [])).toMatch(/版本不存在/);
    expect(recordIntegrityError(ids, [{ ...m, invalidated_rev_ids: ['x'] }], [])).toMatch(/版本不存在/);
    expect(recordIntegrityError(ids, [m, m], [])).toMatch(/重复/);
    expect(recordIntegrityError(ids, [], [{ ...s, rev_id: 'x' }])).toMatch(/版本不存在/);
    expect(recordIntegrityError(ids, [], [s, s])).toMatch(/重复/);
  });

  it('同步头和三种记录都不能覆盖其他聊天，外来记录即使没有冲突也被拒绝', () => {
    const scene = SceneRecordSchema.parse({
      chat_id: 'chat', rev_id: 'r1', scene_id: 's', title: '夜', summary: '停航', narrative_markdown: '', created_at: 1,
    });
    const batch = { chat: makeChatMeta(), revisions: [makeRevision()], scenes: [scene], memories: [makeMemory()] };
    const claims = [...ownershipChecks({ ...batch, headRev: makeRevision({ rev_id: 'head' }) })];
    expect(claims.map(c => c.id)).toEqual(['r1', 'head', 'm1', 's']);
    for (const claim of claims) {
      claim.check(batch.chat);
      expect(() => claim.check({ chat_id: 'other' })).toThrow(/同步.*其他聊天/);
    }
    const foreign = [...ownershipChecks({ ...batch, chat: makeChatMeta({ chat_id: 'other' }) })];
    for (const claim of foreign) expect(() => claim.check()).toThrow(/备份.*其他聊天/);
  });

  it('优先成功版本，再按时间倒序，同分按编号升序，与插入顺序无关', () => {
    const row = (rev_id: string, created_at: number, stage1_ok = true) => makeRevision({ rev_id, created_at, stage1_ok });
    const rows = [row('failed', 9, false), row('A', 1), row('a', 2), row('Z', 2)];
    for (const order of [rows, [...rows].reverse()]) {
      expect(order.sort(compareRevisionHeaders).map(r => r.rev_id)).toEqual(['Z', 'a', 'A', 'failed']);
    }
  });
});

describe('剧情日历', () => {
  it('年龄按生日切换，跨年和闰日的提醒不依赖系统日期', () => {
    const birth = deriveBirthDateFromAge('20岁', '01-02', '2024-01-01', 'npc1');
    expect(birth).toBe('2003-01-02');
    expect(computeDisplayAge(birth, '2024-01-01')).toBe('20岁');
    expect(computeDisplayAge(birth, '2024-01-02')).toBe('21岁');
    expect(computeBirthdayReminder(birth, '2023-12-31')).toBe('2天后生日');
    expect(computeBirthdayReminder('02-29', '2023-02-28')).toBe('今日生日');
    expect(computeBirthdayReminder('02-29', '2024-02-28')).toBe('1天后生日');
    expect(deriveBirthDateFromAge('20岁', undefined, '第2天', 'npc1')).toBeUndefined();
  });

  it('拒绝无效日期，公历优先于剧情天数，约定精确到午夜', () => {
    expect(parseStoryDay('1900-02-29')).toBeNull();
    expect(parseStoryDay('第8天 1970-01-01')).toBe(0);
    expect(utcDateToEpochDay(100, 1, 1) - utcDateToEpochDay(99, 12, 31)).toBe(1);
    expect(formatStoryTimeWithWeekday('2024-02-29')).toBe('2024-02-29（周四）');
    const thread = makeThread({ due_day: parseStoryDay('2000-02-29'), due_minute: 0 });
    expect(deadlineFields(thread, true)).toEqual({ day: '2000-02-29', clock: '00:00' });
  });
});

describe('实体身份', () => {
  it('沿旧称连续揭名，同步线索和传闻，剔除正式名并阻止改为主角', () => {
    const snap = makeSnapshot({
      entities: [makeEntity({ name: '船夫', aliases: ['阿澄'], name_provisional: true })],
      clues: [makeClue({ related_names: ['船夫', '阿澄'], knowers: ['船夫'] })],
      rumors: [makeRumor({ channels: ['船夫'] })],
    });
    applyEntityRenames(snap, ['小舟', '阿澄', '林舟'].map(to_name => ({ from_name: '船夫', to_name })),
      { playerName: '林舟', playerRegionId: null });
    expect(snap.entities[0]).toMatchObject({ name: '阿澄', aliases: ['船夫', '小舟'], name_provisional: false });
    expect(snap.clues[0]).toMatchObject({ related_names: ['阿澄'], knowers: ['阿澄'] });
    expect(snap.rumors[0].channels).toEqual(['阿澄']);
  });

  it('合档保留现场进度、旧编号和有向关系，清除自环、重复别名与玩家称呼', () => {
    const snap = makeSnapshot({
      entities: [
        makeEntity({ entity_id: 'old', name: '船夫', aliases: [' 阿澄 ', '玩家', '船夫', '青衣', '青衣'],
          merged_from_ids: ['first'], state: { doing: '撑船' }, scars: ['失约'] }),
        makeEntity({ status: 'unintroduced', state: { doing: '等船', next_intent: '买票' } }),
      ],
      relations: [makeRelation({ from_id: 'old', to_id: 'npc1' }), makeRelation({ from_id: 'old', summary: '熟人' })],
      threads: [makeThread({ owner_id: 'old', counterparty_ids: ['old', 'npc1'] })],
    });
    const [src, dst] = snap.entities;
    expect(mergeEntityIdentity(snap, src, dst)).toBe(true);
    expect(src.status).toBe('archived');
    expect(dst).toMatchObject({ status: 'active', aliases: ['船夫', '青衣'], merged_from_ids: ['old', 'first'],
      scars: ['失约'], state: { doing: '撑船', next_intent: '' } });
    expect(snap.relations).toMatchObject([{ from_id: 'npc1', to_id: 'PLAYER', summary: '熟人' }]);
    expect(snap.threads[0]).toMatchObject({ owner_id: 'npc1', counterparty_ids: ['npc1'] });
  });

  it('留痕去重、保留最近三条并尊重性格锁', () => {
    const e = makeEntity({ scars: ['旧事', '失约', '失船'] });
    expect(appendEntityScar(e, ' 失约 ')).toBe(false);
    expect(appendEntityScar(e, ' 重逢 ')).toBe(true);
    e.locked_fields.push('personality');
    expect(appendEntityScar(e, '误会')).toBe(false);
    expect(e.scars).toEqual(['失约', '失船', '重逢']);
  });
});

describe('记忆更正与传播', () => {
  it('按合档后的身份更正，未通知者保留旧说法，原记录可回滚', () => {
    const old = makeMemory({ owner_ids: ['former', 'b'], invalidated_rev_ids: ['side'] });
    const next = makeMemory({ memory_id: 'm2', owner_ids: ['npc1'], summary: '渡船返航', created_rev_id: 'r2' });
    const incoming = { record: next, supersedesId: old.memory_id };
    const entities = [makeEntity({ merged_from_ids: ['former'] })];
    const reconcile = (...ids: string[]) =>
      reconcileIncomingMemories([old], [incoming, incoming], 'r2', new Set(ids), entities).toUpsert;
    const toUpsert = reconcile('r1');
    expect(toUpsert).toHaveLength(3);
    expect(toUpsert).toContainEqual(next);
    expect(toUpsert).toContainEqual({ ...old, invalidated_rev_ids: ['side', 'r2'] });
    expect(toUpsert.find(m => m.origin_memory_id === 'm1')).toMatchObject({
      owner_ids: ['b'], created_rev_id: 'r2', summary: old.summary, invalidated_rev_ids: [],
    });
    expect(old.invalidated_rev_ids).toEqual(['side']);
    expect(reconcile('side', 'r1')).toEqual([next]);
  });

  it('接力转述只能传递听到的版本，不能恢复原话或本轮已失效的记忆', () => {
    const original = makeMemory({ owner_ids: ['a'], key_dialogue: '我看见船了', visibility: 'secret' });
    const entities = ['a', 'b', 'c'].map(id => makeEntity({ entity_id: id, name: id }));
    const hops = [{ from_name: 'a', to_name: 'b', distorted_summary: '沉船' }, { from_name: 'b', to_name: 'c', is_public: true }]
      .map(hop => KnowledgePropagationInputSchema.parse({ memory_id: original.memory_id, ...hop }));
    const ctx = { chatId: 'chat', revId: 'r2', storyTime: '第2天', storyDay: 2, storyOrder: 2 };
    const propagate = (updates: typeof original[]) => applyKnowledgePropagations([original], updates, entities, hops, ctx);
    const { mutatedOrAdded: added } = propagate([]);
    expect(added).toHaveLength(2);
    expect(added[1]).toMatchObject({ owner_ids: ['c'], summary: '沉船', origin_memory_id: 'm1',
      visibility: 'secret', is_fallible: true, propagation_path: [{ distorted: true }, { distorted: false }] });
    expect(added[1].key_dialogue).toBeUndefined();
    expect(propagate([{ ...original, invalidated_rev_ids: [ctx.revId] }]).mutatedOrAdded).toEqual([]);
  });
});

describe('模块开关', () => {
  it.each([
    [false, false, false, false], [true, true, true, true],
    [true, false, false, false], [false, true, false, false],
    [false, false, true, false], [false, false, false, true],
  ])('立场 %s、生理 %s、技能 %s、自主恋爱 %s 分别控制授权', (stance, physiology, skills, romance_auto) => {
    const policy = resolveModulePolicy({ stance, physiology, skills, romance_auto }, makeSnapshot());
    expect(policy).toMatchObject({ stanceEnabled: stance, physiologyEnabled: physiology, skillsEnabled: skills,
      romanceAuto: romance_auto, romanceEnabled: romance_auto });
  });

  it('已有恋爱线独立于自动开启，势力授权和实际回合分别受开关与冷却控制', () => {
    const snap = makeSnapshot({ last_faction_turn_day: 5,
      entities: [makeEntity({ romance_mode: 'on' }), makeEntity({ entity_id: 'guild', kind: 'faction' })] });
    const switches = { faction_turn: true, romance_auto: false };
    expect(resolveModulePolicy(switches, snap, { storyDay: 7 })).toMatchObject({
      romanceAuto: false, romanceEnabled: true, factionDelegationEnabled: true, factionTurnEnabled: false,
    });
    expect(resolveModulePolicy(switches, snap, { storyDay: 8 }).factionTurnEnabled).toBe(true);
    expect(resolveModulePolicy(switches, snap, { storyDay: 8, factionTurnActive: false }).factionTurnEnabled).toBe(false);
    expect(resolveModulePolicy({ faction_turn: false }, snap, { factionTurnActive: true }))
      .toMatchObject({ factionDelegationEnabled: false, factionTurnEnabled: false });
  });
});

it('幕后提交按当轮权限校验，文本封装与直接提交遵守同一契约', () => {
  const policy = resolveModulePolicy({ romance_auto: false }, makeSnapshot());
  const commit = buildStage2Tools(policy).find(t => t.function.name === 'commit_world_delta')!;
  const body = { narrative_note: '停航', thread_ops: [{ op: 'complete', thread_id: 'boat' }] };
  expect(parseStage2Commit(commit, { arguments: JSON.stringify(body) })).toMatchObject(body);
  expect(toolArgumentError(commit, { ...body, autonomous_relation_ops: [] })).toContain('autonomous_relation_ops');
  expect(() => parseStage2Commit(commit, { ...body, faction_turn_ran: true })).toThrow(/faction_turn_ran/);
  expect(() => parseStage2Commit(commit, { ...body, thread_ops: [{ op: 'complete' }] })).toThrow(/thread_id/);
});

it('冷启动跨批按别名合档，待登场者不继承玩家所在地', () => {
  const npc = makeEntity({ aliases: ['船夫'] });
  const { snapshot, playerRegionId } = mergeBootstrapOutputs([
    BootstrapBatchOutputSchema.parse({ npcs: [npc, { name: '掌柜' }, { name: '玩家' }] }),
    BootstrapBatchOutputSchema.parse({ player_location: '渡口', npcs: [{ name: '船夫', appeared_in_opening: true }] }),
  ]);
  expect(playerRegionId).toBeTruthy();
  expect(snapshot.entities.filter(e => e.kind === 'npc')).toMatchObject([
    { name: npc.name, status: 'active', state: { location_region_id: playerRegionId } },
    { name: '掌柜', status: 'unintroduced', state: { location_region_id: null } },
  ]);
});

it('召回聚焦最新整条消息，语境跳过空白且只保留最近四条', () => {
  const messages = ['过期', '一', '二', '三', ' ', ' 四。五。 '].map((text, i) => ({ text, isUser: i === 5 }));
  const query = buildRecallQueriesFromMessages(messages);
  expect(query.scanText).toBe('一\n二\n三\n四。五。');
  expect(query.focusedQuery).toBe('四。五。');
  expect(query.fullContextQuery).toContain('【玩家】\n四。五。');
});

it('主模型召回只展开窗口外的本分支纪要，窗口内纪要仍入目录', async () => {
  const memories = ['root', 'side', 'head'].map(created_rev_id => ({ created_rev_id, kind: 'chronicle' as const }));
  const repo = await makeTestRepo({ revisions: branches, memories });
  const context = await prepareMainAiContext({ repo }, 'chat', '船', { visibleFromFloor: 3 });
  expect(context.chronicleIndex.map(m => m.created_rev_id)).toEqual(['root', 'head']);
  expect(context.recalledMemories.map(m => m.created_rev_id)).toEqual(['root']);
});

describe('向量检索', () => {
  it('零向量和不同维度不能命中，反向向量保留负分', () => {
    const a = new Float32Array([3, 4]);
    expect(cosineSimilarity(a, new Float32Array(2))).toBe(0);
    expect(cosineSimilarity(a, new Float32Array([3]))).toBe(0);
    expect(cosineSimilarity(a, new Float32Array([-3, -4]))).toBe(-1);
  });

  it('按返回索引还原批次，以实际文本作指纹，仅重算地点改变的记录并立即更新排名', async ({ onTestFinished }) => {
    const chatId = 'vector-kit';
    onTestFinished(() => clearVectorCaches(chatId));
    const repo = await makeTestRepo({ chat: { chat_id: chatId } });
    const vectors = new Map([['渡船', [1, 0]], ['东港 靠岸', [3, 4]], ['西港 靠岸', [0, 1]], ['启航', [2, 0]]]);
    const fetchFn = createMockFetch([{
      method: 'POST', url: 'https://vector.test/v1/embeddings', reply: ({ body }) => {
        const { input } = body as { input: string[] };
        return { json: { data: input.map((text, index) => ({ index, embedding: vectors.get(text) })).reverse() } };
      },
    }]);
    const config = { model: 'v', baseUrl: 'https://vector.test/', apiKey: '' };
    const memories = [makeMemory({ chat_id: chatId, location: '东港', summary: '靠岸' }),
      makeMemory({ chat_id: chatId, memory_id: 'm2', summary: '启航' })];
    const search = () => searchMemoryVectors({ chatId, repo, memories, fetchFn, config, query: '渡船', limit: 5 });
    expect((await search()).map(h => [h.memory.memory_id, h.score])).toEqual([['m2', 1], ['m1', 0.6]]);
    await search();
    memories[0].location = '西港';
    expect((await search()).map(h => h.memory.memory_id)).toEqual(['m2']);
    expect(fetchFn.requests.map(r => r.body)).toEqual(
      [['渡船'], ['东港 靠岸', '启航'], ['渡船'], ['渡船'], ['西港 靠岸']].map(input => ({ model: 'v', input })));
    const saved = await repo.getVectorsByModel(chatId, 'v');
    expect(saved.find(v => v.memory_id === 'm1')?.content_hash).toBe(hashText('西港 靠岸'));
  });
});

it('一次快照分配让环境和虚拟候选互斥，未了约定同时标记来源与虚拟编号', () => {
  const rumors = ['a', 'b', 'c', 'd'].map(id => makeRumor({ rumor_id: id, origin_region_id: 'port', mutated_text: '消息' + id }));
  rumors.push(makeRumor({ rumor_id: 'secret', visibility: 'secret', mutated_text: '密报' }));
  const rev = makeRevision({ story_day: 5, player_region_id: 'port', snapshot: {
    entities: [makeEntity({ kind: 'region', entity_id: 'port', name: '港口' })], rumors,
    threads: [
      makeThread({ thread_id: 'slow', kind: 'world_plot' }),
      makeThread({ thread_id: 'near', kind: 'schedule', due_day: 5 }),
      makeThread({ thread_id: 'urgent', kind: 'world_plot', status: 'converging' }),
      makeThread({ thread_id: 'burst', kind: 'world_plot', status: 'completed', ended_day: 2 }),
      makeThread({ thread_id: 'promise', source_memory_id: 'origin' }),
      makeThread({ thread_id: 'done', status: 'completed', source_memory_id: 'past' }),
      makeThread({ thread_id: 'hidden', visibility: 'secret' }),
    ],
  } });
  const result = partitionSnapshotRecall(rev);
  expect(result.ambientRumors.map(r => r.rumor.rumor_id)).toEqual(['b', 'c', 'd']);
  expect(result.ambientBlueLight.map(t => t.thread_id)).toEqual(['burst', 'urgent', 'near']);
  expect(result.candidates.map(m => m.memory_id).sort()).toEqual(['vrum:a', 'vthr:promise', 'vthr:slow']);
  expect(result.pendingIds).toEqual(new Set(['origin', 'vthr:promise']));
  expect(result.candidates.find(m => m.memory_id === 'vrum:a')).toMatchObject({ summary: '消息a', location: '港口', entity_ids: ['port'] });
});

it('世界书只认完整归属标记，换键时保留宿主策略和位置，清理不误删手写条目', () => {
  const [created] = planWorldbookDiff([], [spec]).nextEntries;
  const manual = { name: created.name + ' 笔记', extra: { specId: spec.id } };
  const legacy = { ...created, name: spec.comment, position: { order: 47 }, strategy: { custom: 1 } };
  expect(isTaggedWorldbookEntry(manual)).toBe(false);
  expect(isTaggedWorldbookEntry(legacy)).toBe(true);
  const next = { ...spec, keys: ['码头'] };
  const plan = planWorldbookDiff([manual, legacy], [next]);
  expect(plan).toMatchObject({ created: 0, deleted: 0, updated: 1 });
  expect(plan.nextEntries[1]).toMatchObject({ position: { order: 47 }, strategy: { custom: 1, keys: ['码头'] } });
  expect(planWorldbookDiff(plan.nextEntries, [next]).changed).toBe(false);
  expect(planWorldbookDiff(plan.nextEntries, []).nextEntries).toEqual([manual]);
});
