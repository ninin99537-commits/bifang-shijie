import { describe, expect, it } from 'vitest';
import { advanceBackstageClock, reconcileIncomingMemories } from '@/rules/world-rules';
import { filterVisibleMemories } from '@/memory/retrieval';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { createDefaultChatMeta, createEmptySnapshot, hashText, type MemoryRecord, type Revision } from '@/storage/schema';
import { MemoryWorldRepository } from '@/storage/repository';
import { WorldEngine } from '@/engine/pipeline';

function memory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  const summary = overrides.summary ?? '旧事实';
  return {
    memory_id: 'mem_old',
    chat_id: 'chat',
    kind: 'chronicle',
    owner_ids: [],
    entity_ids: [],
    focal_entity_ids: [],
    concepts: [],
    open_hooks: [],
    summary,
    propagation_path: [],
    source_type: 'witnessed',
    source_detail: '现场',
    salience: 'normal',
    pinned: false,
    locked: false,
    reveal_order: 1,
    created_rev_id: 'r1',
    invalidated_rev_ids: [],
    content_hash: hashText(summary),
    story_time: '第1天',
    story_day: 1,
    created_at: 1,
    ...overrides,
  };
}

describe('幕后与记忆修复回归', () => {
  it('按正文哈希切换到当前 head 的兄弟 swipe 分支', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({
      repo,
      modelName: 'test-model',
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
    });
    const snapshot = createEmptySnapshot();
    const rev = (revId: string, floor: number, swipeId: number, parentRevId: string | null, hash: string, createdAt: number): Revision => ({
      rev_id: revId,
      chat_id: 'chat',
      floor,
      swipe_id: swipeId,
      parent_rev_id: parentRevId,
      story_time: '第1天',
      story_day: 1,
      story_order: floor,
      floor_content_hash: hash,
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: createdAt,
      snapshot,
    });
    await repo.saveRevision(rev('r1', 1, 0, null, 'h1', 1));
    await repo.saveRevision(rev('r2', 2, 0, 'r1', 'target', 2));
    await repo.saveRevision(rev('r3', 2, 1, 'r1', 'other', 3));
    await repo.saveChat({ ...createDefaultChatMeta('chat'), head_rev_id: 'r3' });

    const result = await engine.switchSwipe('chat', 2, 0, 'target');
    expect(result.matched).toBe(true);
    expect(result.revision?.rev_id).toBe('r2');

    await repo.saveRevision(rev('old', 3, 1, 'r2', 'same', 4));
    await repo.saveRevision(rev('new', 3, 0, 'r3', 'other', 5));
    const switched = await engine.switchSwipe('chat', 3, 1, 'same');
    expect(switched.matched).toBe(false);
    expect(switched.revision?.rev_id).toBe('r3');
    expect((await engine.rollbackFloorDelete('chat', 2))?.rev_id).toBe('r3');
  });

  it('跨日时尊重模型报告的真实分钟数', () => {
    const step = advanceBackstageClock({
      prevStoryDay: 1,
      storyDay: 2,
      timeSpanHours: 0.03,
      hasUrgentEvent: false,
    });
    expect(step.effectiveDeltaHours).toBe(0.03);
    expect(step.rhythmSteps).toBe(0);
    expect(step.shouldRunStage2).toBe(true);
  });

  it('不同楼层的同摘要事件不会吞掉新原话', () => {
    const first = memory({ key_dialogue: '立刻撤退' });
    const second = memory({
      memory_id: 'mem_new',
      created_rev_id: 'r2',
      key_dialogue: '取消撤退',
      content_hash: hashText('旧事实|取消撤退'),
      created_at: 2,
    });
    const result = reconcileIncomingMemories(
      [first],
      [{ record: second }],
      'r2',
      new Set(['r1']),
    );
    expect(result.toUpsert.map((m) => m.key_dialogue)).toEqual(['取消撤退']);
  });

  it('回到旧分支时，已复活的记忆能进入主 AI 投影', () => {
    const old = memory({ invalidated_rev_ids: ['r2'] });
    const visible = filterVisibleMemories([old], new Set(['r1']), 1);
    const revision: Revision = {
      rev_id: 'r1',
      chat_id: 'chat',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第1天',
      story_day: 1,
      story_order: 1,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 1,
      snapshot: createEmptySnapshot(),
    };
    const entries = projectWorldbookEntries(revision, { recalledMemories: visible });
    expect(entries.find((entry) => entry.role === 'memory')?.content).toContain('旧事实');
  });
});
