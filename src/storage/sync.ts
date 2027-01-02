import { createAutoSyncController as autoSync } from './auto-sync';
import { completeBranchIds, recordIntegrityError, revisionTreeIds } from './record-integrity';
import {
  normalizeMemoryRecord,
  normalizeRevision,
  syncStamp,
  type WorldRepository,
} from '@/storage/repository';
import {
  BootstrapTemplateSchema,
  ChatMetaSchema,
  ChatSwitchesSchema,
  DirectorLedgerRecordSchema,
  MemoryRecordSchema,
  RevisionSchema,
  SceneRecordSchema,
  SyncManifestSchema,
  createDefaultChatMeta,
  hashText,
  makeId,
  validDirectorLedgers,
  type BootstrapTemplate,
  type ChatBackup,
  type ChatMeta,
  type DirectorLedgerRecord,
  type MemoryRecord,
  type Revision,
  type SceneRecord,
  type SyncManifest,
} from '@/storage/schema';
import { z } from 'zod';

export type { SyncManifest };

const RemoteChatMetaSchema = ChatMetaSchema.partial();
const FULL_DIGEST_PREFIX = 'full:';

function assertSafeRelPath(rel: string): string {
  if (!rel || rel.includes('..') || /^[/\\]/.test(rel) || rel.includes('\\')) {
    throw new Error(`同步清单元路径非法: ${rel}`);
  }
  return rel;
}

export interface SyncTransport {
  readJson<T>(relPath: string): Promise<T | null>;
  writeJson(relPath: string, data: unknown): Promise<void>;
}

export type SyncResult =
  | { status: 'synced'; direction: 'pull' | 'push'; head_rev_id: string | null; files_count: number }
  | { status: 'noop' }
  | { status: 'conflict'; local_head: string | null; remote_head: string | null };

function safeChatDir(chatId: string): string {
  const slug = chatId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return `elsewhere_world/${slug}_${hashText(chatId)}`;
}

async function readManifest(transport: SyncTransport, chatId: string): Promise<SyncManifest | null> {
  const raw = await transport.readJson<unknown>(`${safeChatDir(chatId)}/manifest.json`);
  if (raw === null) return null;
  const manifest = SyncManifestSchema.parse(raw);
  if (manifest.chat_id !== chatId) throw new Error('同步清单 chat_id 不匹配');
  return manifest;
}

function contentDigest(data: unknown): string {
  const s = JSON.stringify(data);
  return `${hashText(s)}_${s.length}`;
}

/** 两端按同一份存储契约排列字段，整条记录参与比对，顺序不受设备语言影响。 */
function memoryPart(rows: unknown, files?: SyncManifest['files']) {
  const memories = z.array(MemoryRecordSchema).parse(rows).map(normalizeMemoryRecord);
  const ordered = [...memories].sort((a, b) =>
    a.memory_id < b.memory_id ? -1 : a.memory_id > b.memory_id ? 1 : 0,
  );
  const memoriesHash = FULL_DIGEST_PREFIX + contentDigest(ordered);
  if (files?.memories_hash !== undefined) {
    const actual = files.memories_hash.startsWith(FULL_DIGEST_PREFIX) ? memoriesHash : untaggedMemoryHash(memories);
    checkPart(files.memories, files.memories_hash, actual);
  }
  return { memories, memoriesHash };
}

/** 仅用于核验已写入的无前缀清单和本地同步标记，字段和顺序由文件格式固定。 */
function untaggedMemoryHash(memories: readonly MemoryRecord[]): string {
  const sorted = [...memories]
    .sort((a, b) => a.memory_id.localeCompare(b.memory_id))
    .map((m) => ({
      id: m.memory_id,
      h: m.content_hash,
      s: m.summary,
      full: m.full_text ?? '',
      d: m.key_dialogue ?? '',
      k: m.kind,
      st: m.story_time,
      sd: m.story_day,
      loc: m.location ?? '',
      src: m.source_type,
      srcd: m.source_detail,
      c: m.concepts,
      hks: m.open_hooks,
      fo: m.focal_entity_ids,
      pp: m.propagation_path,
      p: m.pinned,
      l: m.locked,
      v: m.visibility ?? 'public',
      o: m.owner_ids,
      inv: m.invalidated_rev_ids ?? [],
    }));
  return contentDigest(sorted);
}

