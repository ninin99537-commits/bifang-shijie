import { describe, expect, it } from 'vitest';
import {
  EntityRecordSchema, RelationEdgeSchema, Stage1OutputSchema, WorldDeltaSchema, createEmptySnapshot, createDefaultChatMeta,
} from '@/storage/schema';
import { applyStage1Output, applyWorldDelta, resolveConflict } from '@/rules/world-rules';
import { factionRepresentatives } from '@/rules/social-contact';
import { buildStage1Messages, buildStage2Tools, buildStage2Turn0Messages } from '@/engine/prompts';

const ctx = {
  chatId: 'demo', revId: 'r2', floor: 2, storyOrder: 2, storyTime: '第2天 12:00', storyDay: 2,
  stanceEnabled: false, focusNpcIds: new Set(['a']), allowedOffscreenIds: new Set(['a']), rhythmSteps: 1,
};
function scene() {
  const snap = createEmptySnapshot();
  snap.entities = ['甲', '乙'].map((name, i) => EntityRecordSchema.parse({
    name, entity_id: i ? 'b' : 'a', kind: 'npc', state: {
      current_goal: '争取晚班工时', resources: '排班申请表', core_stagnant_rounds: 4,
    },
  }));
  return snap;
}

describe('组织授权与非对称互动', () => {
  const scope = { ...ctx, factionTurnEnabled: true, allowedOffscreenIds: new Set(['a', 'b']) };
  function guild() {
    const snap = scene();
    snap.entities.push(EntityRecordSchema.parse({ entity_id: 'f', kind: 'faction', name: '船行',
      leader_name: '甲', faction_goal: '稳定航线', leverage: '两艘船' }));
    return snap;
  }
  function delegate(snap: ReturnType<typeof scene>, action: string) {
    return applyStage1Output(snap, Stage1OutputSchema.parse({
      social_relation_ops: [{ from_name: '船行', to_name: '乙', relation_type: '负责人',
        delegation: { action, evidence: '本次调船由乙负责' } }],
    }), scope).snapshot;
  }
  function decide(actor_id: string, evidence = '抽调一艘船，损失本日运费') {
    return WorldDeltaSchema.parse({
      faction_decisions: [{ faction_id: 'f', actor_id, evidence }],
      entity_updates: [{ entity_id: 'f', leverage: '一艘船' }],
      thread_ops: [{ op: 'add', owner_id: 'f', title: '调船', content: '派一艘船救援', kind: 'world_plot' }],
      metric_ops: [{ faction_id: 'f', name: '运输压力', value: 50 }],
      social_relation_ops: [{ from_name: '船行', to_name: '乙', trust_delta: 8 }],
    });
  }
  it('待登场负责人可授权组织推进，不能借授权更新其个人档案', () => {
    const snap = guild();
    snap.entities[0].status = 'unintroduced';
    const away = { ...scope, allowedOffscreenIds: new Set(['b']), focusNpcIds: new Set(['b']) };
    expect([...factionRepresentatives(snap, snap.entities[2], away).keys()]).toEqual(['a']);
    const first = applyWorldDelta(snap, decide('a'), away).snapshot;
    expect(first.entities[2].leverage).toBe('一艘船');
    expect(first.threads[0].owner_id).toBe('f');
    const updated = applyWorldDelta(first, WorldDeltaSchema.parse({
      faction_decisions: [{ faction_id: 'f', actor_id: 'a', evidence: '负责人批准调船' }],
      thread_ops: [{ op: 'update', thread_id: first.threads[0].thread_id, content: '救援船已出港' }],
      entity_updates: [{ entity_id: 'a', doing: '亲自登船' }],
    }), away).snapshot;
    expect(updated.threads[0].content).toBe('救援船已出港');
    expect(updated.entities[0]).toEqual(snap.entities[0]);
  });

  it('没有具名负责人和受托人时可用组织编号集体决策，权限名单与结算一致', () => {
    const snap = guild();
    delete snap.entities[2].leader_name;
    const reps = factionRepresentatives(snap, snap.entities[2], scope);
    expect([...reps]).toEqual([['f', { name: '船行高层', mandate: '组织集体决策' }]]);
    const chat = createDefaultChatMeta('demo');
    chat.switches.faction_turn = true;
    const prompt = buildStage2Turn0Messages({
      chat, snapshot: snap, storyDay: 2, storyTime: ctx.storyTime, storyOrder: 2, timeSpanHours: 2,
      focusNpcIds: ['b'], hotMemories: [],
    }).map(m => m.content).join('\n');
    expect(prompt).toContain('船行高层(id=f)：组织集体决策');
    expect(prompt).toContain('集体决策的 actor_id 填组织自身编号');
    expect(applyWorldDelta(snap, decide('f'), scope).snapshot.threads[0].owner_id).toBe('f');
    expect(applyWorldDelta(snap, decide('b'), scope).snapshot.threads).toHaveLength(0);
    expect(applyWorldDelta(snap, decide('f', ' '), scope).snapshot.threads).toHaveLength(0);
    expect(applyWorldDelta(delegate(snap, 'grant'), decide('f'), scope).snapshot.threads).toHaveLength(0);
  });

  it('在场、已故、归档的具名负责人不能授权，也不能改用组织编号或普通成员绕过', () => {
    const restricted = { ...scope, allowedOffscreenIds: new Set(['b']) };
    for (const status of ['active', 'deceased', 'archived'] as const) {
      const snap = guild();
      snap.entities[0].status = status;
      expect(factionRepresentatives(snap, snap.entities[2], restricted).size).toBe(0);
      for (const actor of ['a', 'b', 'f']) {
        expect(applyWorldDelta(snap, decide(actor), restricted).snapshot.threads).toHaveLength(0);
      }
    }
  });

  it('同轮不能自己提拔自己；有授权才可调船，撤销、缺证据、在场或关闭后均拒绝', () => {
    const refused = (snap: ReturnType<typeof scene>, actor: string, context = scope, evidence?: string) => {
      const after = applyWorldDelta(snap, decide(actor, evidence), context).snapshot;
      expect(after.entities[2].leverage).toBe('两艘船');
      expect(after.threads).toHaveLength(0);
      expect(after.metrics).toHaveLength(0);
      expect(after.relations[0]?.trust_value).toBeUndefined();
    };
    const snap = guild();
    const granted = delegate(snap, 'grant');
    expect(granted.relations[0].mandate).toContain('调船');
    for (const [before, actor] of [[snap,'a'], [granted,'b']] as const) {
      const after = applyWorldDelta(before, decide(actor), scope).snapshot;
      expect(after.entities[2].leverage).toBe('一艘船');
      expect(after.threads[0].owner_id).toBe('f');
      expect(after.metrics[0].faction_id).toBe('f');
      expect(after.relations).toMatchObject([{ from_id: 'f', to_id: 'b', trust_value: 58 }]);
    }
    refused(snap, 'b');
    refused(granted, 'b', { ...scope, factionTurnEnabled: false });
    refused(snap, 'a', { ...scope, allowedOffscreenIds: new Set(['b']) });
    refused(snap, 'a', scope, ' ');
    refused(delegate(granted, 'revoke'), 'b');
    const forged = decide('b');
    forged.entity_updates[0].leader_name = '乙';
    expect(applyWorldDelta(snap, forged, scope).snapshot.entities[2].leader_name).toBe('甲');
  });
  it('关系很多时仍给出当前可代表组织的离场人编号和委托原话，回到现场或冷却后撤下', () => {
    const snap = delegate(guild(), 'grant');
    const chat = createDefaultChatMeta('demo');
    chat.switches.faction_turn = true;
    const others = Array.from({ length: 18 }, (_, i) => 'npc_' + i);
    for (const id of others) {
      snap.entities.push(EntityRecordSchema.parse({ entity_id: id, name: id, kind: 'npc' }));
      snap.relations.unshift(RelationEdgeSchema.parse({ from_id: 'a', to_id: id, summary: '同船' }));
    }
    const prompt = (offscreenNpcIds: string[]) => JSON.stringify(buildStage2Turn0Messages({
      chat, snapshot: snap, storyDay: 2, storyTime: ctx.storyTime, storyOrder: 2, timeSpanHours: 2,
      focusNpcIds: ['a'], peripheralNpcIds: offscreenNpcIds.filter(id => id !== 'a'), offscreenNpcIds, hotMemories: [],
    }));
    const actors = ['a', ...others];
    expect(prompt([...actors, 'b'])).toContain('乙(id=b)：本次调船由乙负责');
    expect(prompt(actors)).not.toContain('本次调船由乙负责');
    snap.last_faction_turn_day = 2;
    expect(prompt([...actors, 'b'])).not.toContain('本次调船由乙负责');
  });
  it('关闭时不下发授权、组织风评和决策工具，开启时提供范围，个人利益冲突按方向各自结算', () => {
    const snap = delegate(guild(), 'grant');
    const chat = createDefaultChatMeta('demo');
    for (const enabled of [false, true]) {
      chat.switches.faction_turn = enabled;
      const messages = buildStage2Turn0Messages({ chat, snapshot: snap, storyDay: 2, storyTime: ctx.storyTime,
        storyOrder: 2, timeSpanHours: 2, focusNpcIds: ['a','b'], hotMemories: [] });
      expect(JSON.stringify(messages).includes('本次调船由乙负责')).toBe(enabled);
      expect(JSON.stringify(buildStage2Tools({ factionTurnEnabled: enabled })).includes('faction_decisions')).toBe(enabled);
      const input = buildStage1Messages({ chat, baseSnapshot: snap, previousStoryTime: '', previousStoryDay: 1, userInput: '', latestReply: '' });
      expect(JSON.stringify(input).includes('delegation')).toBe(enabled);
    }
    const verdict = resolveConflict(snap, { initiator_id: 'a', target_id: 'b', stakes: '争用最后一班工时' }, () => 0.99);
    expect(verdict.ok).toBe(true);
    const after = applyWorldDelta(snap, WorldDeltaSchema.parse({
      social_relation_ops: [{ from_name: '乙', to_name: '甲', trust_delta: -8 }, { from_name: '甲', to_name: '乙', trust_delta: 2 }],
      entity_updates: [{ name: '乙', resources: '失去加班机会', next_intent: '申请次日换班',
        goal_outcome: { result: 'setback', target: 'current_goal', change: 'resources', evidence: '错过末班名额' } }],
    }), scope).snapshot;
    expect(after.relations.find(r => r.from_id === 'b')?.trust_value).toBe(42);
    expect(after.relations.find(r => r.from_id === 'a')?.trust_value).toBe(52);
    expect(after.entities[1].state.core_stagnant_rounds).toBe(0);
    expect(after.entities[0].state.core_stagnant_rounds).toBe(5);
  });
});
describe('以本轮有依据的结果结算目标', () => {
  const outcome = { target: 'current_goal', result: 'advanced', change: 'resources', evidence: '主管批了六小时' };
  function backstage(update: object, snap = scene()) {
    const delta = WorldDeltaSchema.parse({ entity_updates: [{ entity_id: 'a', ...update }] });
    return applyWorldDelta(snap, delta, ctx).snapshot.entities[0].state;
  }
  it('换说法、落空、仍在等审批都不算取得工时，受挫有实际损失才结账', () => {
    expect(backstage({ current_goal: '想在夜里多上几个钟头' }).core_stagnant_rounds).toBe(5);
    expect(backstage({ resources: '一张申请排班的表格' }).core_stagnant_rounds).toBe(5);
    expect(backstage({ goal_outcome: outcome }).core_stagnant_rounds).toBe(5);
    expect(backstage({ resources: '晚班六小时', goal_outcome: outcome }).core_stagnant_rounds).toBe(0);
    const setback = { ...outcome, result: 'setback', evidence: '申请被撤回，名额已让给同事' };
    expect(backstage({ next_intent: '明早再问', goal_outcome: setback }).core_stagnant_rounds).toBe(5);
    expect(backstage({ resources: '失去申请资格', goal_outcome: setback }).core_stagnant_rounds).toBe(0);
    expect(backstage({ current_goal: '改去邻店求职', goal_outcome: {
      ...outcome, result: 'redirected', change: 'current_goal', evidence: '收到邻店面试通知',
    } }).core_stagnant_rounds).toBe(0);
  });
  it('缺依据、目标不存在、资源被锁、冒用编号或不在授权名单不能结账', () => {
    const report = { resources: '晚班六小时', goal_outcome: outcome };
    for (const patch of [{ evidence: ' ' }, { target: 'secret_scheme' }, { change: 'current_goal' }]) {
      expect(backstage({ ...report, goal_outcome: { ...outcome, ...patch } }).core_stagnant_rounds).toBe(5);
    }
    const locked = scene();
    locked.entities[0].locked_fields.push('resources');
    expect(backstage(report, locked).core_stagnant_rounds).toBe(5);
    expect(backstage({ ...report, entity_id: 'b', name: '甲' }).resources).toBe('排班申请表');
    expect(backstage({ ...report, entity_id: 'unknown', name: '甲' }).resources).toBe('排班申请表');
    expect(backstage({ ...report, entity_id: 'a', name: '乙' }).resources).toBe('排班申请表');
  });
  it('现场以同样规则校验，幕后计划只能明确清除', () => {
    const snap = scene();
    const apply = (patch: object) => applyStage1Output(snap, Stage1OutputSchema.parse({
      on_scene_updates: [{ name: '甲', ...patch }],
    }), ctx).snapshot.entities[0].state.core_stagnant_rounds;
    expect(apply({ resources: '表格一份' })).toBe(4);
    expect(apply({ resources: '晚班六小时', goal_outcome: outcome })).toBe(0);
    snap.entities[0].state.secret_scheme = '等到会议结束';
    expect(backstage({ secret_scheme: '' }, snap).secret_scheme).toBe('等到会议结束');
    expect(backstage({ clear_secret_scheme: true }, snap).secret_scheme).toBeUndefined();
  });
  it('两个阶段都能看到原目标和结果要求', () => {
    const snap = scene();
    const chat = createDefaultChatMeta('demo');
    const first = buildStage1Messages({ chat, baseSnapshot: snap, previousStoryTime: '', previousStoryDay: 1, userInput: '', latestReply: '换班' });
    const second = buildStage2Turn0Messages({ chat, snapshot: snap, ...ctx, timeSpanHours: 1, focusNpcIds: ['a'], hotMemories: [] });
    for (const messages of [first, second]) {
      expect(JSON.stringify(messages)).toContain('争取晚班工时');
      expect(JSON.stringify(messages)).toContain('goal_outcome');
    }
  });

  it('同轮换掉已报告的资源后，先前的依据失效，改动其他字段不受影响', () => {
    const report = { name: '甲', resources: '获批六小时', goal_outcome: outcome };
    for (const [last, accepted] of [[{ resources: '仍等通知' }, false], [{ doing: '交表' }, true]] as const) {
      const updates = [report, { name: '甲', ...last }];
      const front = applyStage1Output(scene(), Stage1OutputSchema.parse({ on_scene_updates: updates }), ctx);
      const back = applyWorldDelta(scene(), WorldDeltaSchema.parse({ entity_updates: updates }), ctx);
      expect(front.snapshot.entities[0].state.core_stagnant_rounds).toBe(accepted ? 0 : 4);
      expect(back.snapshot.entities[0].state.core_stagnant_rounds).toBe(accepted ? 0 : 5);
    }
  });
});
