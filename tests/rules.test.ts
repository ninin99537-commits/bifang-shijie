import { describe, expect, it } from 'vitest';
import {
  advanceBackstageClock,
  applyStage1Output,
  applyWorldDelta,
  parseStoryDay,
  refreshRumors,
  rollResistance,
  sweepExpiredThreads,
} from '@/rules/world-rules';
import { mergeBootstrapOutputs } from '@/engine/bootstrap';
import { applyManualEntityMerge, applyManualEntityPatch } from '@/engine/manual-ops';
import { buildStage2Turn0Messages } from '@/engine/prompts';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { applyRomanceEvents, applyStanceEvents } from '@/rules/relation-rules';
import { appendEntityScar, applyEntityRenames, mergeEntityIdentity } from '@/rules/entity-identity';
import { applyKnowledgePropagations, reconcileIncomingMemories } from '@/rules/knowledge';
import { isPluginEnabled, resolveModulePolicy } from '@/rules/plugins';
import {
  BootstrapBatchOutputSchema,
  MemoryRecordSchema,
  RelationEdgeSchema,
  RevisionSchema,
  Stage1OutputSchema,
  ThreadRecordSchema,
  WorldDeltaSchema,
  WorldMetricSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  type EntityRecord,
  type RelationEdge,
} from '@/storage/schema';

