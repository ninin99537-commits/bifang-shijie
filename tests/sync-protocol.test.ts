import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { IndexedDbWorldRepository } from '@/storage/indexeddb';
import { MemoryWorldRepository } from '@/storage/repository';
import { syncChatPull, syncChatPush, type SyncTransport } from '@/storage/sync';
import {
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  type MemoryRecord,
  type Revision,
} from '@/storage/schema';

function createMemTransport() {
  const files = new Map<string, unknown>();
  const writeOrder: string[] = [];
  const transport: SyncTransport = {
    async readJson<T>(relPath: string): Promise<T | null> {
      const v = files.get(relPath);
      return v === undefined ? null : (structuredClone(v) as T);
    },
    async writeJson(relPath: string, data: unknown): Promise<void> {
      writeOrder.push(relPath);
      files.set(relPath, structuredClone(data));
    },
  };
  return { transport, files, writeOrder };
}

function makeRev(revId: string, floor: number, parentRevId: string | null, chatId = 'chat_sync'): Revision {
  return {
    rev_id: revId,
    chat_id: chatId,
    floor,
    swipe_id: 0,
    parent_rev_id: parentRevId,
    story_time: `第${floor}天`,
    story_day: floor,
    story_order: floor,
    floor_content_hash: `h_${revId}`,
    player_region_id: null,
    stage1_ok: true,
    stage2_status: 'ok',
    created_at: floor * 10,
    snapshot: createEmptySnapshot(),
  };
}

function makeMem(memId: string, revId: string, summary: string, chatId = 'chat_sync'): MemoryRecord {
  return {
    memory_id: memId,
    chat_id: chatId,
    kind: 'episodic',
    owner_ids: [],
    entity_ids: [],
    focal_entity_ids: [],
    concepts: [],
    open_hooks: [],
    propagation_path: [],
    summary,
    source_type: 'witnessed',
    source_detail: '测试',
    visibility: 'public',
    salience: 'normal',
    pinned: false,
    locked: false,
    reveal_order: 1,
    created_rev_id: revId,
    invalidated_rev_ids: [],
    content_hash: hashText(summary),
    story_time: '第1天',
    story_day: 1,
    created_at: 100,
  };
}

