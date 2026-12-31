import { afterEach, describe, expect, it, vi } from 'vitest';
import { readMessageResources } from '@/host/st-host';
import { WorldEngine } from '@/engine/pipeline';
import { MemoryWorldRepository } from '@/storage/repository';
import { RevisionSchema, hashText } from '@/storage/schema';
import { projectWorldbookEntries } from '@/projection/worldbook';

afterEach(() => vi.unstubAllGlobals());

function tavern() {
  const chatId = 'fictional';
  const chat = [
    { mes: '序言', is_system: true }, { mes: '出发', is_user: true },
    { mes: '到校', swipe_id: 1 }, { mes: '课后', swipe_id: 0 },
  ];
  const byFloor = new Map<number, unknown>();
  const getVariables = vi.fn(({ message_id }: { message_id: number }): Record<string, unknown> => ({
    display_data: { 存量: byFloor.get(message_id), 无关字段: '不应进入快照' },
  }));
  vi.stubGlobal('SillyTavern', { getContext: () => ({ chatId, chat }) });
  vi.stubGlobal('TavernHelper', { getVariables });
  return { chatId, chat, byFloor, getVariables };
}

describe('读取本楼已经结算的 MVU 账目', () => {
  it('只取指定楼层的当前回复，不从正文、其他聊天、用户消息、旁支、旧文本或不合法变量猜余额', () => {
    const { byFloor, getVariables, chatId } = tavern();
    byFloor.set(2, { 灵石: [0, '说明'], 元气: 12.5 });
    for (const args of [['elsewhere',2,1,'到校'], [chatId,1,0,'出发'], [chatId,0,0,'序言'],
      [chatId,2,0,'到校'], [chatId,2,1,'旧正文'], [chatId,9,0,'']] as const) {
      expect(readMessageResources(args[0], args[1], args[2], hashText(args[3]))).toEqual([]);
    }
    expect(getVariables).not.toHaveBeenCalled();
    const read = () => readMessageResources(chatId, 2, 1, hashText('到校'));
    expect(read()).toEqual([{ path: ['存量','灵石'], value: 0 }, { path: ['存量','元气'], value: 12.5 }]);
    expect(getVariables).toHaveBeenCalledWith({ type: 'message', message_id: 2 });
    for (const bad of [undefined, {}, { 灵石: ['12枚'], 元气: [Infinity] }, { 灵石: [null] }]) {
      byFloor.set(2, bad);
      expect(read()).toEqual([]);
    }
    getVariables.mockImplementationOnce(() => { throw Error('尚未加载'); });
    expect(read()).toEqual([]);
  });

  it('只在本回复缺少展示数据时使用整份状态数据，不补齐被隐藏的项', () => {
    const { chatId, getVariables } = tavern();
    const stat_data = { 行囊: { 水: [0, '瓶'], 药: 2.5, 备注: '3' }, 其他: [null, 8] };
    const read = (data: Record<string, unknown>) => {
      getVariables.mockReturnValueOnce(data);
      return readMessageResources(chatId, 2, 1, hashText('到校'));
    };
    const fields = [{ path: ['行囊', '水'], value: 0 }, { path: ['行囊', '药'], value: 2.5 }];
    expect(read({ stat_data })).toEqual(fields);
    expect(read({ stat_data, display_data: null })).toEqual(fields);
    expect(read({ stat_data, display_data: { 行囊: { 水: 6 } } })).toEqual([{ path: ['行囊', '水'], value: 6 }]);
    expect(read({ stat_data, display_data: {} })).toEqual([]);
    expect(read({ stat_data, display_data: { 行囊: { 水: '未知' } } })).toEqual([]);
    expect(getVariables).toHaveBeenCalledTimes(5);
  });

  it('只核对完整的数值变化，不从说明、未知项、其他路径或不一致的状态中取数', () => {
    const { chatId, getVariables } = tavern();
    getVariables.mockReturnValueOnce({
      display_data: {
        '行囊.左': { 余量: ['0 -> -1.25'] }, 行囊: { 左: { 余量: ['0 -> -1.25'] } },
        明示: [0], 变化: '-2 -> 3', 未知: ['未知'], 备注: ['余量 4 -> 2'], 单位: ['4 -> 2瓶'],
        缺失: ['4 -> 2'], 错位: ['4 -> 2'], 文本: ['4 -> 2'], 无原值: [' -> 2'], 连写: ['4 -> 3 -> 2'],
      },
      stat_data: {
        '行囊.左': { 余量: [-1.25] }, 行囊: { 左: { 余量: [8] } },
        明示: [20], 变化: 3, 未知: 2, 备注: [2], 单位: 2, 其他: { 缺失: 2 },
        错位: [null, 2], 文本: ['2'], 无原值: 2, 连写: 2,
      },
    });
    expect(readMessageResources(chatId, 2, 1, hashText('到校'))).toEqual([
      { path: ['行囊.左', '余量'], value: -1.25 }, { path: ['明示'], value: 0 }, { path: ['变化'], value: 3 },
    ]);
  });

  it('MVU 在变化后保留空格或附上括号原因时，只认同路径核对过的新值', () => {
    const { chatId, getVariables } = tavern();
    getVariables.mockReturnValueOnce({
      display_data: {
        行囊: { 银两: ['12->7.5 ', '余额'], 药: ['1->0 (用掉最后一包)'] },
        仓库: { 银两: ['12->7.5 (调拨)'] },
        缺失: '3->2 ', 未知: '未知 (3->2)', 单位: '3->2 瓶', 说明: '3->2 (支出) 余量',
      },
      stat_data: {
        行囊: { 银两: [7.5], 药: [0], 暗袋: [99] }, 仓库: { 银两: [12] },
        未知: 2, 单位: 2, 说明: 2,
      },
    });
    expect(readMessageResources(chatId, 2, 1, hashText('到校'))).toEqual([
      { path: ['行囊', '银两'], value: 7.5 }, { path: ['行囊', '药'], value: 0 },
    ]);
  });

  it.each([
    ['12 -> 7.5', '7.5 -> 0'],
    ['12->7.5 ', '7.5->0 (购入补给)'],
  ])('结算和生成前分别核对本回复的「%s」与「%s」，补读不改历史', async (settle, late) => {
    const { chatId, chat, getVariables } = tavern();
    const repo = new MemoryWorldRepository();
    const path = ['背包', '余量'];
    const start = RevisionSchema.parse({ chat_id: chatId, rev_id: 'start', floor: 0, story_order: 1, created_at: 1,
      snapshot: { protagonist: { resource_fields: [{ path, value: 12 }] } } });
    await repo.commitRound({ revision: start, memories: [] });
    let prompt = '';
    const engine = new WorldEngine({ repo, readMessageResources,
      llm: async () => ({ usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
        content: JSON.stringify({ protagonist_update: { outfit: '外套' } }) }),
      onWorldCommitted: head => { prompt = projectWorldbookEntries(head!).map(e => e.content).join(); },
    });
    getVariables.mockReturnValueOnce({
      display_data: { 背包: { 余量: [settle, '说明'] }, 仓库: { 余量: [81] } },
      stat_data: { 背包: { 余量: [7.5], 隐藏: 55 }, 仓库: { 余量: [81] } },
    });
    const { revision } = await engine.runRound({ chatId, floor: 2, swipeId: 1, latestReply: chat[2].mes });
    const settled = [{ path, value: 7.5 }];
    expect.soft(revision.snapshot.protagonist?.resource_fields).toEqual(settled);
    getVariables.mockReturnValueOnce({
      display_data: { 背包: { 余量: [late] }, 仓库: { 余量: ['81 -> 80'] } },
      stat_data: { 背包: { 余量: [0], 隐藏: 55 }, 仓库: { 余量: [80] } },
    });
    await engine.syncWorldbookForChat(chatId, { runRecall: true });
    expect(prompt).toContain('背包 / 余量 0');
    expect(prompt).not.toMatch(/仓库|隐藏/);
    expect((await repo.getRevision(revision.rev_id))!.snapshot.protagonist?.resource_fields).toEqual(settled);
    expect((await repo.getRevision(start.rev_id))!.snapshot.protagonist?.resource_fields).toEqual([{ path, value: 12 }]);
  });

  it('主 AI 和现场书记员都用上轮迟到的余额，本楼余额只在现场提取后结算', async () => {
    const { chatId, chat, byFloor, getVariables } = tavern();
    const repo = new MemoryWorldRepository();
    const path = ['存量', '银两'];
    const prev = RevisionSchema.parse({ chat_id: chatId, rev_id: 'prev', floor: 2, swipe_id: 1,
      floor_content_hash: hashText(chat[2].mes), story_order: 2, created_at: 1,
      snapshot: { protagonist: { resource_fields: [{ path, value: 12 }] } } });
    await repo.commitRound({ revision: prev, memories: [] });
    let main = '';
    const engine = new WorldEngine({ repo, readMessageResources,
      onWorldCommitted: head => { main = projectWorldbookEntries(head!).map(e => e.content).join(); },
      llm: async ({ messages }) => {
        const clerk = messages.map(m => m.content).join();
        expect(clerk.match(/存量 \/ 银两 [\d.]+/g)).toEqual(['存量 / 银两 7.5']);
        expect(getVariables.mock.calls.map(([req]) => req.message_id)).toEqual([2, 2]);
        return { usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [], content: '{"protagonist_update":{}}' };
      },
    });
    byFloor.set(2, { 银两: 7.5 });
    await engine.syncWorldbookForChat(chatId, { runRecall: true });
    expect(main).toContain('存量 / 银两 7.5');
    byFloor.set(3, { 银两: 0 });
    const { revision } = await engine.runRound({ chatId, floor: 3, swipeId: 0, latestReply: chat[3].mes });
    expect(revision.parent_rev_id).toBe(prev.rev_id);
    expect(revision.snapshot.protagonist?.resource_fields).toEqual([{ path, value: 0 }]);
    expect((await repo.getRevision(prev.rev_id))!.snapshot.protagonist?.resource_fields).toEqual([{ path, value: 12 }]);
  });

  it('合批重算从父楼补读，末楼缺项沿用核对后的零值，不混入中间楼或同楼旧回复', async () => {
    const { chatId, chat, getVariables } = tavern();
    const repo = new MemoryWorldRepository();
    const fields = (bag: number, store: number) => [
      { path: ['背包', '余量'], value: bag }, { path: ['仓库', '余量'], value: store },
    ];
    const parent = RevisionSchema.parse({ chat_id: chatId, rev_id: 'parent', floor: 2, swipe_id: 1,
      floor_content_hash: hashText(chat[2].mes), story_order: 2, created_at: 1,
      snapshot: { protagonist: { resource_fields: fields(12, 9) } } });
    await repo.saveRevision(parent);
    await repo.saveRevision(RevisionSchema.parse({ chat_id: chatId, rev_id: 'other', parent_rev_id: parent.rev_id,
      floor: 4, swipe_id: 0, floor_content_hash: hashText('旧回复'), story_order: 3, created_at: 2,
      snapshot: { protagonist: { resource_fields: fields(45, 46) } } }));
    chat.push({ mes: '返程', swipe_id: 1 });
    getVariables.mockImplementation(({ message_id }) => message_id === 2 ? {
      display_data: { 背包: { 余量: ['12->0 (补给)'] }, 货架: { 余量: 83 } },
      stat_data: { 背包: { 余量: [0] }, 仓库: { 余量: 77 } },
    } : { display_data: { 仓库: { 余量: 6 } } });
    const engine = new WorldEngine({ repo, readMessageResources, llm: async ({ messages }) => {
      const clerk = messages.map(m => m.content).join();
      expect(clerk).toContain('背包 / 余量 0，仓库 / 余量 9');
      expect(clerk).not.toContain('货架');
      return { usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [], content: '{"protagonist_update":{}}' };
    } });
    const { revision } = await engine.runRound({ chatId, floor: 4, swipeId: 1, isMultiFloorBatch: true,
      latestReply: chat[3].mes + '\n' + chat[4].mes, latestFloorRawText: chat[4].mes });
    expect(getVariables.mock.calls.map(([req]) => req.message_id)).toEqual([2, 4]);
    expect(revision.parent_rev_id).toBe(parent.rev_id);
    expect(revision.snapshot.protagonist?.resource_fields).toEqual(fields(0, 6));
    expect((await repo.getRevision('other'))!.snapshot.protagonist?.resource_fields).toEqual(fields(45, 46));
  });

  it('没有变量或未选择时不查询宿主，按剧情逐项更新，错误的整段备注不能重新接管', async () => {
    const { chatId, getVariables } = tavern();
    const rounds = [
      { resource_changes: [{ name: '银两', value: '三两' }, { name: '文书', value: '一份' }] },
      { resource_changes: [{ name: '银两', value: 0 }, { name: '文书', value: null }] },
      { resource_changes: [{ name: '银两', value: null }], resources: '银两和文书' },
    ];
    const engine = new WorldEngine({ repo: new MemoryWorldRepository(), readMessageResources, llm: async ({ messages }) => {
      const prompt = messages.map(m => m.content).join();
      expect(prompt).toContain('resource_changes');
      expect(prompt).not.toMatch(/已关联变量|note_resources/);
      return { usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
        content: JSON.stringify({ protagonist_update: rounds.shift() }) };
    } });
    const run = async (floor: number, latestReply: string) => {
      const { revision } = await engine.runRound({ chatId, floor, swipeId: 0, latestReply });
      return projectWorldbookEntries(revision).map(e => e.content).join();
    };
    expect(await run(2, '领到银两和文书')).toContain('银两 三两，文书 一份');
    expect(await run(3, '花完银两并交回文书')).toContain('银两 0');
    expect(await run(4, '关闭账目')).not.toMatch(/银两|文书/);
    expect(getVariables).not.toHaveBeenCalled();
  });
  it('只关联银两时，干粮按剧情增减，未动的水照旧，关联项只出现一次', async () => {
    const { chatId, chat, byFloor } = tavern();
    const repo = new MemoryWorldRepository();
    const path = ['存量', '银两'];
    const start = RevisionSchema.parse({ chat_id: chatId, rev_id: 'start', floor: 0, story_order: 1, created_at: 1,
      snapshot: { protagonist: { resource_fields: [{ path, value: 12 }] } } });
    await repo.commitRound({ revision: start, memories: [] });
    const rounds = [
      [{ name: '干粮', value: '三份' }, { name: '水', value: '一壶' }],
      [{ name: '银两', value: '九两' }, { name: '干粮', value: '两份' },
        { name: '水', value: '三壶' }, { name: '水', value: null }],
    ];
    const engine = new WorldEngine({ repo, readMessageResources, llm: async () => ({
      usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
      content: JSON.stringify({ protagonist_update: { resource_changes: rounds.shift() } }),
    }) });
    byFloor.set(2, { 银两: 12, 干粮: 88 });
    byFloor.set(3, { 银两: 0, 干粮: 77 });
    await engine.runRound({ chatId, floor: 2, swipeId: 1, latestReply: chat[2].mes });
    const { revision } = await engine.runRound({ chatId, floor: 3, swipeId: 0, latestReply: chat[3].mes });
    const view = projectWorldbookEntries(revision).map(e => e.content).join();
    expect(view).toContain('存量 / 银两 0');
    expect(view).toContain('干粮 两份');
    expect(view).toContain('水 一壶');
    expect(view.match(/银两/g)).toHaveLength(1);
    expect(view).not.toMatch(/三份|九两|干粮 (88|77)/);
  });

  it('旧备注只交给现场整理，格式不全继续等，分出未关联项后只保留原文供核对', async () => {
    const { chatId, chat, byFloor } = tavern();
    const repo = new MemoryWorldRepository();
    const original = '银两十两、干粮三份、水一壶';
    const start = RevisionSchema.parse({ chat_id: chatId, rev_id: 'start', floor: 0, story_order: 1, created_at: 1,
      snapshot: { protagonist: { resources: original, resource_fields: [{ path: ['存量', '银两'], value: 8 }] } } });
    await repo.commitRound({ revision: start, memories: [] });
    const view = (head: typeof start) => projectWorldbookEntries(head).map(e => e.content).join();
    const turns = [
      { note_resources: [{ name: '干粮', value: '三份' }, { name: '水' }] },
      { note_resources: [{ name: '银两', value: '十两' }, { name: '干粮', value: '三份' }, { name: '水', value: '一壶' }],
        resource_changes: [{ name: '干粮', value: '两份' }] },
      { note_resources: [{ name: '干粮', value: '三份' }], resource_changes: [{ name: '水', value: null }] },
    ];
    const prompts: string[] = [];
    const engine = new WorldEngine({ repo, readMessageResources, llm: async ({ messages }) => {
      prompts.push(messages.map(m => m.content).join());
      return { usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
        content: JSON.stringify({ protagonist_update: turns.shift() }) };
    } });
    const run = async (floor: number) => (await engine.runRound({ chatId, floor,
      swipeId: chat[floor].swipe_id!, latestReply: chat[floor].mes })).revision;
    byFloor.set(2, { 银两: 6 });
    byFloor.set(3, { 银两: 0 });
    expect(view(start)).not.toContain(original);
    const first = await run(2);
    expect(prompts[0]).toContain(original);
    expect(prompts[0]).toContain('"note_resources"');
    expect(view(first)).not.toMatch(/十两|三份|一壶/);
    const second = await run(3);
    expect(prompts[1]).toContain(original);
    expect(second.snapshot.protagonist?.resources).toBe(original);
    expect(view(second)).toContain('存量 / 银两 0');
    expect(view(second)).toContain('干粮 两份');
    expect(view(second)).toContain('水 一壶');
    expect(view(second)).not.toMatch(/十两|三份/);
    chat.push({ mes: '喝完水', swipe_id: 0 });
    const third = await run(4);
    expect(prompts[2]).not.toContain(original);
    expect(prompts[2]).not.toContain('note_resources');
    expect(prompts[2]).toContain('干粮 两份');
    expect(view(third)).not.toMatch(/十两|三份|一壶/);
    expect(view(third)).toContain('干粮 两份');
    expect(view(second)).toContain('水 一壶');
  });

  it('没有关联也能整理旧备注，重名冲突不猜数，确认没有余项后不再恢复旧账', async () => {
    const { chatId, getVariables } = tavern();
    const repo = new MemoryWorldRepository();
    const original = '行囊里有一份干粮';
    const start = RevisionSchema.parse({ chat_id: chatId, rev_id: 'old', floor: 0, story_order: 1,
      created_at: 1, snapshot: { protagonist: { resources: original } } });
    await repo.commitRound({ revision: start, memories: [] });
    const turns = [
      { note_resources: [{ name: '干粮', value: '三份' }, { name: ' 干粮 ', value: '一份' }] },
      { note_resources: [{ name: '干粮', value: '一份' }], resource_changes: [{ name: '干粮', value: null }] },
      { note_resources: [{ name: '干粮', value: '一份' }] },
    ];
    const engine = new WorldEngine({ repo, readMessageResources, llm: async () => ({
      usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
      content: JSON.stringify({ protagonist_update: turns.shift() }),
    }) });
    const run = async (floor: number, latestReply: string) =>
      (await engine.runRound({ chatId, floor, swipeId: 0, latestReply })).revision;
    const view = (head: typeof start) => projectWorldbookEntries(head).map(e => e.content).join();
    const pending = await run(1, '出门');
    expect(view(pending)).toContain(original);
    expect(view(pending)).not.toContain('三份');
    const empty = await run(2, '吃完了最后一份干粮');
    expect(view(empty)).not.toContain('干粮');
    const later = await run(3, '继续赶路');
    expect(view(later)).not.toContain('干粮');
    expect(later.snapshot.protagonist?.resources).toBe(original);
    expect(view((await engine.checkoutRevision(chatId, start.rev_id))!)).toContain(original);
    expect(getVariables).not.toHaveBeenCalled();
  });

  it('旧备注整理延迟时，已明确移除的资源不随原文或下次整理重新入账', async () => {
    const repo = new MemoryWorldRepository();
    const original = '干粮一份，水一壶';
    const start = RevisionSchema.parse({ chat_id: 'road', rev_id: 'start', floor: 0, story_order: 1,
      created_at: 1, snapshot: { protagonist: { resources: original } } });
    await repo.commitRound({ revision: start, memories: [] });
    const turns = [
      { resource_changes: [{ name: '干粮', value: null }] },
      { note_resources: [{ name: '干粮', value: '一份' }, { name: '水', value: '一壶' }] },
    ];
    const engine = new WorldEngine({ repo, llm: async () => ({
      usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
      content: JSON.stringify({ protagonist_update: turns.shift() }),
    }) });
    const run = async (floor: number, latestReply: string) => {
      const { revision } = await engine.runRound({ chatId: 'road', floor, swipeId: 0, latestReply });
      expect(revision.snapshot.protagonist?.resources).toBe(original);
      return projectWorldbookEntries(revision).map(e => e.content).join();
    };
    expect.soft(await run(1, '吃完最后的干粮')).not.toContain('干粮');
    const later = await run(2, '沿河继续走');
    expect.soft(later).not.toContain('干粮');
    expect(later).toContain('水 一壶');
  });

  it('整理前手动移除和解除关联也覆盖旧备注，重新获得资源仍可入账', async () => {
    const repo = new MemoryWorldRepository();
    const start = RevisionSchema.parse({ chat_id: 'trail', rev_id: 'start', floor: 0, story_order: 1,
      created_at: 1, snapshot: { protagonist: { resources: '银两十两，药两包，水一壶',
        resource_fields: [{ path: ['行囊', '银两'], value: 0 }],
        story_resources: [{ name: '药', value: '一包' }, { name: '水', value: '半壶' }] } } });
    await repo.commitRound({ revision: start, memories: [] });
    const engine = new WorldEngine({ repo, llm: async () => ({
      usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
      content: JSON.stringify({ protagonist_update: {
        note_resources: [{ name: '银两', value: '十两' }, { name: '药', value: '两包' }, { name: '水', value: '一壶' }],
        resource_changes: [{ name: '水', value: '三壶' }],
      } }),
    }) });
    await engine.updateProtagonist('trail', { story_resources: [], resource_fields: undefined });
    const { revision } = await engine.runRound({ chatId: 'trail', floor: 1, swipeId: 0, latestReply: '从井中取水三壶' });
    expect(revision.snapshot.protagonist?.story_resources).toEqual([
      { name: '行囊 / 银两', value: '0' }, { name: '水', value: '三壶' },
    ]);
    expect(revision.snapshot.protagonist?.resource_note_exclusions).toBeUndefined();
  });

  it('保存时重核回复、原文和路径，分支变化或新选字段消失时整次拒绝', async () => {
    const { chatId, chat, byFloor } = tavern();
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, readMessageResources, llm: vi.fn() });
    const rev = RevisionSchema.parse({ chat_id: chatId, rev_id: 'edit', floor: 2, swipe_id: 1,
      floor_content_hash: hashText(chat[2].mes), story_order: 2, created_at: 1, snapshot: {} });
    await repo.commitRound({ revision: rev, memories: [] });
    const path = ['存量', '余量'];
    const draft = { outfit: '外套', resource_fields: [{ path, value: 65 }] };
    const save = () => engine.updateProtagonist(chatId, draft, rev.rev_id);
    expect(await save()).toBeNull();
    byFloor.set(2, { 余量: [0], 其他: 25 });
    chat[2].swipe_id = 0;
    expect(await save()).toBeNull();
    chat[2].swipe_id = 1;
    chat[2].mes = '另一个版本';
    expect(await save()).toBeNull();
    expect((await repo.getRevision(rev.rev_id))!.snapshot.protagonist).toBeUndefined();
    chat[2].mes = '到校';
    const saved = await save();
    expect(saved?.snapshot.protagonist?.resource_fields).toEqual([{ path, value: 0 }]);
    await repo.commitRound({ revision: { ...rev, rev_id: 'other' }, expectedHeadRevId: saved!.rev_id, memories: [] });
    expect(await save()).toBeNull();
    expect((await repo.getRevision('other'))!.snapshot.protagonist).toBeUndefined();
  });

  it('关联时只替换对应行，解除时用刚核对的数值交回剧情，同名不同存放处彼此独立', async () => {
    const { chatId, chat, byFloor } = tavern();
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, readMessageResources, llm: vi.fn() });
    const rev = RevisionSchema.parse({ chat_id: chatId, rev_id: 'edit', floor: 2, swipe_id: 1,
      floor_content_hash: hashText(chat[2].mes), story_order: 2, created_at: 1,
      snapshot: { protagonist: { story_resources: [
        { name: '银两', value: '十两' }, { name: '仓库 / 银两', value: '三十两' }, { name: '干粮', value: '两份' },
      ] } } });
    await repo.commitRound({ revision: rev, memories: [] });
    const view = (head: typeof rev | null) => projectWorldbookEntries(head!).map(e => e.content).join();
    const field = { path: ['存量', '行囊', '银两'], value: 999 };
    const other = { path: ['存量', '钱庄', '银两'], value: 888 };
    byFloor.set(2, { 行囊: { 银两: 4 }, 钱庄: { 银两: 90 } });
    const linked = view(await engine.updateProtagonist(chatId, { resource_fields: [field, other] }));
    expect(linked).toContain('存量 / 行囊 / 银两 4');
    expect(linked).not.toContain('银两 十两');
    expect(linked).toContain('仓库 / 银两 三十两');
    expect(linked).toContain('干粮 两份');
    byFloor.set(2, { 行囊: { 银两: 0 }, 钱庄: { 银两: 89 } });
    const partial = await engine.updateProtagonist(chatId, { resource_fields: [other] });
    expect(view(partial)).toContain('存量 / 行囊 / 银两 0');
    expect(view(partial)).toContain('存量 / 钱庄 / 银两 89');
    byFloor.clear();
    const detached = await engine.updateProtagonist(chatId, { resource_fields: undefined });
    expect(detached?.snapshot.protagonist?.resource_fields).toBeUndefined();
    expect(view(detached)).toContain('存量 / 行囊 / 银两 0');
    expect(view(detached)).toContain('存量 / 钱庄 / 银两 89');
    expect(view(detached)).toContain('干粮 两份');
    expect(view(rev)).toContain('银两 十两');
  });

  it('生成前补读本回复迟到的数值，不把别的回复、同名路径或编辑前的数据写回历史', async () => {
    const { chatId, chat, getVariables } = tavern();
    const repo = new MemoryWorldRepository();
    const fields = [{ path: ['背包', '余量'], value: 4 }, { path: ['仓库', '余量'], value: 9 }];
    const rev = RevisionSchema.parse({ chat_id: chatId, rev_id: 'late', floor: 2, swipe_id: 1,
      floor_content_hash: hashText(chat[2].mes), story_order: 2, created_at: 1,
      snapshot: { protagonist: { resource_fields: fields } } });
    await repo.commitRound({ revision: rev, memories: [] });
    const injected: string[] = [];
    const engine = new WorldEngine({ repo, readMessageResources, llm: vi.fn(), onWorldCommitted: async head => {
      injected.push(projectWorldbookEntries(head!).map(e => e.content).join());
    } });
    const generate = () => engine.syncWorldbookForChat(chatId, { runRecall: true });
    await generate();
    expect(injected.at(-1)).toContain('背包 / 余量 4，仓库 / 余量 9');
    const variables = [{ 背包: { 余量: [870] } }, { 背包: { 余量: [0] }, 货架: { 余量: 55 } }];
    getVariables.mockImplementation(({ message_id }) => ({ display_data: variables[chat[message_id].swipe_id!] }));
    await generate();
    expect(injected.at(-1)).toContain('背包 / 余量 0，仓库 / 余量 9');
    expect(injected.at(-1)).not.toContain('货架');
    getVariables.mockReturnValueOnce({ stat_data: { 背包: { 余量: [7] }, 货架: { 余量: 55 } } });
    await generate();
    expect(injected.at(-1)).toContain('背包 / 余量 7，仓库 / 余量 9');
    expect(injected.at(-1)).not.toContain('货架');
    chat[2].swipe_id = 0;
    await generate();
    expect(injected.at(-1)).toContain('背包 / 余量 4，仓库 / 余量 9');
    chat[2].swipe_id = 1;
    chat[2].mes = '已编辑';
    await generate();
    expect(injected.at(-1)).toContain('背包 / 余量 4，仓库 / 余量 9');
    expect(getVariables).toHaveBeenCalledTimes(3);
    expect((await repo.getRevision(rev.rev_id))!.snapshot.protagonist!.resource_fields).toEqual(fields);
  });
  it('正文后异步填值，合批只读末楼，独立变量补齐，原话、应收和旧快照互不改写', async () => {
    const { chatId, chat, byFloor, getVariables } = tavern();
    const repo = new MemoryWorldRepository();
    const view = (rev: ReturnType<typeof RevisionSchema.parse>) => projectWorldbookEntries(rev).map(e => e.content).join();
    const engine = new WorldEngine({ repo, readMessageResources, llm: async ({ messages }) => {
      const first = !byFloor.has(2);
      if (first) byFloor.set(2, { 燃料: [101], 氧气: [25], 舱门密码提示: [777] });
      else byFloor.set(3, { 燃料: [0], 氧气: ['未知'] });
      expect(JSON.stringify(messages)).not.toContain('被剥离的指令');
      return { usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
        content: JSON.stringify({ protagonist_update: { resources: '错误资源888' },
          new_promises: first ? [{ title: '应收', owner_name: 'PLAYER', content: '尚欠十八元' }] : [] }) };
    } });
    const orig = RevisionSchema.parse({ chat_id: chatId, rev_id: 'begin', floor: 0, story_order: 1, created_at: 1,
      snapshot: { protagonist: { resources: '旧备注555', resource_fields: [
        { path: ['存量', '燃料'], value: 2 }, { path: ['存量', '氧气'], value: 3 },
      ] } } });
    await repo.commitRound({ revision: orig, memories: [] });
    const merged = '第一楼\n到校<UpdateVariable>被剥离的指令</UpdateVariable>';
    const { revision: first } = await engine.runRound({ chatId, floor: 2, swipeId: 1,
      latestReply: merged, latestFloorRawText: chat[2].mes, isMultiFloorBatch: true });
    expect(getVariables).toHaveBeenCalledTimes(1);
    expect(first.snapshot.protagonist?.resource_fields).toEqual([
      { path: ['存量','燃料'], value: 101 }, { path: ['存量','氧气'], value: 25 },
    ]);
    expect(first.snapshot.threads[0].content).toBe('尚欠十八元');
    expect(view(first)).toContain('存量 / 燃料 101，存量 / 氧气 25');
    expect(view(first)).not.toMatch(/555|888|777|不应进入快照/);
    const { revision: second } = await engine.runRound({ chatId, floor: 3, swipeId: 0, latestReply: chat[3].mes });
    expect(second.snapshot.protagonist?.resource_fields).toEqual([{ path: ['存量','燃料'], value: 0 }, { path: ['存量','氧气'], value: 25 }]);
    chat.push({ mes: '操场', swipe_id: 0 });
    const { revision: third } = await engine.runRound({ chatId, floor: 4, swipeId: 0, latestReply: '操场' });
    expect(third.snapshot.protagonist?.resource_fields).toEqual(second.snapshot.protagonist?.resource_fields);
    expect((await engine.checkoutRevision(chatId, first.rev_id))?.snapshot.protagonist?.resource_fields?.[0].value).toBe(101);
    const detached = await engine.updateProtagonist(chatId, { resource_fields: undefined });
    expect(detached?.snapshot.protagonist?.resources).toBe('旧备注555');
    expect(view(detached!)).not.toContain('旧备注555');
    expect(view(detached!)).toContain('存量 / 燃料 101，存量 / 氧气 25');
    expect((await engine.checkoutRevision(chatId, orig.rev_id))?.snapshot.protagonist?.resources).toBe('旧备注555');
  });

  it('已有剧情资源附带 R1/R2 编号与引号原名，支持按编号原地更新或删除且同轮冲突仍搁置', async () => {
    const repo = new MemoryWorldRepository();
    const start = RevisionSchema.parse({
      chat_id: 'res_slot',
      rev_id: 'r0',
      floor: 0,
      story_order: 1,
      created_at: 1,
      snapshot: {
        protagonist: {
          story_resources: [
            { name: '买菜用千元纸币', value: '1000日元' },
            { name: '随身零钱', value: '300日元' },
          ],
        },
      },
    });
    await repo.commitRound({ revision: start, memories: [] });
    const prompts: string[] = [];
    const turns = [
      // R1 花掉删除，R2 按编号原地更新，新增车票
      [
        { name: 'R1', value: null },
        { name: 'R2', value: '120日元' },
        { name: '单程车票', value: '1张' },
      ],
      // 同轮同时用 R1 和原名报矛盾值 -> 搁置不误改
      [
        { name: 'R1', value: '50日元' },
        { name: '随身零钱', value: null },
      ],
    ];
    const engine = new WorldEngine({
      repo,
      llm: async ({ messages }) => {
        prompts.push(messages.map((m) => m.content).join('\n'));
        return {
          usage: { prompt: 0, completion: 0, cached: 0 },
          tool_calls: [],
          content: JSON.stringify({ protagonist_update: { resource_changes: turns.shift() } }),
        };
      },
    });
    const r1 = (await engine.runRound({ chatId: 'res_slot', floor: 1, swipeId: 0, latestReply: '花掉千元并买了车票' })).revision;
    expect(prompts[0]).toContain('R1 "买菜用千元纸币"="1000日元"');
    expect(prompts[0]).toContain('R2 "随身零钱"="300日元"');
    expect(r1.snapshot.protagonist?.story_resources).toEqual([
      { name: '随身零钱', value: '120日元' },
      { name: '单程车票', value: '1张' },
    ]);

    const r2 = (await engine.runRound({ chatId: 'res_slot', floor: 2, swipeId: 0, latestReply: '核对零钱' })).revision;
    expect(r2.snapshot.protagonist?.story_resources).toEqual([
      { name: '随身零钱', value: '120日元' },
      { name: '单程车票', value: '1张' },
    ]);
  });
});
