import { describe, expect, it, vi } from 'vitest';
import { runWorldBootstrap, type BootstrapSource } from '@/engine/bootstrap';
import { buildFloorRangePayload, floorContentHash, matchesFloorContent } from '@/engine/floors';
import { createOpenAiCaller, type LlmCaller, type LlmRequest, type LlmToolCall } from '@/engine/llm-client';
import { applyManualThreadPatch } from '@/engine/manual-ops';
import { WorldEngine } from '@/engine/pipeline';
import { buildStage1Messages, buildStage2Tools } from '@/engine/prompts';
import { MemoryWorldRepository } from '@/storage/repository';
import { createDefaultChatMeta, LlmConfigSchema, MemoryRecordSchema, RevisionSchema, type Revision } from '@/storage/schema';

const chatId = 'wharf';
const source: BootstrapSource = {
  charKey: 'harbor', charName: '渡口', description: '', scenario: '', openingText: '沈桐推开了门。', entries: [],
};
const npc = { entity_id: 'shen', name: '沈桐', aliases: ['船长'], kind: 'npc', status: 'active' };
const plot = { thread_id: 'pier', kind: 'world_plot', title: '修桥', content: '备料', clock_steps: 4, clock_progress: 1 };
const usage = { prompt: 42, completion: 11, cached: 0 };
const request = { chatId, floor: 2, swipeId: 0, latestReply: '一小时过去了。' };
const quiet = { narrative_note: '无变化' };
const elapsed = { story_time: '第1天 10:00', time_span_hours: 1 };
const reply = (data: object, ...tool_calls: LlmToolCall[]) => ({ content: JSON.stringify(data), usage, tool_calls });
function call(name: string, args: unknown, id = name): LlmToolCall {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}
function root(snapshot: object): Revision {
  return RevisionSchema.parse({
    chat_id: chatId, rev_id: 'opening', floor: 0, stage1_ok: true, created_at: 1,
    story_time: '第1天 09:00', story_day: 1, snapshot,
  });
}
async function setup(snapshot: object = { entities: [npc] }, facts: object = elapsed) {
  const repo = new MemoryWorldRepository();
  const llm = vi.fn<LlmCaller>(async () => reply(facts));
  const backstage = vi.fn<LlmCaller>(async () => reply(quiet));
  const engine = new WorldEngine({ repo, llm, backstageLlm: backstage });
  await engine.ensureChat(chatId);
  await repo.saveRevision(root(snapshot));
  return { repo, engine, llm, backstage };
}

