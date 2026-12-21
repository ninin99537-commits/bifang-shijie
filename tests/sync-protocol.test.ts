import { describe, expect, it } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import { syncChatPull, syncChatPush, type SyncTransport } from '@/storage/sync';
import { createDefaultChatMeta, createEmptySnapshot, type Revision } from '@/storage/schema';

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

function makeRev(revId: string, floor: number, parentRevId: string | null): Revision {
  return {
    rev_id: revId,
    chat_id: 'chat_sync',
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

describe('ST Files 跨端增量同步协议', () => {
  it('先写分片最后写 manifest；另一端拉齐；双端分叉时拦截冲突不静默覆盖', async () => {
    const { transport, writeOrder } = createMemTransport();
    const repoA = new MemoryWorldRepository();
    const repoB = new MemoryWorldRepository();

    await repoA.saveChat(createDefaultChatMeta('chat_sync'));
    await repoA.saveRevision(makeRev('r1', 1, null), true);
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

    // A 推送
    const pushA = await syncChatPush(repoA, transport, 'chat_sync');
    expect(pushA.status).toBe('synced');
    expect(writeOrder[writeOrder.length - 1]).toMatch(/manifest\.json$/);

    // B 拉取
    await repoB.saveChat(createDefaultChatMeta('chat_sync'));
    const pullB = await syncChatPull(repoB, transport, 'chat_sync');
    expect(pullB.status).toBe('synced');
    expect((await repoB.getChat('chat_sync'))?.head_rev_id).toBe('r1');
    expect((await repoB.listScenes('chat_sync')).length).toBe(1);

    // B 无变化再次拉取 -> noop
    const pullNoop = await syncChatPull(repoB, transport, 'chat_sync');
    expect(pullNoop.status).toBe('noop');

    // 模拟双端离线分叉：A 推 r2_a，B 在未拉取情况下本地产出 r2_b 再推 -> 必须拦截 conflict
    await repoA.saveRevision(makeRev('r2_a', 2, 'r1'), true);
    await syncChatPush(repoA, transport, 'chat_sync');

    await repoB.saveRevision(makeRev('r2_b', 2, 'r1'), true);
    const conflict = await syncChatPush(repoB, transport, 'chat_sync');
    expect(conflict.status).toBe('conflict');
    if (conflict.status === 'conflict') {
      expect(conflict.local_head).toBe('r2_b');
      expect(conflict.remote_head).toBe('r2_a');
    }

    // 显式 force 才允许覆盖
    const forced = await syncChatPush(repoB, transport, 'chat_sync', { force: true });
    expect(forced.status).toBe('synced');
  });
});
