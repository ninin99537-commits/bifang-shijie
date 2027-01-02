import { z } from 'zod';

const id = z.string().min(1);
const count = z.number().int().nonnegative();
const positive = z.number().int().positive();
const texts = z.array(z.string());
const targetId = z.union([id, positive]);

export const DirectorTierSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export const DirectorPresetSchema = z.enum(['light', 'standard', 'strict']);
export const DirectorGenreSchema = z.enum([
  '不限', '密室困局', '远行寻物', '许愿的代价', '无妄之灾', '人生转折',
  '冤家搭档', '查案追凶', '装傻反杀', '规矩压人', '能力惹祸',
]);
export const DirectorBeatSchema = z.enum(['受挫', '小胜', '阴影', '反转', '兑现伏笔', '高潮', '余波', '日常']);
export const DirectorWaveSchema = z.enum(['蓄势', '转折', '收势']);
export const DirectorOnStageKindSchema = z.enum(['下令', '只红线', '平静', '冷启动', '待决死亡', '已剧终', '关闭', '跳过']);

export const DirectorEvidenceRefSchema = z.object({
  memory_id: id, rev_id: id, floor: count, swipe_id: count,
  floor_content_hash: z.string(), quote: z.string(), summary: z.string(),
  status: z.enum(['已核', '待核']), pending_reason: z.string().optional(),
  is_public: z.boolean().optional(),
});
const evidence = z.array(DirectorEvidenceRefSchema).default([]);

export const DirectorTruthSchema = z.object({
  id, content: z.string(), revealed: z.boolean().default(false), evidence,
});
export const DirectorBookOutlineSchema = z.object({
  tone: z.string(), core_question: z.string(), desire: z.string(), b_line: z.string(),
  vulnerabilities: texts.max(6), mirror: z.string().optional(),
  truths: z.array(DirectorTruthSchema).default([]),
  character_subplots: z.array(z.object({ entity_id: id, content: z.string() })).default([]),
  generated_scene: count, manual_override: z.boolean().optional(),
});

export const DirectorObligationSchema = z.object({
  id, dimension: z.enum(['伏笔', '命运', '冲突', '两难']), target_id: targetId, label: z.string(),
  window: z.object({ min_scene: count, max_scene: count }).refine(w => w.min_scene <= w.max_scene),
  status: z.enum(['顺延中', '已达成', '已撤下']),
  opened_chapter: positive, first_picked_chapter: positive.nullable(), missed_chapters: count,
});
export const DirectorChapterSchema = z.object({
  number: positive, theme: z.string(), tone: z.string(), planned_climax: z.string(),
  progress: z.enum(['铺垫', '推进', '收束', '已完结']), weight: z.enum(['日常', '推进', '重量级']),
  planned_scenes: positive, start_scene: count, acts: texts, current_act: count,
  midpoint: z.object({ kind: z.enum(['假胜利', '假失败', '']), content: z.string(), passed: z.boolean() }),
  contract: z.object({
    wave: DirectorWaveSchema, obligations: z.array(DirectorObligationSchema), review_note: z.string().optional(),
  }),
});

