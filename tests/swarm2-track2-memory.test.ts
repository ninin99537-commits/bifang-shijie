import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorldReadAPI } from '@/director-bridge/api';
import { applyWorldInjection, createHostFetch, planWorldbookDiff, syncWorldbookEntries } from '@/host/st-host';
import {
  clearRetrieverCaches, DecisionKeyPool, normalizeDecisionsUrl, prewarmMemoryVectors, searchMemoriesHybrid,
  type HybridSearchOptions,
} from '@/memory/hybrid-retriever';
import { searchMemoriesL1 } from '@/memory/retrieval';
import {
  buildSnapshotRecallCandidates, collectUnmatchedGreenlightCandidates, partitionPublicWorldThreads,
  projectWorldbookEntries, renderMemoryPrompt, type WorldbookEntrySpec,
} from '@/projection/worldbook';
import { MemoryWorldRepository } from '@/storage/repository';
import { hashText, MemoryRecordSchema, RevisionSchema, type MemoryRecord } from '@/storage/schema';

const chatId = 'track2';
const embedding = { baseUrl: 'https://vector.invalid', apiKey: '', model: 'vector' };
const decisions = { baseUrl: 'https://score.invalid', keysRaw: 'simulated', model: 'judge' };
const request = { query: '渡口', max_order: 100, ancestor_rev_ids: new Set(['head']) };
const hidden = /雾阁|灰雀|hidden_id|hidden_old|密档原文/;

function memory(id: string, patch: Partial<MemoryRecord> = {}): MemoryRecord {
  return MemoryRecordSchema.parse({
    chat_id: chatId, memory_id: id, created_rev_id: 'head', source_type: 'witnessed',
    summary: '渡口 ' + id, visibility: 'public', created_at: 1, reveal_order: 1,
    content_hash: hashText(id), ...patch,
  });
}

function search(allMemories: MemoryRecord[], fetchFn: typeof fetch, extra: Partial<HybridSearchOptions> = {}) {
  return searchMemoriesHybrid({
    repo: new MemoryWorldRepository(), chatId, disclosureEdges: [], allMemories, request,
    config: { decisions }, minDecisionScore: 1.8, fetchFn, keyPool: new DecisionKeyPool(), ...extra,
  });
}

function answer(init: RequestInit | undefined, score = 3) {
  const { questions, input } = JSON.parse(String(init?.body));
  if (Array.isArray(input)) return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 0] })) });
  return Response.json({ answers: Object.fromEntries(Object.keys(questions).map(id => [id, { score }])) });
}

