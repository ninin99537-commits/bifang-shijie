import { describe, expect, it } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  DEFAULT_DECISIONS_MIN_SCORE,
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  RevisionSchema,
  type EntityRecord,
  type MemoryRecord,
  type Revision,
} from '@/storage/schema';
import {
  clearDecisionScoreCache,
  DecisionKeyPool,
  FINE_BATCH_SIZE,
  FULL_COARSE_LIMIT,
  parseDecisionKeys,
  prewarmMemoryVectors,
  searchMemoriesHybrid,
  selectSemanticGreenlightEntries,
} from '@/memory/hybrid-retriever';
import { resolveRecallTimeouts, runLlmRerankBatch } from '@/memory/llm-reranker';
import {
  buildSnapshotRecallCandidates,
  collectUnmatchedGreenlightCandidates,
  partitionSnapshotRecall,
  projectWorldbookEntries,
  renderMemoryPrompt,
} from '@/projection/worldbook';
import { WorldEngine } from '@/engine/pipeline';

function mkMem(id: string, summary: string, rev = 'r1'): MemoryRecord {
  return {
    memory_id: id,
    chat_id: 'c1',
    kind: 'episodic',
    owner_ids: [],
    entity_ids: [],
    focal_entity_ids: [],
    concepts: [],
    open_hooks: [],
    summary,
    propagation_path: [],
    source_type: 'witnessed',
    source_detail: '正文',
    salience: 'normal',
    pinned: false,
    locked: false,
    reveal_order: 1,
    created_rev_id: rev,
    invalidated_rev_ids: [],
    content_hash: hashText(summary),
    story_time: '第1天',
    story_day: 1,
    created_at: 1,
  };
}

describe('公开记忆、向量与统一精排', () => {
  const embedding = { baseUrl: 'https://vector.invalid', apiKey: '', model: 'test-vector' };
  const decisions = { baseUrl: 'https://score.invalid', keysRaw: 'simulated', model: 'test-score' };
  const request = { query: '渡口', max_order: 1, ancestor_rev_ids: new Set(['r1']) };

  function snapshot() {
    return RevisionSchema.parse({
      chat_id: 'c1', rev_id: 'r1', story_order: 1, story_day: 1, floor: 1, created_at: 1, player_region_id: 'here',
      snapshot: {
        entities: [
          { entity_id: 'here', kind: 'region', name: '渡口' },
          { entity_id: 'far', kind: 'region', name: '北城' },
        ],
        rumors: [
          { rumor_id: 'far', origin_region_id: 'far', spread_scope: 'local', status: 'ripe', earliest_reveal_day: 1,
            core_fact: '粮仓已空', mutated_text: '城中断粮', external_sign: '仓门封条' },
          { rumor_id: 'hidden', visibility: 'secret', status: 'ripe', earliest_reveal_day: 1,
            core_fact: '暗渡军饷', mutated_text: '军船夜航' },
        ],
      },
    });
  }

  it('已有实体表也检查未传到本地和保密的消息，查询、向量、精排和降级结果都遵守同一范围', async () => {
    const repo = new MemoryWorldRepository();
    const rev = snapshot();
    const rows = [
      mkMem('far', '渡口听说城中断粮'), mkMem('secret', '渡口传出军船夜航'),
      { ...mkMem('safe', '渡口恢复通航'), full_text: '粮仓已空', location: '仓门封条', concepts: ['暗渡军饷'],
        key_dialogue: '军船夜航', open_hooks: ['城中断粮'], source_detail: '临时保密内容' },
    ];
    await repo.commitRound({ revision: rev, memories: rows });
    const bodies: string[] = [];
    const fetchFn: typeof fetch = async (_, init) => {
      bodies.push(String(init?.body));
      const { input } = JSON.parse(String(init?.body));
      if (Array.isArray(input)) return Response.json({ data: input.map(() => ({ embedding: [1, 0] })) });
      return Response.json({ answers: { q0: { score: 3 } } });
    };
    const opts = {
      chatId: 'c1', repo, allMemories: rows, disclosureEdges: [], request: { ...request, entities: rev.snapshot.entities },
      config: { embedding, decisions }, fetchFn, hiddenTexts: ['临时保密内容'], keyPool: new DecisionKeyPool(),
    };
    const result = await searchMemoriesHybrid(opts);
    expect(result.mode).toBe('full');
    expect(result.hits.map(h => h.memory.memory_id)).toEqual(['safe']);
    expect(bodies.filter(body => body.includes('渡口恢复通航'))).toHaveLength(2);
    const vectorOnly = await searchMemoriesHybrid({ ...opts, skipL3: true, hiddenTexts: undefined });
    const blocked = await searchMemoriesHybrid({ ...opts, request: { ...opts.request, query: '渡口军船夜航' } });
    expect(blocked.mode).toBe('fallback_local');
    expect(bodies).toHaveLength(4);
    const local = await searchMemoriesHybrid({ ...opts, config: { embedding }, fetchFn: async () => { throw Error('离线'); } });
    expect(local.mode).toBe('fallback_local');
    expect(JSON.stringify([bodies, result, blocked, local])).not.toContain('临时保密内容');
    for (const text of ['粮仓已空', '城中断粮', '仓门封条', '暗渡军饷', '军船夜航']) {
      expect(JSON.stringify([bodies, result, vectorOnly, blocked, local])).not.toContain(text);
    }
    expect(rows[2].full_text).toBe('粮仓已空');
  });

  it('预热与在线检索共用实际发送文本的指纹，只改地点也重新计算向量', async () => {
    const repo = new MemoryWorldRepository();
    const memory = { ...mkMem('location', '寄存行李'), location: '车站', key_dialogue: '等我回来。', concepts: ['寄存'] };
    const documents: string[] = [];
    const fetchFn: typeof fetch = async (_, init) => {
      const { input } = JSON.parse(String(init?.body)) as { input: string[] };
      return Response.json({ data: input.map(text => {
        if (text !== request.query) documents.push(text);
        return { embedding: text.startsWith('车站') ? [0, 1] : [1, 0] };
      }) });
    };
    const opts = { repo, chatId: 'c1', config: { embedding }, fetchFn };
    expect(await prewarmMemoryVectors({ ...opts, memories: [memory] })).toBe(1);
    const search = () => searchMemoriesHybrid({ ...opts, request, allMemories: [memory], disclosureEdges: [] });
    expect((await search()).hits).toHaveLength(0);
    memory.location = '客栈';
    expect((await search()).hits.map(h => h.memory.memory_id)).toEqual(['location']);
    expect(await prewarmMemoryVectors({ ...opts, memories: [memory] })).toBe(0);
    expect(documents).toEqual(['车站 寄存行李 等我回来。 寄存', '客栈 寄存行李 等我回来。 寄存']);
    const [saved] = await repo.getVectorsByModel('c1', embedding.model);
    expect(saved.content_hash).toBe(hashText(documents[1]));
    expect(memory.content_hash).toBe(hashText(memory.summary));
  });

  it('虚拟条目改地点后重新匹配并精排，原文不变时只编码查询，不落盘', async () => {
    const repo = new MemoryWorldRepository();
    const memory = { ...mkMem('vthr:location', '取回书信'), location: '青城' };
    const sent: string[] = [];
    const run = () => searchMemoriesHybrid({
      chatId: 'c1', repo, allMemories: [memory], disclosureEdges: [], request, config: { embedding, decisions },
      minDecisionScore: 1, keyPool: new DecisionKeyPool(),
      fetchFn: async (_, init) => {
        const { input } = JSON.parse(String(init?.body));
        sent.push(String(input));
        return Array.isArray(input) ? Response.json({ data: [{ embedding: [1, 0] }] })
          : Response.json({ answers: { q0: { score: input.includes('白城') ? 3 : 0 } } });
      },
    });
    expect((await run()).hits).toHaveLength(0);
    expect((await run()).hits).toHaveLength(0);
    memory.location = '白城';
    expect((await run()).hits).toHaveLength(1);
    expect(sent.filter(text => text.includes('青城'))).toHaveLength(2);
    expect(sent.filter(text => text.includes('白城'))).toHaveLength(2);
    expect(await repo.getVectorsByModel('c1', embedding.model)).toEqual([]);
  });

  it('SystemOne 主用与备用走同一协议，忽略未请求的编号并将 8 分限制到 3 分', async () => {
    const model = { baseUrl: 'https://router.invalid', apiKey: 'simulated', model: 'mobius-1' };
    const bodies: string[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      if (String(url).includes('score.invalid')) return new Response(null, { status: 400 });
      bodies.push(String(init?.body));
      return Response.json({ answers: { q0: { score: 8, confidence: 9 }, unrelated: { score: 2 } } });
    };
    const results = [];
    for (const provider of [
      { baseUrl: model.baseUrl, model: model.model, keysRaw: model.apiKey },
      { ...decisions, fallbackLlm: model },
    ]) {
      const result = await searchMemoriesHybrid({
        repo: new MemoryWorldRepository(), chatId: 'c1', allMemories: [mkMem('ferry', '渡口来信')],
        disclosureEdges: [], request, config: { decisions: provider }, fetchFn, keyPool: new DecisionKeyPool(),
      });
      expect(result.hits[0].reasons).toContain('L3:3');
      results.push(result.hits);
    }
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual(bodies[1]);
    expect(JSON.parse(bodies[0])).toHaveProperty('state');
    expect(results[0]).toEqual(results[1]);
  });

  it('精排补回的重复事实只保留一次，不合并其他见证人与未履行的约定', async () => {
    const rows = ['first', 'copy', 'other', 'vthr:p1', 'vthr:p2'].map(id =>
      ({ ...mkMem(id, '渡口还书'), owner_ids: [id === 'other' ? 'b' : 'a'] }));
    const run = (dedup: boolean) => searchMemoriesHybrid({
      chatId: 'c1', repo: new MemoryWorldRepository(), disclosureEdges: [], allMemories: rows,
      request: { ...request, dedup }, pendingIds: new Set(['vthr:p1', 'vthr:p2']),
      config: { decisions }, keyPool: new DecisionKeyPool(),
      fetchFn: async (_, init) => {
        const { questions } = JSON.parse(String(init?.body));
        return Response.json({ answers: Object.fromEntries(Object.keys(questions).map(id => [id, { score: 3 }])) });
      },
    });
    const ids = (await run(true)).hits.map(h => h.memory.memory_id);
    expect(ids).toHaveLength(4);
    expect(ids).toEqual(expect.arrayContaining(['other', 'vthr:p1', 'vthr:p2']));
    expect((await run(false)).hits).toHaveLength(5);
  });

  it('公开快照一次分出常驻、候选与未了约定的原话编号', () => {
    const source = snapshot();
    const rev = RevisionSchema.parse({ ...source, snapshot: {
      ...source.snapshot,
      rumors: [...source.snapshot.rumors, ...Array.from({ length: 4 }, (_, i) => ({
        rumor_id: 'r' + i, origin_region_id: 'here', status: 'ripe', earliest_reveal_day: 1,
        core_fact: '船次' + i, mutated_text: '船次' + i,
      }))],
      threads: [
        { thread_id: 'open', kind: 'promise', title: '还书', content: '归还原书', source_memory_id: 'quote' },
        { thread_id: 'closed', kind: 'promise', title: '借书', content: '已借', status: 'completed' },
        { thread_id: 'hidden', kind: 'promise', title: '保密', content: '城中断粮', source_memory_id: 'other' },
        ...Array.from({ length: 4 }, (_, i) => ({ thread_id: 't' + i, kind: 'schedule', title: '开船' + i, content: '出港' })),
      ],
    } });
    const plan = partitionSnapshotRecall(rev);
    expect(plan.ambientRumors.map(x => x.rumor.rumor_id)).toEqual(['r1', 'r2', 'r3']);
    expect(plan.ambientBlueLight.map(t => t.thread_id)).toEqual(['t0', 't1', 't2']);
    expect(plan.candidates.map(m => m.memory_id)).toEqual(['vrum:r0', 'vthr:open', 'vthr:t3']);
    expect(plan.pendingIds).toEqual(new Set(['vthr:open', 'quote']));
    expect(buildSnapshotRecallCandidates(rev)).toEqual(plan.candidates);
  });
});

