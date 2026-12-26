import {
  collectAncestorRevIds,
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

/**
 * 增量拉取远端数据到本地 IndexedDB：
 * - 先完整拉取并用 Zod 校验所有远端分片（不中途半写入）
 * - 校验本地是否存在未推送的领先/分叉提交，防静默覆盖（显式 force 才允许覆盖）
 * - 跳过本地已存在的场景文件避免冗余下载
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
  if (
    !opts?.force &&
    chat.sync_cursor.remote_manifest_etag === manifest.etag &&
    chat.head_rev_id === manifest.head_rev_id
  ) {
    return { status: 'noop' };
  }

  // 1. 先完整拉取远端数据分片，再校验与落盘（任一网络/解析失败绝不污染本地库）
  let count = 0;
  let remoteMeta: Partial<ChatMeta> | null = null;
  if (manifest.files.chat_meta) {
    const raw = await transport.readJson<unknown>(`${dir}/${assertSafeRelPath(manifest.files.chat_meta)}`);
    if (raw && typeof raw === 'object') {
      remoteMeta = RemoteChatMetaSchema.parse(raw);
      count++;
    }
  }

  let remoteRevs: Revision[] = [];
  if (manifest.files.revisions) {
    const rawRevs = await transport.readJson<unknown>(`${dir}/${assertSafeRelPath(manifest.files.revisions)}`);
    if (Array.isArray(rawRevs)) {
      remoteRevs = z.array(RevisionSchema).parse(rawRevs).map(normalizeRevision);
      if (remoteRevs.some((r) => r.chat_id !== chatId)) {
        throw new Error('远端修订分片包含不属于当前聊天的记录');
      }
      count++;
    }
  }

  const rawHeadRev = await transport.readJson<unknown>(
    `${dir}/${assertSafeRelPath(manifest.files.head_snapshot)}`,
  );
  const headRev = rawHeadRev ? normalizeRevision(RevisionSchema.parse(rawHeadRev)) : null;
  if (headRev) {
    if (headRev.chat_id !== chatId) {
      throw new Error('远端头快照不属于当前聊天');
    }
    count++;
  } else if (manifest.head_rev_id !== null) {
    throw new Error(`远端头快照缺失或损坏: ${manifest.files.head_snapshot}`);
  }

  const rawMemories = await transport.readJson<unknown>(
    `${dir}/${assertSafeRelPath(manifest.files.memories)}`,
  );
  const memories: MemoryRecord[] = Array.isArray(rawMemories)
    ? z.array(MemoryRecordSchema).parse(rawMemories)
    : [];
  if (memories.some((m) => m.chat_id !== chatId)) {
    throw new Error('远端记忆分片包含不属于当前聊天的记录');
  }
  if (memories.length > 0) count++;

  // 2. 冲突检测：若本地已有未同步的新提交且不在远端祖先链内，拦截冲突不静默覆写
  const allRemoteRevs = headRev
    ? [...remoteRevs.filter((r) => r.rev_id !== headRev.rev_id), headRev]
    : remoteRevs;
  const remoteHead = manifest.head_rev_id ?? headRev?.rev_id ?? null;
  const remoteAncestors = collectAncestorRevIds(allRemoteRevs, remoteHead);
  if (!opts?.force && chat.head_rev_id) {
    if (remoteHead && chat.head_rev_id !== remoteHead && !remoteAncestors.has(chat.head_rev_id)) {
      return {
        status: 'conflict',
        local_head: chat.head_rev_id,
        remote_head: remoteHead,
      };
    }
  }

  // 3. 仅增量拉取本地尚不存在的场景文件
  const localScenes = await repo.listScenes(chatId);
  const localSceneIds = new Set(localScenes.map((s) => s.scene_id));
  const fetchedScenes: SceneRecord[] = [];
  for (const scFile of manifest.files.scenes) {
    const safeSc = assertSafeRelPath(scFile);
    const matchId = safeSc.match(/([^/]+)\.json$/)?.[1];
    if (matchId && localSceneIds.has(matchId)) continue;
    const rawSc = await transport.readJson<unknown>(`${dir}/${safeSc}`);
    if (rawSc) {
      const parsedSc = SceneRecordSchema.parse(rawSc);
      if (parsedSc.chat_id !== chatId) {
        throw new Error(`远端场景 ${parsedSc.scene_id} 不属于当前聊天`);
      }
      fetchedScenes.push(parsedSc);
      count++;
    }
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
    if (remoteMeta.switches && typeof remoteMeta.switches === 'object') {
      chat.switches = ChatSwitchesSchema.parse({
        ...chat.switches,
        ...remoteMeta.switches,
      });
    }
  }

  chat.head_rev_id = remoteHead ?? chat.head_rev_id;
  chat.sync_cursor = { remote_manifest_etag: manifest.etag, last_synced_at: Date.now() };
  chat.updated_at = Date.now();
  await repo.commitSyncPull({
    chat,
    revisions: remoteRevs,
    headRev,
    memories,
    deleteMemoryIds,
    scenes: fetchedScenes,
  });
  return { status: 'synced', direction: 'pull', head_rev_id: manifest.head_rev_id, files_count: count };
}

/**
 * 增量推送本地数据到远端：
 * - 先检查远端 manifest 是否发生离线分叉或未拉取的元数据变更（不静默覆盖）
 * - 数据分片按版本/etag 不可变寻址写入（绝不覆写旧 manifest 正在引用的文件）
 * - 最后写 manifest.json 作为真正原子提交点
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
  const localRevs = await repo.listRevisions(chatId);
  const localAncestors = collectAncestorRevIds(localRevs, chat.head_rev_id);

  if (
    !opts?.force &&
    remoteManifest &&
    remoteManifest.etag !== chat.sync_cursor.remote_manifest_etag
  ) {
    // 只要远端存在本地未同步过的版本（无论首次推送、同 head 改设置/记忆还是真正分叉），一律拦截冲突不静默覆写
    return {
      status: 'conflict',
      local_head: chat.head_rev_id,
      remote_head: remoteManifest.head_rev_id,
    };
  }

  const headRev = await repo.getRevision(chat.head_rev_id);
  if (!headRev) return { status: 'noop' };

  const ancestorRevs = localRevs.filter((r) => localAncestors.has(r.rev_id));
  const memories = await repo.listMemories(chatId, { revIds: localAncestors });
  const scenes = await repo.listScenes(chatId, undefined, undefined, localAncestors);
  const remoteSceneSet = new Set(remoteManifest?.files.scenes ?? []);

  const etag = hashText(
    `${headRev.rev_id}:${ancestorRevs.length}:${memories.length}:${scenes.length}:${JSON.stringify(chat.switches)}:${Date.now()}`,
  );

  // 不可变版本化分片路径，避免并发读者读到新旧混拼快照
  const chatMetaFile = `chat-meta_${etag}.json`;
  const headFile = `head-snapshot_${etag}.json`;
  const revisionsFile = `revisions_${etag}.json`;
  const memoriesFile = `memories_${etag}.json`;

  const { sync_cursor: _ignoredCursor, ...chatMetaPayload } = chat;
  void _ignoredCursor;
  await transport.writeJson(`${dir}/${chatMetaFile}`, chatMetaPayload);
  await transport.writeJson(`${dir}/${headFile}`, headRev);
  await transport.writeJson(`${dir}/${revisionsFile}`, ancestorRevs);
  await transport.writeJson(`${dir}/${memoriesFile}`, memories);
  let filesCount = 4;

  const scenePaths: string[] = [];
  for (const sc of scenes) {
    const rel = `scenes/${sc.scene_id}.json`;
    scenePaths.push(rel);
    if (!remoteSceneSet.has(rel)) {
      await transport.writeJson(`${dir}/${rel}`, sc);
      filesCount++;
    }
  }

  const nextManifest: SyncManifest = {
    chat_id: chatId,
    schema_ver: 1,
    head_rev_id: headRev.rev_id,
    etag,
    updated_at: Date.now(),
    files: {
      chat_meta: chatMetaFile,
      head_snapshot: headFile,
      revisions: revisionsFile,
      memories: memoriesFile,
      scenes: scenePaths,
    },
  };
  await transport.writeJson(`${dir}/manifest.json`, nextManifest);
  filesCount++;

  chat.sync_cursor = { remote_manifest_etag: etag, last_synced_at: Date.now() };
  chat.updated_at = Date.now();
  await repo.saveChat(chat);

  return { status: 'synced', direction: 'push', head_rev_id: headRev.rev_id, files_count: filesCount };
}

/**
 * 轻量只读检查远端是否存在尚未拉取的更新（仅拉 1 个 manifest.json，绝不改动本地数据）。
 * 用于切入聊天后在界面给出非侵入提示，防止换设备忘拉取导致直接分叉冲突。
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
  const chat = await repo.getChat(chatId);
  const sameEtag = Boolean(chat?.sync_cursor.remote_manifest_etag === manifest.etag);
  const hasUpdate = !sameEtag;
  return {
    hasUpdate,
    remoteHead: manifest.head_rev_id,
    remoteUpdatedAt: manifest.updated_at,
  };
}
