import {
  continuesDirectorLedger, DirectorArcSchema, DirectorBookOutlineSchema, DirectorChapterSchema, DirectorForeshadowSchema,
  DirectorLedgerStateSchema, DirectorSettingsSchema, type DirectorBeat, type DirectorBookOutline,
  type DirectorChapter, type DirectorConflict, type DirectorGenre, type DirectorEvidenceRef,
  type DirectorLedgerState as Ledger, type DirectorObligation as Obligation, type DirectorSettings,
  type DirectorTier, type DirectorVerification, type DirectorWave, type WorldSnapshot,
} from '@/storage/schema';
import { directorPublicAccess, evaluateForeshadowWindow, evaluatePayoffGate, evidenceRefsIn, isTerminal,
  type DirectorAccess } from './evidence';
import type { DirectorModelOutput } from './prompts';

export const TIER_RULES: Record<DirectorTier, string> = {
  1: '轻松日常。允许纯粹快乐、持续低张力和无代价连胜。只给可选机会，不催促重试，不安排对手升级、背叛或死亡施压。',
  2: '平稳叙事。允许温暖慢热，以温和取舍推动关系，不主动安排死亡。对手反扑两次就让步，不再纠缠。',
  3: '跌宕起伏。允许真实挫折与反转。受挫、冲突收束或伏笔兑现后，允许 1–2 场纯粹的正向情感回报与喘息，不追讨琐碎代价。',
  4: '残酷。让高风险、时限和对手反制产生真实后果。艰难取胜后留下可感的微光，让救下的人或守住的东西确实留下来。',
};
export const GENRE_FLAVOR: Record<Exclude<DirectorGenre, '不限'>, string> = {
  密室困局: '封闭空间里的互信｜最后一把钥匙由谁保管？',
  远行寻物: '旅途改变所求｜有一站让旅伴找到了留下的理由。',
  许愿的代价: '愿望如愿兑现｜谁的日常从此被改变？',
  无妄之灾: '普通人应对突变｜平常的小手艺成了救人的本事。',
  人生转折: '旧习惯撞上新生活｜第一次独自完成两人惯做的事。',
  冤家搭档: '互补却互不服气｜把最在意的事交给对方办。',
  查案追凶: '真相经得起复查｜同一物证让两份诚实证词同时成立。',
  装傻反杀: '借轻视争取主动｜让对手自己签下先前不肯认的承诺。',
  规矩压人: '制度与人情角力｜让执行者也必须按同一条规矩办事。',
  能力惹祸: '力量改变关系｜一次善意出手让旁人从此依赖它。',
};
export const BEAT_DELTA: Record<DirectorBeat, number> = {
  受挫: 2, 小胜: -1, 阴影: 1, 反转: 3, 兑现伏笔: 2, 高潮: 4, 余波: -3, 日常: 0,
};
export const FINALE_STEPS = ['召集', '检验方案', '回应结果', '落定选择', '落幕'];

export function shouldGenerateBookOutline(
  ledger: Ledger, settings: DirectorSettings, worldContext: { storyOrder: number; recentChronicles: number },
) {
  if (ledger.book_outline || ledger.ended || ledger.finale_requested || ledger.finale_step) return false;
  const rich = worldContext.recentChronicles >= 5 || worldContext.storyOrder >= 8;
  return rich || ledger.scene_count >= Math.max(2, settings.takeover_rounds);
}

type OutlinePatch = Partial<Omit<DirectorBookOutline, 'truths'>> & {
  truths?: (Partial<DirectorBookOutline['truths'][number]> & { id: string })[];
};
export function mergeBookOutline(prev: DirectorBookOutline | null, patch: OutlinePatch): DirectorBookOutline {
  const truths = new Map(prev?.truths.map(t => [t.id, t]));
  for (const t of patch.truths ?? []) {
    const old = truths.get(t.id);
    truths.set(t.id, { content: '', evidence: [], ...old, ...t, revealed: !!(old?.revealed || t.revealed) });
  }
  return DirectorBookOutlineSchema.parse({
    ...prev, ...patch, truths: [...truths.values()], manual_override: prev?.manual_override || patch.manual_override,
    vulnerabilities: (patch.vulnerabilities ?? prev?.vulnerabilities ?? []).filter((_, i) => i < 6),
  });
}