describe('三路满配记忆引擎与逐级降级', () => {
  it('L2 增量向量指纹 + L3 Decisions 多 Key 轮询与 429 冷却 -> full 模式', async () => {
    const repo = new MemoryWorldRepository();
    const mems = [mkMem('m1', '茶馆里的一枚铜钥'), mkMem('m2', '街角买了热包子')];
    await repo.upsertMemories(mems);

    let embedCalls = 0;
    let decKeyOrder: string[] = [];
    let capturedDecisionBody: Record<string, unknown> | null = null;
    let capturedDecisionUrl = '';

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/embeddings')) {
        embedCalls++;
        const body = JSON.parse(String(init?.body)) as { input: string[] };
        const data = body.input.map((t, i) => ({
          index: i,
          embedding: t.includes('铜钥') || t.includes('钥匙') ? [1, 0, 0] : [0, 1, 0],
        }));
        return new Response(JSON.stringify({ data }), { status: 200 });
      }
      if (url.includes('/decisions')) {
        capturedDecisionUrl = url;
        const headers = new Headers(init?.headers);
        const key = headers.get('x-goog-api-key') ?? '';
        decKeyOrder.push(key);
        capturedDecisionBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (key === 'k1') {
          return new Response('rate limit', { status: 429 });
        }
        return new Response(
          JSON.stringify({
            answers: {
              q0: { type: 'score', score: 3, confidence: 0.9 },
              q1: { type: 'score', score: 0, confidence: 0.9 },
            },
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected url: ${url}`);
    };

    const keys = parseDecisionKeys('# 注释\nk1, k2\nk2; k3');
    expect(keys).toEqual(['k1', 'k2', 'k3']);

    const res1 = await searchMemoriesHybrid({
      chatId: 'c1',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: { query: '钥匙', max_order: 5, ancestor_rev_ids: new Set(['r1']) },
      config: {
        embedding: { baseUrl: 'https://emb.local/v1', apiKey: 'ek', model: 'bge-m3' },
        decisions: { baseUrl: 'https://dec.local', keysRaw: 'k1\nk2', model: 'gemini-decision-1' },
      },
      fetchFn: mockFetch,
      keyPool: new DecisionKeyPool(),
    });

    expect(res1.mode).toBe('full');
    expect(res1.hits[0].memory.memory_id).toBe('m1');
    expect(decKeyOrder).toEqual(['k1', 'k2']); // k1 429 后同次切换至 k2
    expect(capturedDecisionUrl).not.toContain('key='); // 必须走 x-goog-api-key 请求头
    const q0 = ((capturedDecisionBody as { questions?: Record<string, { instructions?: string; criteria?: unknown[] }> } | null)?.questions ?? {}).q0;
    expect(typeof q0?.instructions).toBe('string');
    expect(Array.isArray(q0?.criteria)).toBe(true);
    expect(q0?.criteria?.length).toBe(4);
    expect(embedCalls).toBe(2); // 1 次批量编码脏记录 + 1 次编码 query

    // 第二次查询同一批记忆：向量指纹未变，不应再次批量编码记忆
    embedCalls = 0;
    const res2 = await searchMemoriesHybrid({
      chatId: 'c1',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: { query: '钥匙', max_order: 5, ancestor_rev_ids: new Set(['r1']) },
      config: {
        embedding: { baseUrl: 'https://emb.local/v1', apiKey: 'ek', model: 'bge-m3' },
        decisions: { baseUrl: 'https://dec.local', keysRaw: 'k2', model: 'gemini-decision-1' },
      },
      fetchFn: mockFetch,
      keyPool: new DecisionKeyPool(),
    });
    expect(res2.mode).toBe('full');
    expect(embedCalls).toBe(1); // 仅编码 query，0 次重算历史向量
  });

  it('L3 失败退 degraded_no_l3；L2+L3 全挂退 fallback_local，绝不抛错', async () => {
    const repo = new MemoryWorldRepository();
    const mems = [mkMem('m1', '银铃暗号')];
    const failFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/embeddings')) {
        return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }), {
          status: 200,
        });
      }
      return new Response('boom', { status: 500 });
    };

    const noL3 = await searchMemoriesHybrid({
      chatId: 'c1',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: { query: '银铃', max_order: 5, ancestor_rev_ids: new Set(['r1']) },
      config: {
        embedding: { baseUrl: 'https://emb.local/v1', apiKey: 'ek', model: 'bge-m3' },
        decisions: { baseUrl: 'https://dec.local', keysRaw: 'k1', model: 'gemini-decision-1' },
      },
      fetchFn: failFetch,
    });
    expect(noL3.mode).toBe('degraded_no_l3');
    expect(noL3.degrade_reasons.length).toBe(1);

    const allFail = await searchMemoriesHybrid({
      chatId: 'c1',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: { query: '银铃', max_order: 5, ancestor_rev_ids: new Set(['r1']) },
      config: {
        embedding: { baseUrl: 'https://emb.local/v1', apiKey: 'ek', model: 'bge-m3' },
        decisions: { baseUrl: 'https://dec.local', keysRaw: 'k1', model: 'gemini-decision-1' },
      },
      fetchFn: async () => new Response('down', { status: 503 }),
    });
    expect(allFail.mode).toBe('fallback_local');
    expect(allFail.hits.length).toBe(1);
    expect(allFail.degrade_reasons.length).toBe(2);
  });

  it('精排完全断线时按实际命中取到上限，留足近期两条，不能拿无关旧事或秘密凑数', async () => {
    const repo = new MemoryWorldRepository();
    const revision: Revision = {
      rev_id: 'r1', chat_id: 'c1', floor: 60, swipe_id: 0, parent_rev_id: null, story_time: '13:37',
      story_day: 1, story_order: 60, floor_content_hash: 'h', player_region_id: null,
      stage1_ok: true, stage2_status: 'skipped', created_at: 60, snapshot: createEmptySnapshot(),
    };
    const events = [
      ...['家长会', '办公室', '图书馆', '实验室', '辅导中心', '年级组'].flatMap(place =>
        ['领表', '核对期限', '登记电话', '询问代办', '领取副本'].map(action => '科学课签字 ' + place + action)),
      '信箱回执 退回地址错误', '信箱回执 核对收件人', '信箱回执 已经补发',
      ...Array.from({ length: 6 }, (_, i) => '体育课集合' + i),
    ];
    const records = Array.from({ length: 60 }, (_, i) => ({
      ...mkMem('chr_' + i, events[i] ?? '篮球训练' + i),
      kind: 'chronicle' as const, created_at: i, reveal_order: i + 1,
    }));
    await repo.commitRound({ revision, memories: [...records,
      { ...records[0], memory_id: 'secret', visibility: 'secret', summary: '科学课签字 信箱回执 监护人的秘密' },
    ] });
    let calls = 0;
    const engine = new WorldEngine({
      repo, llm: async () => { throw Error('无需生成'); },
      memoryConfig: { decisions: { baseUrl: 'https://dec.local', keysRaw: 'offline', model: 'offline' } },
      fetchFn: async () => { calls++; return new Response('down', { status: 503 }); },
    });
    for (const [query, expected] of [['科学课签字', 20], ['信箱回执', 5], ['体育课集合', 3], ['音乐会', 2]] as const) {
      const result = await engine.prepareMainAiContext('c1', query);
      expect(result.mode).toBe('fallback_local');
      expect(result.degradeReasons.join()).toContain('L3');
      expect(result.chronicleIndex).toHaveLength(60);
      expect(result.fixedIds).toEqual(['chr_57', 'chr_58']);
      expect(result.recalledMemories).toHaveLength(expected);
      expect(result.recalledMemories.every(m => result.fixedIds.includes(m.memory_id) ||
        (m.summary.includes(query) && m.visibility !== 'secret'))).toBe(true);
    }
    expect(calls).toBeGreaterThan(0);
  });

  it('精排按用户设置给纪要留位，另取六条单项，保底包含在纪要内，低分不补位', async () => {
    const repo = new MemoryWorldRepository();
    const snapshot = createEmptySnapshot();
    const revision: Revision = {
      rev_id: 'r1', chat_id: 'c1', floor: 60, swipe_id: 0, parent_rev_id: null, story_time: '清晨',
      story_day: 1, story_order: 60, floor_content_hash: 'h', player_region_id: null,
      stage1_ok: true, stage2_status: 'skipped', created_at: 60, snapshot,
    };
    const chronicles = Array.from({ length: 60 }, (_, i) => ({
      ...mkMem('chr_' + i, '码头纪要' + i), kind: 'chronicle' as const, created_at: i, reveal_order: i + 1,
    }));
    const extras = Array.from({ length: 9 }, (_, i) => mkMem('ep_' + i, '码头见闻' + i));
    await repo.commitRound({ revision, memories: [...chronicles, ...extras] });
    const engine = new WorldEngine({
      repo, llm: async () => { throw Error('无需生成'); },
      memoryConfig: { decisions: { baseUrl: 'https://dec.local', keysRaw: 'mock', model: 'test', minScore: 1.8 } },
      fetchFn: async (_, init) => {
        const { questions, input } = JSON.parse(String(init?.body));
        const lines = String(input).split('\n');
        const answers = Object.fromEntries(Object.keys(questions).map((k, i) => {
          const line = lines.find(l => l.startsWith(`#${i}｜`))!;
          return [k, { score: line.includes('见闻') ? (line.includes('见闻0') ? 1 : 2.1) : 3, confidence: 1 }];
        }));
        return new Response(JSON.stringify({ answers }));
      },
    });
    for (const detailLimit of [20, 50, 1]) {
      const res = await engine.prepareMainAiContext('c1', '码头', { detailLimit });
      expect(res.degradeReasons).toEqual([]);
      expect(res.fixedIds).toHaveLength(Math.min(2, detailLimit));
      expect(res.recalledMemories.filter(m => m.kind === 'chronicle')).toHaveLength(detailLimit);
      expect(res.recalledMemories.filter(m => m.kind !== 'chronicle')).toHaveLength(6);
      expect(res.recalledMemories.some(m => ['chr_59', 'ep_0'].includes(m.memory_id))).toBe(false);
    }
  });

  it('超过 240 条时，无字面命中的早期单项也能进入语义筛选', async () => {
    const records = Array.from({ length: FULL_COARSE_LIMIT + 20 }, (_, i) =>
      ({ ...mkMem('c' + i, '日常纪要' + i), kind: 'chronicle' as const, created_at: i + 10 }));
    const res = await searchMemoriesHybrid({
      chatId: 'c1', repo: new MemoryWorldRepository(), disclosureEdges: [],
      allMemories: [...records, mkMem('early', '校门口的接头暗号')],
      request: { query: '老地方碰头', max_order: 1, ancestor_rev_ids: new Set(['r1']),
        limit: 4, reserve: { chronicles: 3, others: 1 } },
      config: { decisions: { baseUrl: 'https://dec.local', keysRaw: 'mock', model: 'test' } },
      minDecisionScore: 1.8,
      fetchFn: async (_, init) => {
        const { questions, input } = JSON.parse(String(init?.body));
        const lines = String(input).split('\n');
        const answers = Object.fromEntries(Object.keys(questions).map((k, i) =>
          [k, { score: lines.some(l => l.startsWith(`#${i}｜`) && l.includes('暗号')) ? 3 : 0, confidence: 1 }]));
        return new Response(JSON.stringify({ answers }));
      },
    });
    expect(res.hits.map(h => h.memory.memory_id)).toEqual(['early']);
  });

  it('超过 40 条记忆时全量并发粗筛：无关键词隐含语义可被召回、多 Key 并发提速且纯寒暄短路免细评', async () => {
    clearDecisionScoreCache();
    const repo = new MemoryWorldRepository();
    const mems: MemoryRecord[] = [];
    for (let i = 0; i < 65; i++) {
      mems.push(mkMem(`m_${i}`, `日常记录编号${i}：今天在街市买了杂货并整理账册`));
    }
    // 故意与查询零字面重合，模拟“未提关键词但语义隐含关联”的场景
    const implicitMem = mkMem(
      'm_sea',
      '她曾与妹妹立誓，战事平息便共赴碧波海岸，可妹妹未能熬过那个寒冬',
    );
    implicitMem.full_text = '从那以后，她再也不敢对任何人轻易许下关于未来的诺言。';
    mems.push(implicitMem);

    let inFlight = 0;
    let maxInFlight = 0;
    let coarseCalls = 0;
    let fineCalls = 0;
    const usedKeys = new Set<string>();
    let sawSituationCriteria = false;

    const mockFetch: typeof fetch = async (_input, init) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      const headers = new Headers(init?.headers);
      usedKeys.add(headers.get('x-goog-api-key') ?? '');
      const body = JSON.parse(String(init?.body)) as {
        input: string;
        questions: Record<string, { criteria?: string[] }>;
      };
      const qKeys = Object.keys(body.questions);
      const isCoarse = qKeys.every((k) => k.startsWith('c'));
      if (isCoarse) coarseCalls++;
      else fineCalls++;
      if (
        Object.values(body.questions).some((q) =>
          (q.criteria ?? []).some((c) => c.includes('误解眼前情境')),
        )
      ) {
        sawSituationCriteria = true;
      }

      await new Promise((r) => setTimeout(r, 20));
      inFlight--;

      const lines = body.input.split('\n');
      const answers: Record<string, { score: number; confidence: number }> = {};
      qKeys.forEach((k, idx) => {
        const line = lines.find((l) => l.startsWith(`#${idx}｜`)) ?? '';
        const isTarget = line.includes('碧波海岸');
        answers[k] = isTarget
          ? { score: isCoarse ? 2.6 : 2.9, confidence: 0.92 }
          : { score: 0.05, confidence: 0.95 };
      });
      return new Response(JSON.stringify({ answers }), { status: 200 });
    };

    const res = await searchMemoriesHybrid({
      chatId: 'c_implicit',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: {
        query: '今晚晚风真柔，等硝烟散尽我们去看浪花吧',
        limit: 8,
        max_order: 5,
        ancestor_rev_ids: new Set(['r1']),
      },
      config: {
        decisions: {
          baseUrl: 'https://dec.local',
          keysRaw: 'k1\nk2\nk3',
          model: 'gemini-decision-1',
        },
      },
      minDecisionScore: 1.8,
      fetchFn: mockFetch,
      keyPool: new DecisionKeyPool(),
    });

    expect(res.mode).toBe('degraded_no_l2');
    expect(res.hits.map((h) => h.memory.memory_id)).toEqual(['m_sea']);
    expect(coarseCalls).toBe(3); // 66 条 / 30 = 3 批并发粗筛
    expect(fineCalls).toBe(1); // 仅 1 条过粗筛线，不把 39 条无关噪音塞进细评
    expect(maxInFlight).toBeGreaterThanOrEqual(2); // 并发执行而非串行
    expect(usedKeys.size).toBe(3); // 多 Key 池在并发批次间自然轮询分摊
    expect(sawSituationCriteria).toBe(true);

    // 纯寒暄场景：所有粗筛分 < 0.5 时直接短路，0 次全文细评
    coarseCalls = 0;
    fineCalls = 0;
    const smallTalkFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> };
      const qKeys = Object.keys(body.questions);
      if (qKeys.every((k) => k.startsWith('c'))) coarseCalls++;
      else fineCalls++;
      const answers: Record<string, { score: number; confidence: number }> = {};
      for (const k of qKeys) answers[k] = { score: 0.08, confidence: 0.96 };
      return new Response(JSON.stringify({ answers }), { status: 200 });
    };

    const smallTalkRes = await searchMemoriesHybrid({
      chatId: 'c_implicit',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: {
        query: '早安，今天天气不错',
        limit: 8,
        max_order: 5,
        ancestor_rev_ids: new Set(['r1']),
      },
      config: {
        decisions: {
          baseUrl: 'https://dec.local',
          keysRaw: 'k1\nk2',
          model: 'gemini-decision-1',
        },
      },
      minDecisionScore: 1.8,
      fetchFn: smallTalkFetch,
      keyPool: new DecisionKeyPool(),
    });
    expect(coarseCalls).toBe(3);
    expect(fineCalls).toBe(0);
    expect(smallTalkRes.hits).toHaveLength(0);
  });

  it('超过 240 条记忆时上限封顶至 FULL_COARSE_LIMIT 且优先保底铭刻记忆；L3 失败时不泄露 0 分补全', async () => {
    clearDecisionScoreCache();
    const repo = new MemoryWorldRepository();
    const mems: MemoryRecord[] = [];
    for (let i = 0; i < 260; i++) {
      mems.push(mkMem(`bulk_${i}`, `普通往事编号${i}：路过城门喝了碗清茶`));
    }
    const pinnedMem = mkMem('m_pinned', '绝对不可忘却的旧日血誓');
    pinnedMem.pinned = true;
    mems.push(pinnedMem);
    const l1Hit = mkMem('m_l1_hit', '城西钟楼暗门藏着翡翠印章');
    mems.push(l1Hit);

    let totalCoarseEvaluated = 0;
    let sawPinnedInCoarse = false;
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        input: string;
        questions: Record<string, unknown>;
      };
      const qKeys = Object.keys(body.questions);
      const isCoarse = qKeys.every((k) => k.startsWith('c'));
      if (isCoarse) {
        totalCoarseEvaluated += qKeys.length;
        if (body.input.includes('旧日血誓')) sawPinnedInCoarse = true;
      }
      const lines = body.input.split('\n');
      const answers: Record<string, { score: number; confidence: number }> = {};
      qKeys.forEach((k, idx) => {
        const line = lines.find((l) => l.startsWith(`#${idx}｜`)) ?? '';
        answers[k] = line.includes('翡翠印章')
          ? { score: 2.8, confidence: 0.9 }
          : { score: 0.05, confidence: 0.95 };
      });
      return new Response(JSON.stringify({ answers }), { status: 200 });
    };

    const okRes = await searchMemoriesHybrid({
      chatId: 'c_mega',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: {
        query: '翡翠印章在哪',
        limit: 8,
        max_order: 5,
        ancestor_rev_ids: new Set(['r1']),
      },
      config: {
        decisions: { baseUrl: 'https://dec.local', keysRaw: 'k1\nk2\nk3\nk4', model: 'dec-1' },
      },
      minDecisionScore: 1.8,
      fetchFn: mockFetch,
      keyPool: new DecisionKeyPool(),
    });
    expect(totalCoarseEvaluated).toBe(FULL_COARSE_LIMIT);
    expect(sawPinnedInCoarse).toBe(true);
    expect(okRes.hits.map((h) => h.memory.memory_id)).toEqual(['m_l1_hit']);

    // L3 挂掉时必须干净退回 baseCandidates，不能把 0 分补全噪声塞给主 AI
    clearDecisionScoreCache();
    const failRes = await searchMemoriesHybrid({
      chatId: 'c_mega',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: {
        query: '翡翠印章在哪',
        limit: 8,
        max_order: 5,
        ancestor_rev_ids: new Set(['r1']),
      },
      config: {
        decisions: { baseUrl: 'https://dec.local', keysRaw: 'k1', model: 'dec-1' },
      },
      minDecisionScore: 1.8,
      fetchFn: async () => new Response('down', { status: 500 }),
      keyPool: new DecisionKeyPool(),
    });
    expect(failRes.mode).toBe('fallback_local');
    expect(failRes.hits.map((h) => h.memory.memory_id)).toEqual(['m_l1_hit']);
  });

  it('绿灯档案语义补亮开关：关闭零请求；开启后与记忆召回并行、高门槛过滤且硬限最多 2 条并可无关键词点亮', async () => {
    clearDecisionScoreCache();
    const repo = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('c_gl', '绿灯语义补亮测试');
    await repo.saveChat(chat);

    const makeNpc = (id: string, name: string, personality: string, status: EntityRecord['status'] = 'active'): EntityRecord => ({
      entity_id: id,
      kind: 'npc',
      name,
      aliases: [],
      identity_anchor: `${name}的身份`,
      personality,
      locked_fields: [],
      status,
      last_mentioned_floor: 1,
      last_mentioned_day: 1,
      state: {
        location_region_id: null,
        location_detail: '旧书店',
        doing: '整理书架',
        mood_state: '平静',
        next_intent: '等客人',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });

    const snap = createEmptySnapshot();
    snap.entities.push(
      makeNpc('npc_suli', '苏璃', '嘴硬心软，总在雨夜偷偷给晚归路人递热茶'),
      makeNpc('npc_zhou', '周远', '沉稳寡言的钟表匠，左手总缠着纱布'),
      makeNpc('npc_lin', '林牧', '爱吹牛的码头脚夫'),
      makeNpc('npc_sleep', '陈默', '久未露面的旧友', 'sleeping_auto'),
      {
        entity_id: 'reg_dock',
        kind: 'region',
        name: '南码头',
        aliases: [],
        identity_anchor: '旧货运码头',
        locked_fields: [],
        status: 'active',
        last_mentioned_floor: 1,
        last_mentioned_day: 1,
        state: {
          location_region_id: null,
          location_detail: '南码头',
          doing: '',
          mood_state: '',
          next_intent: '',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      },
    );
    snap.items.push({
      item_id: 'item_moon',
      name: '银月徽记',
      aliases: [],
      owner: '主角',
      location: '衣袋',
      brief: '旧铁片',
      detail: '刻着半月纹路的古旧铁片，背面有暗槽可开启地窖锁孔',
    });

    const rev: Revision = {
      rev_id: 'rev_gl_1',
      chat_id: 'c_gl',
      floor: 3,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第2天',
      story_day: 2,
      story_order: 3,
      floor_content_hash: 'h_gl',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 100,
      snapshot: snap,
    };
    await repo.saveRevision(rev, true);

    const query = '林牧刚才让我去找那个嘴硬心软、总给路人递热茶的家伙，还顺便把那块刻着半月纹路的旧铁片带上';
    const entries = projectWorldbookEntries(rev);
    // 林牧已被关键词直接命中，陈默是冷档，南码头是地区：候选里应只剩未命中的活跃人物(苏璃/周远)和有详情的物品(银月徽记)
    const unmatched = collectUnmatchedGreenlightCandidates(entries, query);
    expect(unmatched.map((e) => e.id).sort()).toEqual([
      'detail:item:item_moon',
      'detail:npc_suli',
      'detail:npc_zhou',
    ]);

    // 1) 开关关闭时：零网络请求
    let offCalls = 0;
    const offRes = await selectSemanticGreenlightEntries({
      cfg: {
        baseUrl: 'https://dec.local',
        keysRaw: 'k1',
        model: 'dec-1',
        semanticGreenlight: false,
      },
      query,
      candidates: unmatched,
      fetchFn: async () => {
        offCalls++;
        return new Response('{}', { status: 200 });
      },
    });
    expect(offCalls).toBe(0);
    expect(offRes.hits).toHaveLength(0);

    // 2) 开关开启时：通过 WorldEngine.prepareMainAiContext 触发，高门槛(>=2.4)过滤 + 硬上限最多 2 条
    const seenGreenlightPrompts: string[] = [];
    const glFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        input: string;
        questions: Record<string, unknown>;
      };
      const qKeys = Object.keys(body.questions);
      if (qKeys.every((k) => k.startsWith('g'))) {
        seenGreenlightPrompts.push(body.input);
      }
      const candText = body.input.split('【未命中的候选绿灯档案】\n')[1] ?? '';
      const blocks = candText.split('\n\n');
      const answers: Record<string, { score: number; confidence: number }> = {};
      qKeys.forEach((k, idx) => {
        const block = blocks.find((b) => b.startsWith(`#${idx}｜`)) ?? '';
        if (block.includes('苏璃')) {
          answers[k] = { score: 2.9, confidence: 0.95 };
        } else if (block.includes('银月徽记')) {
          answers[k] = { score: 2.6, confidence: 0.9 };
        } else if (block.includes('周远')) {
          // 2.1 低于绿灯高门槛(2.4)，不应误亮
          answers[k] = { score: 2.1, confidence: 0.8 };
        } else {
          answers[k] = { score: 0.1, confidence: 0.9 };
        }
      });
      return new Response(JSON.stringify({ answers }), { status: 200 });
    };

    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
      memoryConfig: {
        decisions: {
          baseUrl: 'https://dec.local',
          keysRaw: 'k1',
          model: 'dec-1',
          minScore: 1.8,
          semanticGreenlight: true,
        },
      },
      fetchFn: glFetch,
    });

    const ctx = await engine.prepareMainAiContext('c_gl', query);
    expect(seenGreenlightPrompts).toHaveLength(1);
    const candidateSection = seenGreenlightPrompts[0].split('【未命中的候选绿灯档案】')[1] ?? '';
    expect(candidateSection).not.toContain('林牧');
    expect(candidateSection).not.toContain('陈默');
    expect(candidateSection).not.toContain('南码头');
    expect(ctx.semanticGreenlightHits.map((h) => h.id)).toEqual([
      'detail:npc_suli',
      'detail:item:item_moon',
    ]);

    // 验证 renderMemoryPrompt 未传入补亮 ID 时不含苏璃/银月徽记详情，传入后精准补亮且不误亮周远
    const plainPrompt = renderMemoryPrompt(entries, query);
    expect(plainPrompt).toContain('人物明细·林牧');
    expect(plainPrompt).not.toContain('人物明细·苏璃');
    expect(plainPrompt).not.toContain('重要物品·银月徽记');

    const boostedPrompt = renderMemoryPrompt(
      entries,
      query,
      new Set(ctx.semanticGreenlightHits.map((h) => h.id)),
    );
    expect(boostedPrompt).toContain('人物明细·苏璃');
    expect(boostedPrompt).toContain('重要物品·银月徽记');
    expect(boostedPrompt).not.toContain('人物明细·周远');
  });

  it('L3 细评按 FINE_BATCH_SIZE=8 拆批且默认门槛 DEFAULT_DECISIONS_MIN_SCORE=1.4 可区分 0.9 噪声与 1.6 相关记忆', async () => {
    clearDecisionScoreCache();
    expect(FINE_BATCH_SIZE).toBe(8);
    expect(DEFAULT_DECISIONS_MIN_SCORE).toBe(1.4);

    const repo = new MemoryWorldRepository();
    const mems: MemoryRecord[] = [];
    for (let i = 0; i < 18; i++) {
      mems.push(
        mkMem(
          `m_b_${i}`,
          i < 3 ? `试训白鞋关键约定编号${i}` : `无关课堂日常编号${i}`,
        ),
      );
    }

    const batchSizes: number[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        input: string;
        questions: Record<string, unknown>;
      };
      const qKeys = Object.keys(body.questions);
      batchSizes.push(qKeys.length);
      const lines = body.input.split('\n');
      const answers: Record<string, { score: number; confidence: number }> = {};
      qKeys.forEach((k, idx) => {
        const line = lines.find((l) => l.startsWith(`#${idx}｜`)) ?? '';
        answers[k] = line.includes('试训白鞋')
          ? { score: 1.63, confidence: 0.72 }
          : { score: 0.94, confidence: 0.85 };
      });
      return new Response(JSON.stringify({ answers }), { status: 200 });
    };

    const res = await searchMemoriesHybrid({
      chatId: 'c_batch8',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: {
        query: '在鞋店买周五试训用的白色运动鞋',
        limit: 10,
        max_order: 5,
        ancestor_rev_ids: new Set(['r1']),
      },
      config: {
        decisions: {
          baseUrl: 'https://dec.local',
          keysRaw: 'k1',
          model: 'gemini-decision-1',
        },
      },
      minDecisionScore: DEFAULT_DECISIONS_MIN_SCORE,
      fetchFn: mockFetch,
      keyPool: new DecisionKeyPool(),
    });

    expect(batchSizes.sort((a, b) => b - a)).toEqual([8, 8, 2]);
    expect(res.hits.map((h) => h.memory.memory_id).sort()).toEqual(['m_b_0', 'm_b_1', 'm_b_2']);
  });

  it('开局第 0 楼与未超上限的纪要/补充记忆均直接放行，零远程模型请求', async () => {
    const repo = new MemoryWorldRepository();
    let netCalls = 0;
    const countFetch: typeof fetch = async () => {
      netCalls++;
      return new Response('{}', { status: 200 });
    };
    const memoryConfig = {
      embedding: { baseUrl: 'https://emb.local', apiKey: 'ek', model: 'emb-1' },
      decisions: { baseUrl: 'https://dec.local', keysRaw: 'dk', model: 'dec-1', semanticGreenlight: true },
      detailLimit: 20,
    };
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
      memoryConfig,
      fetchFn: countFetch,
    });

    // 1) 开局第 0 楼（仅有开场白冷启动快照，含绿灯人物与初始传闻）：彻底跳过远程召回与绿灯补亮
    const snap0 = createEmptySnapshot();
    snap0.entities.push({
      entity_id: 'npc_0', kind: 'npc', name: '林秋', aliases: [], identity_anchor: '同桌',
      speech_habit: '直率', locked_fields: [], status: 'active', last_mentioned_floor: 0, last_mentioned_day: 1,
      state: { location_region_id: null, location_detail: '教室', doing: '看书', mood_state: '平静', next_intent: '', core_stagnant_rounds: 0, changed_fields: [] },
    });
    snap0.threads.push({
      thread_id: 'T_init', kind: 'promise', owner_id: 'npc_0', counterparty_ids: ['PLAYER'],
      location_region_id: null, title: '开场约定', content: '放学一起走', frozen: true,
      visibility: 'public', status: 'active', due_day: 1, last_progress_time: '第1天',
    });
    await repo.saveRevision({
      rev_id: 'r0', chat_id: 'c_zero', floor: 0, swipe_id: 0, parent_rev_id: null,
      story_time: '第1天', story_day: 1, story_order: 0, floor_content_hash: 'h0',
      player_region_id: null, stage1_ok: true, stage2_status: 'skipped', created_at: 1, snapshot: snap0,
    }, true);
    const res0 = await engine.prepareMainAiContext('c_zero', '走进教室环顾四周');
    expect(netCalls).toBe(0);
    expect(res0.recalledMemories).toEqual([]);
    expect(res0.semanticGreenlightHits).toEqual([]);

    // 2) 第 6 楼：纪要 <= 20 且补充记忆（约定 + 见闻）<= 6 条，且关掉绿灯补亮时：直接全塞、零网络请求
    const engineNoGl = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
      memoryConfig: { ...memoryConfig, decisions: { ...memoryConfig.decisions, semanticGreenlight: false } },
      fetchFn: countFetch,
    });
    await repo.commitRound({
      revision: {
        rev_id: 'r6', chat_id: 'c_small', floor: 6, swipe_id: 0, parent_rev_id: null,
        story_time: '第1天 15:00', story_day: 1, story_order: 6, floor_content_hash: 'h6',
        player_region_id: null, stage1_ok: true, stage2_status: 'skipped', created_at: 6, snapshot: snap0,
      },
      memories: [
        { ...mkMem('chr_1', '上午领书'), chat_id: 'c_small', created_rev_id: 'r6', kind: 'chronicle', reveal_order: 1, created_at: 1 },
        { ...mkMem('chr_2', '中午吃饭'), chat_id: 'c_small', created_rev_id: 'r6', kind: 'chronicle', reveal_order: 2, created_at: 2 },
        { ...mkMem('chr_3', '当前楼层'), chat_id: 'c_small', created_rev_id: 'r6', kind: 'chronicle', reveal_order: 3, created_at: 3 },
        { ...mkMem('ep_1', '同桌私下提醒'), chat_id: 'c_small', created_rev_id: 'r6', kind: 'episodic', reveal_order: 2, created_at: 4 },
        { ...mkMem('ep_2', '老师布置抽查'), chat_id: 'c_small', created_rev_id: 'r6', kind: 'episodic', reveal_order: 2, created_at: 5 },
      ],
    });
    const resSmall = await engineNoGl.prepareMainAiContext('c_small', '随便聊聊天气');
    expect(netCalls).toBe(0);
    expect(resSmall.recalledMemories.map((m) => m.memory_id).sort()).toEqual(['chr_1', 'chr_2', 'ep_1', 'ep_2', 'vthr:T_init']);
  });

  it.each(['网络断开', '单批超时', '用户取消'])('主精排遇到%s，仅非主动取消的请求切换备用模型', async (failure) => {
    const caller = new AbortController();
    let primaryCalls = 0;
    let fallbackCalls = 0;
    const result = await searchMemoriesHybrid({
      chatId: 'c1', repo: new MemoryWorldRepository(), disclosureEdges: [],
      allMemories: [mkMem('lost', '老码头的铜钥匙')],
      request: { query: '寻找失物' + failure, max_order: 1, ancestor_rev_ids: new Set(['r1']) },
      config: { decisions: {
        baseUrl: 'https://dec.local', keysRaw: 'mock', model: 'primary', timeoutMs: 5,
        fallbackLlm: { baseUrl: 'https://fallback.local', apiKey: '', model: 'backup' },
      } },
      signal: caller.signal,
      keyPool: new DecisionKeyPool(),
      fetchFn: async (url, init) => {
        if (String(url).includes('fallback.local')) {
          fallbackCalls++;
          return Response.json({ choices: [{ message: { content: '{"q0":3}' } }] });
        }
        primaryCalls++;
        if (failure === '网络断开') throw new TypeError('Failed to fetch');
        const signal = init!.signal!;
        return new Promise<Response>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          if (failure === '用户取消') caller.abort();
        });
      },
    });
    if (failure === '用户取消') {
      expect(primaryCalls).toBe(1);
      expect(fallbackCalls).toBe(0);
      return;
    }
    expect(primaryCalls).toBeGreaterThan(0);
    expect(fallbackCalls).toBe(1);
    expect(result.degrade_reasons).toEqual([]);
    expect(result.hits.map(h => h.memory.memory_id)).toEqual(['lost']);
  });

  it('谷歌精排触发安全拦截时自动切备用快速/本地模型接力，且支持留空谷歌直连快速模型与绿灯补亮', async () => {
    const repo = new MemoryWorldRepository();
    const mems: MemoryRecord[] = [
      mkMem('m_intim', '两人在雨夜阁楼互相坦白心意并定下约定'),
      mkMem('m_other', '隔壁街角杂货铺新进了一批蓝墨水'),
    ];
    let googleHits = 0;
    let fallbackHits = 0;
    let sawNoAuthHeader = false;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('dec.local')) {
        googleHits++;
        // 模拟亲密语境触发谷歌安全拦截（HTTP 400 / PROHIBITED_CONTENT）
        return new Response(JSON.stringify({ error: { message: 'PROHIBITED_CONTENT' } }), { status: 400 });
      }
      if (url.includes('127.0.0.1:11434/v1/chat/completions')) {
        fallbackHits++;
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (!headers.Authorization) sawNoAuthHeader = true;
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
        const userText = body.messages[1]?.content ?? '';
        const isGl = userText.includes('g0');
        const payload = isGl
          ? '<think>快速判断</think>\n```json\n{"g0": 2.8, "g1": 0.2}\n```'
          : '<think>分析相关性</think>{"q0": 2.9, "q1": 0.1}';
        return new Response(JSON.stringify({ choices: [{ message: { content: payload } }] }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    // 1) 主备接力：谷歌被安全策略拦截 -> 无缝切本地模型评出高分，零降级告警
    const relayRes = await searchMemoriesHybrid({
      chatId: 'c_fb_relay',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: { query: '回到雨夜阁楼继续那晚的约定', limit: 5, max_order: 5, ancestor_rev_ids: new Set(['r1']) },
      config: {
        decisions: {
          baseUrl: 'https://dec.local',
          keysRaw: 'g_key',
          model: 'gemini-decision-1',
          fallbackLlm: { baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen3:8b' },
        },
      },
      minDecisionScore: DEFAULT_DECISIONS_MIN_SCORE,
      fetchFn: mockFetch,
      keyPool: new DecisionKeyPool(),
    });
    expect(googleHits).toBe(1);
    expect(fallbackHits).toBe(1);
    expect(sawNoAuthHeader).toBe(true);
    expect(relayRes.mode).toBe('degraded_no_l2');
    expect(relayRes.degrade_reasons).toEqual([]);
    expect(relayRes.hits.map((h) => h.memory.memory_id)).toEqual(['m_intim']);

    // 2) 留空谷歌决策，只填本地/快速模型：直接当主力精排 + 绿灯语义补亮
    const directRes = await searchMemoriesHybrid({
      chatId: 'c_fb_direct',
      repo,
      allMemories: mems,
      disclosureEdges: [],
      request: { query: '雨夜阁楼约定', limit: 5, max_order: 5, ancestor_rev_ids: new Set(['r1']) },
      config: {
        decisions: {
          baseUrl: '',
          keysRaw: '',
          model: '',
          fallbackLlm: { baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen3:8b' },
        },
      },
      minDecisionScore: DEFAULT_DECISIONS_MIN_SCORE,
      fetchFn: mockFetch,
      keyPool: new DecisionKeyPool(),
    });
    expect(googleHits).toBe(1); // 未再请求谷歌
    expect(directRes.mode).toBe('degraded_no_l2');
    expect(directRes.hits.map((h) => h.memory.memory_id)).toEqual(['m_intim']);

    const glRes = await selectSemanticGreenlightEntries({
      cfg: {
        baseUrl: '',
        keysRaw: '',
        model: '',
        semanticGreenlight: true,
        fallbackLlm: { baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen3:8b' },
      },
      query: '找那个雨夜递伞的人',
      candidates: [
        { id: 'detail:npc_a', comment: '【彼方世界】人物明细·苏璃', content: '雨夜常在阁楼留一盏灯' },
        { id: 'detail:npc_b', comment: '【彼方世界】人物明细·路人甲', content: '镇口卖菜' },
      ],
      fetchFn: mockFetch,
    });
    expect(glRes.hits.map((h) => h.id)).toEqual(['detail:npc_a']);
  });

  it('精排只补问一次漏答编号，合并时保留原分和有效零分', async () => {
    const prompts: string[] = [];
    const answers = await runLlmRerankBatch(
      { baseUrl: 'https://fallback.local', apiKey: '', model: 'backup' },
      '候选记忆', ['q0', 'q1', 'q2'],
      async (_, init) => {
        prompts.push(JSON.parse(String(init?.body)).messages[1].content);
        const content = prompts.length === 1 ? '{"q0":0,"q2":2}' : '{"q0":3,"q1":2.8}';
        return Response.json({ choices: [{ message: { content } }] });
      },
    );
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('q1');
    expect(prompts[1]).not.toMatch(/q0|q2/);
    expect([answers.q0.score, answers.q1.score, answers.q2.score]).toEqual([0, 2.8, 2]);
  });

  it('补问仍漏答时只使用已评分记忆，下次重新评分，完整后才复用缓存', async () => {
    let calls = 0;
    const search = () => searchMemoriesHybrid({
      chatId: 'c1', repo: new MemoryWorldRepository(), disclosureEdges: [],
      allMemories: [mkMem('a', '山顶的灯塔'), mkMem('b', '海边的旧船')],
      request: { query: '返航线索', max_order: 1, ancestor_rev_ids: new Set(['r1']) },
      config: { decisions: {
        baseUrl: '', keysRaw: '', model: '',
        fallbackLlm: { baseUrl: 'https://fallback.local', apiKey: '', model: 'backup' },
      } },
      minDecisionScore: 1,
      fetchFn: async () => {
        const content = ++calls <= 2 ? '{"q0":2}' : '{"q0":2,"q1":3}';
        return Response.json({ choices: [{ message: { content } }] });
      },
    });
    expect((await search()).hits).toHaveLength(1);
    expect(calls).toBe(2);
    expect((await search()).hits).toHaveLength(2);
    expect((await search()).hits).toHaveLength(2);
    expect(calls).toBe(3);
  });

  it('忽略工具传入的非字符串实体和类型，保留有效实体限制', async () => {
    const result = await searchMemoriesHybrid({
      chatId: 'c1', repo: new MemoryWorldRepository(), disclosureEdges: [],
      allMemories: [{ ...mkMem('a', '码头旧事'), entity_ids: ['npc'] }, mkMem('b', '码头见闻')],
      request: {
        query: '码头', max_order: 1, ancestor_rev_ids: new Set(['r1']),
        entity_ids: JSON.parse('[null, 7, " npc "]'), kinds: JSON.parse('[null]'),
      },
    });
    expect(result.hits.map(h => h.memory.memory_id)).toEqual(['a']);
  });

  it('通用/本地 LLM 精排自动放宽总召回与单批超时，避免十几二十秒被 15 秒总闸误杀', async () => {
    // 1) 未配精排时保持紧凑 15s 总上限
    expect(resolveRecallTimeouts(undefined).totalTimeoutMs).toBe(15_000);
    // 2) 只配谷歌 Decisions：单批 10s，总上限 24s（覆盖粗筛+细评）
    expect(resolveRecallTimeouts({ baseUrl: 'https://g.local', keysRaw: 'k1', model: 'm1' })).toEqual({
      l2TimeoutMs: 4_000,
      l3TimeoutMs: 10_000,
      totalTimeoutMs: 24_000,
    });
    // 3) 只配通用/本地 LLM 精排：默认单批 45s，总上限 94s（绝不在 15s 掐断）
    expect(resolveRecallTimeouts({
      baseUrl: '',
      keysRaw: '',
      model: '',
      fallbackLlm: { baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen3:8b' },
    }).totalTimeoutMs).toBe(94_000);
    // 4) 用户自定义 LLM 超时 75s + 主备接力：总上限随单批平滑放大
    expect(resolveRecallTimeouts({
      baseUrl: 'https://g.local',
      keysRaw: 'k1',
      model: 'm1',
      fallbackLlm: { baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen3:8b', timeoutMs: 75_000 },
    }).totalTimeoutMs).toBe(164_000);

    // 5) 通用 LLM 精排保留足够 max_tokens 防止带思考过程的模型截断评分 JSON
    let capturedMaxTokens = 0;
    const answers = await runLlmRerankBatch(
      { baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen3:8b' },
      '测试语境',
      ['q0', 'q1'],
      async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
        capturedMaxTokens = body.max_tokens ?? 0;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '<think>分析一下</think>{"q0": 2.5, "q1": 0}' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    );
    expect(capturedMaxTokens).toBeGreaterThanOrEqual(1024);
    expect(answers.q0?.score).toBe(2.5);

    // 6) 关闭精排开关（enabled: false）时保留全部配置，但零精排/补亮请求且总超时回退至紧凑 15s
    const disabledDec = {
      enabled: false,
      baseUrl: 'https://g.local',
      keysRaw: 'k1',
      model: 'm1',
      semanticGreenlight: true,
      fallbackLlm: { baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen3:8b', timeoutMs: 60_000 },
    };
    expect(resolveRecallTimeouts(disabledDec).totalTimeoutMs).toBe(15_000);
    let anyNetworkCall = 0;
    const guardFetch: typeof fetch = async () => {
      anyNetworkCall += 1;
      throw new Error('关闭精排后绝不应发起任何精排请求');
    };
    const repo = new MemoryWorldRepository();
    const disabledRes = await searchMemoriesHybrid({
      chatId: 'c_dec_off',
      repo,
      allMemories: [{ ...mkMem('m_off', '雨夜阁楼之约', 'r1'), chat_id: 'c_dec_off' }],
      disclosureEdges: [],
      request: { query: '雨夜阁楼', limit: 5, max_order: 5, ancestor_rev_ids: new Set(['r1']) },
      config: { decisions: disabledDec },
      fetchFn: guardFetch,
    });
    const disabledGl = await selectSemanticGreenlightEntries({
      cfg: disabledDec,
      query: '雨夜阁楼',
      candidates: [{ id: 'detail:npc_a', comment: '【彼方世界】人物明细·苏璃', content: '雨夜阁楼' }],
      fetchFn: guardFetch,
    });
    expect(anyNetworkCall).toBe(0);
    expect(disabledRes.mode).toBe('fallback_local');
    expect(disabledGl.hits).toEqual([]);
  });
});