function scene() {
  const thread = { title: '渡口约定', content: '归还渡船', owner_id: 'boat', location_region_id: 'port' };
  const rumor = { status: 'ripe', origin_region_id: 'port', earliest_reveal_day: 1, core_fact: '丢失凭据' };
  return RevisionSchema.parse({
    chat_id: chatId, rev_id: 'head', floor: 8, story_order: 100, story_day: 1, created_at: 1,
    player_region_id: 'port',
    snapshot: {
      entities: [
        { entity_id: 'hidden_id', name: '雾阁', aliases: ['灰雀'], merged_from_ids: ['hidden_old'],
          kind: 'faction', visibility: 'secret' },
        { entity_id: 'port', name: '渡口', kind: 'region', adjacent_region_ids: ['hidden_id'],
          background: '雾阁旧址', situation: '行船照常' },
        { entity_id: 'boat', name: '船夫', aliases: ['灰雀', '老吴'], kind: 'npc', appearance: '戴斗笠',
          background: '灰雀的弟弟', scars: ['守城', '曾见雾阁'], core_boundary: '拒绝雾阁',
          state: { doing: '整理缆绳', next_intent: '寻找灰雀', secret_scheme: '给雾阁报信' } },
      ],
      relations: [
        { from_id: 'boat', to_id: 'PLAYER', tags: ['同乡', '雾阁同僚'], formal_title: '灰雀弟子',
          summary: '认识灰雀', impression: '受命于雾阁', modifiers: [{ modifier_id: 'mark', label: '雾阁旧债' }],
          history_points: [{ rev_id: 'head', floor: 1, story_time: '', axis: 'stance', value: 5,
            stage_label: '试探', reason: '受雾阁指示' }] },
        { from_id: 'boat', to_id: 'hidden_id', summary: '暗中联络' },
      ],
      threads: [
        { ...thread, kind: 'promise', thread_id: 'safe', catalyst: '明晚碰面' },
        { ...thread, kind: 'promise', thread_id: 'p', catalyst: '取回灰雀的信', counterparty_ids: ['PLAYER', 'hidden_id'] },
        { ...thread, kind: 'world_plot', thread_id: 'unsafe', content: '雾阁开会' },
        { ...thread, kind: 'world_plot', thread_id: 'sign', visibility: 'secret', external_sign: '门前见到雾阁' },
        { ...thread, kind: 'world_plot', thread_id: 'local', visibility: 'secret', external_sign: '河面泛红' },
        ...Array.from({ length: 4 }, (_, i) => ({ ...thread, kind: 'schedule', thread_id: 'ship' + i,
          title: '渡船开航' + i, catalyst: '雾阁接应' })),
      ],
      clues: [{ clue_id: 'clue', title: '无主的信', question: '灰雀在哪里？', related_names: ['船夫', '灰雀'],
        knowers: ['船夫', 'hidden_id'], misinformed: ['雾阁'], confirmed_facts: ['船已到', '雾阁有密信'],
        next_step: '询问灰雀' }],
      rumors: [
        { ...rumor, rumor_id: 'r', mutated_text: '东岸断桥', channels: ['boat', 'hidden_id'], external_sign: '灰雀现身' },
        { ...rumor, rumor_id: 'bad', mutated_text: '雾阁密谈' },
      ],
      metrics: [
        { metric_id: 'b', kind: 'growth', value: 90, trend: 'rising', name: '大桥建设' },
        { metric_id: 'f', kind: 'pressure', value: 90, trend: 'rising', name: '洪灾' },
      ],
    },
  });
}

afterEach(() => {
  clearRetrieverCaches();
  vi.unstubAllGlobals();
});

