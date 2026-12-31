import { strict as assert } from 'node:assert';
import { describe, it } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  createEmptySnapshot, EntityRecordSchema, hashText, MemoryRecordSchema, RelationEdgeSchema,
  RevisionSchema, Stage1OutputSchema, WorldDeltaSchema, type MemoryRecord, type WorldSnapshot,
} from '@/storage/schema';
import { applyStage1Output, applyWorldDelta } from '@/rules/world-rules';
import { applyManualPhysiologyPatch, applyPhysiologyEvents } from '@/rules/physiology-rules';
import {
  DecisionKeyPool, encodeF32Base64, searchMemoriesHybrid, selectSemanticGreenlightEntries,
} from '@/memory/hybrid-retriever';
import { collectUnmatchedGreenlightCandidates, projectWorldbookEntries } from '@/projection/worldbook';

const ctx = {
  chatId: 'audit', revId: 'head', floor: 3, storyTime: '第5天', storyDay: 5, storyOrder: 3, stanceEnabled: true,
};
function npc(id: string, name: string) {
  return EntityRecordSchema.parse({ entity_id: id, kind: 'npc', name, gender: 'female' });
}
function revision(snapshot: WorldSnapshot) {
  return RevisionSchema.parse({
    rev_id: ctx.revId, chat_id: ctx.chatId, floor: ctx.floor, story_order: ctx.storyOrder, created_at: 3, snapshot,
  });
}
function memory(id: string, overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return MemoryRecordSchema.parse({
    memory_id: id, chat_id: ctx.chatId, summary: id, source_type: 'witnessed',
    created_rev_id: 'root', content_hash: hashText(id), created_at: 1, ...overrides,
  });
}

