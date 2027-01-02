import { describe, expect, it, vi } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  createDefaultChatMeta,
  createEmptySnapshot,
  LlmPresetSchema,
  makeId,
  RevisionSchema,
  type EntityRecord,
  type MemoryRecord,
  type Revision,
} from '@/storage/schema';
import { WorldEngine } from '@/engine/pipeline';
import { runWorldBootstrap } from '@/engine/bootstrap';
import { createOpenAiCaller, type LlmCaller } from '@/engine/llm-client';
import { applyPhysiologyEvents } from '@/rules/physiology-rules';
import { applyStage1Output, applyWorldDelta, clampStoryTime } from '@/rules/world-rules';
import { applyManualEntityPatch } from '@/engine/manual-ops';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { createDirectorReader, createWorldReadAPI } from '@/director-bridge/api';
import { clearRetrieverCaches, DecisionKeyPool, searchMemoriesHybrid } from '@/memory/hybrid-retriever';
import { planWorldbookDiff, subscribeHostEvents } from '@/host/st-host';

function makeNpc(id: string, name: string, extra: Partial<EntityRecord> = {}): EntityRecord {
  return {
    entity_id: id,
    kind: 'npc',
    name,
    aliases: [],
    identity_anchor: `${name}的身份`,
    status: 'active',
    visibility: 'public',
    locked_fields: [],
    last_mentioned_floor: 1,
    last_mentioned_day: 1,
    state: {
      location_region_id: 'reg_1',
      location_detail: '茶棚',
      doing: '煮茶',
      mood_state: '平静',
      next_intent: '整理账本',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
    ...extra,
  };
}

function makeMem(id: string, summary: string, extra: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    memory_id: id,
    chat_id: 'chat_1',
    kind: 'chronicle',
    owner_ids: ['npc_1'],
    entity_ids: ['npc_1'],
    focal_entity_ids: ['npc_1'],
    concepts: ['旧账'],
    open_hooks: [],
    summary,
    full_text: summary,
    propagation_path: [],
    source_type: 'witnessed',
    source_detail: '第 1 楼现场',
    visibility: 'public',
    salience: 'normal',
    pinned: false,
    locked: false,
    reveal_order: 1,
    created_rev_id: 'rev_1',
    invalidated_rev_ids: [],
    content_hash: id,
    story_time: '第1天 10:00',
    story_day: 1,
    created_at: 1000,
    ...extra,
  };
}