export function clampChapterLength(weight: DirectorChapter['weight'], planned: number) {
  const [min, max] = { 日常: [8, 12], 推进: [12, 18], 重量级: [18, 26] }[weight];
  return Math.min(max, Math.max(min, Math.round(planned)));
}

export function computeObligationWindow(startScene: number, plannedScenes: number) {
  return {
    min_scene: startScene + Math.ceil(plannedScenes * 0.30),
    max_scene: startScene + Math.floor(plannedScenes * 0.85),
  };
}

const active = (o: Obligation) => o.status === '顺延中';
const keyOf = (o: Pick<Obligation, 'dimension' | 'target_id'>) => JSON.stringify([o.dimension, o.target_id]);

export function publicObligation(o: Obligation, ledger: Ledger, access: DirectorAccess, tier: DirectorTier) {
  const id = o.target_id;
  if (!access.visible(o.label) || (typeof id === 'string' && !access.visible(id))) return false;
  switch (o.dimension) {
    case '命运': return !ledger.arcs.some(a => a.entity_id === id && (!access.hasId(a.entity_id) || a.stage === '闭环'));
    case '冲突': return tier !== 1 && !ledger.conflicts.some(c => c.id === id &&
      (c.stage === '已收档' || c.deterred_low_tier || (tier === 2 && c.pushback_count >= 2)));
    case '两难': return !ledger.dilemmas.some(d => d.id === id && !access.visible(d.subject_id));
    case '伏笔': return !ledger.foreshadows.some(f => f.id === id &&
      (isTerminal(f.status) || !f.linked_entity_ids.every(access.hasId) ||
        evaluateForeshadowWindow(f, ledger.chapter?.number ?? 1) === 'premature'));
  }
}

export function buildChapterContract(ledger: Ledger, snapshot: WorldSnapshot, startScene: number,
  tier: DirectorTier = 2, access = directorPublicAccess(ledger, snapshot)): DirectorChapter['contract'] {
  const chapter = ledger.chapter;
  if (!chapter) return { wave: '蓄势', obligations: [] };
  const bounds = computeObligationWindow(startScene, chapter.planned_scenes);
  const last = ledger.archived_chapters.at(-1)?.contract.obligations ?? [];
  const candidates = new Map<string, { item: Obligation; priority: number }>();
  const add = (dimension: Obligation['dimension'], target_id: string | number, label: string,
    priority: number, opened = chapter.number, scene = startScene) => {
    const key = keyOf({ dimension, target_id });
    const carry = last.find(o => keyOf(o) === key);
    if (carry && !active(carry)) return;
    const starved = chapter.number - (carry?.opened_chapter ?? opened) >= 3 || startScene - scene >= 40;
    candidates.set(key, {
      priority: (starved ? 300 : carry ? 200 : 0) + priority,
      item: {
        id: dimension + ':' + target_id, dimension, target_id, label, opened_chapter: opened,
        missed_chapters: 0, status: '顺延中', ...carry,
        first_picked_chapter: carry?.first_picked_chapter ?? chapter.number, window: bounds,
      },
    });
  };
  for (const f of ledger.foreshadows) {
    const state = evaluateForeshadowWindow(f, chapter.number);
    if (state !== 'closed' && state !== 'premature') {
      add('伏笔', f.id, f.public_hook, { overdue: 60, due: 50, dormant: 35, open: 10 }[state],
        f.planted_chapter, f.planted_scene);
    }
  }
  for (const c of ledger.conflicts) if (c.stage !== '已收档') add('冲突', c.id, c.name, 20 + c.intensity);
  for (const a of ledger.arcs) if (a.stage !== '闭环' && access.hasId(a.entity_id)) add('命运', a.entity_id, a.name, 15);
  for (const d of ledger.dilemmas) if (d.status === '摊牌' || d.status === '酝酿') {
    add('两难', d.id, d.name, d.status === '摊牌' ? 45 : 15, chapter.number, d.created_scene);
  }
  for (const o of last.filter(active)) {
    if (candidates.has(keyOf(o)) || o.dimension === '伏笔' || o.dimension === '冲突') continue;
    add(o.dimension, o.target_id, o.label, 0);
  }
  for (const t of snapshot.threads) {
    if (t.status === 'active' && t.visibility === 'public' && t.kind === 'promise' &&
      (!t.owner_id || access.hasId(t.owner_id)) && t.counterparty_ids.every(access.hasId)) add('命运', t.thread_id, t.title, 1);
  }
  const ranked = [...candidates.values()].filter(c => publicObligation(c.item, ledger, access, tier))
    .sort((a, b) => b.priority - a.priority ||
    a.item.opened_chapter - b.item.opened_chapter);
  return { wave: '蓄势', obligations: ranked.filter((_, i) => i < 3).map(r => r.item) };
}

