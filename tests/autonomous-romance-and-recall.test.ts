import { describe, expect, it } from 'vitest';
import {
  RelationEdgeSchema,
  Stage1OutputSchema,
  WorldDeltaSchema,
  computeBirthdayReminder,
  computeDisplayAge,
  createDefaultChatMeta,
  createEmptySnapshot,
  deriveBirthDateFromAge,
  parseStoryDay,
  type EntityRecord,
  type RelationEdge,
  type Revision,
} from '@/storage/schema';
import {
  applyStage1Output,
  applyWorldDelta,
  detectAutonomousRelationSignals,
} from '@/rules/world-rules';
import {
  applyRomanceEvents,
  applyStanceEvents,
  matchesRomanceGenderGate,
  type RelationSettlementContext,
} from '@/rules/relation-rules';
import { formatMessagesForModel } from '@/engine/llm-client';
import { mergeBootstrapOutputs } from '@/engine/bootstrap';
import { applyManualEntityPatch } from '@/engine/manual-ops';
import { buildStage1Messages, buildStage2Turn0Messages } from '@/engine/prompts';
import {
  LOCAL_AMBIENT_RUMOR_LIMIT,
  UPCOMING_PUBLIC_THREAD_LIMIT,
  projectWorldbookEntries,
} from '@/projection/worldbook';
import { MemoryWorldRepository } from '@/storage/repository';
import { WorldEngine } from '@/engine/pipeline';