function makeNpc(id: string, name: string, overrides?: Partial<EntityRecord>): EntityRecord {
  return {
    entity_id: id,
    kind: 'npc',
    name,
    aliases: [],
    identity_anchor: '医馆学徒',
    locked_fields: [],
    status: 'active',
    last_mentioned_floor: 1,
    last_mentioned_day: 1,
    state: {
      location_region_id: null,
      location_detail: '医馆',
      doing: '抓药',
      mood_state: '平静',
      next_intent: '整理药柜',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
    ...overrides,
  };
}

describe('玩家约定的时间与结算', () => {
  function advance(base: ReturnType<typeof createEmptySnapshot>, storyTime: string, facts: object = {}) {
    return applyStage1Output(base, Stage1OutputSchema.parse({ story_time: storyTime, ...facts }), {
      chatId: 'c', revId: storyTime, floor: 4, storyTime, storyDay: parseStoryDay(storyTime),
      storyOrder: 4, stanceEnabled: false,
    });
  }

  it('周一约明天下午四点面谈，正点仍能赴约，17:30 已错过且只结算一次', () => {
    const terms = { title: '面谈', content: '明天下午四点在办公室见', due_label: '明天下午四点', due_day: 17778, due_minute: 960 };
    const mon = advance(createEmptySnapshot(), '2018-09-03 12:00', { new_promises: [terms] });
    const onTime = advance(mon.snapshot, '2018-09-04 16:00');
    const late = advance(onTime.snapshot, '2018-09-04 17:30');
    expect(late.missedThreadIds).toEqual(['T1']);
    expect(late.snapshot.threads[0]).toMatchObject({ ...terms, status: 'missed', ended_floor: 4 });
    expect(late.memories.map((m) => m.summary)).toEqual([expect.stringContaining('明天下午四点')]);
    expect(onTime.snapshot.threads[0].status).toBe('active');
    expect(advance(late.snapshot, '2018-09-05 09:00')).toMatchObject({ missedThreadIds: [], memories: [] });
  });

  it('今天下午留座只定到当天，不捏造截止钟点', () => {
    const tue = advance(createEmptySnapshot(), '2018-09-04 07:55', {
      new_promises: [{ title: '留座', content: '给你留个位子', due_label: '今天下午', due_day: '2018-09-04' }],
    });
    expect(tue.snapshot.threads[0].due_day).toBe(parseStoryDay('2018-09-04'));
    expect(advance(tue.snapshot, '2018-09-04 17:30').missedThreadIds).toEqual([]);
    expect(advance(tue.snapshot, '2018-09-05 07:55').missedThreadIds).toEqual(['T1']);
  });

  it('周一说本周五或下周二还款，周五过后仍可还，跳过最后一天才算错过', () => {
    const terms = { title: '还款', content: '还清借款', due_label: '本周五或下周二', due_day: 17785 };
    const mon = advance(createEmptySnapshot(), '2018-09-03 07:55', { new_promises: [terms] });
    expect(mon.snapshot.threads[0]).toMatchObject({ ...terms, due_day: parseStoryDay('2018-09-11') });
    const weekend = advance(mon.snapshot, '2018-09-08 09:00');
    expect(weekend.missedThreadIds).toEqual([]);
    expect(advance(weekend.snapshot, '2018-09-11 23:59').missedThreadIds).toEqual([]);
    expect(advance(mon.snapshot, '2018-09-12 09:00').missedThreadIds).toEqual(['T1']);
  });

  it.each([
    ['明晚八点，最晚九点', '2018-09-04 21:00', '2018-09-04 21:01', 1260],
    ['今晚十一点到明早一点', '2018-09-04 01:00', '2018-09-04 01:01', 60],
    ['今晚七点或八点', '2018-09-03 20:00', '2018-09-03 20:01', 1200],
    ['9月4日下午四点半', '2018-09-04 16:30', '2018-09-04 16:31', 990],
    ['2018年9月4日16:00，宽限半小时', '2018-09-04 16:30', '2018-09-04 16:31', 990],
    ['明天下午四点，最晚五点半', '2018-09-04 17:30', '2018-09-04 17:31', 1050],
    ['明天23:50，宽限20分钟', '2018-09-05 00:10', '2018-09-05 00:11', 10],
    ['本周五16:00或下周二', '2018-09-11 21:00', '2018-09-12 00:01', null],
    ['本周五，最迟下周二上午十点', '2018-09-11 10:00', '2018-09-11 10:01', 600],
    ['明天下午四点到五点', '2018-09-04 17:00', '2018-09-04 17:01', 1020],
    ['明天16:00，宽限一小时，最晚17:00', '2018-09-04 17:00', '2018-09-04 17:01', 1020],
    ['2018-09-04 16:00–17:30', '2018-09-04 17:30', '2018-09-04 17:31', 1050],
    ['本周五至下周二下午四点', '2018-09-11 16:00', '2018-09-11 16:01', 960],
    ['明天下午四点或五点', '2018-09-04 17:00', '2018-09-04 17:01', 1020],
  ])('模型标好最后期限后按数值结算，保留原话「%s」', (due_label, onTime, late, due_minute) => {
    const mon = advance(createEmptySnapshot(), '2018-09-03 08:00', {
      new_promises: [{ title: '还款', content: '还款', due_label, due_day: onTime.split(' ')[0], due_minute }],
    });
    expect(mon.snapshot.threads[0]).toMatchObject({ due_label, due_day: parseStoryDay(onTime) });
    expect(advance(mon.snapshot, onTime).missedThreadIds).toEqual([]);
    expect(advance(mon.snapshot, late).missedThreadIds).toEqual(['T1']);
  });

  it('模糊时段和无效日期都不凑出精确时限，周期安排不当作一次性约定', () => {
    const mon = advance(createEmptySnapshot(), '2018-09-03 08:00', {
      new_promises: ['今天下午四点左右', '明天四点以后', '每周五', '2018-09-31', '下周再定'].map((due_label, i) => ({
        title: '见面', content: due_label, due_label, due_day: [17777, 17778, null, '2018-09-31', null][i],
      })),
    });
    expect(mon.snapshot.threads.map((t) => [t.due_day, t.due_minute])).toEqual([
      [17777, null], [17778, null], [null, null], [null, null], [null, null],
    ]);
    expect(advance(mon.snapshot, '2018-09-03 16:01').missedThreadIds).toEqual([]);
  });

  it('正文已赴约或双方改期优先于扫过期，改期沿用原约且不改写已结案的分支', () => {
    const terms = { title: '面谈', content: '明天下午四点来办公室', due_label: '明天下午四点', due_day: 17778, due_minute: 960 };
    const mon = advance(createEmptySnapshot(), '2018-09-03 08:00', { new_promises: [terms] });
    const report = (status: string, result: string, due_label?: string) => ({
      resolved_promise_ids: [{ thread_id: 'T1', status, result, due_label, due_day: '2018-09-05', due_minute: 540 }],
    });
    const done = report('completed', '面谈已结束');
    const unknown = advance(mon.snapshot, '2018-09-04 15:55', report('待确认', '尚未见面'));
    expect(unknown.snapshot.threads[0].status).toBe('active');
    const cancelled = advance(mon.snapshot, '2018-09-04 17:30', report('cancelled', '双方取消'));
    expect(cancelled.snapshot.threads[0].status).toBe('cancelled');
    expect(cancelled.missedThreadIds).toEqual([]);
    const met = advance(mon.snapshot, '2018-09-04 17:30', done);
    expect(met.missedThreadIds).toEqual([]);
    expect(met.snapshot.threads[0].status).toBe('completed');
    const moved = advance(mon.snapshot, '2018-09-04 17:30', report('rescheduled', '对方同意延期', '明天上午九点'));
    expect(moved.missedThreadIds).toEqual([]);
    expect(moved.snapshot.threads).toMatchObject([{
      thread_id: 'T1', status: 'active', content: terms.content, frozen: true,
      due_label: '明天上午九点', due_day: parseStoryDay('2018-09-05'), due_minute: 540,
    }]);
    expect(advance(moved.snapshot, '2018-09-05 09:00').missedThreadIds).toEqual([]);
    const late = advance(moved.snapshot, '2018-09-05 09:10');
    expect(late.missedThreadIds).toEqual(['T1']);
    const replay = advance(late.snapshot, '2018-09-05 09:20', done);
    expect(replay.snapshot.threads[0].status).toBe('missed');
    expect(replay.memories).toHaveLength(0);
    expect(mon.snapshot.threads[0]).toMatchObject(terms);
  });

  it('旧约只认已记录的日序，不从旧原话臆测钟点或补写日期', () => {
    const base = createEmptySnapshot();
    base.threads = ['明天下午四点', '今天下午', '本周五或下周二'].map((due_label, i) => ThreadRecordSchema.parse({
      thread_id: 'T' + i, kind: 'promise', frozen: true, title: '旧约', content: due_label, due_label,
      due_day: i === 0 ? 17778 : null, last_progress_time: i === 1 ? '2018-09-04 07:55' : '2018-09-03 12:00',
    }));
    const tue = advance(base, '2018-09-04 17:30');
    expect(tue.missedThreadIds).toEqual([]);
    expect(tue.snapshot.threads.map((t) => t.due_day)).toEqual([17778, null, null]);
    expect(tue.memories).toHaveLength(0);
    expect(advance(tue.snapshot, '2018-09-05 07:55').missedThreadIds).toEqual(['T0']);
    expect(base.threads.every((t) => t.due_minute === undefined && t.status === 'active')).toBe(true);
  });

  it('不替没有公历的世界推算星期，保留第几天与相对天数，缺少时刻不提前判迟到', () => {
    const initial = advance(createEmptySnapshot(), '第3天 10:00', {
      new_promises: ['本周五或下周二', '第5天', '明天下午四点', '两天后'].map((due_label, i) => ({
        title: '见面', content: due_label, due_label, due_day: [null, 5, 4, 5][i], due_minute: i === 2 ? 960 : null,
      })),
    });
    expect(initial.snapshot.threads.map((t) => t.due_day)).toEqual([null, 5, 4, 5]);
    expect(advance(initial.snapshot, '第4天').missedThreadIds).toEqual([]);
    expect(advance(initial.snapshot, '第6天').missedThreadIds).toEqual(['T2', 'T3', 'T4']);
    expect(advance(initial.snapshot, '暮春').missedThreadIds).toEqual([]);
  });

  it('开局已有约定也冻结，幕后不能改时间、取消或替玩家履约', () => {
    const opening = mergeBootstrapOutputs([BootstrapBatchOutputSchema.parse({
      initial_story_time: '2018-09-03 12:00',
      initial_threads: [{ kind: 'promise', title: '交还钥匙', content: '到前台交钥匙', due_label: '明早九点', due_day: 17778, due_minute: 540 }],
    })]);
    const promise = opening.snapshot.threads[0];
    expect(promise).toMatchObject({ kind: 'promise', frozen: true, due_day: 17778, due_minute: 540 });
    const delta = WorldDeltaSchema.parse({
      thread_ops: ['update', 'cancel', 'complete'].map((op) => ({ op, thread_id: promise.thread_id, due_label: '下周三' })),
    });
    const applied = applyWorldDelta(opening.snapshot, delta, {
      chatId: 'c', revId: 'r', floor: 2, storyTime: '2018-09-03 13:00', storyDay: 17777, storyOrder: 2, stanceEnabled: false,
    });
    expect(applied.snapshot.threads).toEqual([promise]);
    expect(advance(opening.snapshot, '2018-09-04 10:00').missedThreadIds).toEqual([promise.thread_id]);
  });
});

describe('确定性规则引擎', () => {
  it.each([
    [1, 0.25, 0.25],
    [1, null, 12],
    [2, 0.25, 24],
    [14, 0.25, 312],
    [14, 336, 336],
    [98, null, 2328],
  ])('跨 %i 天、现场报 %s 小时，幕后按 %i 小时推进', (days, timeSpanHours, hours) => {
    const step = advanceBackstageClock({ prevStoryDay: 0, storyDay: days, timeSpanHours, hasUrgentEvent: false });
    expect(step).toMatchObject({ effectiveDeltaHours: hours, stage2SpanHours: hours, shouldRunStage2: true });
  });

  it('幕后从满七天起标出天数，并提醒清理过期的短期掩饰', () => {
    const messages = (timeSpanHours: number) => buildStage2Turn0Messages({
      chat: createDefaultChatMeta('c'), snapshot: createEmptySnapshot(), storyTime: '第8天',
      storyDay: 8, storyOrder: 2, timeSpanHours, focusNpcIds: [], hotMemories: [],
    });
    const [rules, context] = messages(168);
    expect(context.content).toContain('约 7 天（168 小时）');
    expect(rules.content).toMatch(/3\. 时间尺度铁律.*昨晚.*clear_secret_scheme=true/);
    const [shortRules, shortContext] = messages(167);
    expect(shortContext.content).toContain('本轮流逝时长:167 小时');
    expect(shortRules.content).not.toMatch(/3\. 时间尺度铁律.*昨晚/);
  });

  it('店长轮换日常工作不会消除招工停滞，真正改动目标才重算', () => {
    const base = createEmptySnapshot();
    const manager = makeNpc('manager', '店长');
    manager.state.current_goal = '招到晚班帮手';
    manager.state.afterglow_note = '刚收到一封求职信';
    base.entities.push(manager);
    const ctx = {
      chatId: 'c', revId: 'r', floor: 1, storyTime: '第1天', storyDay: 1, storyOrder: 1,
      stanceEnabled: false, focusNpcIds: new Set(['manager']), rhythmSteps: 1,
    };
    let snap = base;
    for (const doing of ['清点饮料', '整理柜台', '擦玻璃', '清点饮料', '整理柜台', '擦玻璃']) {
      const delta = WorldDeltaSchema.parse({ entity_updates: [{ name: '店长', doing }] });
      snap = applyWorldDelta(snap, delta, ctx).snapshot;
    }
    expect(snap.entities[0].state).toMatchObject({ doing: '擦玻璃', core_stagnant_rounds: 6 });
    expect(snap.entities[0].state.afterglow_note).toBeUndefined();
    const changed = WorldDeltaSchema.parse({
      entity_updates: [{ name: '店长', current_goal: '暂停招工，改为与邻店合用晚班人手',
        goal_outcome: { target: 'current_goal', change: 'current_goal', result: 'redirected', evidence: '邻店已同意合用' } }],
    });
    expect(applyWorldDelta(snap, changed, ctx).snapshot.entities[0].state.core_stagnant_rounds).toBe(0);
    expect(snap.entities[0].state.core_stagnant_rounds).toBe(6);
    expect(base.entities[0].state.afterglow_note).toBe('刚收到一封求职信');
  });

  it('回到正文换场只清理旧余波，目标改变或失去关键资源才结束停滞', () => {
    const base = createEmptySnapshot();
    const npc = makeNpc('a', '林婉');
    Object.assign(npc.state, {
      current_goal: '筹办义诊', resources: '可调药铺存货', core_stagnant_rounds: 4, afterglow_note: '在药铺等信',
    });
    base.entities.push(npc);
    const apply = (update: object) => applyStage1Output(base, Stage1OutputSchema.parse({
      story_time: '第1天', on_scene_updates: [{ name: '林婉', ...update }],
    }), { chatId: 'c', revId: 'r', floor: 2, storyTime: '第1天', storyDay: 1, storyOrder: 2, stanceEnabled: false }).snapshot.entities[0].state;
    const returned = apply({ location_detail: '渡口', mood_state: '担心', next_intent: '回家休息' });
    expect(returned.afterglow_note).toBeUndefined();
    expect(returned.core_stagnant_rounds).toBe(4);
    expect(apply({ current_goal: '筹办义诊。' }).core_stagnant_rounds).toBe(4);
    expect(apply({ current_goal: '结束义诊，赴外地学医',
      goal_outcome: { target: 'current_goal', change: 'current_goal', result: 'redirected', evidence: '已拜师' } }).core_stagnant_rounds).toBe(0);
    expect(apply({ resources: '掌柜收回药库钥匙',
      goal_outcome: { target: 'current_goal', change: 'resources', result: 'setback', evidence: '药库被封' } }).core_stagnant_rounds).toBe(0);
  });

  it('暗线推进、受挫和结案只重置当事人，拦截和重复上报不算进展', () => {
    const base = createEmptySnapshot();
    const owner = makeNpc('a', '林婉');
    const other = makeNpc('b', '赵远', { locked_fields: ['current_goal'] });
    const peripheral = makeNpc('c', '方晴');
    base.entities.push(owner, other, peripheral);
    for (const e of base.entities) {
      e.state.core_stagnant_rounds = 4;
      e.state.current_goal = '筹齐缺少的药材';
    }
    base.threads.push({
      thread_id: 'T1', kind: 'personal_plot', owner_id: 'a', counterparty_ids: ['b'], location_region_id: null,
      title: '寻药', content: '联络供货商', frozen: false, visibility: 'secret', status: 'active',
      clock_steps: 4, clock_progress: 2, due_day: null, last_progress_time: '第1天',
    });
    const run = (thread_ops: object[], entity_updates: object[] = [], rhythmSteps = 1) =>
      applyWorldDelta(base, WorldDeltaSchema.parse({ thread_ops, entity_updates }), {
        chatId: 'c', revId: 'r', floor: 2, storyTime: '第2天', storyDay: 2, storyOrder: 2,
        stanceEnabled: false, focusNpcIds: new Set(['a', 'b']), rhythmSteps,
      }).snapshot.entities.map((e) => e.state.core_stagnant_rounds);
    const step = { op: 'update', thread_id: 'T1', clock_delta: 1 };
    expect(run([step])).toEqual([0, 5, 4]);
    expect(run([{ ...step, clock_delta: -1 }], [], 0)).toEqual([0, 4, 4]);
    expect(run([{ op: 'complete', thread_id: 'T1', result: '药材已到' }])).toEqual([0, 5, 4]);
    expect(run([], [{ name: '林婉', secret_scheme: '改从水路运药',
      goal_outcome: { target: 'current_goal', change: 'secret_scheme', result: 'advanced', evidence: '谈妥水路' } }])).toEqual([0, 5, 4]);
    expect(run([step, { ...step, clock_delta: -1 }])).toEqual([5, 5, 4]);
    base.threads[0].frozen = true;
    expect(run([step], [
      { name: '赵远', current_goal: '启程寻药' }, { name: '赵远', mood_state: '急切' }, { name: '方晴', doing: '抄方' },
    ], 2)).toEqual([6, 6, 4]);
    owner.locked_fields = ['doing'];
    expect(run([], [{ name: '林婉', doing: '收拾药箱' }])).toEqual([5, 5, 4]);
  });

  it('幕后只催办有实际目标或可推进暗线的人，玩家约定和无事可做者不会被催办', () => {
    const chat = createDefaultChatMeta('c');
    chat.switches.autonomy = 'living';
    const snapshot = createEmptySnapshot();
    const npc = makeNpc('a', '林婉');
    npc.state.core_stagnant_rounds = 5;
    snapshot.entities.push(npc);
    const prompt = () => buildStage2Turn0Messages({
      chat, snapshot, storyTime: '第2天', storyDay: 2, storyOrder: 2,
      timeSpanHours: 2, focusNpcIds: ['a'], hotMemories: [],
    })[1].content;
    expect(prompt()).not.toContain('【核心状态久未变化');
    snapshot.threads.push({
      thread_id: 'T1', kind: 'promise', owner_id: 'a', counterparty_ids: ['PLAYER'], location_region_id: null,
      title: '傍晚交药', content: '等主角来取', frozen: true, visibility: 'public', status: 'active',
      due_day: 2, last_progress_time: '第1天',
    });
    expect(prompt()).not.toContain('【幕后行动强制结账】');
    Object.assign(snapshot.threads[0], { kind: 'personal_plot', frozen: false, due_day: null });
    expect(prompt()).toContain('【幕后行动强制结账】林婉');
    expect(prompt()).toContain('归属:林婉');
    chat.switches.autonomy = 'calm';
    expect(prompt()).not.toContain('【幕后行动强制结账】');
  });

  it('sweepExpiredThreads 自动将逾期暗线结算为 missed 并生成系统记忆', () => {
    const snap = createEmptySnapshot();
    snap.threads.push({
      thread_id: 'T1',
      kind: 'world_plot',
      owner_id: null,
      counterparty_ids: [],
      location_region_id: null,
      title: '城东粮仓暗火',
      content: '三天后有人打算焚毁粮仓',
      frozen: false,
      visibility: 'secret',
      status: 'active',
      due_day: 3,
      missed_outcome: '粮仓起火，米价翻倍',
      last_progress_time: '第1天',
    });

    const res = sweepExpiredThreads(snap.threads, 4, '第4天', 'rev_4', 'chat_1', 4);
    expect(res.missedIds).toEqual(['T1']);
    expect(res.threads[0].status).toBe('missed');
    expect(res.memories[0].summary).toContain('[错过] 城东粮仓暗火：粮仓起火，米价翻倍');
  });

  it('正文区分事发地与主角所在地，现场痕迹和传播范围按事发地保存', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(makeNpc('north', '北校区', { kind: 'region' }), makeNpc('lin', '林婉'));
    const out = Stage1OutputSchema.parse({
      player_location: '南校区',
      world_ripples: [
        { title: '巡查', content: '查找失窃试卷', visibility: 'secret', origin_region_id: '北校区',
          spread_scope: '本地', external_sign: '北门多了一张出入登记表' },
        { title: '封路', content: '南门施工' },
        { title: '停课', content: '北楼检修', origin_region_id: 'north', channels: ['林婉', '未建档', 'lin'] },
      ],
    });
    const result = applyStage1Output(snap, out, {
      chatId: 'school', revId: 'r1', floor: 2, storyTime: '第1天', storyDay: 1, storyOrder: 1, stanceEnabled: false,
    });
    expect(result.snapshot.rumors).toMatchObject([
      { origin_region_id: 'north', channels: ['north'], spread_scope: 'local', visibility: 'secret',
        external_sign: '北门多了一张出入登记表', status: 'ripe' },
      { origin_region_id: result.playerRegionId, channels: [result.playerRegionId], spread_scope: 'regional' },
      { origin_region_id: 'north', channels: ['lin'], earliest_reveal_day: 2, status: 'latent' },
    ]);
    expect(snap.rumors).toEqual([]);
  });

  it('错误发源地、失效渠道不让异地消息变成本地即时风声', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(makeNpc('a', '林婉'), makeNpc('b', '周杭', { status: 'unintroduced' }));
    const out = Stage1OutputSchema.parse({
      player_location: '南校区',
      world_ripples: [
        { title: '巡查', content: '操场戒严', origin_region_id: '不存在的校区' },
        { title: '停课', content: '校舍检修', origin_region_id: '林婉' },
        { title: '封路', content: '绕行西门', channels: ['未建档', '周杭'] },
      ],
    });
    const result = applyStage1Output(snap, out, {
      chatId: 'school', revId: 'r1', floor: 2, storyTime: '第1天', storyDay: 1, storyOrder: 1, stanceEnabled: false,
    });
    expect(result.snapshot.rumors).toEqual([]);
    const delta = WorldDeltaSchema.parse({
      rumor_ops: out.world_ripples.map((w) => ({ ...w, op: 'add', core_fact: w.content })),
    });
    const backstage = applyWorldDelta(result.snapshot, delta, {
      chatId: 'school', revId: 'r2', floor: 3, storyTime: '第2天', storyDay: 2, storyOrder: 2, stanceEnabled: false,
    });
    expect(backstage.snapshot.rumors).toEqual([]);
  });

  it('幕后个人听闻只留给知情者，不能通过记忆另发一份不受地域和期限约束的风声', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(makeNpc('lin', '林婉'));
    const delta = WorldDeltaSchema.parse({ memory_appends: [
      { summary: '听说教室临时调换', source_type: 'rumor', owner_ids: ['lin'] },
      { summary: '传言明天撤销巡查', source_type: 'rumor', visibility: 'public' },
    ] });
    const result = applyWorldDelta(snap, delta, {
      chatId: 'school', revId: 'r2', floor: 3, storyTime: '第2天', storyDay: 2, storyOrder: 2, stanceEnabled: false,
    });
    expect(result.memories).toMatchObject([{ owner_ids: ['lin'], kind: 'rumor', visibility: 'secret' }]);
  });

  it('refreshRumors 推进 latent -> ripe -> dead', () => {
    const base = [
      {
        rumor_id: 'r1',
        status: 'latent' as const,
        core_fact: '密约',
        mutated_text: '听说要涨税',
        channels: ['reg_1'],
        earliest_reveal_day: 5,
        ttl_days: 3,
        visibility: 'public' as const,
      },
    ];
    expect(refreshRumors(base, 4)[0].status).toBe('latent');
    expect(refreshRumors(base, 5)[0].status).toBe('ripe');
    expect(refreshRumors(base, 9)[0].status).toBe('dead');
  });

  it('applyWorldDelta 守住防诈尸、锁定字段、冻结 promise、growth 幅度钳制', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(
      makeNpc('npc_dead', '旧友', { status: 'deceased', deceased_at: '第1天' }),
      makeNpc('npc_live', '林薇', { locked_fields: ['doing'] }),
    );
    snap.threads.push({
      thread_id: 'T1',
      kind: 'promise',
      owner_id: 'npc_live',
      counterparty_ids: ['PLAYER'],
      location_region_id: null,
      title: '带玩偶',
      content: '周五带一只蓝色布玩偶去车站',
      frozen: true,
      visibility: 'public',
      status: 'active',
      due_day: null,
      last_progress_time: '第1天',
    });
    snap.metrics.push({
      metric_id: 'm1',
      name: '民心',
      kind: 'growth',
      value: 50,
      trend: 'stable',
      region_id: null,
      faction_id: null,
      visibility: 'public',
      rationale: '',
    });

    const delta = WorldDeltaSchema.parse({
      entity_updates: [
        { name: '旧友', doing: '诈尸复活' },
        { name: '林薇', doing: '试图改写锁定字段', mood_state: '警惕' },
      ],
      thread_ops: [{ op: 'update', thread_id: 'T1', content: '随便带个礼物' }],
      metric_ops: [{ name: '民心', kind: 'growth', delta: 40 }],
      memory_appends: [{ summary: '无来源偷听', source_type: 'witnessed', source_detail: '' }],
    });

    const res = applyWorldDelta(snap, delta, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '第2天',
      storyDay: 2,
      storyOrder: 2,
      stanceEnabled: true,
    });

    expect(res.snapshot.entities[0].state.doing).toBe('抓药');
    expect(res.snapshot.entities[1].state.doing).toBe('抓药');
    expect(res.snapshot.entities[1].state.mood_state).toBe('警惕');
    expect(res.snapshot.threads[0].content).toBe('周五带一只蓝色布玩偶去车站');
    expect(res.snapshot.metrics[0].value).toBe(58); // growth 单轮最大 +8
    expect(res.memories.length).toBe(0); // 无来源 witnessed 被丢弃
    expect(res.notes.some((n) => n.includes('防诈尸拦截'))).toBe(true);
    expect(res.notes.some((n) => n.includes('冻结拦截'))).toBe(true);
  });

  it('rollResistance 根据风险与骰值返回稳定档位', () => {
    expect(rollResistance('a', '潜入', 'high', () => 0.1).outcome).toBe('顺利');
    expect(rollResistance('a', '潜入', 'high', () => 0.95).outcome).toBe('反噬暴露');
  });

  it('立场单轮最多衰减 5 分；恋爱名分缺依据拒改、病娇情欲回落按粘性折算', () => {
    const entities = [
      makeNpc('n1', '沈言'),
      makeNpc('n2', '苏璃', { romance_mode: 'on', romance_temperament: '病娇' }),
    ];
    const relations: RelationEdge[] = [];

    // 立场拉近后直接跳到第 80 天
    applyStanceEvents(
      relations,
      entities,
      [
        { entity_name: '沈言', kind: 'init', init_stage: '交好', evidence: '人设' },
        { entity_name: '沈言', kind: 'shift', direction: '拉近', strength: '大', evidence: '并肩作战' },
      ],
      { revId: 'r1', floor: 1, storyTime: '第1天', storyDay: 1 },
    );
    const s1 = relations.find((r) => r.from_id === 'n1')!;
    expect(s1.stance_value).toBe(84);
    applyStanceEvents(relations, entities, [], {
      revId: 'r2',
      floor: 2,
      storyTime: '第80天',
      storyDay: 80,
    });
    expect(s1.stance_value).toBe(79);

    // 恋爱：病娇敏感度 1.6、粘性 0.2；名分缺依据拒绝
    applyRomanceEvents(
      relations,
      entities,
      [
        {
          entity_name: '苏璃',
          axis: 'init',
          type: 'init',
          init_affection_stage: '倾心',
          init_desire_stage: '饥渴',
          evidence: '人设',
        },
        { entity_name: '苏璃', axis: 'title', type: '确认关系', evidence: '' },
        { entity_name: '苏璃', axis: 'desire', type: '性行为', strength: '大', evidence: '正文' },
      ],
      { revId: 'r3', floor: 3, storyTime: '第1天', storyDay: 1 },
    );
    const s2 = relations.find((r) => r.from_id === 'n2')!;
    expect(s2.formal_title).toBeUndefined();
    // 饥渴下界 76 - (35 * 0.2 = 7) = 69
    expect(s2.desire_value).toBe(69);
  });

  it('LLM 边界契约宽容解析：due_day 文本、null 字段、中文枚举、数字字符串与单条脏项', () => {
    const s1 = Stage1OutputSchema.parse({
      story_time: '第3天 傍晚',
      time_span_hours: '2',
      player_location: null,
      presence_map: [
        { name: '林薇', mode: '在场' },
        '坏数据应跳过',
      ],
      new_promises: [
        {
          owner_name: '林薇',
          title: '送药',
          content: '明天上午把金创药送到茶馆',
          due_day: '明天',
        },
        {
          owner_name: '沈言',
          title: '赴约',
          content: '第5天去码头',
          due_day: '第5天',
        },
      ],
      memory_events: [
        {
          owner_names: '林薇',
          entity_names: ['林薇', null],
          summary: '在医馆聊起旧伤',
          source_type: '亲历',
          source_detail: '现场',
          salience: '重要',
        },
      ],
      world_ripples: [
        {
          title: '查税',
          content: '城门盘查变严',
          visibility: '公开',
          channels: '青石镇',
        },
      ],
    });

    expect(s1.time_span_hours).toBe(2);
    expect(s1.player_location).toBe('');
    expect(s1.presence_map).toEqual([{ name: '林薇', mode: 'on_scene' }]);
    expect(s1.new_promises[0].due_day).toBeNull();
    expect(s1.new_promises[0].due_label).toBe('明天');
    expect(s1.new_promises[1].due_day).toBe(5);
    expect(s1.memory_events[0].owner_names).toEqual(['林薇']);
    expect(s1.memory_events[0].source_type).toBe('witnessed');
    expect(s1.memory_events[0].salience).toBe('high');
    expect(s1.world_ripples[0].visibility).toBe('public');
    expect(s1.world_ripples[0].channels).toEqual(['青石镇']);

    const delta = WorldDeltaSchema.parse({
      narrative_note: null,
      focal_highlights: '一条焦点',
      thread_ops: [{ op: '新增', kind: '暗线', title: '查账', content: '查旧账', due_day: '三天后' }],
      metric_ops: [{ name: '城防压力', kind: '压力', delta: '5', trend: '上升', visibility: '保密' }],
      memory_appends: [{ summary: '听到风声', source_type: '传闻', salience: 'medium' }],
    });

    expect(delta.narrative_note).toBe('');
    expect(delta.focal_highlights).toEqual(['一条焦点']);
    expect(delta.thread_ops[0].op).toBe('add');
    expect(delta.thread_ops[0].kind).toBe('personal_plot');
    expect(delta.thread_ops[0].due_day).toBeNull();
    expect(delta.thread_ops[0].due_label).toBe('三天后');
    expect(delta.metric_ops[0].delta).toBe(5);
    expect(delta.metric_ops[0].trend).toBe('rising');
    expect(delta.metric_ops[0].visibility).toBe('secret');
    expect(delta.memory_appends[0].source_type).toBe('rumor');
    expect(delta.memory_appends[0].salience).toBe('normal');
  });

  it('西式译名地区按 / 切分不截断 ·；拒绝空名 metric 与空 ID disclosure；op=create 别名生效', () => {
    const snap = createEmptySnapshot();
    const s1 = Stage1OutputSchema.parse({
      story_time: '2018-09-03 08:23',
      player_location: '罗伯特·E·李公立高中 / 二楼走廊',
      presence_map: [],
      new_entities: [{ name: '玛丽亚·布伦南', kind: 'npc', identity_anchor: '九年级学生' }],
    });

    const applied1 = applyStage1Output(snap, s1, {
      chatId: 'c1',
      revId: 'r1',
      floor: 2,
      storyTime: '2018-09-03 08:23',
      storyDay: 17777,
      storyOrder: 1,
      stanceEnabled: true,
    });
    const region = applied1.snapshot.entities.find((e) => e.kind === 'region');
    expect(region?.name).toBe('罗伯特·E·李公立高中');
    expect(region?.state.location_detail).toBe('罗伯特·E·李公立高中 / 二楼走廊');

    const delta = WorldDeltaSchema.parse({
      narrative_note: '测试脏数据守卫',
      metric_ops: [
        { name: '', kind: 'pressure', value: 55 },
        { name: '校园紧张度', kind: 'pressure', value: 55 },
      ],
      disclosure_ops: [
        { subject_id: '', relation: '实为', object_id: 'npc_x' },
        { subject_id: 'npc_a', relation: '实为', object_id: '' },
      ],
      thread_ops: [
        { op: 'create', owner_id: '玛丽亚·布伦南', title: '遗落的笔记本', content: '线索' },
      ],
      rumor_ops: [
        { op: 'add', core_fact: '走廊风声', channels: ['罗伯特·E·李公立高中'] },
      ],
    });
    const applied2 = applyWorldDelta(applied1.snapshot, delta, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '2018-09-03 08:23',
      storyDay: 17777,
      storyOrder: 2,
      stanceEnabled: true,
    });
    expect(applied2.snapshot.metrics).toHaveLength(1);
    expect(applied2.snapshot.metrics[0].name).toBe('校园紧张度');
    expect(applied2.snapshot.disclosure_edges).toHaveLength(0);
    const maria = applied2.snapshot.entities.find((e) => e.name === '玛丽亚·布伦南')!;
    expect(applied2.snapshot.threads[0].owner_id).toBe(maria.entity_id);
    expect(applied2.snapshot.rumors[0].channels).toEqual([region!.entity_id]);

    // 按 metric_id 更新且未带 name 时保留原名
    const deltaUpdate = WorldDeltaSchema.parse({
      narrative_note: '更新指标',
      metric_ops: [{ metric_id: applied2.snapshot.metrics[0].metric_id, name: '', delta: 5 }],
    });
    const applied3 = applyWorldDelta(applied2.snapshot, deltaUpdate, {
      chatId: 'c1',
      revId: 'r3',
      floor: 3,
      storyTime: '2018-09-03 09:00',
      storyDay: 17777,
      storyOrder: 3,
      stanceEnabled: true,
    });
    expect(applied3.snapshot.metrics[0].name).toBe('校园紧张度');
    expect(applied3.snapshot.metrics[0].value).toBe(60);
  });

  it('applyStanceEvents 对无 init_stage 的 init 落值且不创建空关系边', () => {
    const entities = [makeNpc('n_maria', '玛丽亚·布伦南'), makeNpc('n_empty', '路人甲')];
    const relations: RelationEdge[] = [];

    applyStanceEvents(
      relations,
      entities,
      [
        {
          entity_name: '玛丽亚·布伦南',
          kind: 'init',
          direction: '拉近',
          strength: '微',
          evidence: '轻轻道了谢',
        },
        {
          entity_name: '路人甲',
          kind: 'init',
          evidence: '仅出现',
        },
      ],
      { revId: 'r1', floor: 2, storyTime: '2018-09-03 08:23', storyDay: 17777 },
    );

    const mariaEdge = relations.find((r) => r.from_id === 'n_maria');
    expect(mariaEdge?.stance_value).toBe(44); // 路人中点 42 + 微(2)
    expect(mariaEdge?.stance_stage).toBe('路人');
    expect(mariaEdge?.history_points).toHaveLength(1);
    expect(relations.find((r) => r.from_id === 'n_empty')).toBeUndefined();
  });

  it('冷启动传闻锚定，未上报心事则保留，角色死亡清暗线，未建档的负责人不作激活词', () => {
    expect(Stage1OutputSchema.parse({ time_span_hours: '约2小时' }).time_span_hours).toBeUndefined();
    expect(Stage1OutputSchema.parse({ on_scene_updates: [{ name: '无', doing: '未在正文显露' }] })
      .on_scene_updates[0].doing).toBe('未在正文显露');

    // 2. 冷启动初始传闻按 2018-09-03 (17777) 锚定，不会在第一轮 refreshRumors 被误杀为 dead
    const merged = mergeBootstrapOutputs([
      {
        world_baseline_fragment: '2018 德州高中',
        initial_story_time: '2018-09-03 07:30',
        player_location: '罗伯特·E·李高中 / 二楼教室',
        regions: [{ name: '罗伯特·E·李高中', aliases: [], identity_anchor: '公立高中', visibility: 'public' }],
        factions: [
          {
            name: '逆者拉拉队',
            aliases: [],
            identity_anchor: '校园社团',
            leader_name: '队长（未具名）',
            visibility: 'public',
          },
        ],
        npcs: [
          {
            name: '伊妮德',
            aliases: [],
            identity_anchor: '10年级转校生',
            inner_burden: '迟迟无法狼化，怕被家族抛弃',
            appeared_in_opening: true,
          },
        ],
        initial_relations: [],
        initial_threads: [
          {
            kind: 'personal_plot',
            owner_name: '伊妮德',
            title: '八卦风暴',
            content: '收集开学周八卦',
            visibility: 'secret',
          },
        ],
        initial_metrics: [],
        initial_rumors: [
          {
            core_fact: '旧泳池墙洞传闻',
            mutated_text: '听说旧泳池储物柜后面有个洞',
            channels: ['罗伯特·E·李高中'],
            visibility: 'public',
          },
        ],
      },
    ]);
    expect(merged.storyDay).toBe(17777);
    expect(merged.snapshot.rumors[0].earliest_reveal_day).toBe(17777);
    const refreshed = refreshRumors(merged.snapshot.rumors, 17777);
    expect(refreshed[0].status).toBe('ripe');

    // 兼容历史脏数据（earliest_reveal_day=0 在 ISO 日期体系下不被瞬间杀成 dead）
    const legacyRefreshed = refreshRumors(
      [{ ...merged.snapshot.rumors[0], earliest_reveal_day: 0, created_day: null }],
      17777,
    );
    expect(legacyRefreshed[0].status).toBe('ripe');

    // 未上报的字段保留，死亡结算清理暗线并保留承诺。
    const snapWithPromise = structuredClone(merged.snapshot);
    const enid = snapWithPromise.entities.find((e) => e.name === '伊妮德')!;
    snapWithPromise.threads.push({
      thread_id: 'T_keep',
      kind: 'promise',
      owner_id: enid.entity_id,
      counterparty_ids: ['PLAYER'],
      location_region_id: null,
      title: '还笔记本',
      content: '周五归还笔记本',
      frozen: true,
      visibility: 'public',
      status: 'active',
      due_day: null,
      last_progress_time: '2018-09-03 07:30',
    });
    const s1Guard = applyStage1Output(
      snapWithPromise,
      Stage1OutputSchema.parse({
        story_time: '2018-09-03 09:18',
        player_location: '罗伯特·E·李高中',
        presence_map: [{ name: '伊妮德', mode: 'on_scene' }],
        on_scene_updates: [{ name: '伊妮德', doing: '说话' }],
      }),
      {
        chatId: 'c_test',
        revId: 'r2',
        floor: 2,
        storyTime: '2018-09-03 09:18',
        storyDay: 17777,
        storyOrder: 1,
        stanceEnabled: true,
      },
    );
    expect(s1Guard.snapshot.entities.find((e) => e.name === '伊妮德')?.state.inner_burden).toBe(
      '迟迟无法狼化，怕被家族抛弃',
    );

    // 确认死亡后：中止 personal_plot，保留 promise，写入 milestone 死亡记忆
    const s1Dead = applyStage1Output(
      s1Guard.snapshot,
      Stage1OutputSchema.parse({
        story_time: '2018-09-04 10:00',
        player_location: '罗伯特·E·李高中',
        deceased_reports: [{ name: '伊妮德', deceased_at: '2018-09-04', reason: '遭遇意外' }],
      }),
      {
        chatId: 'c_test',
        revId: 'r3',
        floor: 4,
        storyTime: '2018-09-04 10:00',
        storyDay: 17778,
        storyOrder: 2,
        stanceEnabled: true,
      },
    );
    expect(s1Dead.snapshot.threads.find((t) => t.title === '八卦风暴')?.status).toBe('cancelled');
    expect(s1Dead.snapshot.threads.find((t) => t.thread_id === 'T_keep')?.status).toBe('active');
    expect(s1Dead.memories.some((m) => m.salience === 'milestone' && m.summary.includes('伊妮德'))).toBe(
      true,
    );

    // 4. 绿灯关键词过滤占位负责人名「队长（未具名）」
    const wbEntries = projectWorldbookEntries({
      rev_id: 'r2',
      chat_id: 'c_test',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '2018-09-03 09:18',
      story_day: 17777,
      story_order: 1,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 1,
      snapshot: s1Guard.snapshot,
    });
    const cheerEntry = wbEntries.find((e) => e.comment.includes('逆者拉拉队'))!;
    expect(cheerEntry.keys).not.toContain('队长（未具名）');
  });
});