export function suggestWave(ledger: Ledger): DirectorWave {
  const c = ledger.chapter;
  if (!c) return '蓄势';
  const ratio = (ledger.scene_count - c.start_scene) / c.planned_scenes;
  if (c.contract.wave === '收势' || c.progress === '收束' || c.progress === '已完结' || ratio >= 0.8) return '收势';
  return c.contract.wave === '转折' || c.midpoint.passed || ratio >= 0.45 ? '转折' : '蓄势';
}

export function settleChapterEnd(ledger: Ledger, verifiedObligationIds: ReadonlySet<string>, tier: DirectorTier = 2): Ledger {
  const next = structuredClone(ledger);
  const c = next.chapter;
  if (!c || c.progress === '已完结') return next;
  const review: string[] = [];
  for (const o of c.contract.obligations) {
    if (o.status === '已撤下') continue;
    const f = o.dimension === '伏笔' && next.foreshadows.find(h => h.id === o.target_id);
    if (o.status === '已达成' || verifiedObligationIds.has(o.id)) {
      o.status = '已达成';
      review.push('已落地：' + o.label);
    } else if (next.scene_count < o.window.min_scene || (f && evaluateForeshadowWindow(f, c.number) === 'premature')) {
      review.push('尚未到期：' + o.label);
    } else if (++o.missed_chapters === 1) {
      review.push('留至下章：' + o.label);
    } else {
      o.status = '已撤下';
      if (tier === 1) {
        review.push('自然放下：' + o.label);
        continue;
      }
      const rivals = next.conflicts.filter(x => canPushRival(x, next, tier));
      const conflict = rivals.find(x => x.id === (f ? f.linked_conflict_id : o.target_id)) ?? rivals[0];
      if (conflict) {
        conflict.intensity = Math.min(10, conflict.intensity + 1);
        if (conflict.stage === '铺垫' || conflict.stage === '僵持') conflict.stage = '升级';
      }
      const content = '撤下「' + o.label + '」，失去本次推进机会' + (conflict ? '，压力转至' + conflict.name : '');
      next.costs.push({ scene: next.scene_count, content, evidence: [] });
      review.push(content);
    }
  }
  c.progress = '已完结';
  next.last_midpoint_kind = c.midpoint.kind || next.last_midpoint_kind;
  c.contract.wave = '收势';
  c.contract.review_note = review.join('。') || '本章收束。';
  return next;
}

export function recomputeForeshadowStats(ledger: Ledger) {
  const stats = ledger.foreshadow_stats;
  const rows = new Map(ledger.foreshadows.map(f => [f.id, f.status]));
  const paid = new Set(stats.paid_off_ids);
  const extinct = new Set(stats.extinct_ids);
  stats.planted_ids = [...new Set([...stats.planted_ids, ...rows.keys()])].sort((a, b) => a - b);
  stats.paid_off_ids = stats.planted_ids.filter(id => rows.has(id) ? rows.get(id) === '已引爆' : paid.has(id));
  stats.extinct_ids = stats.planted_ids.filter(id => rows.has(id) ? rows.get(id) === '已消亡' : extinct.has(id));
}

