import 'fake-indexeddb/auto';
import { strict as assert } from 'node:assert';
import { it } from 'vitest';
import {
  BootstrapBatchError, bootstrapCheckpoint, computeBootstrapSourceHash, mergeBootstrapOutputs, runWorldBootstrap,
} from '@/engine/bootstrap';
import { applyVisibleMessageWindow, applyWorldInjection, loadGlobalSettings, planWorldbookDiff } from '@/host/st-host';
import { IndexedDbWorldRepository } from '@/storage/indexeddb';
import { MemoryWorldRepository, type WorldRepository } from '@/storage/repository';
import {
  BootstrapBatchOutputSchema, MemoryRecordSchema, RevisionSchema, formatPromiseTime, hashText,
  isCalendarDayMode, parseStoryDay, ThreadRecordSchema,
} from '@/storage/schema';
import { syncChatPull, syncChatPush, type SyncManifest, type SyncTransport } from '@/storage/sync';

const id = 'track-a';
const revision = (rev_id: string, parent_rev_id: string | null = null, floor = 1) =>
  RevisionSchema.parse({ chat_id: id, rev_id, parent_rev_id, floor, created_at: floor, snapshot: {} });
const memory = (memory_id: string, summary: string) => MemoryRecordSchema.parse({
  chat_id: id, memory_id, summary, source_type: 'witnessed', content_hash: hashText(summary),
  created_rev_id: 'root', created_at: 1,
});

function remote() {
  const files = new Map<string, unknown>();
  const transport: SyncTransport = {
    async readJson<T>(path: string) {
      return structuredClone(files.get(path) ?? null) as T | null;
    },
    async writeJson(path, data) {
      files.set(path, structuredClone(data));
    },
  };
  const manifest = () => [...files].find(([p]) => p.endsWith('/manifest.json'))![1] as SyncManifest;
  return { files, transport, manifest };
}

for (const kind of ['memory', 'indexeddb']) {
  const repository = () => kind === 'memory' ? new MemoryWorldRepository()
    : new IndexedDbWorldRepository('track-a-' + crypto.randomUUID());

  it(kind + ' 拒绝缺头、断链或循环的备份，原档不变', async () => {
    const repo = repository();
    try {
      await repo.saveRevision(revision('root'));
      await repo.upsertMemories([memory('m', '保留')]);
      const backup = (await repo.exportChatBundle(id))!;
      for (const revisions of [[], [revision('root', 'missing')], [revision('root', 'root')]]) {
        await assert.rejects(repo.importChatBundle({ ...backup, revisions, memories: [] }), /祖先链/);
        assert.equal((await repo.getMemory(id, 'm'))?.summary, '保留');
        assert.equal((await repo.getRevision('root'))?.parent_rev_id, null);
      }
    } finally {
      if (repo instanceof IndexedDbWorldRepository) await repo.close();
    }
  });

  it(kind + ' 首次上传期间清空，旧上传完成后仍能发布清空', async () => {
    const repo = repository();
    const { transport, manifest } = remote();
    try {
      await repo.saveRevision(revision('root'));
      const write = transport.writeJson;
      transport.writeJson = async (path, data) => {
        if (path.endsWith('/manifest.json')) await repo.resetChatData(id, 7);
        await write(path, data);
      };
      await syncChatPush(repo, transport, id);
      transport.writeJson = write;
      assert.equal((await repo.getChat(id))?.sync_cursor.reset_pending, true);
      assert.equal((await syncChatPull(repo, transport, id)).status, 'conflict');
      assert.equal((await syncChatPush(repo, transport, id)).status, 'synced');
      assert.equal(manifest().cleared, true);
      assert.equal((await repo.getChat(id))?.sync_cursor.reset_pending, undefined);
      assert.deepEqual(await repo.listRevisionHeaders(id), []);
    } finally {
      if (repo instanceof IndexedDbWorldRepository) await repo.close();
    }
  });
}

