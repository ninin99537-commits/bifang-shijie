import { z } from 'zod';
import type { createDirectorReader, WorldEventSubscriber } from '@/director-bridge/api';
import type { WorldRepository } from '@/storage/repository';
import { publicKnowledge } from '@/storage/visibility';
import {
  completeBranchIds, createEmptyDirectorLedgerState, createEmptySnapshot, DirectorRuntimeStateSchema, extractRevisionHeader,
  type DirectorLedgerState as Ledger, type DirectorRuntimeState as Runtime, type DirectorSettings,
  type Revision, type RevisionHeader,
} from '@/storage/schema';
import {
  adoptInspiration, clearAdoptedGuide, confirmDiscussionProposal, discardDiscussionProposal,
  generateCausalInspirations, runDiscussionTurn, snoozeInspirations, swapSingleInspiration,
} from './co-create';
import { executeCommand, type DirectorAction, type DirectorCommandResult } from './commands';
import { collectMandatoryEvidenceIds, directorPublicAccess, evidenceRefsIn, verifyDraftEvidence } from './evidence';
import {
  buildDirectorMessages, computeOnStage, memoryContext, parseDirectorOutput, renderDirectorMainPrompt,
  type DirectorLlmCaller, type DirectorLlmRequest, type DirectorLlmResponse,
} from './prompts';
import {
  applyDirectorPatch, buildDirectorReminders, deriveDirectorMetrics, shouldGenerateBookOutline,
} from './rules';

export type { DirectorLlmCaller, DirectorLlmRequest, DirectorLlmResponse } from './prompts';
export type { DirectorAction, DirectorCommandResult } from './commands';
export const CIRCUIT_BREAKER_THRESHOLD = 3;
export const CIRCUIT_BREAKER_COOLDOWN_MS = 600_000;

type MaybePromise<T> = T | Promise<T>;
type Reader = ReturnType<typeof createDirectorReader>;
type Branch = Awaited<ReturnType<Reader['open']>>;
export interface DirectorFloorContext {
  text: string;
  floor: number;
  swipe_id: number;
  floor_content_hash: string;
  matchesFloorContent?: boolean;
}
export interface DirectorEngineOptions {
  repo: Pick<WorldRepository, 'getChat' | 'resolveDirectorLedger' | 'saveDirectorLedger' | 'listRevisionHeaders'>;
  events: WorldEventSubscriber;
  reader: Reader;
  getSettings: (chatId: string) => DirectorSettings;
  getLlmCaller: (chatId: string) => DirectorLlmCaller;
  temperatureOverride?: number;
  getChatEnabled?: (chatId: string) => MaybePromise<boolean>;
  getFloorContext?: (chatId: string, revision: RevisionHeader) => MaybePromise<DirectorFloorContext | null>;
  onGuidanceUpdated?: (chatId: string, revId: string | null) => void;
}

interface Session {
  generation: number;
  runtime: Runtime;
  controller?: AbortController;
  committed: Set<string>;
  rendered?: string;
  delivered?: { id: string; receipt: string };
  carry?: string;
}
interface Run {
  chatId: string;
  revId: string | null;
  header?: RevisionHeader;
  inherited: boolean;
  generation: number;
  floor: number;
  signal: AbortSignal;
  session: Session;
  runtime: Runtime;
  ledger: Ledger;
  settings: DirectorSettings;
  started: number;
  usedLookup: boolean;
}
type Result = Pick<DirectorCommandResult, 'ok' | 'message'>;
const failure = (message: string): Result => ({ ok: false, message });
const stale = failure('');
const newRuntime = () => DirectorRuntimeStateSchema.parse({});
function toolRejected(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const { status, code } = error as { status?: number; code?: string };
  if (status !== undefined) return status === 400;
  if (code) return code === 'unsupported_tools' || code === 'tools_unsupported' || code === 'unsupported_parameter';
  // 宿主调用器用 HTTP 状态行报错。无状态码的提供商拒绝请求时，只对首个带工具的请求探测一次。
  if (!(error instanceof Error)) return false;
  const [protocol, value] = error.message.split(':', 1)[0].split(' ', 2);
  return protocol !== 'HTTP' || Number(value) === 400;
}
const lookup = z.strictObject({
  memory_ids: z.array(z.string().min(1)).min(1).optional(), query: z.string().trim().min(1).optional(),
}).refine(p => !!p.memory_ids !== !!p.query);
const tool = {
  type: 'function' as const, function: {
    name: 'lookup_evidence', description: '按记忆编号或查询文本只读核验证据，仅一次。',
    parameters: z.toJSONSchema(lookup, { io: 'input' }),
  },
};