export function deriveDirectorMetrics(ledger: Ledger) {
  const stats = ledger.foreshadow_stats;
  const planted = stats.planted_ids.length;
  const paid = stats.paid_off_ids.length;
  const extinct = stats.extinct_ids.length;
  return {
    planted, paid, extinct, payoffRate: planted ? paid / planted : 0,
    beat: ledger.directive?.beat ?? null, tension: ledger.tension,
    active: {
      foreshadows: planted - paid - extinct,
      obligations: ledger.chapter?.contract.obligations.filter(active).length ?? 0,
      conflicts: ledger.conflicts.filter(c => c.stage !== '已收档').length,
      arcs: ledger.arcs.filter(a => a.stage !== '闭环').length,
      dilemmas: ledger.dilemmas.filter(d => d.status === '酝酿' || d.status === '摊牌').length,
      deterrences: ledger.deterrences.filter(d => d.status === '生效').length,
    },
  };
}

function reconcile<T extends object, K extends keyof T>(rows: T[],
  patch: { upsert?: (Partial<T> & Pick<T, K>)[]; remove?: string[] } | undefined, key: K) {
  if (!patch) return rows;
  const items = new Map(rows.map(row => [String(row[key]), row]));
  for (const row of patch.upsert ?? []) {
    const id = String(row[key]);
    // 新记录的必填项由最终账本契约统一校验。
    items.set(id, { ...items.get(id), ...structuredClone(row) } as T);
  }
  for (const key of patch.remove ?? []) items.delete(key);
  return [...items.values()];
}

function mergeRefs(previous: DirectorEvidenceRef[], incoming: DirectorEvidenceRef[]) {
  const byId = new Map(previous.map(r => [r.memory_id, r]));
  for (const ref of incoming) {
    if (ref.status === '已核' || byId.get(ref.memory_id)?.status !== '已核') byId.set(ref.memory_id, ref);
  }
  return [...byId.values()];
}

function updateHooks(next: Ledger, patch: DirectorModelOutput, revId: string) {
  const seen = new Set<number>();
  for (const change of patch.foreshadows?.upsert ?? []) {
    if (seen.has(change.id)) throw new Error('同一伏笔只能更新一次');
    seen.add(change.id);
    const old = next.foreshadows.find(f => f.id === change.id);
    const hook = DirectorForeshadowSchema.parse({ ...old, ...change, public_hook: old?.public_hook ?? change.public_hook });
    if (old) {
      if (!hook.private_truth.trim()) hook.private_truth = old.private_truth;
      for (const field of ['planting_evidence', 'echo_evidence'] as const) {
        hook[field] = mergeRefs(old[field], hook[field]);
      }
    }
    const before = old?.status ?? '埋下';
    if (before !== hook.status) {
      const proof = change.payoff_evidence ?? [];
      const undo = isTerminal(before);
      const current = proof.some(r => r.status === '已核' && r.rev_id === revId);
      if ((undo && !current) || (hook.status === '已引爆' &&
        !evaluatePayoffGate({ ...hook, status: before }, proof, revId))) {
        hook.status = before;
        if (undo) hook.payoff_evidence = old!.payoff_evidence;
      }
    }
    if (old) Object.assign(old, hook);
    else next.foreshadows.push(hook);
  }
  recomputeForeshadowStats(next);
}

export function canPushRival(c: DirectorConflict, ledger: Ledger, tier: DirectorTier = 2) {
  return tier !== 1 && !c.deterred_low_tier && c.stage !== '已收档' && c.stage !== '收束' &&
    (tier !== 2 || c.pushback_count < 2) &&
    (!c.pushback_count || ledger.scene_count - c.last_rival_scene >= 5);
}