describe('开场建档和玩家身份', () => {
  it('第 0 楼正文尚为空时仍可使用来源中的完整开场白建档', async () => {
    const repo = new MemoryWorldRepository();
    const llm = vi.fn<LlmCaller>(async () => reply({ initial_story_time: '第1天' }));
    const engine = new WorldEngine({ repo, llm });
    const result = await engine.runRound({ ...request, floor: 0, latestReply: '', bootstrapSource: source });
    expect(result.revision.story_order).toBe(0);
    expect(JSON.stringify(llm.mock.calls[0][0].messages)).toContain(source.openingText);
    expect(llm).toHaveBeenCalledTimes(1);
  });

  it('仅有开场白时只建一次第 0 楼，重按不覆盖，下一楼继承原档', async () => {
    const repo = new MemoryWorldRepository();
    const llm = vi.fn<LlmCaller>().mockResolvedValueOnce(reply({
      initial_story_time: '第1天', npcs: [{ name: npc.name, identity_anchor: '船长', appeared_in_opening: true }],
    })).mockResolvedValue(reply({ story_time: '第1天', time_span_hours: 0 }));
    const engine = new WorldEngine({ repo, llm });
    const opening = { ...request, floor: 0, swipeId: 2, latestReply: source.openingText, bootstrapSource: source };
    const first = await engine.runRound(opening);
    expect(first.revision).toMatchObject({ floor: 0, swipe_id: 2, parent_rev_id: null, story_order: 0, stage2_status: 'skipped' });
    expect(first.revision.snapshot.entities.map(e => e.name)).toEqual([npc.name]);
    expect(first.trace.stage1_usage).toEqual(usage);
    expect((await engine.runRound(opening)).revision).toEqual(first.revision);
    expect(await repo.listRevisionHeaders(chatId)).toHaveLength(1);
    expect(await repo.listRunTraces(chatId)).toEqual([first.trace]);
    expect((await engine.switchSwipe(chatId, 0, 2, [{ floor: 0, text: opening.latestReply, isUser: false }])).matched).toBe(true);
    expect(llm).toHaveBeenCalledTimes(1);
    const next = await engine.runRound(request);
    expect(next.revision.parent_rev_id).toBe(first.revision.rev_id);
    expect(next.revision.snapshot.entities[0].entity_id).toBe(first.revision.snapshot.entities[0].entity_id);
    await expect(engine.runRound(opening)).rejects.toThrow('已有后续剧情');
    expect((await repo.getChat(chatId))?.head_rev_id).toBe(next.revision.rev_id);
  });

  it('同卡改字仍复用，换名字、换人设、开关技能分别重新建档', async () => {
    const repo = new MemoryWorldRepository();
    const llm = vi.fn<LlmCaller>(async () => reply({
      initial_story_time: '第1天', initial_skills: [{ name: '掌舵', brief: '驾驶渡船' }],
    }));
    const engine = new WorldEngine({ repo, llm });
    const book = { name: '港口', keys: ['渡船'], constant: true, content: '午时停船' };
    const boot = async (id: string, playerName: string, playerPersona: string, skills = false) => {
      await engine.ensureChat(id);
      await engine.updateChatSwitches(id, { skills });
      const entries = [{ ...book, content: id === 'a' ? book.content : '午时停船。' }];
      return engine.bootstrapWorld({ chatId: id, reuseTemplate: true, source: { ...source, entries, playerName, playerPersona } });
    };
    expect((await boot('a', '小秋', '乘客')).reused).toBe(false);
    expect((await boot('b', '小秋', '乘客')).reused).toBe(true);
    expect((await boot('c', '小夏', '乘客')).reused).toBe(false);
    expect((await boot('d', '小夏', '水手')).reused).toBe(false);
    const enabled = await boot('e', '小夏', '水手', true);
    expect(enabled.reused).toBe(false);
    expect(enabled.revision.snapshot.skills.map(s => s.name)).toEqual(['掌舵']);
    const disabled = await boot('f', '小夏', '水手');
    expect(disabled.reused).toBe(false);
    expect(disabled.revision.snapshot.skills).toEqual([]);
    expect(llm).toHaveBeenCalledTimes(5);
  });

  it('自动建档以当前回合的玩家为准，即使角色卡来源还带着上个玩家', async () => {
    const repo = new MemoryWorldRepository();
    const llm = vi.fn<LlmCaller>(async () => reply({ initial_story_time: '第1天' }));
    const engine = new WorldEngine({ repo, llm });
    const old = { ...source, playerName: '小秋', playerPersona: '水手' };
    await engine.bootstrapWorld({ chatId: 'old', source: old });
    await engine.runRound({ ...request, floor: 0, latestReply: source.openingText, bootstrapSource: old,
      playerName: '小夏', playerPersona: '乘客' });
    expect(llm).toHaveBeenCalledTimes(2);
    const prompt = JSON.stringify(llm.mock.calls[1][0].messages);
    expect(prompt).toContain('小夏');
    expect(prompt).toContain('乘客');
    expect(prompt).not.toContain('小秋');
    await engine.runRound({ ...request, chatId: 'next', floor: 0, latestReply: source.openingText, bootstrapSource: old,
      playerName: '小冬' });
    expect(JSON.stringify(llm.mock.calls[2][0].messages)).not.toContain('水手');
  });
});

