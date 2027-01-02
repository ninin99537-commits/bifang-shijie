import { computed, reactive, ref, shallowRef, type Ref } from 'vue';
import type { WorldEngine } from '@/engine/pipeline';
import { BootstrapBatchError, bootstrapCheckpoint, type BootstrapCheckpoint, computeBootstrapSourceHash, type BootstrapSource } from '@/engine/bootstrap';
import { buildWorldLoreSourceFromCatalog, isCurrentChat, readCurrentChatContext, readWorldLoreCatalog, type HostChatContext } from '@/host/st-host';
import type { BootstrapLoreCatalog, BootstrapTemplate, ChatMeta, GlobalSettings } from '@/storage/schema';

export function useBootstrap(options: {
  engine: WorldEngine;
  chat: Ref<ChatMeta | null>;
  globalSettings: Ref<GlobalSettings>;
  busy: Ref<boolean>;
  epoch(): number;
  begin(): AbortSignal;
  finishRun(ticket: number): void;
  ensureModel(): boolean;
  persistSettings(settings: GlobalSettings, message?: string): boolean;
  setProgress(message: string, error?: boolean): void;
  refresh(): Promise<void>;
}) {
  const { engine, chat, globalSettings, busy, epoch, finishRun, setProgress, persistSettings, refresh } = options;
  const bootstrapCatalog = shallowRef<(BootstrapLoreCatalog & { chatId: string }) | null>(null);
  const bootstrapTemplate = ref<BootstrapTemplate | null>(null);
  const bootstrapSelectedKeys = ref<string[]>([]);
  const bootstrapExcludedReasons = ref<Record<string, string>>({});
  const bootstrapAiBusy = ref(false);
  const bootstrapHasSavedSelection = ref(false);
  type BootstrapRun = { chatId: string; title: string; source: BootstrapSource };
  const bootstrapResumeState = shallowRef<BootstrapRun & {
    completedOutputs: BootstrapCheckpoint;
    totalBatches: number;
    error: string;
  } | null>(null);
  const bootstrapResumeInfo = computed(() =>
    bootstrapResumeState.value && bootstrapResumeState.value.chatId === chat.value?.chat_id
      ? {
          completed: bootstrapResumeState.value.completedOutputs.length,
          total: bootstrapResumeState.value.totalBatches,
          error: bootstrapResumeState.value.error,
        }
      : null,
  );
  const bootstrapTemplateInfo = computed(() => {
    const t = bootstrapTemplate.value;
    if (!t) return null;
    let changed = false;
    if (bootstrapCatalog.value && t.source_hash) {
      const src = buildWorldLoreSourceFromCatalog(bootstrapCatalog.value, new Set(bootstrapSelectedKeys.value));
      changed = computeBootstrapSourceHash(src, Boolean(chat.value?.switches.skills)) !== t.source_hash;
    }
    const npcs = t.snapshot.entities.filter((e) => e.kind === 'npc').length;
    const regions = t.snapshot.entities.filter((e) => e.kind === 'region').length;
    return { charName: t.char_name || t.char_key, npcs, regions, changed };
  });

  function remember(charKey: string, keys: string[]) {
    const settings = globalSettings.value;
    persistSettings({ ...settings, bootstrap_lore_selection: { ...settings.bootstrap_lore_selection, [charKey]: keys } });
  }

  async function refreshTemplate(ctx: HostChatContext, current: () => boolean) {
    if (!ctx.charKey) {
      bootstrapTemplate.value = null;
      return;
    }
    const tpl = chat.value?.head_rev_id
      ? await engine.seedBootstrapTemplateFromChat(ctx.chatId, ctx.charKey, ctx.title)
      : await engine.getBootstrapTemplate(ctx.charKey);
    if (current() && isCurrentChat(ctx.chatId, ctx.charKey)) bootstrapTemplate.value = tpl;
  }

  function acceptTemplate(tpl: BootstrapTemplate) {
    if (readCurrentChatContext()?.charKey === tpl.char_key) bootstrapTemplate.value = tpl;
  }

  async function loadSource(ctx: HostChatContext, signal: AbortSignal, filter: boolean) {
    const catalog = await readWorldLoreCatalog();
    if (!catalog || catalog.char_key !== ctx.charKey || !isCurrentChat(ctx.chatId, ctx.charKey) || signal.aborted) return;
    let keys = globalSettings.value.bootstrap_lore_selection[catalog.char_key];
    const defaults = catalog.entries.filter(e => e.default_selected);
    if (filter && !keys && defaults.length) {
      setProgress('首次建档，正在筛选世界书设定…');
      try {
        const result = await engine.selectBootstrapLoreWithAi(defaults, signal);
        if (signal.aborted || !isCurrentChat(ctx.chatId, ctx.charKey)) return;
        keys = result.selectedKeys;
        remember(catalog.char_key, keys);
      } catch (error) {
        if (signal.aborted) throw error;
        if (!isCurrentChat(ctx.chatId, ctx.charKey)) return;
        setProgress('筛选未完成，将按默认勾选的条目建档。');
      }
    }
    return buildWorldLoreSourceFromCatalog(catalog, keys ? new Set(keys) : undefined);
  }

  async function prepareCatchup(ctx: HostChatContext, signal: AbortSignal) {
    const source = await loadSource(ctx, signal, false);
    if (!source || signal.aborted) return false;
    await engine.bootstrapWorld({
      chatId: ctx.chatId, title: ctx.title, source, expectedHeadRevId: null, reuseTemplate: true,
      maxBatchChars: globalSettings.value.bootstrap_batch_chars, signal,
      onProgress: stage => { if (!signal.aborted) setProgress('补录前建档 · ' + stage); },
    });
    return !signal.aborted && isCurrentChat(ctx.chatId, ctx.charKey);
  }

  function ready() {
    if (!globalSettings.value.enabled) {
      setProgress('彼方世界已全局关闭，请先开启顶栏总开关', true);
      return false;
    }
    return !busy.value && !bootstrapAiBusy.value && options.ensureModel();
  }

  async function onOpenBootstrapPicker(): Promise<void> {
    if (busy.value || bootstrapAiBusy.value) return;
    const ctx = readCurrentChatContext(), ticket = epoch();
    if (!ctx?.charKey) return setProgress('当前聊天或角色信息尚未就绪', true);
    const [catalog, template] = await Promise.all([readWorldLoreCatalog(), engine.getBootstrapTemplate(ctx.charKey)]);
    if (ticket !== epoch() || busy.value || chat.value?.head_rev_id || !catalog || catalog.char_key !== ctx.charKey || !isCurrentChat(ctx.chatId, ctx.charKey)) return;
    const saved = globalSettings.value.bootstrap_lore_selection[catalog.char_key];
    const validKeys = new Set(catalog.entries.map((e) => e.entry_key));
    bootstrapHasSavedSelection.value = Array.isArray(saved);
    bootstrapSelectedKeys.value = Array.isArray(saved) ? saved.filter((k) => validKeys.has(k))
      : catalog.entries.filter((e) => e.default_selected).map((e) => e.entry_key);
    bootstrapExcludedReasons.value = {};
    bootstrapTemplate.value = template;
    bootstrapCatalog.value = { ...catalog, chatId: ctx.chatId };
  }

  function onCloseBootstrapPicker(): void {
    bootstrapCatalog.value = null;
    bootstrapExcludedReasons.value = {};
  }

  function onUpdateBootstrapSelection(keys: string[]): void {
    bootstrapSelectedKeys.value = [...new Set(keys)];
  }

  async function onAiFilterBootstrap(targetKeys: string[]): Promise<void> {
    if (!bootstrapCatalog.value || !ready()) return;
    const targetSet = new Set(targetKeys);
    const catalog = bootstrapCatalog.value;
    if (!isCurrentChat(catalog.chatId, catalog.char_key)) return onCloseBootstrapPicker();
    const candidates = catalog.entries.filter((e) => targetSet.has(e.entry_key));
    if (candidates.length === 0) return;

    const ticket = epoch();
    bootstrapAiBusy.value = true;
    setProgress(`正在筛选 ${candidates.length} 条世界书设定…`);
    const signal = options.begin();
    try {
      const res = await engine.selectBootstrapLoreWithAi(candidates, signal);
      if (ticket !== epoch() || bootstrapCatalog.value !== catalog || !isCurrentChat(catalog.chatId, catalog.char_key)) return;
      const nextSelected = new Set(bootstrapSelectedKeys.value.filter((k) => !targetSet.has(k)));
      for (const k of res.selectedKeys) nextSelected.add(k);
      bootstrapSelectedKeys.value = [...nextSelected];
      bootstrapExcludedReasons.value = {
        ...bootstrapExcludedReasons.value,
        ...res.excludedReasonsByKey,
      };
      setProgress(
        `筛选完成：保留 ${res.keptCount} / ${res.totalCount} 条（仅在插件内生效，未改动酒馆世界书，请确认后建档）`,
      );
    } catch (err) {
      if (ticket !== epoch()) return;
      setProgress(`筛选失败（原勾选未改动）：${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      finishRun(ticket);
    }
  }

  async function executeBootstrapRun(run: BootstrapRun, previous?: BootstrapCheckpoint): Promise<void> {
    const ticket = epoch();
    const { chatId, source } = run;
    if (!isCurrentChat(chatId, source.charKey)) return;
    const completed = bootstrapCheckpoint(globalSettings.value.bootstrap_batch_chars, previous);
    let totalBatches = bootstrapResumeState.value?.totalBatches ?? 0;
    bootstrapResumeState.value = null;
    busy.value = true;
    setProgress(completed.length ? `继续读取剩下的设定（已保留 ${completed.length} 批）…`
      : previous ? '分批设置已变化，正在重新读取全部设定…' : `正在读取角色卡和 ${source.entries.length} 条世界书设定…`);
    const signal = options.begin();
    try {
      const { result } = await engine.bootstrapWorld({
        ...run,
        expectedHeadRevId: null,
        maxBatchChars: completed.maxBatchChars,
        resumeOutputs: completed,
        onBatchComplete: (_idx, out, total) => {
          completed.push(out);
          totalBatches = total;
        },
        signal,
        onProgress: (stage) => {
          if (ticket === epoch()) setProgress(stage);
        },
      });
      if (ticket !== epoch() || !isCurrentChat(chatId, source.charKey)) return;
      setProgress(result.notes[0] ?? '世界冷启动初始化已完成');
      await refresh();
    } catch (err) {
      if (ticket !== epoch() || !isCurrentChat(chatId, source.charKey)) return;
      if (err instanceof BootstrapBatchError) {
        bootstrapResumeState.value = { ...run, completedOutputs: err.completedOutputs, totalBatches: err.totalBatches, error: err.message };
        setProgress(err.message, true);
      } else if (completed.length && signal.aborted) {
        bootstrapResumeState.value = { ...run, completedOutputs: completed, totalBatches, error: '已手动中断，可点击继续剩余批次' };
        setProgress(`已中断冷启动，已保留 ${completed.length} 批结果`);
      } else {
        setProgress(`初始化失败：${err instanceof Error ? err.message : String(err)}`, true);
      }
      await refresh();
    } finally {
      finishRun(ticket);
    }
  }

  async function onReuseBootstrapTemplate(): Promise<void> {
    const ctx = globalSettings.value.enabled && !busy.value && !bootstrapAiBusy.value ? readCurrentChatContext() : null;
    if (!ctx?.charKey) return;
    const ticket = epoch(); busy.value = true;
    try {
      const picked = bootstrapCatalog.value;
      if (picked && picked.chatId !== ctx.chatId) return onCloseBootstrapPicker();
      const catalog = picked ?? await readWorldLoreCatalog();
      if (ticket !== epoch() || !catalog || catalog.char_key !== ctx.charKey || !isCurrentChat(ctx.chatId, ctx.charKey)) return;
      const saved = picked ? bootstrapSelectedKeys.value : globalSettings.value.bootstrap_lore_selection[catalog.char_key];
      const source = buildWorldLoreSourceFromCatalog(catalog, Array.isArray(saved) ? new Set(saved) : undefined);
      bootstrapCatalog.value = null; bootstrapResumeState.value = null;
      const signal = options.begin();
      const { result } = await engine.bootstrapWorld({
        chatId: ctx.chatId, title: ctx.title, source, reuseTemplate: true, expectedHeadRevId: null, signal,
      });
      if (ticket !== epoch() || !isCurrentChat(ctx.chatId, ctx.charKey)) return;
      setProgress(result.notes[0] ?? '已复用同卡冷启动初档'); await refresh();
    } catch (err) {
      if (ticket === epoch() && isCurrentChat(ctx.chatId, ctx.charKey)) {
        setProgress('复用初档失败：' + (err instanceof Error ? err.message : String(err)), true);
      }
    } finally { finishRun(ticket); }
  }

  async function onConfirmBootstrap(): Promise<void> {
    if (!bootstrapCatalog.value || !ready()) return;
    const ctx = readCurrentChatContext(), catalog = bootstrapCatalog.value;
    if (!ctx || ctx.chatId !== catalog.chatId || ctx.charKey !== catalog.char_key) return onCloseBootstrapPicker();
    const pickedKeys = [...bootstrapSelectedKeys.value];
    remember(catalog.char_key, pickedKeys);
    const source = buildWorldLoreSourceFromCatalog(catalog, new Set(pickedKeys));
    onCloseBootstrapPicker();
    await executeBootstrapRun({ chatId: catalog.chatId, title: ctx.title, source });
  }

  async function onResumeBootstrap(): Promise<void> {
    if (!globalSettings.value.enabled || busy.value || bootstrapAiBusy.value) return;
    const state = bootstrapResumeState.value;
    if (!state) return;
    const { chatId, title, source, completedOutputs } = state;
    await executeBootstrapRun({ chatId, title, source }, completedOutputs);
  }

  function onDiscardBootstrapResume(): void {
    bootstrapResumeState.value = null;
  }

  function onSaveBootstrapBatchChars(chars: number): void {
    const safe = Math.max(10_000, Math.min(300_000, Math.round(chars) || 60_000));
    persistSettings({ ...globalSettings.value, bootstrap_batch_chars: safe }, `每批最多读取  ${safe.toLocaleString('zh-CN')} 字`);
  }

  function reset() {
    onCloseBootstrapPicker();
    onDiscardBootstrapResume();
    bootstrapTemplate.value = null;
  }

  const bootstrap = reactive({
    catalog: bootstrapCatalog, selectedKeys: bootstrapSelectedKeys, excludedReasons: bootstrapExcludedReasons,
    aiBusy: bootstrapAiBusy, hasSavedSelection: bootstrapHasSavedSelection, templateInfo: bootstrapTemplateInfo,
    batchChars: computed(() => globalSettings.value.bootstrap_batch_chars), resumeInfo: bootstrapResumeInfo,
    open: onOpenBootstrapPicker, close: onCloseBootstrapPicker, select: onUpdateBootstrapSelection,
    setBatchChars: onSaveBootstrapBatchChars, filter: onAiFilterBootstrap, confirm: onConfirmBootstrap,
    reuse: onReuseBootstrapTemplate, resume: onResumeBootstrap, discard: onDiscardBootstrapResume,
  });
  return { bootstrap, bootstrapAiBusy, loadSource, prepareCatchup, reset, refreshTemplate, acceptTemplate };
}