export class DirectorEngine {
  private readonly sessions = new Map<string, Session>();
  private readonly listeners = new Set<(chatId: string) => void>();
  private readonly off: (() => void)[];

  constructor(private readonly deps: DirectorEngineOptions) {
    this.off = [
      deps.events.on('round:committed', event => { void this.orchestrate(event.chatId, event); }),
      deps.events.on('recall:progress', event => {
        const session = this.sessions.get(event.chatId);
        if (session && event.active) session.rendered = session.delivered = undefined;
      }),
      // 整轮召回成功后，宿主也可以用版本号回执。仅预览或降级失败均不构成交付。
      deps.events.on('recall:updated', event => {
        const session = this.sessions.get(event.chatId);
        if (!session || session.delivered || !session.rendered || !('revId' in event) ||
          !event.revId || event.degradeReasons.length) return;
        const guide = session.runtime.adopted_oneshot_guide;
        if (guide?.id === session.rendered && guide.adopted_at_rev_id === event.revId) {
          session.delivered = { id: guide.id, receipt: event.revId };
        }
      }),
      deps.events.on('branch:changed', ({ chatId, reason, revId }) => {
        this.invalidateChat(chatId);
        const session = this.session(chatId);
        session.rendered = session.delivered = session.carry = undefined;
        if (reason === 'reset' || !revId) {
          session.runtime = newRuntime();
          session.committed.clear();
        } else {
          session.runtime.history = [];
          session.runtime.inspiration_candidates = [];
          discardDiscussionProposal(session.runtime);
          clearAdoptedGuide(session.runtime);
        }
        this.notify(chatId, revId);
      }),
      deps.events.on('world:mutated', ({ chatId }) => {
        if (this.sessions.has(chatId)) void this.enabled(chatId);
      }),
    ];
  }