describe('楼层、分支和手改', () => {
  const messages = ['开场', '买票', '登船', '船开了'].map((text, floor) => ({ text, floor, isUser: floor === 1 }));
  const payload = buildFloorRangePayload(messages, 0, 2);
  const round = { ...request, ...payload };
  it('改单楼输入就重算，连续回复只把前次输入当作前情', async () => {
    const { engine } = await setup({});
    await engine.updateChatSwitches(chatId, { auto_update: true, min_reply_chars: 0 });
    const { revision } = await engine.runRound(round);
    const changed = messages.map(m => m.isUser ? { ...m, text: '逃票' } : m);
    const changedPayload = buildFloorRangePayload(changed, 0, 2);
    const guard = (p: typeof payload) => engine.shouldAutoRun({ ...request, text: p.latestReply, contentHash: floorContentHash(p) });
    expect((await guard(payload)).ok).toBe(false);
    expect((await guard(changedPayload)).ok).toBe(true);
    expect(revision.floor_content_hash).not.toBe(floorContentHash(changedPayload));
    expect((await engine.switchSwipe(chatId, 2, 0, changed)).matched).toBe(false);
    expect((await engine.switchSwipe(chatId, 2, 0, messages)).matched).toBe(true);
    const next = buildFloorRangePayload(messages, 2, 3);
    expect(next.userInput).toBe('');
    expect(next.recentContext).toContain('买票');
    expect(next.latestReply).toBe('船开了');
  });

  it('连续手改独立存档，撤销读上一版，切回仍选最新手改，换前情不能跨分支', async () => {
    const { engine, repo } = await setup({ entities: [npc] }, { ...elapsed, time_span_hours: 0 });
    const original = (await engine.runRound(round)).revision;
    const first = await engine.updateEntityPatch(chatId, npc.entity_id, { state: { doing: '靠岸' } });
    const second = await engine.updateEntityPatch(chatId, npc.entity_id, { state: { doing: '抛锚' } });
    expect(first?.parent_rev_id).toBe(original.rev_id);
    expect(second?.parent_rev_id).toBe(first?.rev_id);
    expect(await repo.getRevision(original.rev_id)).toEqual(original);
    expect(await repo.getRevision(first!.rev_id)).toEqual(first);
    const undone = await engine.undoEntityInHead(chatId, npc.entity_id);
    expect(undone?.snapshot.entities[0].state.doing).toBe('靠岸');
    await engine.switchSwipe(chatId, 2, 1, messages);
    const restored = await engine.switchSwipe(chatId, 2, 0, messages);
    expect(restored.matched).toBe(true);
    expect(restored.revision?.rev_id).toBe(undone?.rev_id);
    await repo.saveRevision({ ...root({}), rev_id: 'other' });
    expect((await engine.switchSwipe(chatId, 2, 0, messages)).matched).toBe(false);
  });

  it('未提交的现场不命中自动检查和旧回复，手改胜出后可再次切回', async () => {
    const { engine, repo, backstage } = await setup();
    await engine.updateChatSwitches(chatId, { auto_update: true, min_reply_chars: 0 });
    let pending: Revision | null = null;
    let edited: Revision | null = null;
    let allowed = false;
    backstage.mockImplementationOnce(async () => {
      pending = await repo.getRevision((await repo.getChat(chatId))!.head_rev_id!);
      allowed = (await engine.shouldAutoRun({ ...request, text: payload.latestReply, contentHash: floorContentHash(payload) })).ok;
      edited = await engine.updateEntityPatch(chatId, npc.entity_id, { state: { doing: '手改动向' } });
      return reply({ narrative_note: '离港', entity_updates: [{ name: npc.name, doing: '离港' }] });
    });
    const result = await engine.runRound(round);
    expect(allowed).toBe(true);
    expect(matchesFloorContent(pending!, messages, { from: 0, parent: root({}) })).toBe(false);
    expect(result.revision).toEqual(edited);
    expect(result.scene).toBeNull();
    await engine.switchSwipe(chatId, 2, 1, messages);
    expect((await engine.switchSwipe(chatId, 2, 0, messages)).revision).toEqual(edited);
  });

  it('只剩未完成版本时切回必须回退父楼', async () => {
    const { engine, repo } = await setup({});
    await repo.saveRevision({ ...root({}), rev_id: 'partial', parent_rev_id: 'opening', floor: 2,
      stage2_status: 'failed', floor_content_hash: floorContentHash(payload) });
    const restored = await engine.switchSwipe(chatId, 2, 0, messages);
    expect(restored).toMatchObject({ matched: false, revision: { rev_id: 'opening' } });
  });

  it('本轮跳过幕后时也保留现场刚落盘的手改', async () => {
    const { engine, repo } = await setup({ entities: [npc] }, { ...elapsed, time_span_hours: 0 });
    engine.events.on('stage1:committed', () => { void engine.updateEntityPatch(chatId, npc.entity_id, { name: '沈队长' }); });
    const { revision } = await engine.runRound(round);
    expect(revision.snapshot.entities[0].name).toBe('沈队长');
    expect((await repo.getChat(chatId))?.head_rev_id).toBe(revision.rev_id);
  });

  it('现场刚落盘即被手改时直接保留手改，不对过期现场发起幕后请求', async () => {
    const { engine, backstage } = await setup();
    engine.events.on('stage1:committed', () => { void engine.updateEntityPatch(chatId, npc.entity_id, { name: '沈队长' }); });
    const { revision } = await engine.runRound(round);
    expect(revision.snapshot.entities[0].name).toBe('沈队长');
    expect(revision.stage2_status).toBe('skipped');
    expect(backstage).not.toHaveBeenCalled();
  });

  it('等待提取时刚改过的父楼不能被过期输入覆盖', async () => {
    const { engine, repo, llm } = await setup();
    llm.mockImplementationOnce(async () => {
      await engine.updateEntityPatch(chatId, npc.entity_id, { name: '沈队长' });
      return reply(elapsed);
    });
    await expect(engine.runRound(round)).rejects.toThrow('聊天进度已变更');
    const current = await repo.getRevision((await repo.getChat(chatId))!.head_rev_id!);
    expect(current?.snapshot.entities[0].name).toBe('沈队长');
  });
});