it('旧版头快照与清单不一致或祖先缺失时，强制拉取也不写入', async () => {
  const repo = new MemoryWorldRepository();
  await repo.saveRevision(revision('local'));
  const manifest: SyncManifest = {
    chat_id: id, schema_ver: 1, etag: 'legacy', head_rev_id: 'head', updated_at: 1,
    files: { head_snapshot: 'head.json', memories: 'memories.json', scenes: [] },
  };
  let head = revision('wrong');
  const transport: SyncTransport = {
    async readJson<T>(path: string) {
      return (path.endsWith('manifest.json') ? manifest : path.endsWith('head.json') ? head : []) as T;
    },
    async writeJson() { throw new Error('不应推送'); },
  };
  for (const invalid of [revision('wrong'), revision('head', 'missing')]) {
    head = invalid;
    await assert.rejects(syncChatPull(repo, transport, id, { force: true }), /头快照|祖先链/);
    assert.equal((await repo.getChat(id))?.head_rev_id, 'local');
  }
  head = revision('head');
  assert.equal((await syncChatPull(repo, transport, id, { force: true })).status, 'synced');
});

it('无游标备份同头拉取须先核实本地记忆、版本和开关，仅明确强制才覆盖', async () => {
  const { transport } = remote();
  const a = new MemoryWorldRepository(), b = new MemoryWorldRepository();
  await a.saveRevision(revision('root'));
  await a.upsertMemories([memory('m', '原文')]);
  const bundle = (await a.exportChatBundle(id))!;
  await syncChatPush(a, transport, id);
  for (const edit of [
    async () => b.upsertMemories([memory('extra', '新增')]),
    async () => b.upsertMemories([memory('m', '新内容')]),
    async () => b.saveRevision({ ...revision('root'), story_time: '新日期' }),
    async () => b.saveChat({ ...bundle.chat, switches: { ...bundle.chat.switches, skills: true } }),
  ]) {
    await b.importChatBundle(bundle);
    await edit();
    assert.equal((await syncChatPull(b, transport, id)).status, 'conflict');
    assert.equal((await b.getChat(id))?.sync_cursor.synced_digest, undefined);
  }
  await b.importChatBundle(bundle);
  assert.equal((await syncChatPull(b, transport, id)).status, 'synced');
  await b.importChatBundle(bundle);
  await b.upsertMemories([memory('extra', '新增')]);
  assert.equal((await syncChatPull(b, transport, id, { force: true })).status, 'synced');
  assert.equal(await b.getMemory(id, 'extra'), null);
});

it('设备上传分片期间另一设备先发布，迟到的推送在切换清单前停手', async () => {
  const { transport, manifest } = remote();
  const a = new MemoryWorldRepository(), b = new MemoryWorldRepository();
  await a.saveRevision(revision('root'));
  await syncChatPush(a, transport, id);
  await syncChatPull(b, transport, id);
  const cursor = (await a.getChat(id))!.sync_cursor;
  await a.saveRevision(revision('a', 'root', 2));
  await b.saveRevision(revision('b', 'root', 2));
  const delayed: SyncTransport = {
    ...transport,
    async writeJson(path, data) {
      await transport.writeJson(path, data);
      if (path.endsWith('/revs/a.json')) assert.equal((await syncChatPush(b, transport, id)).status, 'synced');
    },
  };
  assert.deepEqual(await syncChatPush(a, delayed, id), { status: 'conflict', local_head: 'a', remote_head: 'b' });
  assert.equal(manifest().head_rev_id, 'b');
  assert.deepEqual((await a.getChat(id))!.sync_cursor, cursor);
});