describe('身份、关系与幕后结算', () => {
  it('同名优先于别名，多个别名冲突时不选第一个人', () => {
    const snap = createEmptySnapshot();
    snap.entities.push({ ...npc('a', '林清'), aliases: ['林晚', '小林'] }, { ...npc('b', '林晚'), aliases: ['小林'] });
    const out = Stage1OutputSchema.parse({
      stance_events: ['林晚', '小林'].map(entity_name => ({ entity_name, kind: 'init', init_stage: '交好' })),
      physiology_events: [{ entity_name: '林晚', kind: 'init', cycle_day: 12 }, { entity_name: '小林', kind: 'init', cycle_day: 8 }],
    });
    const { snapshot } = applyStage1Output(snap, out, { ...ctx, physiologyEnabled: true });
    assert.deepEqual(snapshot.relations.map(r => r.from_id), ['b']);
    assert.deepEqual(snapshot.entities.map(e => e.physiology?.cycle_day), [undefined, 12]);
  });

  it('改名合并尊重目标的保密锁', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(npc('a', '旅客'), { ...npc('b', '林晚'), visibility: 'secret', locked_fields: ['visibility'] });
    const out = Stage1OutputSchema.parse({ entity_renames: [{ from_name: '旅客', to_name: '林晚' }] });
    const { snapshot } = applyStage1Output(snap, out, ctx);
    assert.equal(snapshot.entities[0].status, 'archived');
    assert.equal(snapshot.entities[1].visibility, 'secret');
    assert.ok(!projectWorldbookEntries(revision(snapshot)).some(e => e.content.includes('林晚')));
  });

  it('秘密关系较新时也不能替换公开关系，交换关系顺序结果相同', () => {
    for (const reverse of [false, true]) {
      const snap = createEmptySnapshot();
      snap.entities.push(npc('a', '旅客'), npc('b', '林晚'), npc('c', '阿秋'));
      snap.relations.push(
        RelationEdgeSchema.parse({ from_id: 'b', to_id: 'c', relation_type: '邻居', summary: '同住一街', last_interaction_day: 1 }),
        RelationEdgeSchema.parse({ from_id: 'a', to_id: 'c', visibility: 'secret', relation_type: '密探',
          summary: '交换密信', impression: '线人', last_interaction_day: 4,
          modifiers: [{ modifier_id: 'm', label: '暗中相救', polarity: 'positive' }] }),
      );
      if (reverse) snap.relations.reverse();
      const out = Stage1OutputSchema.parse({ entity_renames: [{ from_name: '旅客', to_name: '林晚' }] });
      const { snapshot } = applyStage1Output(snap, out, ctx);
      assert.equal(snapshot.relations.length, 1);
      const edge = snapshot.relations[0];
      assert.equal(edge.summary, '同住一街');
      assert.equal(edge.impression, undefined);
      assert.equal(edge.modifiers[0].visibility, 'secret');
      const text = projectWorldbookEntries(revision(snapshot)).map(e => e.content).join('');
      assert.match(text, /邻居/);
      assert.doesNotMatch(text, /密探|交换密信|暗中相救/);
    }
  });

  it('人物或关系保密时，现场和幕后的分手铭刻均不公开', () => {
    for (const hidden of ['npc', 'edge', 'neither']) {
      const snap = createEmptySnapshot();
      const person = npc('a', '林晚');
      person.romance_mode = 'on';
      person.visibility = hidden === 'npc' ? 'secret' : 'public';
      person.state.proactive_reach = { medium: '短信', message: '回信', unanswered_rounds: 1, stage: 'delivered' };
      snap.entities.push(person);
      snap.relations.push(RelationEdgeSchema.parse({ from_id: 'a', to_id: 'PLAYER', neglect_rounds: 10,
        formal_title: '恋人', visibility: hidden === 'edge' ? 'secret' : 'public' }));
      const backstage = applyWorldDelta(snap, WorldDeltaSchema.parse({
        autonomous_relation_ops: [{ entity_name: '林晚', action: 'rupture_leave', reason: '归还信物' }],
      }), { ...ctx, allowedOffscreenIds: new Set(['a']) });
      const scene = applyStage1Output(snap, Stage1OutputSchema.parse({
        romance_events: [{ entity_name: '林晚', axis: 'rupture', evidence: '归还信物' }],
      }), ctx);
      for (const { snapshot, memories } of [backstage, scene]) {
        const pinned = memories.filter(m => m.pinned);
        assert.equal(pinned.length, 1);
        assert.equal(pinned[0].visibility, hidden === 'neither' ? 'public' : 'secret');
        const entries = projectWorldbookEntries(revision(snapshot), { pinnedMemories: pinned });
        assert.equal(entries.some(e => e.content.includes('归还信物')), hidden === 'neither');
      }
    }
  });

  it('被禁止的幕后关系改写不能仅靠刷新互动日生成台账', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(npc('a', '林晚'), npc('b', '阿秋'));
    snap.relations.push(RelationEdgeSchema.parse({
      from_id: 'a', to_id: 'b', visibility: 'public', summary: '邻居', last_interaction_day: 1,
    }));
    const result = applyWorldDelta(snap, WorldDeltaSchema.parse({
      narrative_note: '私下结盟', social_relation_ops: [{ from_name: '林晚', to_name: '阿秋', summary: '同盟' }],
    }), ctx);
    assert.deepEqual(result.snapshot.relations, snap.relations);
    assert.equal(result.roundNote, '');
  });

  it('被拒的操作与自然计时不能生成幕后台账，实际写入的单项能生成', () => {
    const snap = createEmptySnapshot();
    snap.entities.push({ ...npc('a', '林晚'), romance_mode: 'on', locked_fields: ['doing'] });
    snap.relations.push(RelationEdgeSchema.parse({ from_id: 'a', to_id: 'PLAYER' }));
    const settle = (ops: object) => applyWorldDelta(snap, WorldDeltaSchema.parse({
      narrative_note: '幕后有变动', focal_highlights: ['变动'], ...ops,
    }), { ...ctx, allowedOffscreenIds: new Set(['a']), rhythmSteps: 1 });
    const rejected = settle({
      entity_updates: [{ entity_id: 'a', doing: '被锁定' }], thread_ops: [{ op: 'complete', thread_id: 'missing' }],
      metric_ops: [{ metric_id: 'missing', name: '压力' }], rumor_ops: [{ op: 'adopt', rumor_id: 'missing' }],
      social_relation_ops: [{ from_name: '无人', to_name: '林晚', trust_delta: 1 }],
      autonomous_relation_ops: [{ entity_name: '林晚', action: 'ease_mood' }],
      clue_ops: [{ op: 'resolve', clue_id: 'missing' }],
    });
    assert.equal(rejected.snapshot.relations[0].neglect_rounds, 1);
    assert.equal(rejected.roundNote, '');
    assert.deepEqual(rejected.snapshot.last_round_highlights, []);
    for (const op of [
      { entity_updates: [{ entity_id: 'a', mood_state: '紧张' }] },
      { thread_ops: [{ op: 'add', title: '查账', content: '核对账目' }] },
      { metric_ops: [{ name: '压力', value: 50 }] },
      { rumor_ops: [{ op: 'add', core_fact: '港口关闭' }] },
      { social_relation_ops: [{ from_name: '林晚', to_name: 'PLAYER', trust_delta: 1 }] },
      { autonomous_relation_ops: [{ entity_name: '林晚', action: 'solitude' }] },
      { clue_ops: [{ op: 'upsert', title: '账目', question: '钱在哪里' }] },
    ]) {
      const result = settle(op);
      assert.equal(result.roundNote, '幕后有变动', JSON.stringify(op));
      assert.deepEqual(result.snapshot.last_round_highlights, ['变动']);
    }
  });
});

