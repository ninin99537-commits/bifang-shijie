import type { ChatBackup, MemoryRecord, RevisionHeader, SceneRecord } from './schema';

/** 轻量确定性指纹（FNV-1a 32-bit 十六进制，零加密依赖，同步快速） */
export function hashText(text: string): string {
  const s = String(text ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

type RevisionLink = Pick<RevisionHeader, 'rev_id' | 'parent_rev_id'>;

/** 导入、同步和清理都必须从指定节点完整回溯到根。重复经过的公共祖先只查一次。 */
export function completeBranchIds(
  revisions: readonly RevisionLink[],
  head: string | null, additional: readonly string[] = [],
): Set<string> | null {
  const parents = new Map(revisions.map(r => [r.rev_id, r.parent_rev_id]));
  if (parents.size !== revisions.length) return null;
  const ids = new Set<string>();
  for (const start of [head, ...additional]) {
    if (start === null || ids.has(start)) continue;
    const path = new Set<string>();
    let id: string | null = start;
    while (id !== null && !ids.has(id)) {
      const parent = parents.get(id);
      if (!id?.trim() || parent === undefined || path.has(id)) return null;
      path.add(id);
      id = parent;
    }
    for (const key of path) ids.add(key);
  }
  return ids;
}

/** 当前分支决定同步覆盖范围，完整版本树决定哪些引用可以落盘。 */
export function revisionTreeIds(revisions: readonly RevisionLink[], head: string | null) {
  const ancestors = completeBranchIds(revisions, head);
  if (!ancestors) return null;
  const all = ancestors.size === revisions.length ? ancestors
    : completeBranchIds(revisions, head, revisions.map(r => r.rev_id));
  return all && { ancestors, all };
}

/** 备份与远端分片均只认本包中的版本，不能借用接收端的本地记录。 */
export function recordIntegrityError(
  revisionIds: ReadonlySet<string>,
  memories: readonly Pick<MemoryRecord, 'memory_id' | 'created_rev_id' | 'invalidated_rev_ids'>[],
  scenes: readonly Pick<SceneRecord, 'scene_id' | 'rev_id'>[],
): string | null {
  const memoryIds = new Set<string>();
  for (const m of memories) {
    if (!m.memory_id.trim() || memoryIds.has(m.memory_id)) return '记忆编号为空或重复';
    if (!revisionIds.has(m.created_rev_id) || m.invalidated_rev_ids.some(id => !revisionIds.has(id))) {
      return '记忆的创建或失效版本不存在';
    }
    memoryIds.add(m.memory_id);
  }
  const sceneIds = new Set<string>();
  for (const s of scenes) {
    if (!s.scene_id.trim() || sceneIds.has(s.scene_id)) return '纪要编号为空或重复';
    if (!revisionIds.has(s.rev_id)) return '纪要所属版本不存在';
    sceneIds.add(s.scene_id);
  }
  return null;
}

type IncomingRecords = Pick<ChatBackup, 'chat' | 'revisions' | 'memories' | 'scenes'> & {
  headRev?: RevisionHeader | null;
};
const labels = { revisions: '版本', memories: '记忆', scenes: '场景' };

/** 仓库在各自的写入边界读取旧记录，归属判定与主键选择都在这里完成。 */
export function* ownershipChecks(batch: IncomingRecords) {
  const chatId = batch.chat.chat_id;
  const source = 'headRev' in batch ? '同步' : '备份';
  function claim(store: keyof typeof labels, id: string, owner: string) {
    return {
      store, id,
      check(existing?: { chat_id: string }) {
        if (owner !== chatId || (existing && existing.chat_id !== chatId)) {
          throw new Error(`${source}校验失败：${labels[store]} ${id} 属于其他聊天`);
        }
      },
    };
  }
  const { revisions, headRev, memories, scenes } = batch;
  for (const r of revisions) yield claim('revisions', r.rev_id, r.chat_id);
  if (headRev) yield claim('revisions', headRev.rev_id, headRev.chat_id);
  for (const m of memories) yield claim('memories', m.memory_id, m.chat_id);
  for (const s of scenes) yield claim('scenes', s.scene_id, s.chat_id);
}

type Candidate = Pick<RevisionHeader, 'stage1_ok' | 'created_at' | 'rev_id'>;

/** 同楼同回复先选成功的最新版，同分按编号升序，不依赖写入顺序或设备语言。 */
export function compareRevisionHeaders(a: Candidate, b: Candidate): number {
  return Number(b.stage1_ok) - Number(a.stage1_ok) || b.created_at - a.created_at ||
    (a.rev_id < b.rev_id ? -1 : a.rev_id > b.rev_id ? 1 : 0);
}