describe('可选模块的生效条件', () => {
  it('按存档默认值解析，关闭自动晋升后仍结算已有恋爱线', () => {
    const snap = createEmptySnapshot();
    expect(resolveModulePolicy({}, snap)).toMatchObject({
      stanceEnabled: true, physiologyEnabled: false, skillsEnabled: false, factionTurnEnabled: false,
      romanceAuto: true, romanceEnabled: true,
    });
    const chat = createDefaultChatMeta('c', 'c', {
      stance: false, physiology: true, skills: true, romance_auto: false,
    });
    const npc = makeNpc('n', '阿宁', { romance_mode: 'on', status: 'unintroduced' });
    snap.entities.push(npc);
    expect(resolveModulePolicy(chat.switches, snap)).toMatchObject({
      stanceEnabled: false, physiologyEnabled: true, skillsEnabled: true, romanceAuto: false, romanceEnabled: false,
    });
    npc.status = 'active';
    expect(resolveModulePolicy(chat.switches, snap)).toMatchObject({ romanceAuto: false, romanceEnabled: true });
    expect(isPluginEnabled('romance', chat, snap, null)).toBe(true);
    npc.romance_mode = 'blocked';
    expect(resolveModulePolicy(chat.switches, snap).romanceEnabled).toBe(false);
  });

  it('组织授权不受回合冷却影响，只有活跃组织可按日程或高压提前行动', () => {
    const snap = createEmptySnapshot();
    const group = makeNpc('g', '药堂', { kind: 'faction', sim_tier: 'background' });
    snap.entities.push(group);
    const policy = (storyDay: number | null) => resolveModulePolicy({ faction_turn: true }, snap, { storyDay });
    expect(policy(4)).toMatchObject({ factionDelegationEnabled: true, factionTurnEnabled: false });
    group.sim_tier = 'peripheral';
    expect(policy(null).factionTurnEnabled).toBe(true);
    snap.last_faction_turn_day = 4;
    expect(policy(5).factionTurnEnabled).toBe(false);
    expect(policy(7).factionTurnEnabled).toBe(true);
    snap.metrics.push(WorldMetricSchema.parse({ metric_id: 'm', name: '缺药', kind: 'pressure', value: 75 }));
    expect(policy(4)).toMatchObject({ factionDelegationEnabled: true, factionTurnEnabled: false });
    expect(policy(5).factionTurnEnabled).toBe(true);
    expect(resolveModulePolicy({ faction_turn: true }, snap, { storyDay: 5, factionTurnActive: false })
      .factionTurnEnabled).toBe(false);
    expect(resolveModulePolicy({ faction_turn: false }, snap, { storyDay: 7 })).toMatchObject({
      factionDelegationEnabled: false, factionTurnEnabled: false,
    });
  });
});