describe('日历与跨日推进', () => {
  it('同一天切换日历不重置立场和好感额度，次日恢复', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(npc('a', '林清'), { ...npc('b', '林晚'), romance_mode: 'on' });
    snap.relations.push(
      RelationEdgeSchema.parse({ from_id: 'a', to_id: 'PLAYER', stance_value: 40, stance_daily_key: '5', stance_daily_gain: 16 }),
      RelationEdgeSchema.parse({ from_id: 'b', to_id: 'PLAYER', affection_value: 30, affection_daily_key: '5', affection_daily_gain: 12 }),
    );
    const out = Stage1OutputSchema.parse({
      stance_events: [{ entity_name: '林清', kind: 'shift', direction: '拉近', strength: '大', evidence: '救人' }],
      romance_events: [{ entity_name: '林晚', axis: 'affection', direction: 'up', strength: '大', type: '守约' }],
    });
    const today = applyStage1Output(snap, out, { ...ctx, storyTime: '2024-10-04', storyDay: 20000, calendarShift: 19995 }).snapshot;
    assert.deepEqual([today.relations[0].stance_value, today.relations[1].affection_value], [40, 30]);
    const next = applyStage1Output(today, out, { ...ctx, storyTime: '2024-10-05', storyDay: 20001 }).snapshot;
    assert.deepEqual([next.relations[0].stance_value, next.relations[1].affection_value], [49, 36]);
  });

  it('逐日推进与一次跨越恢复周期、自然断奶两个界点结果相同', () => {
    function advance(days: number[]) {
      const person = npc('a', '林晚');
      person.physiology = applyManualPhysiologyPatch(undefined, { mode: 'lactation', months: 0 }, 0);
      for (const day of days) applyPhysiologyEvents([person], [], day);
      return person.physiology;
    }
    for (const day of [179, 180, 181, 539, 540, 541, 550, 2000]) {
      assert.deepEqual(advance([day]), advance(Array.from({ length: day }, (_, i) => i + 1)));
    }
    assert.equal(advance([179])?.cycle_day, 1);
    assert.equal(advance([190])?.cycle_day, 11);
    assert.equal(advance([550])?.cycle_day, 10);
    assert.equal(advance([550])?.lactation_month, undefined);
  });
});