describe('公开投影与远程请求', () => {
  it('公开约定和日程只携带安全的触发条件，向量、粗筛和细评的实际请求均不泄密', async () => {
    const rev = scene();
    const virtual = buildSnapshotRecallCandidates(rev);
    expect(virtual.map(m => m.memory_id)).toEqual(['vthr:safe', 'vthr:p', 'vthr:ship3']);
    expect(virtual.map(m => m.open_hooks)).toEqual([['明晚碰面'], [], []]);
    expect(JSON.stringify(partitionPublicWorldThreads(rev, new Set(['port'])))).not.toMatch(hidden);
    const rows = [
      ...virtual, memory('hook', { open_hooks: ['等待开航', '交给灰雀'], full_text: '去雾阁取货' }),
      ...Array.from({ length: 38 }, (_, i) => memory('filler' + i)),
    ];
    const bodies: string[] = [];
    await search(rows, async (_, init) => {
      bodies.push(String(init?.body));
      return answer(init);
    }, {
      request: { ...request, entities: rev.snapshot.entities, limit: 50, dedup: false },
      config: { embedding, decisions }, maxInlineEmbed: 50,
    });
    const sent = bodies.join();
    expect(sent).toContain('等待开航');
    expect(sent).toContain('明晚碰面');
    expect(sent).toContain('完整历史记忆原文');
    expect(sent).toContain('候选历史记忆概要');
    expect(sent).toContain('vector');
    expect(sent).not.toMatch(hidden);
    expect(rev.snapshot.threads[1].catalyst).toContain('灰雀');
  });

  it('世界书与导演公开查询共用字段过滤，保留安全事实、原快照和全知视图', async () => {
    const rev = scene();
    const clean = memory('ok', {
      summary: '渡口寻人', full_text: '看到雾阁的船', key_dialogue: '去找灰雀', source_detail: '来自雾阁',
      owner_ids: ['boat', 'hidden_id'], entity_ids: ['hidden_old', 'boat'], focal_entity_ids: ['hidden_id'],
      concepts: ['渡口', '灰雀'], open_hooks: ['问问雾阁'], location: '雾阁',
      propagation_path: [{ from_id: 'hidden_id', to_id: 'boat', medium: '密信', story_time: '', distorted: false }],
    });
    const bad = memory('bad', { summary: '渡口有雾阁的人', kind: 'chronicle', pinned: true });
    const repo = new MemoryWorldRepository();
    await repo.commitRound({ revision: rev, memories: [clean, bad] });
    const before = structuredClone(rev);
    const api = createWorldReadAPI(repo);
    const scope = { scope: 'public' } as const;
    const head = await api.getCurrentRevision(chatId, scope);
    const threads = await api.getActiveThreads(chatId, scope);
    const rumors = await api.getReachableRumors(chatId, undefined, scope);
    const recall = await api.searchMemories(chatId, { query: '渡口', ...scope });
    expect(head?.snapshot.relations).toMatchObject([{ tags: ['同乡'], modifiers: [] }]);
    expect(head?.snapshot.clues).toMatchObject([{ related_names: ['船夫'], confirmed_facts: ['船已到'] }]);
    expect(threads.find(t => t.thread_id === 'p')?.counterparty_ids).toEqual(['PLAYER']);
    expect(rumors).toMatchObject([{ channels: ['boat'], core_fact: '', mutated_text: '东岸断桥' }]);
    expect(recall.hits).toMatchObject([{ memory: {
      memory_id: 'ok', owner_ids: ['boat'], entity_ids: ['boat'], focal_entity_ids: [], propagation_path: [],
    } }]);
    const entries = projectWorldbookEntries(rev, {
      pinnedMemories: [bad], chronicleIndex: [bad], recalledMemories: [clean, bad],
    });
    expect(JSON.stringify([head, threads, rumors, recall, entries])).not.toMatch(hidden);
    const text = renderMemoryPrompt(entries, '老吴');
    for (const fact of ['戴斗笠', '行船照常', '河面泛红', '船已到', '渡口寻人', '同乡']) expect(text).toContain(fact);
    expect(rev).toEqual(before);
    expect((await api.getActiveThreads(chatId)).find(t => t.thread_id === 'p')?.catalyst).toContain('灰雀');
    expect((await api.searchMemories(chatId, { query: '雾阁' })).hits).toHaveLength(2);
  });

  it('幕后私密记录可在本地检索，向量预热与在线召回只发送公开字段', async () => {
    const rev = scene();
    const repo = new MemoryWorldRepository();
    const rows = [
      memory('mem_notice', { visibility: 'secret', summary: '渡口密档原文', owner_ids: ['boat'] }),
      memory('reflect', { kind: 'reflection', summary: '密档原文' }),
      memory('news', { open_hooks: ['灰雀送信'], key_dialogue: '问雾阁' }),
    ];
    await repo.commitRound({ revision: rev, memories: rows });
    const bodies: string[] = [];
    const fetchFn: typeof fetch = async (_, init) => {
      bodies.push(String(init?.body));
      return answer(init);
    };
    expect(await prewarmMemoryVectors({ repo, chatId, memories: rows, config: { embedding }, fetchFn })).toBe(1);
    const args = { repo, request: { ...request, entities: rev.snapshot.entities }, config: { embedding, decisions } };
    const backstage = await search(rows, fetchFn, { ...args, skipL3: true });
    expect(backstage.hits.map(h => h.memory.memory_id)).toContain('mem_notice');
    const main = await search(rows, fetchFn, args);
    expect(main.hits.map(h => h.memory.memory_id)).toEqual(['news']);
    const before = bodies.length;
    await search(rows, fetchFn, { ...args, request: { ...args.request, query: '灰雀在渡口吗？' } });
    expect(bodies).toHaveLength(before);
    expect(bodies.join()).not.toMatch(hidden);
    expect(bodies.join()).toContain('渡口 news');
    expect(rows[2].open_hooks).toEqual(['灰雀送信']);
  });

  it('九成建设进度和九成压力分别用正向和预警措辞', () => {
    const overview = projectWorldbookEntries(scene()).find(e => e.id === 'overview')!.content;
    expect(overview).toContain('大桥建设（接近完成·走高）');
    expect(overview).toContain('洪灾（高危临界·走高）');
  });

  it('已经传到当地的公开说法可包含原事实，异地仍不可见', () => {
    const rev = scene();
    const rumor = rev.snapshot.rumors[0];
    rumor.spread_scope = 'local';
    rumor.mutated_text = '听说' + rumor.core_fact;
    expect(renderMemoryPrompt(projectWorldbookEntries(rev), '')).toContain(rumor.mutated_text);
    rev.player_region_id = null;
    expect(renderMemoryPrompt(projectWorldbookEntries(rev), '')).not.toContain(rumor.core_fact);
  });
});