export function advanceFinale(ledger: Ledger, step: number, verification?: DirectorVerification) {
  if (!step || ledger.pending_death || ledger.ended || ledger.finale_step !== step || !verification?.fulfilled ||
    !verification.evidence.some(r => r.status === '已核')) return;
  if (step === 5) ledger.ended = true;
  else ledger.finale_step++;
}

function updateBeat(next: Ledger, patch: DirectorModelOutput, settings: DirectorSettings, inherited = false) {
  const prior = next.directive;
  const check = patch.verification;
  const matches = prior && check?.directive_id === prior.directive_id && !prior.skipped;
  const completed = matches && check.fulfilled;
  if (matches && patch.finale_step) advanceFinale(next, patch.finale_step, check);
  if (matches) next.verification = check;
  const retry = settings.tier > 1 && matches && !completed && next.retry_count < 2;
  if (settings.tier === 1) {
    next.retry_count = 0;
    next.costless_win_streak = 0;
  }
  if (settings.calm_mode || next.ended || next.pending_death) {
    next.directive = null;
    return;
  }
  if (retry) {
    next.retry_count++;
    return;
  }
  if (!inherited && patch.directive === undefined && !matches && !prior?.skipped) return;
  next.retry_count = 0;
  let directive = patch.directive ? structuredClone(patch.directive) : null;
  if (directive && directive.directive_id === prior?.directive_id && (matches || inherited)) directive = null;
  if (completed && prior.beat === '高潮' && settings.tier >= 3 && !next.finale_step) {
    directive = {
      directive_id: 'respite:' + prior.directive_id, beat: '余波', tier: settings.tier, beat_finished: false,
      hard_requirements: ['留出喘息与善后空间。'], public_reveals: [], avoid_list: ['连续升级危机'],
    };
  }
  next.directive = directive;
  if (!directive) return;
  directive.tier = settings.tier;
  if (directive.directive_id === prior?.directive_id) return;
  next.tension = Math.max(0, Math.min(10, next.tension + BEAT_DELTA[directive.beat]));
  next.quiet_scenes = directive.beat === '日常' ? next.quiet_scenes + 1 : 0;
  next.costless_win_streak = settings.tier !== 1 && directive.beat === '小胜' && !patch.costs?.length
    ? next.costless_win_streak + 1 : 0;
}

