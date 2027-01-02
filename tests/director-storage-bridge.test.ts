import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDirectorReader, type WorldEventMap } from '@/director-bridge/api';
import { WorldEngine } from '@/engine/pipeline';
import { applyWorldInjection } from '@/host/st-host';
import { collectUnmatchedGreenlightCandidates, projectWorldbookEntries, WORLDBOOK_PREFIX } from '@/projection/worldbook';
import { DB_VERSION, IndexedDbWorldRepository } from '@/storage/indexeddb';
import { WorldEventBus } from '@/storage/events';
import { MemoryWorldRepository, type WorldRepository } from '@/storage/repository';
import {
  canWriteDirectorLedger, createEmptyDirectorLedgerState, DirectorEvidenceRefSchema, DirectorForeshadowSchema,
  DirectorLedgerRecordSchema, DirectorLedgerStateSchema,
  DirectorRuntimeStateSchema, GlobalSettingsSchema, hashText, MemoryRecordSchema, RevisionSchema,
  type ChatMeta, type DirectorLedgerRecord, type MemoryRecord,
} from '@/storage/schema';
import { createAutoSyncController, syncChatPull, syncChatPush, type AutoSyncUiState, type SyncManifest, type SyncTransport } from '@/storage/sync';

const chatId = 'director';
const revision = (rev_id: string, parent_rev_id: string | null = null, floor = 1, swipe_id = 0) =>
  RevisionSchema.parse({
    rev_id, parent_rev_id, chat_id: chatId, floor, swipe_id, story_order: floor, created_at: floor,
    stage1_ok: true, snapshot: {},
  });
const ledger = (rev_id: string, scene_count: number | null): DirectorLedgerRecord =>
  DirectorLedgerRecordSchema.parse({
    chat_id: chatId, rev_id, updated_at: 1, state: scene_count === null ? null : { scene_count },
  });
function planted(revId: string, ...ids: number[]) {
  const row = ledger(revId, 1);
  row.state!.foreshadow_stats.planted_ids = ids;
  return row;
}
async function fork(repo: WorldRepository) {
  await repo.saveRevision(revision('root'));
  await repo.saveRevision(revision('side', 'root', 2, 1), false);
  await repo.saveRevision(revision('main', 'root', 2));
}

function remote() {
  const files = new Map<string, unknown>();
  const transport: SyncTransport = {
    async readJson<T>(path: string) { return structuredClone(files.get(path) ?? null) as T | null; },
    async writeJson(path, data) { files.set(path, structuredClone(data)); },
  };
  const read = (name: string) => [...files].find(([path]) => path.endsWith('/' + name))![1];
  return {
    transport, manifest: () => read('manifest.json') as SyncManifest,
    meta: () => read('chat-meta.json') as ChatMeta,
    ledgers: () => read('director_ledgers.json') as DirectorLedgerRecord[],
  };
}

function digest(value: unknown) {
  const json = JSON.stringify(value);
  return hashText(json) + '_' + json.length;
}

it('外部订阅各自收到独立副本，改写嵌套内容不影响后续订阅和内部原件', () => {
  const bus = new WorldEventBus();
  const external = bus.readonlyView();
  const payload = { chatId, revId: 'root', floor: 1, storyTime: '第1天', highlights: ['原文'] };
  const expected = structuredClone(payload);
  const mutate = vi.fn((event: WorldEventMap['round:committed']) => {
    event.revId = 'changed';
    event.highlights.push('外部改写');
  });
  const unsubscribe = external.on('round:committed', mutate);
  const reader = vi.fn(), internal = vi.fn();
  external.on('round:committed', reader);
  bus.on('round:committed', internal);
  bus.emit('round:committed', payload);
  expect(payload).toEqual(expected);
  expect(reader).toHaveBeenCalledWith(expected);
  expect(reader.mock.calls[0][0]).not.toBe(payload);
  expect(internal.mock.calls[0][0]).toBe(payload);
  unsubscribe();
  bus.emit('round:committed', payload);
  expect(mutate).toHaveBeenCalledTimes(1);
});

it('导演配置和运行记录互相独立，空账本不会共用统计数组', () => {
  const settings = GlobalSettingsSchema.parse({});
  expect(settings.director.spoiler_hide_secrets).toBe(true);
  expect(settings.director_llm).toBeUndefined();
  expect(DirectorRuntimeStateSchema.parse({})).toMatchObject({
    history: [], pending_proposal: null, adopted_oneshot_guide: null, circuit_breaker: { auto_paused: false },
  });
  const state = createEmptyDirectorLedgerState();
  expect(state.last_midpoint_kind).toBe('');
  expect(DirectorLedgerStateSchema.parse({ last_midpoint_kind: '假失败' }).last_midpoint_kind).toBe('假失败');
  expect(DirectorEvidenceRefSchema.parse({
    memory_id: 'm', rev_id: 'r', floor: 1, swipe_id: 0, floor_content_hash: '', quote: '', summary: '',
    status: '已核', is_public: false,
  }).is_public).toBe(false);
  state.foreshadow_stats.planted_ids.push(1);
  expect(createEmptyDirectorLedgerState().foreshadow_stats.planted_ids).toEqual([]);
  expect(DirectorLedgerStateSchema.safeParse({ ...state, finale_step: 6 }).success).toBe(false);
  state.foreshadow_stats.paid_off_ids.push(2);
  expect(DirectorLedgerStateSchema.safeParse(state).success).toBe(false);
});