describe('Batch 3-6 核心回归测试', () => {
  it('Stage 1 返回无已知字段的空壳 JSON 时拒绝静默吞掉，自动重试并成功落盘', async () => {
    const repo = new MemoryWorldRepository();
    let stage1Calls = 0;
    const llm: LlmCaller = vi.fn(async (req) => {
      if (!req.tools?.length) {
        stage1Calls++;
        if (stage1Calls === 1) {
          return {
            content: JSON.stringify({ unrelated_garbage: true }),
            tool_calls: [],
            usage: { prompt: 100, completion: 10, cached: 0 },
          };
        }
        return {
          content: JSON.stringify({
            story_time: '第1天 14:00',
            player_location: '青石镇',
            presence_map: [],
            new_entities: [
              { kind: 'npc', name: '沈砚', identity_anchor: '账房', location_detail: '茶棚' },
            ],
            on_scene_updates: [],
            chronicle: { summary: '初遇沈砚于青石镇茶棚' },
          }),
          tool_calls: [],
          usage: { prompt: 100, completion: 50, cached: 0 },
        };
      }
      return {
        content: '',
        tool_calls: [
          {
            id: 'c1',
            type: 'function' as const,
            function: {
              name: 'commit_world_delta',
              arguments: JSON.stringify({ narrative_note: '无实质变动' }),
            },
          },
        ],
        usage: { prompt: 100, completion: 20, cached: 0 },
      };
    });

    const engine = new WorldEngine({ repo, llm });
    const res = await engine.runRound({
      chatId: 'chat_s1_retry',
      floor: 1,
      swipeId: 0,
      latestReply: '青石镇茶棚里，沈砚抬头看了一眼。',
      userInput: '我走进茶棚。',
    });

    expect(stage1Calls).toBe(2);
    expect(res.revision.stage1_ok).toBe(true);
    expect(res.revision.snapshot.entities.some((e) => e.name === '沈砚')).toBe(true);
  });

  it('Plan A：Stage 2 幕后热检与 query_memory 跳过 L3 精排，绝不调用 Gemini Decisions 接口', async () => {
    const repo = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('chat_plan_a', 'Plan A');
    const snap = createEmptySnapshot();
    snap.entities.push(
      {
        entity_id: 'reg_1',
        kind: 'region',
        name: '青石镇',
        aliases: [],
        identity_anchor: '河港',
        status: 'active',
        visibility: 'public',
        locked_fields: [],
        last_mentioned_floor: 1,
        last_mentioned_day: 1,
        state: {
          location_region_id: null,
          location_detail: '青石镇',
          doing: '',
          mood_state: '',
          next_intent: '',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      },
      makeNpc('npc_off', '林薇', {
        state: {
          location_region_id: 'reg_1',
          location_detail: '医馆',
          doing: '抄录药方',
          mood_state: '谨慎',
          next_intent: '藏好旧账',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      }),
    );
    const rev0: Revision = {
      rev_id: 'rev_0',
      chat_id: 'chat_plan_a',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第1天 10:00',
      story_day: 1,
      story_order: 1,
      floor_content_hash: 'h0',
      player_region_id: 'reg_1',
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 1000,
      snapshot: snap,
    };
    chat.head_rev_id = rev0.rev_id;
    await repo.saveChat(chat);
    await repo.saveRevision(rev0, true);
    await repo.upsertMemories([
      makeMem('m1', '林薇在医馆后院藏起旧账', {
        chat_id: 'chat_plan_a',
        created_rev_id: 'rev_0',
        owner_ids: ['npc_off'],
        entity_ids: ['npc_off'],
      }),
    ]);

    const fetchSpy = vi.fn(async () => {
      throw new Error('Stage 2 不应调用任何 L3 Decisions 网络接口');
    });

    let stage2Turn = 0;
    const llm: LlmCaller = vi.fn(async (req) => {
      if (!req.tools?.length) {
        return {
          content: JSON.stringify({
            story_time: '第1天 14:00',
            time_span_hours: 4,
            player_location: '青石镇',
            presence_map: [],
            on_scene_updates: [],
          }),
          tool_calls: [],
          usage: { prompt: 100, completion: 30, cached: 0 },
        };
      }
      stage2Turn++;
      if (stage2Turn === 1) {
        return {
          content: '',
          tool_calls: [
            {
              id: 'tc_q',
              type: 'function' as const,
              function: {
                name: 'query_memory',
                arguments: JSON.stringify({ query: '林薇 旧账' }),
              },
            },
          ],
          usage: { prompt: 200, completion: 20, cached: 0 },
        };
      }
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc_c',
            type: 'function' as const,
            function: {
              name: 'commit_world_delta',
              arguments: JSON.stringify({
                narrative_note: '林薇在医馆清点旧账',
                entity_updates: [{ name: '林薇', doing: '把旧账转移到夹层' }],
              }),
            },
          },
        ],
        usage: { prompt: 220, completion: 40, cached: 180 },
      };
    });

    const engine = new WorldEngine({
      repo,
      llm,
      memoryConfig: {
        decisions: {
          baseUrl: 'https://generativelanguage.googleapis.com',
          keysRaw: 'fake-key-1',
          model: 'gemini-2.5-flash',
          minScore: 1.8,
        },
      },
      fetchFn: fetchSpy as unknown as typeof fetch,
    });

    const res = await engine.runRound({
      chatId: 'chat_plan_a',
      floor: 2,
      swipeId: 0,
      latestReply: '下午我在渡口散步四个小时。',
      userInput: '去渡口转转。',
    });

    expect(res.revision.stage2_status).toBe('ok');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('L3 并发批处理局部失败时保留其余成功批次，不整轮作废', async () => {
    clearRetrieverCaches();
    const repo = new MemoryWorldRepository();
    const mems: MemoryRecord[] = Array.from({ length: 24 }, (_, i) =>
      makeMem(`m_${i}`, `青石镇旧账线索编号 ${i}，涉及渡口船运`, {
        reveal_order: i + 1,
        created_at: 1000 + i,
      }),
    );

    let callIdx = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      callIdx++;
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        input?: string;
        questions?: Record<string, unknown>;
      };
      // 第 1 批（包含编号 0）及其重试均返回 500，第 2 批成功返回高分命中
      if (String(parsed.input ?? '').includes('编号 0，')) {
        return new Response('Internal Error', { status: 500 });
      }
      const answers: Record<string, { score: number; confidence: number }> = {};
      const qKeys = Object.keys(parsed.questions ?? {});
      if (qKeys[0]) answers[qKeys[0]] = { score: 3, confidence: 0.95 };
      return new Response(JSON.stringify({ answers }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const res = await searchMemoriesHybrid({
      chatId: 'chat_l3_partial',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: {
        query: '青石镇旧账渡口船运',
        limit: 6,
        max_order: 100,
        ancestor_rev_ids: new Set(['rev_1']),
      },
      config: {
        decisions: {
          baseUrl: 'https://generativelanguage.googleapis.com',
          keysRaw: 'key-a\nkey-b',
          model: 'gemini-2.5-flash',
          minScore: 1.8,
        },
      },
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(callIdx).toBeGreaterThanOrEqual(2);
    expect(res.mode).toBe('degraded_no_l2');
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.degrade_reasons.some((r) => r.includes('已保留其余批次结果'))).toBe(true);
  });

  it('生理规则：同一天先有保护后无保护时，必须按最高风险的无保护事件判定受孕', () => {
    const npc = makeNpc('npc_f', '林薇', {
      gender: 'female',
      physiology: {
        applicable: true,
        cycle_length_days: 28,
        cycle_day: 14,
        phase: '排卵期',
        conception_day: null,
        awareness: '未知',
        last_checked_day: 10,
      },
    });
    // 固定 rng = 0.1（小于排卵期无保护概率 0.30，大于避孕套保护概率 0.015）：
    // 若错误跳过第二条无保护事件则不会受孕；按最高风险评估则必然受孕
    const clone = structuredClone(npc);
    applyPhysiologyEvents(
      [clone],
      [
        { entity_name: '林薇', kind: 'intercourse', protection: '避孕套', count: 1, evidence: '第一回有措施' },
        { entity_name: '林薇', kind: 'intercourse', protection: '无', count: 1, evidence: '第二回未做措施' },
      ],
      10,
      () => 0.1,
    );
    expect(clone.physiology?.conception_day).toBe(10);
  });

  it('世界书投影：绿灯不重复蓝灯已写近况，且主事方/物品/线索严密隔离保密实体', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(
      {
        entity_id: 'reg_1',
        kind: 'region',
        name: '青石镇',
        aliases: [],
        identity_anchor: '漕运小镇',
        controller: '影阁',
        ruler_faction_id: 'fac_secret',
        situation: '戒严中',
        status: 'active',
        visibility: 'public',
        locked_fields: [],
        last_mentioned_floor: 2,
        last_mentioned_day: 2,
        state: {
          location_region_id: null,
          location_detail: '青石镇',
          doing: '',
          mood_state: '',
          next_intent: '',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      },
      {
        entity_id: 'fac_secret',
        kind: 'faction',
        name: '影阁',
        aliases: [],
        identity_anchor: '幕后暗桩组织',
        status: 'active',
        visibility: 'secret',
        locked_fields: [],
        last_mentioned_floor: 2,
        last_mentioned_day: 2,
        state: {
          location_region_id: 'reg_1',
          location_detail: '暗室',
          doing: '密谋',
          mood_state: '',
          next_intent: '',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      },
      makeNpc('npc_pub', '沈砚', {
        appearance: '青衫高挑',
        state: {
          location_region_id: 'reg_1',
          location_detail: '渡口茶棚',
          doing: '核对湿透货单',
          mood_state: '警惕',
          next_intent: '暗查黑账',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      }),
    );
    snap.items.push({
      item_id: makeId('itm'),
      name: '青铜密匙',
      aliases: ['匙'],
      owner: '影阁',
      location: '影阁密库',
      brief: '刻有徽记的钥匙',
      detail: '可以打开旧船坞暗门',
    });
    snap.clues.push({
      clue_id: makeId('clu'),
      title: '失踪卷宗',
      kind: 'clue',
      visibility: 'public',
      question: '三年前卷宗去向',
      related_names: ['沈砚'],
      knowers: ['沈砚', '影阁'],
      misinformed: ['影阁'],
      confirmed_facts: [],
    });

    const rev: Revision = {
      rev_id: 'rev_wb',
      chat_id: 'chat_wb',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第2天 12:00',
      story_day: 2,
      story_order: 2,
      floor_content_hash: 'hw',
      player_region_id: 'reg_1',
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 2000,
      snapshot: snap,
    };

    const entries = projectWorldbookEntries(rev, { stanceEnabled: true });
    const overview = entries.find((e) => e.id === 'overview')!;
    const cluesEntry = entries.find((e) => e.id === 'clues')!;
    const npcDetail = entries.find((e) => e.id === 'detail:npc_pub')!;
    const itemDetail = entries.find((e) => e.id.startsWith('detail:item:'))!;

    // 蓝灯与线索均不得泄露保密组织名「影阁」
    expect(overview.content).not.toContain('影阁');
    expect(cluesEntry.content).not.toContain('影阁');
    // 活跃 NPC 绿灯不再重复蓝灯里的 位置 / 在做 / 打算
    expect(npcDetail.content).not.toContain('位置：');
    expect(npcDetail.content).not.toContain('在做：');
    expect(npcDetail.content).not.toContain('打算：');
    expect(npcDetail.content).toContain('外貌：青衫高挑');
    // 物品绿灯过滤掉单字别名「匙」
    expect(itemDetail.keys).toContain('青铜密匙');
    expect(itemDetail.keys).not.toContain('匙');
  });

  it('导演读者共享同一次分支扫描，空配置与未配置都按指定人物查询，结果互不污染', async () => {
    const repo = new MemoryWorldRepository();
    const rev = RevisionSchema.parse({
      chat_id: 'chat_1', rev_id: 'rev_1', story_order: 2, floor: 2, created_at: 1,
      snapshot: { entities: [makeNpc('npc_1', '林青'), makeNpc('npc_2', '周然')] },
    });
    await repo.commitRound({ revision: rev, memories: [
      makeMem('first', '渡口修桥的旧账'),
      makeMem('second', '渡口租船的旧账', {
        entity_ids: ['npc_2'], owner_ids: ['npc_2'], focal_entity_ids: ['npc_2'], reveal_order: 2,
      }),
    ] });
    const scans = vi.spyOn(repo, 'listMemories');
    let configured = false;
    const reader = createDirectorReader({ repo, getMemoryConfig: () => configured ? {} : undefined });
    const handle = await reader.open({ chatId: 'chat_1', scope: 'public' });
    const query = { query: '渡口', entity_ids: ['npc_1'] };
    const [recent, first] = await Promise.all([handle.getRecentChronicles(1), handle.recallMemories(query)]);
    expect(recent.map(m => m.memory_id)).toEqual(['second']);
    expect(first.hits.map(h => h.memory.memory_id)).toEqual(['first']);
    recent[0].summary = '改写';
    configured = true;
    const again = await handle.recallMemories(query);
    expect(again).toEqual(first);
    again.hits[0].memory.owner_ids.length = 0;
    expect(await handle.recallMemories(query)).toEqual(first);
    expect((await handle.getRecentChronicles())[0].summary).toBe('渡口租船的旧账');
    expect(scans).toHaveBeenCalledTimes(1);
    const next = await reader.open({ chatId: 'chat_1', scope: 'public' });
    await next.recallMemories(query);
    expect(scans).toHaveBeenCalledTimes(2);
  });

  it('全知导演使用打开时的公开范围外发查询，切换分支后也不会把当时未传到的消息送给模型', async () => {
    const repo = new MemoryWorldRepository();
    const rev = RevisionSchema.parse({
      chat_id: 'chat_1', rev_id: 'rev_1', story_order: 1, floor: 1, created_at: 1,
      snapshot: { entities: [makeNpc('npc_1', '林青')], rumors: [{
        rumor_id: 'far', status: 'ripe', spread_scope: 'local', origin_region_id: 'port', earliest_reveal_day: 1,
        core_fact: '栈桥倒塌', mutated_text: '渡口封航',
      }] },
    });
    await repo.commitRound({ revision: rev, memories: [
      makeMem('known', '渡口有新船'), makeMem('unknown', '听说渡口封航'),
    ] });
    const bodies: string[] = [];
    const reader = createDirectorReader({
      repo, getMemoryConfig: () => ({ embedding: { baseUrl: 'https://vector.invalid', model: 'model', apiKey: '' } }),
      fetchFn: async (_, init) => {
        bodies.push(String(init?.body));
        const { input } = JSON.parse(String(init?.body));
        return Response.json({ data: input.map(() => ({ embedding: [1, 0] })) });
      },
    });
    const handle = await reader.open({ chatId: 'chat_1', scope: 'god' });
    await repo.saveRevision({ ...rev, rev_id: 'next', parent_rev_id: rev.rev_id, snapshot: createEmptySnapshot() });
    const headReads = vi.spyOn(repo, 'getChat');
    expect(await handle.getRecentChronicles()).toHaveLength(2);
    const result = await handle.recallMemories({ query: '渡口' });
    expect(result.hits.map(h => h.memory.memory_id)).toEqual(['known']);
    await handle.recallMemories({ query: '栈桥倒塌' });
    expect(bodies).toHaveLength(2);
    expect(bodies.join()).toContain('渡口有新船');
    expect(bodies.join()).not.toContain('渡口封航');
    expect(headReads).not.toHaveBeenCalled();
  });

  it('director-bridge：scope="public" 完整隔离保密数据与未确认孕期，默认 god 模式保留全量', async () => {
    const repo = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('chat_dir', 'Director');
    const snap = createEmptySnapshot();
    snap.entities.push(
      makeNpc('npc_pub', '林薇', {
        visibility: 'public',
        physiology: {
          applicable: true,
          cycle_day: 25,
          phase: '孕早（未确认）',
          conception_day: 5,
          awareness: '未知',
        },
        state: {
          location_region_id: null,
          location_detail: '医馆',
          doing: '煎药',
          mood_state: '平静',
          next_intent: '休整',
          secret_scheme: '暗中联系旧部',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      }),
      makeNpc('npc_sec', '黑衣人', { visibility: 'secret' }),
    );
    snap.relations.push(
      {
        from_id: 'npc_pub',
        to_id: 'PLAYER',
        visibility: 'public',
        summary: '熟识',
        tags: [],
        modifiers: [],
        history_points: [],
      },
      {
        from_id: 'npc_pub',
        to_id: 'npc_sec',
        visibility: 'secret',
        summary: '密谋合作',
        tags: [],
        modifiers: [],
        history_points: [],
      },
    );
    const rev: Revision = {
      rev_id: 'rev_d1',
      chat_id: 'chat_dir',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第1天 12:00',
      story_day: 1,
      story_order: 1,
      floor_content_hash: 'hd',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 1000,
      snapshot: snap,
    };
    chat.head_rev_id = rev.rev_id;
    await repo.saveChat(chat);
    await repo.saveRevision(rev, true);
    await repo.upsertMemories([
      makeMem('m_pub', '公开事件：茶棚会面', { chat_id: 'chat_dir', created_rev_id: 'rev_d1' }),
      makeMem('m_sec', '秘密事件：暗室密谈', {
        chat_id: 'chat_dir',
        created_rev_id: 'rev_d1',
        visibility: 'secret',
      }),
      makeMem('m_ref', '内心反思：绝不轻信', {
        chat_id: 'chat_dir',
        created_rev_id: 'rev_d1',
        kind: 'reflection',
      }),
    ]);

    const api = createWorldReadAPI(repo);

    const godEntities = await api.getActiveEntities('chat_dir');
    const pubEntities = await api.getActiveEntities('chat_dir', undefined, { scope: 'public' });
    expect(godEntities).toHaveLength(2);
    expect(pubEntities).toHaveLength(1);
    expect(pubEntities[0].state.secret_scheme).toBeUndefined();
    expect(pubEntities[0].physiology?.conception_day).toBeNull();
    expect(pubEntities[0].physiology?.phase).toBe('');

    const godRels = await api.getRelations('chat_dir');
    const pubRels = await api.getRelations('chat_dir', undefined, { scope: 'public' });
    expect(godRels).toHaveLength(2);
    expect(pubRels).toHaveLength(1);

    const godMem = await api.searchMemories('chat_dir', { query: '事件 反思', limit: 10 });
    const pubMem = await api.searchMemories('chat_dir', {
      query: '事件 反思',
      limit: 10,
      scope: 'public',
    });
    expect(godMem.hits.length).toBeGreaterThan(pubMem.hits.length);
    expect(pubMem.hits.every((h) => h.memory.visibility !== 'secret' && h.memory.kind !== 'reflection')).toBe(
      true,
    );
  });

  it('秘密浮出水面闭环：正文撞破自动转公开 + 世界书短期标注「近期刚曝光」+ 幕后人物/组织/暗线曝光自动生公开传闻', () => {
    const base = createEmptySnapshot();
    base.entities.push(
      {
        entity_id: 'reg_1',
        kind: 'region',
        name: '青石镇',
        aliases: [],
        identity_anchor: '河港小镇',
        controller: '影阁',
        ruler_faction_id: 'fac_sec',
        status: 'active',
        visibility: 'public',
        locked_fields: [],
        last_mentioned_floor: 1,
        last_mentioned_day: 1,
        state: {
          location_region_id: null,
          location_detail: '青石镇',
          doing: '',
          mood_state: '',
          next_intent: '',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      },
      {
        entity_id: 'fac_sec',
        kind: 'faction',
        name: '影阁',
        aliases: [],
        identity_anchor: '暗中操纵渡口的秘密组织',
        status: 'active',
        visibility: 'secret',
        locked_fields: [],
        last_mentioned_floor: 1,
        last_mentioned_day: 1,
        state: {
          location_region_id: 'reg_1',
          location_detail: '暗室',
          doing: '布局',
          mood_state: '',
          next_intent: '',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      },
      makeNpc('npc_sec', '黑衣掌柜', {
        visibility: 'secret',
        state: {
          location_region_id: 'reg_1',
          location_detail: '茶楼后院',
          doing: '密会',
          mood_state: '冷峻',
          next_intent: '择机现身',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      }),
    );
    base.threads.push({
      thread_id: 'T_sec',
      kind: 'personal_plot',
      owner_id: 'npc_sec',
      counterparty_ids: [],
      location_region_id: 'reg_1',
      title: '暗中囤粮计划',
      content: '黑衣掌柜偷偷在旧仓囤积粮草',
      frozen: false,
      visibility: 'secret',
      status: 'active',
      due_day: null,
      risk_level: 'high',
      last_progress_time: '第1天 10:00',
    });

    // 1) Stage 1 正文撞破保密组织「影阁」自动转公开；同轮新建的 secret 组织即使出现在 presence_map 也不被误翻公开
    const s1 = applyStage1Output(
      base,
      {
        story_time: '第2天 15:00',
        player_location: '青石镇',
        continuation_ops: [],
        item_ops: [],
        clue_ops: [],
        skill_ops: [],
        presence_map: [
          { name: '影阁', mode: 'mentioned' },
          { name: '暗星会', mode: 'mentioned' },
        ],
        new_entities: [
          {
            kind: 'faction',
            name: '暗星会',
            identity_anchor: '新建的幕后隐秘结社',
            visibility: 'secret',
          },
        ],
        entity_renames: [],
        on_scene_updates: [
          { name: '影阁', visibility: 'public', reveal_note: '当众在渡口亮明旗号' },
        ],
        new_promises: [],
        resolved_promise_ids: [],
        stance_events: [],
        romance_events: [],
        physiology_events: [],
        social_relation_ops: [],
        knowledge_propagations: [],
        memory_events: [],
        world_ripples: [],
        deceased_reports: [],
      },
      {
        chatId: 'chat_rev',
        revId: 'rev_2',
        floor: 2,
        storyTime: '第2天 15:00',
        storyDay: 2,
        storyOrder: 2,
        stanceEnabled: true,
      },
    );
    const facAfterS1 = s1.snapshot.entities.find((e) => e.entity_id === 'fac_sec')!;
    const newSecretFac = s1.snapshot.entities.find((e) => e.name === '暗星会')!;
    expect(facAfterS1.visibility).toBe('public');
    expect(facAfterS1.revealed_at_floor).toBe(2);
    expect(facAfterS1.reveal_note).toBe('当众在渡口亮明旗号');
    expect(newSecretFac.visibility).toBe('secret');

    // 2) Stage 2 幕后：秘密人物「黑衣掌柜」主动走上前台 + 个人暗线败露公开 -> 自动生成公开传闻
    const s2 = applyWorldDelta(
      s1.snapshot,
      {
        narrative_note: '黑衣掌柜当众现身宣告身份，囤粮阴谋同时走漏',
        focal_highlights: ['黑衣掌柜现身'],
        voice_snippets: [],
        entity_updates: [
          {
            name: '黑衣掌柜',
            visibility: 'public',
            reveal_note: '在码头当众摘下面具现身',
            doing: '接管渡口货栈',
          },
        ],
        thread_ops: [
          {
            op: 'update',
            thread_id: 'T_sec',
            visibility: 'public',
            external_sign: '旧仓失火后大批私藏粮袋被围观百姓看见',
          },
        ],
        metric_ops: [],
        rumor_ops: [],
        disclosure_ops: [],
        clue_ops: [],
        memory_appends: [],
        reflections: [],
        social_relation_ops: [],
        autonomous_relation_ops: [],
        knowledge_propagations: [],
      },
      {
        chatId: 'chat_rev',
        revId: 'rev_2',
        floor: 2,
        storyTime: '第2天 16:00',
        storyDay: 2,
        storyOrder: 2,
        stanceEnabled: true,
      },
    );
    const npcAfterS2 = s2.snapshot.entities.find((e) => e.entity_id === 'npc_sec')!;
    const thAfterS2 = s2.snapshot.threads.find((t) => t.thread_id === 'T_sec')!;
    expect(npcAfterS2.visibility).toBe('public');
    expect(npcAfterS2.revealed_at_floor).toBe(2);
    expect(thAfterS2.visibility).toBe('public');
    expect(s2.snapshot.rumors.some((r) => r.visibility === 'public' && r.mutated_text.includes('黑衣掌柜'))).toBe(
      true,
    );
    expect(s2.snapshot.rumors.some((r) => r.visibility === 'public' && r.mutated_text.includes('暗中囤粮计划'))).toBe(
      true,
    );

    // 3) 世界书投影：近 3 楼内标注「近期刚曝光」与主 AI 新鲜感提示，超过 3 楼后自动褪去
    const revFresh: Revision = {
      rev_id: 'rev_2',
      chat_id: 'chat_rev',
      floor: 3,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第2天 18:00',
      story_day: 2,
      story_order: 3,
      floor_content_hash: 'h3',
      player_region_id: 'reg_1',
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 3000,
      snapshot: s2.snapshot,
    };
    const wbFresh = projectWorldbookEntries(revFresh, { stanceEnabled: true });
    const ovFresh = wbFresh.find((e) => e.id === 'overview')!;
    expect(ovFresh.content).toContain('近期刚曝光：当众在渡口亮明旗号');
    expect(ovFresh.content).toContain('近期刚曝光：在码头当众摘下面具现身');
    expect(ovFresh.content).toContain('主事：影阁');
    expect(ovFresh.content).toContain('切勿当作早已熟知的常识');

    const wbOld = projectWorldbookEntries(
      { ...revFresh, floor: 8, story_day: 6 },
      { stanceEnabled: true },
    );
    expect(wbOld.find((e) => e.id === 'overview')!.content).not.toContain('近期刚曝光');

    // 4) 手动上帝视角切回保密会清空曝光时间戳，再切公开会重新记录
    const hiddenAgain = applyManualEntityPatch(revFresh, 'fac_sec', { visibility: 'secret' });
    const hiddenFac = hiddenAgain.snapshot.entities.find((e) => e.entity_id === 'fac_sec')!;
    expect(hiddenFac.visibility).toBe('secret');
    expect(hiddenFac.revealed_at_floor).toBeUndefined();
    const shownAgain = applyManualEntityPatch(hiddenAgain, 'fac_sec', { visibility: 'public' });
    const shownFac = shownAgain.snapshot.entities.find((e) => e.entity_id === 'fac_sec')!;
    expect(shownFac.visibility).toBe('public');
    expect(shownFac.revealed_at_floor).toBe(3);
  });

  it('老彼方/老烟火防坑补丁：同日防时间倒流、已结案暗线防同名重开、世界书孤儿去重、精排坏包切Key与跨插件共享冷却', async () => {
    // 1) 同日时刻倒退拦截（跨日正常前进不误拦）
    expect(clampStoryTime('第3天 09:00', '第3天 20:30').storyTime).toBe('第3天 20:30');
    expect(clampStoryTime('第3天 21:15', '第3天 20:30').storyTime).toBe('第3天 21:15');
    expect(clampStoryTime('第4天 08:00', '第3天 20:30').storyTime).toBe('第4天 08:00');

    // 2) 全量历史暗线防同名复活/重复新建
    const snap = createEmptySnapshot();
    snap.threads.push({
      thread_id: 'T1',
      kind: 'world_plot',
      owner_id: null,
      counterparty_ids: [],
      location_region_id: null,
      title: '漕运封渡',
      content: '旧风波已于四十天前平息',
      frozen: false,
      visibility: 'public',
      status: 'completed',
      due_day: null,
      ended_day: 5,
      risk_level: 'mid',
      last_progress_time: '第5天',
    });
    const dRes = applyWorldDelta(
      snap,
      {
        narrative_note: '尝试重开已结案风波',
        focal_highlights: [],
        voice_snippets: [],
        entity_updates: [],
        thread_ops: [
          { op: 'add', kind: 'world_plot', title: '漕运封渡', content: '再次封渡' },
          { op: 'add', kind: 'world_plot', title: '新税风波', content: '全新事件' },
        ],
        metric_ops: [],
        rumor_ops: [],
        disclosure_ops: [],
        clue_ops: [],
        memory_appends: [],
        reflections: [],
        social_relation_ops: [],
        autonomous_relation_ops: [],
        knowledge_propagations: [],
      },
      {
        chatId: 'c_dup',
        revId: 'r_dup',
        floor: 20,
        storyTime: '第50天 10:00',
        storyDay: 50,
        storyOrder: 20,
        stanceEnabled: true,
      },
    );
    expect(dRes.snapshot.threads.filter((t) => t.title.includes('漕运封渡'))).toHaveLength(1);
    expect(dRes.snapshot.threads.some((t) => t.title === '新税风波')).toBe(true);
    expect(dRes.notes.some((n) => n.includes('重复/重开拦截'))).toBe(true);

    // 3) 世界书丢 extra 但保留独立标题标记的孤儿条目自动认回并去重，同时绝不误删玩家手写条目
    const diff = planWorldbookDiff(
      [
        { uid: 1, name: '【彼方世界】世界与众人概览 [elsewhere_world_entry]', content: '旧内容无extra' },
        { uid: 2, name: '【彼方世界】世界与众人概览 [elsewhere_world_entry]', content: '重复孤儿无extra' },
        { uid: 3, name: '【彼方世界】我的私人笔记', content: '玩家手写笔记' },
      ],
      [
        {
          id: 'overview',
          comment: '【彼方世界】世界与众人概览',
          keys: [],
          constant: true,
          content: '最新概览',
          role: 'overview',
        },
      ],
    );
    expect(diff.deleted).toBe(1);
    expect(diff.updated).toBe(1);
    expect(diff.created).toBe(0);
    expect(diff.nextEntries.filter((e) => String(e.name).startsWith('【彼方世界】世界与众人概览'))).toHaveLength(1);
    expect(diff.nextEntries.some((e) => e.name === '【彼方世界】我的私人笔记')).toBe(true);

    // 4) 跨插件共享冷却槽（零明文 Key）+ HTTP 200 坏 JSON 自动切下一个 Key
    const g = globalThis as unknown as Record<string, unknown>;
    delete g.__tavernDecisionSharedState_v1__;
    const poolA = new DecisionKeyPool({ isolated: false });
    const poolB = new DecisionKeyPool({ isolated: false });
    poolA.cool('secret-key-alpha', 60_000, 1000, 'http_429');
    expect(JSON.stringify(g.__tavernDecisionSharedState_v1__)).not.toContain('secret-key-alpha');
    expect(poolB.acquire(['secret-key-alpha', 'secret-key-beta'], 2000)).toBe('secret-key-beta');
    delete g.__tavernDecisionSharedState_v1__;

    clearRetrieverCaches();
    const repo = new MemoryWorldRepository();
    const mems = [makeMem('m_ok', '青石镇旧账重要线索')];
    let keyCalls = 0;
    const failoverFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      keyCalls++;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers['x-goog-api-key'] === 'bad-html-key') {
        return new Response('<html>502 gateway</html>', { status: 200 });
      }
      return new Response(JSON.stringify({ answers: { q0: { score: 3, confidence: 0.9 } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const res = await searchMemoriesHybrid({
      chatId: 'chat_failover',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: {
        query: '青石镇旧账',
        limit: 5,
        max_order: 10,
        ancestor_rev_ids: new Set(['rev_1']),
      },
      config: {
        decisions: {
          baseUrl: 'https://generativelanguage.googleapis.com',
          keysRaw: 'bad-html-key\ngood-json-key',
          model: 'gemini-2.5-flash',
          minScore: 1.8,
        },
      },
      fetchFn: failoverFetch as unknown as typeof fetch,
    });
    expect(keyCalls).toBeGreaterThanOrEqual(2);
    expect(res.mode).toBe('degraded_no_l2');
    expect(res.hits).toHaveLength(1);
    delete g.__tavernDecisionSharedState_v1__;
  });

  it('连接测试允许思考模型在短回声上限触发 length 截断，正文推演仍严格拦截截断', async () => {
    const truncatedFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'thinking...' } }],
          usage: { prompt_tokens: 10, completion_tokens: 256 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const caller = createOpenAiCaller(
      {
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'test-key',
        model: 'gemini-3.8-flash',
        temperature: 0.3,
        maxTokens: 32768,
      },
      truncatedFetch as unknown as typeof fetch,
    );

    await expect(
      caller({ messages: [{ role: 'user', content: '提取JSON' }], maxTokens: 256 }),
    ).rejects.toThrow('上限被截断');

    const probe = await caller({
      messages: [{ role: 'user', content: '只回复OK' }],
      maxTokens: 1024,
      allowTruncated: true,
    });
    expect(probe.reasoning_content).toBe('thinking...');
  });

  it('LLM 上限支持 65536 token / 600 秒超时，且冷启动超时不盲目重发白烧额度', async () => {
    const parsed = LlmPresetSchema.parse({
      baseUrl: 'https://example.invalid/v1',
      apiKey: 'k',
      model: 'gemini-3.8-flash',
      maxTokens: 65536,
      timeoutMs: 600_000,
    });
    expect(parsed.maxTokens).toBe(65536);
    expect(parsed.timeoutMs).toBe(600_000);

    const timeoutLlm = vi.fn(async () => {
      throw new Error('请求超时（>120s），若使用思考模型请在「轨迹与设置」调大超时秒数');
    });
    await expect(
      runWorldBootstrap(timeoutLlm, {
        charName: '测试卡',
        description: '测试描述',
        scenario: '',
        openingText: '开场白',
        entries: [{ name: '条目1', content: '设定内容', keys: ['测试'], constant: false }],
      }),
    ).rejects.toThrow('请求超时');
    expect(timeoutLlm).toHaveBeenCalledTimes(1);
  });

  it('createOpenAiCaller 默认走流式传输（防中转站/Cloudflare 100s 断连），正确拼接思考过程、正文与工具参数', async () => {
    const encoder = new TextEncoder();
    const sseText = [
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"先分析"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"reasoning_content":"再建档"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"{\\"ok\\":"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"true}","tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"query_memory","arguments":"{\\"q\\":"}}]}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"旧账\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":45}}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    const rawBytes = encoder.encode(sseText);
    // 故意按 17 字节乱切块，验证跨块 UTF-8 与行拼接不损坏
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < rawBytes.length; i += 17) {
          controller.enqueue(rawBytes.slice(i, i + 17));
        }
        controller.close();
      },
    });

    let sentStreamFlag: unknown;
    const sseFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      sentStreamFlag = (JSON.parse(String(init?.body ?? '{}')) as { stream?: unknown }).stream;
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    });

    const caller = createOpenAiCaller(
      {
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'k',
        model: 'gemini-3.8-flash',
      },
      sseFetch as unknown as typeof fetch,
    );
    const resp = await caller({ messages: [{ role: 'user', content: '测试' }] });
    expect(sentStreamFlag).toBe(true);
    expect(resp.reasoning_content).toBe('先分析再建档');
    expect(resp.content).toBe('{"ok":true}');
    expect(resp.tool_calls).toHaveLength(1);
    expect(resp.tool_calls[0].function.name).toBe('query_memory');
    expect(resp.tool_calls[0].function.arguments).toBe('{"q":"旧账"}');
    expect(resp.usage.prompt).toBe(120);
    expect(resp.usage.completion).toBe(45);
  });

  it('世界书蓝灯概览按父子层级缩进排布地区与同地组织，不重复堆叠「属:/隶属:」', () => {
    const snap = createEmptySnapshot();
    const mkEntity = (
      id: string,
      kind: 'region' | 'faction',
      name: string,
      parent_id?: string,
      extra: Partial<EntityRecord> = {},
    ): EntityRecord => ({
      entity_id: id,
      kind,
      name,
      aliases: [],
      parent_id: parent_id ?? null,
      identity_anchor: `${name}概况`,
      status: 'active',
      visibility: 'public',
      locked_fields: [],
      last_mentioned_floor: 0,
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
    });
    snap.entities.push(
      mkEntity('reg_school', 'region', '罗伯特·E·李高中'),
      mkEntity('reg_admin', 'region', '行政中心', 'reg_school'),
      mkEntity('reg_lib', 'region', '图书馆', 'reg_school'),
      mkEntity('fac_cheer', 'faction', '逆者拉拉队', 'reg_school', { faction_goal: '掌控社交圈' }),
      mkEntity('fac_foot', 'faction', '叛者橄榄球队', 'reg_school', { faction_goal: '称霸球场' }),
      mkEntity('fac_sub', 'faction', '拉拉队核心组', 'fac_cheer', { faction_goal: '内部筛选' }),
    );
    const rev: Revision = {
      rev_id: 'rev_tree',
      chat_id: 'c_tree',
      floor: 0,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '2018-09-03 上午',
      story_day: 1,
      story_order: 0,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 1,
      snapshot: snap,
    };
    const overview = projectWorldbookEntries(rev).find((e) => e.role === 'overview')?.content ?? '';
    expect(overview).toContain('- 罗伯特·E·李高中：罗伯特·E·李高中概况\n  · 行政中心：行政中心概况\n  · 图书馆：图书馆概况');
    expect(overview).not.toContain('属:罗伯特·E·李高中');
    expect(overview).toContain('- [罗伯特·E·李高中]\n  · 逆者拉拉队：掌控社交圈\n    · 拉拉队核心组：内部筛选\n  · 叛者橄榄球队：称霸球场');
    expect(overview).not.toContain('隶属:罗伯特·E·李高中');

    // 当主角当前所在地就是父地区时，其子地区同样自动同父归组，不每行重复「属:父地区」
    const overviewAtParent = projectWorldbookEntries({ ...rev, player_region_id: 'reg_school' }).find((e) => e.role === 'overview')?.content ?? '';
    expect(overviewAtParent).toContain('【已知地区】\n- [罗伯特·E·李高中]\n  · 行政中心：行政中心概况\n  · 图书馆：图书馆概况');
    expect(overviewAtParent).not.toContain('属:罗伯特·E·李高中');
  });

  it('删楼、切换回复与切聊均等待异步处理并由事件包装器接住错误', async () => {
    const listeners = new Map<string, (...args: unknown[]) => unknown>();
    const eventSource = {
      on: (name: string, fn: (...args: unknown[]) => unknown) => listeners.set(name, fn),
      off: (name: string) => listeners.delete(name),
    };
    vi.stubGlobal('SillyTavern', { getContext: () => ({
      eventSource, chatId: 'chat_1', chat: [{}, { swipe_id: 4 }],
      event_types: { MESSAGE_DELETED: 'deleted', MESSAGE_SWIPED: 'swiped', CHAT_CHANGED: 'changed' },
    }) });
    const failure = new Error('异步处理失败');
    const handler = vi.fn(async () => { throw failure; });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unbind = subscribeHostEvents({
      onMessageDeleted: handler, onMessageSwiped: handler, onChatChanged: handler,
    });
    try {
      for (const event of ['deleted', 'swiped', 'changed']) {
        await expect(listeners.get(event)!(1)).resolves.toBeUndefined();
        expect(warn).toHaveBeenLastCalledWith(expect.stringContaining(event), failure);
      }
      expect(handler.mock.calls).toEqual([[1], [1, 4], ['chat_1']]);
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      unbind();
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(listeners.size).toBe(0);
  });

  it('宿主事件守门：进聊天/算字数的 dryRun 或静默 quiet 请求绝不误触发记忆召回', async () => {
    const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
    const g = globalThis as unknown as Record<string, unknown>;
    const prevSt = g.SillyTavern;
    g.SillyTavern = {
      getContext: () => ({
        eventSource: {
          on: (ev: string, fn: (...args: unknown[]) => unknown) => {
            const list = listeners.get(ev) ?? [];
            list.push(fn);
            listeners.set(ev, list);
          },
          removeListener: () => {},
        },
        event_types: { CHAT_CHANGED: 'CHAT_CHANGED' },
      }),
    };
    try {
      const { GENERATE_INTERCEPTOR_KEY } = await import('@/host/st-host');
      const onBeforeGenerate = vi.fn();
      const unbind = subscribeHostEvents({ onBeforeGenerate });
      const interceptor = g[GENERATE_INTERCEPTOR_KEY] as (
        chat: unknown[],
        ctxSize: number,
        abort: () => void,
        type: string,
      ) => Promise<void>;
      expect(interceptor).toBeTypeOf('function');

      await interceptor([], 8192, () => {}, 'quiet'); // 其它插件静默后台请求不触发
      expect(onBeforeGenerate).not.toHaveBeenCalled();

      await interceptor(
        [
          { is_user: false, mes: '' },
          { is_user: true, mes: 'p1' },
          { is_user: false, mes: 'ai1' },
          { is_user: true, mes: 'p2' },
          { is_user: false, mes: 'ai2' },
          { is_user: true, mes: 'p3' },
        ],
        8192,
        () => {},
        'normal',
      );
      expect(onBeforeGenerate).toHaveBeenCalledTimes(1);
      expect(onBeforeGenerate).toHaveBeenCalledWith({ skipRecentChronicles: 2 });
      unbind();
      expect(g[GENERATE_INTERCEPTOR_KEY]).toBeUndefined();
    } finally {
      if (prevSt === undefined) delete g.SillyTavern;
      else g.SillyTavern = prevSt;
    }
  });

  it('可见楼层裁剪与最近保底无缝对齐：visibleMessageLimit 仅裁剪副本并自动把保底挪到可见楼层之外', async () => {
    const { applyVisibleMessageWindow } = await import('@/host/st-host');

    // 1) 插件限制为最近 5 条：从 10 条裁成 5 条（含 2 层 AI 正文），自动跳过最近 2 条纪要
    const coreChat = [
      { is_user: false, mes: '开场白' },
      { is_user: true, mes: 'u1' },
      { is_user: false, mes: 'a2' },
      { is_user: true, mes: 'u3' },
      { is_user: false, mes: 'a4' },
      { is_user: true, mes: 'u5' },
      { is_user: false, mes: 'a6' },
      { is_user: true, mes: 'u7' },
      { is_user: false, mes: 'a8' },
      { is_user: true, mes: 'u9' },
    ];
    const r1 = applyVisibleMessageWindow(coreChat, { visibleMessageLimit: 5 });
    expect(r1).toEqual({ trimmed: true, skipRecentChronicles: 2 });
    expect(coreChat.map((m) => m.mes)).toEqual(['u5', 'a6', 'u7', 'a8', 'u9']);

    // 2) 未开启插件限制但酒馆正则清空了远楼层：同样识别出可见 2 层 AI
    const regexWiped = [
      { is_user: false, mes: '' },
      { is_user: true, mes: '' },
      { is_user: false, mes: '' },
      { is_user: true, mes: 'u5' },
      { is_user: false, mes: 'a6' },
      { is_user: true, mes: 'u7' },
      { is_user: false, mes: 'a8' },
      { is_user: true, mes: 'u9' },
    ];
    expect(applyVisibleMessageWindow(regexWiped, { visibleMessageLimit: 0 })).toEqual({
      trimmed: false,
      skipRecentChronicles: 2,
    });

    // 3) 既无裁剪也无正则清空/隐藏：返回 undefined，沿用默认跳过最新 1 条
    const fullChat = [
      { is_user: true, mes: 'u1' },
      { is_user: false, mes: 'a2' },
      { is_user: true, mes: 'u3' },
    ];
    expect(applyVisibleMessageWindow(fullChat, { visibleMessageLimit: 0 })).toEqual({
      trimmed: false,
    });

    // 4) prepareMainAiContext 传入 skipRecentChronicles=2：最新 2 条纪要不进保底也不进召回，保底精准紧接可见窗口外 2 条
    const repo = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('c_vis_win', '可见窗口测试');
    await repo.saveChat(chat);
    const snap = createEmptySnapshot();
    const rev: Revision = {
      rev_id: 'r_head',
      chat_id: 'c_vis_win',
      floor: 12,
      swipe_id: 0,
      parent_rev_id: 'r_old_5',
      story_time: '第1天 18:00',
      story_day: 1,
      story_order: 10,
      floor_content_hash: 'fh_12',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: Date.now(),
      snapshot: snap,
    };
    await repo.saveRevision({ ...rev, rev_id: 'r_old_1', floor: 2, story_order: 1, parent_rev_id: null });
    for (let i = 2; i <= 5; i++) {
      await repo.saveRevision({ ...rev, rev_id: `r_old_${i}`, floor: i * 2, story_order: i, parent_rev_id: `r_old_${i - 1}` });
    }
    await repo.saveRevision(rev);
    await repo.saveChat({ ...chat, head_rev_id: rev.rev_id });

    const chronicles: MemoryRecord[] = Array.from({ length: 6 }, (_, i) =>
      makeMem(`chr_${i + 1}`, `第${(i + 1) * 2}楼剧情纪要：操场买白鞋事件${i + 1}`, {
        chat_id: 'c_vis_win',
        created_rev_id: i === 5 ? 'r_head' : `r_old_${i + 1}`,
        reveal_order: i + 1,
        concepts: ['白鞋'],
        source_detail: `第 ${(i + 1) * 2} 楼`,
        created_at: 1000 + i,
      }),
    );
    await repo.upsertMemories(chronicles);

    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
    });
    // detailLimit=3（超限走保底+召回），skipRecentChronicles=2（跳过 chr_5、chr_6）
    const ctx = await engine.prepareMainAiContext('c_vis_win', '白鞋', {
      detailLimit: 3,
      recentDetailFixed: 2,
      skipRecentChronicles: 2,
    });
    expect(ctx.chronicleIndex).toHaveLength(6); // 目录仍全量保留
    expect(ctx.fixedIds).toEqual(['chr_3', 'chr_4']); // 精准保护可见窗口外的紧邻 2 条
    const recalledIds = ctx.recalledMemories.map((m) => m.memory_id);
    expect(recalledIds).not.toContain('chr_5');
    expect(recalledIds).not.toContain('chr_6');

    expect(recalledIds).toHaveLength(3);
    expect(recalledIds.some(id => id === 'chr_1' || id === 'chr_2')).toBe(true);

    // 5) 超限且本地查找没有命中时，只保留窗口之外的两条近况，不能用无关旧事凑数。
    const ctxFallback = await engine.prepareMainAiContext('c_vis_win', '行，早点睡了', {
      detailLimit: 3,
      recentDetailFixed: 2,
      skipRecentChronicles: 2,
    });
    expect(ctxFallback.mode).toBe('fallback_local');
    expect(ctxFallback.fixedIds).toEqual(['chr_3', 'chr_4']);
    expect(ctxFallback.recalledMemories.map((m) => m.memory_id)).toEqual(['chr_3', 'chr_4']);
  });

  it('过期余波自动清理：跨天、大跨度或角色推进新场景且未写新余波时清除旧 afterglow_note，绝不出现大白天挂昨晚睡裙', () => {
    const snap = createEmptySnapshot();
    snap.weather_day = 10;
    const blair = makeNpc('npc_blair', '布莱尔', {
      last_mentioned_day: 10,
      state: {
        location_region_id: 'reg_1',
        location_detail: '卧室',
        doing: '整理笔记',
        mood_state: '冷静',
        next_intent: '早起去学校',
        afterglow_note: '换上丝质睡裙在手机备忘录记信息',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    const max = makeNpc('npc_max', '麦克斯', {
      last_mentioned_day: 10,
      state: {
        location_region_id: 'reg_1',
        location_detail: '老城区公寓',
        doing: '休息',
        mood_state: '疲惫',
        next_intent: '明早上早班',
        afterglow_note: '昨晚险些撞上巡夜警车',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    snap.entities.push(blair, max);

    // 1) 跨天（Day 10 -> Day 11）：全员昨日未锁定余波自动清空
    const dayNext = applyStage1Output(
      snap,
      {
        story_time: '2018-09-04 07:40',
        player_location: '李高中 / 走廊',
        continuation_ops: [],
        item_ops: [],
        clue_ops: [],
        skill_ops: [],
        presence_map: [{ name: '布莱尔', mode: 'on_scene', interaction_kind: 'private' }],
        new_entities: [],
        entity_renames: [],
        on_scene_updates: [{ name: '布莱尔', location_detail: '主楼走廊', doing: '走向法语教室' }],
        new_promises: [],
        resolved_promise_ids: [],
        stance_events: [],
        romance_events: [],
        physiology_events: [],
        social_relation_ops: [],
        knowledge_propagations: [],
        memory_events: [],
        world_ripples: [],
        deceased_reports: [],
      },
      {
        chatId: 'c_ag',
        revId: 'r_ag_1',
        floor: 2,
        storyTime: '2018-09-04 07:40',
        storyDay: 11,
        storyOrder: 2,
        stanceEnabled: true,
      },
    );
    expect(dayNext.snapshot.entities.find((e) => e.entity_id === 'npc_blair')?.state.afterglow_note).toBeUndefined();
    expect(dayNext.snapshot.entities.find((e) => e.entity_id === 'npc_max')?.state.afterglow_note).toBeUndefined();

    // 2) 同天 Stage 2 推进新动态但未写新余波时，也自动清掉旧余波
    const sameDaySnap = createEmptySnapshot();
    sameDaySnap.entities.push({
      ...blair,
      state: { ...blair.state, afterglow_note: '刚在走廊撞见旧识' },
    });
    const afterS2 = applyWorldDelta(
      sameDaySnap,
      {
        entity_updates: [{ name: '布莱尔', entity_id: 'npc_blair', doing: '在教室低头记笔记', location_detail: '法语教室' }],
        focal_highlights: [],
        voice_snippets: [],
        reflections: [],
        autonomous_relation_ops: [],
        clue_ops: [],
        thread_ops: [],
        metric_ops: [],
        rumor_ops: [],
        memory_appends: [],
        social_relation_ops: [],
        knowledge_propagations: [],
        disclosure_ops: [],
        narrative_note: '布莱尔进入法语教室听课。',
      },
      {
        chatId: 'c_ag',
        revId: 'r_ag_2',
        floor: 3,
        storyTime: '2018-09-04 08:10',
        storyDay: 11,
        storyOrder: 3,
        stanceEnabled: true,
      },
    );
    expect(afterS2.snapshot.entities.find((e) => e.entity_id === 'npc_blair')?.state.afterglow_note).toBeUndefined();
  });

  it('移动端/平板兼容守卫：固定浮层显式视口高度且悬浮球拖拽绝不永久吞点击', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const shellCss = readFileSync(resolve(__dirname, '../src/ui/styles/shell.css'), 'utf8');
    const appVue = readFileSync(resolve(__dirname, '../src/ui/App.vue'), 'utf8');

    // 酒馆移动端 html 会塌陷为 0px 且带 transform，.ew-overlay 必须显式指定 100dvh 且层级高于 #extensionsMenu(29999)
    expect(shellCss).toMatch(/\.ew-overlay\s*\{[^}]*height:\s*100dvh/s);
    expect(shellCss).toMatch(/\.ew-overlay\s*\{[^}]*z-index:\s*30050/s);
    // 悬浮球与提示条必须基于 top 计算，禁止单独依赖 bottom 导致在 0px html 上飞出屏幕外
    expect(shellCss).toMatch(/\.ew-orb\s*\{[^}]*top:\s*calc\(100dvh/s);
    expect(shellCss).toMatch(/\.ew-toast\s*\{[^}]*top:\s*calc\(100dvh/s);
    // 顶部刘海安全区与外部收纳球防冲突
    expect(shellCss).toContain('env(safe-area-inset-top)');
    expect(appVue).toContain("hasAttribute('data-fd-docked')");
    expect(appVue).toContain('suppressOrbClickUntil');
  });

  it('档案保真与纯宏观时钟门槛：增量补全不抹除原有核心身世，无离场人物时短时间不空跑 Stage 2', async () => {
    const {
      BACKSTAGE_MACRO_ONLY_TRIGGER_HOURS,
      advanceBackstageClock,
      applyStage1Output,
    } = await import('@/rules/world-rules');

    const snap = createEmptySnapshot();
    snap.entities.push(
      makeNpc('npc_cassie', '卡西·霍华德', {
        background: '父亲格斯因工伤药物成瘾，开学前夜爆发争吵后离家出走。',
        appearance: '金发蓝眼，身材丰满',
      }),
    );
    const res = applyStage1Output(
      snap,
      {
        story_time: '2018-09-03 07:42',
        time_span_hours: 0.03,
        player_location: '李高中 / 英语教室',
        continuation_ops: [],
        item_ops: [],
        clue_ops: [],
        skill_ops: [],
        presence_map: [{ name: '卡西·霍华德', mode: 'on_scene', interaction_kind: 'private' }],
        new_entities: [],
        entity_renames: [],
        on_scene_updates: [
          {
            name: '卡西·霍华德',
            background: '两周前刚从邻镇搬到斯特林镇这片学区。',
            appearance: '眼角微红',
          },
        ],
        new_promises: [],
        resolved_promise_ids: [],
        stance_events: [],
        romance_events: [],
        physiology_events: [],
        social_relation_ops: [],
        knowledge_propagations: [],
        memory_events: [],
        world_ripples: [],
        deceased_reports: [],
      },
      {
        chatId: 'c_bio',
        revId: 'rev_2',
        floor: 2,
        storyTime: '2018-09-03 07:42',
        storyDay: 17777,
        storyOrder: 2,
        stanceEnabled: true,
        romanceAuto: false,
        physiologyEnabled: false,
        skillsEnabled: false,
      },
    );
    const cassie = res.snapshot.entities.find((e) => e.entity_id === 'npc_cassie');
    expect(cassie?.background).toContain('父亲格斯因工伤药物成瘾');
    expect(cassie?.background).toContain('两周前刚从邻镇搬到斯特林镇这片学区');
    expect(cassie?.appearance).toContain('金发蓝眼');
    expect(cassie?.appearance).toContain('眼角微红');

    // 无离场人物仅剩宏观暗线时：46 分钟应跳过并暂存；攒满 4 小时或跨日才触发
    const shortMacro = advanceBackstageClock({
      prevClock: { pending_hours: 0.1, rhythm_hours: 0.1 },
      timeSpanHours: 0.77,
      prevStoryDay: 17777,
      storyDay: 17777,
      hasUrgentEvent: false,
      minTriggerHours: BACKSTAGE_MACRO_ONLY_TRIGGER_HOURS,
    });
    expect(shortMacro.shouldRunStage2).toBe(false);
    expect(shortMacro.clockIfSkipped.pending_hours).toBeCloseTo(0.87, 2);

    const longMacro = advanceBackstageClock({
      prevClock: shortMacro.clockIfSkipped,
      timeSpanHours: 3.2,
      prevStoryDay: 17777,
      storyDay: 17777,
      hasUrgentEvent: false,
      minTriggerHours: BACKSTAGE_MACRO_ONLY_TRIGGER_HOURS,
    });
    expect(longMacro.shouldRunStage2).toBe(true);
  });

  it('详细纪要直出与非纪要召回并存：未满 detailLimit 时正面纪要 0 延迟全送，同时传闻/独有记忆与语义绿灯照常召回', async () => {
    const repo = new MemoryWorldRepository();
    const chatId = 'chat_direct_chronicles';
    await repo.saveChat({
      ...createDefaultChatMeta(chatId, '测试'),
      head_rev_id: 'rev_4',
    });
    const snap = createEmptySnapshot();
    snap.entities.push(makeNpc('npc_a', '卡西'));
    for (let i = 1; i <= 4; i++) {
      await repo.saveRevision({
        rev_id: `rev_${i}`,
        chat_id: chatId,
        floor: i * 2,
        swipe_id: 0,
        parent_rev_id: i > 1 ? `rev_${i - 1}` : null,
        story_time: `Day 1 0${i + 6}:00`,
        story_day: 1,
        story_order: i,
        floor_content_hash: `h${i}`,
        player_region_id: null,
        stage1_ok: true,
        stage2_status: 'skipped',
        created_at: i,
        snapshot: snap,
      }, i === 4);
      await repo.upsertMemories([
        {
          memory_id: `chr_${i}`,
          chat_id: chatId,
          created_rev_id: `rev_${i}`,
          kind: 'chronicle',
          owner_ids: ['PLAYER'],
          entity_ids: ['npc_a'],
          focal_entity_ids: ['PLAYER'],
          summary: `第${i}幕剧情`,
          full_text: `第${i}幕完整经过`,
          salience: 'normal',
          source_type: 'witnessed',
          source_detail: `第 ${i * 2} 楼`,
          is_fallible: false,
          visibility: 'public',
          reveal_order: i,
          concepts: [`幕${i}`],
          open_hooks: [],
          propagation_path: [],
          locked: false,
          story_time: `Day 1 0${i + 6}:00`,
          story_day: 1,
          pinned: false,
          invalidated_rev_ids: [],
          content_hash: `ch_${i}`,
          created_at: i,
        },
      ]);
    }
    // 再塞一条独有事件记忆（非纪要）验证仍能走召回
    await repo.upsertMemories([
      {
        memory_id: 'epi_secret_note',
        chat_id: chatId,
        created_rev_id: 'rev_2',
        kind: 'episodic',
        owner_ids: ['npc_a'],
        entity_ids: ['npc_a'],
        focal_entity_ids: ['npc_a'],
        summary: '卡西在储物柜藏了蓝色纸条',
        salience: 'high',
        source_type: 'told',
        source_detail: '卡西私下透露',
        is_fallible: false,
        visibility: 'public',
        reveal_order: 2,
        concepts: ['蓝色纸条', '储物柜'],
        open_hooks: [],
        propagation_path: [],
        locked: false,
        story_time: 'Day 1 08:00',
        story_day: 1,
        pinned: false,
        invalidated_rev_ids: [],
        content_hash: 'ep_1',
        created_at: 10,
      },
    ]);

    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
      memoryConfig: { detailLimit: 20 },
    });

    // 1) 未满 detailLimit=20：排除本楼 rev_4 的 chr_4 后，chr_1/chr_2/chr_3 全部直出，且非纪要 epi_secret_note 照常被召回
    const resUnder = await engine.prepareMainAiContext(chatId, '储物柜 蓝色纸条');
    const underIds = resUnder.recalledMemories.map((m) => m.memory_id);
    expect(underIds).toContain('chr_1');
    expect(underIds).toContain('chr_2');
    expect(underIds).toContain('chr_3');
    expect(underIds).not.toContain('chr_4');
    expect(underIds).toContain('epi_secret_note');
    expect(resUnder.fixedIds).toEqual(['chr_1', 'chr_2', 'chr_3']);

    // 2) 两个纪要名额全被保底占用时，相关单项仍有独立名额。
    const resOver = await engine.prepareMainAiContext(chatId, '储物柜 蓝色纸条', { detailLimit: 2 });
    const fallback = await engine.prepareMainAiContextLocalFallback(chatId, (await repo.getRevision('rev_4'))!, '储物柜 蓝色纸条', '超时', 2);
    for (const result of [resOver, fallback]) {
      expect(result.fixedIds).toEqual(['chr_2', 'chr_3']);
      expect(result.recalledMemories.map(m => m.memory_id).sort()).toEqual(['chr_2', 'chr_3', 'epi_secret_note']);
    }
  });

  it('52 楼实测回归：主角承诺不误删、知情传播不复制重复纪要、关系变动自动补齐往来摘要、流式请求带 usage 且支持 400 降级', async () => {
    const snap = createEmptySnapshot();
    snap.entities.push(makeNpc('npc_cassie', '卡西·霍华德', { aliases: ['卡西'] }));
    snap.entities.push(makeNpc('npc_hannah', '汉娜'));

    const res = applyStage1Output(
      snap,
      {
        story_time: '2018-09-03 11:51',
        time_span_hours: 0.15,
        player_location: '李高中 / 食堂',
        continuation_ops: [],
        item_ops: [],
        clue_ops: [],
        skill_ops: [],
        presence_map: [{ name: '卡西·霍华德', mode: 'on_scene', interaction_kind: 'private' }, { name: '汉娜', mode: 'remote' }],
        new_entities: [],
        entity_renames: [],
        on_scene_updates: [],
        chronicle_entry: {
          location: '食堂',
          summary: 'Lim在食堂向卡西转述音乐社招新传闻并约定周三同去',
          detail: '两人聊起音乐社招新传闻。',
          key_dialogue: '周三中午一起去看看吧。',
          focal_names: ['Lim', '卡西·霍华德'],
          entity_names: ['卡西·霍华德'],
          concepts: ['音乐社'],
          open_hooks: [],
          salience: 'normal',
        },
        new_promises: [
          {
            owner_name: 'Lim',
            title: '周三中午陪卡西看音乐社排练',
            content: '周三中午陪卡西去音乐与艺术中心看音乐社排练',
            due_day: null,
            due_label: '周三中午',
          },
        ],
        resolved_promise_ids: [],
        stance_events: [
          {
            entity_name: '卡西·霍华德',
            kind: 'init',
            init_stage: '相熟',
            direction: '拉近',
            strength: '小',
            evidence: '两人约好周三中午一起看排练',
          },
        ],
        romance_events: [],
        physiology_events: [],
        social_relation_ops: [],
        knowledge_propagations: [],
        memory_events: ['卡西·霍华德', '汉娜'].map((name) => ({
          owner_names: [name], entity_names: [name], speaker_name: 'Lim',
          medium: name === '汉娜' ? '短信' : '当面', summary: '音乐社正在招新',
          source_type: 'told' as const, source_detail: '主角转告', salience: 'normal' as const,
        })),
        world_ripples: [],
        deceased_reports: [],
      },
      {
        chatId: 'c_52',
        revId: 'rev_18',
        floor: 18,
        storyTime: '2018-09-03 11:51',
        storyDay: 17777,
        storyOrder: 18,
        playerName: 'Lim',
        stanceEnabled: true,
        romanceAuto: false,
        physiologyEnabled: false,
        skillsEnabled: false,
      },
    );

    // 1) 主角自己的计划不因文字出现他人姓名而绑定给对方
    const promise = res.snapshot.threads.find((t) => t.title === '周三中午陪卡西看音乐社排练');
    expect(promise).toBeDefined();
    expect(promise?.owner_id).toBeNull();

    // 2) 正面纪要只有 1 条，绝不因知情传播复制出重复 chronicle；给汉娜的转述为 episodic
    const chronicles = res.memories.filter((m) => m.kind === 'chronicle');
    expect(chronicles.length).toBe(1);
    const toldHannah = res.memories.find((m) => m.kind === 'episodic' && m.owner_ids.includes('npc_hannah'));
    expect(toldHannah?.source_type).toBe('told');
    expect(chronicles[0].owner_ids).toEqual([]);
    expect(toldHannah?.propagation_path[0]).toMatchObject({ from_id: 'PLAYER', to_id: 'npc_hannah', medium: '短信' });
    expect(res.memories.find((m) => m.owner_ids.includes('npc_cassie'))?.propagation_path[0].medium).toBe('当面');

    // 3) 关系变动自动补齐 summary，不再留空显示「暂无往来记录」
    const cassieRel = res.snapshot.relations.find((r) => r.from_id === 'npc_cassie' && r.to_id === 'PLAYER');
    expect(cassieRel?.summary).toContain('约好周三中午一起看排练');

    // 4) SSE 流式请求带 stream_options.include_usage，若网关 400 拒绝则自动降级重发成功
    let calls = 0;
    const caller = createOpenAiCaller(
      { baseUrl: 'https://mock-usage-fallback.local/v1', apiKey: 'k', model: 'm-test', temperature: 0.2, maxTokens: 512 },
      async (_url, init) => {
        calls++;
        const parsed = JSON.parse(String(init?.body ?? '{}'));
        if (calls === 1) {
          expect(parsed.stream_options).toEqual({ include_usage: true });
          return new Response('Unknown parameter: stream_options', { status: 400 });
        }
        expect(parsed.stream_options).toBeUndefined();
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    );
    const resp = await caller({ messages: [{ role: 'user', content: 'hi' }] });
    expect(calls).toBe(2);
    expect(resp.usage.prompt).toBe(100);
  });

  it('零自然语言猜判守卫：正向互动含“没有拒绝/一点都不轻浮”绝不误扣好感或锁信，物品中文状态不擅自删除', async () => {
    const { applyRomanceEvents } = await import('@/rules/relation-rules');
    const npc = makeNpc('npc_r', '卡西', { romance_mode: 'on', gender: 'female' });
    const rels: import('@/storage/schema').RelationEdge[] = [
      {
        from_id: 'npc_r',
        to_id: 'PLAYER',
        summary: '相熟',
        affection_value: 50,
        affection_stage: '熟悉',
        trust_value: 50,
        tags: [],
        modifiers: [],
        history_points: [],
      },
    ];
    applyRomanceEvents(
      rels,
      [npc],
      [
        {
          entity_name: '卡西',
          axis: 'affection',
          direction: 'up',
          type: '没有拒绝反而靠近',
          strength: '中',
          evidence: '她并没有拒绝你，反而觉得你一点都不轻浮',
        },
      ],
      { revId: 'r1', floor: 10, storyTime: 'Day 1', storyDay: 1 },
    );
    expect(rels[0].affection_value).toBeGreaterThan(50);
    expect(rels[0].trust_locked).not.toBe(true);

    // 显式 direction="down" 才扣分
    const beforeDrop = rels[0].affection_value!;
    applyRomanceEvents(
      rels,
      [npc],
      [
        {
          entity_name: '卡西',
          axis: 'affection',
          direction: 'down',
          type: '语气生硬',
          strength: '小',
          evidence: '说话太冲让她不开心',
        },
      ],
      { revId: 'r2', floor: 11, storyTime: 'Day 1', storyDay: 1 },
    );
    expect(rels[0].affection_value!).toBeLessThan(beforeDrop);
  });
});