describe('三路召回', () => {
  it.each([
    { stage: '粗筛', prefix: 'c', size: 43, failed: 13 },
    { stage: '细评', prefix: 'q', size: 11, failed: 3 },
  ])('$stage 部分断线保留真实命中的原序，不混入补全项，也不缓存失败', async ({ stage, prefix, size, failed }) => {
    const rows = Array.from({ length: size }, (_, i) => memory('case' + i, { reveal_order: i + 1 }));
    rows.push(memory('unmatched', { summary: '山顶民宿' }));
    let offline = true;
    let calls = 0;
    const run = () => search(rows, async (_, init) => {
      calls++;
      const { questions, input } = JSON.parse(String(init?.body));
      if (offline && questions[prefix + '0'] && input.includes('渡口 case0')) throw Error('模拟断线');
      return answer(init, offline ? 3 : 0);
    }, { request: { ...request, limit: 60, dedup: false } });
    const result = await run();
    expect(result.degrade_reasons.join()).toContain(stage);
    expect(result.radar).toContain('精排部分成功');
    expect(result.hits).toHaveLength(size);
    const fallback = result.hits.filter(h => !h.reasons.some(s => s.startsWith('L3')));
    expect(fallback.map(h => h.memory.memory_id)).toEqual(
      Array.from({ length: failed }, (_, i) => 'case' + (failed - i - 1)),
    );
    expect(result.hits[0].reasons).toContain('L3:3');
    expect(result.hits[1]).toEqual(fallback[0]);
    expect(result.hits.some(h => h.memory.memory_id === 'unmatched')).toBe(false);
    const firstCalls = calls;
    offline = false;
    expect((await run()).hits).toHaveLength(0);
    expect(calls).toBeGreaterThan(firstCalls);
  });

  it('纯向量命中也能在精排故障时保住名次，成功批次的零分仍被排除', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => memory('vec' + i, { summary: '水路 ' + i }));
    const result = await search(rows, async (_, init) => {
      const { questions, input } = JSON.parse(String(init?.body));
      if (questions && input.includes('水路 8')) throw Error('超时');
      return answer(init, 0);
    }, { config: { embedding, decisions } });
    expect(result.mode).toBe('degraded_no_l3');
    expect(result.hits.map(h => h.memory.memory_id)).toEqual(['vec8', 'vec9']);
    expect(result.hits[0].reasons).toContain('L2');
  });

  it.each([true, false])('未结约定及原话独立留位，严格检查分支、时间、失效与保密性，开启精排为 %s', async enabled => {
    const rows = [
      memory('vthr:pending', { summary: '交回借书证' }),
      memory('source', { kind: 'chronicle', summary: '借证', key_dialogue: '下周一归还。' }),
      memory('expired', { summary: '过期材料', invalidated_rev_ids: ['head'] }),
      memory('future', { summary: '未到时机', reveal_order: 101 }),
      memory('other', { summary: '分支材料', created_rev_id: 'other' }),
      memory('secret', { summary: '渡口密档原文', visibility: 'secret' }),
      memory('inner', { summary: '渡口心声', kind: 'reflection' }),
      memory('hidden_name', { summary: '灰雀的委托' }),
    ];
    const sent: string[] = [];
    const res = await search([...rows, memory('ranked')], async (_, init) => {
      sent.push(String(init?.body));
      return answer(init, 0);
    }, {
      request: { ...request, limit: 2, entities: scene().snapshot.entities, reserve: { chronicles: 1, others: 1 } },
      pendingIds: new Set(rows.map(m => m.memory_id)), config: { decisions: { ...decisions, enabled } },
    });
    expect(res.hits.map(h => h.memory.memory_id).sort()).toEqual(['source', 'vthr:pending']);
    expect(res.hits.find(h => h.memory.memory_id === 'source')?.memory.key_dialogue).toBe('下周一归还。');
    expect(sent.length > 0).toBe(enabled);
    expect(sent.join()).not.toMatch(/过期材料|未到时机|分支材料|密档原文|渡口心声|灰雀/);
  });

  it('时间桶走统一去重并在后续桶补足两类配额，可显式关闭去重', () => {
    const rows = [
      memory('early', { summary: '渡口停船', reveal_order: 1 }),
      memory('copy', { summary: '渡口停船', reveal_order: 21 }),
      memory('third', { summary: '渡口验货', reveal_order: 41 }),
      memory('late', { summary: '渡口开航', reveal_order: 61 }),
      memory('chapter', { summary: '渡口封锁', kind: 'chronicle', reveal_order: 81 }),
    ];
    const select = (dedup: boolean) => searchMemoriesL1(rows, [], {
      ...request, sort_by: 'diversity', dedup, limit: 3, reserve: { chronicles: 1, others: 2 },
    }).hits.map(h => h.memory.memory_id);
    expect(select(true)).toEqual(['early', 'third', 'chapter']);
    expect(select(false)).toEqual(['early', 'copy', 'chapter']);
  });

  it('同样的命中近期得分稍高，高重要度与铭刻的旧事仍可排在前面', () => {
    const rows = [
      memory('old'), memory('recent', { reveal_order: 100 }),
      memory('important', { salience: 'high' }), memory('pinned', { pinned: true }),
    ];
    const hits = searchMemoriesL1(rows, [], { ...request, dedup: false }).hits;
    const scores = Object.fromEntries(hits.map(h => [h.memory.memory_id, h.score]));
    expect(scores.recent).toBeGreaterThan(scores.old);
    expect(scores.old).toBeGreaterThan(scores.recent * 0.93);
    expect(scores.pinned).toBeGreaterThan(scores.recent);
    expect(scores.important).toBeGreaterThan(scores.recent);
    const empty = searchMemoriesL1(rows, [], { ...request, query: '', dedup: false });
    expect(empty.hits.map(h => h.memory.memory_id)).toEqual(['pinned', 'important', 'recent', 'old']);
  });
});