/** 确定性本地状态指纹（不含时间戳）：用于检测原地编辑冲突与跳过零改动推送 */
function computeSyncDigest(
  chat: ChatMeta,
  headRev: Revision | null,
  memoriesHash: string,
  ancestors: number | string[],
  sceneIds: readonly string[],
  ledgerHash?: string,
): string {
  const avatarEntries = Object.entries(chat.entity_avatars ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const avatarHash = hashText(JSON.stringify(avatarEntries));
  // 旧设备没有的默认开关不参与比对，保留其余字段的原始顺序。
  const sw: Partial<ChatMeta['switches']> = { ...chat.switches };
  if (sw.backstage_enabled !== false) delete sw.backstage_enabled;
  if (!sw.director_enabled && !ledgerHash) delete sw.director_enabled;
  const digest = contentDigest({
    head: chat.head_rev_id,
    title: chat.title,
    baseline: chat.world_baseline,
    comm: chat.comm_speed ?? null,
    boot: chat.bootstrapped_at ?? null,
    clear: chat.cleared_after_floor ?? null,
    sw,
    av: avatarHash,
    headHash: headRev ? contentDigest(headRev) : null,
    memHash: memoriesHash,
    anc: ancestors,
    scenes: [...sceneIds].sort(),
    ledgerHash,
  });
  if (Array.isArray(ancestors)) return 'tree:' + digest;
  return memoriesHash.startsWith(FULL_DIGEST_PREFIX) ? FULL_DIGEST_PREFIX + digest : digest;
}

/** 按头至根的固定顺序比较整条分支，旁支手改不影响本次同步。 */
function branchHashes(revs: Revision[], ids: Set<string>) {
  const rows = new Map(revs.map(r => [r.rev_id, r]));
  return [...ids].map(id => contentDigest(rows.get(id)));
}

/** 写后核验也可能早于另一台设备的迟到写入。下次拉取必须是本机上次提交的后继。 */
async function descendsFrom(io: SyncTransport, manifest: SyncManifest, base?: string) {
  if (!base?.startsWith('v_') || base === manifest.etag) return true;
  const seen = new Set<string>();
  let parent = manifest.parent_etag;
  while (parent && !seen.has(parent)) {
    if (parent === base) return true;
    if (!/^v_[a-z0-9_]+$/.test(parent)) return false;
    seen.add(parent);
    const raw = await io.readJson<unknown>(`${safeChatDir(manifest.chat_id)}/${parent}/commit.json`);
    const result = SyncManifestSchema.safeParse(raw);
    if (!result.success || result.data.chat_id !== manifest.chat_id || result.data.etag !== parent) return false;
    parent = result.data.parent_etag;
  }
  return false;
}
function branchLedgers(rows: DirectorLedgerRecord[] = [], ids: Set<string>) {
  const byRev = new Map(rows.map(row => [row.rev_id, row]));
  const ledgers = [...ids].flatMap(id => byRev.get(id) ?? []);
  return { ledgers, ledgerHash: ledgers.length ? contentDigest(ledgers) : undefined };
}

function currentBranch(bundle: ChatBackup) {
  const { chat, revisions } = bundle;
  const head = revisions.find((r) => r.rev_id === chat.head_rev_id) ?? null;
  const ids = completeBranchIds(revisions, chat.head_rev_id);
  if (!ids) return null;
  const branchRows = bundle.memories.filter(m => ids.has(m.created_rev_id));
  const { memories, memoriesHash } = memoryPart(branchRows.map(m => ({
    ...m, invalidated_rev_ids: m.invalidated_rev_ids.filter(id => ids.has(id)),
  })));
  const scenes = bundle.scenes.filter((s) => ids.has(s.rev_id));
  const sceneIds = scenes.map((s) => s.scene_id);
  const hashes = branchHashes(revisions, ids);
  const { ledgers, ledgerHash } = branchLedgers(bundle.director_ledgers, ids);
  const digest = (meta = chat) => computeSyncDigest(meta, head, memoriesHash, hashes, sceneIds, ledgerHash);
  const matches = (synced: string) => {
    if (synced.startsWith('tree:')) return digest() === synced;
    const hash = synced.startsWith(FULL_DIGEST_PREFIX) ? memoryPart(branchRows).memoriesHash : untaggedMemoryHash(branchRows);
    return computeSyncDigest(chat, head, hash, ids.size, sceneIds, ledgerHash) === synced;
  };
  return { ids, memories, scenes, memoriesHash, ledgers, ledgerHash, digest, matches };
}

function checkPart(path: string, expected: string | undefined, actual: string) {
  if (expected !== undefined && expected !== actual) {
    throw new Error(`远端分片与同步清单不一致：${path}。请在原设备重新推送后再拉取。`);
  }
}

export async function syncChatPull(
  repo: WorldRepository,
  transport: SyncTransport,
  chatId: string,
  opts?: { force?: boolean },
): Promise<SyncResult> {
  const local = await repo.exportChatBundle(chatId);
  const expectedLocal = syncStamp(local);
  const dir = safeChatDir(chatId);
  const manifest = await readManifest(transport, chatId);
  if (!manifest) return { status: 'noop' };

  const chat = local ? { ...local.chat } : createDefaultChatMeta(chatId);
  const branch = !opts?.force && local ? currentBranch(local) : null;
  const synced = chat.sync_cursor.synced_digest;
  const untracked = !opts?.force && !synced && !!local &&
    Boolean(chat.head_rev_id || local.revisions.length || local.memories.length || local.scenes.length);
  const verifyRows = branch && (untracked || (synced && !synced.startsWith('tree:') && !synced.startsWith(FULL_DIGEST_PREFIX)));
  const conflict: SyncResult = {
    status: 'conflict', local_head: chat.head_rev_id, remote_head: manifest.head_rev_id,
  };
  if (!opts?.force && (chat.sync_cursor.reset_pending || (local && !branch))) return conflict;

  if (branch && synced && !branch.matches(synced)) return conflict;
  if (!opts?.force && !await descendsFrom(transport, manifest, chat.sync_cursor.remote_manifest_etag)) return conflict;
  if (!opts?.force && !verifyRows && chat.sync_cursor.remote_manifest_etag === manifest.etag &&
      chat.head_rev_id === manifest.head_rev_id) return { status: 'noop' };

  // 1. 严格拉取远端数据分片（任一缺失/损坏立刻抛错，绝不半写入或静默置空）
  let count = 0;
  let remoteMeta: Partial<ChatMeta> | null = null;
  if (manifest.files.chat_meta) {
    const raw = await transport.readJson<unknown>(
      `${dir}/${assertSafeRelPath(manifest.files.chat_meta)}`,
    );
    if (raw === null) {
      throw new Error(`远端聊天元信息分片缺失: ${manifest.files.chat_meta}`);
    }
    checkPart(manifest.files.chat_meta, manifest.files.chat_meta_hash, contentDigest(raw));
    remoteMeta = RemoteChatMetaSchema.parse(raw);
    // v1 没有账本分片。先看原始开关是否存在，避免把解析时补的默认值当成远端主动关闭。
    if (manifest.schema_ver === 1 && remoteMeta.switches &&
        (raw as Partial<ChatMeta>).switches?.director_enabled === undefined) {
      remoteMeta.switches.director_enabled = chat.switches.director_enabled;
    }
    if (remoteMeta.head_rev_id !== undefined && remoteMeta.head_rev_id !== manifest.head_rev_id) {
      throw new Error('远端聊天进度与同步清单不一致');
    }
    count++;
  }

  let remoteRevs: Revision[] = [];
  let headRev: Revision | null = null;
  const localRevs = new Map(local?.revisions.map((r) => [r.rev_id, r]));

  if (Array.isArray(manifest.files.rev_files)) {
    // 版本目录由清单指定，仅用末尾文件名匹配本地修订版。
    const fetchedRevs: Revision[] = [];
    const existingLocalRevs: Revision[] = [];
    for (const rel of manifest.files.rev_files) {
      const safeRel = assertSafeRelPath(rel);
      const revIdMatch = safeRel.match(/([^/]+)\.json$/)?.[1];
      const expectedHash = revIdMatch ? manifest.files.rev_hashes?.[revIdMatch] : undefined;
      if (revIdMatch && expectedHash) {
        const localRev = localRevs.get(revIdMatch);
        if (localRev && contentDigest(localRev) === expectedHash) {
          existingLocalRevs.push(localRev);
          if (revIdMatch === manifest.head_rev_id) headRev = localRev;
          continue;
        }
      }
      const rawRev = await transport.readJson<unknown>(`${dir}/${safeRel}`);
      if (!rawRev) {
        throw new Error(`远端修订分片缺失或损坏: ${safeRel}`);
      }
      checkPart(safeRel, expectedHash, contentDigest(rawRev));
      const parsed = normalizeRevision(RevisionSchema.parse(rawRev));
      if (parsed.rev_id !== revIdMatch) throw new Error('远端版本编号与清单不一致');
      if (parsed.chat_id !== chatId) {
        throw new Error(`远端修订 ${parsed.rev_id} 不属于当前聊天`);
      }
      fetchedRevs.push(parsed);
      if (parsed.rev_id === manifest.head_rev_id) headRev = parsed;
      count++;
    }
    remoteRevs = [...existingLocalRevs, ...fetchedRevs];
    if (manifest.head_rev_id !== null && !headRev) {
      throw new Error(`远端头快照缺失或损坏: ${manifest.head_rev_id}`);
    }
  } else {
    // 兼容旧版打包格式（revisions_<etag>.json + head-snapshot_<etag>.json）
    if (manifest.files.revisions) {
      const rawRevs = await transport.readJson<unknown>(
        `${dir}/${assertSafeRelPath(manifest.files.revisions)}`,
      );
      if (rawRevs === null || !Array.isArray(rawRevs)) {
        if (manifest.head_rev_id !== null) {
          throw new Error(`远端修订分片缺失或损坏: ${manifest.files.revisions}`);
        }
      } else {
        remoteRevs = z.array(RevisionSchema).parse(rawRevs).map(normalizeRevision);
        if (remoteRevs.some((r) => r.chat_id !== chatId)) {
          throw new Error('远端修订分片包含不属于当前聊天的记录');
        }
        count++;
      }
    }
    if (manifest.files.head_snapshot) {
      const rawHeadRev = await transport.readJson<unknown>(
        `${dir}/${assertSafeRelPath(manifest.files.head_snapshot)}`,
      );
      headRev = rawHeadRev ? normalizeRevision(RevisionSchema.parse(rawHeadRev)) : null;
      if (headRev) {
        if (headRev.chat_id !== chatId) {
          throw new Error('远端头快照不属于当前聊天');
        }
        count++;
      } else if (manifest.head_rev_id !== null) {
        throw new Error(`远端头快照缺失或损坏: ${manifest.files.head_snapshot}`);
      }
    } else if (manifest.head_rev_id !== null) {
      throw new Error('远端清单缺少头快照路径');
    }
  }

  if ((headRev?.rev_id ?? null) !== manifest.head_rev_id) throw new Error('远端头快照与清单版本不一致');
  // 记忆分片强校验：404 返回 null 或非数组立刻抛错，严禁静默当空数组删光本地记忆
  const rawMemories = await transport.readJson<unknown>(
    `${dir}/${assertSafeRelPath(manifest.files.memories)}`,
  );
  if (!Array.isArray(rawMemories)) {
    throw new Error(`远端记忆分片缺失或损坏: ${manifest.files.memories}`);
  }
  const { memories, memoriesHash } = memoryPart(rawMemories, manifest.files);
  if (memories.some((m) => m.chat_id !== chatId)) {
    throw new Error('远端记忆分片包含不属于当前聊天的记录');
  }
  if (verifyRows) {
    const incoming = new Map(memories.map((m) => [m.memory_id, m]));
    if (branch.memories.some((m) => JSON.stringify(m) !== JSON.stringify(incoming.get(m.memory_id)))) {
      return conflict;
    }
  }
  count++;

  // 只有明确发布且分片确实为空的清单才能执行清空。
  if (manifest.cleared && (
    manifest.head_rev_id !== null || remoteMeta?.head_rev_id !== null || !manifest.files.chat_meta_hash ||
    manifest.files.rev_files?.length !== 0 || manifest.files.head_snapshot || manifest.files.revisions ||
    !manifest.files.memories_hash || memories.length || manifest.files.scenes.length
  )) throw new Error('远端清空标记与同步清单不一致');

  const allRemoteRevs = headRev
    ? [...remoteRevs.filter((r) => r.rev_id !== headRev!.rev_id), headRev]
    : remoteRevs;
  const remoteHead = manifest.head_rev_id;
  const remoteTree = revisionTreeIds(allRemoteRevs, remoteHead);
  if (!remoteTree) throw new Error('远端头版本或祖先链不完整');
  const remoteAncestors = remoteTree.ancestors;
  let directorLedgers: DirectorLedgerRecord[] = [];
  const ledgerFile = manifest.files.director_ledgers;
  if (ledgerFile) {
    const raw = await transport.readJson<unknown>(`${dir}/${assertSafeRelPath(ledgerFile)}`);
    if (raw === null) throw new Error(`远端导演账本分片缺失: ${ledgerFile}`);
    checkPart(ledgerFile, manifest.files.director_ledgers_hash, contentDigest(raw));
    directorLedgers = z.array(DirectorLedgerRecordSchema).nonempty().parse(raw);
    if (!validDirectorLedgers(directorLedgers, chatId, remoteAncestors, allRemoteRevs)) {
      throw new Error('远端导演账本聊天、分支版本或伏笔记录不符');
    }
    count++;
  }
  const incomingLedgers = new Map(directorLedgers.map(row => [row.rev_id, row]));
  const deleteDirectorRevIds: string[] = [];
  const retained: DirectorLedgerRecord[] = [];
  for (const row of local?.director_ledgers ?? []) {
    if (!remoteAncestors.has(row.rev_id)) {
      retained.push(row);
      continue;
    }
    // 上次同步指纹只覆盖本地当前分支。远端切入本地旁支时，不能用主分支的指纹授权覆盖旁支。
    const incoming = incomingLedgers.get(row.rev_id);
    if (!opts?.force && (untracked || !branch?.ids.has(row.rev_id)) &&
        JSON.stringify(row) !== JSON.stringify(incoming)) return conflict;
    if (!incoming) deleteDirectorRevIds.push(row.rev_id);
  }
  if (retained.length && !manifest.cleared) {
    const merged = new Map(localRevs);
    for (const rev of allRemoteRevs) merged.set(rev.rev_id, rev);
    const revisions = [...merged.values()];
    const ids = completeBranchIds(revisions, remoteHead, retained.map(row => row.rev_id));
    if (!ids || !validDirectorLedgers([...directorLedgers, ...retained], chatId, ids, revisions)) return conflict;
  }
  const localClean = Boolean(branch && synced && !verifyRows);
  if (!opts?.force && chat.head_rev_id && (
    remoteHead === null ? !manifest.cleared || !localClean :
      !localClean && chat.head_rev_id !== remoteHead && !remoteAncestors.has(chat.head_rev_id)
  )) return conflict;

  // 3. 仅增量拉取本地尚不存在的幕后纪要文件
  const localScenes = new Map(local?.scenes.map(s => [s.scene_id, s]));
  const fetchedScenes: SceneRecord[] = [];
  const remoteScenes: SceneRecord[] = [];
  for (const scFile of manifest.files.scenes) {
    const safeSc = assertSafeRelPath(scFile);
    const matchId = safeSc.match(/([^/]+)\.json$/)?.[1];
    const cached = matchId && localScenes.get(matchId);
    if (!opts?.force && cached) {
      remoteScenes.push(cached);
      continue;
    }
    const rawSc = await transport.readJson<unknown>(`${dir}/${safeSc}`);
    if (!rawSc) {
      throw new Error(`远端纪要分片缺失或损坏: ${safeSc}`);
    }
    const parsedSc = SceneRecordSchema.parse(rawSc);
    if (parsedSc.chat_id !== chatId) {
      throw new Error(`远端场景 ${parsedSc.scene_id} 不属于当前聊天`);
    }
    remoteScenes.push(parsedSc);
    fetchedScenes.push(parsedSc);
    count++;
  }

  const error = recordIntegrityError(remoteTree.all, memories, remoteScenes);
  if (error) throw new Error('远端' + error);

  // 4. 计算被远端删除的祖先链记忆（防止设备 A 删除的记忆在设备 B 反向复活）
  const remoteMemIds = new Set(memories.map((m) => m.memory_id));
  const deleteMemoryIds = (local?.memories ?? [])
    .filter((m) => m.created_rev_id && remoteAncestors.has(m.created_rev_id))
    .filter((m) => !remoteMemIds.has(m.memory_id))
    .map((m) => m.memory_id);

  // 无同步基线的导入存档不能仅凭同名版本认定已同步。
  if (untracked) {
    const revisionText = (r: Revision) => JSON.stringify(RevisionSchema.parse(r));
    if (manifest.cleared || deleteMemoryIds.length || allRemoteRevs.some(r => {
      const prev = localRevs.get(r.rev_id);
      return prev && revisionText(prev) !== revisionText(r);
    })) return conflict;
  }

  // 5. 全部校验完成后单事务原子落盘
  if (remoteMeta) {
    if (typeof remoteMeta.title === 'string' && remoteMeta.title.trim()) {
      chat.title = remoteMeta.title;
    }
    if (typeof remoteMeta.world_baseline === 'string') {
      chat.world_baseline = remoteMeta.world_baseline;
    }
    if (remoteMeta.comm_speed) chat.comm_speed = remoteMeta.comm_speed;
    else if (manifest.cleared) delete chat.comm_speed;
    if (remoteMeta.bootstrapped_at !== undefined) {
      chat.bootstrapped_at = remoteMeta.bootstrapped_at;
    }
    if (remoteMeta.cleared_after_floor !== undefined) {
      chat.cleared_after_floor = remoteMeta.cleared_after_floor;
    }
    if (remoteMeta.entity_avatars && typeof remoteMeta.entity_avatars === 'object') {
      chat.entity_avatars = { ...remoteMeta.entity_avatars };
    }
    if (remoteMeta.switches && typeof remoteMeta.switches === 'object') {
      chat.switches = ChatSwitchesSchema.parse({
        ...chat.switches,
        ...remoteMeta.switches,
      });
    }
  }

  if (untracked && branch && branch.digest() !== branch.digest(chat)) return conflict;
  chat.head_rev_id = remoteHead;
  const syncedDigest = computeSyncDigest(
    chat,
    headRev,
    memoriesHash,
    branchHashes(allRemoteRevs, remoteAncestors),
    remoteScenes.map(s => s.scene_id),
    branchLedgers(directorLedgers, remoteAncestors).ledgerHash,
  );
  chat.sync_cursor = {
    remote_manifest_etag: manifest.etag,
    synced_digest: syncedDigest,
    last_synced_at: Date.now(),
  };
  chat.updated_at = Date.now();
  // 远端只含其祖先链，不能抹去本地其他 Swipe 的失效记录。
  const localRows = new Map(local?.memories.map(m => [m.memory_id, m]));
  for (const m of memories) {
    const other = localRows.get(m.memory_id)?.invalidated_rev_ids.filter(id => localRevs.has(id) && !remoteAncestors.has(id));
    m.invalidated_rev_ids = [...new Set([...m.invalidated_rev_ids.filter(id => remoteAncestors.has(id)), ...other ?? []])];
  }
  const committed = await repo.commitSyncPull({
    expectedLocal,
    cleared: manifest.cleared,
    chat,
    revisions: allRemoteRevs.filter(r => r.rev_id !== remoteHead),
    headRev,
    memories,
    deleteMemoryIds,
    directorLedgers,
    deleteDirectorRevIds,
    scenes: fetchedScenes,
  });
  if (!committed) {
    return { status: 'conflict', local_head: (await repo.getChat(chatId))?.head_rev_id ?? null, remote_head: remoteHead };
  }
  return {
    status: 'synced',
    direction: 'pull',
    head_rev_id: remoteHead,
    files_count: count,
  };
}

/** 每次发布只写入独立目录，复用未变分片，最后切换清单。 */
export async function syncChatPush(
  repo: WorldRepository,
  transport: SyncTransport,
  chatId: string,
  opts?: { force?: boolean },
): Promise<SyncResult> {
  const local = await repo.exportChatBundle(chatId);
  if (!local || (!local.chat.head_rev_id && !local.chat.sync_cursor.reset_pending)) return { status: 'noop' };
  const { chat } = local;
  const branch = currentBranch(local);
  if (!branch) throw new Error('本地当前版本缺失，已停止推送');
  const { ids, memories, scenes, memoriesHash, ledgers, ledgerHash } = branch;
  const digest = branch.digest();

  const dir = safeChatDir(chatId);
  const remoteManifest = await readManifest(transport, chatId);

  const conflict = (remote?: SyncManifest | null): SyncResult =>
    ({ status: 'conflict', local_head: chat.head_rev_id, remote_head: remote?.head_rev_id ?? null });
  if (!opts?.force && remoteManifest) {
    if (remoteManifest.etag !== chat.sync_cursor.remote_manifest_etag) return conflict(remoteManifest);
    if (!chat.sync_cursor.reset_pending && chat.sync_cursor.synced_digest === digest) return { status: 'noop' };
  }

  const previous = opts?.force ? undefined : remoteManifest?.files;
  const version = makeId('v');
  let filesCount = 0;
  const upload = async (name: string, data: unknown): Promise<string> => {
    const path = assertSafeRelPath(`${version}/${name}`);
    await transport.writeJson(`${dir}/${path}`, data);
    filesCount++;
    return path;
  };
  const byName = (paths: string[] = []) =>
    new Map(paths.map(path => [path.split('/').pop(), assertSafeRelPath(path)] as const));
  const oldRevs = byName(previous?.rev_files);
  const revFiles: string[] = [];
  const revHashes: Record<string, string> = {};
  let headPath: string | undefined;
  for (const rev of local.revisions) {
    if (!ids.has(rev.rev_id)) continue;
    const name = `${rev.rev_id}.json`;
    const hash = contentDigest(rev);
    const old = previous?.rev_hashes?.[rev.rev_id] === hash ? oldRevs.get(name) : undefined;
    const path = old ?? await upload(`revs/${name}`, rev);
    if (rev.rev_id === chat.head_rev_id) headPath = path;
    revFiles.push(path);
    revHashes[rev.rev_id] = hash;
  }

  const { sync_cursor: _ignoredCursor, ...chatMetaPayload } = chat;
  const metaHash = contentDigest(chatMetaPayload);
  const chatMetaFile = previous?.chat_meta_hash === metaHash && previous.chat_meta
    ? previous.chat_meta : await upload('chat-meta.json', chatMetaPayload);
  const memoriesFile = previous?.memories_hash === memoriesHash
    ? previous.memories : await upload('memories.json', memories);
  const ledgerFile = ledgerHash && (previous?.director_ledgers_hash === ledgerHash && previous.director_ledgers
    ? previous.director_ledgers : await upload('director_ledgers.json', ledgers));

  const oldScenes = byName(previous?.scenes);
  const scenePaths: string[] = [];
  for (const sc of scenes) {
    const name = `${sc.scene_id}.json`;
    scenePaths.push(oldScenes.get(name) ?? await upload(`scenes/${name}`, sc));
  }
  const nextManifest: SyncManifest = {
    chat_id: chatId,
    schema_ver: ledgerHash ? 2 : 1,
    head_rev_id: chat.head_rev_id,
    ...(!chat.head_rev_id && { cleared: true as const }),
    etag: version, parent_etag: remoteManifest?.etag ?? null,
    updated_at: Date.now(),
    files: {
      chat_meta: chatMetaFile,
      chat_meta_hash: metaHash,
      head_snapshot: headPath,
      rev_files: revFiles,
      rev_hashes: revHashes,
      memories: memoriesFile,
      memories_hash: memoriesHash,
      ...(ledgerFile && { director_ledgers: ledgerFile, director_ledgers_hash: ledgerHash }),
      scenes: scenePaths,
    },
  };
  // 先保留独立提交，再发布唯一入口。写前、写后任一不一致，都不推进本机游标。
  await upload('commit.json', nextManifest);
  const latest = await readManifest(transport, chatId);
  if (JSON.stringify(latest) !== JSON.stringify(remoteManifest)) return conflict(latest);
  await transport.writeJson(`${dir}/manifest.json`, nextManifest);
  filesCount++;
  const published = await readManifest(transport, chatId);
  if (JSON.stringify(published) !== JSON.stringify(nextManifest)) return conflict(published);
  await repo.saveSyncCursor(chatId, {
    remote_manifest_etag: version,
    synced_digest: digest,
    last_synced_at: Date.now(),
  }, chat.head_rev_id);

  return { status: 'synced', direction: 'push', head_rev_id: chat.head_rev_id, files_count: filesCount };
}

/** 只检查清单，不拉取分片。 */
export async function checkRemoteSyncUpdate(
  repo: WorldRepository,
  transport: SyncTransport,
  chatId: string,
): Promise<{ hasUpdate: boolean; remoteHead: string | null; remoteUpdatedAt: number | null }> {
  const manifest = await readManifest(transport, chatId);
  if (!manifest) return { hasUpdate: false, remoteHead: null, remoteUpdatedAt: null };
  const chat = await repo.getChat(chatId);
  const sameEtag = Boolean(chat?.sync_cursor.remote_manifest_etag === manifest.etag);
  return {
    hasUpdate: !sameEtag,
    remoteHead: manifest.head_rev_id,
    remoteUpdatedAt: manifest.updated_at,
  };
}

function safeTemplatePath(charKey: string): string {
  const slug = charKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return `elsewhere_world/bootstrap_tpl/${slug}_${hashText(charKey)}.json`;
}

export type TemplateSyncResult =
  | { status: 'noop' }
  | { status: 'pushed' | 'pulled'; template: BootstrapTemplate };

/** 角色卡冷启动初档双向同步（按固定文件名覆写，以较新 created_at 为准，零冲突、零垃圾堆积）。 */
export async function syncBootstrapTemplate(
  repo: WorldRepository,
  transport: SyncTransport,
  charKey: string,
): Promise<TemplateSyncResult> {
  const key = charKey.trim();
  if (!key) return { status: 'noop' };
  const path = safeTemplatePath(key);
  const [local, rawRemote] = await Promise.all([
    repo.getBootstrapTemplate(key),
    transport.readJson<unknown>(path),
  ]);
  const remote = rawRemote === null ? null : BootstrapTemplateSchema.parse(rawRemote);
  if (remote && remote.char_key !== key) throw new Error('远端模板与角色卡不匹配');
  if (!local && !remote) return { status: 'noop' };
  if (local && !remote) { await transport.writeJson(path, local); return { status: 'pushed', template: local }; }
  if (!local && remote) { await repo.saveBootstrapTemplate(remote); return { status: 'pulled', template: remote }; }
  if (
    local!.created_at === remote!.created_at &&
    local!.source_hash === remote!.source_hash &&
    local!.world_baseline === remote!.world_baseline &&
    contentDigest(local!.snapshot) === contentDigest(remote!.snapshot)
  ) return { status: 'noop' };
  const remoteWins = remote!.created_at > local!.created_at ||
    (remote!.created_at === local!.created_at && !local!.source_hash && Boolean(remote!.source_hash));
  if (remoteWins) { await repo.saveBootstrapTemplate(remote!); return { status: 'pulled', template: remote! }; }
  await transport.writeJson(path, local!);
  return { status: 'pushed', template: local! };
}

export type { AutoSyncController, AutoSyncUiState } from './auto-sync';
export const createAutoSyncController = autoSync.bind(null, {
  syncChatPush, syncChatPull, checkRemoteSyncUpdate, syncBootstrapTemplate,
});