it('预检与保存使用同一重置边界，保留的子分支仍须延续重建后的编号', () => {
  const revisions = [revision('root'), revision('main', 'root', 2), revision('leaf', 'main', 3)];
  const rows = [planted('root', 8), ledger('main', null)];
  const incoming = planted('main', 1);
  expect(canWriteDirectorLedger(rows, revisions, incoming)).toBe(true);
  expect(incoming.reset_boundary).toBeUndefined();
  expect(canWriteDirectorLedger(rows, revisions, planted('missing', 1))).toBe(false);
  const reset = { ...incoming, reset_boundary: true };
  expect(canWriteDirectorLedger([rows[0], planted('main', 8)], revisions, reset)).toBe(true);
  expect(canWriteDirectorLedger([...rows, planted('leaf', 8)], revisions, reset)).toBe(false);
  expect(canWriteDirectorLedger([rows[0], reset], revisions, planted('main', 2))).toBe(false);
});

it('从 v3 升到 v4，旧聊天可正常读写，账本按聊天和版本联合寻址', async () => {
  const name = crypto.randomUUID();
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name, 3);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore('revisions', { keyPath: 'rev_id' });
      store.createIndex('chat_id', 'chat_id');
      store.put(revision('root'));
    };
    open.onsuccess = () => { open.result.close(); resolve(); };
    open.onerror = () => reject(open.error);
  });
  const repo = new IndexedDbWorldRepository(name);
  try {
    expect(DB_VERSION).toBe(4);
    expect(await repo.listDirectorLedgers(chatId)).toEqual([]);
    await repo.saveDirectorLedger(ledger('root', 1));
    expect(await repo.resolveDirectorLedger(chatId, 'root')).toEqual(ledger('root', 1));
  } finally {
    await repo.close();
  }
});

