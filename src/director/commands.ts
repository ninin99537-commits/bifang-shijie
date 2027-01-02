import { z } from 'zod';
import {
  DirectorActDirectiveSchema, DirectorArcSchema, DirectorConflictSchema,
  DirectorDeterrenceSchema, DirectorDilemmaSchema, DirectorForeshadowSchema,
  DirectorLedgerStateSchema, DirectorObligationSchema, DirectorRuntimeStateSchema,
  type DirectorLedgerState as Ledger, type DirectorRuntimeState as Runtime, type DirectorSettings, type WorldSnapshot,
} from '@/storage/schema';
import { evaluatePayoffGate, isTerminal } from './evidence';
import { OutlinePatchSchema } from './prompts';
import { clampChapterLength, computeObligationWindow, mergeBookOutline, recomputeForeshadowStats } from './rules';

export interface DirectorCommandResult {
  ok: boolean;
  message: string;
  ledger?: Ledger | null;
  runtime?: Runtime;
  needsReinject?: boolean;
}

type Draft = { ledger: Ledger; runtime: Runtime; settings: DirectorSettings; publicSnapshot?: WorldSnapshot };
const id = z.string().min(1);
const nonblank = z.string().trim().min(1);
const rounds = z.number().int().nonnegative();
const noInput = z.strictObject({}).optional();

function command<T extends z.ZodType>(
  schema: T, edit: (draft: Draft, payload: z.output<T>) => string | void,
  destination: 'ledger' | 'runtime' | 'clear' = 'ledger',
) {
  return (ledger: Ledger, settings: DirectorSettings, runtime: Runtime, payload?: unknown,
    publicSnapshot?: WorldSnapshot): DirectorCommandResult => {
    const input = schema.safeParse(payload);
    if (!input.success) return { ok: false, message: '输入不完整或格式有误' };
    const draft = { ledger: structuredClone(ledger), runtime: structuredClone(runtime), settings, publicSnapshot };
    try {
      const error = edit(draft, input.data);
      if (error) return { ok: false, message: error };
      const result: DirectorCommandResult = { ok: true, message: '已更新', needsReinject: destination !== 'runtime' };
      if (destination !== 'runtime') result.ledger = destination === 'clear' ? null : DirectorLedgerStateSchema.parse(draft.ledger);
      if (destination !== 'ledger') result.runtime = DirectorRuntimeStateSchema.parse(draft.runtime);
      return result;
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      return { ok: false, message: '修改后的内容不完整' };
    }
  };
}

export const cmdEditContract = command(z.strictObject({
  tone: nonblank.optional(), planned_scenes: rounds.positive().optional(),
  withdraw: id.optional(), restore: id.optional(),
  add: DirectorObligationSchema.pick({ id: true, dimension: true, target_id: true, label: true })
    .extend({ label: nonblank, window: DirectorObligationSchema.shape.window.optional() }).strict().optional(),
}).refine(p => Object.keys(p).length > 0), ({ ledger }, input) => {
  const c = ledger.chapter;
  if (!c || c.progress === '已完结') return '没有在编章节';
  const obligations = c.contract.obligations;
  const length = input.planned_scenes ?? c.planned_scenes;
  if (input.planned_scenes && clampChapterLength(c.weight, length) !== length) return '预计场数超出本章范围';
  if (input.withdraw && input.withdraw === input.restore) return '不能同时撤下和恢复同一项';
  for (const key of ['withdraw', 'restore'] as const) {
    if (!input[key]) continue;
    const o = obligations.find(row => row.id === input[key]);
    const withdraw = key === 'withdraw';
    if (!o || o.status !== (withdraw ? '顺延中' : '已撤下')) return '找不到可操作的义务';
    o.status = withdraw ? '已撤下' : '顺延中';
  }
  const bounds = computeObligationWindow(c.start_scene, length);
  if (input.add) {
    if (obligations.some(o => o.id === input.add!.id)) return '义务编号重复';
    obligations.push({ ...input.add, status: '顺延中', opened_chapter: c.number,
      first_picked_chapter: c.number, missed_chapters: 0, window: input.add.window ?? bounds });
  }
  const active = obligations.filter(o => o.status === '顺延中');
  if (active.length > 3) return '每章最多同时保留三项义务';
  if (active.some((o, i) => active.some((p, j) => i !== j && o.dimension === p.dimension && o.target_id === p.target_id))) {
    return '同一目标已有义务';
  }
  if (length !== c.planned_scenes) for (const o of active) o.window = bounds;
  c.planned_scenes = length;
  c.tone = input.tone ?? c.tone;
  return;
});

