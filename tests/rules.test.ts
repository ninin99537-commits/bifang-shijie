import { describe, expect, it } from 'vitest';
import {
  applyStage1Output,
  applyWorldDelta,
  refreshRumors,
  rollResistance,
  sweepExpiredThreads,
} from '@/rules/world-rules';
import { applyRomanceEvents, applyStanceEvents } from '@/rules/relation-rules';
import {
  Stage1OutputSchema,
  WorldDeltaSchema,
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
      core_changed_at_time: '第1天',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
    ...overrides,
  };
}

describe('确定性规则引擎', () => {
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
      stagnant_rounds: 0,
    });

    const res = sweepExpiredThreads(snap.threads, 4, '第4天', 'rev_4', 'chat_1', 4);
    expect(res.missedIds).toEqual(['T1']);
    expect(res.threads[0].status).toBe('missed');
    expect(res.threads[0].resolved_mode).toBe('auto_missed');
    expect(res.memories[0].summary).toContain('[错过] 城东粮仓暗火：粮仓起火，米价翻倍');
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
      stagnant_rounds: 0,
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

  it('立场衰减止步于「路人」；恋爱名分缺依据拒改、病娇情欲回落按粘性折算', () => {
    const entities = [
      makeNpc('n1', '沈言'),
      makeNpc('n2', '苏璃', { romance_enabled: true, romance_temperament: '病娇' }),
    ];
    const relations: RelationEdge[] = [];

    // 立场拉近 + 25 天后衰减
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
    expect(s1.stance_value).toBe(34); // 不跌破路人地板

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
      time_span_hours: '约2小时',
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
          source_quote: null,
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
});
