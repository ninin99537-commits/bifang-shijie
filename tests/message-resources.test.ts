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

  it('展示数值变化时，结算和生成前都取本回复同路径的新值，补读不改历史', async () => {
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
      display_data: { 背包: { 余量: ['12 -> 7.5', '说明'] }, 仓库: { 余量: [81] } },
      stat_data: { 背包: { 余量: [7.5], 隐藏: 55 }, 仓库: { 余量: [81] } },
    });
    const { revision } = await engine.runRound({ chatId, floor: 2, swipeId: 1, latestReply: chat[2].mes });
    const settled = [{ path, value: 7.5 }];
    expect.soft(revision.snapshot.protagonist?.resource_fields).toEqual(settled);
    getVariables.mockReturnValueOnce({
      display_data: { 背包: { 余量: ['7.5 -> 0'] }, 仓库: { 余量: ['81 -> 80'] } },
      stat_data: { 背包: { 余量: [0], 隐藏: 55 }, 仓库: { 余量: [80] } },
    });
    await engine.syncWorldbookForChat(chatId, { runRecall: true });
    expect(prompt).toContain('背包 / 余量 0');
    expect(prompt).not.toMatch(/仓库|隐藏/);
    expect((await repo.getRevision(revision.rev_id))!.snapshot.protagonist?.resource_fields).toEqual(settled);
    expect((await repo.getRevision(start.rev_id))!.snapshot.protagonist?.resource_fields).toEqual([{ path, value: 12 }]);
  });

  it('没有变量或未选择时不查询宿主，继续记录原资源', async () => {
    const { chatId, getVariables } = tavern();
    const engine = new WorldEngine({ repo: new MemoryWorldRepository(), readMessageResources, llm: async () => ({
      usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
      content: JSON.stringify({ protagonist_update: { resources: '银两和文书' } }),
    }) });
    const { revision } = await engine.runRound({chatId, floor: 2, swipeId: 1, latestReply: '到校'});
    expect(getVariables).not.toHaveBeenCalled();
    expect(revision.snapshot.protagonist?.resources).toBe('银两和文书');
    expect(revision.snapshot.protagonist?.resource_fields).toBeUndefined();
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
    expect((await save())?.snapshot.protagonist?.resource_fields).toEqual([{ path, value: 0 }]);
    await repo.commitRound({ revision: { ...rev, rev_id: 'other' }, memories: [] });
    expect(await save()).toBeNull();
    expect((await repo.getRevision('other'))!.snapshot.protagonist).toBeUndefined();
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
    expect(view(detached!)).toContain('旧备注555');
    expect(view(detached!)).not.toContain('燃料');
    expect((await engine.checkoutRevision(chatId, orig.rev_id))?.snapshot.protagonist?.resources).toBe('旧备注555');
  });
});