export function applyDirectorPatch(ledger: Ledger, patch: DirectorModelOutput, options: {
  currentRevId: string; settings?: DirectorSettings; snapshot?: WorldSnapshot; worldVisible?: (s: string) => boolean;
  inherited?: boolean;
}) {
  const { currentRevId, settings = DirectorSettingsSchema.parse({}), snapshot } = options;
  let next = structuredClone(ledger);
  if (patch.book_outline && !next.book_outline?.manual_override) {
    next.book_outline = mergeBookOutline(next.book_outline, {
      generated_scene: next.book_outline?.generated_scene ?? next.scene_count, ...patch.book_outline,
    });
  }
  updateHooks(next, patch, currentRevId);
  next.deterrences = reconcile(next.deterrences, patch.deterrences, 'id');
  next.conflicts = reconcile(next.conflicts, patch.conflicts, 'id');
  for (const c of next.conflicts) {
    const old = ledger.conflicts.find(x => x.id === c.id);
    if (old?.deterred_low_tier) c.deterred_low_tier = true;
    c.stage_evidence = mergeRefs(old?.stage_evidence ?? [], c.stage_evidence ?? []);
    const count = old?.pushback_count ?? 0;
    const allowed = canPushRival({ ...c, pushback_count: count,
      last_rival_scene: old?.last_rival_scene ?? 0 }, next, settings.tier);
    const push = c.pushback_count > count && allowed;
    if (!allowed && (c.pushback_count > count || c.deterred_low_tier || settings.tier === 1 ||
      (settings.tier === 2 && count >= 2))) {
      if (c.stage !== '收束' && c.stage !== '已收档') {
        c.stage = old?.stage ?? '铺垫';
        c.intensity = old?.intensity ?? 1;
        c.stage_evidence = old?.stage_evidence ?? [];
      }
      c.next_move = '';
    }
    c.pushback_count = count + Number(push);
    c.last_rival_scene = push ? next.scene_count : old?.last_rival_scene ?? 0;
  }
  const arcs = patch.arcs?.upsert?.map(a => {
    const old = ledger.arcs.find(x => x.entity_id === a.entity_id);
    const betrayal_crack = a.betrayal_crack ? DirectorArcSchema.shape.betrayal_crack.parse({
      ...old?.betrayal_crack, ...a.betrayal_crack,
      evidence: mergeRefs(old?.betrayal_crack?.evidence ?? [], a.betrayal_crack.evidence ?? []),
    }) : old?.betrayal_crack;
    return { ...a, betrayal_crack, stage_evidence: mergeRefs(old?.stage_evidence ?? [], a.stage_evidence ?? []) };
  });
  next.arcs = reconcile(next.arcs, { ...patch.arcs, upsert: arcs }, 'entity_id');
  const access = directorPublicAccess(next, snapshot, options.worldVisible);
  next.arcs = next.arcs.filter(a => access.hasId(a.entity_id) && access.visible(a.name));
  next.dilemmas = reconcile(next.dilemmas, patch.dilemmas, 'id');
  next.costs.push(...(patch.costs ?? []));
  next.reversals.push(...(patch.reversals ?? []));
  if (patch.chapter) {
    const old = next.chapter;
    const opening = !old || old.progress === '已完结';
    if (opening && old) {
      next.archived_chapters.push(old);
      next.last_midpoint_kind = old.midpoint.kind || next.last_midpoint_kind;
    }
    const chapter = DirectorChapterSchema.parse({
      ...(!opening && old), ...patch.chapter, number: opening ? (old?.number ?? 0) + 1 : old.number,
      start_scene: opening ? next.scene_count : old.start_scene,
      contract: opening ? { wave: '蓄势', obligations: [] } : old.contract,
    });
    chapter.planned_scenes = clampChapterLength(chapter.weight, chapter.planned_scenes);
    next.chapter = chapter;
    if (opening && snapshot) chapter.contract = buildChapterContract(next, snapshot, chapter.start_scene, settings.tier, access);
  }
  const c = next.chapter;
  if (c && c.progress !== '已完结') {
    const contract = c.contract;
    const merged = reconcile(contract.obligations, patch.obligations, 'id')
      .filter(o => publicObligation(o, next, access, settings.tier));
    const verified = new Set(patch.obligation_verifications?.filter(v =>
      v.fulfilled && v.evidence.some(r => r.status === '已核')).map(v => v.id));
    for (const o of merged) {
      const existing = contract.obligations.find(x => x.id === o.id);
      o.status = verified.has(o.id) ? '已达成' : existing?.status ?? '顺延中';
      o.missed_chapters = existing?.missed_chapters ?? 0;
    }
    const live = merged.filter(active);
    if (live.length > 3 || new Set(live.map(keyOf)).size !== live.length) throw new Error('章内义务重复或超过三项');
    contract.obligations = merged;
    contract.wave = suggestWave(next);
    if (patch.chapter_end) next = settleChapterEnd(next, verified, settings.tier);
  }
  const death = patch.protagonist_death;
  if (death?.confirmed && death.entity_id === (next.successor_entity_id ?? 'PLAYER') &&
    !settings.protected_entity_ids.includes(death.entity_id) &&
    death.evidence.some(r => r.status === '已核' && r.rev_id === currentRevId)) next.pending_death = true;
  if (next.pending_death) next.ended = false;
  updateBeat(next, patch, settings, options.inherited);
  const queue = new Set([...next.pending_evidence_ids, ...(patch.pending_evidence_ids ?? [])]);
  for (const ref of evidenceRefsIn([next, patch])) if (ref.status === '待核') queue.add(ref.memory_id);
  next.pending_evidence_ids = [...queue];
  if (!continuesDirectorLedger(ledger, next)) throw new Error('伏笔编号不能复用');
  return DirectorLedgerStateSchema.parse(next);
}