describe('世界书与分支', () => {
  it('铭刻、纪要和详情共用当前版本与可选祖先链失效检查', () => {
    const rev = revision(createEmptySnapshot());
    function entries(invalidated_rev_ids: string[], ancestorRevIds?: Set<string>, created_rev_id = 'root') {
      const props = { invalidated_rev_ids, created_rev_id };
      return projectWorldbookEntries(rev, {
        ancestorRevIds,
        pinnedMemories: [memory('铭刻', { ...props, pinned: true })],
        chronicleIndex: [memory('纪要', { ...props, kind: 'chronicle' })],
        recalledMemories: [memory('回忆', props)],
      }).map(e => e.id);
    }
    const ancestors = new Set(['root', 'prior']);
    const visible = ['pinned_memories', 'chronicle_index', 'recalled_memories'];
    assert.deepEqual(entries(['head']), []);
    assert.deepEqual(entries(['prior'], ancestors), []);
    assert.deepEqual(entries([], ancestors, 'sibling'), []);
    assert.deepEqual(entries(['sibling'], ancestors), visible);
    assert.deepEqual(entries([], ancestors, 'head'), visible);
    assert.deepEqual(entries(['prior']), visible);
  });

  it('纪要与正文回忆保留后来去世或休眠的出场人物，隐藏秘密人物', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(
      { ...npc('a', '林晚'), status: 'deceased' }, { ...npc('b', '阿秋'), status: 'sleeping_auto' },
      { ...npc('c', '阿春'), status: 'sleeping_manual' }, { ...npc('d', '隐士'), visibility: 'secret' },
    );
    const m = memory('往事', { kind: 'chronicle', focal_entity_ids: ['a', 'b', 'c', 'd'] });
    const entries = projectWorldbookEntries(revision(snap), { chronicleIndex: [m], recalledMemories: [m] });
    for (const id of ['chronicle_index', 'recalled_memories']) {
      const text = entries.find(e => e.id === id)?.content ?? '';
      assert.match(text, /出场[:：]林晚、阿秋、阿春/);
      assert.doesNotMatch(text, /隐士/);
    }
  });
});

const embedding = { baseUrl: 'https://embedding.invalid', apiKey: '', model: 'audit-vector' };
const decisions = { baseUrl: 'https://primary.invalid', keysRaw: 'test-only', model: 'audit-score' };
function searchOptions(allMemories: MemoryRecord[]) {
  return {
    allMemories, chatId: ctx.chatId, repo: new MemoryWorldRepository(), keyPool: new DecisionKeyPool(),
    disclosureEdges: [], request: { query: 'query', max_order: 3, ancestor_rev_ids: new Set(['root']) },
  };
}