describe('知情范围与转述', () => {
  const ctx = { chatId: 'c', revId: 'r2', storyDay: 2, storyTime: '第2天', storyOrder: 2 };
  const source = MemoryRecordSchema.parse({
    chat_id: 'c', memory_id: 'm', created_rev_id: 'r1', created_at: 1, content_hash: 'h',
    owner_ids: ['a'], source_type: 'witnessed', summary: '药堂明日开门。', key_dialogue: '明早见。',
  });

  it('合档后更正只替换收到消息者的版本，保留其他证人和原分支', () => {
    const old = { ...source, owner_ids: ['old', 'b'] };
    const correction = { ...source, memory_id: 'new', created_rev_id: 'r2', summary: '药堂后日开门。' };
    const { toUpsert } = reconcileIncomingMemories([old], [
      { record: correction, supersedesId: 'm' },
      { record: { ...correction, memory_id: 'duplicate' } },
    ], 'r2', new Set(['r1']), [makeNpc('a', '阿宁', { merged_from_ids: ['old'] })]);
    expect(toUpsert).toHaveLength(3);
    expect(toUpsert).toContainEqual(correction);
    expect(toUpsert).toContainEqual(expect.objectContaining({
      owner_ids: ['b'], origin_memory_id: 'm', summary: old.summary, created_rev_id: 'r2',
    }));
    expect(toUpsert.find(m => m.memory_id === 'm')?.invalidated_rev_ids).toEqual(['r2']);
    expect(old.invalidated_rev_ids).toEqual([]);
  });

  it('同轮走样后再如实转述，主角只收到走样版本与完整路径', () => {
    const actors = [makeNpc('a', '阿宁'), makeNpc('b', '小白')];
    const { mutatedOrAdded } = applyKnowledgePropagations([source], [], actors, [
      { memory_id: 'm', from_name: '阿宁', to_name: '小白', medium: '口头', is_public: true, distorted_summary: '药堂关门了。' },
      { memory_id: 'm', from_name: '小白', to_name: ' lin ', medium: '信件' },
    ], { ...ctx, playerName: 'Lin', allowedSceneIds: new Set(['a', 'b', 'PLAYER']) });
    expect(mutatedOrAdded).toMatchObject([
      { kind: 'rumor', owner_ids: ['b'], is_fallible: true },
      { owner_ids: ['PLAYER'], summary: '药堂关门了。', origin_memory_id: 'm', is_fallible: true,
        propagation_path: [
          { from_id: 'a', to_id: 'b', distorted: true },
          { from_id: 'b', to_id: 'PLAYER', distorted: false },
        ] },
    ]);
    expect(mutatedOrAdded[1].key_dialogue).toBeUndefined();
    expect(source.propagation_path).toEqual([]);
  });

  it('幕后新建的异地关系要到下一轮才能用来传信', () => {
    const base = createEmptySnapshot();
    base.entities = [makeNpc('a', '阿宁'), makeNpc('b', '小白')];
    base.entities[1].state.location_detail = '码头';
    const op = { from_name: '阿宁', to_name: '小白' };
    const props = [{ ...op, memory_id: 'm', medium: '信件' }];
    const result = applyWorldDelta(base, WorldDeltaSchema.parse({
      social_relation_ops: [{ ...op, relation_type: '同门' }], knowledge_propagations: props,
    }), { ...ctx, floor: 2, stanceEnabled: true, existingMemories: [source], allowedOffscreenIds: new Set(['a', 'b']) });
    expect(result.snapshot.relations).toMatchObject([{ from_id: 'a', to_id: 'b' }]);
    expect(result.memories).toEqual([]);
    const next = applyKnowledgePropagations([source], [], result.snapshot.entities, props, {
      ...ctx, revId: 'r3', storyOrder: 3, priorRelations: result.snapshot.relations, enforceRemoteRelationGate: true,
    });
    expect(next.mutatedOrAdded).toMatchObject([{
      owner_ids: ['b'], visibility: 'secret', summary: source.summary, key_dialogue: source.key_dialogue,
    }]);
  });
});