describe('幕后工具和生效纪要', () => {
  const move = (doing: string) => ({ narrative_note: doing, entity_updates: [{ name: npc.name, doing }] });
  const commit = (data: object, id = 'commit') => call('commit_world_delta', data, id);

  it('同一响应只取首个有效提交，纠错后不再执行后续查询或覆盖', async () => {
    const { engine, backstage } = await setup();
    backstage.mockResolvedValueOnce(reply({},
      commit({ ...quiet, entity_updates: [null] }, 'bad'),
      commit(move('清点货物')),
      call('inspect_entity', { entity_ids: [npc.entity_id] }),
      commit(move('丢弃货物'), 'second'),
    ));
    const result = await engine.runRound(request);
    expect(result.revision.stage2_status).toBe('ok');
    expect(result.revision.snapshot.entities[0].state.doing).toBe('清点货物');
    expect(result.trace.stage2_turns[0].calls.map(c => c.summary)).toEqual(['校验失败', '已接收变更集']);
    expect(backstage).toHaveBeenCalledTimes(1);
  });

  it('非字符串、空白和缺失的档案编号都退回模型纠错，不降级整轮', async () => {
    const { engine, backstage } = await setup();
    backstage.mockResolvedValueOnce(reply({},
      ...[[42], [null], ['  '], [], 'shen', [npc.entity_id]].map((entity_ids, i) =>
        call('inspect_entity', { entity_ids }, String(i))),
    )).mockResolvedValueOnce(reply({}, commit(move('看守仓库'))));
    const result = await engine.runRound(request);
    expect(result.revision.stage2_status).toBe('ok');
    const responses = backstage.mock.calls[1][0].messages.filter(m => m.role === 'tool');
    for (const response of responses.slice(0, 5)) expect(JSON.parse(response.content!)).toMatchObject({ ok: false });
    expect(JSON.parse(responses[5].content!)[0].name).toBe(npc.name);
    expect(result.trace.degrade_reasons).toEqual([]);
  });

  it.each([
    { entity_updates: {} },
    { entity_updates: [{ name: npc.name, doing: '走动' }, 3] },
    { entity_updates: [{ name: npc.name, entity_id: 12 }] },
    { entity_updates: [{ name: npc.name, goal_outcome: { evidence: '缺字段' } }] },
    { thread_ops: [{ op: 'update', thread_id: 'pier', due_day: '错日期' }] },
    { thread_ops: [{ op: 'add' }] },
    { rumor_ops: [{ op: 'mutate' }] },
    { memory_appends: [{ summary: '海潮', source_type: 'rumor', source_detail: '转述', owner_ids: [false] }] },
    { autonomous_relation_ops: [{ entity_name: npc.name, action: 'invalid', reason: '无效' }] },
    { focal_highlights: [null] },
  ])('工具和文本都不能把非法变更当作空成功 %j', async invalid => {
    const { engine, backstage } = await setup();
    await engine.updateChatSwitches(chatId, { max_turns: 2 });
    const proposal = { ...quiet, ...invalid };
    backstage.mockResolvedValueOnce(reply({}, commit(proposal))).mockResolvedValueOnce(reply(proposal));
    const result = await engine.runRound(request);
    expect(result.trace.stage2_turns[0].calls[0].summary).toBe('校验失败');
    expect(result.revision.stage2_status).toBe('degraded');
    expect(result.scene).toBeNull();
  });

  it('混合提案只记录真正生效的动向和时钟，焦点、存档与通知一致', async () => {
    const { engine, repo, backstage } = await setup({ entities: [{ ...npc, locked_fields: ['mood_state'] }], threads: [plot] });
    const announced: string[][] = [];
    engine.events.on('round:committed', e => announced.push(e.highlights));
    backstage.mockResolvedValueOnce(reply({
      narrative_note: '路人拆桥，船长崩溃', focal_highlights: ['路人拆桥'],
      entity_updates: [{ name: npc.name, doing: '运木料', mood_state: '崩溃' }, { name: '路人', doing: '拆桥' }],
      thread_ops: [{ op: 'update', thread_id: 'pier', clock_delta: 1 }],
    }));
    const { revision, scene } = await engine.runRound(request);
    expect(scene?.narrative_markdown).toContain('运木料');
    expect(scene?.narrative_markdown).toContain('2/4');
    expect(scene?.narrative_markdown).not.toMatch(/路人|拆桥|崩溃/);
    expect(scene?.participant_ids).toEqual([npc.entity_id]);
    expect(scene?.visibility).toBe('secret');
    expect(scene?.focal_highlights[0]).toContain('运木料');
    expect(revision.snapshot.last_round_highlights).toEqual(scene?.focal_highlights);
    expect(announced).toEqual([scene?.focal_highlights]);
    expect(await repo.listScenes(chatId, revision.rev_id)).toEqual([scene]);
  });

  it('全部被拒的提案不留幕后纪要或焦点', async () => {
    const { engine, repo, backstage } = await setup({ entities: [{ ...npc, locked_fields: ['doing'] }] });
    backstage.mockResolvedValueOnce(reply({ ...move('私自开船'), focal_highlights: ['开船'] }));
    const result = await engine.runRound(request);
    expect(result.revision.stage2_status).toBe('ok');
    expect(result.revision.snapshot.last_round_highlights).toEqual([]);
    expect(result.scene).toBeNull();
    expect(await repo.listScenes(chatId)).toEqual([]);
  });

  it('势力只报回合标记不写纪要，有真实决策才开始计算三天间隔', async () => {
    const { engine, llm, backstage } = await setup({
      entities: [{ kind: 'faction', status: 'active', entity_id: 'guild', name: '船行' }],
    }, { ...elapsed, time_span_hours: 5 });
    await engine.updateChatSwitches(chatId, { faction_turn: true });
    const marker = { narrative_note: '停航', faction_turn_ran: true };
    backstage.mockResolvedValueOnce(reply(marker)).mockResolvedValueOnce(reply({
      ...marker, faction_decisions: [{ faction_id: 'guild', actor_id: 'guild', evidence: '为避台风暂停营业' }],
    }));
    const empty = await engine.runRound(request);
    expect(empty.revision.snapshot.last_faction_turn_day).toBeNull();
    expect(empty.scene).toBeNull();
    const valid = await engine.runRound({ ...request, floor: 3 });
    expect(valid.scene?.narrative_markdown).toContain('停航');
    expect(valid.revision.snapshot.entities[0].state.doing).toContain('为避台风暂停营业');
    expect(valid.revision.snapshot.last_faction_turn_day).toBe(1);
    llm.mockResolvedValueOnce(reply({ story_time: '第3天', days_elapsed: 2 }));
    expect((await engine.runRound({ ...request, floor: 4 })).revision.stage2_status).toBe('skipped');
    llm.mockResolvedValueOnce(reply({ story_time: '第4天', days_elapsed: 1 }));
    expect((await engine.runRound({ ...request, floor: 5 })).revision.stage2_status).toBe('ok');
    expect(backstage).toHaveBeenCalledTimes(3);
  });

  it('最后一轮即使收到查询也只执行提交', async () => {
    const { engine, backstage } = await setup();
    await engine.updateChatSwitches(chatId, { max_turns: 2 });
    const query = call('query_memory', { query: '渡船' });
    backstage.mockResolvedValueOnce(reply({}, query)).mockResolvedValueOnce(reply({},
      query, call('inspect_entity', { entity_ids: [npc.entity_id] }), commit(move('归港')),
    ));
    const result = await engine.runRound(request);
    expect(backstage.mock.calls[1][0].tools?.map(t => t.function.name)).toEqual(['commit_world_delta']);
    expect(result.trace.stage2_turns[0].calls[0].summary).toContain('命中');
    expect(result.trace.stage2_turns[1].calls.map(c => c.summary)).toEqual([
      '该工具在本轮不可用', '该工具在本轮不可用', '已接收变更集',
    ]);
    expect(result.revision.snapshot.entities[0].state.doing).toBe('归港');
  });
});