for (const kind of ['memory', 'indexeddb']) describe(kind, () => {
  const opened: IndexedDbWorldRepository[] = [];
  function repository(): WorldRepository {
    if (kind === 'memory') return new MemoryWorldRepository();
    const repo = new IndexedDbWorldRepository(crypto.randomUUID());
    opened.push(repo);
    return repo;
  }
  afterEach(async () => {
    for (const repo of opened.splice(0)) await repo.close();
  });

  it('分支沿父链继承，显式清空会中断继承，读写副本与旁支互不影响', async () => {
    const repo = repository();
    await fork(repo);
    const root = ledger('root', 1);
    await repo.saveDirectorLedger(root);
    root.state!.scene_count = 99;
    await repo.saveDirectorLedger(ledger('side', 3));
    expect(await repo.getDirectorLedger(chatId, 'main')).toBeNull();
    const inherited = await repo.resolveDirectorLedger(chatId, 'main');
    expect(inherited).toEqual(ledger('root', 1));
    inherited!.state!.scene_count = 98;
    expect(await repo.getDirectorLedger(chatId, 'root')).toEqual(ledger('root', 1));
    expect(await repo.getDirectorLedger('other', 'root')).toBeNull();
    expect(await repo.resolveDirectorLedger('other', 'root')).toBeNull();
    await expect(repo.saveDirectorLedger({ ...root, chat_id: 'other' })).rejects.toThrow();
    await repo.saveDirectorLedger(ledger('main', null));
    await repo.saveRevision(revision('leaf', 'main', 3));
    expect(await repo.getDirectorLedger(chatId, 'main')).toEqual(ledger('main', null));
    expect(await repo.resolveDirectorLedger(chatId, 'leaf')).toBeNull();
    expect(await repo.resolveDirectorLedger(chatId, 'side')).toEqual(ledger('side', 3));
    expect(await repo.gcOrphans(chatId, new Set(['side']))).not.toHaveProperty('deletedDirectorLedgers');
    expect(await repo.gcOrphans(chatId, new Set())).toMatchObject({ deletedDirectorLedgers: 1 });
    expect(await repo.listDirectorLedgers(chatId)).toEqual([ledger('main', null), ledger('root', 1)]);
    await repo.resetChatData(chatId, 3);
    expect(await repo.listDirectorLedgers(chatId)).toEqual([]);
  });

  it('整包恢复全部分支，拒绝跨聊天、悬空和重复账本，旧备份仍可覆盖恢复', async () => {
    const repo = repository();
    await fork(repo);
    const rows = [ledger('main', null), ledger('root', 1), ledger('side', 2)];
    for (const row of rows) await repo.saveDirectorLedger(row);
    const bundle = (await repo.exportChatBundle(chatId))!;
    expect(bundle.director_ledgers).toEqual(rows);
    await repo.resetChatData(chatId, 2);
    await repo.importChatBundle(bundle);
    for (const bad of [[{ ...rows[0], chat_id: 'other' }], [ledger('missing', 1)], [rows[1], rows[1]]]) {
      await expect(repo.importChatBundle({ ...bundle, director_ledgers: bad })).rejects.toThrow();
      expect(await repo.listDirectorLedgers(chatId)).toEqual(rows);
    }
    delete bundle.director_ledgers;
    Reflect.deleteProperty(bundle.chat.switches, 'director_enabled');
    await repo.importChatBundle(bundle);
    expect((await repo.getChat(chatId))?.switches.director_enabled).toBe(false);
    expect(await repo.listDirectorLedgers(chatId)).toEqual([]);
  });

  it('跳过没有账本的楼层，冻结已公开的伏笔，归档后不能复用编号', async () => {
    const repo = repository();
    await fork(repo);
    await repo.saveRevision(revision('leaf', 'main', 3));
    const root = ledger('root', 1);
    root.state!.foreshadow_stats.planted_ids.push(1);
    root.state!.foreshadows.push(DirectorForeshadowSchema.parse({
      id: 1, public_hook: '渡船上有三把伞', private_truth: '船上有第三人', span: '短', status: '埋下',
      planted_chapter: 1, planted_scene: 1, last_progress_chapter: 1, last_progress_scene: 1,
    }));
    await repo.saveDirectorLedger(root);
    const changed = structuredClone(root);
    changed.rev_id = 'leaf';
    changed.state!.foreshadows[0].public_hook = '渡船上有两把伞';
    await expect(repo.saveDirectorLedger(changed)).rejects.toThrow('伏笔');
    const bundle = (await repo.exportChatBundle(chatId))!;
    await expect(repo.importChatBundle({ ...bundle, director_ledgers: [changed, root] })).rejects.toThrow('伏笔');
    const archived = structuredClone(root);
    archived.rev_id = 'main';
    archived.state!.foreshadows = [];
    archived.state!.foreshadow_stats.paid_off_ids.push(1);
    await repo.saveDirectorLedger(archived);
    await expect(repo.saveDirectorLedger({ ...root, rev_id: 'leaf' })).rejects.toThrow('伏笔');
    expect(await repo.resolveDirectorLedger(chatId, 'side')).toEqual(root);
    await repo.saveDirectorLedger(ledger('main', null));
    await repo.saveDirectorLedger(changed);
    expect(await repo.resolveDirectorLedger(chatId, 'leaf')).toEqual(changed);
  });

  it('同楼清空再埋伏笔保留重置边界，后续编辑、备份还原和跨端同步都可重新编号', async () => {
    const repo = repository(), restored = repository(), other = repository();
    await fork(repo);
    await repo.saveDirectorLedger(planted('root', 8));
    await repo.saveDirectorLedger(planted('main', 8, 9));
    await repo.saveDirectorLedger(ledger('main', null));
    await repo.saveDirectorLedger(planted('main', 1));
    await repo.saveDirectorLedger(planted('main', 1, 2));
    const reset = { ...planted('main', 1, 2), reset_boundary: true };
    expect(await repo.getDirectorLedger(chatId, 'main')).toEqual(reset);
    await repo.saveRevision(revision('leaf', 'main', 3));
    await expect(repo.saveDirectorLedger(planted('leaf', 8))).rejects.toThrow('伏笔');
    await repo.saveDirectorLedger(planted('leaf', 1, 2, 3));
    await repo.saveDirectorLedger(planted('root', 8, 10));
    await restored.importChatBundle((await repo.exportChatBundle(chatId))!);
    expect(await restored.getDirectorLedger(chatId, 'main')).toEqual(reset);
    const { transport } = remote();
    await syncChatPush(restored, transport, chatId);
    expect((await syncChatPull(other, transport, chatId)).status).toBe('synced');
    expect(await other.getDirectorLedger(chatId, 'main')).toEqual(reset);
    expect(await other.getDirectorLedger(chatId, 'leaf')).toEqual(planted('leaf', 1, 2, 3));
  });

  it('保存时核对版本和导演开关，过期请求不改原账本', async () => {
    const repo = repository();
    await fork(repo);
    const save = (expectedHeadRevId: string | null) =>
      repo.saveDirectorLedger(ledger('main', 2), { expectedHeadRevId, requireDirectorEnabled: true });
    expect(await repo.saveDirectorLedger(ledger('main', 1))).toBe(true);
    expect(await save('main')).toBe(false);
    const chat = (await repo.getChat(chatId))!;
    chat.switches.director_enabled = true;
    await repo.saveChat(chat);
    expect(await save('side')).toBe(false);
    expect(await save(null)).toBe(false);
    expect(await repo.getDirectorLedger(chatId, 'main')).toEqual(ledger('main', 1));
    expect(await save('main')).toBe(true);
    expect(await repo.getDirectorLedger(chatId, 'main')).toEqual(ledger('main', 2));
  });

  it('同聊并发保存按顺序校验，失败后队列能继续写入', async () => {
    const repo = repository();
    await fork(repo);
    const results = await Promise.allSettled([1, 2].map(id => repo.saveDirectorLedger(planted('main', id))));
    expect(results[0]).toEqual({ status: 'fulfilled', value: true });
    expect(results[1]).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('伏笔') }) });
    expect(await repo.getDirectorLedger(chatId, 'main')).toEqual(planted('main', 1));
    expect(await repo.saveDirectorLedger(planted('main', 1, 3))).toBe(true);
  });

  it('修改或补写祖先须跨过空楼检查所有保留分支，清空行截断继承', async () => {
    const repo = repository();
    await fork(repo);
    await repo.saveRevision(revision('leaf', 'main', 3));
    await repo.saveDirectorLedger(planted('root', 1));
    await repo.saveDirectorLedger(planted('leaf', 1, 2));
    await repo.saveDirectorLedger(planted('side', 1, 3));
    await expect(repo.saveDirectorLedger(planted('root', 1, 2))).rejects.toThrow('伏笔');
    await expect(repo.saveDirectorLedger(planted('root', 1, 3))).rejects.toThrow('伏笔');
    await expect(repo.saveDirectorLedger(planted('main', 1, 3))).rejects.toThrow('伏笔');
    expect(await repo.getDirectorLedger(chatId, 'root')).toEqual(planted('root', 1));
    expect(await repo.getDirectorLedger(chatId, 'main')).toBeNull();
    await repo.saveDirectorLedger(ledger('main', null));
    expect(await repo.saveDirectorLedger(planted('root', 1, 3))).toBe(true);
  });

  it('只发布当前祖先链，拉取保留旁支，账本原地编辑会产生冲突，清空后不复活', async () => {
    const a = repository(), b = repository();
    const { transport, manifest, ledgers } = remote();
    await fork(a);
    await a.saveDirectorLedger(ledger('root', 1));
    await a.saveDirectorLedger(ledger('side', 7));
    await a.saveDirectorLedger(ledger('main', null));
    expect((await syncChatPush(a, transport, chatId)).status).toBe('synced');
    expect(manifest().schema_ver).toBe(2);
    expect(manifest().files.director_ledgers_hash).toBe(digest(ledgers()));
    expect(ledgers()).toEqual([ledger('main', null), ledger('root', 1)]);
    expect((await syncChatPull(b, transport, chatId)).status).toBe('synced');
    expect(await b.resolveDirectorLedger(chatId, 'main')).toBeNull();
    await b.saveRevision(revision('side', 'root', 2, 1), false);
    await b.saveDirectorLedger(ledger('side', 9));
    expect((await syncChatPush(b, transport, chatId)).status).toBe('noop');
    await a.saveDirectorLedger(ledger('main', 2));
    await syncChatPush(a, transport, chatId);
    expect((await syncChatPull(b, transport, chatId)).status).toBe('synced');
    expect(await b.getDirectorLedger(chatId, 'side')).toEqual(ledger('side', 9));
    expect(await b.getDirectorLedger(chatId, 'main')).toEqual({ ...ledger('main', 2), reset_boundary: true });
    await b.saveDirectorLedger(ledger('main', 4));
    await a.saveDirectorLedger(ledger('main', 5));
    await syncChatPush(a, transport, chatId);
    expect((await syncChatPull(b, transport, chatId)).status).toBe('conflict');
    expect((await syncChatPush(b, transport, chatId)).status).toBe('conflict');
    expect(await b.getDirectorLedger(chatId, 'main')).toEqual({ ...ledger('main', 4), reset_boundary: true });
    await syncChatPull(b, transport, chatId, { force: true });
    expect(await b.getDirectorLedger(chatId, 'main')).toEqual({ ...ledger('main', 5), reset_boundary: true });
    expect(await b.getDirectorLedger(chatId, 'side')).toEqual(ledger('side', 9));
    await a.resetChatData(chatId, 2);
    await syncChatPush(a, transport, chatId);
    expect(manifest().schema_ver).toBe(1);
    expect((await syncChatPull(b, transport, chatId)).status).toBe('synced');
    expect(await b.listDirectorLedgers(chatId)).toEqual([]);
  });

  it.each([true, false])('远端切到本机未同步的旁支，禁止覆盖或删除账本（远端有账本 %s）', async hasLedger => {
    const a = repository(), b = repository();
    const { transport } = remote();
    await fork(a);
    await a.saveDirectorLedger(ledger('root', 1));
    await syncChatPush(a, transport, chatId);
    await syncChatPull(b, transport, chatId);
    await b.saveRevision(revision('side', 'root', 2, 1), false);
    await b.saveDirectorLedger(ledger('side', 9));
    await a.saveRevision(revision('side', 'root', 2, 1));
    if (hasLedger) await a.saveDirectorLedger(ledger('side', 2));
    await syncChatPush(a, transport, chatId);
    expect(await syncChatPull(b, transport, chatId)).toEqual({
      status: 'conflict', local_head: 'main', remote_head: 'side',
    });
    expect((await b.getChat(chatId))?.head_rev_id).toBe('main');
    expect(await b.getDirectorLedger(chatId, 'side')).toEqual(ledger('side', 9));
  });

  it('远端修改共享祖先与保留的旁支伏笔冲突时，不写入损坏的版本树', async () => {
    const a = repository(), b = repository();
    const { transport } = remote();
    await fork(a);
    await a.saveDirectorLedger(planted('root', 1));
    await syncChatPush(a, transport, chatId);
    await syncChatPull(b, transport, chatId);
    await b.saveRevision(revision('side', 'root', 2, 1), false);
    await b.saveDirectorLedger(planted('side', 1, 2));
    await a.saveDirectorLedger(planted('root', 1, 3));
    await syncChatPush(a, transport, chatId);
    expect((await syncChatPull(b, transport, chatId)).status).toBe('conflict');
    expect(await b.getDirectorLedger(chatId, 'root')).toEqual(planted('root', 1));
    expect(await b.getDirectorLedger(chatId, 'side')).toEqual(planted('side', 1, 2));
  });

  it('远端账本校验失败或拉取中本地改动，均禁止部分写入', async () => {
    const a = repository(), b = repository();
    const { transport, manifest, ledgers } = remote();
    await fork(a);
    await a.saveDirectorLedger(ledger('root', 1));
    await syncChatPush(a, transport, chatId);
    const rows = ledgers();
    const original = rows[0];
    rows[0] = ledger('root', 4);
    await expect(syncChatPull(b, transport, chatId)).rejects.toThrow('分片');
    for (const invalid of [[ledger('side', 1)], [original, original], [{ ...original, chat_id: 'other' }]]) {
      rows.splice(0, rows.length, ...invalid);
      manifest().files.director_ledgers_hash = digest(rows);
      await expect(syncChatPull(b, transport, chatId)).rejects.toThrow('账本');
      expect(await b.getChat(chatId)).toBeNull();
    }
    rows.splice(0, rows.length, original);
    manifest().files.director_ledgers_hash = digest(rows);
    await fork(b);
    const delayed: SyncTransport = {
      ...transport,
      async readJson<T>(path: string) {
        if (path.endsWith('/director_ledgers.json')) await b.saveDirectorLedger(ledger('root', 6));
        return transport.readJson<T>(path);
      },
    };
    expect((await syncChatPull(b, delayed, chatId, { force: true })).status).toBe('conflict');
    expect(await b.getDirectorLedger(chatId, 'root')).toEqual(ledger('root', 6));
  });
});