export const cmdEditDirective = command(DirectorActDirectiveSchema
  .pick({ beat: true, hard_requirements: true, must_happen: true, avoid_list: true }).partial().strict(),
({ ledger, settings }, patch) => {
  if (!ledger.directive || settings.calm_mode) return '当前无可编辑指令';
  Object.assign(ledger.directive, patch, { skipped: false });
  return;
});

export const cmdSkipAct = command(noInput, ({ ledger, settings }) => {
  if (settings.calm_mode || !ledger.directive) return '平静模式或没有可跳过的指令';
  ledger.directive.skipped = true;
  return;
});

export const cmdEditForeshadowStatus = command(z.strictObject({
  id: DirectorForeshadowSchema.shape.id, status: DirectorForeshadowSchema.shape.status,
  currentRevId: id.optional(),
}), ({ ledger }, input) => {
  const f = ledger.foreshadows.find(row => row.id === input.id);
  if (!f) return '未找到伏笔';
  const refs = f.payoff_evidence;
  if (f.status !== input.status && isTerminal(f.status) &&
    !refs.some(r => r.status === '已核' && r.rev_id === input.currentRevId)) return '改写终态需要本轮已核证据';
  if (input.status === '已引爆' && !evaluatePayoffGate(f, refs, input.currentRevId ?? '')) return '兑现证据不足';
  f.status = input.status;
  recomputeForeshadowStats(ledger);
  return;
});

export const cmdEditConflictStage = command(DirectorConflictSchema.pick({ id: true, stage: true }).strict(),
  ({ ledger }, p) => {
    const row = ledger.conflicts.find(c => c.id === p.id);
    if (!row) return '未找到冲突';
    row.stage = p.stage;
    return;
  });

export const cmdEditArcStage = command(DirectorArcSchema.pick({ entity_id: true, stage: true }).strict(),
  ({ ledger }, p) => {
    const row = ledger.arcs.find(a => a.entity_id === p.entity_id);
    if (!row) return '未找到人物弧';
    row.stage = p.stage;
    return;
  });

export const cmdEditDilemmaStatus = command(DirectorDilemmaSchema.pick({ id: true, status: true }).strict(),
  ({ ledger }, p) => {
    const row = ledger.dilemmas.find(d => d.id === p.id);
    if (!row) return '未找到两难';
    row.status = p.status;
    return;
  });

export const cmdEditDeterrenceStatus = command(DirectorDeterrenceSchema.pick({ id: true, status: true }).strict(),
  ({ ledger }, p) => {
    const row = ledger.deterrences.find(d => d.id === p.id);
    if (!row) return '未找到威慑';
    row.status = p.status;
    return;
  });

export const cmdEditBookOutline = command(OutlinePatchSchema, ({ ledger }, patch) => {
  ledger.book_outline = mergeBookOutline(ledger.book_outline, {
    generated_scene: ledger.book_outline?.generated_scene ?? ledger.scene_count, ...patch, manual_override: true,
  });
});

export const cmdChooseDeathOption = command(z.strictObject({
  choice: z.enum(['视角转移', '世界观内复活', '剧终结算']), successor_entity_id: id.optional(),
}), ({ ledger, settings, publicSnapshot }, p) => {
  if (!ledger.pending_death) return '当前没有待决死亡';
  if (p.choice === '视角转移' && (p.successor_entity_id === (ledger.successor_entity_id ?? 'PLAYER') ||
    !publicSnapshot?.entities.some(e => e.entity_id === p.successor_entity_id && e.kind === 'npc' &&
      e.status === 'active' && e.visibility !== 'secret'))) return '请选择新的在场人物';
  if (settings.protected_entity_ids.includes(ledger.successor_entity_id ?? 'PLAYER') && p.choice !== '世界观内复活') {
    return '受保护人物不可死亡';
  }
  ledger.pending_death = false;
  ledger.death_choice = p.choice;
  if (p.choice === '视角转移') ledger.successor_entity_id = p.successor_entity_id!;
  ledger.ended = p.choice === '剧终结算';
  return;
});

export const cmdRequestFinale = command(noInput, ({ ledger }) => {
  if (ledger.ended || ledger.finale_step || ledger.pending_death) return '当前不能发起终局';
  ledger.finale_requested = true;
  return;
});

