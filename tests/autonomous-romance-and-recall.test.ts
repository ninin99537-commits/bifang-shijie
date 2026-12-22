import { describe, expect, it } from 'vitest';
import {
  Stage1OutputSchema,
  WorldDeltaSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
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
  inferPlayerGender,
  matchesRomanceGenderGate,
} from '@/rules/relation-rules';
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
      core_changed_at_time: '第100天',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
    ...extra,
  };
}

describe('自主立场恋爱引擎（含性别定向护栏）与统一召回扩容', () => {
  it('1. 性别定向护栏：男主角默认 opposite 绝不把同性兄弟/公事女性误升恋爱，异性私聊满3轮自然激活', () => {
    const malePersona = '姓名: Lim\n性别: 男\n身高: 172';
    expect(inferPlayerGender(malePersona)).toBe('male');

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

    expect(matchesRomanceGenderGate(kevin, 'opposite', malePersona)).toBe(false);
    expect(matchesRomanceGenderGate(luna, 'opposite', malePersona)).toBe(true);

    // 连续 4 轮：凯文天天私聊+甚至误报暧昧信号、露娜先走公事再走私聊、琳达被屏蔽
    for (let floor = 1; floor <= 4; floor++) {
      const out = Stage1OutputSchema.parse({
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
        playerPersona: malePersona,
      });
      snap = res.snapshot;
      if (floor < 4) {
        // 第 1 轮是公事，前 3 轮累计私聊只有 2 轮，尚未激活
        expect(snap.entities.find((e) => e.entity_id === 'npc_luna')?.romance_enabled).toBeFalsy();
      }
    }

    // 凯文（男）与琳达（已屏蔽）绝不被自动激活；露娜（女）在第 4 轮满 3 次私聊自然激活且承接底子
    expect(snap.entities.find((e) => e.entity_id === 'npc_kevin')?.romance_enabled).toBeFalsy();
    expect(snap.entities.find((e) => e.entity_id === 'npc_blk')?.romance_enabled).toBeFalsy();
    expect(snap.entities.find((e) => e.entity_id === 'npc_luna')?.romance_enabled).toBe(true);
    const lunaRel = snap.relations.find((r) => r.from_id === 'npc_luna' && r.to_id === 'PLAYER');
    expect(lunaRel?.affection_value).toBeGreaterThanOrEqual(16);
  });

  it('2. 卡点门控、同质边际递减、轻浮锁信解锁、有限情绪态期满清除', () => {
    const npc = makeNpc('npc_a', '苏璃', {
      gender: 'female',
      romance_enabled: true,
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

  it('3. 幕后忽视度与防秒分手护栏：失联不足10轮降级为摊牌预警，≥10轮且忽略联系才落锤破局并支持弥补重开', () => {
    const snap = createEmptySnapshot();
    const npc = makeNpc('npc_m', '麦克斯', {
      gender: 'female',
      romance_enabled: true,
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

  it('4. 传闻、公开日程/世界线与场所痕迹统一进入混合召回，蓝灯只留本地3条环境风声与3条紧迫公开日程', async () => {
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
        core_changed_at_time: '第100天',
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
        stagnant_rounds: 0,
      });
    }

    // 写入 1 条场所痕迹
    snap.place_traces.push({
      trace_id: 'trc_1',
      place_key: '旧天文台楼梯间',
      source_entity_id: null,
      description: '铁门锁扣留有新鲜撬痕与半枚泥鞋印',
      expires_day: 105,
    });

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

    // 蓝灯只保底本地最新 3 条传闻 + 最紧迫 3 条公开日程（第 0 条旧传闻不占蓝灯）
    const wb = projectWorldbookEntries(rev, { commSpeed: 'modern' });
    const overview = wb.find((e) => e.id === 'overview')!.content;
    expect(overview).toContain('日常校园风声#9');
    expect(overview).not.toContain('旧天文台地下室');
    expect(overview).toContain('【近期公开日程与事态】');
    expect(overview).toContain('紧迫公开日程#0');
    expect(overview).not.toContain('秋季露天音乐节筹备');
    expect(LOCAL_AMBIENT_RUMOR_LIMIT).toBe(3);
    expect(UPCOMING_PUBLIC_THREAD_LIMIT).toBe(3);

    // 当聊天提到旧天文台胶卷和音乐节吉他手时，混合召回把旧传闻、公开日程与场所痕迹全部精准捞出！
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
    expect(recalledText).toContain('铁门锁扣留有新鲜撬痕');
  });
});
