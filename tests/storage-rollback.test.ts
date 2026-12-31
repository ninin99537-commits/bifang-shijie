import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IndexedDbWorldRepository } from '@/storage/indexeddb';
import { collectAncestorRevIds, MemoryWorldRepository, resolveRollbackOnDelete, resolveRollbackOnEdit } from '@/storage/repository';
import {
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  type MemoryRecord,
  type Revision,
} from '@/storage/schema';

function makeRev(
  chatId: string,
  revId: string,
  floor: number,
  swipeId: number,
  parentRevId: string | null,
  text: string,
  createdAt: number,
): Revision {
  return {
    rev_id: revId,
    chat_id: chatId,
    floor,
    swipe_id: swipeId,
    parent_rev_id: parentRevId,
    story_time: `第${floor}天`,
    story_day: floor,
    story_order: floor,
    floor_content_hash: hashText(text),
    player_region_id: null,
    stage1_ok: true,
    stage2_status: 'ok',
    created_at: createdAt,
    snapshot: createEmptySnapshot(),
  };
}

function makeMem(chatId: string, id: string, revId: string, summary: string, pinned = false): MemoryRecord {
  return {
    memory_id: id,
    chat_id: chatId,
    kind: pinned ? 'pinned' : 'episodic',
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
    pinned,
    locked: false,
    reveal_order: 1,
    created_rev_id: revId,
    invalidated_rev_ids: [],
    content_hash: hashText(summary),
    story_time: '第1天',
    story_day: 1,
    created_at: Date.now(),
  };
}

