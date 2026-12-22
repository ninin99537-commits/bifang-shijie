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
import { MemoryWorldRepository } from '@/storage/repository';
import { createStFilesTransport, syncChatPull, syncChatPush } from '@/storage/sync';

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
      core_changed_at_time: '2018-09-03 08:00',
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
      player_location: '未知',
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
        core_changed_at_time: '',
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
        warnings: [],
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
      invalidated_rev_id: null,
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
        core_changed_at_time: '',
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
      stagnant_rounds: 0,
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
      romance_enabled: true,
      physiology: {
        applicable: true,
        cycle_length_days: 28,
        cycle_day: 14,
        awareness: '未知',
        last_checked_day: 100,
        warnings: [],
      },
    });
    // 第一次同房未受孕 (rng=0.99)，同日第二楼再次调用应因 last_intercourse_day === 100 跳过
    applyPhysiologyEvents(
      [npc],
      [{ entity_name: '克洛伊', kind: 'intercourse', protection: '无', count: 1, evidence: '' }],
      100,
      () => 0.99,
    );
    expect(npc.physiology?.last_intercourse_day).toBe(100);
    applyPhysiologyEvents(
      [npc],
      [{ entity_name: '克洛伊', kind: 'intercourse', protection: '无', count: 1, evidence: '' }],
      100,
      () => 0.001, // 即使必然命中也必须被同日锁拦截
    );
    expect(npc.physiology?.conception_day ?? null).toBeNull();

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
      [{ entity_name: '克洛伊', axis: 'affection', type: '激烈争吵', strength: '大', evidence: '吵了一架' }],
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

  it('6. JSON提取屏蔽思考块花括号、Stage2中断不落盘降级、supersedesHint优先于去重', () => {
    const raw = '<think>这里讨论 { "fake": 1 } 的草稿</think>\n```json\n{"story_time":"2018-09-03","ok":true}\n```';
    const parsed = extractJsonObject(raw);
    expect(parsed.ok).toBe(true);
    expect(parsed.fake).toBeUndefined();

    // supersedesHint 优先于去重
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
      invalidated_rev_id: null,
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
      [{ record: newMem, supersedesHint: '准备参加返校节' }],
      'r2',
    );
    expect(rec.toUpsert.find((m) => m.memory_id === 'm_old')?.invalidated_rev_id).toBe('r2');
    expect(rec.toUpsert.some((m) => m.memory_id === 'm_new')).toBe(true);
  });

  it('7. Stage 2 中断时直接抛出 AbortError 而非静默降级提交', async () => {
    const repo = new MemoryWorldRepository();
    const ctrl = new AbortController();
    let committed = 0;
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
      onWorldCommitted: () => {
        committed++;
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
    expect(committed).toBe(0);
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
        invalidated_rev_id: null,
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
});