describe('幕后触发条件和手改进度', () => {
  const pressure = { metric_id: 'storm', kind: 'pressure', name: '潮水', value: 96 };
  it.each([
    ['高压危机', { metrics: [pressure] }, { ...elapsed, time_span_hours: 0 }, true],
    ['危机冷却中', { metrics: [{ ...pressure, last_burst_day: 1 }] }, elapsed, false],
    ['满格暗线', { threads: [{ ...plot, clock_progress: 4 }] }, { ...elapsed, time_span_hours: 0 }, true],
    ['冻结暗线', { threads: [{ ...plot, frozen: true, clock_progress: 4 }] }, elapsed, false],
    ['静默背景满格', { entities: [{ ...npc, sim_tier: 'background' }],
      threads: [{ ...plot, owner_id: 'shen', clock_progress: 4 }] }, elapsed, false],
    ['在场人物满格', { entities: [npc], threads: [{ ...plot, owner_id: 'shen', clock_progress: 4 }] },
      { ...elapsed, presence_map: [{ name: npc.name, mode: 'on_scene' }] }, false],
    ['未满格短时', { threads: [plot] }, { ...elapsed, time_span_hours: 0.05 }, false],
    ['跨天短时', { threads: [plot] }, { story_time: '第2天 00:01', days_elapsed: 1, time_span_hours: 0.05 }, true],
  ] as const)('%s，不依赖离场人物', async (_, snapshot, facts, triggered) => {
    const { engine, backstage } = await setup(snapshot, facts);
    const { revision } = await engine.runRound(request);
    expect(backstage).toHaveBeenCalledTimes(triggered ? 1 : 0);
    expect(revision.stage2_status).toBe(triggered ? 'ok' : 'skipped');
  });

  it.each(['提取中', '现场落盘后'])('%s关闭幕后，不发请求且不积存时长', async when => {
    const { engine, llm, backstage, repo } = await setup();
    const close = () => engine.updateChatSwitches(chatId, { backstage_enabled: false });
    if (when === '提取中') llm.mockImplementationOnce(async () => { await close(); return reply(elapsed); });
    else engine.events.on('stage1:committed', () => { void close(); });
    const { revision } = await engine.runRound(request);
    expect(backstage).not.toHaveBeenCalled();
    expect(revision.stage2_status).toBe('skipped');
    expect(revision.snapshot.backstage_clock).toEqual({ pending_hours: 0, rhythm_hours: 0 });
    expect(await repo.getRevision(revision.rev_id)).toEqual(revision);
  });

  it.each([false, true])('关掉自动恋爱，有已开启角色=%s 时按需下发变更字段', async active => {
    const { engine, backstage } = await setup({ entities: [{ ...npc, romance_mode: active ? 'on' : 'blocked' }] });
    engine.events.on('stage1:committed', () => { void engine.updateChatSwitches(chatId, { romance_auto: false }); });
    await engine.runRound(request);
    const req = backstage.mock.calls[0][0];
    const parameters = req.tools?.find(t => t.function.name === 'commit_world_delta')?.function.parameters;
    expect(Object.hasOwn(parameters!.properties as object, 'autonomous_relation_ops')).toBe(active);
    if (!active) expect(JSON.stringify(req.messages)).not.toContain('autonomous_relation_ops');
  });

  it.each(['active', 'incubating'])('手改 %s 暗线满格、回退、缩短总格数都随进度改状态', status => {
    const start = root({ threads: [{ ...plot, status }] });
    const full = applyManualThreadPatch(start, 'pier', { clock_progress: 5 });
    expect(full.snapshot.threads[0]).toMatchObject({ status: 'converging', clock_progress: 4 });
    const back = applyManualThreadPatch(full, 'pier', { clock_progress: 3 });
    expect(back.snapshot.threads[0]).toMatchObject({ status: 'active', clock_progress: 3 });
    const resized = applyManualThreadPatch(back, 'pier', { clock_steps: 2 });
    expect(resized.snapshot.threads[0]).toMatchObject({ status: 'converging', clock_progress: 2 });
    expect(start.snapshot.threads[0]).toMatchObject({ status, clock_progress: 1 });
    const ended = applyManualThreadPatch(full, 'pier', { status: 'completed', clock_progress: 1 });
    expect(ended.snapshot.threads[0].status).toBe('completed');
  });
});

