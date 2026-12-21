import { describe, expect, it } from 'vitest';
import {
  applyWorldDelta,
  refreshRumors,
  rollResistance,
  sweepExpiredThreads,
} from '@/rules/world-rules';
import { applyRomanceEvents, applyStanceEvents } from '@/rules/relation-rules';
import {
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
});