function makeNpc(id: string, name: string, extra?: Partial<EntityRecord>): EntityRecord {
  return {
    entity_id: id,
    kind: 'npc',
    name,
    aliases: [],
    identity_anchor: `${name}的身份`,
    locked_fields: [],
    status: 'active',
    last_mentioned_floor: 1,
    last_mentioned_day: 100,
    state: {
      location_region_id: null,
      location_detail: '校园',
      doing: '上课',
      mood_state: '平静',
      next_intent: '放学',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
    ...extra,
  };
}

describe('自主立场恋爱引擎（含性别定向护栏）与统一召回扩容', () => {
  it('同轮自动晋升、保持普通立场和已开启恋爱线的冷战都只从 3 轮减到 2 轮', () => {
    const base = createEmptySnapshot();
    base.entities = [
      makeNpc('a', '阿青', { romance_mode: 'auto' }),
      makeNpc('b', '阿白', { romance_mode: 'auto' }),
      makeNpc('c', '阿紫', { romance_mode: 'on' }),
    ];
    base.relations = base.entities.map(e => RelationEdgeSchema.parse({
      from_id: e.entity_id, to_id: 'PLAYER', stance_value: 60,
      emotion_state: 'cold_war', emotion_turns_left: 3,
    }));
    const { snapshot } = applyStage1Output(base, Stage1OutputSchema.parse({
      story_time: '第2天',
      presence_map: [
        { name: '阿青', mode: 'on_scene', interaction_kind: 'romantic_signal' },
        { name: '阿白', mode: 'on_scene', interaction_kind: 'business' },
        { name: '阿紫', mode: 'on_scene', interaction_kind: 'private' },
      ],
    }), {
      chatId: 'c', revId: 'r2', floor: 2, storyTime: '第2天', storyDay: 2, storyOrder: 2,
      stanceEnabled: true, romanceAuto: true, romanceTargetGender: 'any',
    });
    expect(snapshot.entities.map(e => e.romance_mode)).toEqual(['on', 'auto', 'on']);
    expect(snapshot.relations.map(r => [r.from_id, r.emotion_state, r.emotion_turns_left])).toEqual([
      ['a', 'cold_war', 2], ['b', 'cold_war', 2], ['c', 'cold_war', 2],
    ]);
  });

  it.each([
    { stanceEnabled: true, mode: 'auto', expected: 'normal' },
    { stanceEnabled: false, mode: 'on', expected: 'normal' },
    { stanceEnabled: false, mode: 'auto', expected: 'jealous' },
  ] as const)('禁用自动晋升时，立场 $stanceEnabled、恋爱 $mode 的最后一轮情绪按启用范围结算', ({
    stanceEnabled, mode, expected,
  }) => {
    const base = createEmptySnapshot();
    base.entities.push(makeNpc('a', '阿青', { romance_mode: mode }));
    base.relations.push(RelationEdgeSchema.parse({
      from_id: 'a', to_id: 'PLAYER', emotion_state: 'jealous', emotion_turns_left: 1,
    }));
    const { snapshot } = applyStage1Output(base, Stage1OutputSchema.parse({ story_time: '第2天' }), {
      chatId: 'c', revId: 'r2', floor: 2, storyTime: '第2天', storyDay: 2, storyOrder: 2,
      stanceEnabled, romanceAuto: false,
    });
    expect(snapshot.relations[0]).toMatchObject({
      emotion_state: expected, emotion_turns_left: expected === 'normal' ? 0 : 1,
    });
    expect(base.relations[0].emotion_turns_left).toBe(1);
  });

  it('单轮跳过 154 天最多扣 5 分，不跌破路人下限，次日不补扣', () => {
    const npcs = [makeNpc('a', '姐姐'), makeNpc('b', '邻居')];
    const edges = npcs.map((npc, i) => RelationEdgeSchema.parse({
      from_id: npc.entity_id, to_id: 'PLAYER', stance_value: i ? 36 : 92,
      stance_stage: i ? '路人' : '亲近', last_interaction_day: 1,
    }));
    applyStanceEvents(edges, npcs, [], { revId: 'r2', floor: 2, storyTime: '第155天', storyDay: 155 });
    expect(edges).toMatchObject([
      { stance_value: 87, stance_stage: '亲近', last_interaction_day: 1, last_stance_decay_day: 155 },
      { stance_value: 34, stance_stage: '路人' },
    ]);
    applyStanceEvents(edges, npcs, [], { revId: 'r3', floor: 3, storyTime: '第156天', storyDay: 156 });
    expect(edges[0].stance_value).toBe(86);
  });

  it('重新互动后立场有完整的 15 天缓冲，旧衰减日不再补扣', () => {
    const npc = makeNpc('n', '老王');
    const edge = RelationEdgeSchema.parse({
      from_id: 'n', to_id: 'PLAYER', stance_value: 70, last_interaction_day: 1, last_stance_decay_day: 18,
    });
    const ctx = (day: number) => ({ revId: `r${day}`, floor: day, storyTime: `第${day}天`, storyDay: day });
    applyStanceEvents([edge], [npc], [
      { entity_name: '老王', kind: 'shift', direction: '拉近', strength: '微', evidence: '再度合作' },
    ], ctx(30));
    applyStanceEvents([edge], [npc], [], ctx(45));
    expect(edge.stance_value).toBe(72);
    applyStanceEvents([edge], [npc], [], ctx(46));
    expect(edge).toMatchObject({ stance_value: 71, last_interaction_day: 30, last_stance_decay_day: 46 });
  });

  it('破局和解除名分无论顺序，每人只扣一次好感、写一条永久里程碑', () => {
    const npcs = ['甲', '乙'].map(name => makeNpc(name, name, { romance_mode: 'on' }));
    const edges = npcs.map(({ name }, i) => RelationEdgeSchema.parse({
      from_id: name, to_id: 'PLAYER', formal_title: i ? '夫妻' : '恋人', affection_value: 80, affection_stage: '暧昧',
    }));
    const milestoneDrafts: NonNullable<RelationSettlementContext['milestoneDrafts']> = [];
    applyRomanceEvents(edges, npcs, [
      { entity_name: '甲', axis: 'rupture', type: '破局', evidence: '决定结束关系' },
      { entity_name: '甲', axis: 'title', type: '分手', evidence: '确认分手' },
      { entity_name: '乙', axis: 'title', type: '离婚', evidence: '办理离婚' },
      { entity_name: '乙', axis: 'rupture', type: '破局', evidence: '决定结束关系' },
    ], { revId: 'r1', floor: 1, storyTime: '第1天', storyDay: 1, milestoneDrafts });
    expect(edges).toMatchObject([
      { affection_value: 68, formal_title: '无', former_title: '恋人', emotion_state: 'ruptured' },
      { affection_value: 68, formal_title: '无', former_title: '夫妻', emotion_state: 'ruptured' },
    ]);
    expect(milestoneDrafts).toMatchObject([{ entityId: '甲', pin: true }, { entityId: '乙', pin: true }]);
  });

  it('1. 性别定向护栏：男主角默认 opposite 绝不把同性兄弟/公事女性误升恋爱，异性私聊满3轮自然激活', () => {

    let snap = createEmptySnapshot();
    const kevin = makeNpc('npc_kevin', '凯文', { gender: 'male', identity_anchor: '男同学、死党' });
    const luna = makeNpc('npc_luna', '露娜', { gender: 'female', identity_anchor: '同桌女生' });
    const blockedGirl = makeNpc('npc_blk', '琳达', {
      gender: 'female',
      romance_mode: 'blocked',
      identity_anchor: '学生会干事女生',
    });
    snap.entities.push(kevin, luna, blockedGirl);
    snap.relations.push(
      {
        from_id: 'npc_kevin',
        to_id: 'PLAYER',
        summary: '铁哥们',
        stance_value: 75,
        stance_stage: '交好',
        tags: [],
        modifiers: [],
        history_points: [],
      },
      {
        from_id: 'npc_luna',
        to_id: 'PLAYER',
        summary: '熟络同桌',
        stance_value: 60,
        stance_stage: '相熟',
        tags: [],
        modifiers: [],
        history_points: [],
      },
      {
        from_id: 'npc_blk',
        to_id: 'PLAYER',
        summary: '搭档',
        stance_value: 70,
        stance_stage: '交好',
        tags: [],
        modifiers: [],
        history_points: [],
      },
    );

    expect(matchesRomanceGenderGate(kevin, 'opposite', 'male')).toBe(false);
    expect(matchesRomanceGenderGate(luna, 'opposite', 'male')).toBe(true);

    // 连续 4 轮：凯文天天私聊+甚至误报暧昧信号、露娜先走公事再走私聊、琳达被屏蔽
    for (let floor = 1; floor <= 4; floor++) {
      const out = Stage1OutputSchema.parse({
        player_gender: 'male',
        story_time: `第${100 + floor}天`,
        presence_map: [
          { name: '凯文', mode: 'on_scene', interaction_kind: floor === 4 ? 'romantic_signal' : 'private' },
          // 第 1 轮露娜是公事（不计入），第 2~4 轮是私聊（满 3 轮触发）
          { name: '露娜', mode: 'on_scene', interaction_kind: floor === 1 ? 'business' : 'private' },
          { name: '琳达', mode: 'on_scene', interaction_kind: 'romantic_signal' },
        ],
      });
      const res = applyStage1Output(snap, out, {
        chatId: 'c1',
        revId: `r${floor}`,
        floor,
        storyTime: `第${100 + floor}天`,
        storyDay: 100 + floor,
        storyOrder: floor,
        stanceEnabled: true,
        romanceAuto: true,
        romanceTargetGender: 'opposite',
        playerName: 'Lim',
      });
      snap = res.snapshot;
      if (floor < 4) {
        // 第 1 轮是公事，前 3 轮累计私聊只有 2 轮，尚未激活
        expect(snap.entities.find((e) => e.entity_id === 'npc_luna')?.romance_mode).not.toBe('on');
      }
    }

    // 凯文（男）与琳达（已屏蔽）绝不被自动激活；露娜（女）在第 4 轮满 3 次私聊自然激活且承接底子
    expect(snap.entities.find((e) => e.entity_id === 'npc_kevin')?.romance_mode).not.toBe('on');
    expect(snap.entities.find((e) => e.entity_id === 'npc_blk')?.romance_mode).toBe('blocked');
    expect(snap.entities.find((e) => e.entity_id === 'npc_luna')?.romance_mode).toBe('on');
    const lunaRel = snap.relations.find((r) => r.from_id === 'npc_luna' && r.to_id === 'PLAYER');
    expect(lunaRel?.affection_value).toBeGreaterThanOrEqual(16);
  });

  it('2. 卡点门控、同质边际递减、轻浮锁信解锁、有限情绪态期满清除', () => {
    const npc = makeNpc('npc_a', '苏璃', {
      gender: 'female',
      romance_mode: 'on',
      attachment_style: 'anxious',
      core_boundary: '绝不接受欺骗隐瞒',
    });
    const rels: RelationEdge[] = [
      {
        from_id: 'npc_a',
        to_id: 'PLAYER',
        summary: '好朋友',
        affection_value: 68,
        affection_stage: '朋友',
        trust_value: 50,
        tags: [],
        modifiers: [],
        history_points: [],
      },
    ];

    // 未达成卡点时，好感最多涨到 70（卡在暧昧门槛前）
    applyRomanceEvents(
      rels,
      [npc],
      [{ entity_name: '苏璃', axis: 'affection', type: '日常关怀', strength: '大', evidence: '送热茶' }],
      { revId: 'r1', floor: 1, storyTime: '第1天', storyDay: 1 },
    );
    expect(rels[0].affection_value).toBe(70);

    // 达成卡点后允许突破 70 进入暧昧
    applyRomanceEvents(
      rels,
      [npc],
      [
        {
          entity_name: '苏璃',
          axis: 'affection',
          type: '深夜倾诉',
          strength: '大',
          milestone: '倾吐心事',
          evidence: '敞开心扉聊起往事',
        },
      ],
      { revId: 'r2', floor: 2, storyTime: '第2天', storyDay: 2 },
    );
    expect(rels[0].affection_value).toBeGreaterThan(70);
    expect(rels[0].unlocked_milestones).toContain('倾吐心事');

    // 轻浮油腻触发锁信；连续 3 轮真诚互动自动解锁
    applyRomanceEvents(
      rels,
      [npc],
      [{ entity_name: '苏璃', axis: 'boundary', type: '轻浮广撒网', strength: '中', evidence: '当面撩别人' }],
      { revId: 'r3', floor: 3, storyTime: '第3天', storyDay: 3 },
    );
    expect(rels[0].trust_locked).toBe(true);
    for (let i = 0; i < 3; i++) {
      applyRomanceEvents(
        rels,
        [npc],
        [{ entity_name: '苏璃', axis: 'affection', type: `真诚照顾${i}`, strength: '小', evidence: '认真道歉陪伴' }],
        { revId: `r4_${i}`, floor: 4 + i, storyTime: `第${4 + i}天`, storyDay: 4 + i },
      );
    }
    expect(rels[0].trust_locked).toBe(false);
  });

  it('高立场母子关系不累计恋爱失联，也不因已有失联记录触发自主情绪或分手', () => {
    const snap = createEmptySnapshot();
    const mother = makeNpc('mother', '崔氏', { romance_mode: 'auto' });
    mother.state.proactive_reach = { medium: '家书', message: '近日可好？', stage: 'escalated', unanswered_rounds: 2 };
    snap.entities.push(mother);
    const edge = RelationEdgeSchema.parse({ from_id: 'mother', to_id: 'PLAYER', relation_type: '母子', stance_value: 92 });
    snap.relations.push(edge);
    const ctx = {
      chatId: 'c', revId: 'r', floor: 24, storyOrder: 24, storyDay: 6, storyTime: '十月十七日',
      stanceEnabled: true, allowedOffscreenIds: new Set(['mother']), rhythmSteps: 2,
    };
    expect(applyWorldDelta(snap, WorldDeltaSchema.parse({}), ctx).snapshot.relations[0]).toEqual(edge);
    edge.neglect_rounds = 10;
    expect(detectAutonomousRelationSignals(snap, ['mother'])).toEqual([]);
    for (const action of ['solitude', 'cold_war', 'crisis_warning', 'rupture_leave', 'ease_mood']) {
      edge.emotion_state = action === 'ease_mood' ? 'solitude' : 'normal';
      const delta = WorldDeltaSchema.parse({
        autonomous_relation_ops: [{ entity_name: '崔氏', action, reason: '未回家书', core_boundary: '不能冷落' }],
      });
      const after = applyWorldDelta(snap, delta, ctx);
      expect(after.snapshot.relations[0]).toEqual(edge);
      expect(after.snapshot.entities[0].core_boundary).toBeUndefined();
      expect(after.memories).toEqual([]);
    }
  });

  it('3. 幕后忽视度与防秒分手护栏：失联不足10轮降级为摊牌预警，≥10轮且忽略联系才落锤破局并支持弥补重开', () => {
    const snap = createEmptySnapshot();
    const npc = makeNpc('npc_m', '麦克斯', {
      gender: 'female',
      romance_mode: 'on',
      attachment_style: 'avoidant',
      core_boundary: '讨厌被单方面冷落无视',
    });
    snap.entities.push(npc);
    snap.relations.push({
      from_id: 'npc_m',
      to_id: 'PLAYER',
      summary: '恋人',
      formal_title: '恋人',
      affection_value: 78,
      affection_stage: '暧昧',
      trust_value: 45,
      neglect_rounds: 3,
      tags: [],
      modifiers: [],
      history_points: [],
    });

    // 雷达可检测到失联 3 轮的信号
    const sigs = detectAutonomousRelationSignals(snap, ['npc_m']);
    expect(sigs).toHaveLength(1);
    expect(sigs[0].neglect_rounds).toBe(3);

    // 失联仅 4 轮时 Stage 2 试图直接 rupture_leave → 被拦截并降级为 crisis 正面摊牌预警
    const resEarly = applyWorldDelta(
      snap,
      WorldDeltaSchema.parse({
        narrative_note: '测试早分手拦截',
        autonomous_relation_ops: [{ entity_name: '麦克斯', action: 'rupture_leave', reason: '一时生气' }],
      }),
      {
        chatId: 'c1',
        revId: 'r2',
        floor: 5,
        storyTime: '第5天',
        storyDay: 5,
        storyOrder: 5,
        stanceEnabled: true,
        allowedOffscreenIds: new Set(['npc_m']),
      },
    );
    const earlyEdge = resEarly.snapshot.relations.find((r) => r.from_id === 'npc_m')!;
    expect(earlyEdge.emotion_state).toBe('crisis');
    expect(earlyEdge.formal_title).toBe('恋人');

    // 模拟长期失联 10 轮且先前主动发信遭无视 → 允许幕后正式留信破局，落 pinned 永久记忆
    const snapLong = structuredClone(resEarly.snapshot);
    snapLong.relations[0].neglect_rounds = 10;
    snapLong.entities[0].state.proactive_reach = {
      medium: '短信',
      message: '你已经消失很久了，我们谈谈吧',
      stage: 'escalated',
      unanswered_rounds: 2,
    };
    const resLeave = applyWorldDelta(
      snapLong,
      WorldDeltaSchema.parse({
        narrative_note: '长期失联留信离开',
        autonomous_relation_ops: [{ entity_name: '麦克斯', action: 'rupture_leave', reason: '十轮无音讯彻底心寒' }],
      }),
      {
        chatId: 'c1',
        revId: 'r12',
        floor: 15,
        storyTime: '第15天',
        storyDay: 15,
        storyOrder: 15,
        stanceEnabled: true,
        allowedOffscreenIds: new Set(['npc_m']),
      },
    );
    const rupturedEdge = resLeave.snapshot.relations[0];
    expect(rupturedEdge.emotion_state).toBe('ruptured');
    expect(rupturedEdge.former_title).toBe('恋人');
    expect(rupturedEdge.formal_title).toBe('无');
    expect(resLeave.memories.some((m) => m.pinned && m.summary.includes('长期失联'))).toBe(true);

    // 投影给主 AI 的绿灯人物卡携带零数字破局与底线锚点
    const wb = projectWorldbookEntries({
      rev_id: 'r12',
      chat_id: 'c1',
      floor: 15,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第15天',
      story_day: 15,
      story_order: 15,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 1,
      snapshot: resLeave.snapshot,
    });
    const detail = wb.find((e) => e.id === 'detail:npc_m')!;
    expect(detail.content).toContain('已破局（原为恋人）');
    expect(detail.content).toContain('底线：讨厌被单方面冷落无视');
    expect(detail.content).not.toMatch(/\d+\/100/);

    // 破局后常规寒暄不加好感；必须靠 reconcile 重大弥补才能重开
    const beforeAff = rupturedEdge.affection_value!;
    applyRomanceEvents(
      resLeave.snapshot.relations,
      resLeave.snapshot.entities,
      [{ entity_name: '麦克斯', axis: 'affection', type: '日常关怀', strength: '大', evidence: '发了句早安' }],
      { revId: 'r13', floor: 16, storyTime: '第16天', storyDay: 16 },
    );
    expect(resLeave.snapshot.relations[0].affection_value).toBe(beforeAff);

    applyRomanceEvents(
      resLeave.snapshot.relations,
      resLeave.snapshot.entities,
      [{ entity_name: '麦克斯', axis: 'reconcile', type: '重大弥补', evidence: '冒雨赶回解释并兑现旧诺' }],
      { revId: 'r14', floor: 17, storyTime: '第17天', storyDay: 17 },
    );
    expect(resLeave.snapshot.relations[0].emotion_state).toBe('normal');
  });

  it('4. 传闻与公开日程/世界线统一进入混合召回，蓝灯只留本地3条环境风声与3条紧迫公开日程，旧快照遗留场所痕迹不再投影', async () => {
    const repo = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('c_recall', '召回测试');
    await repo.saveChat(chat);

    const snap = createEmptySnapshot();
    const school: EntityRecord = {
      entity_id: 'reg_school',
      kind: 'region',
      name: '李高中',
      aliases: [],
      identity_anchor: '公立高中',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 100,
      state: {
        location_region_id: null,
        location_detail: '李高中',
        doing: '',
        mood_state: '',
        next_intent: '',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    };
    snap.entities.push(school);

    // 写入 10 条本地公开成熟传闻（第 0 条是关于旧天文台地下室的旧传闻）
    for (let i = 0; i < 10; i++) {
      snap.rumors.push({
        rumor_id: `rum_${i}`,
        status: 'ripe',
        core_fact: i === 0 ? '旧天文台地下室藏着失踪校刊胶卷' : `日常校园风声#${i}`,
        mutated_text: i === 0 ? '听说旧天文台地下室藏着失踪校刊胶卷' : `日常校园风声#${i}`,
        channels: ['reg_school'],
        earliest_reveal_day: 100,
        ttl_days: 14,
        visibility: 'public',
        origin_region_id: 'reg_school',
        created_day: 100,
        spread_scope: 'local',
      });
    }

    // 写入 5 条公开日程/世界线（含 1 条关于秋季音乐节的远期日程）
    for (let i = 0; i < 5; i++) {
      snap.threads.push({
        thread_id: `T${i + 1}`,
        kind: 'schedule',
        owner_id: null,
        counterparty_ids: [],
        location_region_id: 'reg_school',
        title: i === 4 ? '秋季露天音乐节筹备' : `紧迫公开日程#${i}`,
        content: i === 4 ? '礼堂乐队正在征集吉他手与音响器材' : `近期校园活动#${i}`,
        frozen: false,
        visibility: 'public',
        status: i < 3 ? 'converging' : 'active',
        due_day: i < 3 ? 101 + i : 120,
        due_label: i < 3 ? '明天' : '月底',
        last_progress_time: '第100天',
      });
    }

    // 模拟旧快照遗留的已废弃 place_traces 字段（应被安全忽略不投影）
    (snap as unknown as Record<string, unknown>).place_traces = [
      {
        trace_id: 'trc_1',
        place_key: '旧天文台楼梯间',
        source_entity_id: null,
        description: '铁门锁扣留有新鲜撬痕与半枚泥鞋印',
        expires_day: 105,
      },
    ];

    const rev: Revision = {
      rev_id: 'rev_1',
      chat_id: 'c_recall',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第100天',
      story_day: 100,
      story_order: 2,
      floor_content_hash: 'h',
      player_region_id: 'reg_school',
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: Date.now(),
      snapshot: snap,
    };
    await repo.saveRevision(rev, true);

    // 蓝灯只保底本地最新 3 条传闻 + 最紧迫 3 条公开日程（第 0 条旧传闻不占蓝灯；多行列表格式）
    const wb = projectWorldbookEntries(rev, { commSpeed: 'modern' });
    const overview = wb.find((e) => e.id === 'overview')!.content;
    expect(overview).toContain('【本地风声】');
    expect(overview).toContain('- 日常校园风声#9');
    expect(overview).not.toContain('旧天文台地下室');
    expect(overview).toContain('【近期公开日程与事态】');
    expect(overview).toContain('紧迫公开日程#0');
    expect(overview).not.toContain('秋季露天音乐节筹备');
    expect(LOCAL_AMBIENT_RUMOR_LIMIT).toBe(3);
    expect(UPCOMING_PUBLIC_THREAD_LIMIT).toBe(3);

    // 当聊天提到旧天文台胶卷和音乐节吉他手时，混合召回把旧传闻与公开日程精准捞出，旧快照场所痕迹既不进召回也不出绿灯
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
    });
    const ctx = await engine.prepareMainAiContext(
      'c_recall',
      '我顺着楼梯去查旧天文台地下室的校刊胶卷，顺便打听音乐节乐队吉他手的事',
      { detailLimit: 10 },
    );
    const recalledText = ctx.recalledMemories.map((m) => m.summary).join('\n');
    expect(recalledText).toContain('旧天文台地下室藏着失踪校刊胶卷');
    expect(recalledText).toContain('秋季露天音乐节筹备');
    expect(recalledText).not.toContain('铁门锁扣留有新鲜撬痕');
    expect(wb.find((e) => e.id === 'trace:旧天文台楼梯间')).toBeUndefined();
  });

  it('5. 隐性漏洞回归：性别抗干扰、破局防绕过、情绪态防当轮误减与静默死锁、Stage2屏蔽护栏与来信未读自增', () => {
    // 自由文本不能穿透性别限制。
    for (const player_gender of ['Gender: Male', '男，18岁，高三学生', '20岁女性，不是男生，有个男友']) {
      expect(Stage1OutputSchema.parse({ player_gender }).player_gender).toBeUndefined();
    }
    const maleChasingCheerleader = makeNpc('npc_chase', '杰克', {
      identity_anchor: '高三生，正在追求拉拉队队长',
      state: {
        location_region_id: null,
        location_detail: '',
        doing: '',
        mood_state: '',
        next_intent: '',
        attire_items: '宽松男士衬衫',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    expect(matchesRomanceGenderGate(maleChasingCheerleader, 'male')).toBe(false);
    const girlInBoyfriendHoodie = makeNpc('npc_hoodie', '艾米', {
      identity_anchor: '艺术社社员，爱穿男友风卫衣',
      state: {
        location_region_id: null,
        location_detail: '',
        doing: '',
        mood_state: '',
        next_intent: '',
        attire_items: '宽松男友风卫衣与男士牛仔外套',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    expect(matchesRomanceGenderGate(girlInBoyfriendHoodie, 'female')).toBe(false);

    // 5b. 破局冻结态不可被同轮正向/情绪或跨轮 boundary 覆写；情绪态触发当轮不缩水、静默轮次自然期满
    const snap = createEmptySnapshot();
    const npcA = makeNpc('npc_a', '林薇', { gender: 'female', romance_mode: 'on' });
    const npcBlocked = makeNpc('npc_blk', '老王', { gender: 'male', romance_mode: 'blocked' });
    snap.entities.push(npcA, npcBlocked);
    snap.relations.push({
      from_id: 'npc_a',
      to_id: 'PLAYER',
      summary: '恋人',
      affection_value: 80,
      affection_stage: '暧昧',
      trust_value: 75,
      formal_title: '恋人',
      tags: [],
      modifiers: [],
      history_points: [],
    });
    snap.relations.push({
      from_id: 'npc_blk',
      to_id: 'PLAYER',
      summary: '死党',
      stance_value: 85,
      stance_stage: '亲近',
      tags: [],
      modifiers: [],
      history_points: [],
    });

    // 触发独处缓冲(3轮)：当轮必须保持 3 轮不缩水；后续 3 轮无事件自然归零防死锁
    applyRomanceEvents(
      snap.relations,
      snap.entities,
      [{ entity_name: '林薇', axis: 'mood', type: '独处', evidence: '需要静一静' }],
      { revId: 'r1', floor: 1, storyTime: '第1天', storyDay: 1 },
    );
    const relA = snap.relations.find((r) => r.from_id === 'npc_a')!;
    expect(relA.emotion_state).toBe('solitude');
    expect(relA.emotion_turns_left).toBe(3);

    for (let i = 0; i < 3; i++) {
      applyRomanceEvents(snap.relations, snap.entities, [], {
        revId: `r_wait_${i}`,
        floor: 2 + i,
        storyTime: `第${2 + i}天`,
        storyDay: 2 + i,
      });
    }
    expect(relA.emotion_state).toBe('normal');
    expect(relA.emotion_turns_left).toBe(0);

    // 同轮 rupture + 正向 affection + mood 不可洗白；跨轮 boundary 不可把 ruptured 覆盖成 cold_war
    applyRomanceEvents(
      snap.relations,
      snap.entities,
      [
        { entity_name: '林薇', axis: 'rupture', type: '分手', evidence: '她摘下戒指说我们结束了' },
        { entity_name: '林薇', axis: 'affection', type: '哄她', strength: '大', evidence: '试图挽留' },
        { entity_name: '林薇', axis: 'mood', type: '冷战', evidence: '沉默' },
      ],
      { revId: 'r_rup', floor: 6, storyTime: '第6天', storyDay: 6 },
    );
    expect(relA.emotion_state).toBe('ruptured');
    const affAfterRup = relA.affection_value!;
    applyRomanceEvents(
      snap.relations,
      snap.entities,
      [{ entity_name: '林薇', axis: 'boundary', type: '纠缠越界', strength: '中', evidence: '强行拉住她手腕' }],
      { revId: 'r_bnd', floor: 7, storyTime: '第7天', storyDay: 7 },
    );
    expect(relA.emotion_state).toBe('ruptured');
    expect(relA.affection_value!).toBeLessThan(affAfterRup);

    // 5c. Stage 2 对 romance_mode='blocked' 提交 cold_war 必须被拦截，且未知 action 不再静默转 ease_mood
    const badDelta = WorldDeltaSchema.parse({
      narrative_note: '测试',
      autonomous_relation_ops: [
        { entity_name: '老王', action: 'cold_war', reason: '误操作' },
        { entity_name: '林薇', action: 'unknown_action_typo', reason: '拼错动作' },
      ],
    });
    expect(badDelta.autonomous_relation_ops[1].action).toBeUndefined();
    const afterS2 = applyWorldDelta(snap, badDelta, {
      chatId: 'c_guard',
      revId: 'r_s2',
      floor: 8,
      storyTime: '第8天',
      storyDay: 8,
      storyOrder: 8,
      stanceEnabled: true,
      physiologyEnabled: false,
      allowedOffscreenIds: new Set(['npc_a', 'npc_blk']),
    });
    const relBlk = afterS2.snapshot.relations.find((r) => r.from_id === 'npc_blk')!;
    expect(relBlk.emotion_state).toBeUndefined();

    // 5d. proactive_reach 未回应轮数自动递增 + disclosure_ops 缺省 reveal_order=999999 防剧透
    const snapReach = createEmptySnapshot();
    const npcR = makeNpc('npc_r', '苏晴', {
      gender: 'female',
      romance_mode: 'on',
      state: {
        location_region_id: null,
        location_detail: '宿舍',
        doing: '等消息',
        mood_state: '失落',
        next_intent: '',
        proactive_reach: { medium: '短信', message: '你最近怎么不理我', stage: 'delivered', unanswered_rounds: 0 },
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    const npcMask = makeNpc('npc_mask', '黑衣人', { gender: 'male' });
    snapReach.entities.push(npcR, npcMask);
    const afterReachTick = applyWorldDelta(
      snapReach,
      WorldDeltaSchema.parse({
        narrative_note: '过了一轮',
        disclosure_ops: [{ subject_id: '黑衣人', relation: '实为', object_id: '苏晴' }],
      }),
      {
        chatId: 'c_reach',
        revId: 'r_tick',
        floor: 9,
        storyTime: '第9天',
        storyDay: 9,
        storyOrder: 9,
        stanceEnabled: true,
        physiologyEnabled: false,
        allowedOffscreenIds: new Set(['npc_r', 'npc_mask']),
      },
    );
    const tickedR = afterReachTick.snapshot.entities.find((e) => e.entity_id === 'npc_r')!;
    expect(tickedR.state.proactive_reach?.unanswered_rounds).toBe(1);
    expect(afterReachTick.snapshot.disclosure_edges[0]?.reveal_order).toBe(999999);
    expect(afterReachTick.revealedEdges).toHaveLength(0);
  });

  it('6. 隐性漏洞回归：远方空 channels 本地传闻不击穿地缘、updateChatSwitches 不覆写 head_rev_id、Claude 静动分离缓存断点', async () => {
    // 6a. 远方 local 传闻即使 channels 为空也绝不击穿进入玩家本地风声
    const snap = createEmptySnapshot();
    const regWest: EntityRecord = {
      entity_id: 'reg_west',
      kind: 'region',
      name: '西城学院',
      aliases: [],
      identity_anchor: '学院区',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 1,
      state: {
        location_region_id: null,
        location_detail: '西城学院',
        doing: '',
        mood_state: '',
        next_intent: '',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    };
    const regEast: EntityRecord = { ...regWest, entity_id: 'reg_east', name: '东城码头', identity_anchor: '码头' };
    snap.entities.push(regWest, regEast);
    snap.rumors.push({
      rumor_id: 'rum_far_local',
      status: 'ripe',
      core_fact: '码头私货失窃',
      mutated_text: '东城码头昨夜丢了一批私货',
      channels: [],
      earliest_reveal_day: 1,
      ttl_days: 7,
      visibility: 'public',
      origin_region_id: 'reg_east',
      created_day: 1,
      spread_scope: 'local',
    });
    const rev: Revision = {
      rev_id: 'rev_geo',
      chat_id: 'c_geo',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第2天',
      story_day: 2,
      story_order: 1,
      floor_content_hash: 'h',
      player_region_id: 'reg_west',
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: Date.now(),
      snapshot: snap,
    };
    const wb = projectWorldbookEntries(rev, { commSpeed: 'ancient' });
    const overview = wb.find((e) => e.id === 'overview')!.content;
    expect(overview).not.toContain('东城码头昨夜丢了一批私货');

    // 6b. updateChatSwitches 仅合入 switches patch，绝不把 IDB 已被后台推演推进的 head_rev_id 覆写回旧值
    const repo = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('c_sw', '测试');
    chat.head_rev_id = 'rev_latest';
    await repo.saveChat(chat);
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
    });
    const saved = await engine.updateChatSwitches('c_sw', { romance_auto: false });
    expect(saved?.head_rev_id).toBe('rev_latest');
    expect(saved?.switches.romance_auto).toBe(false);

    // 6c. Stage 2 system prompt 不含动态势力博弈列表，且 Claude 精确在静态前缀末尾落 cache_control 断点
    const s2Msgs = buildStage2Turn0Messages({
      chat,
      snapshot: snap,
      storyTime: '第2天',
      storyDay: 2,
      storyOrder: 1,
      timeSpanHours: 1,
      focusNpcIds: [],
      hotMemories: [],
      worldLore: '固定世界观基线文本',
    });
    const formatted = formatMessagesForModel('claude-sonnet-4-5', s2Msgs);
    expect(Array.isArray(formatted[1].content)).toBe(true);
    const blocks = formatted[1].content as Array<{ text: string; cache_control?: unknown }>;
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toContain('固定世界观基线文本');
    expect(blocks[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(blocks[1].cache_control).toBeUndefined();
    expect(formatted[1]).not.toHaveProperty('cache_prefix_len');
  });

  it('婴儿按完整月龄或实际天数显示，满周岁后按岁显示', () => {
    const age = (date: string) => computeDisplayAge('2024-02-28', date);
    expect(age('2024-02-28')).toBe('刚出生');
    expect(age('2024-03-01')).toBe('2天');
    expect(age('2024-03-28')).toBe('1个月');
    expect(age('2025-02-27')).toBe('11个月');
    expect(age('2025-02-28')).toBe('1岁');
  });

  it('首次出现公历时给待登场人物补生日，跨年不重算，不改锁定或已故档案', () => {
    const base = createEmptySnapshot();
    base.entities.push(
      makeNpc('a', '林薇', { age: '18岁', status: 'unintroduced' }),
      makeNpc('b', '苏晴', { age: '22岁', locked_fields: ['birth_date'] }),
      makeNpc('c', '周远', { age: '37岁', status: 'deceased' }),
      makeNpc('d', '赵云', { age: '40岁', status: 'archived' }),
    );
    const advance = (snapshot: typeof base, storyTime: string) =>
      applyStage1Output(snapshot, Stage1OutputSchema.parse({ story_time: storyTime }), {
        chatId: 'c', revId: storyTime, floor: 2, storyTime, storyDay: parseStoryDay(storyTime),
        storyOrder: 2, stanceEnabled: false,
      }).snapshot;
    const undated = advance(base, '第3天');
    const dated = advance(undated, '2018-09-03');
    const birth = deriveBirthDateFromAge('18岁', undefined, '2018-09-03', 'a');
    expect(undated.entities[0].birth_date).toBeUndefined();
    expect(dated.entities.map((e) => e.birth_date)).toEqual([birth, undefined, undefined, undefined]);
    const later = advance(dated, '2021-09-03');
    expect(computeDisplayAge(later.entities[0].birth_date, '2021-09-03')).toBe('21岁');
  });

  it('7. 游玩中新实体基础档案、确定性分散生日推导、增量补档与绿灯投影', () => {
    // 7a. 确定性分散推导生日：多名同龄新角色绝不扎堆同一天，且跨生日自动长一岁
    const b1 = deriveBirthDateFromAge('18岁', undefined, '2018-09-03 08:00', 'chat1:林薇');
    const b2 = deriveBirthDateFromAge('18岁', undefined, '2018-09-03 08:00', 'chat1:苏晴');
    const b3 = deriveBirthDateFromAge('18岁', undefined, '2018-09-03 08:00', 'chat1:周远');
    expect(b1).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(b2).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(b3).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Set([b1, b2, b3]).size).toBe(3);
    expect(computeDisplayAge(b1, '2018-09-03')).toBe('18岁');
    expect(computeDisplayAge(b1, '2019-09-03')).toBe('19岁');
    // MM-DD + 年龄 自动补全准确出生年份；模糊年纪或无公历年不编造假年份
    expect(deriveBirthDateFromAge('22岁', '11-25', '2018-09-03', 'seed')).toBe('1995-11-25');
    expect(deriveBirthDateFromAge('22岁', '05-10', '2018-09-03', 'seed')).toBe('1996-05-10');
    expect(deriveBirthDateFromAge('三十出头', undefined, '2018-09-03', 'seed')).toBeUndefined();
    expect(deriveBirthDateFromAge('18岁', undefined, '第3天 傍晚', 'seed')).toBeUndefined();

    // 7b. Stage 1 游玩中新建 NPC / 地区 / 组织并落地基础静态字段
    const base = createEmptySnapshot();
    const s1 = Stage1OutputSchema.parse({
      story_time: '2018-09-03 21:00',
      player_location: '旧港区 / 蓝鲸酒吧',
      presence_map: [{ name: '白露', mode: 'on_scene', interaction_kind: 'private' }],
      new_entities: [
        {
          name: '旧港区',
          kind: 'region',
          identity_anchor: '老旧货运码头片区',
          appearance: '潮湿石板路与褪色霓虹灯，常年飘着海盐与机油味',
          background: '十年前新港建成后逐渐衰落，成为灰色交易聚集地',
          controller: '港务工会',
          situation: '明面平静，夜间巡逻稀少',
        },
        {
          name: '港务工会',
          kind: 'faction',
          identity_anchor: '码头装卸工与船运协调组织',
          appearance: '袖口缝有铜锚徽章的深蓝工装',
          background: '由老一代码头工人抱团成立，掌管全部货柜排班',
          leader_name: '陈伯',
          faction_goal: '保住老码头自治权',
          doctrine: '不碰违禁品底线',
        },
        {
          name: '白露',
          kind: 'npc',
          gender: 'female',
          age: '29岁',
          identity_anchor: '蓝鲸酒吧老板娘',
          appearance: '齐肩黑发、右腕有一道浅色旧疤，常穿暗红旗袍',
          personality: '表面懒散圆滑，实则护短且记仇',
          background: '三年前辞去公职接手这家偏僻小酒吧',
        },
      ],
    });
    const r1 = applyStage1Output(base, s1, {
      chatId: 'c_prof',
      revId: 'r1',
      floor: 1,
      storyTime: '2018-09-03 21:00',
      storyDay: 1,
      storyOrder: 1,
      stanceEnabled: true,
      physiologyEnabled: false,
    });
    const bailu = r1.snapshot.entities.find((e) => e.name === '白露')!;
    const harbor = r1.snapshot.entities.find((e) => e.name === '旧港区')!;
    const union = r1.snapshot.entities.find((e) => e.name === '港务工会')!;
    expect(bailu.birth_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(computeDisplayAge(bailu.birth_date, '2018-09-03')).toBe('29岁');
    expect(bailu.appearance).toContain('右腕有一道浅色旧疤');
    expect(bailu.personality).toContain('护短');
    expect(harbor.appearance).toContain('褪色霓虹灯');
    expect(union.leader_name).toBe('陈伯');

    // 7c. 后续楼层正文新透露真实生日（10-15）与补充外貌/口癖，增量补档生效并精准保留年龄
    const s2 = Stage1OutputSchema.parse({
      story_time: '2018-09-04 22:00',
      player_location: '旧港区 / 蓝鲸酒吧',
      presence_map: [{ name: '白露', mode: 'on_scene', interaction_kind: 'private' }],
      on_scene_updates: [
        {
          name: '白露',
          doing: '擦拭高脚杯',
          birth_date: '10-15',
          speech_habit: '开口前习惯先轻笑一声',
          background: null, // 未提供时保留已有来历
        },
      ],
    });
    const r2 = applyStage1Output(r1.snapshot, s2, {
      chatId: 'c_prof',
      revId: 'r2',
      floor: 2,
      storyTime: '2018-09-04 22:00',
      storyDay: 2,
      storyOrder: 2,
      stanceEnabled: true,
      physiologyEnabled: false,
    });
    const bailu2 = r2.snapshot.entities.find((e) => e.name === '白露')!;
    expect(bailu2.birth_date).toBe('1988-10-15');
    expect(computeDisplayAge(bailu2.birth_date, '2018-09-04')).toBe('29岁');
    expect(computeDisplayAge(bailu2.birth_date, '2018-10-15')).toBe('30岁');
    expect(bailu2.speech_habit).toBe('开口前习惯先轻笑一声');
    expect(bailu2.background).toContain('辞去公职');

    // 7d. 绿灯投影带上新档案字段与实时年龄
    const rev: Revision = {
      rev_id: 'r2',
      chat_id: 'c_prof',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: 'r1',
      story_time: '2018-09-04 22:00',
      story_day: 2,
      story_order: 2,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: Date.now(),
      snapshot: r2.snapshot,
    };
    const wb = projectWorldbookEntries(rev);
    const npcCard = wb.find((e) => e.id === `detail:${bailu2.entity_id}`)!.content;
    const regCard = wb.find((e) => e.id === `detail:${harbor.entity_id}`)!.content;
    const facCard = wb.find((e) => e.id === `detail:${union.entity_id}`)!.content;
    expect(npcCard).toContain('档案：女｜29岁｜生日:1988-10-15');
    expect(npcCard).toContain('外貌：齐肩黑发');
    expect(npcCard).toContain('性格：表面懒散圆滑');
    expect(npcCard).toContain('来历：三年前辞去公职');
    expect(regCard).toContain('风貌：潮湿石板路');
    expect(regCard).toContain('渊源：十年前新港建成后');
    expect(facCard).toContain('风格标识：袖口缝有铜锚徽章');

    // 7e. 天气跨日自动失效（当天保留、跨日未重提自动清空防连下七天暴雨）+ 3天内生日提醒 + 新地区邻接连线
    expect(computeBirthdayReminder('1988-10-15', '2018-10-15')).toBe('今日生日');
    expect(computeBirthdayReminder('1988-10-15', '2018-10-13')).toBe('2天后生日');
    expect(computeBirthdayReminder('1988-10-15', '2018-10-10')).toBe('');
    expect(computeBirthdayReminder('1995-01-02', '2018-12-31')).toBe('2天后生日');

    const rRain = applyStage1Output(
      r2.snapshot,
      Stage1OutputSchema.parse({
        story_time: '2018-10-13 20:00',
        weather: '倾盆暴雨',
        player_location: '旧港区 / 蓝鲸酒吧',
        new_entities: [
          {
            name: '西城老街',
            kind: 'region',
            identity_anchor: '旧城商街',
            adjacent_names: ['旧港区'],
          },
        ],
      }),
      {
        chatId: 'c_prof',
        revId: 'r3',
        floor: 3,
        storyTime: '2018-10-13 20:00',
        storyDay: 40,
        storyOrder: 3,
        stanceEnabled: true,
        physiologyEnabled: false,
      },
    );
    expect(rRain.snapshot.weather).toBe('倾盆暴雨');
    const oldHarbor = rRain.snapshot.entities.find((e) => e.name === '旧港区')!;
    const oldStreet = rRain.snapshot.entities.find((e) => e.name === '西城老街')!;
    expect(oldStreet.adjacent_region_ids).toContain(oldHarbor.entity_id);
    expect(oldHarbor.adjacent_region_ids).toContain(oldStreet.entity_id);

    // 同一天（storyDay=40）未重提天气 → 保留「倾盆暴雨」；且绿灯触发白露「2天后生日」提醒
    const rSameDay = applyStage1Output(
      rRain.snapshot,
      Stage1OutputSchema.parse({
        story_time: '2018-10-13 22:00',
        player_location: '旧港区 / 蓝鲸酒吧',
      }),
      {
        chatId: 'c_prof',
        revId: 'r4',
        floor: 4,
        storyTime: '2018-10-13 22:00',
        storyDay: 40,
        storyOrder: 4,
        stanceEnabled: true,
        physiologyEnabled: false,
      },
    );
    expect(rSameDay.snapshot.weather).toBe('倾盆暴雨');
    const wbSameDay = projectWorldbookEntries({
      ...rev,
      rev_id: 'r4',
      story_time: '2018-10-13 22:00',
      story_day: 40,
      snapshot: rSameDay.snapshot,
    });
    expect(wbSameDay.find((e) => e.id === 'overview')!.content).toContain('天时：倾盆暴雨');
    expect(wbSameDay.find((e) => e.id === `detail:${bailu2.entity_id}`)!.content).toContain('2天后生日');

    // 跨天（storyDay=41）未重提天气 → 自动清空，绝不连下七天暴雨
    const rNextDay = applyStage1Output(
      rSameDay.snapshot,
      Stage1OutputSchema.parse({
        story_time: '2018-10-14 09:00',
        player_location: '旧港区 / 蓝鲸酒吧',
      }),
      {
        chatId: 'c_prof',
        revId: 'r5',
        floor: 5,
        storyTime: '2018-10-14 09:00',
        storyDay: 41,
        storyOrder: 5,
        stanceEnabled: true,
        physiologyEnabled: false,
      },
    );
    expect(rNextDay.snapshot.weather).toBeUndefined();
    const wbNextDay = projectWorldbookEntries({
      ...rev,
      rev_id: 'r5',
      story_time: '2018-10-14 09:00',
      story_day: 41,
      snapshot: rNextDay.snapshot,
    });
    expect(wbNextDay.find((e) => e.id === 'overview')!.content).not.toContain('天时：');
  });

  it('Stage 1、Stage 2 与主 AI 绿灯均准确感知定性好感/立场与标签，且绝不泄露内部数值', () => {
    const snap = createEmptySnapshot();
    const lover = makeNpc('npc_lover', '苏青', {
      gender: 'female',
      romance_mode: 'on',
      attachment_style: 'anxious',
    });
    const friend = makeNpc('npc_friend', '周衡', {
      gender: 'male',
      romance_mode: 'blocked',
    });
    const stranger = makeNpc('npc_stranger', '陆客', { gender: 'male' });
    snap.entities.push(lover, friend, stranger);
    snap.relations.push(
      {
        from_id: 'npc_lover',
        to_id: 'PLAYER',
        summary: '双向倾心',
        affection_value: 88,
        affection_stage: '倾心',
        desire_value: 52,
        desire_stage: '想要',
        formal_title: '恋人',
        tags: ['青梅竹马', '口是心非'],
        modifiers: [],
        history_points: [],
      },
      {
        from_id: 'npc_friend',
        to_id: 'PLAYER',
        summary: '并肩搭档',
        stance_value: 74,
        stance_stage: '交好',
        tags: [],
        modifiers: [],
        history_points: [],
      },
      {
        from_id: 'npc_stranger',
        to_id: 'PLAYER',
        summary: '',
        stance_value: 40,
        stance_stage: '路人',
        tags: [],
        modifiers: [],
        history_points: [],
      },
    );

    const chat = createDefaultChatMeta('c_rel_vis');

    // 1) Stage 1 清楚看到恋爱/立场档位与屏蔽标记，不露数值
    const s1Text = buildStage1Messages({
      chat,
      baseSnapshot: snap,
      previousStoryTime: '2026-05-01 18:00',
      previousStoryDay: 10,
      latestReply: '苏青在楼下等我。',
      userInput: '下楼见她',
    })
      .map((m) => m.content)
      .join('\n');
    expect(s1Text).toContain('恋爱:恋人·倾心');
    expect(s1Text).toContain('立场:交好');
    expect(s1Text).toContain('屏蔽恋爱');
    expect(s1Text).not.toContain('88');

    // 2) Stage 2 焦点人物看到有意义的对主角关系（忽略中性路人防主角重力），不露数值
    const s2Text = buildStage2Turn0Messages({
      chat,
      snapshot: snap,
      storyTime: '2026-05-01 18:00',
      storyDay: 10,
      storyOrder: 1,
      timeSpanHours: 1,
      focusNpcIds: ['npc_lover', 'npc_friend', 'npc_stranger'],
      hotMemories: [],
    })
      .map((m) => m.content)
      .join('\n');
    expect(s2Text).toContain('对主角:恋爱:恋人·倾心,欲:想要,印象:青梅竹马/口是心非');
    expect(s2Text).toContain('对主角:立场:交好');
    expect(s2Text).not.toContain('陆客(id=npc_stranger)｜陆客的身份｜对主角:');
    expect(s2Text).not.toContain('88');

    // 3) 主 AI 绿灯明细包含关系档位、高情欲倾向与关系印象标签
    const rev: Revision = {
      rev_id: 'r1',
      chat_id: 'c_rel_vis',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '2026-05-01 18:00',
      story_day: 10,
      story_order: 1,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: Date.now(),
      snapshot: snap,
    };
    const wb = projectWorldbookEntries(rev);
    const loverCard = wb.find((e) => e.id === 'detail:npc_lover')!.content;
    expect(loverCard).toContain('关系：恋人·倾心（焦虑型）');
    expect(loverCard).toContain('情欲倾向：想要');
    expect(loverCard).toContain('关系印象：青梅竹马、口是心非');
    expect(loverCard).not.toContain('88');
  });

  it('9. 主角性别跨楼持久化、冷启动初始立场、提示词固定枚举护栏与显式 init 恋爱激活及手改阶段', () => {
    // 1) 冷启动提取 protagonist.gender 与对 PLAYER 的亲近初始立场
    const boot = mergeBootstrapOutputs(
      [
        {
          world_baseline_fragment: '海边小镇日常',
          initial_story_time: '2026-09-01 08:00',
          player_location: '老宅 / 客厅',
          protagonist: { gender: 'male', identity: '高中生' },
          regions: [{ name: '老宅', identity_anchor: '家宅' }],
          factions: [],
          npcs: [
            { name: '林姐', gender: 'female', identity_anchor: '同住姐姐', appeared_in_opening: true },
            { name: '林妹', gender: 'female', identity_anchor: '妹妹', appeared_in_opening: true },
          ],
          initial_relations: [
            { from_name: '林姐', to_name: 'PLAYER', relation_type: '姐弟', summary: '自幼相依', stance_stage: '亲近' },
            { from_name: '林妹', to_name: 'PLAYER', relation_type: '兄妹', summary: '平日斗嘴', stance_stage: '亲近' },
          ],
          initial_threads: [],
          initial_metrics: [],
          initial_rumors: [],
        },
      ],
      { playerName: '阿明' },
    );
    expect(boot.snapshot.protagonist?.gender).toBe('male');
    const sisId = boot.snapshot.entities.find((e) => e.name === '林姐')!.entity_id;
    const sisRel0 = boot.snapshot.relations.find((r) => r.from_id === sisId && r.to_id === 'PLAYER')!;
    expect(sisRel0.stance_stage).toBe('亲近');
    expect(sisRel0.stance_value).toBeGreaterThanOrEqual(84);

    // 1.5) 提示词从根上固定选项定义且禁自造词，代码不再用英文近义词表兜底猜词
    const chatCheck = createDefaultChatMeta('c_enum_prompt');
    chatCheck.switches.physiology = true;
    const s1PromptText = buildStage1Messages({
      chat: chatCheck,
      baseSnapshot: boot.snapshot,
      previousStoryTime: '2026-09-01 08:00',
      previousStoryDay: 1,
      latestReply: '晚饭后两人在客厅闲聊。',
      userInput: '聊两句',
    })
      .map((m) => m.content)
      .join('\n');
    expect(s1PromptText).toContain('严格四选一禁自造词或英文');
    expect(s1PromptText).toContain('其余一切日常相处/闲聊/家人朋友邻里互动一律填日常');
    expect(s1PromptText).toContain('绝非与主角二人独处');
    expect(s1PromptText).toContain('绝不报 boundary');
    expect(s1PromptText).toContain('严格选以下之一，禁自造词');

    const zhInteractionOut = Stage1OutputSchema.parse({
      story_time: '2026-09-01 20:00',
      presence_map: [
        { name: '林姐', mode: 'on_scene', interaction_kind: '日常' },
        { name: '林妹', mode: 'on_scene', interaction_kind: 'casual' },
      ],
    });
    expect(zhInteractionOut.presence_map[0].interaction_kind).toBe('private');
    expect(zhInteractionOut.presence_map[1].interaction_kind).toBeUndefined();

    // 2) 后续楼层省略 player_gender 且仅写 private + 显式 romance_events.axis='init'，仍通过异性门禁并准确落入「暧昧」
    const s1Out = Stage1OutputSchema.parse({
      story_time: '2026-09-01 21:00',
      presence_map: [
        { name: '林姐', mode: 'on_scene', interaction_kind: 'private' },
        { name: '林妹', mode: 'on_scene', interaction_kind: 'private' },
      ],
      romance_events: [
        {
          entity_name: '林姐',
          axis: 'init',
          init_affection_stage: '暧昧',
          init_desire_stage: '有性趣',
          evidence: '走廊灯下两人越界贴近',
        },
      ],
    });
    expect(s1Out.presence_map[0].interaction_kind).toBe('private');
    expect(s1Out.presence_map[1].interaction_kind).toBe('private');

    const r1 = applyStage1Output(boot.snapshot, s1Out, {
      chatId: 'c_persist_gender',
      revId: 'r1',
      floor: 1,
      storyTime: '2026-09-01 21:00',
      storyDay: 1,
      storyOrder: 1,
      stanceEnabled: true,
      romanceAuto: true,
      romanceTargetGender: 'opposite',
      playerName: '阿明',
    });
    const sis1 = r1.snapshot.entities.find((e) => e.entity_id === sisId)!;
    const sisRel1 = r1.snapshot.relations.find((r) => r.from_id === sisId && r.to_id === 'PLAYER')!;
    expect(sis1.romance_mode).toBe('on');
    expect(sisRel1.affection_stage).toBe('暧昧');
    expect(sisRel1.desire_stage).toBe('有性趣');

    // 3) 未冷启动性别时，第 1 楼报一次 player_gender，第 2 楼省略也能持久化记住；亲近立场晋升平滑落入朋友而非认识
    const snap2 = createEmptySnapshot();
    const npcB = makeNpc('npc_b', '苏姐', { gender: 'female' });
    snap2.entities.push(npcB);
    snap2.relations.push({
      from_id: 'npc_b',
      to_id: 'PLAYER',
      summary: '老熟人',
      stance_stage: '亲近',
      stance_value: 92,
      tags: [],
      modifiers: [],
      history_points: [],
    });
    const f1 = applyStage1Output(
      snap2,
      Stage1OutputSchema.parse({ story_time: '第1天', player_gender: 'male' }),
      { chatId: 'c2', revId: 'rf1', floor: 1, storyTime: '第1天', storyDay: 1, storyOrder: 1, stanceEnabled: true, romanceAuto: true, romanceTargetGender: 'opposite' },
    );
    expect(f1.snapshot.protagonist?.gender).toBe('male');
    const f2 = applyStage1Output(
      f1.snapshot,
      Stage1OutputSchema.parse({
        story_time: '第2天',
        presence_map: [{ name: '苏姐', mode: 'on_scene', interaction_kind: 'romantic_signal' }],
      }),
      { chatId: 'c2', revId: 'rf2', floor: 2, storyTime: '第2天', storyDay: 2, storyOrder: 2, stanceEnabled: true, romanceAuto: true, romanceTargetGender: 'opposite' },
    );
    expect(f2.snapshot.entities[0].romance_mode).toBe('on');
    expect(f2.snapshot.relations[0].affection_stage).toBe('朋友');

    // 4) 手动调整立场阶段与好感阶段立即同步阶段名和数值
    const revManual: Revision = {
      rev_id: 'rm1',
      chat_id: 'c2',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第2天',
      story_day: 2,
      story_order: 2,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 1,
      snapshot: f2.snapshot,
    };
    const edited = applyManualEntityPatch(revManual, 'npc_b', { affection_stage: '倾心', stance_stage: '交好' });
    const relEdited = edited.snapshot.relations.find((r) => r.from_id === 'npc_b' && r.to_id === 'PLAYER')!;
    expect(relEdited.affection_stage).toBe('倾心');
    expect(relEdited.affection_value).toBe(86);
    expect(relEdited.stance_stage).toBe('交好');
    expect(relEdited.stance_value).toBeGreaterThanOrEqual(68);
  });
});
