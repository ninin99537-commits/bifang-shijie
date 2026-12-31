import { it, expect } from 'vitest';
import { WorldEngine } from '@/engine/pipeline';
import { MemoryWorldRepository } from '@/storage/repository';
import { MemoryRecordSchema, RevisionSchema, hashText } from '@/storage/schema';

function chapter(id: number, summary: string, full_text = '', overrides: object = {}) {
  return MemoryRecordSchema.parse({
    chat_id: 'story', memory_id: 'n' + id, kind: 'chronicle', source_type: 'witnessed',
    summary, full_text, content_hash: hashText(summary + full_text), created_rev_id: 'head',
    reveal_order: id, created_at: id, ...overrides,
  });
}
const whatHappened = [
  chapter(1, '领取实验室安全承诺书', '周五前必须交，迟交不能参加实验。'),
  chapter(3, '任课老师说明远程办法', '由本人接电话才能通过。', {key_dialogue: '老师：我课余会回拨核对。'}),
  chapter(7, '辅导员核对监护人登记', '备用联系人一栏空白，没有其他登记人。'),
  chapter(12, '往监护人的邮箱发信', '邮件要求提供白天能接通的号码。'),
];
const otherChapters = Array.from({ length: 55 }, (_, i) => chapter(i + 13,
  ['篮球队更换队长', '乐团新排练曲目', '搬家整理书橱', '校车改道', '交换午餐'][i % 5] + i,
  '另一个章节的详细情节。', {salience: i % 4 === 1 ? 'high' : 'normal'}));
const recent = [chapter(68, '历史课下课'), chapter(69, '按约归还笔记'), chapter(70, '走到储物柜旁')];
const rev = RevisionSchema.parse({
  rev_id: 'head', chat_id: 'story', floor: 70, story_order: 70, created_at: 70,
  snapshot: {
    clues: [{ clue_id: 'c', title: '科学课安全承诺书的监护人签字', question: '如何及时交表？' }],
    threads: [{ thread_id: 'p', kind: 'promise', title: '核实签字', content: '老师同意电话核实', source_memory_id: 'n3' }],
  },
});
const query = '再刷新一次邮箱。';
const scanText = '历史课结束后归还笔记。沿走廊往储物柜走。\n' + query;
it('写到刷新邮箱时仅在精排断线后补回签字前因，未结约定带回原话，完整评分为零和主动关闭都不补', async () => {
  const repo = new MemoryWorldRepository();
  const all = [...whatHappened, ...otherChapters, ...recent,
    chapter(6, '监护人准备移民', '', { visibility: 'secret' }),
    chapter(8, '监护人已另行签字', '', { invalidated_rev_ids: ['head'] }),
    chapter(9, '监护人从外地回来', '', { created_rev_id: 'other' }),
    chapter(71, '监护人周五到场'),
  ];
  await repo.commitRound({ revision: rev, memories: all });
  const options = { repo, llm: async () => { throw Error('不用生成'); } };
  const local = new WorldEngine(options);
  const config = { decisions: { baseUrl: 'https://mock.invalid', keysRaw: 'mock', model: 'offline' } };
  const offline = new WorldEngine({ ...options, memoryConfig: config,
    fetchFn: async () => new Response('down', {status: 503}) });
  const normal = new WorldEngine({ ...options, memoryConfig: config,
    fetchFn: async (_, init) => {
      const {questions} = JSON.parse(String(init?.body));
      const answers = Object.fromEntries(Object.keys(questions).map(k => [k, { score: 0, confidence: 1 }]));
      return new Response(JSON.stringify({ answers }));
    } });
  const ids = (rows: typeof all) => rows.map(m => m.memory_id);
  const result = await offline.prepareMainAiContext('story', query, {scanText});
  const timeout = await offline.prepareMainAiContextLocalFallback('story', rev, query, '超时', 20, 1, scanText);
  for (const context of [result, timeout]) {
    expect(ids(context.recalledMemories)).toEqual(['n1', 'n3', 'n7', 'n12', 'n68', 'n69', 'vthr:p']);
    expect(context.recalledMemories[1].key_dialogue).toContain('回拨核对');
    expect(context.chronicleIndex).toHaveLength(62);
  }
  const small = await offline.prepareMainAiContextLocalFallback('story', rev, query, '超时', 4, 1, scanText);
  expect(ids(small.recalledMemories)).toEqual(['n3', 'n12', 'n68', 'n69', 'vthr:p']);
  const disabled = await local.prepareMainAiContext('story', query, { scanText });
  expect(ids(disabled.recalledMemories)).toEqual(['n3', 'n12', 'n68', 'n69', 'vthr:p']);
  const success = await normal.prepareMainAiContext('story', query, { scanText });
  expect(success.degradeReasons).toEqual([]);
  expect(ids(success.recalledMemories)).toEqual(['n3', 'n68', 'n69', 'vthr:p']);
  expect(result.degradeReasons.join()).toContain('L3');
});
