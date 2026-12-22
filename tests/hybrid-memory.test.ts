import { describe, expect, it } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import { hashText, type MemoryRecord } from '@/storage/schema';
import { DecisionKeyPool, parseDecisionKeys, searchMemoriesHybrid } from '@/memory/hybrid-retriever';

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
    invalidated_rev_id: null,
    content_hash: hashText(summary),
    story_time: '第1天',
    story_day: 1,
    created_at: 1,
  };
}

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
});