it.each([true, false])('旧版同步指纹保留原字段顺序，幕后开关为 %s', async backstage_enabled => {
  const repo = new MemoryWorldRepository();
  const { transport, manifest } = remote();
  await repo.saveRevision(revision('root'));
  const chat = (await repo.getChat(chatId))!;
  chat.switches.backstage_enabled = backstage_enabled;
  await repo.saveChat(chat);
  await repo.saveRevision(revision('side', 'root', 2, 1), false);
  await repo.saveDirectorLedger(ledger('side', 2));
  await syncChatPush(repo, transport, chatId);
  expect(manifest().schema_ver).toBe(1);
  expect(manifest().files.director_ledgers).toBeUndefined();
  const headHash = digest(await repo.getRevision('root'));
  const sw: Partial<typeof chat.switches> = { ...chat.switches };
  delete sw.director_enabled;
  if (backstage_enabled) delete sw.backstage_enabled;
  const legacy = 'tree:' + digest({
    head: 'root', title: chatId, baseline: '', comm: null, boot: null, clear: null, sw, av: hashText('[]'),
    headHash, memHash: 'full:' + digest([]), anc: [headHash], scenes: [],
  });
  const synced = (await repo.getChat(chatId))!;
  expect(synced.sync_cursor.synced_digest).toBe(legacy);
  expect((await syncChatPull(repo, transport, chatId)).status).toBe('noop');
  synced.switches.director_enabled = true;
  await repo.saveChat(synced);
  expect((await syncChatPull(repo, transport, chatId)).status).toBe('conflict');
  expect((await syncChatPush(repo, transport, chatId)).status).toBe('synced');
});

