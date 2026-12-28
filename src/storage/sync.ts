import {
  collectAncestorRevIds,
  normalizeMemoryRecord,
  normalizeRevision,
  type WorldRepository,
} from '@/storage/repository';
import {
  ChatMetaSchema,
  ChatSwitchesSchema,
  MemoryRecordSchema,
  RevisionSchema,
  SceneRecordSchema,
  SyncManifestSchema,
  createDefaultChatMeta,
  hashText,
  type ChatMeta,
  type MemoryRecord,
  type Revision,
  type SceneRecord,
  type SyncManifest,
} from '@/storage/schema';
import { z } from 'zod';

export type { SyncManifest };

const RemoteChatMetaSchema = ChatMetaSchema.partial();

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

function hashRevisionContent(rev: Revision): string {
  const s = JSON.stringify(rev);
  return `${hashText(s)}_${s.length}`;
}

function hashMemoriesContent(memories: readonly MemoryRecord[]): string {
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
  const raw = JSON.stringify(sorted);
  return `${hashText(raw)}_${raw.length}`;
}

/** 确定性本地状态指纹（不含时间戳）：用于检测原地编辑冲突与跳过零改动推送 */
function computeSyncDigest(
  chat: Pick<
    ChatMeta,
    | 'head_rev_id'
    | 'title'
    | 'world_baseline'
    | 'comm_speed'
    | 'bootstrapped_at'
    | 'cleared_after_floor'
    | 'switches'
    | 'entity_avatars'
  >,
  headRev: Revision | null,
  memoriesHash: string,
  ancestorCount: number,
  sceneIds: readonly string[],
): string {
  const avatarEntries = Object.entries(chat.entity_avatars ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const avatarHash = hashText(JSON.stringify(avatarEntries));
  const payload = JSON.stringify({
    head: chat.head_rev_id,
    title: chat.title,
    baseline: chat.world_baseline,
    comm: chat.comm_speed ?? null,
    boot: chat.bootstrapped_at ?? null,
    clear: chat.cleared_after_floor ?? null,
    sw: chat.switches,
    av: avatarHash,
    headHash: headRev ? hashRevisionContent(headRev) : null,
    memHash: memoriesHash,
    anc: ancestorCount,
    scenes: [...sceneIds].sort(),
  });
  return `${hashText(payload)}_${payload.length}`;
}

async function computeCurrentLocalDigest(
  repo: WorldRepository,
  chat: ChatMeta,
): Promise<string | null> {
  if (!chat.head_rev_id) return null;
  const headers = await repo.listRevisionHeaders(chat.chat_id);
  const ancestors = collectAncestorRevIds(headers, chat.head_rev_id);
  const [headRev, mems, scenes] = await Promise.all([
    repo.getRevision(chat.head_rev_id),
    repo.listMemories(chat.chat_id, { revIds: ancestors }),
    repo.listScenes(chat.chat_id, undefined, undefined, ancestors),
  ]);
  return computeSyncDigest(
    chat,
    headRev,
    hashMemoriesContent(mems),
    ancestors.size,
    scenes.map((s) => s.scene_id),
  );
}

/**
 * 增量拉取远端数据到本地 IndexedDB：
 * - 严格校验所有必需分片（memories / revisions 缺失立刻抛错，绝不静默清空本地记忆）
 * - 支持新版按 rev_id 增量拉取（本地已有且哈希一致的旧楼层跳过下载）并平滑兼容旧版远端包
 * - 校验本地是否存在未推送的新楼层或原地编辑（synced_digest 漂移），防静默覆盖
 * - 全部校验完成后单事务原子落盘
 */
export async function syncChatPull(
  repo: WorldRepository,
  transport: SyncTransport,
  chatId: string,
  opts?: { force?: boolean },
): Promise<SyncResult> {
  const dir = safeChatDir(chatId);
  const rawManifest = await transport.readJson<unknown>(`${dir}/manifest.json`);
  if (!rawManifest) return { status: 'noop' };
  const manifest = SyncManifestSchema.parse(rawManifest);
  if (manifest.chat_id !== chatId) {
    throw new Error(`同步清单 chat_id 不匹配：期望 ${chatId}，实际 ${manifest.chat_id}`);
  }
  if (manifest.schema_ver !== 1) {
    throw new Error(`不支持的远端同步协议版本: v${manifest.schema_ver}`);
  }

  const chat = (await repo.getChat(chatId)) ?? createDefaultChatMeta(chatId);
  const localDigest = await computeCurrentLocalDigest(repo, chat);
  const localHasUnpushedEdits = Boolean(
    chat.sync_cursor.synced_digest &&
      localDigest &&
      localDigest !== chat.sync_cursor.synced_digest,
  );

  if (
    !opts?.force &&
    !localHasUnpushedEdits &&
    chat.sync_cursor.remote_manifest_etag === manifest.etag &&
    chat.head_rev_id === manifest.head_rev_id
  ) {
    return { status: 'noop' };
  }

  // 若本设备在上次同步后有未推送的原地修改（改人物/改记忆/改开关/新楼层），提前拦截防吞改动
  if (!opts?.force && localHasUnpushedEdits) {
    return {
      status: 'conflict',
      local_head: chat.head_rev_id,
      remote_head: manifest.head_rev_id,
    };
  }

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
    if (typeof raw === 'object') {
      remoteMeta = RemoteChatMetaSchema.parse(raw);
      count++;
    }
  }

  let remoteRevs: Revision[] = [];
  let headRev: Revision | null = null;
  const localHeaders = await repo.listRevisionHeaders(chatId);
  const localHeaderIds = new Set(localHeaders.map((h) => h.rev_id));

  if (Array.isArray(manifest.files.rev_files)) {
    // 新版真增量格式：每个修订版单独存于 revs/<rev_id>.json，仅下载本地缺失或哈希变更的修订版
    const fetchedRevs: Revision[] = [];
    const existingLocalRevs: Revision[] = [];
    for (const rel of manifest.files.rev_files) {
      const safeRel = assertSafeRelPath(rel);
      const revIdMatch = safeRel.match(/([^/]+)\.json$/)?.[1];
      const expectedHash = revIdMatch ? manifest.files.rev_hashes?.[revIdMatch] : undefined;
      if (revIdMatch && localHeaderIds.has(revIdMatch) && expectedHash) {
        const localRev = await repo.getRevision(revIdMatch);
        if (localRev && hashRevisionContent(localRev) === expectedHash) {
          existingLocalRevs.push(localRev);
          if (revIdMatch === manifest.head_rev_id) headRev = localRev;
          continue;
        }
      }
      const rawRev = await transport.readJson<unknown>(`${dir}/${safeRel}`);
      if (!rawRev) {
        throw new Error(`远端修订分片缺失或损坏: ${safeRel}`);
      }
      const parsed = normalizeRevision(RevisionSchema.parse(rawRev));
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

  // 记忆分片强校验：404 返回 null 或非数组立刻抛错，严禁静默当空数组删光本地记忆
  const rawMemories = await transport.readJson<unknown>(
    `${dir}/${assertSafeRelPath(manifest.files.memories)}`,
  );
  if (!Array.isArray(rawMemories)) {
    throw new Error(`远端记忆分片缺失或损坏: ${manifest.files.memories}`);
  }
  const memories: MemoryRecord[] = z
    .array(MemoryRecordSchema)
    .parse(rawMemories)
    .map(normalizeMemoryRecord);
  if (memories.some((m) => m.chat_id !== chatId)) {
    throw new Error('远端记忆分片包含不属于当前聊天的记录');
  }
  count++;

  // 2. 分支冲突检测（含远端重置为 null 的情形，绝不放行静默覆盖）
  const allRemoteRevs = headRev
    ? [...remoteRevs.filter((r) => r.rev_id !== headRev!.rev_id), headRev]
    : remoteRevs;
  const remoteHead = manifest.head_rev_id ?? headRev?.rev_id ?? null;
  const remoteAncestors = collectAncestorRevIds(allRemoteRevs, remoteHead);
  if (!opts?.force && chat.head_rev_id) {
    const diverged =
      remoteHead === null ||
      (chat.head_rev_id !== remoteHead && !remoteAncestors.has(chat.head_rev_id));
    if (diverged) {
      return {
        status: 'conflict',
        local_head: chat.head_rev_id,
        remote_head: remoteHead,
      };
    }
  }

  // 3. 仅增量拉取本地尚不存在的幕后纪要文件
  const localScenes = await repo.listScenes(chatId);
  const localSceneIds = new Set(localScenes.map((s) => s.scene_id));
  const fetchedScenes: SceneRecord[] = [];
  const remoteSceneIds: string[] = [];
  for (const scFile of manifest.files.scenes) {
    const safeSc = assertSafeRelPath(scFile);
    const matchId = safeSc.match(/([^/]+)\.json$/)?.[1];
    if (matchId) remoteSceneIds.push(matchId);
    if (matchId && localSceneIds.has(matchId)) continue;
    const rawSc = await transport.readJson<unknown>(`${dir}/${safeSc}`);
    if (!rawSc) {
      throw new Error(`远端纪要分片缺失或损坏: ${safeSc}`);
    }
    const parsedSc = SceneRecordSchema.parse(rawSc);
    if (parsedSc.chat_id !== chatId) {
      throw new Error(`远端场景 ${parsedSc.scene_id} 不属于当前聊天`);
    }
    fetchedScenes.push(parsedSc);
    count++;
  }

  // 4. 计算被远端删除的祖先链记忆（防止设备 A 删除的记忆在设备 B 反向复活）
  const remoteMemIds = new Set(memories.map((m) => m.memory_id));
  const localBranchMems = await repo.listMemories(chatId, { revIds: remoteAncestors });
  const deleteMemoryIds = localBranchMems
    .filter((m) => !remoteMemIds.has(m.memory_id))
    .map((m) => m.memory_id);

  // 5. 全部校验完成后单事务原子落盘
  if (remoteMeta) {
    if (typeof remoteMeta.title === 'string' && remoteMeta.title.trim()) {
      chat.title = remoteMeta.title;
    }
    if (typeof remoteMeta.world_baseline === 'string') {
      chat.world_baseline = remoteMeta.world_baseline;
    }
    if (remoteMeta.comm_speed) chat.comm_speed = remoteMeta.comm_speed;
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

  chat.head_rev_id = remoteHead;
  const mergedSceneIds = [...new Set([...remoteSceneIds])];
  const syncedDigest = computeSyncDigest(
    chat,
    headRev,
    hashMemoriesContent(memories),
    remoteAncestors.size,
    mergedSceneIds,
  );
  chat.sync_cursor = {
    remote_manifest_etag: manifest.etag,
    synced_digest: syncedDigest,
    last_synced_at: Date.now(),
  };
  chat.updated_at = Date.now();
  await repo.commitSyncPull({
    chat,
    revisions: remoteRevs,
    headRev,
    memories,
    deleteMemoryIds,
    scenes: fetchedScenes,
  });
  return {
    status: 'synced',
    direction: 'pull',
    head_rev_id: remoteHead,
    files_count: count,
  };
}

/**
 * 真增量推送本地数据到远端：
 * - 先检查远端 manifest 是否发生离线分叉或未拉取变更（不静默覆盖）
 * - 本地零改动直接返回 noop，不产生多余网络上传
 * - 每个修订版单独写入 revs/<rev_id>.json，只上传新增或哈希变更的楼层（彻底告别重复上传与 413）
 * - chat-meta.json / memories.json / manifest.json 固定名覆写，绝不在服务器永久堆垃圾文件
 */
export async function syncChatPush(
  repo: WorldRepository,
  transport: SyncTransport,
  chatId: string,
  opts?: { force?: boolean },
): Promise<SyncResult> {
  const chat = await repo.getChat(chatId);
  if (!chat?.head_rev_id) return { status: 'noop' };

  const dir = safeChatDir(chatId);
  const rawRemote = await transport.readJson<unknown>(`${dir}/manifest.json`);
  const remoteManifest = rawRemote ? SyncManifestSchema.parse(rawRemote) : null;
  if (remoteManifest && remoteManifest.chat_id !== chatId) {
    throw new Error(`远端同步清单 chat_id 不匹配：期望 ${chatId}，实际 ${remoteManifest.chat_id}`);
  }

  if (
    !opts?.force &&
    remoteManifest &&
    remoteManifest.etag !== chat.sync_cursor.remote_manifest_etag
  ) {
    return {
      status: 'conflict',
      local_head: chat.head_rev_id,
      remote_head: remoteManifest.head_rev_id,
    };
  }

  const headers = await repo.listRevisionHeaders(chatId);
  const localAncestors = collectAncestorRevIds(headers, chat.head_rev_id);
  const headRev = await repo.getRevision(chat.head_rev_id);
  if (!headRev) return { status: 'noop' };

  const [memories, scenes] = await Promise.all([
    repo.listMemories(chatId, { revIds: localAncestors }),
    repo.listScenes(chatId, undefined, undefined, localAncestors),
  ]);
  const memoriesHash = hashMemoriesContent(memories);
  const sceneIds = scenes.map((s) => s.scene_id);
  const etag = computeSyncDigest(chat, headRev, memoriesHash, localAncestors.size, sceneIds);

  if (
    !opts?.force &&
    remoteManifest &&
    remoteManifest.etag === etag &&
    chat.sync_cursor.synced_digest === etag
  ) {
    return { status: 'noop' };
  }

  const remoteRevFileSet = new Set(remoteManifest?.files.rev_files ?? []);
  const remoteRevHashes = remoteManifest?.files.rev_hashes ?? {};
  const remoteSceneSet = new Set(remoteManifest?.files.scenes ?? []);

  let filesCount = 0;

  // 1. 仅上传远端缺失或内容哈希发生变化的修订版（旧楼层永不重复上传，head 不再传两遍）
  const revFiles: string[] = [];
  const revHashes: Record<string, string> = {};
  const orderedAncestorHeaders = headers.filter((h) => localAncestors.has(h.rev_id));
  for (const h of orderedAncestorHeaders) {
    const rev = h.rev_id === headRev.rev_id ? headRev : await repo.getRevision(h.rev_id);
    if (!rev) continue;
    const rel = `revs/${rev.rev_id}.json`;
    const revHash = hashRevisionContent(rev);
    revFiles.push(rel);
    revHashes[rev.rev_id] = revHash;
    if (!remoteRevFileSet.has(rel) || remoteRevHashes[rev.rev_id] !== revHash) {
      await transport.writeJson(`${dir}/${rel}`, rev);
      filesCount++;
    }
  }

  // 2. 固定名覆写 chat-meta.json（含聊天级单份头像，零死文件堆积）
  const chatMetaFile = 'chat-meta.json';
  const { sync_cursor: _ignoredCursor, ...chatMetaPayload } = chat;
  void _ignoredCursor;
  await transport.writeJson(`${dir}/${chatMetaFile}`, chatMetaPayload);
  filesCount++;

  // 3. 固定名覆写 memories.json（哈希未变则跳过上传）
  const memoriesFile = 'memories.json';
  if (
    remoteManifest?.files.memories !== memoriesFile ||
    remoteManifest?.files.memories_hash !== memoriesHash
  ) {
    await transport.writeJson(`${dir}/${memoriesFile}`, memories);
    filesCount++;
  }

  // 4. 仅增量上传远端尚不存在的幕后纪要
  const scenePaths: string[] = [];
  for (const sc of scenes) {
    const rel = `scenes/${sc.scene_id}.json`;
    scenePaths.push(rel);
    if (!remoteSceneSet.has(rel)) {
      await transport.writeJson(`${dir}/${rel}`, sc);
      filesCount++;
    }
  }

  // 5. 最后原子覆写 manifest.json
  const nextManifest: SyncManifest = {
    chat_id: chatId,
    schema_ver: 1,
    head_rev_id: headRev.rev_id,
    etag,
    updated_at: Date.now(),
    files: {
      chat_meta: chatMetaFile,
      head_snapshot: `revs/${headRev.rev_id}.json`,
      rev_files: revFiles,
      rev_hashes: revHashes,
      memories: memoriesFile,
      memories_hash: memoriesHash,
      scenes: scenePaths,
    },
  };
  await transport.writeJson(`${dir}/manifest.json`, nextManifest);
  filesCount++;

  chat.sync_cursor = {
    remote_manifest_etag: etag,
    synced_digest: etag,
    last_synced_at: Date.now(),
  };
  chat.updated_at = Date.now();
  await repo.saveChat(chat);

  return {
    status: 'synced',
    direction: 'push',
    head_rev_id: headRev.rev_id,
    files_count: filesCount,
  };
}

/**
 * 轻量只读检查远端是否存在尚未拉取的更新（仅拉 1 个 manifest.json，绝不改动本地数据）。
 */
export async function checkRemoteSyncUpdate(
  repo: WorldRepository,
  transport: SyncTransport,
  chatId: string,
): Promise<{ hasUpdate: boolean; remoteHead: string | null; remoteUpdatedAt: number | null }> {
  const dir = safeChatDir(chatId);
  const rawManifest = await transport.readJson<unknown>(`${dir}/manifest.json`);
  if (!rawManifest) {
    return { hasUpdate: false, remoteHead: null, remoteUpdatedAt: null };
  }
  const manifest = SyncManifestSchema.parse(rawManifest);
  if (manifest.chat_id !== chatId || manifest.schema_ver !== 1) {
    return { hasUpdate: false, remoteHead: null, remoteUpdatedAt: null };
  }
  const chat = await repo.getChat(chatId);
  const sameEtag = Boolean(chat?.sync_cursor.remote_manifest_etag === manifest.etag);
  return {
    hasUpdate: !sameEtag,
    remoteHead: manifest.head_rev_id,
    remoteUpdatedAt: manifest.updated_at,
  };
}
