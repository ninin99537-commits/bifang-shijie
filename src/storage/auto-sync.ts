import type { WorldRepository } from './repository';
import type { BootstrapTemplate } from './schema';
import type { SyncTransport } from './sync';

type SyncOperations = Pick<typeof import('./sync'),
  'syncChatPush' | 'syncChatPull' | 'checkRemoteSyncUpdate' | 'syncBootstrapTemplate'>;

export interface AutoSyncUiState {
  statusText?: string;
  conflict?: { local_head: string | null; remote_head: string | null } | null;
  remoteUpdateAvailable?: boolean;
  toast?: { text: string; tone: 'info' | 'warn' };
}

export interface AutoSyncController {
  schedulePush(chatId: string, charKey?: string): void;
  notifyIdle(): void;
  flushPending(): Promise<void>;
  cancelPending(): void;
  syncOnEnter(chatId: string, charKey?: string, opts?: { pushIfClean?: boolean }): Promise<void>;
  manualPull(chatId: string, charKey?: string, force?: boolean): Promise<void>;
  manualPush(chatId: string, charKey?: string, force?: boolean): Promise<void>;
  dispose(): void;
}

/** 关闭自动同步后，进入聊天仍检查远端清单并提醒用户。 */
export function createAutoSyncController(ops: SyncOperations, opts: {
  repo: WorldRepository;
  transport: SyncTransport;
  isEnabled: () => boolean;
  isBusy: () => boolean;
  getCurrentChatId: () => string | null;
  debounceMs?: number;
  onState: (chatId: string, patch: AutoSyncUiState) => void;
  onPulled: (chatId: string) => Promise<void>;
  onTemplatePulled?: (tpl: BootstrapTemplate) => void;
}): AutoSyncController {
  const { syncChatPush, syncChatPull, checkRemoteSyncUpdate, syncBootstrapTemplate } = ops;
  const debounceMs = opts.debounceMs ?? 2500;
  let queue: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { chatId: string; charKey?: string } | null = null;
  let disposed = false;

  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };
  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const fmtNow = () => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const syncTplSafe = async (charKey?: string) => {
    if (!charKey) return;
    try {
      const res = await syncBootstrapTemplate(opts.repo, opts.transport, charKey);
      if (res.status === 'pulled') opts.onTemplatePulled?.(res.template);
    } catch { /* 模板同步失败不阻断聊天同步 */ }
  };

  const runPush = async (chatId: string, charKey: string | undefined, force: boolean, auto: boolean) => {
    if (disposed || (auto && !opts.isEnabled())) return;
    if (auto && opts.isBusy() && opts.getCurrentChatId() === chatId) { pending = { chatId, charKey }; return; }
    try {
      const res = await syncChatPush(opts.repo, opts.transport, chatId, { force });
      await syncTplSafe(charKey);
      if (res.status === 'conflict') {
        opts.onState(chatId, {
          conflict: { local_head: res.local_head, remote_head: res.remote_head },
          statusText: auto ? '自动推送检测到双端分叉，已停止覆盖' : '检测到冲突',
          ...(auto ? { toast: { text: '自动同步检测到双端进度分叉，已暂停覆盖，请点此选择保留哪一份', tone: 'warn' } } : {}),
        });
      } else if (res.status === 'synced') {
        opts.onState(chatId, {
          conflict: null, remoteUpdateAvailable: false,
          statusText: auto ? `已自动推送 · ${fmtNow()}` : `已推送 ${res.files_count} 个文件`,
        });
      } else if (!auto) {
        opts.onState(chatId, { conflict: null, statusText: '无可推送内容' });
      }
    } catch (err) {
      opts.onState(chatId, { statusText: `${auto ? '自动推送' : '推送'}失败：${err instanceof Error ? err.message : String(err)}` });
    }
  };

  const runPull = async (chatId: string, charKey: string | undefined, force: boolean, auto: boolean) => {
    if (disposed) return;
    try {
      await syncTplSafe(charKey);
      const res = await syncChatPull(opts.repo, opts.transport, chatId, { force });
      if (res.status === 'conflict') {
        opts.onState(chatId, {
          conflict: { local_head: res.local_head, remote_head: res.remote_head },
          remoteUpdateAvailable: true,
          statusText: auto ? '自动拉取检测到本地有未同步改动，已停止覆盖' : '拉取检测到本地有未同步进度，已阻止覆盖',
          ...(auto ? { toast: { text: '远端有新进度且本机有改动，已停止自动覆盖，请点此确认', tone: 'warn' } } : {}),
        });
        return;
      }
      opts.onState(chatId, {
        conflict: null, remoteUpdateAvailable: false,
        statusText: res.status === 'noop' ? (auto ? undefined : '已是最新') : (auto ? `已自动拉取远端进度 · ${fmtNow()}` : `已拉取 ${res.files_count} 个文件`),
        ...(auto && res.status === 'synced' ? { toast: { text: '已自动同步远端最新世界进度', tone: 'info' } } : {}),
      });
      if (res.status === 'synced') await opts.onPulled(chatId);
    } catch (err) {
      const statusText = `${auto ? '自动拉取' : '拉取'}失败：${err instanceof Error ? err.message : String(err)}`;
      opts.onState(chatId, {
        statusText,
        ...(auto && { remoteUpdateAvailable: true, toast: { text: statusText, tone: 'warn' as const } }),
      });
    }
  };

  const armTimer = () => {
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      if (disposed || !opts.isEnabled() || !pending) return;
      if (opts.isBusy() && opts.getCurrentChatId() === pending.chatId) return;
      const target = pending; pending = null;
      void enqueue(() => runPush(target.chatId, target.charKey, false, true));
    }, debounceMs);
  };

  return {
    schedulePush(chatId, charKey) {
      if (disposed || !opts.isEnabled() || !chatId) return;
      if (pending && pending.chatId !== chatId) {
        const prev = pending; pending = null; clearTimer();
        void enqueue(() => runPush(prev.chatId, prev.charKey, false, true));
      }
      pending = { chatId, charKey };
      if (!opts.isBusy() || opts.getCurrentChatId() !== chatId) armTimer();
    },
    notifyIdle() { if (!disposed && opts.isEnabled() && pending) armTimer(); },
    flushPending() {
      clearTimer();
      const target = pending; pending = null;
      if (disposed || !opts.isEnabled() || !target) return Promise.resolve();
      return enqueue(() => runPush(target.chatId, target.charKey, false, true));
    },
    cancelPending() { clearTimer(); pending = null; },
    syncOnEnter(chatId, charKey, enterOpts) {
      return enqueue(async () => {
        if (disposed || !chatId) return;
        const auto = opts.isEnabled();
        if (auto) await syncTplSafe(charKey);
        try {
          const probe = await checkRemoteSyncUpdate(opts.repo, opts.transport, chatId);
          if (disposed || opts.getCurrentChatId() !== chatId) return;
          if (probe.hasUpdate) {
            if (auto && !opts.isBusy()) await runPull(chatId, undefined, false, true);
            else opts.onState(chatId, { remoteUpdateAvailable: true, toast: { text: '检测到远端有更新的世界进度，点此打开拉取', tone: 'warn' } });
          } else {
            opts.onState(chatId, { remoteUpdateAvailable: false });
            if (auto && enterOpts?.pushIfClean && !opts.isBusy()) await runPush(chatId, undefined, false, true);
          }
        } catch (err) {
          opts.onState(chatId, { statusText: `检查远端更新失败：${err instanceof Error ? err.message : String(err)}` });
        }
      });
    },
    manualPull(chatId, charKey, force = false) {
      if (pending?.chatId === chatId) { clearTimer(); pending = null; }
      return enqueue(() => runPull(chatId, charKey, force, false));
    },
    manualPush(chatId, charKey, force = false) {
      if (pending?.chatId === chatId) { clearTimer(); pending = null; }
      return enqueue(() => runPush(chatId, charKey, force, false));
    },
    dispose() { disposed = true; clearTimer(); pending = null; },
  };
}