it('同一标记下也拒绝覆盖 v2，包括强制推送与上传途中升级', async () => {
  const { transport, manifest, files } = remote();
  const repo = new MemoryWorldRepository();
  await repo.saveRevision(revision('root'));
  await syncChatPush(repo, transport, id);
  await repo.saveRevision(revision('next', 'root', 2));
  const during: SyncTransport = {
    ...transport,
    async writeJson(path, data) {
      await transport.writeJson(path, data);
      if (path.endsWith('/revs/next.json')) manifest().schema_ver = 2;
    },
  };
  await assert.rejects(syncChatPush(repo, during, id), /v2/);
  const size = files.size;
  for (const force of [false, true]) await assert.rejects(syncChatPush(repo, transport, id, { force }), /v2/);
  assert.equal(files.size, size);
  assert.equal(manifest().schema_ver, 2);
  assert.equal(manifest().head_rev_id, 'root');
});

it('从 v2 升级建立目录，多窗口提交、回收、同编号导入与清空均立即可见', async () => {
  const name = 'headers-' + crypto.randomUUID();
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name, 2);
    open.onupgradeneeded = () => {
      const revisions = open.result.createObjectStore('revisions', { keyPath: 'rev_id' });
      revisions.createIndex('chat_id', 'chat_id');
      revisions.createIndex('chat_floor_swipe', ['chat_id', 'floor', 'swipe_id']);
      revisions.put(revision('root'));
    };
    open.onsuccess = () => { open.result.close(); resolve(); };
    open.onerror = () => reject(open.error);
  });
  const reader = new IndexedDbWorldRepository(name), writer = new IndexedDbWorldRepository(name);
  const headers = async (repo: WorldRepository) => (await repo.listRevisionHeaders(id)).map(r => [r.rev_id, r.floor]);
  try {
    assert.deepEqual(await headers(reader), [['root', 1]]);
    await writer.saveRevision(revision('root'));
    await writer.commitRound({ revision: revision('child', 'root', 2) });
    await writer.saveRevision(revision('extra', 'root', 3), false);
    assert.deepEqual(await headers(reader), [['root', 1], ['child', 2], ['extra', 3]]);
    await writer.gcOrphans(id, new Set());
    assert.deepEqual(await headers(reader), [['root', 1], ['child', 2]]);
    const bundle = (await writer.exportChatBundle(id))!;
    await writer.importChatBundle({ ...bundle, revisions: [revision('child', null, 4)] });
    assert.deepEqual(await headers(reader), [['child', 4]]);
    await writer.resetChatData(id, 4);
    assert.deepEqual(await headers(reader), []);
    const { transport } = remote();
    const remoteRepo = new MemoryWorldRepository();
    await remoteRepo.saveRevision(revision('remote'));
    await syncChatPush(remoteRepo, transport, id);
    await syncChatPull(writer, transport, id, { force: true });
    assert.deepEqual(await headers(reader), [['remote', 1]]);
  } finally {
    await Promise.all([reader.close(), writer.close()]);
  }
});

const overview = {
  id: 'overview', role: 'overview' as const, keys: [], constant: true,
  comment: '【彼方世界】世界与众人概览', content: '自动生成',
};

it('同名的多条手写概览全部保留，只有带标记的条目允许更新与清理', () => {
  const handwritten = [1, 2].map(uid => ({ uid, name: overview.comment, content: '笔记' + uid }));
  const added = planWorldbookDiff(handwritten, [overview]);
  assert.deepEqual([added.created, added.updated, added.deleted], [1, 0, 0]);
  assert.deepEqual(added.nextEntries.slice(0, 2), handwritten);
  const generated = { ...added.nextEntries[2], extra: undefined, uid: 3 };
  const changed = planWorldbookDiff([...handwritten, generated], [{ ...overview, content: '更新' }]);
  assert.equal(changed.updated, 1);
  assert.equal(changed.nextEntries[2].uid, 3);
  assert.deepEqual(planWorldbookDiff(changed.nextEntries, []).nextEntries, handwritten);
});