it.each([true, false])('旧设备漏发导演开关时沿用本地值，显式关闭仍生效（漏发 %s）', async omitted => {
  const a = new MemoryWorldRepository(), b = new MemoryWorldRepository();
  const { transport, manifest, meta } = remote();
  await a.saveRevision(revision('root'));
  await syncChatPush(a, transport, chatId);
  expect(manifest().schema_ver).toBe(1);
  if (omitted) {
    Reflect.deleteProperty(meta().switches, 'director_enabled');
    manifest().files.chat_meta_hash = digest(meta());
  }
  const engine = new WorldEngine({ repo: b, llm: async () => { throw new Error('不应请求模型'); } });
  await engine.ensureChat(chatId);
  await engine.updateChatSwitches(chatId, { director_enabled: true });
  expect((await syncChatPull(b, transport, chatId)).status).toBe('synced');
  expect((await b.getChat(chatId))?.switches.director_enabled).toBe(omitted);
  expect((await syncChatPull(b, transport, chatId)).status).toBe('noop');
});

it('自动拉取缺失的账本分片时保留更新提示并报告原因，重试成功才清除', async () => {
  const a = new MemoryWorldRepository(), b = new MemoryWorldRepository();
  const { transport } = remote();
  await a.saveRevision(revision('root'));
  await a.saveDirectorLedger(ledger('root', 1));
  await syncChatPush(a, transport, chatId);
  const patches: AutoSyncUiState[] = [];
  let missing = true;
  const onPulled = vi.fn(async () => {});
  const controller = createAutoSyncController({
    repo: b, transport: {
      ...transport,
      async readJson<T>(path: string) {
        return missing && path.endsWith('/director_ledgers.json') ? null : transport.readJson<T>(path);
      },
    },
    isEnabled: () => true, isBusy: () => false, getCurrentChatId: () => chatId,
    onState: (_, patch) => patches.push(patch), onPulled,
  });
  await controller.syncOnEnter(chatId);
  expect(patches.at(-1)).toMatchObject({
    remoteUpdateAvailable: true, statusText: expect.stringContaining('账本分片缺失'), toast: { tone: 'warn' },
  });
  expect(onPulled).not.toHaveBeenCalled();
  expect(await b.getChat(chatId)).toBeNull();
  missing = false;
  await controller.syncOnEnter(chatId);
  expect(patches.at(-1)?.remoteUpdateAvailable).toBe(false);
  expect(onPulled).toHaveBeenCalledOnce();
  controller.dispose();
});