describe('外部评分、向量缓存与语义补亮', () => {
  it('秘密、反思、其他分支、已失效、未来记录都不能进入向量或精排请求', async () => {
    const records = [
      memory('公开内容'), memory('秘密内容', { visibility: 'secret' }), memory('反思内容', { kind: 'reflection' }),
      memory('旁支内容', { created_rev_id: 'sibling' }), memory('已失效内容', { invalidated_rev_ids: ['root'] }),
      memory('未来内容', { reveal_order: 4 }),
    ];
    const calls: string[] = [];
    const fetchFn: typeof fetch = async (url, init) => {
      calls.push(String(init?.body));
      if (String(url).includes('embeddings')) {
        const { input } = JSON.parse(String(init?.body)) as { input: string[] };
        return Response.json({ data: input.map((_, index) => ({ index, embedding: [1, 0] })) });
      }
      return Response.json({ answers: { q0: { score: 3 } } });
    };
    const opts = { ...searchOptions(records), config: { embedding, decisions }, fetchFn };
    const result = await searchMemoriesHybrid(opts);
    assert.equal(result.mode, 'full');
    assert.deepEqual(result.hits.map(h => h.memory.summary), ['公开内容']);
    assert.equal(calls.filter(body => body.includes('公开内容')).length, 2);
    assert.doesNotMatch(calls.join(''), /秘密内容|反思内容|旁支内容|已失效内容|未来内容/);
    calls.length = 0;
    await searchMemoriesHybrid({ ...opts, allMemories: records.slice(1) });
    assert.equal(calls.length, 0);
  });

  it('待补算记录不会使用旧指纹向量得分', async () => {
    const m = memory('新证词');
    const opts = searchOptions([m]);
    await opts.repo.upsertVectors([{
      chat_id: ctx.chatId, model: embedding.model, memory_id: m.memory_id, content_hash: hashText('旧证词'),
      vec_f32b64: encodeF32Base64([1, 0]), dimension: 2, updated_at: 1,
    }]);
    const result = await searchMemoriesHybrid({
      ...opts, maxInlineEmbed: 0, config: { embedding },
      fetchFn: async () => Response.json({ data: [{ index: 0, embedding: [1, 0] }] }),
    });
    assert.equal(result.mode, 'degraded_no_l3');
    assert.equal(result.hits.length, 0);
  });

  it('向量实际长度与标注不符时，不能用相同前缀算出满分', async () => {
    const m = memory('损坏向量');
    const opts = searchOptions([m]);
    await opts.repo.upsertVectors([{
      chat_id: ctx.chatId, model: embedding.model, memory_id: m.memory_id, content_hash: m.content_hash,
      vec_f32b64: encodeF32Base64([1, 0]), dimension: 3, updated_at: 1,
    }]);
    const result = await searchMemoriesHybrid({
      ...opts, config: { embedding },
      fetchFn: async () => Response.json({ data: [{ index: 0, embedding: [1, 0, 1] }] }),
    });
    assert.equal(result.hits.length, 0);
  });

  it('同模型同指纹更换维度或覆盖同维向量后，按最新向量评分', async () => {
    const m = memory('地图');
    const opts = searchOptions([m]);
    let query = [1, 0];
    const fetchFn: typeof fetch = async (_, init) => {
      const { input } = JSON.parse(String(init?.body)) as { input: string[] };
      const vector = input[0] === 'query' || query.length === 2 ? query : [0, 0, 1];
      return Response.json({ data: [{ index: 0, embedding: vector }] });
    };
    const run = () => searchMemoriesHybrid({ ...opts, fetchFn, config: { embedding } });
    assert.equal((await run()).hits.length, 1);
    query = [1, 0, 0];
    assert.equal((await run()).hits.length, 0);
    await opts.repo.upsertVectors([{
      chat_id: ctx.chatId, model: embedding.model, memory_id: m.memory_id, content_hash: m.content_hash,
      vec_f32b64: encodeF32Base64(query), dimension: 3, updated_at: 2,
    }]);
    assert.equal((await run()).hits.length, 1);
  });

  it('主模型答错编号或没有数值时切备用，合法零分不补位', async () => {
    for (const score of ['bad', 0]) {
      const calls: string[] = [];
      const result = await searchMemoriesHybrid({
        ...searchOptions([memory('旧约' + score)]), minDecisionScore: 1,
        config: { decisions: { ...decisions, fallbackLlm: { ...embedding, baseUrl: 'https://backup.invalid' } } },
        fetchFn: async url => {
          calls.push(new URL(String(url)).hostname);
          if (String(url).includes('primary')) return Response.json({ answers: { q0: { score }, unrelated: { score: 3 } } });
          return Response.json({ choices: [{ message: { content: '{"q0":3}' } }] });
        },
      });
      assert.deepEqual(calls, score === 0 ? ['primary.invalid'] : ['primary.invalid', 'backup.invalid']);
      assert.equal(result.mode, 'degraded_no_l2');
      assert.equal(result.hits.length, score === 0 ? 0 : 1);
    }
  });

  it('45 个人物在前时，真实物品详情仍能进入补亮名额', async () => {
    const snap = createEmptySnapshot();
    for (let i = 0; i < 45; i++) snap.entities.push(npc('n' + i, '住客' + i));
    snap.items.push({ item_id: 'key', name: '铜钥匙', owner: '主角', aliases: [], location: '', brief: '', detail: '开门用' });
    const query = '取出开门的东西';
    const candidates = collectUnmatchedGreenlightCandidates(projectWorldbookEntries(revision(snap)), query);
    assert.equal(candidates.length, 46);
    const result = await selectSemanticGreenlightEntries({
      cfg: { ...decisions, semanticGreenlight: true }, candidates, query, keyPool: new DecisionKeyPool(),
      fetchFn: async (_, init) => {
        const { input, questions } = JSON.parse(String(init?.body)) as { input: string; questions: object };
        const itemIndex = input.match(/#(\d+)｜[^\n]*铜钥匙/)?.[1];
        const answers = Object.fromEntries(Object.keys(questions).map(id => [id, { score: id === 'g' + itemIndex ? 3 : 0 }]));
        return Response.json({ answers });
      },
    });
    assert.deepEqual(result.hits.map(h => h.id), ['detail:item:key']);
  });
});