describe('IndexedDB 6 表存储与指针回滚', () => {
  it('另一窗口推进后，按旧目录清理也保留当前分支、祖先和记忆', async () => {
    const name = 'gc-' + crypto.randomUUID();
    const repo = new IndexedDbWorldRepository(name);
    const writer = new IndexedDbWorldRepository(name);
    const id = 'gc';
    try {
      await repo.saveRevision(makeRev(id, 'r1', 1, 0, null, '起点', 1));
      const keep = collectAncestorRevIds(await repo.listRevisionHeaders(id), 'r1');
      await writer.commitRound({
        revision: makeRev(id, 'r2', 2, 0, 'r1', '中途', 2),
        memories: [makeMem(id, 'm2', 'r2', '途中相遇')],
      });
      await writer.saveRevision(makeRev(id, 'r3', 3, 0, 'r2', '终点', 3));

      await repo.gcOrphans(id, keep);
      expect((await repo.listRevisionHeaders(id)).map((r) => r.rev_id)).toEqual(['r1', 'r2', 'r3']);
      expect((await repo.getMemory(id, 'm2'))?.summary).toBe('途中相遇');
    } finally {
      await Promise.all([repo.close(), writer.close()]);
    }
  });

  it.each(['memory', 'indexeddb'])('%s 回滚后拒绝迟到的整轮写入，允许单独保存旁支', async (storage) => {
    const repo = storage === 'memory' ? new MemoryWorldRepository() : new IndexedDbWorldRepository('late-' + crypto.randomUUID());
    const id = 'late';
    try {
      await repo.saveRevision(makeRev(id, 'r1', 1, 0, null, '起点', 1));
      await repo.saveRevision(makeRev(id, 'r2', 2, 0, 'r1', '回滚前', 2));
      const revision = makeRev(id, 'r3', 3, 0, 'r2', '迟到', 3);
      await repo.saveChat({ ...(await repo.getChat(id))!, head_rev_id: 'r1' });
      await expect(repo.commitRound({ revision, memories: [makeMem(id, 'm3', 'r3', '迟到')] })).rejects.toThrow();
      await expect(repo.commitRound({ revision: { ...revision, parent_rev_id: 'r1' }, expectedHeadRevId: null })).rejects.toThrow();
      expect(await repo.getRevision('r3')).toBeNull();
      expect(await repo.getMemory(id, 'm3')).toBeNull();
      await repo.commitRound({ revision, advanceHead: false });
      expect((await repo.getRevision('r3'))?.parent_rev_id).toBe('r2');
      expect((await repo.getChat(id))?.head_rev_id).toBe('r1');
    } finally {
      if (repo instanceof IndexedDbWorldRepository) await repo.close();
    }
  });

  it('支持平行 Swipe 分支、删楼回滚、编辑失效、记忆祖先链过滤与 GC', async () => {
    const dbName = `ew_test_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const repo = new IndexedDbWorldRepository(dbName);
    const chatId = 'chat_1';
    await repo.saveChat(createDefaultChatMeta(chatId, '测试存档'));

    const r1 = makeRev(chatId, 'r1', 2, 0, null, '第2楼内容', 10);
    const r2 = makeRev(chatId, 'r2', 4, 0, 'r1', '第4楼内容', 20);
    const r3a = makeRev(chatId, 'r3a', 6, 0, 'r2', '第6楼分支A', 30);
    const r3b = makeRev(chatId, 'r3b', 6, 1, 'r2', '第6楼分支B', 40);

    await repo.saveRevision(r1, true);
    await repo.saveRevision(r2, true);
    await repo.saveRevision(r3a, true);
    await repo.saveRevision(r3b, true);

    await repo.upsertMemories([
      makeMem(chatId, 'm1', 'r1', '主干记忆'),
      makeMem(chatId, 'm3a', 'r3a', '分支A记忆'),
      makeMem(chatId, 'm3b', 'r3b', '分支B记忆'),
      makeMem(chatId, 'mpin_main', 'r1', '主干里程碑铭刻', true),
      makeMem(chatId, 'mpin_orphan', 'r3a', '分支A里程碑不可跨分支泄漏', true),
    ]);

    const revs = await repo.listRevisions(chatId);
    // 当前 head 是 r3b，祖先链应只含 r1, r2, r3b（不得泄漏分支A里程碑）
    const ancB = collectAncestorRevIds(revs, 'r3b');
    const memsB = await repo.listMemories(chatId, { revIds: ancB });
    expect(memsB.map((m) => m.memory_id).sort()).toEqual(['m1', 'm3b', 'mpin_main']);

    // 切回旧 Swipe (floor 6, swipe 0) -> 命中 r3a
    const hitA = await repo.findRevisionByFloorSwipe(chatId, 6, 0);
    expect(hitA?.rev_id).toBe('r3a');

    // 删楼到 floor 4 -> 回退到 r2
    const afterDel = resolveRollbackOnDelete(revs, 'r3b', 4);
    expect(afterDel?.rev_id).toBe('r2');

    // 编辑第 4 楼内容 -> 哈希改变，回退到父节点 r1
    const editRes = resolveRollbackOnEdit(revs, 'r3b', 4, hashText('被篡改的第4楼'));
    expect(editRes.invalidated).toBe(true);
    expect(editRes.target?.rev_id).toBe('r1');

    // GC 仅显式保留 r1, r2；但 r3a 持有铭刻记忆 mpin_orphan，按「保留铭刻」规则连同其祖先链一起保留，仅清理 r3b 及其衍生记忆
    await repo.saveChat({ ...(await repo.getChat(chatId))!, head_rev_id: afterDel!.rev_id });
    const gcRes = await repo.gcOrphans(chatId, new Set(['r1', 'r2']));
    expect(gcRes.deletedRevisions).toBe(1);
    expect(gcRes.deletedMemories).toBe(1);
    const leftRevs = await repo.listRevisions(chatId);
    expect(leftRevs.map((r) => r.rev_id)).toEqual(['r1', 'r2', 'r3a']);
    const leftMems = await repo.listMemories(chatId);
    expect(leftMems.map((m) => m.memory_id).sort()).toEqual(['m1', 'm3a', 'mpin_main', 'mpin_orphan']);

    // export / reset / import 闭环
    const bundle = await repo.exportChatBundle(chatId);
    expect(bundle).not.toBeNull();
    expect(bundle!.revisions).toHaveLength(3);
    await repo.resetChatData(chatId, 4);
    expect(await repo.listRevisions(chatId)).toHaveLength(0);
    expect((await repo.getChat(chatId))?.cleared_after_floor).toBe(4);
    await repo.importChatBundle(bundle!);
    expect(await repo.listRevisions(chatId)).toHaveLength(3);
    expect((await repo.getChat(chatId))?.head_rev_id).toBe('r2');

    // run_traces 自动滚动保留最近 30 条，支持清空
    for (let i = 0; i < 35; i++) {
      await repo.saveRunTrace({
        run_id: `run_${i}`,
        chat_id: chatId,
        rev_id: 'r1',
        floor: i,
        created_at: 1000 + i,
        duration_ms: 10,
        stage1_usage: { prompt: 1, completion: 1, cached: 0 },
        stage2_turns: [],
        memory_mode: 'fallback_local',
        degrade_reasons: [],
        notes: [],
      });
    }
    const traces = await repo.listRunTraces(chatId, 50);
    expect(traces.length).toBe(30);
    expect(traces[0].run_id).toBe('run_34');
    await repo.clearRunTraces(chatId);
    expect(await repo.listRunTraces(chatId, 50)).toHaveLength(0);

    await repo.close();
  });
});