export const DirectorForeshadowSchema = z.object({
  id: positive, public_hook: z.string().min(1), private_truth: z.string(),
  span: z.enum(['短', '中', '长']),
  status: z.enum(['埋下', '潜伏', '发酵', '待兑现', '已引爆', '已消亡']),
  target_window: z.object({ min_chapter: positive, max_chapter: positive })
    .refine(w => w.min_chapter <= w.max_chapter).optional(),
  postpone_to_chapter: positive.optional(), postpone_reason: z.string().optional(),
  linked_conflict_id: id.optional(), linked_clue_id: id.optional(), linked_entity_ids: z.array(id).default([]),
  payoff_conditions: texts.default([]), candidate_payoffs: texts.default([]), misdirection: z.string().optional(),
  planting_evidence: evidence, echo_evidence: evidence, payoff_evidence: evidence,
  extinction_reason: z.string().optional(),
  planted_chapter: positive, planted_scene: count, last_progress_chapter: positive, last_progress_scene: count,
});
export const DirectorConflictSchema = z.object({
  id, name: z.string(), opponent: z.string(), stakes: z.string(), intensity: positive.max(10),
  stage: z.enum(['铺垫', '升级', '僵持', '决战', '收束', '已收档']),
  next_move: z.string(), linked_thread_id: id.optional(), deterred_low_tier: z.boolean().optional(),
  pushback_count: count, last_rival_scene: count, stage_evidence: evidence,
});
export const DirectorArcSchema = z.object({
  entity_id: id, name: z.string(), flaw: z.string(), stage: z.enum(['初始', '裂缝', '挣扎', '抉择', '蜕变', '闭环']),
  next_catalyst: z.string(),
  betrayal_crack: z.object({
    trigger: z.string(), stage: z.enum(['潜伏', '动摇', '逼近临界', '已倒戈', '已化解']), evidence,
  }).optional(),
  stage_evidence: evidence,
});
export const DirectorDilemmaSchema = z.object({
  id, name: z.string(), subject_id: id, pressure_source: z.string(), option_a: z.string(), option_b: z.string(),
  status: z.enum(['酝酿', '摊牌', '已抉择', '已消解']), outcome: z.string().optional(), created_scene: count,
});
export const DirectorDeterrenceSchema = z.object({
  id, name: z.string(), status: z.enum(['生效', '动摇', '失效']),
  low_tier_scope: z.string(), high_tier_exposure: z.string().optional(),
});
export const DirectorActDirectiveSchema = z.object({
  directive_id: id, beat: DirectorBeatSchema, beat_finished: z.boolean(), tier: DirectorTierSchema,
  must_happen: z.object({
    content: z.string(), timing: z.enum(['已为真', '将发生']), offscreen: z.boolean(), if_evaded: z.string().optional(),
  }).nullish(),
  hard_requirements: texts, public_reveals: texts, avoid_list: texts,
  deterrence_note: z.string().optional(), skipped: z.boolean().optional(),
});
export const DirectorCostSchema = z.object({ scene: count, content: z.string(), evidence });
export const DirectorReversalSchema = z.object({ scene: count, setup: z.string(), outcome: z.string(), evidence });
export const DirectorVerificationSchema = z.object({
  directive_id: id, fulfilled: z.boolean(), note: z.string(), evidence,
});

// 已归档的伏笔仍计入本分支的总数。无需另存比例或可回退的计数器。
const foreshadowStats = z.object({
  planted_ids: z.array(positive), paid_off_ids: z.array(positive), extinct_ids: z.array(positive),
}).refine(({ planted_ids, paid_off_ids, extinct_ids }) => {
  const open = new Set(planted_ids);
  return planted_ids.every((key, i) => i === 0 || key > planted_ids[i - 1]) &&
    [...paid_off_ids, ...extinct_ids].every(key => open.delete(key));
});

export const DirectorLedgerStateSchema = z.object({
  book_outline: DirectorBookOutlineSchema.nullable().default(null),
  chapter: DirectorChapterSchema.nullable().default(null),
  last_midpoint_kind: z.enum(['假胜利', '假失败', '']).default(''),
  archived_chapters: z.array(DirectorChapterSchema).default([]),
  foreshadows: z.array(DirectorForeshadowSchema).default([]),
  foreshadow_stats: foreshadowStats.default(() => ({ planted_ids: [], paid_off_ids: [], extinct_ids: [] })),
  conflicts: z.array(DirectorConflictSchema).default([]),
  arcs: z.array(DirectorArcSchema).default([]),
  dilemmas: z.array(DirectorDilemmaSchema).default([]),
  deterrences: z.array(DirectorDeterrenceSchema).default([]),
  directive: DirectorActDirectiveSchema.nullable().default(null),
  costs: z.array(DirectorCostSchema).default([]),
  reversals: z.array(DirectorReversalSchema).default([]),
  verification: DirectorVerificationSchema.nullable().default(null),
  finale_requested: z.boolean().default(false), finale_step: count.max(5).default(0),
  ended: z.boolean().default(false), pending_death: z.boolean().default(false),
  death_choice: z.string().nullable().default(null), successor_entity_id: id.nullable().default(null),
  reminder_cooldowns: z.record(id, count).default({}), pending_evidence_ids: z.array(id).default([]),
  scene_count: count.default(0), quiet_scenes: count.default(0), costless_win_streak: count.default(0),
  retry_count: count.default(0), tension: count.default(0),
}).refine(({ foreshadows, foreshadow_stats }) => {
  const ids = new Set(foreshadow_stats.planted_ids);
  return foreshadows.every(f => ids.delete(f.id));
}, '伏笔编号重复或未登记');