export function buildDirectorReminders(ledger: Ledger, settings: Pick<DirectorSettings, 'tier'> = { tier: 2 }) {
  const reminders: string[] = [];
  const cooldowns = { ...ledger.reminder_cooldowns };
  const emit = (key: string, text: string) => {
    if (reminders.length >= 7 || ledger.scene_count - (cooldowns[key] ?? -Infinity) < 3) return;
    reminders.push(text);
    cooldowns[key] = ledger.scene_count;
  };
  const chapter = ledger.chapter;
  if (ledger.finale_step) emit('finale', '终局进度：' + FINALE_STEPS[ledger.finale_step - 1]);
  const played = ledger.scene_count - (chapter?.start_scene ?? 0);
  if (chapter && chapter.progress !== '已完结' && (played >= chapter.planned_scenes + 2 || played >= 40)) {
    emit('close:' + chapter.number, '本章已超期，收势只结清已有线索，核对后用 chapter_end 收章。');
  }
  const { tier } = settings;
  const access = directorPublicAccess(ledger);
  if (tier === 4 && ledger.costless_win_streak >= 2) emit('wins', '检查连续胜利背后已经成立的代价。');
  if (tier > 1 && ledger.quiet_scenes >= 3) emit('quiet', '核对未了事项有无自然进展。');
  const ready = (dimension: Obligation['dimension'], id: string | number) =>
    !chapter?.contract.obligations.some(o => o.dimension === dimension && o.target_id === id &&
      (!active(o) || ledger.scene_count < o.window.min_scene));
  for (const o of chapter?.contract.obligations ?? []) {
    if (active(o) && ledger.scene_count >= o.window.min_scene && o.dimension !== '伏笔' &&
      publicObligation(o, ledger, access, tier)) {
      emit('obligation:' + o.id, '核对章内义务 ' + o.id);
    }
  }
  for (const f of ledger.foreshadows) {
    if (!ready('伏笔', f.id)) continue;
    const state = evaluateForeshadowWindow(f, chapter?.number ?? 1);
    if (state === 'due' || state === 'overdue' || state === 'dormant') {
      emit('hook:' + f.id, '伏笔 ' + f.id + (state === 'dormant' ? ' 可轻触一次。' : ' 已到窗口，核对兑现条件。'));
    }
  }
  for (const c of ledger.conflicts) if (ready('冲突', c.id) && canPushRival(c, ledger, tier)) {
    emit('rival:' + c.id, '核对对手 ' + c.id + ' 的行动条件。');
  }
  return { reminders, cooldowns };
}

export function projectLedgerForPublicView(
  ledger: Ledger, settings: DirectorSettings, revealedKeys: ReadonlySet<string> = new Set(),
) {
  const view = structuredClone(ledger);
  if (!settings.spoiler_hide_secrets) return view;
  if (view.book_outline) {
    view.book_outline.truths = view.book_outline.truths.filter(t => t.revealed || revealedKeys.has('truth:' + t.id));
  }
  for (const f of view.foreshadows) if (!revealedKeys.has('foreshadow:' + f.id)) {
    f.private_truth = '';
    f.candidate_payoffs = [];
    f.payoff_conditions = [];
    delete f.misdirection;
  }
  for (const d of view.deterrences) if (!revealedKeys.has('deterrence:' + d.id)) delete d.high_tier_exposure;
  for (const a of view.arcs) if (a.betrayal_crack && !revealedKeys.has('betrayal:' + a.entity_id)) {
    a.betrayal_crack.trigger = '';
  }
  for (const r of evidenceRefsIn(view)) if ((r.status === '待核' || !r.is_public) && !revealedKeys.has('evidence:' + r.memory_id)) {
    r.summary = '';
    r.quote = '';
  }
  return view;
}