describe('宿主投影', () => {
  const detail: WorldbookEntrySpec = {
    id: 'detail:ann', constant: false, keys: ['Ann', '安'], content: '船夫档案', comment: '船夫',
    role: 'detail', semanticEligible: true,
  };
  function host() {
    const setExtensionPrompt = vi.fn();
    const ctx = { chatId, characterId: 1, characters: { 1: { avatar: 'old.png' } }, setExtensionPrompt };
    const th = {
      getChatWorldbookName: () => 'track-book',
      getWorldbook: vi.fn(async (): Promise<Record<string, unknown>[]> => []),
      replaceWorldbook: vi.fn(), rebindChatWorldbook: vi.fn(), deleteWorldbook: vi.fn(),
    };
    vi.stubGlobal('SillyTavern', { getContext: () => ctx });
    vi.stubGlobal('TavernHelper', th);
    vi.stubGlobal('localStorage', { getItem: () => '{}', setItem: vi.fn() });
    return { ctx, th };
  }

  it.each(['direct', 'write', 'cleanup'])('同一聊天和角色编号切卡，取消等待中的 %s', async action => {
    const { ctx, th } = host();
    th.getWorldbook.mockImplementationOnce(async () => {
      ctx.characters[1].avatar = 'new.png';
      return action === 'cleanup' ? planWorldbookDiff([], [detail]).nextEntries : [];
    });
    const ok = action === 'direct' ? await syncWorldbookEntries([detail])
      : await applyWorldInjection([detail], action === 'cleanup' ? 'off' : 'chat', '', {
        expectedChatId: chatId, sweepStaleBooks: true, deleteEmptyChatBook: true,
      });
    expect(th.getWorldbook).toHaveBeenCalled();
    expect(ok).toBe(false);
    expect(th.replaceWorldbook).not.toHaveBeenCalled();
    expect(th.rebindChatWorldbook).not.toHaveBeenCalled();
    expect(th.deleteWorldbook).not.toHaveBeenCalled();
    if (action !== 'cleanup') expect(ctx.setExtensionPrompt).not.toHaveBeenCalled();
  });

  it('世界书、内存与语义补亮按相同的独立英文词和中文长度规则去重', async () => {
    const { ctx } = host();
    for (const [recent, matched] of [['Annex 安', false], ['x_ann', false], ['遇到 ANN。', true]] as const) {
      expect(collectUnmatchedGreenlightCandidates([detail], recent)).toHaveLength(matched ? 0 : 1);
      expect(renderMemoryPrompt([detail], recent).includes(detail.content)).toBe(matched);
      expect(await applyWorldInjection([detail], 'chat', recent, { forceActivateIds: new Set([detail.id]) })).toBe(true);
      expect(ctx.setExtensionPrompt.mock.calls.at(-1)![1].includes(detail.content)).toBe(!matched);
    }
  });
});