/** 只沿当前分支比较。归档可移出明细，编号仍保留，不能再分给另一条伏笔。 */
export function continuesDirectorLedger(previous: DirectorLedgerState | null, next: DirectorLedgerState | null) {
  if (!previous || !next) return true;
  const planted = previous.foreshadow_stats.planted_ids;
  if (!planted.every((id, i) => next.foreshadow_stats.planted_ids[i] === id)) return false;
  const last = planted.at(-1) ?? 0;
  const hooks = new Map(previous.foreshadows.map(f => [f.id, f.public_hook]));
  return next.foreshadows.every(f => f.id > last || hooks.get(f.id) === f.public_hook);
}

export const DirectorLedgerRecordSchema = z.object({
  chat_id: id, rev_id: id, schema_version: z.literal(1).default(1), updated_at: z.number(),
  state: DirectorLedgerStateSchema.nullable(),
  reset_boundary: z.boolean().optional(),
});

export interface DirectorLedgerSaveOptions {
  expectedHeadRevId?: string | null;
  requireDirectorEnabled?: boolean;
}

export function createEmptyDirectorLedgerState(): DirectorLedgerState {
  return DirectorLedgerStateSchema.parse({});
}

type LedgerRevision = { rev_id: string; parent_rev_id: string | null };

/** 备份和同步均在版本链完整性校验后调用。 */
export function validDirectorLedgers(
  rows: readonly DirectorLedgerRecord[], chatId: string, revIds: ReadonlySet<string>,
  revisions: readonly LedgerRevision[],
) {
  if (!rows.length) return true;
  if (rows.some(row => row.chat_id !== chatId || !revIds.has(row.rev_id))) return false;
  const byId = new Map(rows.map(row => [row.rev_id, row]));
  return byId.size === rows.length && validLedgerLinks(byId, revisions);
}

/** 每条账本只继承最近一条。补写旧楼时，同时检查所有以它为最近祖先的后续账本。 */
function validLedgerLinks(
  byId: ReadonlyMap<string, DirectorLedgerRecord>, revisions: readonly LedgerRevision[], changedId?: string,
) {
  const parents = new Map(revisions.map(r => [r.rev_id, r.parent_rev_id]));
  for (const row of byId.values()) {
    if (row.state === null || row.reset_boundary) continue;
    let parent = parents.get(row.rev_id);
    const path: string[] = [];
    while (parent && !byId.has(parent)) {
      if (path.length >= parents.size) return false;
      path.push(parent);
      parent = parents.get(parent);
    }
    for (const id of path) parents.set(id, parent ?? null);
    if (changedId && row.rev_id !== changedId && parent !== changedId) continue;
    if (parent && !continuesDirectorLedger(byId.get(parent)!.state, row.state)) return false;
  }
  return true;
}

/** 同楼重建会覆盖清空行，因此新账本和后续原地编辑都要保留重置边界。 */
function withResetBoundary(previous: DirectorLedgerRecord | undefined, incoming: DirectorLedgerRecord) {
  return incoming.state && !incoming.reset_boundary && (previous?.state === null || previous?.reset_boundary)
    ? { ...incoming, reset_boundary: true } : incoming;
}

export function canWriteDirectorLedger(
  rows: readonly DirectorLedgerRecord[], revisions: readonly LedgerRevision[], incoming: DirectorLedgerRecord,
) {
  if (!revisions.some(r => r.rev_id === incoming.rev_id)) return false;
  const byId = new Map(rows.map(row => [row.rev_id, row]));
  const previous = byId.get(incoming.rev_id);
  // 既有边界仅隔开祖先，不能让同楼后续并发编辑反复重置已公开的伏笔。
  const newReset = incoming.reset_boundary && !previous?.reset_boundary;
  if (!newReset && !continuesDirectorLedger(previous?.state ?? null, incoming.state)) return false;
  byId.set(incoming.rev_id, withResetBoundary(previous, incoming));
  return validLedgerLinks(byId, revisions, incoming.rev_id);
}

export function prepareDirectorLedgerWrite(
  rows: readonly DirectorLedgerRecord[], revisions: readonly LedgerRevision[], incoming: DirectorLedgerRecord,
) {
  if (!canWriteDirectorLedger(rows, revisions, incoming)) {
    if (!revisions.some(r => r.rev_id === incoming.rev_id)) throw new Error('导演账本版本不属于当前聊天');
    throw new Error('不能改写伏笔编号或公开内容');
  }
  return withResetBoundary(rows.find(r => r.rev_id === incoming.rev_id), incoming);
}

