import { describe, expect, it } from 'vitest';
import {
  EntityRecordSchema, RelationEdgeSchema, RevisionSchema, Stage1OutputSchema, ThreadRecordSchema, WorldDeltaSchema,
  createEmptySnapshot, createDefaultChatMeta, hashText,
} from '@/storage/schema';
import { applyStage1Output, applyWorldDelta, resolveConflict } from '@/rules/world-rules';
import { factionRepresentatives } from '@/rules/social-contact';
import { buildSnapshotRecallCandidates, projectWorldbookEntries } from '@/projection/worldbook';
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
  it('仅凭有效决策即可更新动向并留下记忆，同轮重复、冒签与保密决策不会混入公开投影', () => {
    const snap = guild();
    snap.entities.push(EntityRecordSchema.parse({ entity_id: 'port', kind: 'region', name: '东港' }),
      EntityRecordSchema.parse({ entity_id: 's', kind: 'faction', name: '密社', visibility: 'secret' }));
    snap.entities[2].state.location_region_id = 'port';
    const valid = { faction_id: 'f', actor_id: 'a', evidence: '  调船救援  ' };
    const summary = '船行（甲拍板）：调船救援';
    const delta = WorldDeltaSchema.parse({
      faction_decisions: [valid, valid, { ...valid, actor_id: 'b', evidence: '冒签调令' },
        { faction_id: 's', actor_id: 's', evidence: '藏起账册' }],
      memory_appends: [{ summary, owner_ids: ['f'], source_type: 'witnessed', source_detail: '重复上报' }],
    });
    const { snapshot, memories } = applyWorldDelta(snap, delta, scope);
    expect(snap.entities[2].state.doing).toBe('');
    expect(snapshot.entities[2].state).toMatchObject({ doing: '调船救援', changed_fields: ['doing'] });
    expect(snapshot.entities[4].state.doing).toBe('藏起账册');
    expect(memories).toMatchObject([{
      summary, content_hash: hashText(summary), kind: 'episodic', visibility: 'public', salience: 'high', major_change: true,
      owner_ids: ['f'], focal_entity_ids: ['f'], entity_ids: ['f', 'a'], concepts: ['势力博弈', '组织决策'],
      source_type: 'witnessed', source_detail: '第 2 楼势力博弈决策', location: '东港', created_rev_id: 'r2', reveal_order: 2,
    }, { summary: '密社（密社高层拍板）：藏起账册', owner_ids: ['s'], entity_ids: ['s'], visibility: 'secret' }]);
    const rev = RevisionSchema.parse({ chat_id: 'demo', rev_id: 'r2', floor: 2, story_order: 2, created_at: 1, snapshot });
    const entries = projectWorldbookEntries(rev, { recalledMemories: memories });
    expect(entries.find(e => e.id === 'overview')?.content).toContain('【已知组织】\n- 船行（甲）：调船救援');
    expect(entries.find(e => e.id === 'recalled_memories')?.content).toContain(summary);
    expect(JSON.stringify(entries)).not.toMatch(/密社|藏起账册|冒签调令/);
  });

  it('动向已明确上报或被锁定时只记决策，不覆盖动向。冒签、无依据和关闭时不留记忆', () => {
    const snap = guild();
    snap.entities[2].state.doing = '守港';
    const valid = { faction_id: 'f', actor_id: 'a', evidence: '准许调船' };
    const delta = WorldDeltaSchema.parse({ faction_decisions: [valid], entity_updates: [{ name: '船行', doing: '守港' }] });
    const explicit = applyWorldDelta(snap, delta, scope);
    expect(explicit.snapshot.entities[2].state.doing).toBe('守港');
    expect(explicit.memories).toHaveLength(1);
    delta.entity_updates = [];
    for (const invalid of [{ ...valid, actor_id: 'b' }, { ...valid, evidence: ' ' }]) {
      const result = applyWorldDelta(snap, { ...delta, faction_decisions: [invalid] }, scope);
      expect(result.snapshot.entities[2].state.doing).toBe('守港');
      expect(result.memories).toHaveLength(0);
    }
    expect(applyWorldDelta(snap, delta, { ...scope, factionTurnEnabled: false }).memories).toHaveLength(0);
    snap.entities[2].locked_fields.push('doing');
    const locked = applyWorldDelta(snap, delta, scope);
    expect(locked.snapshot.entities[2].state.doing).toBe('守港');
    expect(locked.memories).toHaveLength(1);
  });

  it('下级决策仅在同一负责人也能代表上级时推进上级暗线，不替上级编造决策', () => {
    const snap = guild();
    snap.entities[0].name = '张九龄';
    snap.entities[1].name = '李林甫';
    Object.assign(snap.entities[2], { name: '清流文臣派', parent_id: 'p', leader_name: '张九龄' });
    snap.entities.push(EntityRecordSchema.parse({ entity_id: 'p', kind: 'faction', name: '政事堂', leader_name: '张九龄' }));
    snap.threads.push(ThreadRecordSchema.parse({ thread_id: 'T', kind: 'world_plot', owner_id: 'p', title: '议政', content: '待议' }));
    const run = (actor_id: string) => applyWorldDelta(snap, WorldDeltaSchema.parse({
      faction_decisions: [{ faction_id: 'f', actor_id, evidence: '呈交奏疏' }],
      thread_ops: [{ op: 'update', thread_id: 'T', content: '已议定' }],
    }), scope);
    const shared = run('a');
    expect(shared.snapshot.threads[0].content).toBe('已议定');
    expect(shared.snapshot.entities[3].state.doing).toBe('');
    expect(shared.memories).toMatchObject([{ owner_ids: ['f'] }]);
    snap.entities[2].leader_name = '李林甫';
    const separate = run('b');
    expect(separate.snapshot.entities[2].state.doing).toBe('呈交奏疏');
    expect(separate.snapshot.threads[0].content).toBe('待议');
    expect(separate.notes).toContain('未授权组织推进:T');
  });

  it('保密签署人的决策不覆盖公开动向，秘密驻地不进地点栏，公开待登场首领可署名', () => {
    const snap = guild();
    snap.entities.push(EntityRecordSchema.parse({ entity_id: 'port', name: '隐港', kind: 'region', visibility: 'secret' }));
    const [leader, , faction] = snap.entities;
    faction.state.location_region_id = 'port';
    faction.state.doing = '守港';
    leader.visibility = 'secret';
    const delta = WorldDeltaSchema.parse({ faction_decisions: [{ faction_id: 'f', actor_id: 'a', evidence: '调走旗舰' }] });
    const hidden = applyWorldDelta(snap, delta, scope);
    expect(hidden.memories[0].visibility).toBe('secret');
    expect(hidden.memories[0].location).toBeUndefined();
    expect(hidden.snapshot.entities[2].state.doing).toBe('守港');
    leader.visibility = 'public';
    leader.status = 'unintroduced';
    const open = applyWorldDelta(snap, delta, scope);
    expect(open.memories[0]).toMatchObject({ visibility: 'public', summary: '船行（甲拍板）：调走旗舰' });
    expect(open.memories[0].location).toBeUndefined();
  });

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
describe('公开事态与当地可见的表象', () => {
  const plot = { kind: 'world_plot', location_region_id: 'r', title: '封港', content: '准备封港' };
  const ended = { ...plot, thread_id: 'done', status: 'completed', result: '码头停运', ended_day: 6, ended_floor: 24 };
  const revision = (story_day: number | null, floor: number, threads: object[]) => RevisionSchema.parse({
    rev_id: 'r', chat_id: 'demo', floor, story_day, created_at: 1, player_region_id: 'r',
    snapshot: { entities: [{ entity_id: 'r', kind: 'region', name: '东港' }], threads },
  });
  const overview = (rev: ReturnType<typeof revision>) => projectWorldbookEntries(rev).find(e => e.id === 'overview')!.content;

  it('本地可见公开与保密线索的表象，保密内情与外地表象不外泄', () => {
    const text = overview(revision(6, 24, [
      { ...plot, thread_id: 'open', external_sign: '街头贴出告示' },
      { ...ended, thread_id: 'hidden', visibility: 'secret', title: '内应', content: '伪造文书', result: '密谋得逞', external_sign: '印泥散落' },
      { ...plot, thread_id: 'far', location_region_id: 'other', external_sign: '远处火光' },
    ]));
    expect(text).toContain('【本地异象（仅表象，内情未明）】\n- 街头贴出告示\n- 近期残迹：印泥散落');
    expect(text).not.toMatch(/内应|伪造文书|密谋得逞|远处火光/);
  });

  it('刚爆发的公开世界事件优先展示结果，三天或无日期时六楼后退出，超额仍能召回', () => {
    const schedules = [1, 2, 3].map(i => ({ ...plot, thread_id: 's' + i, title: '日程' + i, content: '轮班', kind: 'schedule', status: 'converging', due_day: 9 }));
    const threads = [...schedules, ended, { ...ended, thread_id: 'closed', kind: 'schedule', title: '已结束日程' }];
    const now = revision(9, 30, threads);
    expect(overview(now)).toContain('【近期公开日程与事态】\n- 【刚爆发】封港：码头停运');
    expect(overview(now)).not.toMatch(/准备封港|已结束日程|日程3/);
    expect(buildSnapshotRecallCandidates(now).map(m => m.summary)).toEqual(['日程3：轮班']);
    for (const [day, floor] of [[10, 25], [5, 25], [null, 31], [null, 23]] as const) {
      expect(overview(revision(day, floor, [ended]))).not.toContain('【刚爆发】');
    }
    expect(overview(revision(null, 30, [{ ...ended, result: '' }]))).toContain('【刚爆发】封港：准备封港');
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