describe('ST Files 跨端真增量同步协议与安全护栏', () => {
  it('真增量只传新增楼层且不堆时间戳垃圾文件；零改动推送 noop；双端分叉拦截冲突', async () => {
    const { transport, files, writeOrder } = createMemTransport();
    const repoA = new MemoryWorldRepository();
    const repoB = new MemoryWorldRepository();

    await repoA.saveChat(createDefaultChatMeta('chat_sync'));
    await repoA.saveRevision(makeRev('r1', 1, null), true);
    await repoA.upsertMemories([makeMem('m1', 'r1', '初遇于茶馆')]);
    await repoA.saveScene({
      scene_id: 's1',
      chat_id: 'chat_sync',
      rev_id: 'r1',
      kind: 'round_note',
      title: '测试手记',
      summary: '摘要',
      focal_highlights: [],
      participant_ids: [],
      location_region_id: null,
      visibility: 'public',
      narrative_markdown: '正文',
      created_at: 100,
    });

    // A 首次推送：最后写 manifest，且固定文件名为 chat-meta.json / memories.json / revs/r1.json
    const pushA = await syncChatPush(repoA, transport, 'chat_sync');
    expect(pushA.status).toBe('synced');
    expect(writeOrder[writeOrder.length - 1]).toMatch(/manifest\.json$/);
    const fileKeysAfterPush1 = [...files.keys()];
    expect(fileKeysAfterPush1.some((k) => k.endsWith('/chat-meta.json'))).toBe(true);
    expect(fileKeysAfterPush1.some((k) => k.endsWith('/memories.json'))).toBe(true);
    expect(fileKeysAfterPush1.some((k) => k.endsWith('/revs/r1.json'))).toBe(true);

    // 零改动再次推送 -> 直接 noop，零写入、零垃圾文件
    const beforeNoopWrites = writeOrder.length;
    const pushNoop = await syncChatPush(repoA, transport, 'chat_sync');
    expect(pushNoop.status).toBe('noop');
    expect(writeOrder.length).toBe(beforeNoopWrites);

    // B 拉取
    await repoB.saveChat(createDefaultChatMeta('chat_sync'));
    const pullB = await syncChatPull(repoB, transport, 'chat_sync');
    expect(pullB.status).toBe('synced');
    expect((await repoB.getChat('chat_sync'))?.head_rev_id).toBe('r1');
    expect((await repoB.listScenes('chat_sync')).length).toBe(1);
    expect((await repoB.listMemories('chat_sync')).length).toBe(1);

    // B 无变化再次拉取 -> noop
    const pullNoop = await syncChatPull(repoB, transport, 'chat_sync');
    expect(pullNoop.status).toBe('noop');

    // A 新增 r2 再推：只增量上传 revs/r2.json，绝不重传 revs/r1.json
    const beforePush2 = writeOrder.length;
    await repoA.saveRevision(makeRev('r2', 2, 'r1'), true);
    const pushA2 = await syncChatPush(repoA, transport, 'chat_sync');
    expect(pushA2.status).toBe('synced');
    const push2Files = writeOrder.slice(beforePush2);
    expect(push2Files.some((k) => k.endsWith('/revs/r2.json'))).toBe(true);
    expect(push2Files.some((k) => k.endsWith('/revs/r1.json'))).toBe(false);
    // 无时间戳垃圾分片
    expect([...files.keys()].some((k) => /memories_/.test(k) || /chat-meta_/.test(k))).toBe(false);

    // 模拟 B 在同一 head(r1) 下原地手动改了本地记忆后去拉 A 的更新 -> 必须拦截 conflict 防吞本地修改
    await repoB.upsertMemories([makeMem('m1', 'r1', '设备B手动修改的记忆')]);
    const editConflict = await syncChatPull(repoB, transport, 'chat_sync');
    expect(editConflict.status).toBe('conflict');

    // 显式 force 才允许覆盖
    const forcedPull = await syncChatPull(repoB, transport, 'chat_sync', { force: true });
    expect(forcedPull.status).toBe('synced');
    expect((await repoB.getChat('chat_sync'))?.head_rev_id).toBe('r2');
  });

  it('远端 memories 分片 404 时立刻报错中断，绝不静默清空本地全部记忆', async () => {
    const { transport, files } = createMemTransport();
    const repoA = new MemoryWorldRepository();
    const repoB = new MemoryWorldRepository();

    await repoA.saveChat(createDefaultChatMeta('chat_404'));
    await repoA.saveRevision(makeRev('r1', 1, null, 'chat_404'), true);
    await repoA.upsertMemories([makeMem('m_keep', 'r1', '珍贵记忆不可丢失', 'chat_404')]);
    await syncChatPush(repoA, transport, 'chat_404');

    // B 先拉齐
    await syncChatPull(repoB, transport, 'chat_404');
    expect((await repoB.listMemories('chat_404')).length).toBe(1);

    // A 推新楼后模拟服务端 memories.json 丢失 (404)
    await repoA.saveRevision(makeRev('r2', 2, 'r1', 'chat_404'), true);
    await syncChatPush(repoA, transport, 'chat_404');
    for (const key of [...files.keys()]) {
      if (key.endsWith('/memories.json')) files.delete(key);
    }

    await expect(syncChatPull(repoB, transport, 'chat_404')).rejects.toThrow(/记忆分片缺失/);
    // 本地记忆必须 100% 完好无损
    expect((await repoB.listMemories('chat_404')).map((m) => m.memory_id)).toEqual(['m_keep']);
  });

  it('真实 IndexedDB commitSyncPull 严格拦截跨聊天主键劫持', async () => {
    const repo = new IndexedDbWorldRepository(`ew_sync_sec_${Date.now()}`);
    try {
      await repo.saveChat(createDefaultChatMeta('chat_victim'));
      await repo.saveRevision(makeRev('rev_shared_id', 1, null, 'chat_victim'), true);

      const attackerChat = createDefaultChatMeta('chat_attacker');
      attackerChat.head_rev_id = 'rev_shared_id';
      await expect(
        repo.commitSyncPull({
          chat: attackerChat,
          revisions: [makeRev('rev_shared_id', 1, null, 'chat_attacker')],
          headRev: makeRev('rev_shared_id', 1, null, 'chat_attacker'),
          memories: [],
          scenes: [],
        }),
      ).rejects.toThrow(/属于其他聊天/);

      // 受害者聊天数据完好无损
      expect((await repo.getRevision('rev_shared_id'))?.chat_id).toBe('chat_victim');
    } finally {
      await repo.close();
    }
  });
});