function installGlobals(values: Record<string, unknown>) {
  const old = Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, value });
  return () => {
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

it('世界书读取期间切聊、同聊取消或清理时切聊，均不能提交过期写入', async () => {
  for (const scenario of ['switch', 'cancel', 'cleanup']) {
    const ctx = { chatId: 'a' };
    const writes: string[] = [];
    let cancellation: Promise<boolean> | undefined;
    const restore = installGlobals({
      localStorage: { getItem: () => '{}' },
      SillyTavern: { getContext: () => ctx },
      TavernHelper: {
        getChatWorldbookName: () => 'shared',
        getWorldbook: async () => {
          if (scenario === 'cancel') cancellation = applyWorldInjection([], 'off');
          else ctx.chatId = 'b';
          return scenario === 'cleanup' ? planWorldbookDiff([], [overview]).nextEntries : [];
        },
        replaceWorldbook: async () => writes.push('write'),
        rebindChatWorldbook: async () => writes.push('unbind'),
        deleteWorldbook: async () => writes.push('delete'),
      },
    });
    try {
      const cleanup = scenario === 'cleanup';
      const result = await applyWorldInjection(cleanup ? [] : [overview], cleanup ? 'off' : 'chat', '', {
        expectedChatId: 'a', sweepStaleBooks: true, deleteEmptyChatBook: true,
      });
      await cancellation;
      assert.equal(result, false);
      assert.deepEqual(writes, []);
    } finally { restore(); }
  }
});

it('设置迁移写入失败时保留两个原键，重试成功后才清理', () => {
  const old = 'elsewhere_world_llm_config_v1', memoryKey = 'elsewhere_world_memory_config_v1';
  const store = new Map([[old, '{"model":"saved"}'], [memoryKey, '{"detailLimit":7}']]);
  let full = true;
  const restore = installGlobals({ localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new Error('quota');
      store.set(key, value);
    },
    removeItem: (key: string) => store.delete(key),
  } });
  try {
    assert.equal(loadGlobalSettings().llm.model, 'saved');
    assert.deepEqual([...store.keys()], [old, memoryKey]);
    full = false;
    assert.equal(loadGlobalSettings().memory.detailLimit, 7);
    assert.deepEqual([...store.keys()], ['elsewhere_world_settings_v2']);
    assert.equal(loadGlobalSettings().llm.model, 'saved');
  } finally { restore(); }
});

it('隐藏系统楼并裁剪前缀后，正则改写或清空正文仍按原楼号定位', () => {
  const sourceChat = [{ mes: '旧' }, { is_system: true, mes: '系统' }, { mes: '<a>答复' },
    { is_user: true, mes: '问题' }, { mes: '<b>答复' }];
  const options = { sourceChat, hasSystemHidden: true };
  const rows = [{ mes: '答复' }, { ...sourceChat[3] }, { mes: '答复' }];
  assert.equal(applyVisibleMessageWindow([...rows], options).visibleFromFloor, 2);
  assert.equal(applyVisibleMessageWindow([{ mes: '' }, ...rows.slice(1)], options).visibleFromFloor, 4);
  assert.equal(applyVisibleMessageWindow([...rows], { ...options, visibleMessageLimit: 2 }).visibleFromFloor, 4);
  assert.equal(applyVisibleMessageWindow([{ mes: '' }], options).visibleFromFloor, 5);
  assert.equal(applyVisibleMessageWindow([rows[0], rows[2]], options).visibleFromFloor, 2);
  const alternating = [{ is_user: true, mes: '问' }, { mes: '' }, { is_user: true, mes: '再问' }, { mes: '答' }];
  assert.equal(applyVisibleMessageWindow(alternating, { sourceChat: alternating }).visibleFromFloor, 3);
  assert.equal(sourceChat.length, 5);
});