describe('目录和现场提示', () => {
  function memory(index: number, fields: object) {
    return MemoryRecordSchema.parse({
      chat_id: chatId, memory_id: 'm' + index, summary: '航海记录' + index, content_hash: 'h' + index,
      created_rev_id: 'opening', created_at: index, source_type: 'witnessed', ...fields,
    });
  }

  it('最新 50 条里夹有置顶项时，常规和本地目录都给足 250 条非置顶纪要', async () => {
    const { engine, repo } = await setup({});
    const rows = Array.from({ length: 270 }, (_, i) => memory(i, { kind: 'chronicle', pinned: i >= 260 }));
    await repo.upsertMemories(rows);
    const { revision } = await engine.runRound(request);
    const normal = await engine.prepareMainAiContext(chatId, '渡船');
    const local = await engine.prepareMainAiContextLocalFallback(chatId, revision, '', '离线');
    for (const result of [normal, local]) {
      expect(result.pinnedMemories.map(m => m.memory_id)).toEqual(rows.slice(260).map(m => m.memory_id));
      expect(result.chronicleIndex.some(m => m.pinned)).toBe(false);
      expect(new Set(result.chronicleIndex.map(m => m.memory_id)).size).toBe(250);
      expect(result.chronicleIndex.slice(-50).map(m => m.memory_id)).toEqual(rows.slice(210, 260).map(m => m.memory_id));
    }
  });

  it('按本轮出场人物和别名选旧认知，照顾被合并的旧身份，不带无关私事', () => {
    const baseSnapshot = root({ entities: [
      { ...npc, merged_from_ids: ['old'] }, { ...npc, entity_id: 'lin', name: '林青', aliases: [] },
    ] }).snapshot;
    const priorMemories = [
      memory(1, { summary: '船票在柜底', owner_ids: ['old'] }),
      ...Array.from({ length: 14 }, (_, i) => memory(i + 2, { summary: '隔壁的私事' + i, owner_ids: ['lin'] })),
      memory(20, { summary: '封存的信', owner_ids: ['shen'], visibility: 'secret' }),
      memory(21, { summary: '背后的打算', owner_ids: ['shen'], kind: 'reflection' }),
    ];
    const prompt = (latestReply: string) => JSON.stringify(buildStage1Messages({
      chat: createDefaultChatMeta(chatId), baseSnapshot, priorMemories, previousStoryDay: 1,
      previousStoryTime: '第1天', latestReply, userInput: '',
    }));
    expect(prompt('船长取票')).toContain('船票在柜底');
    expect(prompt('船长取票')).not.toMatch(/隔壁的私事|封存的信|背后的打算/);
    expect(prompt('船长和林青对账')).toContain('隔壁的私事13');
    expect(prompt('船长和林青对账')).toContain('船票在柜底');
    expect(prompt('夜深了')).not.toMatch(/船票在柜底|隔壁的私事/);
  });

  it('三楼合批按正文楼分配预算，首尾完整原话均可入档', async () => {
    const lines = Array.from({ length: 9 }, (_, i) => '第' + (i + 1) + '份约定照办。');
    const messages = ['开场', '出发', '', '稍候', '', '返回', ''].map((text, floor) => {
      const start = (floor / 2 - 1) * 3;
      return { floor, isUser: floor % 2 === 1, text: text || npc.name + '说：' + lines.slice(start, start + 3).join('') };
    });
    const payload = buildFloorRangePayload(messages, 0, 6);
    const detail = '第2楼签约。第4楼交付。第6楼确认。';
    const { engine, llm, repo } = await setup({ entities: [npc] }, {
      story_time: '第1天', time_span_hours: 0, chronicle_entry: {
        summary: '签约交付', detail, key_dialogue: lines.map(text => ({ speaker_name: npc.name, text })),
      },
    });
    await engine.runRound({ ...request, ...payload, floor: 6 });
    const sent = llm.mock.calls[0][0].messages.map(m => m.content).join('\n');
    expect(sent).toContain('合计最多 12 句');
    expect(sent).toContain('2、4、6');
    expect(sent).toContain(payload.latestReply);
    const record = (await repo.listMemories(chatId)).find(m => m.kind === 'chronicle');
    expect(record?.full_text).toContain(detail);
    expect(record?.key_dialogue?.split('\n')).toEqual(lines.map(t => npc.name + '：' + t));
  });

  it('幕后查旧账不提供整楼纪要选项，硬传时要求纠正', async () => {
    const query = buildStage2Tools().find(t => t.function.name === 'query_memory')!;
    expect(query.function.parameters.properties).toMatchObject({
      kinds: { items: { enum: ['episodic', 'rumor', 'reflection', 'pinned'] } },
    });
    const { engine, backstage } = await setup();
    backstage.mockResolvedValueOnce(reply({}, call('query_memory', { query: '船长', kinds: ['chronicle'] })));
    await engine.runRound(request);
    const error = backstage.mock.calls[1][0].messages.find(m => m.role === 'tool')!;
    expect(JSON.parse(error.content!)).toMatchObject({ ok: false });
  });
});

