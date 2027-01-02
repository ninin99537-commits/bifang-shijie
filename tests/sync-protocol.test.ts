import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { WorldEngine } from '@/engine/pipeline';
import { loadGlobalSettings, saveGlobalSettings } from '@/host/st-host';
import { IndexedDbWorldRepository } from '@/storage/indexeddb';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  checkRemoteSyncUpdate,
  createAutoSyncController,
  syncBootstrapTemplate,
  syncChatPull,
  syncChatPush,
  type AutoSyncUiState,
  type SyncManifest,
  type SyncTransport,
} from '@/storage/sync';
import {
  ChatBackupSchema,
  GlobalSettingsSchema,
  SceneRecordSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  type BootstrapTemplate,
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
  it.each([
    ['created_rev_id', '记忆的创建或失效版本不存在'],
    ['invalidated_rev_ids', '记忆的创建或失效版本不存在'],
    ['rev_id', '纪要所属版本不存在'],
  ])('备份和强制拉取都拒绝悬空的 %s，不能借用接收端的本地版本', async (field, reason) => {
    const { transport, files } = createMemTransport();
    const source = new MemoryWorldRepository(), target = new MemoryWorldRepository();
    const id = 'chat_sync';
    await source.commitRound({
      revision: makeRev('r1', 1, null),
      memories: [makeMem('m1', 'r1', '初遇')],
      scene: SceneRecordSchema.parse({
        chat_id: id, rev_id: 'r1', scene_id: 's1', title: '相遇', summary: '初遇',
        narrative_markdown: '初遇', created_at: 1,
      }),
    });
    await syncChatPush(source, transport, id);
    await target.saveRevision(makeRev('local', 1, null));
    const before = await target.exportChatBundle(id);
    const bundle = ChatBackupSchema.parse(await source.exportChatBundle(id));
    const path = [...files.keys()].find(key => key.endsWith('/manifest.json'))!;
    const dir = path.substring(0, path.lastIndexOf('/') + 1);
    const manifest = files.get(path) as SyncManifest;
    if (field === 'rev_id') {
      bundle.scenes[0].rev_id = 'local';
      files.set(dir + manifest.files.scenes[0], bundle.scenes[0]);
    } else {
      if (field === 'created_rev_id') bundle.memories[0].created_rev_id = 'local';
      else bundle.memories[0].invalidated_rev_ids = ['local'];
      files.set(dir + manifest.files.memories, bundle.memories);
      // 让分片指纹与内容一致，单独验证版本引用。
      const json = JSON.stringify(bundle.memories);
      manifest.files.memories_hash = `full:${hashText(json)}_${json.length}`;
    }
    expect(() => ChatBackupSchema.parse(bundle)).toThrow(reason);
    await expect(syncChatPull(target, transport, id, { force: true })).rejects.toThrow(reason);
    expect(await target.exportChatBundle(id)).toEqual({ ...before, exported_at: expect.any(Number) });
  });

  it('记住过滤标签或整套开关只影响新聊天，旧聊天的同步标记与分片保持不动', async () => {
    const { transport, writeOrder } = createMemTransport();
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => { throw new Error('无需调用模型'); } });
    const id = 'chat_sync';
    const original = await engine.ensureChat(id);
    await repo.saveRevision(makeRev('r1', 1, null), true);
    await syncChatPush(repo, transport, id);
    const before = await repo.getChat(id);
    const writes = writeOrder.length;

    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    try {
      const settings = GlobalSettingsSchema.parse({});
      expect(settings.default_chat_switches).toBeUndefined();
      const strip_tags = ['think', 'ink_draft'];
      expect(saveGlobalSettings({ ...settings, default_chat_switches: { strip_tags } })).toBe(true);
      engine.setDefaultChatSwitches(loadGlobalSettings().default_chat_switches);
      const tagged = await engine.ensureChat('tagged', '仅记住标签');
      expect(tagged.switches).toEqual({ ...original.switches, strip_tags });
      const switches = { ...tagged.switches, physiology: true, skills: true, faction_turn: true, backstage_enabled: false, autonomy: 'calm' as const };
      expect(saveGlobalSettings({ ...settings, default_chat_switches: switches })).toBe(true);
      engine.setDefaultChatSwitches(loadGlobalSettings().default_chat_switches);
      const fresh = await engine.ensureChat('fresh');
      expect(fresh.switches).toEqual(switches);
      expect(await engine.ensureChat('tagged')).toEqual(tagged);
      expect(await engine.ensureChat(id)).toEqual(before);
      expect((await syncChatPush(repo, transport, id)).status).toBe('noop');
      expect(writeOrder).toHaveLength(writes);
      engine.setDefaultChatSwitches();
      expect((await engine.ensureChat('reset')).switches).toEqual(original.switches);
      expect((await engine.ensureChat('fresh')).switches).toEqual(switches);
    } finally { vi.unstubAllGlobals(); }
  });

  it('增量推送复用未变分片，零改动不写入，双端分叉拦截冲突', async () => {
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

    // A 首次推送：先写版本目录，最后发布清单。
    const pushA = await syncChatPush(repoA, transport, 'chat_sync');
    expect(pushA.status).toBe('synced');
    expect(writeOrder[writeOrder.length - 1]).toMatch(/manifest\.json$/);
    const manifestPath = writeOrder[writeOrder.length - 1];
    const first = (files.get(manifestPath) as SyncManifest).files;
    expect(first.head_snapshot).toBe(first.rev_files?.[0]);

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
    const second = (files.get(manifestPath) as SyncManifest).files;
    expect(second.chat_meta).not.toBe(first.chat_meta);
    expect(second.memories).toBe(first.memories);
    expect(second.rev_files).toContain(first.head_snapshot);
    expect(second.scenes).toEqual(first.scenes);

    // 模拟 B 在同一 head(r1) 下原地手动改了本地记忆后去拉 A 的更新 -> 必须拦截 conflict 防吞本地修改
    await repoB.upsertMemories([makeMem('m1', 'r1', '设备B手动修改的记忆')]);
    const editConflict = await syncChatPull(repoB, transport, 'chat_sync');
    expect(editConflict.status).toBe('conflict');

    // 显式 force 才允许覆盖
    const forcedPull = await syncChatPull(repoB, transport, 'chat_sync', { force: true });
    expect(forcedPull.status).toBe('synced');
    expect((await repoB.getChat('chat_sync'))?.head_rev_id).toBe('r2');
  });

  it('只改记忆关联人物也会同步，拉取新楼层时保留本机尚未上传的关联修改', async () => {
    const { transport } = createMemTransport();
    const a = new MemoryWorldRepository(), b = new MemoryWorldRepository();
    const id = 'chat_sync';
    const memory = makeMem('m1', 'r1', '茶馆初遇');
    await a.saveRevision(makeRev('r1', 1, null));
    await a.upsertMemories([memory]);
    await syncChatPush(a, transport, id);
    await syncChatPull(b, transport, id);

    await a.upsertMemories([{ ...memory, entity_ids: ['npc_a'] }]);
    expect((await syncChatPush(a, transport, id)).status).toBe('synced');
    expect((await checkRemoteSyncUpdate(b, transport, id)).hasUpdate).toBe(true);
    expect((await syncChatPull(b, transport, id)).status).toBe('synced');
    expect((await b.getMemory(id, 'm1'))?.entity_ids).toEqual(['npc_a']);

    await b.upsertMemories([{ ...memory, entity_ids: ['npc_b'] }]);
    await a.saveRevision(makeRev('r2', 2, 'r1'));
    await syncChatPush(a, transport, id);
    expect((await syncChatPull(b, transport, id)).status).toBe('conflict');
    expect((await b.getMemory(id, 'm1'))?.entity_ids).toEqual(['npc_b']);
  });

  it('记忆正文不变但公开时机被提前时，即使确认拉取也不能写入错配的记忆', async () => {
    const { transport, files } = createMemTransport();
    const a = new MemoryWorldRepository(), b = new MemoryWorldRepository();
    const id = 'chat_sync';
    const memory = { ...makeMem('m1', 'r1', '封河'), reveal_order: 2 };
    await a.saveRevision(makeRev('r1', 1, null));
    await a.upsertMemories([memory]);
    await syncChatPush(a, transport, id);
    await syncChatPull(b, transport, id);
    const path = [...files.keys()].find((key) => key.endsWith('/memories.json'))!;
    files.set(path, [{ ...memory, reveal_order: 1 }]);
    await expect(syncChatPull(b, transport, id, { force: true })).rejects.toThrow('与同步清单不一致');
    expect((await b.getMemory(id, 'm1'))?.reveal_order).toBe(2);
  });

  it('已上传的 v1 清单仍能核对原记忆，文件被清空时拒绝拉取', async () => {
    const { transport, files } = createMemTransport();
    const a = new MemoryWorldRepository(), b = new MemoryWorldRepository();
    const id = 'chat_sync';
    await a.saveRevision(makeRev('r1', 1, null));
    await a.upsertMemories([makeMem('m1', 'r1', 'meet')]);
    await syncChatPush(a, transport, id);
    const manifestPath = [...files.keys()].find((key) => key.endsWith('/manifest.json'))!;
    const manifest = files.get(manifestPath) as SyncManifest;
    const dir = manifestPath.replace(/manifest\.json$/, '');
    files.set(dir + 'memories.json', files.get(dir + manifest.files.memories));
    manifest.files.memories = 'memories.json';
    // 5378b72 为上述记录写出的同步标记和记忆文件指纹。
    manifest.etag = '37f0303a_463';
    manifest.files.memories_hash = '0e10b0f4_209';
    delete manifest.files.chat_meta_hash;
    await a.saveSyncCursor(id, { remote_manifest_etag: manifest.etag, synced_digest: manifest.etag });
    expect((await syncChatPull(b, transport, id)).status).toBe('synced');
    expect((await syncChatPull(b, transport, id)).status).toBe('noop');
    await a.upsertMemories([{ ...makeMem('m1', 'r1', 'meet'), entity_ids: ['npc_local'] }]);
    expect((await syncChatPull(a, transport, id)).status).toBe('conflict');
    expect((await a.getMemory(id, 'm1'))?.entity_ids).toEqual(['npc_local']);
    await a.upsertMemories([makeMem('m1', 'r1', 'meet')]);
    expect((await syncChatPull(a, transport, id)).status).toBe('synced');
    expect((await syncChatPull(a, transport, id)).status).toBe('noop');
    files.set(manifestPath.replace(/manifest\.json$/, 'memories.json'), []);
    await expect(syncChatPull(b, transport, id, { force: true })).rejects.toThrow('与同步清单不一致');
    expect((await b.getMemory(id, 'm1'))?.summary).toBe('meet');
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

  it.each(['memory', 'indexeddb'])('%s 同步只更新游标，拉取期间的本地改动不能被覆盖', async (storage) => {
    const repo = storage === 'memory' ? new MemoryWorldRepository() : new IndexedDbWorldRepository('sync-race-' + crypto.randomUUID());
    const { transport } = createMemTransport();
    const id = 'chat_sync';
    try {
      await repo.saveRevision(makeRev('r1', 1, null));
      await repo.upsertMemories([makeMem('m1', 'r1', '旧记忆')]);
      const write = transport.writeJson;
      transport.writeJson = async (path, data) => {
        if (path.endsWith('/manifest.json')) {
          await repo.saveRevision(makeRev('r2', 2, 'r1'));
          await repo.saveChat({ ...(await repo.getChat(id))!, title: '新标题' });
        }
        await write(path, data);
      };
      await syncChatPush(repo, transport, id);
      expect(await repo.getChat(id)).toMatchObject({ head_rev_id: 'r2', title: '新标题' });
      transport.writeJson = write;
      expect((await syncChatPush(repo, transport, id)).status).toBe('synced');
      const read = transport.readJson;
      transport.readJson = async <T>(path: string) => {
        if (path.endsWith('/memories.json')) await repo.upsertMemories([makeMem('m1', 'r1', '本地编辑')]);
        return read<T>(path);
      };
      expect((await syncChatPull(repo, transport, id, { force: true })).status).toBe('conflict');
      expect((await repo.getMemory(id, 'm1'))?.summary).toBe('本地编辑');
    } finally {
      if (repo instanceof IndexedDbWorldRepository) await repo.close();
    }
  });

  it('发布中断后旧清单仍能完整拉取，重传后才看见修改', async () => {
    const { transport, files } = createMemTransport();
    const a = new MemoryWorldRepository(), b = new MemoryWorldRepository();
    const id = 'chat_sync';
    await a.saveRevision(makeRev('r1', 1, null));
    await a.upsertMemories([makeMem('m1', 'r1', '保留')]);
    await syncChatPush(a, transport, id);
    await syncChatPull(b, transport, id);
    await a.saveRevision(makeRev('r2', 2, 'r1'));
    await syncChatPush(a, transport, id);
    const published = structuredClone(files);
    await a.saveRevision({ ...makeRev('r2', 2, 'r1'), story_time: '修改后的时间' });
    await a.saveChat({ ...(await a.getChat(id))!, title: '新标题' });
    await a.deleteMemory(id, 'm1');
    const write = transport.writeJson;
    transport.writeJson = async (path, data) => {
      if (path.endsWith('/manifest.json')) throw new Error('断网');
      await write(path, data);
    };
    await expect(syncChatPush(a, transport, id)).rejects.toThrow('断网');
    for (const [path, data] of published) expect(files.get(path)).toEqual(data);
    expect((await syncChatPull(b, transport, id)).status).toBe('synced');
    expect(await b.getChat(id)).toMatchObject({ head_rev_id: 'r2', title: id });
    expect((await b.getRevision('r2'))?.story_time).toBe('第2天');
    expect(await b.listMemories(id)).toHaveLength(1);
    transport.writeJson = write;
    await syncChatPush(a, transport, id);
    expect((await syncChatPull(b, transport, id)).status).toBe('synced');
    expect((await b.getRevision('r2'))?.story_time).toBe('修改后的时间');
    expect((await b.getChat(id))?.title).toBe('新标题');
    expect(await b.listMemories(id)).toHaveLength(0);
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

  it('角色卡冷启动初档双向同步：固定文件名、较新覆盖旧版、零重复上传', async () => {
    const { transport, files, writeOrder } = createMemTransport();
    const repoA = new MemoryWorldRepository();
    const repoB = new MemoryWorldRepository();
    const mkTpl = (createdAt: number, baseline: string, sourceHash: string): BootstrapTemplate => ({
      char_key: 'card_harbor',
      char_name: '雾港物语',
      source_hash: sourceHash,
      world_baseline: baseline,
      comm_speed: 'modern',
      story_time: '2025-06-01 08:00',
      story_day: 1,
      player_region_id: null,
      snapshot: createEmptySnapshot(),
      created_at: createdAt,
    });

    // A 存模板 -> 推送至远端
    await repoA.saveBootstrapTemplate(mkTpl(1000, '初版港城基线', 'h1'));
    const r1 = await syncBootstrapTemplate(repoA, transport, 'card_harbor');
    expect(r1.status).toBe('pushed');
    expect([...files.keys()].some((k) => k.startsWith('elsewhere_world/bootstrap_tpl/'))).toBe(true);

    // A 重复同步 -> noop 零写入
    const writesAfter1 = writeOrder.length;
    expect((await syncBootstrapTemplate(repoA, transport, 'card_harbor')).status).toBe('noop');
    expect(writeOrder.length).toBe(writesAfter1);

    // B 首次同步 -> 拉到本地
    const r2 = await syncBootstrapTemplate(repoB, transport, 'card_harbor');
    expect(r2.status).toBe('pulled');
    expect((await repoB.getBootstrapTemplate('card_harbor'))?.world_baseline).toBe('初版港城基线');

    // A 重新冷启动（更新 created_at）-> 推上去 -> B 自动拉到新版
    await repoA.saveBootstrapTemplate(mkTpl(2000, '新版港城基线', 'h2'));
    expect((await syncBootstrapTemplate(repoA, transport, 'card_harbor')).status).toBe('pushed');
    const writes = writeOrder.length;
    vi.spyOn(transport, 'readJson').mockRejectedValueOnce(new Error('断网'));
    await expect(syncBootstrapTemplate(repoB, transport, 'card_harbor')).rejects.toThrow('断网');
    expect(writeOrder).toHaveLength(writes);
    const r3 = await syncBootstrapTemplate(repoB, transport, 'card_harbor');
    expect(r3.status).toBe('pulled');
    expect((await repoB.getBootstrapTemplate('card_harbor'))?.world_baseline).toBe('新版港城基线');
  });

  it('自动同步调度器：关闭仍提醒、合批防抖、推演期间暂缓、切聊安全拉取与冲突停手保护', async () => {
    const { transport, writeOrder } = createMemTransport();
    const repoA = new MemoryWorldRepository();
    const repoB = new MemoryWorldRepository();
    const chatId = 'chat_auto_1';
    const charKey = 'card_auto_1';

    await repoA.saveChat(createDefaultChatMeta(chatId, '自动同步测试'));
    await repoA.saveRevision(makeRev('r1', 1, null, chatId), true);
    await repoA.saveBootstrapTemplate({
      char_key: charKey,
      char_name: '测试卡',
      source_hash: 'sh1',
      world_baseline: '基线A',
      story_time: '第1天',
      story_day: 1,
      player_region_id: null,
      snapshot: createEmptySnapshot(),
      created_at: 1000,
    });

    // 1. 关闭开关时：schedulePush 零写入
    let enabledA = false;
    let busyA = false;
    const statesA: Array<{ chatId: string; patch: AutoSyncUiState }> = [];
    const ctrlA = createAutoSyncController({
      repo: repoA,
      transport,
      isEnabled: () => enabledA,
      isBusy: () => busyA,
      getCurrentChatId: () => chatId,
      debounceMs: 30,
      onState: (id, patch) => statesA.push({ chatId: id, patch }),
      onPulled: async () => {},
    });
    ctrlA.schedulePush(chatId, charKey);
    await new Promise((r) => setTimeout(r, 60));
    expect(writeOrder.length).toBe(0);

    // 2. 开启开关 + 推演期间 busy=true：多次 schedulePush 暂缓，空闲后合并为一次推送（含模板）
    enabledA = true;
    busyA = true;
    ctrlA.schedulePush(chatId, charKey);
    ctrlA.schedulePush(chatId, charKey);
    ctrlA.schedulePush(chatId, charKey);
    await new Promise((r) => setTimeout(r, 60));
    expect(writeOrder.length).toBe(0);

    busyA = false;
    ctrlA.notifyIdle();
    await vi.waitFor(() => expect((statesA[statesA.length - 1]?.patch.statusText ?? '')).toContain('已自动推送'));
    const writesAfterBatch = writeOrder.length;
    expect(writesAfterBatch).toBeGreaterThan(0);

    // 3. 设备 B 开启自动同步切入聊天：自动拉取最新进度 + 自动拉取角色卡初档模板
    let pulledB = 0;
    let pulledTpl: BootstrapTemplate | null = null;
    const statesB: Array<{ chatId: string; patch: AutoSyncUiState }> = [];
    let enabledB = false;
    const ctrlB = createAutoSyncController({
      repo: repoB,
      transport,
      isEnabled: () => enabledB,
      isBusy: () => false,
      getCurrentChatId: () => chatId,
      debounceMs: 30,
      onState: (id, patch) => statesB.push({ chatId: id, patch }),
      onPulled: async () => { pulledB += 1; },
      onTemplatePulled: (tpl) => { pulledTpl = tpl; },
    });
    await ctrlB.syncOnEnter(chatId, charKey);
    expect(statesB[0]?.patch).toMatchObject({ remoteUpdateAvailable: true, toast: { tone: 'warn' } });
    expect(await repoB.getChat(chatId)).toBeNull();
    expect(pulledTpl).toBeNull();
    expect(writeOrder).toHaveLength(writesAfterBatch);
    enabledB = true;
    await ctrlB.syncOnEnter(chatId, charKey);
    expect(pulledB).toBe(1);
    expect((await repoB.getChat(chatId))?.head_rev_id).toBe('r1');
    expect((pulledTpl as BootstrapTemplate | null)?.world_baseline).toBe('基线A');

    // 4. 双端各自产生未同步新进度后设备 B 切入：必须停手报 conflict，绝不自动覆盖本地
    await repoA.saveRevision(makeRev('r2_a', 2, 'r1', chatId), true);
    await ctrlA.manualPush(chatId, charKey);
    await repoB.saveRevision(makeRev('r2_b', 2, 'r1', chatId), true);
    await ctrlB.syncOnEnter(chatId, charKey);
    expect((await repoB.getChat(chatId))?.head_rev_id).toBe('r2_b');
    const lastB = statesB[statesB.length - 1]?.patch;
    expect(lastB?.conflict).toEqual({ local_head: 'r2_b', remote_head: 'r2_a' });
    expect(lastB?.toast?.tone).toBe('warn');

    // 5. WorldEngine 的任何数据变更都统一触发 world:mutated 供自动同步监听
    const mutatedIds: string[] = [];
    const engine = new WorldEngine({
      repo: repoA,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
    });
    engine.events.on('world:mutated', (p) => mutatedIds.push(p.chatId));
    await engine.updateChatSwitches(chatId, { auto_update: false });
    expect(mutatedIds).toEqual([chatId]);

    ctrlA.dispose();
    ctrlB.dispose();
  });

  it('远端删楼回退或重 roll 换分支时，本机零改动可安全自动拉齐；本机有未同步改动时仍严格报冲突', async () => {
    const { transport } = createMemTransport();
    const repoA = new MemoryWorldRepository();
    const repoB = new MemoryWorldRepository();
    const id = 'chat_rollback_sync';

    // 两端先同步到第 3 楼
    await repoA.saveChat(createDefaultChatMeta(id));
    await repoA.saveRevision(makeRev('r1', 1, null, id), true);
    await repoA.upsertMemories([makeMem('m1', 'r1', '第一楼记忆', id)]);
    await repoA.saveRevision(makeRev('r2', 2, 'r1', id), true);
    await repoA.upsertMemories([makeMem('m2', 'r2', '第二楼旧版', id)]);
    await repoA.saveRevision(makeRev('r3', 3, 'r2', id), true);
    await repoA.upsertMemories([makeMem('m3', 'r3', '第三楼记忆', id)]);
    expect((await syncChatPush(repoA, transport, id)).status).toBe('synced');
    expect((await syncChatPull(repoB, transport, id)).status).toBe('synced');
    expect((await repoB.getChat(id))?.head_rev_id).toBe('r3');

    // 1. 设备 A 删楼退回第 1 楼并推送 -> 零改动的设备 B 直接拉齐到 r1，绝不误报冲突
    const chatA = (await repoA.getChat(id))!;
    await repoA.saveChat({ ...chatA, head_rev_id: 'r1', updated_at: Date.now() });
    expect((await syncChatPush(repoA, transport, id)).status).toBe('synced');
    expect((await syncChatPull(repoB, transport, id)).status).toBe('synced');
    expect((await repoB.getChat(id))?.head_rev_id).toBe('r1');
    expect((await repoB.listMemories(id, { revIds: new Set(['r1']) })).map((m) => m.summary)).toEqual(['第一楼记忆']);

    // 2. 设备 A 推新第 2 楼，随后重 roll 换成另一条第 2 楼分支并推送 -> 零改动的设备 B 无冲突同步到新 roll
    await repoA.saveRevision(makeRev('r2_a', 2, 'r1', id), true);
    await repoA.upsertMemories([makeMem('m2_a', 'r2_a', '重roll前第二楼', id)]);
    expect((await syncChatPush(repoA, transport, id)).status).toBe('synced');
    expect((await syncChatPull(repoB, transport, id)).status).toBe('synced');

    await repoA.saveRevision(makeRev('r2_b', 2, 'r1', id), true);
    await repoA.upsertMemories([makeMem('m2_b', 'r2_b', '重roll后第二楼', id)]);
    expect((await syncChatPush(repoA, transport, id)).status).toBe('synced');
    expect((await syncChatPull(repoB, transport, id)).status).toBe('synced');
    expect((await repoB.getChat(id))?.head_rev_id).toBe('r2_b');
    expect((await repoB.listMemories(id, { revIds: new Set(['r1', 'r2_b']) })).map((m) => m.summary)).toEqual([
      '第一楼记忆',
      '重roll后第二楼',
    ]);

    // 3. 若设备 A 删楼退回 r1 的同时，设备 B 自己也编辑了本地记忆 -> 仍必须拦截 conflict 保护设备 B 修改
    const chatA2 = (await repoA.getChat(id))!;
    await repoA.saveChat({ ...chatA2, head_rev_id: 'r1', updated_at: Date.now() });
    expect((await syncChatPush(repoA, transport, id)).status).toBe('synced');
    await repoB.upsertMemories([makeMem('m1', 'r1', '设备B手动修改的第一楼', id)]);
    expect((await syncChatPull(repoB, transport, id)).status).toBe('conflict');
    expect((await repoB.getChat(id))?.head_rev_id).toBe('r2_b');
    expect((await repoB.getMemory(id, 'm1'))?.summary).toBe('设备B手动修改的第一楼');
  });
});

it('查找期间切聊立即重投，手改或删除记忆后提示词不能沿用旧原文', async () => {
  let engine!: WorldEngine;
  let prompt = '';
  const ctx = {
    chatId: 'A', chat: [{ mes: '那次约定', is_user: true }],
    setExtensionPrompt(_key: string, value: string) { prompt = value; },
  };
  vi.doMock('@/ui/App.vue', () => ({ default: {} }));
  vi.doMock('vue', () => ({
    createApp: (_app: unknown, props: { engine: WorldEngine }) => {
      engine = props.engine;
      return { mount() {} };
    },
  }));
  vi.stubGlobal('document', { readyState: 'complete', getElementById: () => ({}) });
  vi.stubGlobal('SillyTavern', { getContext: () => ctx });
  vi.stubGlobal('ElsewhereWorld', undefined);
  vi.stubGlobal('__elsewhereWorldMountedApp', undefined);
  try {
    await import('@/index');
    const repo = engine.repo;
    for (const id of ['A', 'B']) {
      await repo.saveRevision({ ...makeRev(id, 2, null, id), story_time: '第2天 16:00 场景' + id });
      await repo.upsertMemories([{ ...makeMem('m' + id, id, '那次约定', id), kind: 'chronicle', full_text: '原文' + id }]);
    }
    const recall = { runRecall: true, skipRecentChronicles: 0 };
    await engine.syncWorldbookForChat('A', recall);
    expect(prompt).toContain('原文A');
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const prepare = engine.prepareMainAiContext.bind(engine);
    const pending = vi.spyOn(engine, 'prepareMainAiContext').mockImplementationOnce(async (...args) => {
      await held;
      return prepare(...args);
    });
    const a = engine.syncWorldbookForChat('A', recall);
    await vi.waitFor(() => expect(pending).toHaveBeenCalled());
    ctx.chatId = 'B';
    await engine.syncWorldbookForChat('B');
    release();
    await a;
    expect(prompt).toContain('场景B');
    expect(prompt).not.toContain('原文A');
    await engine.syncWorldbookForChat('B', recall);
    expect(prompt).toContain('原文B');
    await engine.updateMemory('B', 'mB', { full_text: '更正后的原文' });
    expect(prompt).toContain('更正后的原文');
    expect(prompt).not.toContain('原文B');
    await engine.deleteMemory('B', 'mB');
    expect(prompt).not.toContain('更正后的原文');
  } finally {
    if (engine?.repo instanceof IndexedDbWorldRepository) await engine.repo.close();
    vi.doUnmock('vue');
    vi.doUnmock('@/ui/App.vue');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