  subscribe(listener: (chatId: string) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose() {
    this.off.forEach(stop => stop());
    this.listeners.clear();
    for (const id of this.sessions.keys()) this.invalidateChat(id);
    this.sessions.clear();
  }

  private session(chatId: string) {
    let session = this.sessions.get(chatId);
    if (!session) {
      session = { generation: 0, runtime: newRuntime(), committed: new Set() };
      this.sessions.set(chatId, session);
    }
    return session;
  }

  private notify(chatId: string, revId?: string | null) {
    for (const listener of this.listeners) listener(chatId);
    if (revId !== undefined) this.deps.onGuidanceUpdated?.(chatId, revId);
  }

  /** 开关或聊天被外部直接更改时可同步取消，异步写入前还会重新读取开关。 */
  invalidateChat(chatId: string) {
    const session = this.session(chatId);
    session.generation++;
    session.controller?.abort();
    session.controller = undefined;
  }

  notifyExternalReplacement(chatId: string) {
    this.invalidateChat(chatId);
    this.sessions.delete(chatId);
    this.notify(chatId);
  }

  notifyHostActivity(chatId: string) {
    if (!this.sessions.get(chatId)?.controller) return;
    this.invalidateChat(chatId);
    this.notify(chatId);
  }

  private async enabled(chatId: string) {
    const enabled = this.deps.getChatEnabled ? await this.deps.getChatEnabled(chatId)
      : (await this.deps.repo.getChat(chatId))?.switches.director_enabled === true;
    if (!enabled && this.sessions.get(chatId)?.controller) {
      this.invalidateChat(chatId);
      this.notify(chatId, null);
    }
    return enabled;
  }

  private async current(run: Run, checkFloor = false) {
    if (run.signal.aborted || !await this.enabled(run.chatId)) return false;
    if (checkFloor && run.header && await this.readFloor(run, run.header).catch(() => null) === null) return false;
    const chat = await this.deps.repo.getChat(run.chatId);
    return !run.signal.aborted && run.session.generation === run.generation && chat?.head_rev_id === run.revId;
  }

  private runtimeAt(session: Session, revId: string | null) {
    const guide = session.runtime.adopted_oneshot_guide;
    if (!guide || guide.adopted_at_rev_id === revId) return session.runtime;
    const replaced = session.delivered && session.delivered.id !== guide.id;
    if (!replaced && session.carry !== guide.id) return { ...session.runtime, adopted_oneshot_guide: null };
    guide.adopted_at_rev_id = revId;
    session.delivered = session.carry = undefined;
    return session.runtime;
  }

  // 私密原件只用于构造本地判定函数，不交给共创或正文。
  private async accessFor(chatId: string, revId: string | null, ledger: Ledger | null, signal?: AbortSignal) {
    if (!revId) return directorPublicAccess(ledger);
    const branch = await this.deps.reader.open({ chatId, revId, scope: 'god', signal });
    const revision = branch.getRevision();
    const { visible } = publicKnowledge(revision, branch.getChatMeta().comm_speed);
    return directorPublicAccess(ledger, revision.snapshot, visible);
  }

  async getSnapshot(chatId: string) {
    const enabled = await this.enabled(chatId);
    const revId = (await this.deps.repo.getChat(chatId))?.head_rev_id ?? null;
    const record = revId ? await this.deps.repo.resolveDirectorLedger(chatId, revId) : null;
    const ledger = record?.state ?? null;
    const session = this.session(chatId);
    const runtime = structuredClone(this.runtimeAt(session, revId));
    const state = ledger ?? createEmptyDirectorLedgerState();
    const onStage = computeOnStage(ledger, this.deps.getSettings(chatId), runtime, enabled, { inherited: record?.rev_id !== revId });
    return { chatId, revId, ledger, runtime, busy: !!session.controller, enabled, onStage, metrics: deriveDirectorMetrics(state) };
  }

  async getActiveMainPrompt(chatId: string, revId: string | null) {
    if (!await this.enabled(chatId) || (await this.deps.repo.getChat(chatId))?.head_rev_id !== revId) return '';
    const session = this.session(chatId);
    const generation = session.generation;
    const record = revId ? await this.deps.repo.resolveDirectorLedger(chatId, revId) : null;
    const ledger = record?.state ?? null;
    const access = await this.accessFor(chatId, revId, ledger);
    if (!await this.enabled(chatId) || (await this.deps.repo.getChat(chatId))?.head_rev_id !== revId ||
      generation !== session.generation) return '';
    const runtime = this.runtimeAt(session, revId);
    const settings = this.deps.getSettings(chatId);
    const options = { access, inherited: record?.rev_id !== revId };
    session.rendered = computeOnStage(ledger, settings, runtime, true, options).kind === '下令' &&
      access.visible(runtime.adopted_oneshot_guide?.text ?? '') ? runtime.adopted_oneshot_guide?.id : undefined;
    return renderDirectorMainPrompt(ledger, settings, runtime, true, options);
  }

  markOneShotDelivered(chatId: string, guideId: string, revId: string | null) {
    const session = this.session(chatId);
    const guide = session.runtime.adopted_oneshot_guide;
    if (guide?.id !== guideId || guide.adopted_at_rev_id !== revId || this.deps.getSettings(chatId).pause_injection) return false;
    session.delivered = { id: guideId, receipt: guideId };
    return true;
  }

  async consumeOneShotAfterMainGen(chatId: string, deliveredGuideId?: string | null) {
    const session = this.session(chatId);
    if (!deliveredGuideId || session.delivered?.receipt !== deliveredGuideId) return;
    const { id } = session.delivered;
    session.delivered = undefined;
    const guide = session.runtime.adopted_oneshot_guide;
    if (!guide) return;
    if (guide.id !== id) session.carry = guide.id;
    else {
      clearAdoptedGuide(session.runtime);
      this.notify(chatId, guide.adopted_at_rev_id);
    }
  }

  private trace(run: Run, note: string, error?: string): Runtime['last_trace'] {
    const at = Date.now();
    return {
      at, duration_ms: Math.max(0, at - run.started), rev_id: run.revId, floor: run.floor < 0 ? null : run.floor,
      on_stage: computeOnStage(run.ledger, run.settings, run.runtime, true).kind, used_lookup: run.usedLookup,
      injected_chars: renderDirectorMainPrompt(run.ledger, run.settings, run.runtime, true).length, note, error,
    };
  }

  private async perform(chatId: string, work: (run: Run) => Promise<DirectorCommandResult>,
    options: { event?: { revId: string; floor: number }; orchestration?: boolean; allowEmpty?: boolean;
      expectedRevId?: string | null } = {}): Promise<Result> {
    const { event, orchestration, expectedRevId } = options;
    this.invalidateChat(chatId);
    const session = this.session(chatId);
    const controller = session.controller = new AbortController();
    const generation = session.generation;
    const signal = controller.signal;
    let run: Run | undefined;
    try {
      if (!await this.enabled(chatId)) return failure('导演已关闭');
      const revId = (await this.deps.repo.getChat(chatId))?.head_rev_id;
      if (revId === undefined || (!revId && !options.allowEmpty) || (event && revId !== event.revId) || signal.aborted) return stale;
      if (expectedRevId !== undefined && expectedRevId !== revId) return failure('版本已变化，请刷新后重试');
      const record = revId ? await this.deps.repo.resolveDirectorLedger(chatId, revId) : null;
      if (signal.aborted) return stale;
      const ledger = record?.state ?? createEmptyDirectorLedgerState();
      const inherited = record?.rev_id !== revId;
      if (inherited) {
        if (orchestration) ledger.scene_count++;
        else ledger.directive = null;
      }
      run = {
        chatId, revId, generation, signal, session, ledger, inherited, runtime: structuredClone(this.runtimeAt(session, revId)),
        floor: event?.floor ?? -1, started: Date.now(), usedLookup: false, settings: this.deps.getSettings(chatId),
      };
      const originalGuide = run.runtime.adopted_oneshot_guide;
      this.notify(chatId);
      const result = await work(run);
      if (!await this.current(run, true)) return stale;
      if (!result.ok) return failure(result.message);
      if (result.ledger !== undefined) {
        if (!revId) return stale;
        const saved = await this.deps.repo.saveDirectorLedger({
          chat_id: chatId, rev_id: revId, schema_version: 1, updated_at: Date.now(), state: result.ledger,
        }, { expectedHeadRevId: revId, requireDirectorEnabled: true });
        if (!saved || !await this.current(run)) return stale;
        if (orchestration) session.committed.add(revId);
        if (result.ledger === null) {
          session.committed.clear();
          session.rendered = session.delivered = session.carry = undefined;
        }
      }
      if (result.runtime) {
        // 正文可在模型等待期间消费引导，旧副本不得使已用建议复活。
        if (originalGuide && result.runtime.adopted_oneshot_guide?.id === originalGuide.id &&
          session.runtime.adopted_oneshot_guide?.id !== originalGuide.id) clearAdoptedGuide(result.runtime);
        session.runtime = result.runtime;
      }
      if (result.needsReinject) this.notify(chatId, revId);
      return { ok: true, message: result.message };
    } catch {
      if (!run || signal.aborted || !await this.current(run, true)) return stale;
      const message = '导演操作失败，请检查模型连接、输出格式和版本';
      if (orchestration) {
        const breaker = session.runtime.circuit_breaker;
        breaker.failures++;
        breaker.last_failed_at = Date.now();
        breaker.last_error = message;
        breaker.auto_paused = breaker.failures >= CIRCUIT_BREAKER_THRESHOLD;
        session.runtime.last_trace = this.trace(run, '编排失败', message);
      }
      return failure(message);
    } finally {
      if (generation === session.generation) {
        session.controller = undefined;
        this.notify(chatId);
      }
    }
  }

  private async readFloor(run: Run, header: RevisionHeader) {
    if (!this.deps.getFloorContext) return '';
    const raw = await this.deps.getFloorContext(run.chatId, header);
    if (!raw || raw.matchesFloorContent === false || raw.floor !== header.floor ||
      raw.swipe_id !== header.swipe_id || raw.floor_content_hash !== header.floor_content_hash) return null;
    return raw.text;
  }

  private async sources(run: Run, revision: Revision) {
    const header = run.header = extractRevisionHeader(revision);
    const currentFloorText = await this.readFloor(run, header);
    if (currentFloorText === null) return null;
    const headers = await this.deps.repo.listRevisionHeaders(run.chatId);
    const ids = completeBranchIds(headers, header.rev_id);
    if (!ids) return null;
    const ancestors = new Map(headers.filter(h => ids.has(h.rev_id)).map(h => [h.rev_id, h]));
    return { revision: header, currentFloorText, ancestors, previous: evidenceRefsIn(run.ledger),
      lookupPublicMemoriesByIds: async (ids: readonly string[]) => {
        const view = await this.deps.reader.open({ chatId: run.chatId, revId: header.rev_id, scope: 'public', signal: run.signal });
        return view.lookupMemoriesByIds(ids);
      } };
  }

  private async complete(run: Run, branch: Branch, input: Parameters<typeof buildDirectorMessages>[0], temperature: number) {
    const call = this.deps.getLlmCaller(run.chatId);
    if (!await this.current(run)) return null;
    const request: DirectorLlmRequest = { messages: buildDirectorMessages(input), temperature, signal: run.signal };
    let first: DirectorLlmResponse;
    try {
      first = await call({ ...request, tools: [tool], tool_choice: 'auto' });
    } catch (error) {
      if (!toolRejected(error)) throw error;
      if (!await this.current(run, true)) return null;
      const plain = await call({ ...request, messages: buildDirectorMessages({ ...input, allowLookupTool: false }) });
      if (!await this.current(run)) return null;
      if (plain.tool_calls?.length) throw new Error('未开启查询');
      return parseDirectorOutput(plain.content);
    }
    if (!await this.current(run)) return null;
    if (!first.tool_calls?.length) return parseDirectorOutput(first.content);
    const [invocation] = first.tool_calls;
    if (first.tool_calls.length !== 1 || invocation.function.name !== tool.function.name) throw new Error('只允许一次查询');
    const args = lookup.parse(JSON.parse(invocation.function.arguments));
    run.usedLookup = true;
    const rows = args.memory_ids ? await branch.lookupMemoriesByIds(args.memory_ids)
      : (await branch.recallMemories({ query: args.query!, limit: 8 })).hits.map(h => h.memory);
    if (!await this.current(run)) return null;
    const last = await call({
      temperature: request.temperature, signal: run.signal, tool_choice: 'none',
      messages: [
        ...request.messages,
        { role: 'assistant', content: first.content, tool_calls: first.tool_calls, reasoning_content: first.reasoning_content },
        { role: 'tool', tool_call_id: invocation.id, content: JSON.stringify(memoryContext(rows, input.headers)) },
      ],
    });
    if (!await this.current(run)) return null;
    if (last.tool_calls?.length) throw new Error('重复查询');
    return parseDirectorOutput(last.content);
  }

  private orchestrate(chatId: string, event?: { revId: string; floor: number }) {
    return this.perform(chatId, async run => {
      const { ledger, settings, runtime, revId, signal } = run;
      if (!revId) return stale;
      if (ledger.ended || ledger.pending_death) return failure('等待玩家决定');
      if (event && (!settings.onboarded || !settings.auto_orchestrate)) return failure('自动编排已关闭');
      const breaker = runtime.circuit_breaker;
      if (breaker.auto_paused && Date.now() - (breaker.last_failed_at ?? 0) < CIRCUIT_BREAKER_COOLDOWN_MS) {
        return failure('连续失败，暂停十分钟');
      }
      const branch = await this.deps.reader.open({ chatId, revId, scope: 'god', signal });
      const revision = branch.getRevision();
      if (event && revision.floor !== event.floor) return stale;
      run.floor = revision.floor;
      if (event && (revision.story_order < settings.takeover_rounds ||
        revision.story_order % settings.interval_rounds !== 0)) return failure('未到编排轮次');
      const source = await this.sources(run, revision);
      if (!source) return stale;
      const [recentChronicles, mandatoryMemories, recalled] = await Promise.all([
        branch.getRecentChronicles(), branch.lookupMemoriesByIds(collectMandatoryEvidenceIds(ledger, settings)),
        branch.recallMemories({ query: source.currentFloorText || revision.snapshot.last_round_highlights.join('\n'), limit: 8 }),
      ]);
      const found = new Set(mandatoryMemories.map(m => m.memory_id));
      ledger.pending_evidence_ids = ledger.pending_evidence_ids.filter(id => !found.has(id));
      const needBookOutline = shouldGenerateBookOutline(ledger, settings, {
        storyOrder: revision.story_order, recentChronicles: recentChronicles.length,
      });
      const opening = !ledger.chapter || ledger.chapter.progress === '已完结';
      const note = runtime.player_note;
      const { reminders, cooldowns } = buildDirectorReminders(ledger, settings);
      const patch = await this.complete(run, branch, {
        ledger, settings, reminders, currentFloorText: source.currentFloorText,
        snapshot: revision.snapshot, recentChronicles, mandatoryMemories, recalledMemories: recalled.hits.map(h => h.memory),
        needBookOutline, playerNote: note.remaining_rounds ? note.text : '', allowLookupTool: true,
        currentRevision: source.revision, headers: source.ancestors,
      }, this.deps.temperatureOverride ?? (!settings.calm_mode && (needBookOutline || opening) ? 0.8 : 0.2));
      if (!patch) return stale;
      await verifyDraftEvidence([ledger, patch], { ...source, lookupMemoriesByIds: branch.lookupMemoriesByIds });
      const worldVisible = publicKnowledge(revision, branch.getChatMeta().comm_speed).visible;
      run.ledger = applyDirectorPatch(ledger, patch, {
        currentRevId: revId, settings, snapshot: revision.snapshot, worldVisible, inherited: run.inherited,
      });
      run.ledger.reminder_cooldowns = cooldowns;
      runtime.circuit_breaker = newRuntime().circuit_breaker;
      if (!run.session.committed.has(revId)) {
        if (note.remaining_rounds && --note.remaining_rounds === 0) note.text = '';
        if (note.snooze_rounds) note.snooze_rounds--;
      }
      runtime.last_trace = this.trace(run, '编排完成');
      return { ok: true, message: '编排完成', runtime, ledger: run.ledger, needsReinject: true };
    }, { event, orchestration: true });
  }

  runManualOrchestrate(chatId: string) {
    return this.orchestrate(chatId);
  }

  async runCommand(chatId: string, action: DirectorAction, opts?: { expectedRevId?: string | null }) {
    if (opts?.expectedRevId !== undefined && (await this.deps.repo.getChat(chatId))?.head_rev_id !== opts.expectedRevId) {
      return failure('版本已变化，请刷新后重试');
    }
    return this.perform(chatId, async run => {
      const { ledger, settings, runtime, revId, signal } = run;
      if (!revId) return stale;
      const view = action.type === 'resolve-death' && action.choice === '视角转移'
        ? await this.deps.reader.open({ chatId, revId, signal, scope: 'public' }) : null;
      if (action.type === 'set-foreshadow') {
        const branch = await this.deps.reader.open({ chatId, revId, signal, scope: 'god' });
        const source = await this.sources(run, branch.getRevision());
        if (!source) return stale;
        await verifyDraftEvidence(ledger.foreshadows.find(f => f.id === action.id),
          { ...source, lookupMemoriesByIds: branch.lookupMemoriesByIds });
      }
      return executeCommand(ledger, settings, runtime, revId, action, view?.getRevision().snapshot);
    }, opts);
  }

  private publicTurn(chatId: string, work: (args: Parameters<typeof generateCausalInspirations>[0]) => Promise<unknown>) {
    return this.perform(chatId, async run => {
      const { runtime, ledger, signal, settings, revId } = run;
      const branch = revId ? await this.deps.reader.open({ chatId, revId, scope: 'public', signal }) : null;
      const revision = branch?.getRevision();
      const publicChronicles = await branch?.getRecentChronicles(25) ?? [];
      const access = await this.accessFor(chatId, revId, ledger, signal);
      if (!await this.current(run)) return stale;
      await work({ runtime, ledger, settings, signal, publicSnapshot: revision?.snapshot ?? createEmptySnapshot(),
        publicChronicles, access, preWorld: !revId, playerRegionId: revision?.player_region_id,
        storyDay: revision?.story_day, storyOrder: revision?.story_order, llmCaller: this.deps.getLlmCaller(chatId),
        temperatureOverride: this.deps.temperatureOverride });
      return { ok: true, message: '已更新', runtime };
    }, { allowEmpty: true });
  }

  sendDiscussion(chatId: string, text: string) {
    discardDiscussionProposal(this.session(chatId).runtime);
    return this.publicTurn(chatId, input => runDiscussionTurn({ ...input, userMessage: text }));
  }

  generateInspirations(chatId: string, count = 3) {
    return this.publicTurn(chatId, input => generateCausalInspirations({ ...input, count }));
  }

  swapInspiration(chatId: string, id: string) {
    return this.publicTurn(chatId, input => swapSingleInspiration({ ...input, candidateId: id }));
  }

  private updateRuntime(chatId: string, edit: (runtime: Runtime, revId: string | null) => boolean | void) {
    return this.perform(chatId, async ({ runtime, revId }) => edit(runtime, revId) === false
      ? failure('内容已失效') : { ok: true, message: '已更新', runtime, needsReinject: true }, { allowEmpty: true });
  }

  confirmProposal(chatId: string) {
    return this.updateRuntime(chatId, confirmDiscussionProposal);
  }

  discardProposal(chatId: string) {
    return this.updateRuntime(chatId, discardDiscussionProposal);
  }

  adoptInspiration(chatId: string, id: string) {
    return this.updateRuntime(chatId, (runtime, revId) => adoptInspiration(runtime, id, revId));
  }

  snoozeInspirations(chatId: string, rounds: number) {
    return this.updateRuntime(chatId, runtime => snoozeInspirations(runtime, rounds));
  }

  clearAdoptedGuide(chatId: string) {
    return this.updateRuntime(chatId, clearAdoptedGuide);
  }
}