const scheme = '暗中调包信物\n再从密道离开';
function story() {
  return RevisionSchema.parse({
    ...revision('main', 'root', 2),
    snapshot: {
      entities: [
        { entity_id: 'public', kind: 'npc', name: '阿青', doctrine: '内部训令', leverage: '内部筹码',
          state: { secret_scheme: scheme, last_voice_snippet: '秘密心声' } },
        { entity_id: 'hidden', kind: 'npc', name: '藏锋', visibility: 'secret' },
      ],
      clues: [{ clue_id: 'c', title: '隐藏线索', question: '谁在敲门', visibility: 'secret' }],
      threads: [{ thread_id: 't', title: '隐藏暗线', content: '伏击', kind: 'world_plot', visibility: 'secret' }],
      rumors: [{ rumor_id: 'r', core_fact: '隐藏事实', mutated_text: '隐藏传言', visibility: 'secret',
        earliest_reveal_day: 0, status: 'ripe' }],
    },
  });
}

const memory = (memory_id: string, patch: Partial<MemoryRecord> = {}) => MemoryRecordSchema.parse({
  memory_id, chat_id: chatId, kind: 'chronicle', summary: '渡船靠岸', source_type: 'witnessed',
  created_rev_id: 'root', created_at: 1, reveal_order: 1, content_hash: hashText(memory_id),
  full_text: '渡船靠岸时，雨已经停了。', key_dialogue: '“过河吧。”', ...patch,
});

async function library() {
  const repo = new MemoryWorldRepository();
  await fork(repo);
  await repo.saveRevision(story());
  await repo.saveRevision({ ...revision('elsewhere'), chat_id: 'other' });
  await repo.upsertMemories([
    memory('Case'), memory('case', { kind: 'episodic', full_text: scheme, key_dialogue: '藏锋' }),
    memory('latest', { created_rev_id: 'main', created_at: 3, reveal_order: 2 }),
    memory('old', { invalidated_rev_ids: ['main'], summary: '过期内容' }),
    memory('future', { reveal_order: 3, summary: '未来内容' }),
    memory('side', { created_rev_id: 'side', summary: '旁支内容' }),
    memory('private', { visibility: 'secret', summary: '私密内容' }),
    memory('thought', { kind: 'reflection', summary: '反思内容' }),
    memory('other', { chat_id: 'other', created_rev_id: 'elsewhere', summary: '其他聊天' }),
  ]);
  return repo;
}

it('必须指定视角，公开视角只返回可见快照、精确编号和当前分支有效纪要', async () => {
  const repo = await library();
  const reader = createDirectorReader({ repo });
  // @ts-expect-error 调用方不得省略知情范围
  await expect(reader.open({ chatId })).rejects.toThrow('范围');
  await expect(reader.open({ chatId, scope: 'god', revId: 'elsewhere' })).rejects.toThrow();
  const pub = await reader.open({ chatId, scope: 'public' });
  const snap = pub.getRevision().snapshot;
  expect(snap.entities.map(e => e.name)).toEqual(['阿青']);
  expect(snap.entities[0].state.secret_scheme).toBeUndefined();
  expect(snap.entities[0].state.last_voice_snippet).toBeUndefined();
  expect(snap.entities[0].doctrine).toBeUndefined();
  expect(snap.entities[0].leverage).toBeUndefined();
  expect([snap.threads, snap.clues, snap.rumors]).toEqual([[], [], []]);
  const ids = ['Case', 'CASE', ' Case', 'old', 'side', 'future', 'other', 'private', 'thought', 'Case'];
  expect((await pub.lookupMemoriesByIds(ids)).map(m => m.memory_id)).toEqual(['Case']);
  expect(await pub.lookupMemoriesByIds(['case'])).toMatchObject([{ memory_id: 'case', full_text: '', key_dialogue: '' }]);
  expect((await pub.getRecentChronicles()).map(m => m.memory_id)).toEqual(['latest', 'Case']);
  expect(await pub.getRecentChronicles(1)).toMatchObject([
    { memory_id: 'latest', full_text: '渡船靠岸时，雨已经停了。', key_dialogue: '“过河吧。”' },
  ]);
  const god = await reader.open({ chatId, scope: 'god' });
  expect(god.getRevision().snapshot.entities[0].state.secret_scheme).toBe(scheme);
  expect((await god.lookupMemoriesByIds(ids)).map(m => m.memory_id)).toEqual(['Case', 'private', 'thought']);
});

