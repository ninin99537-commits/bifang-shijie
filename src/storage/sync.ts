import {
  collectAncestorRevIds,
  normalizeRevision,
  type WorldRepository,
} from '@/storage/repository';
import {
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

  const chat = (await repo.getChat(chatId)) ?? createDefaultChatMeta(chatId);
  if (chat.sync_cursor.remote_manifest_etag === manifest.etag) {
    return { status: 'noop' };
  }

  // 1. 先完整拉取远端数据分片，再校验与落盘（任一网络/解析失败绝不污染本地库）
  let count = 0;
  let remoteMeta: Partial<ChatMeta> | null = null;
  if (manifest.files.chat_meta) {
    const raw = await transport.readJson<unknown>(`${dir}/${manifest.files.chat_meta}`);
    if (raw && typeof raw === 'object') {
      remoteMeta = raw as Partial<ChatMeta>;
      count++;
    }
  }

  let remoteRevs: Revision[] = [];
  if (manifest.files.revisions) {
    const rawRevs = await transport.readJson<unknown>(`${dir}/${manifest.files.revisions}`);
    if (Array.isArray(rawRevs)) {
      remoteRevs = z.array(RevisionSchema).parse(rawRevs).map(normalizeRevision);
      count++;
    }
  }

  const rawHeadRev = await transport.readJson<unknown>(`${dir}/${manifest.files.head_snapshot}`);
  const headRev = rawHeadRev ? normalizeRevision(RevisionSchema.parse(rawHeadRev)) : null;
  if (headRev) count++;

  const rawMemories = await transport.readJson<unknown>(`${dir}/${manifest.files.memories}`);
  const memories: MemoryRecord[] = Array.isArray(rawMemories)
    ? z.array(MemoryRecordSchema).parse(rawMemories)
    : [];
  if (memories.length > 0) count++;

  // 2. 冲突检测：若本地已有未同步的新提交且不在远端祖先链内，拦截冲突不静默覆写
  if (!opts?.force && chat.head_rev_id) {
    const allRemoteRevs = headRev
      ? [...remoteRevs.filter((r) => r.rev_id !== headRev.rev_id), headRev]
      : remoteRevs;
    const remoteHead = manifest.head_rev_id ?? headRev?.rev_id ?? null;
    const remoteAncestors = collectAncestorRevIds(allRemoteRevs, remoteHead);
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
    const matchId = scFile.match(/([^/]+)\.json$/)?.[1];
    if (matchId && localSceneIds.has(matchId)) continue;
    const rawSc = await transport.readJson<unknown>(`${dir}/${scFile}`);
    if (rawSc) {
      fetchedScenes.push(SceneRecordSchema.parse(rawSc));
      count++;
    }
  }

  // 4. 全部校验完成后集中落盘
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

  for (const r of remoteRevs) {
    await repo.saveRevision(r, false);
  }
  if (headRev) {
    await repo.saveRevision(headRev, true);
  }
  if (memories.length > 0) {
    await repo.upsertMemories(memories);
  }
  for (const sc of fetchedScenes) {
    await repo.saveScene(sc);
  }

  chat.head_rev_id = manifest.head_rev_id ?? headRev?.rev_id ?? chat.head_rev_id;
  chat.sync_cursor = { remote_manifest_etag: manifest.etag, last_synced_at: Date.now() };
  chat.updated_at = Date.now();
  await repo.saveChat(chat);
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
    // 只要远端 etag 已变且不是本机上次同步的值（含同 head 修改 switches/memories 或真正分叉），都视为冲突
    const divergedHead =
      Boolean(remoteManifest.head_rev_id) && !localAncestors.has(remoteManifest.head_rev_id!);
    const unseenRemoteUpdate = Boolean(chat.sync_cursor.remote_manifest_etag);
    if (divergedHead || unseenRemoteUpdate) {
      return {
        status: 'conflict',
        local_head: chat.head_rev_id,
        remote_head: remoteManifest.head_rev_id,
      };
    }
  }

  const headRev = await repo.getRevision(chat.head_rev_id);
  if (!headRev) return { status: 'noop' };

  const ancestorRevs = localRevs.filter((r) => localAncestors.has(r.rev_id));
  const memories = await repo.listMemories(chatId, { revIds: localAncestors });
  const scenes = await repo.listScenes(chatId, undefined, 40, localAncestors);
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
  const sameHead = Boolean(
    manifest.head_rev_id && chat?.head_rev_id && chat.head_rev_id === manifest.head_rev_id,
  );
  const hasUpdate = !sameEtag && (!sameHead || !chat?.sync_cursor.remote_manifest_etag);
  return {
    hasUpdate,
    remoteHead: manifest.head_rev_id,
    remoteUpdatedAt: manifest.updated_at,
  };
}