describe('模型传输和冷启动请求次数', () => {
  const req: LlmRequest = { cacheKey: 'session', messages: [{ role: 'system', content: '规则' }, { role: 'user', content: '提取' }] };
  function caller(fetcher: typeof fetch, model = 'test') {
    return createOpenAiCaller(LlmConfigSchema.parse({ model, baseUrl: 'https://swarm.invalid/v1' }), fetcher);
  }
  const json = (message: object, finish_reason = 'stop') => Response.json({ choices: [{ finish_reason, message }] });
  const sse = { headers: { 'Content-Type': 'text/event-stream' } };

  it('收到正文后读取断流，既不试探重发也不重复冷启动', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      let sent = false;
      return new Response(new ReadableStream({
        pull(controller) {
          if (sent) return controller.error(new TypeError('stream interrupted'));
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"正文"}}]}\n\n'));
          sent = true;
        },
      }), sse);
    });
    await expect(runWorldBootstrap(caller(fetcher), source, { cacheKey: req.cacheKey })).rejects.toThrow('已停止自动重发');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['401', 1, /401/],
    ['429', 3, /429/],
    ['length', 1, /截断/],
  ] as const)('冷启动 %s 只由调用层确定重试次数', async (failure, count, error) => {
    const fetcher = vi.fn<typeof fetch>(async () => failure === 'length'
      ? json({ content: '{"initial_story_time":"第1天"}', tool_calls: [call('sample', {})] }, 'length')
      : new Response('未完成', { status: Number(failure), headers: { 'Retry-After': '0' } }));
    await expect(runWorldBootstrap(caller(fetcher), source)).rejects.toThrow(error);
    expect(fetcher).toHaveBeenCalledTimes(count);
  });

  it('完整返回但格式错误仍能重试一次，累计两次用量', async () => {
    const llm = vi.fn<LlmCaller>().mockResolvedValueOnce({ ...reply({}), content: '格式错误' })
      .mockResolvedValueOnce(reply({ initial_story_time: '第1天' }));
    const result = await runWorldBootstrap(llm, source);
    expect(llm).toHaveBeenCalledTimes(2);
    expect(result.usage).toMatchObject({ prompt: usage.prompt * 2, completion: usage.completion * 2 });
  });

  it('无 index 的两个工具交错重复带 id，按各自顺序拼接参数', async () => {
    function frame(id: string, name: string, args: string) {
      const delta = { tool_calls: [{ id, function: { name, arguments: args } }] };
      return 'data: ' + JSON.stringify({ choices: [{ delta }] });
    }
    const data = [
      frame('one', 'query_memory', '{"query":"'), frame('two', 'inspect_entity', '{"entity_ids":'),
      frame('one', 'query_memory', '渡口"}'), frame('two', 'inspect_entity', '["shen"]}'), 'data: [DONE]',
    ].join('\n\n');
    const result = await caller(async () => new Response(data, sse))(req);
    expect(result.tool_calls).toEqual([
      call('query_memory', { query: '渡口' }, 'one'), call('inspect_entity', { entity_ids: ['shen'] }, 'two'),
    ]);
  });

  it('非流式 reasoning 补齐，标准字段有值时保留原值', async () => {
    const llm = caller(vi.fn<typeof fetch>().mockResolvedValueOnce(json({ content: '答', reasoning: '思考' }))
      .mockResolvedValueOnce(json({ content: '答', reasoning: '其他', reasoning_content: '标准' })));
    expect((await llm(req)).reasoning_content).toBe('思考');
    expect((await llm(req)).reasoning_content).toBe('标准');
  });

  it.each(['invalid temperature', 'content blocked by policy'])('普通 400 不重发也不关闭下次缓存断点 %s', async reason => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(reason, { status: 400 }))
      .mockResolvedValueOnce(json({ content: '成功' }));
    const llm = caller(fetcher, 'claude-' + reason);
    await expect(llm(req)).rejects.toThrow('400');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await llm(req);
    expect(fetcher.mock.calls[1][1]?.body).toContain('cache_control');
  });

  it('明确拒绝 cache_control 则改用纯文本重发，同模型后续不重复试探', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('unsupported cache_control', { status: 400 }))
      .mockImplementation(async () => json({ content: '成功' }));
    const llm = caller(fetcher, 'claude-no-cache');
    await llm(req);
    await llm(req);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls[0][1]?.body).toContain('cache_control');
    for (const [, init] of fetcher.mock.calls.slice(1)) expect(init?.body).not.toContain('cache_control');
  });
});