describe('实体身份与合档', () => {
  it('揭名保留旧称、移除与正名重复的别名，同步负责人且不允许改成主角名', () => {
    const snap = createEmptySnapshot();
    const npc = makeNpc('n', '药童', { name_provisional: true, aliases: ['阿宁', '林宁'] });
    const group = makeNpc('g', '药堂', { kind: 'faction', leader_name: '药童' });
    snap.entities.push(npc, group);
    applyEntityRenames(snap, [
      { from_name: '药童', to_name: '林宁' },
      { from_name: '阿宁', to_name: '小乔' },
    ], { playerName: '小乔', playerRegionId: null });
    expect(npc).toMatchObject({ name: '林宁', aliases: ['阿宁', '药童'], name_provisional: false });
    expect(group.leader_name).toBe('林宁');
  });

  it('合档唤醒预载人物，保留多级旧编号与最新进度，合并同向关系且移除自指', () => {
    const snap = createEmptySnapshot();
    const src = makeNpc('old', '药童', { aliases: ['阿宁', '玩家'], merged_from_ids: ['first'] });
    const dst = makeNpc('n', '林宁', { aliases: ['阿宁'], status: 'unintroduced', name_provisional: true });
    dst.state.doing = '留守药堂';
    const group = makeNpc('g', '药堂', { kind: 'faction', leader_name: '阿宁' });
    snap.entities.push(src, dst, group);
    snap.relations = [
      { from_id: 'n', to_id: 'g', summary: '旧职', last_interaction_day: 1, tags: ['师门'] },
      { from_id: 'old', to_id: 'g', summary: '新职', last_interaction_day: 3, tags: ['师门', '掌柜'] },
      { from_id: 'g', to_id: 'old', mandate: '代为收账' },
      { from_id: 'n', to_id: 'old' },
    ].map(edge => RelationEdgeSchema.parse(edge));
    mergeEntityIdentity(snap, src, dst);
    expect(src.status).toBe('archived');
    expect(dst).toMatchObject({
      aliases: ['阿宁', '药童'], merged_from_ids: ['old', 'first'], status: 'active',
      name_provisional: false, state: { doing: '抓药' },
    });
    expect(group.leader_name).toBe('林宁');
    expect(snap.relations).toMatchObject([
      { from_id: 'n', to_id: 'g', summary: '新职', tags: ['师门', '掌柜'] },
      { from_id: 'g', to_id: 'n', mandate: '代为收账' },
    ]);
  });

  it('留痕按完整条目去重和淘汰，尊重性格锁', () => {
    const npc = makeNpc('n', '阿宁', { scars: ['甲', '乙', '丙'] });
    expect(appendEntityScar(npc, ' 乙 ')).toBe(false);
    expect(appendEntityScar(npc, '失火后，每晚都会再查一次炉门。')).toBe(true);
    npc.locked_fields.push('personality');
    expect(appendEntityScar(npc, '丁')).toBe(false);
    expect(npc.scars).toEqual(['乙', '丙', '失火后，每晚都会再查一次炉门。']);
  });
});

