import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  computeBirthdayReminder, computeDisplayAge, deriveBirthDateFromAge, formatStoryTimeWithWeekday,
  parseClockMinutes, parseDayInput, parseGregorianYmd, parseStoryDay, utcDateToEpochDay,
} from '@/storage/calendar';
import { IndexedDbWorldRepository } from '@/storage/indexeddb';
import {
  compareRevisionHeaders, completeBranchIds, ownershipChecks, recordIntegrityError, revisionTreeIds,
} from '@/storage/record-integrity';
import { collectAncestorRevIds, MemoryWorldRepository, resolveRollbackOnDelete, resolveRollbackOnEdit } from '@/storage/repository';
import {
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  SceneRecordSchema,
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

describe('记录完整性', () => {
  it('共同祖先只保留一次，断链、重复和循环都不能形成有效版本集', () => {
    const root = { rev_id: 'root', parent_rev_id: null };
    const head = { rev_id: 'head', parent_rev_id: 'root' };
    const side = { rev_id: 'side', parent_rev_id: 'root' };
    expect(revisionTreeIds([root, head, side], 'head')).toEqual({
      ancestors: new Set(['head', 'root']), all: new Set(['head', 'root', 'side']),
    });
    expect(revisionTreeIds([root, head, { ...side, parent_rev_id: 'missing' }], 'head')).toBeNull();
    expect(completeBranchIds([head], 'head')).toBeNull();
    expect(completeBranchIds([root, root], 'root')).toBeNull();
    expect(completeBranchIds([{ ...root, parent_rev_id: 'head' }, head], 'head')).toBeNull();
  });

  it('允许不同表同号，拒绝表内空号、重复和不存在的创建、失效、纪要版本', () => {
    const ids = new Set(['root', 'next']);
    const m = { memory_id: '1', created_rev_id: 'root', invalidated_rev_ids: ['next'] };
    const s = { scene_id: '1', rev_id: 'next' };
    expect(recordIntegrityError(ids, [m], [s])).toBeNull();
    expect(recordIntegrityError(ids, [m, m], [])).toBe('记忆编号为空或重复');
    expect(recordIntegrityError(ids, [{ ...m, memory_id: ' ' }], [])).toBe('记忆编号为空或重复');
    expect(recordIntegrityError(ids, [], [s, s])).toBe('纪要编号为空或重复');
    expect(recordIntegrityError(ids, [], [{ ...s, scene_id: '' }])).toBe('纪要编号为空或重复');
    expect(recordIntegrityError(ids, [{ ...m, created_rev_id: 'missing' }], [])).toBe('记忆的创建或失效版本不存在');
    expect(recordIntegrityError(new Set(['root']), [m], [])).toBe('记忆的创建或失效版本不存在');
    expect(recordIntegrityError(new Set(['root']), [], [s])).toBe('纪要所属版本不存在');
  });

  it('检查同时核对传入记录和已占用的编号，包括单独传入的头版本', () => {
    const batch = {
      chat: createDefaultChatMeta('chat'), headRev: makeRev('chat', 'head', 1, 0, null, '正文', 1),
      revisions: [], memories: [makeMem('other', 'm', 'head', '记录')], scenes: [],
    };
    const [head, memory] = ownershipChecks(batch);
    expect(() => head.check()).not.toThrow();
    expect(() => head.check({ chat_id: 'chat' })).not.toThrow();
    expect(() => head.check({ chat_id: 'other' })).toThrow('版本 head 属于其他聊天');
    expect(() => memory.check()).toThrow('记忆 m 属于其他聊天');
  });

  it('同分版本排序不受输入顺序和语言设置影响，只有相同编号才相等', () => {
    const a = { stage1_ok: true, created_at: 1, rev_id: 'Z' };
    const b = { ...a, rev_id: 'a' };
    expect(compareRevisionHeaders(a, b)).toBeLessThan(0);
    expect(compareRevisionHeaders(b, a)).toBeGreaterThan(0);
    expect(compareRevisionHeaders(a, { ...a })).toBe(0);
  });
});

describe('日历只使用传入的剧情时间', () => {
  it('区分完整日期、剧情天数和时钟，拒绝无效公历日期', () => {
    expect(parseGregorianYmd('1900-02-29')).toBeNull();
    expect(parseGregorianYmd('2000-02-29')).toEqual({ year: 2000, month: 2, day: 29 });
    expect(utcDateToEpochDay(99, 12, 31) + 1).toBe(utcDateToEpochDay(100, 1, 1));
    expect(parseStoryDay('第7天 1970-01-01 08:00')).toBe(0);
    expect(parseDayInput('第7天')).toBe(7);
    expect(parseDayInput('第7天 08:00')).toBeNull();
    expect(parseClockMinutes('1970-01-01 23:59')).toBe(1439);
    expect(parseClockMinutes('24:00')).toBeNull();
    expect(formatStoryTimeWithWeekday('1970-01-01 08:00')).toBe('1970-01-01（周四） 08:00');
  });

  it('补全生日保留原有种子结果，年龄随剧情日期变化，无纪年时保留原文', () => {
    const birth = deriveBirthDateFromAge('18岁', undefined, '2024-05-09', 'seed');
    expect(birth).toBe('2005-05-10');
    expect(computeDisplayAge(birth, '2024-05-09')).toBe('18岁');
    expect(computeDisplayAge(birth, '2024-05-10')).toBe('19岁');
    expect(computeDisplayAge(birth, '第10天', '约二十岁')).toBe('约二十岁');
    expect(deriveBirthDateFromAge('18岁', '02-29', '2025-03-01', 'seed')).toBe('2007-02-28');
  });

  it('跨年只提前三天提醒，闰日生日在平年按二月末提醒', () => {
    expect(computeBirthdayReminder('01-02', '2024-12-29')).toBe('');
    expect(computeBirthdayReminder('01-02', '2024-12-30')).toBe('3天后生日');
    expect(computeBirthdayReminder('2000-02-29', '2024-02-28')).toBe('1天后生日');
    expect(computeBirthdayReminder('2000-02-29', '2025-02-28')).toBe('今日生日');
    expect(computeBirthdayReminder('02-29', '第1天')).toBe('');
  });
});

describe.each(['memory', 'indexeddb'])('%s 版本选择与跨聊天保护', (storage) => {
  function repository() {
    return storage === 'memory' ? new MemoryWorldRepository() : new IndexedDbWorldRepository(crypto.randomUUID());
  }

  it('同楼同回复优先有效版本，再按时间和版本编号选取，分支限制先于排序', async () => {
    const repo = repository();
    const revision = makeRev('chat', 'z', 1, 0, null, '正文', 10);
    try {
      for (const rev of [
        revision, { ...revision, rev_id: 'a' },
        { ...revision, rev_id: 'old', created_at: 9 },
        { ...revision, rev_id: 'failed', created_at: 11, stage1_ok: false },
      ]) await repo.saveRevision(rev);
      expect((await repo.findRevisionByFloorSwipe('chat', 1, 0))?.rev_id).toBe('a');
      const branch = new Set(['failed', 'old', 'z']);
      expect((await repo.findRevisionByFloorSwipe('chat', 1, 0, branch))?.rev_id).toBe('z');
    } finally {
      if (repo instanceof IndexedDbWorldRepository) await repo.close();
    }
  });

  it.each([['版本', 'r'], ['记忆', 'm'], ['场景', 's']])('导入与同步都拒绝占用其他聊天的%s编号，原有数据不变', async (kind, key) => {
    const repo = repository();
    try {
      await repo.commitRound({
        revision: makeRev('other', 'r', 1, 0, null, '原文', 1),
        memories: [makeMem('other', 'm', 'r', '原记忆')],
        scene: SceneRecordSchema.parse({
          chat_id: 'other', rev_id: 'r', scene_id: 's', created_at: 1,
          title: '原场景', summary: '原纪要', narrative_markdown: '原记录',
        }),
      });
      await repo.saveRevision(makeRev('target', 'keep', 1, 0, null, '本地', 1));
      const original = (await repo.exportChatBundle('other'))!;
      const id = kind === '版本' ? 'r' : 'new';
      const chat = { ...createDefaultChatMeta('target'), head_rev_id: id };
      const headRev = { ...original.revisions[0], chat_id: 'target', rev_id: id };
      const memories = [makeMem('target', kind === '记忆' ? 'm' : 'new-m', id, '新记忆')];
      const scenes = [{ ...original.scenes[0], chat_id: 'target', rev_id: id, scene_id: kind === '场景' ? 's' : 'new-s' }];
      const rows = { chat, memories, scenes };
      const message = `${kind} ${key} 属于其他聊天`;
      await expect(repo.importChatBundle({ ...original, ...rows, revisions: [headRev] })).rejects.toThrow(message);
      await expect(repo.commitSyncPull({ ...rows, headRev, revisions: [] })).rejects.toThrow(message);
      expect(await repo.exportChatBundle('other')).toEqual({ ...original, exported_at: expect.any(Number) });
      expect((await repo.getChat('target'))?.head_rev_id).toBe('keep');
      expect(await repo.getRevision('new')).toBeNull();
    } finally {
      if (repo instanceof IndexedDbWorldRepository) await repo.close();
    }
  });
});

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
