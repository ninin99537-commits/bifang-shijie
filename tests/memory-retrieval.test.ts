import { describe, expect, it } from 'vitest';
import { searchMemoriesL1 } from '@/memory/retrieval';
import { hashText, type DisclosureEdge, type MemoryRecord } from '@/storage/schema';

function m(
  id: string,
  summary: string,
  order: number,
  entityIds: string[] = [],
  revId = 'r1',
): MemoryRecord {
  return {
    memory_id: id,
    chat_id: 'c1',
    kind: 'episodic',
    owner_ids: [],
    entity_ids: entityIds,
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
    reveal_order: order,
    created_rev_id: revId,
    invalidated_rev_id: null,
    content_hash: hashText(summary),
    story_time: `第${order}天`,
    story_day: order,
    created_at: order,
  };
}

describe('L1 本地混合记忆检索', () => {
  it('延迟揭晓边在达到 reveal_order 前严防剧透，之后双向打通', () => {
    const memories = [
      m('m_mask', '黑衣人在城门交出一枚青铜钥', 10, ['ent_mask']),
      m('m_real', '林渊在茶馆讨论北境盐税', 20, ['ent_linyuan']),
    ];
    const edges: DisclosureEdge[] = [
      {
        edge_id: 'd1',
        subject_id: 'ent_mask',
        relation: '实为',
        object_id: 'ent_linyuan',
        reveal_order: 50,
        locked: false,
      },
    ];
    const anc = new Set(['r1']);

    // reveal_order 未到（30 < 50）：查林渊绝不命中黑衣人
    const before = searchMemoriesL1(memories, edges, {
      query: '林渊',
      entity_ids: ['ent_linyuan'],
      max_order: 30,
      ancestor_rev_ids: anc,
    });
    expect(before.hits.map((h) => h.memory.memory_id)).toEqual(['m_real']);

    // reveal_order 已到（50 >= 50）：查林渊自动双向打通黑衣人线索
    const after = searchMemoriesL1(memories, edges, {
      query: '林渊',
      entity_ids: ['ent_linyuan'],
      max_order: 50,
      ancestor_rev_ids: anc,
    });
    expect(after.hits.map((h) => h.memory.memory_id).sort()).toEqual(['m_mask', 'm_real']);
    expect(after.radar).toContain('盲区雷达：');
  });

  it('支持时间桶均衡、稀有度检索与分支祖先链过滤', () => {
    const memories = [
      m('m1', '早期暗语：银铃响三次', 1),
      m('m2', '市集日常买米买菜', 20),
      m('m3', '市集日常买米喝茶', 21),
      m('m4', '市集日常逛街买米', 22),
      m('m_other', '另一条 swipe 分支的秘密', 23, [], 'r_other'),
    ];

    const res = searchMemoriesL1(memories, [], {
      query: '银铃 市集 买米',
      sort_by: 'rarity',
      limit: 3,
      max_order: 30,
      ancestor_rev_ids: new Set(['r1']),
    });

    expect(res.hits[0].memory.memory_id).toBe('m1'); // 稀有词“银铃”排第一
    expect(res.hits.some((h) => h.memory.memory_id === 'm_other')).toBe(false);
    expect(res.mode).toBe('fallback_local');
  });
});