it('读者锁定打开时的分支，切换后仍能回查当时有效的记忆，取消后停止检索', async () => {
  const repo = await library();
  const reader = createDirectorReader({ repo });
  const controller = new AbortController();
  const locked = await reader.open({ chatId, scope: 'public', signal: controller.signal });
  const past = await reader.open({ chatId, revId: 'root', scope: 'god' });
  await repo.saveRevision(revision('side', 'root', 2, 1));
  const ids = ['old', 'latest', 'side'];
  expect(locked.getChatMeta().head_rev_id).toBe('main');
  expect(locked.getRevision().rev_id).toBe('main');
  expect((await locked.lookupMemoriesByIds(ids)).map(m => m.memory_id)).toEqual(['latest']);
  expect(past.getChatMeta().head_rev_id).toBe('root');
  expect((await past.lookupMemoriesByIds(ids)).map(m => m.memory_id)).toEqual(['old']);
  const local = await past.recallMemories({ query: '过期内容', kinds: ['chronicle'] });
  expect(local.hits[0].memory.memory_id).toBe('old');
  controller.abort();
  await expect(locked.recallMemories({ query: '渡船' })).rejects.toMatchObject({ name: 'AbortError' });
});

it('外部向量与精排只收到公开副本，失败时保留本地命中，秘密查询不外发', async () => {
  const repo = await library();
  const calls: string[] = [];
  const reader = createDirectorReader({
    repo,
    getMemoryConfig: () => ({
      embedding: { baseUrl: 'https://embed.invalid', apiKey: '', model: 'embed' },
      decisions: { baseUrl: '', keysRaw: '', model: '',
        fallbackLlm: { baseUrl: 'https://rank.invalid', apiKey: '', model: 'rank' } },
    }),
    fetchFn: async (url, init) => {
      const body = String(init?.body);
      calls.push(body);
      if (String(url).includes('rank.invalid')) throw new Error('精排离线');
      const { input } = JSON.parse(body) as { input: string[] };
      return Response.json({ data: input.map(() => ({ embedding: [0.8, 0.6] })) });
    },
  });
  const pub = await reader.open({ chatId, scope: 'public' });
  const result = await pub.recallMemories({ query: '渡船靠岸' });
  expect(result.hits.length).toBeGreaterThan(0);
  expect(result.mode).toBe('degraded_no_l3');
  const sent = calls.join('\n');
  expect(sent).toContain('渡船靠岸时');
  expect(sent).toContain('"rank"');
  for (const text of ['调包信物', '密道离开', '藏锋', '过期内容', '未来内容', '旁支内容', '私密内容', '反思内容', '其他聊天']) {
    expect(sent).not.toContain(text);
  }
  calls.length = 0;
  await pub.recallMemories({ query: scheme });
  expect(calls).toEqual([]);
});

it('绿灯精排仅外发公开查询，整段或单行底牌、秘密人物姓名都不外发', async () => {
  const repo = new MemoryWorldRepository();
  await repo.saveRevision(revision('root'));
  const rev = story();
  await repo.saveRevision(rev);
  const calls: string[] = [];
  const engine = new WorldEngine({
    repo, llm: async () => { throw new Error('不应请求主模型'); },
    memoryConfig: { decisions: {
      baseUrl: '', keysRaw: '', model: '', semanticGreenlight: true,
      fallbackLlm: { baseUrl: 'https://rank.invalid', apiKey: '', model: 'rank' },
    } },
    fetchFn: async (_, init) => {
      calls.push(String(init?.body));
      return Response.json({ choices: [{ message: { content: '{}' } }] });
    },
  });
  const query = '渡船在雨中靠岸';
  await engine.prepareMainAiContext(chatId, query);
  expect(calls.join('')).toContain(query);
  expect(calls.join('')).toContain('阿青');
  for (const text of [...scheme.split('\n'), '藏锋']) expect(calls.join('')).not.toContain(text);
  calls.length = 0;
  for (const text of [scheme, ...scheme.split('\n'), '藏锋']) {
    await engine.prepareMainAiContext(chatId, query, { l3Query: `${query}\n${text}` });
    await engine.prepareMainAiContext(chatId, `${text}。${query}`);
  }
  rev.snapshot.entities[0].state.secret_scheme = '暗中截住送信人';
  await repo.saveRevision(rev);
  await engine.prepareMainAiContext(chatId, query, { l3Query: '有人暗中截住送信人。' });
  expect(calls).toEqual([]);
});

it('导演关闭或空指导不占条目，启用时末尾只有一条完整指导，外部候选不含多行底牌', () => {
  const rev = story();
  const guidance = '让渡船靠岸。\n'.repeat(2000) + '最后留出选择。';
  const base = projectWorldbookEntries(rev);
  expect(projectWorldbookEntries(rev, { directorGuidance: guidance })).toEqual(base);
  expect(projectWorldbookEntries(rev, { directorEnabled: false, directorGuidance: guidance })).toEqual(base);
  expect(projectWorldbookEntries(rev, { directorEnabled: true, directorGuidance: '  ' })).toEqual(base);
  const entries = projectWorldbookEntries(rev, { directorEnabled: true, directorGuidance: ' ' + guidance + ' ' });
  expect(entries).toEqual([...base, {
    id: 'director_guidance', comment: WORLDBOOK_PREFIX + '本幕导演指导', keys: [],
    constant: true, content: guidance, role: 'memory',
  }]);
  const candidates = collectUnmatchedGreenlightCandidates(entries, '渡船');
  expect(candidates.find(e => e.id === 'detail:public')?.content).toContain('阿青');
  for (const text of ['幕后底牌', '调包信物', '密道离开', 'director_guidance']) {
    expect(JSON.stringify(candidates)).not.toContain(text);
  }
  expect(entries.find(e => e.id === 'detail:public')?.content).toContain(scheme);
  const preview = projectWorldbookEntries(rev, { hideWriterSchemes: true });
  expect(preview.find(e => e.id === 'detail:public')?.content).toContain('阿青');
  for (const text of ['幕后底牌', ...scheme.split('\n')]) expect(JSON.stringify(preview)).not.toContain(text);
  expect(projectWorldbookEntries(rev, { hideWriterSchemes: false })).toEqual(base);
});