describe('密钥租约', () => {
  it.each([true, false])('所有密钥在途时返回无空闲，释放核对持有者且过期可重用，隔离模式为 %s', isolated => {
    const pool = new DecisionKeyPool({ isolated });
    const other = isolated ? pool : new DecisionKeyPool({ isolated });
    const keys = ['sim-A', 'sim-B'];
    pool.lease(keys[0], 100, 'first', 1);
    expect(other.acquire(keys, 2)).toBe(keys[1]);
    other.lease(keys[1], 100, 'second', 2);
    pool.release(keys[0], 'wrong');
    expect(other.acquire(keys, 3)).toBeNull();
    expect(pool.acquire([keys[0]], 3)).toBeNull();
    pool.release(keys[0], 'first');
    expect(other.acquire(keys, 4)).toBe(keys[0]);
    expect(pool.acquire([keys[1]], 102)).toBe(keys[1]);
    other.release(keys[1], 'second');
  });

  it('单密钥自动串行处理所有细评批次，无冲突或缺批', async () => {
    let active = 0, peak = 0, count = 0;
    const res = await search(Array.from({ length: 19 }, (_, i) => memory('rank' + i)), async (_, init) => {
      peak = Math.max(peak, ++active);
      count++;
      await Promise.resolve();
      active--;
      return answer(init);
    }, { request: { ...request, dedup: false, limit: 19 } });
    expect([peak, count, res.hits.length]).toEqual([1, 3, 19]);
    expect(res.degrade_reasons).toEqual([]);
  });
});