it('同预算续跑校验选中条目、关键词、技能和角色信息，手动中断与失败一致', async () => {
  const source = {
    charName: '卡', description: '', scenario: '', openingText: '',
    entries: ['a', 'b'].map(name => ({ name, content: name.repeat(30), keys: ['old'], constant: false })),
  };
  const manual = bootstrapCheckpoint(60);
  let calls = 0;
  const llm = async () => {
    if (++calls === 2) throw new Error('请求超时');
    return { content: '{"npcs":[]}', tool_calls: [], usage: { prompt: 1, completion: 1, cached: 0 } };
  };
  const error: unknown = await runWorldBootstrap(llm, source, {
    maxBatchChars: 60, onBatchComplete: (_, row) => manual.push(row),
  }).catch((err: unknown) => err);
  assert.ok(error instanceof BootstrapBatchError);
  for (const resumeOutputs of [manual, error.completedOutputs]) {
    const opts = { maxBatchChars: 60, resumeOutputs };
    const before = calls;
    await runWorldBootstrap(llm, source, opts);
    assert.equal(calls - before, 1);
    const updated = structuredClone(source);
    updated.entries[0].keys = ['changed'];
    assert.notEqual(computeBootstrapSourceHash(source), computeBootstrapSourceHash(updated));
    await runWorldBootstrap(llm, updated, opts);
    await runWorldBootstrap(llm, source, { ...opts, skillsEnabled: true });
    await runWorldBootstrap(llm, { ...source, playerPersona: '新身份' }, opts);
    await runWorldBootstrap(llm, { ...source, entries: source.entries.slice(1) }, opts);
    assert.equal(calls - before, 8);
  }
});

it('别名跨批合并后新名称仍能解析关系、组织驻地和地理归属', () => {
  const { snapshot } = mergeBootstrapOutputs([
    BootstrapBatchOutputSchema.parse({
      regions: [{ name: '港口', aliases: ['北港'] }], factions: [{ name: '公会', aliases: ['行会'] }],
      npcs: [{ name: '船长', aliases: ['老船长'] }],
    }),
    BootstrapBatchOutputSchema.parse({
      regions: [{ name: '北方港', aliases: ['北港'], controller: '航运公会' }],
      factions: [{ name: '航运公会', aliases: ['行会'], region_name: '北方港' }],
      npcs: [{ name: '林某', aliases: ['老船长'] }],
      initial_relations: [{ from_name: '林某', to_name: '航运公会', relation_type: '会员' }],
    }),
  ]);
  assert.equal(snapshot.entities.length, 3);
  const [region, faction, npc] = snapshot.entities;
  assert.equal(region.ruler_faction_id, faction.entity_id);
  assert.equal(faction.state.location_region_id, region.entity_id);
  assert.equal(snapshot.relations[0].from_id, npc.entity_id);
  assert.equal(snapshot.relations[0].to_id, faction.entity_id);
});

it('星期和钟点不会变成剧情日，点分公历在提取、时钟与约定中一致', () => {
  const day = parseStoryDay('2026-03-04')!;
  assert.equal(parseStoryDay('Sunday 12:30'), null);
  assert.equal(parseStoryDay('yesterday 12:30', 7), 7);
  assert.equal(parseStoryDay('Day 12'), 12);
  assert.equal(parseStoryDay('Day 12: morning'), 12);
  assert.equal(parseStoryDay('Day 12:30'), null);
  assert.equal(parseStoryDay('2026.03.04 第7天'), day);
  assert.equal(isCalendarDayMode('2026.03.04', 1), true);
  assert.equal(isCalendarDayMode('2026.02.29', day), false);
  const batch = BootstrapBatchOutputSchema.parse({ initial_threads: [{ title: '见面', due_day: '2026.03.04' }] });
  assert.equal(batch.initial_threads[0].due_day, day);
  const promise = ThreadRecordSchema.parse({
    thread_id: 't', kind: 'promise', title: '见面', content: '约定', due_day: day, last_progress_time: 'Sunday 12:30',
  });
  assert.match(formatPromiseTime(promise), /2026-03-04/);
});