export const DirectorSettingsSchema = z.object({
  tier: DirectorTierSchema.default(2), preset: DirectorPresetSchema.default('standard'),
  genre: DirectorGenreSchema.default('不限'), auto_orchestrate: z.boolean().default(true),
  takeover_rounds: count.default(0), interval_rounds: positive.default(1),
  calm_mode: z.boolean().default(false), pause_injection: z.boolean().default(false),
  red_lines: texts.default([]), protected_entity_ids: z.array(id).default([]),
  spoiler_hide_secrets: z.boolean().default(true), onboarded: z.boolean().default(false),
  persona_prompt: z.string().default(''),
});
export const DirectorDiscussionStateSchema = z.object({
  history: z.array(z.object({
    id, role: z.enum(['user', 'assistant']), reply: z.string(), summary: z.string(), at: z.number(),
  })).default([]),
  pending_proposal: z.object({ message_id: id, summary: z.string() }).nullable().default(null),
});
export const DirectorInspirationStateSchema = z.object({
  inspiration_candidates: z.array(z.object({
    id, category: z.string(), title: z.string(), suggestion: z.string(), public_reason: z.string(),
  })).default([]),
  recent_inspiration_categories: z.array(texts).default([]),
});
export const DirectorRuntimeStateSchema = z.object({
  ...DirectorDiscussionStateSchema.shape,
  ...DirectorInspirationStateSchema.shape,
  adopted_oneshot_guide: z.object({
    id, text: z.string(), source: z.enum(['discussion', 'inspiration']), adopted_at_rev_id: id.nullable(),
  }).nullable().default(null),
  player_note: z.object({
    text: z.string().default(''), remaining_rounds: count.default(0), snooze_rounds: count.default(0),
    version: count.default(0),
  }).prefault({}),
  circuit_breaker: z.object({
    failures: count.default(0), last_error: z.string().default(''), last_failed_at: z.number().nullable().default(null),
    auto_paused: z.boolean().default(false),
  }).prefault({}),
  last_trace: z.object({
    at: z.number(), duration_ms: z.number().nonnegative(), rev_id: id.nullable(), floor: count.nullable(),
    on_stage: DirectorOnStageKindSchema, used_lookup: z.boolean(), injected_chars: count,
    note: z.string(), error: z.string().optional(),
  }).optional(),
});

export type DirectorTier = z.infer<typeof DirectorTierSchema>;
export type DirectorPreset = z.infer<typeof DirectorPresetSchema>;
export type DirectorGenre = z.infer<typeof DirectorGenreSchema>;
export type DirectorBeat = z.infer<typeof DirectorBeatSchema>;
export type DirectorWave = z.infer<typeof DirectorWaveSchema>;
export type DirectorOnStageKind = z.infer<typeof DirectorOnStageKindSchema>;
export type DirectorEvidenceRef = z.infer<typeof DirectorEvidenceRefSchema>;
export type DirectorTruth = z.infer<typeof DirectorTruthSchema>;
export type DirectorBookOutline = z.infer<typeof DirectorBookOutlineSchema>;
export type DirectorObligation = z.infer<typeof DirectorObligationSchema>;
export type DirectorChapter = z.infer<typeof DirectorChapterSchema>;
export type DirectorForeshadow = z.infer<typeof DirectorForeshadowSchema>;
export type DirectorConflict = z.infer<typeof DirectorConflictSchema>;
export type DirectorArc = z.infer<typeof DirectorArcSchema>;
export type DirectorDilemma = z.infer<typeof DirectorDilemmaSchema>;
export type DirectorDeterrence = z.infer<typeof DirectorDeterrenceSchema>;
export type DirectorActDirective = z.infer<typeof DirectorActDirectiveSchema>;
export type DirectorCost = z.infer<typeof DirectorCostSchema>;
export type DirectorReversal = z.infer<typeof DirectorReversalSchema>;
export type DirectorVerification = z.infer<typeof DirectorVerificationSchema>;
export type DirectorLedgerState = z.infer<typeof DirectorLedgerStateSchema>;
export type DirectorLedgerRecord = z.infer<typeof DirectorLedgerRecordSchema>;
export type DirectorSettings = z.infer<typeof DirectorSettingsSchema>;
export type DirectorDiscussionState = z.infer<typeof DirectorDiscussionStateSchema>;
export type DirectorInspirationState = z.infer<typeof DirectorInspirationStateSchema>;
export type DirectorRuntimeState = z.infer<typeof DirectorRuntimeStateSchema>;
