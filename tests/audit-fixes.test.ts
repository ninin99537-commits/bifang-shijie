import { describe, expect, it } from 'vitest';
import {
  BootstrapBatchOutputSchema,
  Stage1OutputSchema,
  WorldDeltaSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  type EntityRecord,
  type MemoryRecord,
  type RelationEdge,
  type Revision,
} from '@/storage/schema';
import {
  applyStage1Output,
  applyWorldDelta,
  findEntity,
  parseStoryDay,
  reconcileIncomingMemories,
  refreshRumors,
} from '@/rules/world-rules';
import { applyPhysiologyEvents } from '@/rules/physiology-rules';
import { applyRomanceEvents, applyStanceEvents } from '@/rules/relation-rules';
import { CHRONICLE_INDEX_LIMIT, projectWorldbookEntries } from '@/projection/worldbook';
import { extractJsonObject } from '@/engine/llm-client';
import { buildStage1Messages, buildStage2Turn0Messages } from '@/engine/prompts';
import { mergeBootstrapOutputs } from '@/engine/bootstrap';
import { WorldEngine } from '@/engine/pipeline';
import { MemoryWorldRepository, normalizeRevision } from '@/storage/repository';
import { searchMemoriesHybrid } from '@/memory/hybrid-retriever';
import { syncChatPull, syncChatPush } from '@/storage/sync';
import { createStFilesTransport } from '@/host/st-host';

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
    last_mentioned_day: 17777,
    state: {
      location_region_id: null,
      location_detail: '校园',
      doing: '上课',
      mood_state: '平静',
      next_intent: '回家',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
    ...extra,
  };
}

