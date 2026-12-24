import {
  collectAncestorRevIds,
  normalizeRevision,
  type WorldRepository,
} from '@/storage/repository';
import {
  ChatSwitchesSchema,
  createDefaultChatMeta,
  hashText,
  type ChatMeta,
  type MemoryRecord,
  type Revision,
  type SceneRecord,
} from '@/storage/schema';

export interface SyncManifest {
  chat_id: string;
  schema_ver: number;
  head_rev_id: string | null;
  etag: string;
  updated_at: number;
  files: {
    chat_meta?: string;
    head_snapshot: string;
    revisions?: string;
    memories: string;
    scenes: string[];
  };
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

function getStRequestHeaders(): Record<string, string> {
  try {
    const st = (
      globalThis as unknown as {
        SillyTavern?: { getContext?: () => { getRequestHeaders?: () => Record<string, string> } };
      }
    ).SillyTavern;
    const h = st?.getContext?.()?.getRequestHeaders?.();
    if (h && typeof h === 'object') return { ...h };
  } catch {
    // ignore outside SillyTavern host
  }
  return {};
}

/** 默认 SillyTavern Files 传输层（走原生 /api/files/upload 与 /user/files，统一扁平文件名并附带 CSRF 头） */
export function createStFilesTransport(fetchFn: typeof fetch = fetch): SyncTransport {
  const toFlatName = (relPath: string): string => relPath.replace(/\//g, '__');
  return {
    async readJson<T>(relPath: string): Promise<T | null> {
      const flatName = toFlatName(relPath);
      const res = await fetchFn(`/user/files/${encodeURIComponent(flatName)}?t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Sync read failed: HTTP ${res.status}`);
      return (await res.json()) as T;
    },
    async writeJson(relPath: string, data: unknown): Promise<void> {
      const payload = JSON.stringify(data);
      const b64 =
        typeof btoa === 'function'
          ? btoa(unescape(encodeURIComponent(payload)))
          : Buffer.from(payload, 'utf8').toString('base64');
      const flatName = toFlatName(relPath);
      const res = await fetchFn('/api/files/upload', {
        method: 'POST',
        headers: { ...getStRequestHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: flatName, data: b64 }),
      });
      if (!res.ok) throw new Error(`Sync upload failed: HTTP ${res.status}`);
    },
  };
}

/** 增量拉取远端数据到本地 IndexedDB */
export async function syncChatPull(
  repo: WorldRepository,
  transport: SyncTransport,
  chatId: string,
): Promise<SyncResult> {
  const dir = safeChatDir(chatId);
  const manifest = await transport.readJson<SyncManifest>(`${dir}/manifest.json`);
  if (!manifest) return { status: 'noop' };

  const chat = (await repo.getChat(chatId)) ?? createDefaultChatMeta(chatId);
  if (chat.sync_cursor.remote_manifest_etag === manifest.etag) {
    return { status: 'noop' };
  }

  let count = 0;
  if (manifest.files.chat_meta) {
    const remoteMeta = await transport.readJson<Partial<ChatMeta>>(
      `${dir}/${manifest.files.chat_meta}`,
    );
    if (remoteMeta && typeof remoteMeta === 'object') {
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
      count++;
    }
  }
  if (manifest.files.revisions) {
    const ancestorRevs = await transport.readJson<Revision[]>(`${dir}/${manifest.files.revisions}`);
    if (Array.isArray(ancestorRevs) && ancestorRevs.length > 0) {
      for (const r of ancestorRevs) {
        await repo.saveRevision(normalizeRevision(r), false);
      }
      count++;
    }
  }
  const headRev = await transport.readJson<Revision>(`${dir}/${manifest.files.head_snapshot}`);
  if (headRev) {
    await repo.saveRevision(normalizeRevision(headRev), true);
    count++;
  }
  const memories = await transport.readJson<MemoryRecord[]>(`${dir}/${manifest.files.memories}`);
  if (Array.isArray(memories) && memories.length > 0) {
    await repo.upsertMemories(memories);
    count++;
  }
  for (const scFile of manifest.files.scenes) {
    const sc = await transport.readJson<SceneRecord>(`${dir}/${scFile}`);
    if (sc) {
      await repo.saveScene(sc);
      count++;
    }
  }

  chat.head_rev_id = manifest.head_rev_id ?? chat.head_rev_id;
  chat.sync_cursor = { remote_manifest_etag: manifest.etag, last_synced_at: Date.now() };
  chat.updated_at = Date.now();
  await repo.saveChat(chat);
  return { status: 'synced', direction: 'pull', head_rev_id: manifest.head_rev_id, files_count: count };
}

/**
 * 增量推送本地数据到远端：
 * - 先检查远端 manifest 是否发生离线分叉（不静默覆盖）
 * - 先写数据分片，最后写 manifest.json 作为原子提交点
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
  const remoteManifest = await transport.readJson<SyncManifest>(`${dir}/manifest.json`);
  const localRevs = await repo.listRevisions(chatId);
  const localAncestors = collectAncestorRevIds(localRevs, chat.head_rev_id);

  if (
    !opts?.force &&
    remoteManifest &&
    remoteManifest.etag !== chat.sync_cursor.remote_manifest_etag &&
    remoteManifest.head_rev_id &&
    !localAncestors.has(remoteManifest.head_rev_id)
  ) {
    return {
      status: 'conflict',
      local_head: chat.head_rev_id,
      remote_head: remoteManifest.head_rev_id,
    };
  }

  const headRev = await repo.getRevision(chat.head_rev_id);
  if (!headRev) return { status: 'noop' };

  const ancestorRevs = localRevs.filter((r) => localAncestors.has(r.rev_id));
  const memories = await repo.listMemories(chatId, { revIds: localAncestors, includePinned: true });
  const scenes = (await repo.listScenes(chatId, undefined, 80))
    .filter((s) => localAncestors.has(s.rev_id))
    .slice(0, 40);
  const remoteSceneSet = new Set(remoteManifest?.files.scenes ?? []);

  // 先写分片（含 ChatMeta 开关与世界观基线 + 完整祖先链修订版）
  const { sync_cursor: _ignoredCursor, ...chatMetaPayload } = chat;
  await transport.writeJson(`${dir}/chat-meta.json`, chatMetaPayload);
  await transport.writeJson(`${dir}/head-snapshot.json`, headRev);
  await transport.writeJson(`${dir}/revisions.json`, ancestorRevs);
  await transport.writeJson(`${dir}/memories.json`, memories);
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

  // 最后写 manifest.json 作为提交点
  const etag = hashText(
    `${headRev.rev_id}:${ancestorRevs.length}:${memories.length}:${scenePaths.length}:${JSON.stringify(chat.switches)}:${Date.now()}`,
  );
  const nextManifest: SyncManifest = {
    chat_id: chatId,
    schema_ver: 1,
    head_rev_id: headRev.rev_id,
    etag,
    updated_at: Date.now(),
    files: {
      chat_meta: 'chat-meta.json',
      head_snapshot: 'head-snapshot.json',
      revisions: 'revisions.json',
      memories: 'memories.json',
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