it.each(['chat', 'char_primary'] as const)('%s 读取失败清掉上轮指导，未绑定世界书或内存不可用时不报送达', async target => {
  const guidance = projectWorldbookEntries(story(), { directorEnabled: true, directorGuidance: '等渡船靠岸' })
    .filter(e => e.id === 'director_guidance');
  const setExtensionPrompt = vi.fn();
  const getWorldbook = vi.fn(async () => [] as unknown[]);
  let bound: string | null = 'book';
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal('SillyTavern', { getContext: () => ({ chatId, setExtensionPrompt }) });
  vi.stubGlobal('TavernHelper', {
    getChatWorldbookName: () => bound, getCharWorldbookNames: () => ({ primary: bound }),
    getWorldbook, replaceWorldbook: vi.fn(),
  });
  try {
    expect(await applyWorldInjection(guidance, target)).toBe(true);
    expect(setExtensionPrompt.mock.calls.at(-1)?.[1]).toContain('等渡船靠岸');
    getWorldbook.mockRejectedValueOnce(new Error('世界书不可读'));
    expect(await applyWorldInjection([], target)).toBe(false);
    expect(setExtensionPrompt.mock.calls.at(-1)?.[1]).toBe('');
    bound = null;
    expect(await applyWorldInjection(guidance, target)).toBe(false);
    expect(setExtensionPrompt.mock.calls.at(-1)?.[1]).toBe('');
    bound = 'book';
    vi.stubGlobal('SillyTavern', { getContext: () => ({ chatId }) });
    expect(await applyWorldInjection(guidance, target)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('首次建档和正常推进不切分支，同楼重跑、取消后回退、重新建档均广播落盘后的版本', async () => {
  const repo = new MemoryWorldRepository();
  const engine = new WorldEngine({
    repo, llm: async () => ({
      content: JSON.stringify({ initial_story_time: '午后', story_time: '午后', time_span_hours: 0 }),
      tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 },
    }),
  });
  const changes: WorldEventMap['branch:changed'][] = [];
  engine.events.on('branch:changed', payload => changes.push(payload));
  const source = { charName: '渡口', description: '渡船往返两岸', scenario: '', openingText: '天晴', entries: [] };
  await engine.bootstrapWorld({ chatId, source });
  const round = { chatId, floor: 1, swipeId: 0, latestReply: '雨停了。' };
  await engine.runRound(round);
  expect(changes).toEqual([]);
  const rerun = await engine.runRound({ ...round, latestReply: '还在下雨。' });
  expect(changes).toEqual([{ chatId, revId: rerun.revision.rev_id, reason: 'swipe' }]);
  const controller = new AbortController();
  engine.events.on('stage1:committed', () => controller.abort());
  await expect(engine.runRound({ ...round, floor: 2, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect((await repo.getChat(chatId))?.head_rev_id).toBe(rerun.revision.rev_id);
  const boot = await engine.bootstrapWorld({ chatId, source });
  expect(changes).toEqual([
    { chatId, revId: rerun.revision.rev_id, reason: 'swipe' },
    { chatId, revId: rerun.revision.rev_id, reason: 'rollback' },
    { chatId, revId: boot.revision.rev_id, reason: 'reset' },
  ]);
});

it('仅在成功切换或手动提交后广播准确版本，未命中的回复回退至上一楼', async () => {
  const repo = new MemoryWorldRepository();
  await fork(repo);
  const engine = new WorldEngine({ repo, llm: async () => { throw new Error('不应请求模型'); } });
  const changes: WorldEventMap['branch:changed'][] = [];
  engine.events.on('branch:changed', payload => changes.push(payload));
  await engine.checkoutRevision(chatId, 'missing');
  await engine.checkoutRevision(chatId, 'main');
  await engine.rollbackFloorDelete(chatId, 2);
  expect((await engine.switchSwipe(chatId, 2, 0)).matched).toBe(true);
  expect(changes).toEqual([]);
  await engine.rollbackFloorDelete(chatId, 1);
  await engine.switchSwipe(chatId, 2, 1);
  await engine.switchSwipe(chatId, 2, 99);
  await engine.checkoutRevision(chatId, 'main');
  const edited = await engine.updateContinuationPoints(chatId, ['待渡船靠岸']);
  await engine.clearChatData(chatId, 2);
  expect(changes).toEqual([
    { chatId, revId: 'root', reason: 'rollback' },
    { chatId, revId: 'side', reason: 'swipe' },
    { chatId, revId: 'root', reason: 'swipe' },
    { chatId, revId: 'main', reason: 'checkout' },
    { chatId, revId: edited!.rev_id, reason: 'manual_edit' },
    { chatId, revId: null, reason: 'reset' },
  ]);
});