describe('三视角深度审计修复回归集', () => {
  it('1. 主角人设透传且严禁将玩家本人建档为 NPC', () => {
    const chat = createDefaultChatMeta('c1', '美高');
    const snap = createEmptySnapshot();
    const s1Msgs = buildStage1Messages({
      chat,
      baseSnapshot: snap,
      previousStoryTime: '2018-09-03 08:00',
      previousStoryDay: 17777,
      latestReply: '测试正文',
      userInput: '你好',
      playerName: 'Lim',
      playerPersona: '姓名: Lim\n性别: 男\n对人友善、爱开玩笑',
    });
    expect(s1Msgs[1].content).toContain('【主角档案');
    expect(s1Msgs[1].content).toContain('对人友善、爱开玩笑');

    const s2Msgs = buildStage2Turn0Messages({
      chat,
      snapshot: snap,
      storyTime: '2018-09-03 08:30',
      storyDay: 17777,
      storyOrder: 1,
      timeSpanHours: 0.5,
      playerName: 'Lim',
      playerPersona: '姓名: Lim\n身高: 172',
      focusNpcIds: [],
      hotMemories: [],
    });
    expect(s2Msgs[1].content).toContain('身高: 172');

    const s1Out = Stage1OutputSchema.parse({
      story_time: '2018-09-03 08:10',
      player_location: '',
      new_entities: [
        { name: 'Lim', kind: 'npc', identity_anchor: '玩家本人' },
        { name: '露娜', kind: 'npc', identity_anchor: '同桌女生' },
      ],
    });
    const res = applyStage1Output(snap, s1Out, {
      chatId: 'c1',
      revId: 'r1',
      floor: 1,
      storyTime: '2018-09-03 08:10',
      storyDay: 17777,
      storyOrder: 1,
      stanceEnabled: true,
      playerName: 'Lim',
    });
    expect(res.snapshot.entities.some((e) => e.name === 'Lim')).toBe(false);
    expect(res.snapshot.entities.some((e) => e.name === '露娜')).toBe(true);
    expect(res.playerRegionId).toBeNull();
  });

  it('2. 防剧透铁律：屏蔽保密组织关系、保密记忆、空位置本地传闻，保留最新250条纪要，疑似孕期给无剧透体征', () => {
    const snap = createEmptySnapshot();
    const secretFac: EntityRecord = {
      entity_id: 'fac_sec',
      kind: 'faction',
      name: '暗影议会',
      aliases: [],
      identity_anchor: '地下神秘教团',
      visibility: 'secret',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 17777,
      state: {
        location_region_id: null,
        location_detail: '',
        doing: '密谋',
        mood_state: '',
        next_intent: '',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    };
    const alice = makeNpc('npc_a', '爱丽丝', {
      physiology: {
        applicable: true,
        cycle_length_days: 28,
        cycle_day: 14,
        conception_day: 17730,
        pregnancy_week: 6,
        awareness: '疑似',
        phase: '孕6周',
        last_checked_day: 17777,
      },
    });
    snap.entities.push(secretFac, alice);
    snap.relations.push({
      from_id: 'npc_a',
      to_id: 'fac_sec',
      relation_type: '暗线接头',
      summary: '每晚秘密汇报',
      tags: [],
      modifiers: [
        {
          modifier_id: 'm1',
          label: '效忠暗影议会',
          polarity: 'complex',
          intensity: '大',
          source_story_time: '2018-09-01',
          expires_day: null,
          unresolved: true,
        },
      ],
      history_points: [],
    });
    snap.rumors.push({
      rumor_id: 'rum_local',
      status: 'ripe',
      core_fact: '某地私事',
      mutated_text: '本地局部流言',
      channels: ['reg_other'],
      earliest_reveal_day: 17777,
      ttl_days: 7,
      visibility: 'public',
      origin_region_id: 'reg_other',
      created_day: 17777,
      spread_scope: 'local',
    });

    const rev: Revision = {
      rev_id: 'r1',
      chat_id: 'c1',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '2018-09-03 10:00',
      story_day: 17777,
      story_order: 300,
      floor_content_hash: 'h',
      player_region_id: null, // 玩家未定位
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: Date.now(),
      snapshot: snap,
    };

    const chronicles: MemoryRecord[] = Array.from({ length: CHRONICLE_INDEX_LIMIT + 10 }, (_, i) => ({
      memory_id: `chr_${i}`,
      chat_id: 'c1',
      kind: 'chronicle',
      owner_ids: [],
      entity_ids: [],
      focal_entity_ids: [],
      concepts: [],
      open_hooks: [],
      summary: `纪要条目#${i}`,
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '正面',
      salience: 'normal',
      pinned: false,
      locked: false,
      reveal_order: i + 1,
      created_rev_id: 'r1',
      invalidated_rev_ids: [],
      content_hash: hashText(`chr_${i}`),
      story_time: `Day ${i + 1}`,
      story_day: 17777 + i,
      created_at: i,
    }));
    const secretMem: MemoryRecord = {
      ...chronicles[0],
      memory_id: 'mem_sec',
      kind: 'episodic',
      summary: '绝密幕后阴谋详情',
      visibility: 'secret',
    };

    const entries = projectWorldbookEntries(rev, {
      physiologyEnabled: true,
      chronicleIndex: chronicles,
      recalledMemories: [secretMem],
    });
    const allText = entries.map((e) => e.content).join('\n');
    expect(allText).not.toContain('暗影议会');
    expect(allText).not.toContain('绝密幕后阴谋详情');
    expect(allText).not.toContain('本地局部流言');
    expect(allText).not.toContain('孕6周');
    expect(allText).toContain('经期推迟');

    const chrEntry = entries.find((e) => e.id === 'chronicle_index');
    expect(chrEntry?.content).toContain(`纪要条目#${CHRONICLE_INDEX_LIMIT + 9}`);
    expect(chrEntry?.content).not.toContain('纪要条目#0\n');
  });

  it('3. 时间解析防低精度劫持与0~99年偏移，相对天数防瞬间[错过]，传闻早启日<=1自动校准', () => {
    const isoDay = parseStoryDay('2018-09-03 第1天');
    expect(isoDay).toBeGreaterThan(17000);
    const year50 = parseStoryDay('0050-05-01');
    const year1950 = parseStoryDay('1950-05-01');
    expect(year50).not.toBeNull();
    expect(year1950).not.toBeNull();
    expect(year1950! - year50!).toBeGreaterThan(600_000);

    const refreshed = refreshRumors(
      [
        {
          rumor_id: 'r1',
          status: 'latent',
          core_fact: '测试',
          mutated_text: '测试',
          channels: [],
          earliest_reveal_day: 1,
          ttl_days: 7,
          visibility: 'public',
          created_day: null,
          spread_scope: 'regional',
        },
      ],
      17777,
    );
    expect(refreshed[0].status).toBe('ripe');
    expect(refreshed[0].earliest_reveal_day).toBe(17777);

    // 相对 due_day=3 在 ISO day 17777 下被换算为 17780 而非瞬间过期
    const snap = createEmptySnapshot();
    snap.entities.push(makeNpc('npc_luna', '露娜'));
    const s1 = applyStage1Output(
      snap,
      Stage1OutputSchema.parse({
        story_time: '2018-09-03',
        new_promises: [{ owner_name: '露娜', title: '还书', content: '三天后还书', due_day: 3 }],
      }),
      {
        chatId: 'c1',
        revId: 'r1',
        floor: 1,
        storyTime: '2018-09-03',
        storyDay: 17777,
        storyOrder: 1,
        stanceEnabled: false,
      },
    );
    expect(s1.snapshot.threads[0].due_day).toBe(17780);
    expect(s1.snapshot.threads[0].status).toBe('active');
  });

  it('4. 实体合并全量迁移引用、findEntity跳过归档壳、冻结承诺禁止幕后越权完结、刻度保密性不被覆盖', () => {
    const snap = createEmptySnapshot();
    const prov = makeNpc('npc_prov', '黑衣女子', {
      name_provisional: true,
      state: {
        location_region_id: null,
        location_detail: '巷口',
        doing: '盯梢',
        mood_state: '警惕',
        next_intent: '',
        core_stagnant_rounds: 0,
        changed_fields: ['doing'],
      },
    });
    const real = makeNpc('npc_real', '沈清', { status: 'unintroduced' });
    snap.entities.push(prov, real);
    snap.relations.push({
      from_id: 'npc_prov',
      to_id: 'PLAYER',
      relation_type: '暗中观察',
      summary: '留意主角行踪',
      tags: [],
      modifiers: [],
      history_points: [],
    });
    snap.threads.push({
      thread_id: 'T1',
      kind: 'promise',
      owner_id: 'npc_prov',
      counterparty_ids: ['PLAYER'],
      location_region_id: null,
      title: '约定见面',
      content: '周五晚七点在旧钟楼见',
      frozen: true,
      visibility: 'public',
      status: 'active',
      due_day: 17782,
      last_progress_time: '',
    });
    snap.metrics.push({
      metric_id: 'met_1',
      name: '暗影暴露度',
      kind: 'pressure',
      value: 40,
      trend: 'stable',
      region_id: null,
      faction_id: null,
      visibility: 'secret',
      rationale: '内部机密',
    });

    const s1 = applyStage1Output(
      snap,
      Stage1OutputSchema.parse({
        story_time: '2018-09-03 12:00',
        entity_renames: [{ from_name: '黑衣女子', to_name: '沈清' }],
      }),
      {
        chatId: 'c1',
        revId: 'r2',
        floor: 2,
        storyTime: '2018-09-03 12:00',
        storyDay: 17777,
        storyOrder: 2,
        stanceEnabled: false,
      },
    );
    expect(findEntity(s1.snapshot.entities, '黑衣女子')?.entity_id).toBe('npc_real');
    expect(s1.snapshot.relations.find((r) => r.from_id === 'npc_real')?.summary).toBe('留意主角行踪');
    expect(s1.snapshot.threads[0].owner_id).toBe('npc_real');
    // changed_fields 每轮重置
    expect(s1.snapshot.entities.find((e) => e.entity_id === 'npc_prov')?.state.changed_fields).toEqual([]);

    const delta = WorldDeltaSchema.parse({
      narrative_note: '测试',
      thread_ops: [{ op: 'complete', thread_id: 'T1', result: '幕后越权完结' }],
      metric_ops: [{ name: '暗影暴露度', delta: 10 }],
    });
    const s2 = applyWorldDelta(s1.snapshot, delta, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '2018-09-03 12:00',
      storyDay: 17777,
      storyOrder: 2,
      stanceEnabled: false,
    });
    expect(s2.snapshot.threads[0].status).toBe('active');
    expect(s2.snapshot.metrics[0].visibility).toBe('secret');
    expect(s2.snapshot.metrics[0].value).toBe(50);
  });

  it('5. 生理同日防连掷与孕6周自动转疑似、恋爱负向同义词识别与情欲时间衰减防二次扣减', () => {
    const npc = makeNpc('npc_f', '克洛伊', {
      romance_mode: 'on',
      physiology: {
        applicable: true,
        cycle_length_days: 28,
        cycle_day: 14,
        awareness: '未知',
        last_checked_day: 100,
      },
    });
    // 第一次同房未受孕 (rng=0.99，总概率 30%)，同日第二楼按增量差额补判（4.3%）而非重掷满额 30%；封顶 ×1.3 后不再追加掷骰
    const missNotes1 = applyPhysiologyEvents(
      [npc],
      [{ entity_name: '克洛伊', kind: 'intercourse', protection: '无', count: 1, evidence: '' }],
      100,
      () => 0.99,
    );
    expect(npc.physiology?.last_intercourse_day).toBe(100);
    expect(missNotes1.join('\n')).toContain('未受孕');
    applyPhysiologyEvents(
      [npc],
      [{ entity_name: '克洛伊', kind: 'intercourse', protection: '无', count: 1, evidence: '' }],
      100,
      () => 0.1, // 高于同日差额 4.3%（若错误重掷满额 30% 则会命中）
    );
    expect(npc.physiology?.conception_day ?? null).toBeNull();
    // 累计达到 ×1.3 封顶后，即使 rng=0.001 也不再追加掷骰
    applyPhysiologyEvents(
      [npc],
      [{ entity_name: '克洛伊', kind: 'intercourse', protection: '无', count: 2, evidence: '' }],
      100,
      () => 0.99,
    );
    const cappedNotes = applyPhysiologyEvents(
      [npc],
      [{ entity_name: '克洛伊', kind: 'intercourse', protection: '无', count: 1, evidence: '' }],
      100,
      () => 0.001,
    );
    expect(npc.physiology?.conception_day ?? null).toBeNull();
    expect(cappedNotes.join('\n')).toContain('未追加掷骰');

    // 次日受孕，推进 45 天（6周）应自动由“未知”转“疑似”
    applyPhysiologyEvents(
      [npc],
      [{ entity_name: '克洛伊', kind: 'intercourse', protection: '无', count: 1, evidence: '' }],
      101,
      () => 0.001,
    );
    expect(npc.physiology?.conception_day).toBe(101);
    expect(npc.physiology?.awareness).toBe('未知');
    applyPhysiologyEvents([npc], [], 146, () => 0.5);
    expect(npc.physiology?.pregnancy_week).toBe(6);
    expect(npc.physiology?.awareness).toBe('疑似');

    // 恋爱负向同义词与情欲时间衰减
    const rels = [
      {
        from_id: 'npc_f',
        to_id: 'PLAYER',
        summary: '',
        tags: [],
        modifiers: [],
        history_points: [],
        affection_value: 60,
        affection_stage: '朋友',
        desire_value: 50,
        desire_stage: '想要',
        last_interaction_day: 100,
      },
    ];
    applyRomanceEvents(
      rels,
      [npc],
      [{ entity_name: '克洛伊', axis: 'affection', direction: 'down', type: '激烈争吵', strength: '大', evidence: '吵了一架' }],
      { revId: 'r1', floor: 1, storyTime: 'Day 105', storyDay: 105 },
    );
    expect(rels[0].affection_value!).toBeLessThan(60);
    // 同一天再跑一楼空事件，情欲不再重复扣减
    const desAfterFirst = rels[0].desire_value!;
    applyRomanceEvents(rels, [npc], [], { revId: 'r2', floor: 2, storyTime: 'Day 105', storyDay: 105 });
    expect(rels[0].desire_value).toBe(desAfterFirst);

    // 立场初始化记录 last_interaction_day，20天后能正常触发时间衰减
    const npcStance = makeNpc('npc_s', '凯文');
    const sRels: RelationEdge[] = [];
    applyStanceEvents(
      sRels,
      [npcStance],
      [{ entity_name: '凯文', kind: 'init', init_stage: '亲近', evidence: '' }],
      { revId: 'r1', floor: 1, storyTime: 'Day 10', storyDay: 10 },
    );
    expect(sRels[0].last_interaction_day).toBe(10);
    const initVal = sRels[0].stance_value!;
    applyStanceEvents(sRels, [npcStance], [], { revId: 'r2', floor: 2, storyTime: 'Day 35', storyDay: 35 });
    expect(sRels[0].stance_value!).toBeLessThan(initVal);
  });

  it('6. JSON提取屏蔽思考块花括号、Stage2中断不落盘降级、supersedesId优先于去重', () => {
    const raw = '<think>这里讨论 { "fake": 1 } 的草稿</think>\n```json\n{"story_time":"2018-09-03","ok":true}\n```';
    const parsed = extractJsonObject(raw);
    expect(parsed.ok).toBe(true);
    expect(parsed.fake).toBeUndefined();

    // supersedesId 优先于去重
    const oldMem: MemoryRecord = {
      memory_id: 'm_old',
      chat_id: 'c1',
      kind: 'episodic',
      owner_ids: ['npc_a'],
      entity_ids: ['npc_a'],
      focal_entity_ids: ['npc_a'],
      concepts: [],
      open_hooks: [],
      summary: '爱丽丝准备参加返校节',
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '第1楼',
      salience: 'normal',
      pinned: false,
      locked: false,
      reveal_order: 1,
      created_rev_id: 'r1',
      invalidated_rev_ids: [],
      content_hash: hashText('爱丽丝准备参加返校节'),
      story_time: 'Day 1',
      story_day: 1,
      created_at: 1,
    };
    const newMem: MemoryRecord = {
      ...oldMem,
      memory_id: 'm_new',
      summary: '爱丽丝决定不参加返校节',
      content_hash: hashText('爱丽丝决定不参加返校节'),
      created_rev_id: 'r2',
    };
    const rec = reconcileIncomingMemories(
      [oldMem],
      [{ record: newMem, supersedesId: oldMem.memory_id }],
      'r2',
    );
    expect(rec.toUpsert.find((m) => m.memory_id === 'm_old')?.invalidated_rev_ids).toContain('r2');
    expect(rec.toUpsert.some((m) => m.memory_id === 'm_new')).toBe(true);
  });

  it('7. Stage 2 中断时直接抛出 AbortError 而非静默降级提交', async () => {
    const repo = new MemoryWorldRepository();
    const ctrl = new AbortController();
    const committedRevs: Array<Revision | null> = [];
    const engine = new WorldEngine({
      repo,
      llm: async (req) => {
        if (req.tools) {
          ctrl.abort();
          throw new DOMException('Aborted', 'AbortError');
        }
        return {
          content: JSON.stringify({
            story_time: '2018-09-03 09:00',
            time_span_hours: 1,
            new_entities: [
              { name: '在场甲', kind: 'npc', identity_anchor: '同学' },
              { name: '幕后乙', kind: 'npc', identity_anchor: '社长' },
            ],
            presence_map: [{ name: '在场甲', mode: 'on_scene' }],
          }),
          tool_calls: [],
          usage: { prompt: 10, completion: 10, cached: 0 },
        };
      },
      onWorldCommitted: (rev) => {
        committedRevs.push(rev);
      },
    });
    await expect(
      engine.runRound({
        chatId: 'c_abort',
        floor: 2,
        swipeId: 0,
        latestReply: '在场甲打了招呼。',
        signal: ctrl.signal,
      }),
    ).rejects.toThrow();
    // 中断后绝不提交半成品，只允许回退重同步回本轮前指针(null)
    expect(committedRevs.every((r) => r === null)).toBe(true);
  });

  it('8. 冷启动按 kind 隔离防串型合并、不把未登场 NPC 塞进开场地点', () => {
    const b1 = BootstrapBatchOutputSchema.parse({
      world_baseline_fragment: '校园日常',
      initial_story_time: '2018-09-03 08:00',
      player_location: '李高中 / 教室',
      regions: [{ name: '银星会馆', identity_anchor: '市中心建筑' }],
      factions: [{ name: '银星会馆', identity_anchor: '本地商会', visibility: 'secret' }],
      npcs: [
        { name: 'Lim', identity_anchor: '主角误入', appeared_in_opening: true },
        { name: '远方人物', identity_anchor: '邻城商人', appeared_in_opening: false },
      ],
    });
    const res = mergeBootstrapOutputs([b1], { playerName: 'Lim' });
    expect(res.snapshot.entities.filter((e) => e.name === '银星会馆')).toHaveLength(2);
    expect(res.snapshot.entities.some((e) => e.name === 'Lim')).toBe(false);
    const farNpc = res.snapshot.entities.find((e) => e.name === '远方人物');
    expect(farNpc?.status).toBe('unintroduced');
    expect(farNpc?.state.location_region_id).toBeNull();
  });

  it('9. 跨端同步读写统一扁平路径且同步完整祖先链以保留历史记忆可见性', async () => {
    const store = new Map<string, string>();
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/files/upload') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { name: string; data: string };
        store.set(body.name, Buffer.from(body.data, 'base64').toString('utf8'));
        return new Response(JSON.stringify({ path: `/user/files/${body.name}` }), { status: 200 });
      }
      if (url.startsWith('/user/files/')) {
        const name = decodeURIComponent(url.slice('/user/files/'.length).split('?')[0]);
        const hit = store.get(name);
        if (hit === undefined) return new Response('Not Found', { status: 404 });
        return new Response(hit, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('Bad Request', { status: 400 });
    }) as typeof fetch;

    const transport = createStFilesTransport(mockFetch);
    const repoA = new MemoryWorldRepository();
    const chatA = createDefaultChatMeta('sync_chat', '同步测试');
    await repoA.saveChat(chatA);
    const r1: Revision = {
      rev_id: 'r1',
      chat_id: 'sync_chat',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: 'Day 1',
      story_day: 1,
      story_order: 1,
      floor_content_hash: 'h1',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 100,
      snapshot: createEmptySnapshot(),
    };
    const r2: Revision = { ...r1, rev_id: 'r2', floor: 2, parent_rev_id: 'r1', story_order: 2, created_at: 200 };
    await repoA.saveRevision(r1, true);
    await repoA.saveRevision(r2, true);
    await repoA.upsertMemories([
      {
        memory_id: 'm1',
        chat_id: 'sync_chat',
        kind: 'episodic',
        owner_ids: [],
        entity_ids: [],
        focal_entity_ids: [],
        concepts: [],
        open_hooks: [],
        summary: '第1楼重要历史',
        propagation_path: [],
        source_type: 'witnessed',
        source_detail: '第1楼',
        salience: 'high',
        pinned: false,
        locked: false,
        reveal_order: 1,
        created_rev_id: 'r1',
        invalidated_rev_ids: [],
        content_hash: hashText('第1楼重要历史'),
        story_time: 'Day 1',
        story_day: 1,
        created_at: 100,
      },
    ]);

    const pushed = await syncChatPush(repoA, transport, 'sync_chat');
    expect(pushed.status).toBe('synced');

    // 全新设备 B 拉取（本地无 ChatMeta 也能自动建档并保留 r1→r2 祖先链）
    const repoB = new MemoryWorldRepository();
    const pulled = await syncChatPull(repoB, transport, 'sync_chat');
    expect(pulled.status).toBe('synced');
    const revsB = await repoB.listRevisions('sync_chat');
    expect(revsB.map((r) => r.rev_id)).toEqual(['r1', 'r2']);
    const memsB = await repoB.listMemories('sync_chat', { revIds: new Set(['r1', 'r2']) });
    expect(memsB).toHaveLength(1);
    expect(memsB[0].summary).toBe('第1楼重要历史');
  });

  it('10. 旧版缺字段快照升级规范化 + L3 降级不灌 0 分补全 + 跨端同步保留 ChatMeta 开关', async () => {
    // 10a. 旧快照缺 continuation_points/items/clues/skills 时不崩溃
    const legacyRev = {
      rev_id: 'rev_legacy',
      chat_id: 'c_legacy',
      floor: 3,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '2026-04-01 10:00',
      story_day: 10,
      story_order: 3,
      floor_content_hash: 'h3',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 100,
      snapshot: {
        entities: [],
        metrics: [],
        threads: [],
        relations: [],
        rumors: [],
        disclosure_edges: [],
        place_traces: [],
        last_round_highlights: [],
        last_faction_turn_day: null,
      },
    } as unknown as Revision;
    const norm = normalizeRevision(legacyRev);
    expect(norm.snapshot.items).toEqual([]);
    expect(norm.snapshot.clues).toEqual([]);
    expect(norm.snapshot.skills).toEqual([]);
    expect(norm.snapshot.continuation_points).toEqual([]);

    const repo = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('c_legacy');
    chat.switches.skills = true;
    chat.world_baseline = '测试世界观基线';
    chat.comm_speed = 'ancient';
    await repo.saveChat(chat);
    await repo.saveRevision(legacyRev, true);
    const loaded = await repo.getRevision('rev_legacy');
    expect(loaded?.snapshot.items).toEqual([]);

    // 直接拼装 Stage 1 提示词不会因 undefined.map 崩溃
    const msgs = buildStage1Messages({
      chat,
      baseSnapshot: loaded!.snapshot,
      previousStoryTime: '2026-04-01 10:00',
      previousStoryDay: 10,
      latestReply: '今天无事发生。',
      userInput: '继续',
    });
    expect(msgs.length).toBe(2);

    // 10b. L3 降级时绝不把 <=40 全量补全的 0 分无关记忆灌入返回结果
    const memRelevant: MemoryRecord = {
      memory_id: 'm_rel',
      chat_id: 'c_legacy',
      kind: 'chronicle',
      owner_ids: [],
      entity_ids: [],
      focal_entity_ids: [],
      concepts: ['密室钥匙'],
      open_hooks: [],
      summary: '在书房暗格拿到黄铜密室钥匙',
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '第1楼',
      salience: 'high',
      pinned: false,
      locked: false,
      reveal_order: 1,
      created_rev_id: 'rev_legacy',
      invalidated_rev_ids: [],
      content_hash: hashText('密室钥匙'),
      story_time: 'Day 1',
      story_day: 1,
      created_at: 10,
    };
    const memNoise: MemoryRecord = {
      ...memRelevant,
      memory_id: 'm_noise',
      concepts: ['晚餐'],
      summary: '在食堂吃了一碗普通的阳春面',
      content_hash: hashText('阳春面'),
    };
    const failFetch: typeof fetch = (async () => new Response('rate limit', { status: 429 })) as typeof fetch;
    const hybrid = await searchMemoriesHybrid({
      chatId: 'c_legacy',
      repo,
      allMemories: [memRelevant, memNoise],
      disclosureEdges: [],
      request: {
        query: '黄铜密室钥匙在哪',
        limit: 10,
        max_order: 3,
        ancestor_rev_ids: new Set(['rev_legacy']),
      },
      config: {
        decisions: { baseUrl: 'https://example.com', keysRaw: 'k1', model: 'gemini-2.5-flash' },
      },
      fetchFn: failFetch,
    });
    expect(hybrid.mode).toBe('fallback_local');
    expect(hybrid.hits.map((h) => h.memory.memory_id)).toEqual(['m_rel']);

    // 10c. 跨端同步保留 ChatMeta 开关与 world_baseline / comm_speed
    const files = new Map<string, string>();
    const transport = {
      async readJson<T>(p: string): Promise<T | null> {
        const v = files.get(p);
        return v ? (JSON.parse(v) as T) : null;
      },
      async writeJson(p: string, data: unknown): Promise<void> {
        files.set(p, JSON.stringify(data));
      },
    };
    await syncChatPush(repo, transport, 'c_legacy');
    const repo2 = new MemoryWorldRepository();
    await syncChatPull(repo2, transport, 'c_legacy');
    const pulledChat = await repo2.getChat('c_legacy');
    expect(pulledChat?.switches.skills).toBe(true);
    expect(pulledChat?.world_baseline).toBe('测试世界观基线');
    expect(pulledChat?.comm_speed).toBe('ancient');
  });

  it('11. Stage 2 线索防穿透蓝灯、保密父区/主事方遮蔽、主角状态切换清旧过期锚点与物品终态边界', () => {
    const base = createEmptySnapshot();
    const secretFac: EntityRecord = {
      entity_id: 'fac_sec',
      kind: 'faction',
      name: '黑曜影社',
      aliases: [],
      identity_anchor: '地下密社',
      visibility: 'secret',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 10,
      state: {
        location_region_id: null,
        location_detail: '',
        doing: '',
        mood_state: '',
        next_intent: '',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    };
    const secretParentReg: EntityRecord = {
      ...secretFac,
      entity_id: 'reg_sec_parent',
      kind: 'region',
      name: '暗影地下总坛',
    };
    const publicChildReg: EntityRecord = {
      ...secretFac,
      entity_id: 'reg_pub_child',
      kind: 'region',
      name: '老码头仓库',
      parent_id: 'reg_sec_parent',
      visibility: 'public',
    };
    base.entities.push(secretFac, secretParentReg, publicChildReg);

    // Stage 1 更新地区主事方为保密组织，同步 ruler_faction_id；写入公开线索与发烧状态(明天恢复)
    const s1 = Stage1OutputSchema.parse({
      story_time: '2026-04-10 10:00',
      player_location: '老码头仓库',
      on_scene_updates: [{ name: '老码头仓库', controller: '黑曜影社' }],
      protagonist_update: { status: '轻度发烧', status_until_label: '明天', status_until_day: 11 },
      item_ops: [
        { op: 'upsert', name: '解毒丹', owner: '主角', brief: '急救丸', quantity: 1 },
        { op: 'upsert', name: '信纸', owner: '主角', brief: '密信', status: '未烧毁' },
      ],
      clue_ops: [
        {
          op: 'upsert',
          title: '仓库异响',
          visibility: 'public',
          question: '仓库夜里为何传出齿轮声',
          knowers: ['守夜人'],
          misinformed: ['主角'],
        },
      ],
    });
    const r1 = applyStage1Output(base, s1, {
      chatId: 'c_guard',
      revId: 'r1',
      floor: 1,
      storyTime: '2026-04-10 10:00',
      storyDay: 10,
      storyOrder: 1,
      stanceEnabled: true,
    });
    const childAfter = r1.snapshot.entities.find((e) => e.entity_id === 'reg_pub_child')!;
    expect(childAfter.ruler_faction_id).toBe('fac_sec');
    expect(r1.snapshot.protagonist?.status_until_day).toBe(11);
    expect(r1.snapshot.items.map((x) => x.name)).toEqual(['解毒丹', '信纸']);

    // Stage 2 尝试强推 public 线索、传 null 清空知情者、新建冻结 promise、改写在场心声 → 全部被拦截
    const d2 = WorldDeltaSchema.parse({
      narrative_note: '幕后推进',
      clue_ops: [
        {
          op: 'upsert',
          title: '幕后密谋',
          visibility: 'public',
          question: '黑曜影社准备劫走账本',
          knowers: ['社长'],
        },
        {
          op: 'upsert',
          title: '仓库异响',
          knowers: null,
          confirmed_facts: ['地底有蒸汽管道'],
        },
      ],
      thread_ops: [{ op: 'add', kind: 'promise', title: '伪造约定', content: '幕后硬塞承诺' }],
    });
    const r2 = applyWorldDelta(r1.snapshot, d2, {
      chatId: 'c_guard',
      revId: 'r1',
      floor: 1,
      storyTime: '2026-04-10 10:00',
      storyDay: 10,
      storyOrder: 1,
      stanceEnabled: true,
      allowedOffscreenIds: new Set(),
    });
    expect(r2.snapshot.clues.find((c) => c.title === '幕后密谋')?.visibility).toBe('secret');
    expect(r2.snapshot.clues.find((c) => c.title === '仓库异响')?.knowers).toEqual(['守夜人']);
    expect(r2.snapshot.threads.some((t) => t.kind === 'promise')).toBe(false);

    // 蓝灯不得泄保密父地区名「暗影地下总坛」、保密主事方「黑曜影社」与幕后线索「幕后密谋」
    const wb = projectWorldbookEntries({
      rev_id: 'r1',
      chat_id: 'c_guard',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '2026-04-10 10:00',
      story_day: 10,
      story_order: 1,
      floor_content_hash: 'h',
      player_region_id: 'reg_pub_child',
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 1,
      snapshot: r2.snapshot,
    });
    const fullWb = wb.map((e) => e.content).join('\n');
    expect(fullWb).toContain('所在：老码头仓库');
    expect(fullWb).not.toContain('暗影地下总坛');
    expect(fullWb).not.toContain('黑曜影社');
    expect(fullWb).not.toContain('幕后密谋');

    // 同日主角换新异常状态「右臂骨折」且未填恢复期 → 清掉旧发烧的明天过期日；解毒丹 quantity=0 与信纸显式 op="remove" 正常移除
    const s2 = Stage1OutputSchema.parse({
      story_time: '2026-04-10 15:00',
      player_location: '老码头仓库',
      protagonist_update: { status: '右臂骨折' },
      item_ops: [
        { op: 'upsert', name: '解毒丹', quantity: 0 },
        { op: 'remove', name: '信纸' },
      ],
    });
    const r3 = applyStage1Output(r2.snapshot, s2, {
      chatId: 'c_guard',
      revId: 'r2',
      floor: 2,
      storyTime: '2026-04-10 15:00',
      storyDay: 10,
      storyOrder: 2,
      stanceEnabled: true,
    });
    expect(r3.snapshot.protagonist?.status).toBe('右臂骨折');
    expect(r3.snapshot.protagonist?.status_until_day).toBeNull();
    expect(r3.snapshot.items).toHaveLength(0);
  });

  it('12. 关系边界：单次越界不双扣 crisis_strikes、tags 增量合并保留旧标签、非恋爱决裂不误标恋爱', () => {
    const npc = makeNpc('n1', '沈薇', { romance_mode: 'on' });
    const edge: RelationEdge = {
      from_id: 'n1',
      to_id: 'PLAYER',
      summary: '',
      affection_value: 65,
      affection_stage: '朋友',
      trust_value: 25,
      tags: ['青梅竹马'],
      modifiers: [],
      history_points: [],
    };
    const rels: RelationEdge[] = [edge];
    applyRomanceEvents(
      rels,
      [npc],
      [
        { entity_name: '沈薇', axis: 'boundary', type: '强行越界', strength: '中', evidence: '无视劝阻' },
        { entity_name: '沈薇', axis: 'tags', type: '', tags: ['冷战'], evidence: '争执后冷淡' },
      ],
      { revId: 'r1', floor: 1, storyTime: 'Day 1', storyDay: 1 },
    );
    // 信任 25 - 12 = 13 < 20，但同轮仅记 1 次 strike，不会瞬间从 0 跳 2 击穿 T+2 缓冲
    expect(edge.crisis_strikes).toBe(1);
    expect(edge.tags).toEqual(['青梅竹马', '冷战']);

    // 非恋爱决裂：提示词标为「立场:已决裂」而非「恋爱:已破局」
    const snap = createEmptySnapshot();
    const bro = makeNpc('n2', '陈铁', { romance_mode: 'blocked' });
    snap.entities.push(bro);
    snap.relations.push({
      from_id: 'n2',
      to_id: 'PLAYER',
      summary: '',
      stance_value: 12,
      stance_stage: '对立',
      emotion_state: 'ruptured',
      former_title: '交好',
      tags: [],
      modifiers: [],
      history_points: [],
    });
    const s1Msg = buildStage1Messages({
      chat: createDefaultChatMeta('c_bro'),
      baseSnapshot: snap,
      previousStoryTime: 'Day 1',
      previousStoryDay: 1,
      latestReply: '陈铁冷着脸走过。',
      userInput: '打招呼',
    })
      .map((m) => m.content)
      .join('\n');
    expect(s1Msg).toContain('立场:已决裂(原交好)');
    expect(s1Msg).not.toContain('恋爱:已破局');
  });
});