export const cmdConfirmFinale = command(noInput, ({ ledger }) => {
  if (ledger.finale_step) return;
  if (!ledger.finale_requested || ledger.ended || ledger.pending_death) return '请先发起终局';
  ledger.finale_step = 1;
  ledger.finale_requested = false;
  return;
});

export const cmdClearFinale = command(noInput, ({ ledger }) => {
  ledger.finale_requested = false;
  ledger.finale_step = 0;
  if (ledger.death_choice !== '剧终结算') ledger.ended = false;
});

export const cmdSetPlayerNote = command(z.strictObject({
  text: z.string(), remaining_rounds: rounds.optional(), snooze_rounds: rounds.optional(),
}), ({ runtime }, p) => {
  runtime.player_note = { text: p.text, remaining_rounds: p.text ? p.remaining_rounds ?? 1 : 0,
    snooze_rounds: p.snooze_rounds ?? runtime.player_note.snooze_rounds, version: runtime.player_note.version + 1 };
}, 'runtime');

export const cmdResetCircuitBreaker = command(noInput, ({ runtime }) => {
  runtime.circuit_breaker = DirectorRuntimeStateSchema.parse({}).circuit_breaker;
}, 'runtime');

export const cmdClearLedger = command(noInput, draft => {
  draft.runtime = DirectorRuntimeStateSchema.parse({});
}, 'clear');

export type DirectorAction =
  | { type: 'edit-chapter' | 'edit-directive' | 'edit-outline'; patch: unknown }
  | { type: 'add-obligation'; obligation: Pick<z.infer<typeof DirectorObligationSchema>, 'dimension' | 'target_id' | 'label' | 'window'> }
  | { type: 'set-obligation'; id: string; status: '顺延中' | '已撤下' }
  | { type: 'set-foreshadow'; id: number; status: string }
  | { type: 'set-conflict'; id: string; stage: string }
  | { type: 'set-arc'; entityId: string; stage: string }
  | { type: 'set-dilemma' | 'set-deterrence'; id: string; status: string }
  | { type: 'resolve-death'; choice: string; successorId?: string }
  | { type: 'save-note'; text: string; remaining_rounds: number }
  | { type: 'request-finale' | 'end-story' | 'reopen-story' | 'skip-directive' | 'reset-breaker' | 'clear-ledger' };

export function executeCommand(ledger: Ledger, settings: DirectorSettings, runtime: Runtime, revId: string,
  action: DirectorAction, publicSnapshot?: WorldSnapshot) {
  const args = [ledger, settings, runtime] as const;
  switch (action.type) {
    case 'edit-chapter': return cmdEditContract(...args, action.patch);
    case 'edit-directive': return cmdEditDirective(...args, action.patch);
    case 'edit-outline': return cmdEditBookOutline(...args, action.patch);
    case 'skip-directive': return cmdSkipAct(...args);
    case 'add-obligation': return cmdEditContract(...args, { add: { ...action.obligation,
      id: action.obligation.dimension + ':' + action.obligation.target_id } });
    case 'set-obligation': return cmdEditContract(...args,
      action.status === '顺延中' ? { restore: action.id } : action.status === '已撤下' ? { withdraw: action.id } : {});
    case 'set-foreshadow': return cmdEditForeshadowStatus(...args,
      { id: action.id, status: action.status, currentRevId: revId });
    case 'set-conflict': return cmdEditConflictStage(...args, { id: action.id, stage: action.stage });
    case 'set-arc': return cmdEditArcStage(...args, { entity_id: action.entityId, stage: action.stage });
    case 'set-dilemma': return cmdEditDilemmaStatus(...args, { id: action.id, status: action.status });
    case 'set-deterrence': return cmdEditDeterrenceStatus(...args, { id: action.id, status: action.status });
    case 'resolve-death': return cmdChooseDeathOption(...args,
      { choice: action.choice, successor_entity_id: action.successorId }, publicSnapshot);
    case 'request-finale': return cmdRequestFinale(...args);
    case 'end-story': return cmdConfirmFinale(...args);
    case 'reopen-story': return cmdClearFinale(...args);
    case 'save-note': return cmdSetPlayerNote(...args, { text: action.text, remaining_rounds: action.remaining_rounds });
    case 'reset-breaker': return cmdResetCircuitBreaker(...args);
    case 'clear-ledger': return cmdClearLedger(...args);
  }
}
