import { describe, expect, it } from 'vitest';
import {
  applyWorldDelta,
  detectBeliefInflections,
  detectCoLocationCollisions,
  detectMetricCrises,
  resolveConflict,
} from '@/rules/world-rules';
import { mergeBootstrapOutputs } from '@/engine/bootstrap';
import { WorldEngine, stripReplyTags } from '@/engine/pipeline';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  MemoryRecordSchema,
  RelationEdgeSchema,
  WorldDeltaSchema,
  createEmptySnapshot,
  hashText,
  type EntityRecord,
  type MemoryRecord,
} from '@/storage/schema';

function makeEntity(
  id: string,
  name: string,
  kind: EntityRecord['kind'],
  extra?: Partial<EntityRecord>,
): EntityRecord {
  return {
    entity_id: id,
    kind,
    name,
    aliases: [],
    identity_anchor: name,
    locked_fields: [],
    status: 'active',
    last_mentioned_floor: 1,
    last_mentioned_day: 1,
    state: {
      location_region_id: null,
      location_detail: '',
      doing: '',
      mood_state: '',
      next_intent: '',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
    ...extra,
  };
}

describe('Agent 级四大世界仿真机制与宏观刻度收口', () => {
  it('保留 <time_start>/<time_end> 时间坐标，仅剥离 <ink_plan>/<UpdateVariable> 等元块', async () => {
    const repo = new MemoryWorldRepository();
    let seenStage1Prompt = '';
    const engine = new WorldEngine({
      repo,
      llm: async (req) => {
        seenStage1Prompt = req.messages.map((m) => String(m.content ?? '')).join('\n');
        return {
          content: JSON.stringify({ story_time: '2018-09-03 09:18', presence_map: [] }),
          tool_calls: [],
          usage: { prompt: 20, completion: 10, cached: 0 },
        };
      },
    });

    const rawReply = [
      '<ink_plan>大纲秘密不应该进正文</ink_plan>',
      '<time_start>场景时间：2018-09-03 07:32｜地点：二楼英语教室</time_start>',
      '你在走廊里遇见了伊妮德，她正忙着解开卡在门把手上的挂绳。',
      '<time_end>当前时间：2018-09-03 09:18｜地点：综合体育馆东侧门廊</time_end>',
      '<UpdateVariable>_.set("x", 1);</UpdateVariable>',
    ].join('\n');

    await engine.runRound({ chatId: 'c_tags', floor: 2, swipeId: 0, latestReply: rawReply });
    expect(seenStage1Prompt).toContain('2018-09-03 07:32');
    expect(seenStage1Prompt).toContain('2018-09-03 09:18');
    expect(seenStage1Prompt).not.toContain('大纲秘密不应该进正文');
    expect(seenStage1Prompt).not.toContain('_.set');
    expect(stripReplyTags('<ink_plan>x</ink_plan><time_end>09:18</time_end>', ['ink_plan'])).toContain(
      '09:18',
    );
  });

  it('冷启动宏观刻度收口：个人压力自动降格为 personal_plot 时钟，仅同名同类同范围刻度合并且 ≤ 8 条', () => {
    const merged = mergeBootstrapOutputs([
      {
        world_baseline_fragment: '德州小镇高中',
        initial_story_time: '2018-09-03 07:30',
        regions: [{ name: '李高中', aliases: [], identity_anchor: '高中', visibility: 'public' }],
        factions: [],
        npcs: [
          { name: '麦克斯·布莱克', aliases: ['麦克斯'], identity_anchor: '快餐店服务员', appeared_in_opening: false },
          { name: '塞丽娜', aliases: [], identity_anchor: '富家女', appeared_in_opening: true },
        ],
        initial_relations: [],
        initial_threads: [],
        initial_rumors: [],
        initial_metrics: [
          { name: '麦克斯的房租红线', personal_owner: '麦克斯', kind: 'pressure', value: 70, trend: 'rising', visibility: 'public', rationale: '快交不起房租' },
          { name: '塞丽娜的话题热度', personal_owner: '塞丽娜', kind: 'growth', value: 81, trend: 'rising', visibility: 'public', rationale: '发了一条爆火Story' },
          { name: '异类暴露风险', kind: 'pressure', value: 32, trend: 'rising', visibility: 'secret', rationale: '狼人与异能线索' },
          { name: '超自然失控风险', kind: 'pressure', value: 40, trend: 'rising', visibility: 'secret', rationale: '念力波动' },
          { name: '魔法暴露风险', kind: 'pressure', value: 35, trend: 'rising', visibility: 'secret', rationale: '咒术风险' },
          { name: '异类暴露风险', kind: 'pressure', value: 36, trend: 'rising', visibility: 'secret', rationale: '新目击' },
          { name: '校园违禁品流通活跃度', kind: 'pressure', value: 65, trend: 'rising', visibility: 'public', rationale: '电子烟泛滥' },
          { name: '驻校警巡查强度', kind: 'pressure', value: 50, trend: 'rising', visibility: 'public', rationale: '开学季抽查' },
        ],
      },
    ]);

    // 个人级刻度不进 metrics，而是降格成对应 NPC 的 personal_plot 进度时钟
    expect(merged.snapshot.metrics.some((m) => m.name.includes('麦克斯'))).toBe(false);
    expect(merged.snapshot.metrics.some((m) => m.name.includes('塞丽娜'))).toBe(false);
    const maxThread = merged.snapshot.threads.find((t) => t.title === '麦克斯的房租红线');
    expect(maxThread?.kind).toBe('personal_plot');
    expect(maxThread?.clock_steps).toBe(6);

    // 相似名称依然是不同的刻度，只有明确沿用同名同类同可见性的项才归并。
    const secretMetrics = merged.snapshot.metrics.filter((m) => m.visibility === 'secret');
    expect(secretMetrics).toHaveLength(3);
    expect(secretMetrics.find((m) => m.name === '异类暴露风险')).toMatchObject({ value: 36, rationale: expect.stringContaining('新目击') });
    expect(secretMetrics.find((m) => m.name === '超自然失控风险')?.rationale).toContain('念力波动');
    expect(merged.snapshot.metrics.length).toBeLessThanOrEqual(8);
  });

  it('Concordia 冲突裁决、Smallville 碰撞雷达、Lunar 信念拐点与 CK3 危机引爆冷却闭环', () => {
    const snap = createEmptySnapshot();
    const officer = makeEntity('npc_rod', '罗德里格斯警官', 'npc', {
      state: {
        location_region_id: 'reg_pool',
        location_detail: '校内旧泳池更衣室',
        doing: '排查储物柜',
        mood_state: '警惕',
        next_intent: '抓现行',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    const gang = makeEntity('fac_iron', '铁盒场地帮', 'faction', {
      leverage: '场地控制、发电机、预警群与本地帮派人手',
      state: {
        location_region_id: 'reg_pool',
        location_detail: '校内旧泳池更衣室',
        doing: '转移违禁品',
        mood_state: '紧绷',
        next_intent: '保住货源',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    const blair = makeEntity('npc_blair', '布莱尔', 'npc', {
      state: {
        location_region_id: 'reg_school',
        location_detail: '主教学楼',
        doing: '整理笔记',
        mood_state: '压抑',
        next_intent: '夺回焦点',
        current_goal: '维持拉拉队优等生地位',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    snap.entities.push(officer, gang, blair);
    snap.relations.push({
      from_id: 'npc_rod',
      to_id: 'fac_iron',
      relation_type: '对立',
      summary: '追查地下交易网',
      tags: [],
      modifiers: [
        {
          modifier_id: 'mod_1',
          label: '旧泳池暗线冲突',
          polarity: 'negative',
          intensity: '大',
          source_story_time: '第1天',
          unresolved: true,
        },
      ],
      history_points: [],
    });
    snap.metrics.push({
      metric_id: 'met_drug',
      name: '校园违禁品流通活跃度',
      kind: 'pressure',
      value: 84,
      trend: 'rising',
      region_id: null,
      faction_id: null,
      visibility: 'public',
      rationale: '派对前需求暴涨',
    });

    // 1. 冲突裁决：拦截虚构幽灵实体；真实双方按筹码 + 骰子裁定
    const badVerdict = resolveConflict(snap, {
      initiator_id: '幽灵路人',
      target_id: 'fac_iron',
      stakes: '抢货',
    });
    expect(badVerdict.ok).toBe(false);

    const winVerdict = resolveConflict(
      snap,
      { initiator_id: 'fac_iron', target_id: 'npc_rod', stakes: '旧泳池储物柜控制权', initiator_edge: 'advantage' },
      () => 0.1,
    );
    expect(winVerdict.ok).toBe(true);
    expect(winVerdict.outcome).toBe('发起方得手');

    // 2. 时空碰撞雷达：发现罗德里格斯警官 × 铁盒场地帮同在校内旧泳池更衣室
    const collisions = detectCoLocationCollisions(snap, ['npc_rod', 'npc_blair']);
    expect(collisions.some((c) => c.place === '校内旧泳池更衣室' && c.actors.length === 2)).toBe(true);

    // 3. 信念结晶拐点：布莱尔累计 2 条 reflection 触发目标质变授权
    const reflections: MemoryRecord[] = [1, 2].map((n) => ({
      memory_id: `ref_${n}`,
      chat_id: 'c1',
      kind: 'reflection',
      owner_ids: ['npc_blair'],
      entity_ids: ['npc_blair'],
      focal_entity_ids: ['npc_blair'],
      concepts: [],
      open_hooks: [],
      propagation_path: [],
      summary: `第${n}次被塞丽娜当众抢走风头，不再忍耐`,
      source_type: 'inferred',
      source_detail: '幕后反思',
      salience: 'high',
      pinned: false,
      locked: false,
      reveal_order: n,
      created_rev_id: 'r1',
      invalidated_rev_ids: [],
      content_hash: hashText(`ref_${n}`),
      story_time: '第1天',
      story_day: 10,
      created_at: n,
    }));
    const inflections = detectBeliefInflections(snap, reflections, ['npc_blair']);
    expect(inflections).toHaveLength(1);
    expect(inflections[0].name).toBe('布莱尔');

    // 4. 宏观危机引爆令（pressure >= 80）+ 泄压回调记录冷却日防连环爆 + 拦截 Stage 2 新建个人刻度
    const crises = detectMetricCrises(snap.metrics, 10, 'living');
    expect(crises).toHaveLength(1);
    expect(crises[0].name).toBe('校园违禁品流通活跃度');

    const delta = WorldDeltaSchema.parse({
      narrative_note: '全校突击搜查爆发，违禁品市场转入蛰伏',
      metric_ops: [
        { metric_id: 'met_drug', name: '校园违禁品流通活跃度', kind: 'pressure', delta: -30, rationale: '突击搜查后短暂降温' },
        { name: '布莱尔的嫉妒值', personal_owner: '布莱尔', kind: 'pressure', value: 75, rationale: '个人情绪不应进宏观大盘' },
      ],
    });
    const afterBurst = applyWorldDelta(snap, delta, {
      chatId: 'c1',
      revId: 'r2',
      floor: 4,
      storyTime: '第10天',
      storyDay: 10,
      storyOrder: 2,
      stanceEnabled: true,
    });
    const drugMetric = afterBurst.snapshot.metrics.find((m) => m.metric_id === 'met_drug')!;
    expect(drugMetric.value).toBe(54);
    expect(drugMetric.last_burst_day).toBe(10);
    expect(afterBurst.snapshot.metrics.some((m) => m.name.includes('布莱尔'))).toBe(false);
    expect(afterBurst.notes.some((n) => n.includes('危机爆发泄压'))).toBe(true);
    expect(afterBurst.notes.some((n) => n.includes('个人刻度拦截'))).toBe(true);

    // 冷却期内（第 11 天即使拉回 85）不会立刻连环爆
    const coolingMetrics = [{ ...drugMetric, value: 85 }];
    expect(detectMetricCrises(coolingMetrics, 11, 'living')).toHaveLength(0);
    expect(detectMetricCrises(coolingMetrics, 13, 'living')).toHaveLength(1);
  });

  it('同地第四人有未还的人情时优先考虑这对人，双方无需对立', () => {
    const snap = createEmptySnapshot();
    for (const name of ['小乔', '小文', '小方', '小宁']) {
      const npc = makeEntity(name, name, 'npc');
      npc.state.location_detail = '校报编辑室';
      snap.entities.push(npc);
    }
    snap.relations.push({
      from_id: '小宁', to_id: '小文', relation_type: '同事', summary: '', tags: [], history_points: [],
      modifiers: [{ modifier_id: 'm', label: '帮忙顶班', source_story_time: '昨天', polarity: 'positive', intensity: '小', unresolved: true }],
    });
    const [first] = detectCoLocationCollisions(snap, snap.entities.map((e) => e.entity_id));
    expect(first.actors.map((e) => e.id).sort()).toEqual(['小宁', '小文'].sort());
    expect(first.tension).toContain('帮忙顶班');
  });

  it('异地搭档优先处理共同事务，已从别处听过的消息不再提示转告', () => {
    const snap = createEmptySnapshot();
    const [a, b, c] = ['小乔', '小文', '小宁'].map((name) => makeEntity(name, name, 'npc'));
    snap.entities.push(a, b, c);
    for (const other of [b, c]) {
      snap.relations.push(RelationEdgeSchema.parse({ from_id: a.name, to_id: other.name, relation_type: '同事' }));
    }
    const notice = MemoryRecordSchema.parse({
      memory_id: 'mem_roster', chat_id: 'c1', summary: '小宁调班获批', source_type: 'witnessed',
      owner_ids: [a.name], entity_ids: [c.name], created_rev_id: 'r1', content_hash: 'roster', created_at: 1,
    });
    const context = { focusNpcIds: [a.name], hotMemories: [notice], knownMemories: [notice] };
    const first = () => detectCoLocationCollisions(snap, [a.name, b.name, c.name], 1, false, context)[0];
    expect(first().tension).toContain('小乔知悉mem_roster');
    context.knownMemories.push({ ...notice, memory_id: 'mem_heard', origin_memory_id: notice.memory_id, owner_ids: [c.name], source_type: 'told' });
    snap.threads.push({
      thread_id: 'T1', kind: 'personal_plot', owner_id: a.name, counterparty_ids: [c.name],
      title: '补齐周末排班', content: '周末排班', frozen: false, location_region_id: null,
      status: 'active', visibility: 'secret', due_day: null, last_progress_time: '第1天',
    });
    expect(first().tension).toContain('共同牵涉T1');
    expect(first().tension).not.toContain('mem_roster');
  });

  it('Stage 2 端到端链路：注入碰撞雷达/危机引爆令并执行 resolve_conflict 工具', async () => {
    const repo = new MemoryWorldRepository();
    let call = 0;
    let stage2Turn0Text = '';
    const engine = new WorldEngine({
      repo,
      rng: () => 0.15,
      llm: async (req) => {
        call++;
        if (call === 1) {
          return {
            content: JSON.stringify({
              story_time: '第1天 10:00',
              player_location: '教学楼',
              presence_map: [],
              new_entities: [
                { name: '罗德里格斯', kind: 'npc', identity_anchor: '驻校警', location_detail: '旧泳池更衣室' },
                { name: '铁盒帮', kind: 'faction', identity_anchor: '地下组织', location_detail: '旧泳池更衣室' },
              ],
            }),
            tool_calls: [],
            usage: { prompt: 100, completion: 50, cached: 0 },
          };
        }
        if (call === 2) {
          stage2Turn0Text = req.messages.map((m) => String(m.content ?? '')).join('\n');
          return {
            content: '',
            tool_calls: [
              {
                id: 'tc_conf',
                type: 'function',
                function: {
                  name: 'resolve_conflict',
                  arguments: JSON.stringify({
                    initiator_id: '罗德里格斯',
                    target_id: '铁盒帮',
                    stakes: '突击查抄旧泳池储物柜',
                    initiator_edge: 'even',
                    risk_level: 'mid',
                  }),
                },
              },
            ],
            usage: { prompt: 200, completion: 40, cached: 0 },
          };
        }
        return {
          content: '',
          tool_calls: [
            {
              id: 'tc_done',
              type: 'function',
              function: {
                name: 'commit_world_delta',
                arguments: JSON.stringify({
                  narrative_note: '1. 罗德里格斯在旧泳池截获铁盒帮一批烟弹\\n2. 铁盒帮被迫收缩',
                  entity_updates: [{ name: '铁盒帮', visibility: 'secret' }],
                  social_relation_ops: [
                    { from_name: '罗德里格斯', to_name: 'Lim', relation_type: '留意', summary: '记住了这个新生' },
                  ],
                }),
              },
            },
          ],
          usage: { prompt: 260, completion: 40, cached: 180 },
        };
      },
    });

    const chat = await engine.ensureChat('c_e2e_agent');
    chat.switches.faction_turn = true;
    await repo.saveChat(chat);
    const res = await engine.runRound({
      chatId: chat.chat_id,
      floor: 2,
      swipeId: 0,
      playerName: 'Lim',
      latestReply: '上午课间，校园里风平浪静。',
    });
    expect(stage2Turn0Text).toContain('【时空碰撞雷达');
    expect(stage2Turn0Text).toContain('旧泳池更衣室');
    expect(res.trace.stage2_turns[0].calls[0].name).toBe('resolve_conflict');
    expect(res.trace.stage2_turns[0].calls[0].summary).toContain('发起方得手');
    expect(res.revision.snapshot.entities.find((e) => e.name === '铁盒帮')?.visibility).not.toBe('secret');
    expect(res.revision.snapshot.relations.some((r) => r.to_id === 'PLAYER' && r.relation_type === '留意')).toBe(
      true,
    );
    expect(res.scene?.narrative_markdown).toContain('罗德里格斯对主角 → 关系更新：记住了这个新生');
    expect(res.scene?.narrative_markdown).not.toContain('铁盒帮被迫收缩');
  });
});