describe('SystemOne (Mobius-1) 协议与跨域代理', () => {
  it('谷歌主精排遇安全拦截时不冷却正常密钥，自动按 SystemOne 协议秒切备用 Mobius-1', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const pool = new DecisionKeyPool({ isolated: true });
    const res = await search([memory('intimate_hit'), memory('irrelevant')], async (url, init) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      calls.push({ url: String(url), headers, body });
      if (String(url).includes('score.invalid')) {
        return new Response(JSON.stringify({ error: { status: 'PROHIBITED_CONTENT', message: 'Blocked by SAFETY' } }), { status: 400 });
      }
      return Response.json({ answers: { q0: { type: 'score', score: 2.6, confidence: 0.9 }, q1: { type: 'score', score: 0.1, confidence: 0.95 } } });
    }, {
      keyPool: pool,
      config: {
        decisions: {
          ...decisions,
          keysRaw: 'google-k1\ngoogle-k2',
          fallbackLlm: { baseUrl: 'https://app.vllm-sr.ai', apiKey: 'vsr-test-key', model: 'vllm-sr/mobius-1' },
        },
      },
      minDecisionScore: 1,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0].headers['x-goog-api-key']).toBe('google-k1');
    expect(calls[0].body).toHaveProperty('input');
    // 谷歌遇安全拦截应立即切备用，不消耗第二把密钥也不冷却第一把密钥
    expect(pool.acquire(['google-k1'], Date.now())).toBe('google-k1');
    expect(calls[1].url).toBe('https://app.vllm-sr.ai/v1/systemone');
    expect(calls[1].headers.authorization).toBe('Bearer vsr-test-key');
    expect(calls[1].body).toHaveProperty('state');
    expect(calls[1].body).not.toHaveProperty('input');
    const q0 = (calls[1].body.questions as Record<string, Record<string, unknown>>).q0;
    expect(q0.type).toBe('score');
    expect(Array.isArray(q0.criteria)).toBe(true);
    expect(q0).not.toHaveProperty('min');
    expect(q0).not.toHaveProperty('max');
    expect(res.hits.map((h) => h.memory.memory_id)).toEqual(['intimate_hit']);
  });

  it('SystemOne 也可直接填作主精排并自动归一化地址与 Bearer 鉴权', async () => {
    expect(normalizeDecisionsUrl('https://app.vllm-sr.ai', 'vllm-sr/mobius-1')).toBe('https://app.vllm-sr.ai/v1/systemone');
    expect(normalizeDecisionsUrl('https://app.vllm-sr.ai/v1/systemone')).toBe('https://app.vllm-sr.ai/v1/systemone');
    let seenAuth = '', seenState = false;
    const res = await search([memory('m_sys1')], async (url, init) => {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenAuth = headers.get('authorization') ?? '';
      seenState = typeof body.state === 'string' && !('input' in body);
      expect(String(url)).toBe('https://app.vllm-sr.ai/v1/systemone');
      return Response.json({ answers: { q0: { type: 'score', score: 2.4, confidence: 0.88 } } });
    }, {
      config: { decisions: { baseUrl: 'https://app.vllm-sr.ai', keysRaw: 'vsr-primary', model: 'vllm-sr/mobius-1' } },
      minDecisionScore: 1,
    });
    expect(seenAuth).toBe('Bearer vsr-primary');
    expect(seenState).toBe(true);
    expect(res.hits.map((h) => h.memory.memory_id)).toEqual(['m_sys1']);
  });

  it('宿主网络封装在浏览器跨域拦截时自动附带 CSRF 头转走酒馆 /proxy/，未开代理时给出中文指引', async () => {
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:8000' });
    vi.stubGlobal('SillyTavern', { getContext: () => ({ getRequestHeaders: () => ({ 'X-CSRF-Token': 'csrf-123' }) }) });
    const seen: Array<{ url: string; csrf: string | null; auth: string | null }> = [];
    const baseFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const h = new Headers(init?.headers);
      seen.push({ url, csrf: h.get('x-csrf-token'), auth: h.get('authorization') });
      if (url.startsWith('https://')) throw new TypeError('Failed to fetch');
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    const hostFetch = createHostFetch(baseFetch);
    const r1 = await hostFetch('https://app.vllm-sr.ai/v1/systemone', { method: 'POST', headers: { Authorization: 'Bearer k1' } });
    expect(r1.ok).toBe(true);
    // 第二次同源直接走代理，不再触发无谓跨域预检报错
    await hostFetch('https://app.vllm-sr.ai/v1/systemone', { method: 'POST', headers: { Authorization: 'Bearer k1' } });
    expect(seen.map((s) => s.url)).toEqual([
      'https://app.vllm-sr.ai/v1/systemone',
      '/proxy/' + encodeURIComponent('https://app.vllm-sr.ai/v1/systemone'),
      '/proxy/' + encodeURIComponent('https://app.vllm-sr.ai/v1/systemone'),
    ]);
    expect(seen[1].csrf).toBe('csrf-123');
    expect(seen[1].auth).toBe('Bearer k1');

    const disabledFetch = createHostFetch(async (input: RequestInfo | URL) => {
      if (String(input).startsWith('https://')) throw new TypeError('Failed to fetch');
      return new Response('Cannot POST /proxy/...', { status: 404, headers: { 'Content-Type': 'text/html' } });
    });
    await expect(disabledFetch('https://app.vllm-sr.ai/v1/systemone', { method: 'POST' })).rejects.toThrow('enableCorsProxy: true');
  });
});