describe('手动改名与合档', () => {
  it('改名同步所有名称引用并去重，保留改名前的快照', () => {
    const head = RevisionSchema.parse({
      rev_id: 'r', chat_id: 'c', floor: 1, created_at: 1,
      snapshot: {
        entities: [
          makeNpc('N1', '阿宁'),
          makeNpc('F1', '药堂', { kind: 'faction', leader_name: '阿宁' }),
          makeNpc('R1', '南街', { kind: 'region', controller: '阿宁' }),
        ],
        items: [{ item_id: 'I1', name: '钥匙', owner: '阿宁' }],
        clues: [{ clue_id: 'C1', title: '药方', question: '谁开的？',
          related_names: ['阿宁', '林宁'], knowers: ['阿宁'], misinformed: ['阿宁'] }],
        rumors: [{ rumor_id: 'U1', core_fact: '开诊', mutated_text: '义诊', channels: ['阿宁'], earliest_reveal_day: 1 }],
      },
    });
    const before = structuredClone(head);
    const { snapshot } = applyManualEntityPatch(head, 'N1', { name: ' 林宁 ' });
    expect(snapshot).toMatchObject({
      entities: [{ name: '林宁' }, { leader_name: '林宁' }, { controller: '林宁' }],
      items: [{ owner: '林宁' }],
      clues: [{ related_names: ['林宁'], knowers: ['林宁'], misinformed: ['林宁'] }],
      rumors: [{ channels: ['林宁'] }],
    });
    expect(head).toEqual(before);
  });

  const history = { last_intercourse_day: 2, last_checked_day: 10 };
  const pregnancy = { conception_day: 0, last_checked_day: 5 };
  const lactation = { lactation_month: 0, last_checked_day: 6 };
  it.each([
    [pregnancy, history, pregnancy],
    [lactation, history, lactation],
    [history, pregnancy, pregnancy],
    [lactation, pregnancy, lactation],
    [pregnancy, lactation, lactation],
    [history, { ...history, last_checked_day: 3 }, history],
  ])('合档优先保留孕哺状态，同等条件按最近检查日选择 %#', (src, dst, expected) => {
    const head = RevisionSchema.parse({
      rev_id: 'r', chat_id: 'c', floor: 1, created_at: 1,
      snapshot: { entities: [
        { ...makeNpc('N1', '阿宁'), physiology: src },
        { ...makeNpc('N2', '林宁'), physiology: dst },
      ] },
    });
    const merged = applyManualEntityMerge(head, 'N1', 'N2');
    expect(merged?.snapshot.entities[0].physiology).toMatchObject(expected);
  });
});
