import { normalizeClues, normalizePlayerLabel, upsertClue } from '@/storage/clues';
import { isMemoryInvalidatedInBranch } from '@/storage/repository';
import {
  buildEntityCanonicalMap,
  FACTION_DECISION_CONCEPT,
  threadClockPatch,
  cloneSnapshot,
  computeDisplayAge,
  deriveBirthDateFromAge,
  formatPromiseTime,
  hashText,
  isNarrativeRecord,
  isUncertainMemory,
  isCalendarDayMode,
  makeId,
  MemoryRecordSchema,
  parseClockMinutes,
  parseGregorianYmd,
  parseStoryDay,
  resourceFieldKey,
  linkedResourceNames,
  type ClueOpInput,

  type DisclosureEdge,
  type EntityRecord,
  type KeyItemOpInput,
  type KnowledgePropagationInput,
  type MemoryRecord,
  type ProtagonistSkillOpInput,
  type ProtagonistState,
  type ProtagonistUpdateInput,
  type RelationEdge,
  type ResourceField,
  type RiskLevel,
  type RumorRecord,
  type Stage1Output,
  type ThreadRecord,
  type WorldDelta,
  type WorldMetric,
  type WorldSnapshot,
} from '@/storage/schema';
import {
  applyAutonomousStage2RelationOps,
  applyRomanceEvents,
  applySocialRelationOps,
  applyStanceEvents,
  detectAutonomousRelationSignals,
  effectiveRomanceMode,
  isRomanceActive,
  processAutonomousInteractions,
  publishRelationSurface,
  type AutonomousRelationSignal,
} from './relation-rules';
export { detectAutonomousRelationSignals, type AutonomousRelationSignal };
import { alreadyKnows, authorizeFactionDecisions, buildSocialContacts, findEntity, isBackstageEntity, isFocusNpc, isOpenFact, ownsMemory } from './social-contact';
export { detectCoLocationCollisions, findEntity, type CoLocationCollision } from './social-contact';
import { applyPhysiologyEvents } from './physiology-rules';
import { promiseDeadline, rebaseSnapshotDays, resolveSafeDay, sameDayClockRegressed, storyMinutes } from './story-time';
export { isCalendarDayMode, parseStoryDay };

// ── 时间解析与边界守卫 ───────────────────────────────────────
export function clampStoryTime(candidate: string, previous: string): { storyTime: string; note?: string } {
  const next = candidate.trim().replace(/\b24:00\b/g, '23:59');
  if (!next) {
    return { storyTime: previous, note: previous ? '未提供有效新时间，沿用上轮' : undefined };
  }
  const prevDay = parseStoryDay(previous, null);
  const nextDay = parseStoryDay(next, null);
  if (isCalendarDayMode(previous, prevDay) === isCalendarDayMode(next, nextDay)) {
    if (prevDay !== null && nextDay !== null && nextDay < prevDay) {
      return { storyTime: previous, note: `检测到剧情时间倒退（${next} < ${previous}），已沿用上轮时间` };
    }
    if (sameDayClockRegressed(previous, next)) {
      return { storyTime: previous, note: `检测到同日时刻倒退（${next} < ${previous}），已沿用上轮时间` };
    }
  }
  return { storyTime: next };
}

// ── 幕后时间累加时钟（碎片时间攒满再演 + 节奏步按小时折算且单跳封顶） ──
export const BACKSTAGE_MIN_TRIGGER_HOURS = 0.5;
/** 无任何离场活跃人物、仅剩组织/宏观暗线时的最小触发跨度（避免几十分钟空转交白卷） */
export const BACKSTAGE_MACRO_ONLY_TRIGGER_HOURS = 4;
export const BACKSTAGE_RHYTHM_STEP_HOURS = 2;
export const DEFAULT_UNKNOWN_SPAN_HOURS = 0.5;

export interface BackstageClockStep {
  effectiveDeltaHours: number;
  pendingHours: number;
  rhythmHours: number;
  dayAdvanced: number;
  shouldRunStage2: boolean;
  stage2SpanHours: number;
  /** 本轮若执行 Stage 2，应推进的忽视/停滞/未回信步数（0 / 1 / 2，单跳封顶） */
  rhythmSteps: number;
  clockAfterStage2: { pending_hours: number; rhythm_hours: number };
  clockIfSkipped: { pending_hours: number; rhythm_hours: number };
}

function roundHours(h: number): number {
  return Math.round(Math.max(0, h) * 100) / 100;
}

/**
 * 纯函数推进幕后双轨时钟：
 * - pending_hours：攒满 0.5h（或跨日 / 存在危机或到期/converging 急件）触发 Stage 2 后清零；
 * - rhythm_hours：不随 Stage 2 清零，持续累加每满 2h 记 1 步忽视/停滞/未回信；单次大跳同日封顶 +1、跨日封顶 +2。
 */
export function advanceBackstageClock(input: {
  prevClock?: { pending_hours?: number; rhythm_hours?: number } | null;
  timeSpanHours: number | null;
  prevStoryDay: number | null;
  prevStoryTime?: string;
  storyTime?: string;
  storyDay: number | null;
  dayAdvanced?: number;
  hasUrgentEvent: boolean;
  minTriggerHours?: number;
}): BackstageClockStep {
  const prevPending = Math.max(0, Number(input.prevClock?.pending_hours ?? 0) || 0);
  const prevRhythm = Math.max(0, Number(input.prevClock?.rhythm_hours ?? 0) || 0);
  const dayAdvanced = input.dayAdvanced ?? (input.prevStoryDay !== null && input.storyDay !== null
    ? Math.max(0, input.storyDay - input.prevStoryDay) : 0);

  const from = storyMinutes(input.prevStoryTime ?? ''), to = storyMinutes(input.storyTime ?? '');
  const minutes = from !== null && to !== null ? dayAdvanced * 1440 + to - from : -1;
  const reported = input.timeSpanHours;
  const span = reported !== null && Number.isFinite(reported) && reported >= 0
    ? reported : minutes >= 0 ? minutes / 60 : dayAdvanced === 1 ? 12 : DEFAULT_UNKNOWN_SPAN_HOURS;
  const effectiveDeltaHours = Math.max(span, (dayAdvanced - 1) * 24);
  const pendingHours = roundHours(prevPending + effectiveDeltaHours);
  const rhythmHours = roundHours(prevRhythm + effectiveDeltaHours);
  const shouldRunStage2 =
    pendingHours >= (input.minTriggerHours ?? BACKSTAGE_MIN_TRIGGER_HOURS) ||
    input.hasUrgentEvent ||
    dayAdvanced > 0;

  let rhythmSteps = 0;
  let rhythmAfter = rhythmHours;
  if (rhythmHours >= BACKSTAGE_RHYTHM_STEP_HOURS) {
    const rawSteps = Math.floor(rhythmHours / BACKSTAGE_RHYTHM_STEP_HOURS);
    const cap = dayAdvanced > 0 ? 2 : 1;
    rhythmSteps = Math.min(cap, rawSteps);
    // 单次大时间跳跃触发封顶时清空余数，防止把多出的十几小时滚到下一楼连环扣分
    rhythmAfter =
      rawSteps > cap
        ? 0
        : roundHours(Math.max(0, rhythmHours - rhythmSteps * BACKSTAGE_RHYTHM_STEP_HOURS));
  }

  return {
    effectiveDeltaHours: roundHours(effectiveDeltaHours),
    pendingHours,
    rhythmHours,
    dayAdvanced,
    shouldRunStage2,
    stage2SpanHours: pendingHours,
    rhythmSteps,
    clockAfterStage2: { pending_hours: 0, rhythm_hours: rhythmAfter },
    clockIfSkipped: { pending_hours: pendingHours, rhythm_hours: rhythmHours },
  };
}

// ── 阻力签掷骰（代码随机，防止模型开挂） ─────────────────────
export interface ResistanceRoll {
  actor_id: string;
  action: string;
  risk_level: RiskLevel;
  roll: number;
  outcome: '顺利' | '磕绊但成' | '受阻' | '反噬暴露';
  friction_note: string;
}

export function rollResistance(
  actorId: string,
  action: string,
  riskLevel: RiskLevel,
  rng: () => number = Math.random,
): ResistanceRoll {
  const roll = Math.floor(rng() * 100) + 1;
  // 风险越高，顺利区间越窄、反噬区间越大
  const thresholds =
    riskLevel === 'high'
      ? { smooth: 18, rough: 48, blocked: 78 }
      : riskLevel === 'mid'
        ? { smooth: 35, rough: 68, blocked: 90 }
        : { smooth: 60, rough: 86, blocked: 96 };

  let outcome: ResistanceRoll['outcome'];
  let friction_note: string;
  if (roll <= thresholds.smooth) {
    outcome = '顺利';
    friction_note = '时机恰当，未触发额外阻力。';
  } else if (roll <= thresholds.rough) {
    outcome = '磕绊但成';
    friction_note = '达成主要意图，但需留下小代价、迟到或一处细微痕迹。';
  } else if (roll <= thresholds.blocked) {
    outcome = '受阻';
    friction_note = '外部干扰/条件不足导致推进失败，需改道、延期或寻求外援。';
  } else {
    outcome = '反噬暴露';
    friction_note = '行动败露或激起反扑，应留下可观察线索并升级相关风险。';
  }
  return { actor_id: actorId, action, risk_level: riskLevel, roll, outcome, friction_note };
}

// ── 机制 A：Concordia 式多方冲突裁决（代码仲裁 + 筹码修正 + 随机骰） ──
export type ConflictEdgeLevel = 'advantage' | 'even' | 'disadvantage';

export interface ConflictResolution {
  ok: boolean;
  error?: string;
  initiator_id: string;
  initiator_name: string;
  target_id: string;
  target_name: string;
  stakes: string;
  roll: number;
  adjusted_score: number;
  outcome: '发起方得手' | '两败俱伤' | '僵持受挫' | '目标反制';
  consequence_directive: string;
}

export function resolveConflict(
  snapshot: WorldSnapshot,
  input: {
    initiator_id: string;
    target_id: string;
    stakes: string;
    initiator_edge?: ConflictEdgeLevel;
    risk_level?: RiskLevel;
  },
  rng: () => number = Math.random,
): ConflictResolution {
  const initiator = findEntity(snapshot.entities, input.initiator_id);
  const target = findEntity(snapshot.entities, input.target_id);
  if (!initiator || !target || initiator.entity_id === target.entity_id) {
    return {
      ok: false,
      error: '冲突双方必须是已建档的两个不同实体（严禁虚构幽灵实体）',
      initiator_id: input.initiator_id,
      initiator_name: initiator?.name ?? input.initiator_id,
      target_id: input.target_id,
      target_name: target?.name ?? input.target_id,
      stakes: input.stakes,
      roll: 0,
      adjusted_score: 0,
      outcome: '僵持受挫',
      consequence_directive: '请仅使用已建档的实体 ID/名称重试。',
    };
  }
  if (
    initiator.status === 'deceased' ||
    target.status === 'deceased' ||
    initiator.status === 'unintroduced' ||
    target.status === 'unintroduced'
  ) {
    return {
      ok: false,
      error: '已故或尚未登场的角色不可参与现实冲突裁决',
      initiator_id: initiator.entity_id,
      initiator_name: initiator.name,
      target_id: target.entity_id,
      target_name: target.name,
      stakes: input.stakes,
      roll: 0,
      adjusted_score: 0,
      outcome: '僵持受挫',
      consequence_directive: '已故或待登场实体已被拦截。',
    };
  }

  const rawRoll = Math.floor(rng() * 100) + 1;
  // 筹码/体量确定性修正：仅按明确局势优劣、组织/单人体量与是否掌握可用筹码判定（绝不以描述字数长短算战力）
  let bonus = 0;
  if (input.initiator_edge === 'advantage') bonus += 15;
  else if (input.initiator_edge === 'disadvantage') bonus -= 15;
  if (initiator.kind === 'faction' && target.kind === 'npc') bonus += 10;
  else if (initiator.kind === 'npc' && target.kind === 'faction') bonus -= 10;
  const initHasLeverage = Boolean(initiator.leverage?.trim() || initiator.state.resources?.trim());
  const targHasLeverage = Boolean(target.leverage?.trim() || target.state.resources?.trim());
  if (initHasLeverage && !targHasLeverage) bonus += 6;
  else if (!initHasLeverage && targHasLeverage) bonus -= 6;
  if (input.risk_level === 'high') bonus -= 8;
  else if (input.risk_level === 'low') bonus += 6;

  // 数值越小越利于发起方（与 rollResistance 口径一致）
  const adjusted = Math.max(1, Math.min(100, rawRoll - bonus));
  let outcome: ConflictResolution['outcome'];
  let consequence_directive: string;
  if (adjusted <= 32) {
    outcome = '发起方得手';
    consequence_directive = `${initiator.name}压制${target.name}并拿到筹码/主导权；须在 entity_updates 写入双方实质得失，并记入负向 social_relation_ops 印记。`;
  } else if (adjusted <= 60) {
    outcome = '两败俱伤';
    consequence_directive = `${initiator.name}勉强推进目标，但与${target.name}互有折损或留下公开把柄；须写入双方代价及至少一条传闻或异常痕迹。`;
  } else if (adjusted <= 84) {
    outcome = '僵持受挫';
    consequence_directive = `${initiator.name}的行动被${target.name}挡回或半途搁浅，计划被迫改道或延期，且对方已生警觉。`;
  } else {
    outcome = '目标反制';
    consequence_directive = `${target.name}抓准破绽强势反击，${initiator.name}不仅失败还暴露暗线或丧失部分资源/地盘，须写入明确反噬后果。`;
  }
  return {
    ok: true,
    initiator_id: initiator.entity_id,
    initiator_name: initiator.name,
    target_id: target.entity_id,
    target_name: target.name,
    stakes: input.stakes,
    roll: rawRoll,
    adjusted_score: adjusted,
    outcome,
    consequence_directive,
  };
}

// ── 机制 C：Project Lunar 式信念结晶触发目标/暗线质变检测 ──────
export interface BeliefInflectionCandidate {
  entity_id: string;
  name: string;
  reflections: string[];
  unresolvedStrongModifiers: string[];
  current_goal: string;
}

export function detectBeliefInflections(
  snapshot: WorldSnapshot,
  visibleMemories: readonly MemoryRecord[],
  focusNpcIds: readonly string[],
  ancestorRevIds?: Set<string>,
): BeliefInflectionCandidate[] {
  const focusSet = new Set(focusNpcIds);
  const candidates: BeliefInflectionCandidate[] = [];
  const isInvalidated = (m: MemoryRecord): boolean =>
    isMemoryInvalidatedInBranch(m, ancestorRevIds);

  for (const npc of snapshot.entities) {
    if (npc.kind !== 'npc' || npc.status !== 'active' || !focusSet.has(npc.entity_id)) continue;
    const npcIdSet = new Set([npc.entity_id, ...(npc.merged_from_ids ?? [])]);
    const refs = visibleMemories
      .filter(
        (m) =>
          m.kind === 'reflection' &&
          !isInvalidated(m) &&
          ((m.owner_ids ?? []).some((id) => npcIdSet.has(id)) ||
            (m.focal_entity_ids ?? []).some((id) => npcIdSet.has(id))),
      )
      .slice(-4)
      .map((m) => m.summary);
    const strongMods = snapshot.relations
      .filter((r) => r.from_id === npc.entity_id)
      .flatMap((r) =>
        (r.modifiers ?? [])
          .filter((m) => m.unresolved && (m.intensity === '中' || m.intensity === '大'))
          .map((m) => `${m.label}(${m.polarity}/${m.intensity})`),
      );
    if (refs.length >= 2 || strongMods.length >= 2 || (refs.length >= 1 && strongMods.length >= 1)) {
      candidates.push({
        entity_id: npc.entity_id,
        name: npc.name,
        reflections: refs,
        unresolvedStrongModifiers: strongMods.slice(0, 4),
        current_goal: npc.state.current_goal || npc.state.next_intent || '',
      });
    }
  }
  return candidates;
}

// ── 机制 D：CK3/DF 式宏观高压阈值危机引爆器 ───────────────────
export interface MetricCrisisAlert {
  metric_id: string;
  name: string;
  value: number;
  visibility: WorldMetric['visibility'];
  rationale: string;
}

export function detectMetricCrises(
  metrics: readonly WorldMetric[],
  storyDay: number | null,
  autonomy: 'calm' | 'living' | 'wild' = 'living',
): MetricCrisisAlert[] {
  const threshold = autonomy === 'calm' ? 90 : 80;
  const cooldownDays = 3;
  return metrics
    .filter((m) => {
      if (m.kind !== 'pressure' || m.value < threshold) return false;
      if (
        storyDay !== null &&
        m.last_burst_day !== null &&
        m.last_burst_day !== undefined &&
        storyDay - m.last_burst_day < cooldownDays
      ) {
        return false;
      }
      return true;
    })
    .map((m) => ({
      metric_id: m.metric_id,
      name: m.name,
      value: m.value,
      visibility: m.visibility,
      rationale: m.rationale,
    }));
}

// ── 机制 E：因果回声抽样（Kenshi / Wildermyth 式旧账轮转提醒，零新表） ──
export function pickConsequenceEchoes(
  visibleMemories: readonly MemoryRecord[],
  input: {
    storyOrder: number;
    storyDay?: number | null;
    ancestorRevIds?: Set<string>;
    excludeIds?: ReadonlySet<string>;
    maxItems?: number;
  },
): MemoryRecord[] {
  const maxItems = Math.max(1, Math.min(4, input.maxItems ?? 2));
  let overnight: MemoryRecord | undefined;
  const scored: Array<{ mem: MemoryRecord; priority: number }> = [];
  for (const m of visibleMemories) {
    if (m.kind === 'reflection' || input.excludeIds?.has(m.memory_id)) continue;
    if (input.ancestorRevIds && !input.ancestorRevIds.has(m.created_rev_id)) continue;
    if (isMemoryInvalidatedInBranch(m, input.ancestorRevIds)) continue;
    const lag = input.storyOrder - m.reveal_order;
    if (lag <= 0) continue;
    const hasHooks = m.open_hooks.some((hook) => hook.trim());
    // 省略一夜可能只隔一轮。为最近的未了事项留一个位置，其余旧事仍轮转。
    if (lag < 3) {
      if (hasHooks && input.storyDay != null && m.story_day != null && m.story_day < input.storyDay &&
          (!overnight || m.reveal_order > overnight.reveal_order)) overnight = m;
      continue;
    }
    const isMajor = m.major_change;
    const isMilestone = m.salience === 'milestone' || m.pinned;
    const isHigh = m.salience === 'high';
    if (!hasHooks && !isMajor && !isMilestone && !isHigh) continue;

    let priority = 0;
    if (hasHooks) priority += 4;
    if (isMajor) priority += 4;
    if (isMilestone) priority += 3;
    else if (isHigh) priority += 1;
    scored.push({ mem: m, priority });
  }
  const picked: MemoryRecord[] = overnight ? [overnight] : [];
  if (scored.length === 0 || picked.length === maxItems) return picked;

  scored.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.mem.reveal_order - b.mem.reveal_order ||
      a.mem.memory_id.localeCompare(b.mem.memory_id),
  );
  // 按 storyOrder 偏移轮转，避免每轮重复把同一两条旧账塞给 Stage 2
  const pool = scored.slice(0, Math.min(scored.length, 10)).map((x) => x.mem);
  const start = Math.abs(input.storyOrder) % pool.length;
  for (let i = 0; i < pool.length && picked.length < maxItems; i++) {
    picked.push(pool[(start + i) % pool.length]);
  }
  return picked;
}

// ── 机制 F：RimWorld 式戏剧张弛节奏评估（纯代码零 token） ───────
export interface NarrativePacingSignal {
  phase: 'respite' | 'steady' | 'brewing';
  recentIntensity: number;
  directive: string;
}

export function assessNarrativePacing(
  snapshot: WorldSnapshot,
  visibleMemories: readonly MemoryRecord[],
  input: {
    storyDay: number | null;
    storyOrder: number;
    ancestorRevIds?: Set<string>;
  },
): NarrativePacingSignal {
  let recentIntensity = 0;
  // 1. 近期高压危机爆发
  if (input.storyDay !== null) {
    for (const m of snapshot.metrics) {
      if (m.last_burst_day != null && input.storyDay - m.last_burst_day <= 2) {
        recentIntensity++;
      }
    }
  }
  // 2. 近期高烈度记忆（破局 / 死亡 / 主动离开 / 过期错过）
  const recentOrderFloor = Math.max(1, input.storyOrder - 2);
  for (const mem of visibleMemories) {
    if (mem.reveal_order < recentOrderFloor || mem.reveal_order > input.storyOrder) continue;
    if (input.ancestorRevIds && !input.ancestorRevIds.has(mem.created_rev_id)) continue;
    if (mem.major_change && !isMemoryInvalidatedInBranch(mem, input.ancestorRevIds)) recentIntensity++;
  }
  // 3. 当前已到摊牌临界点的世界线
  const convergingCount = snapshot.threads.filter(
    (t) => t.kind === 'world_plot' && t.status === 'converging',
  ).length;
  recentIntensity += convergingCount;

  if (recentIntensity >= 2) {
    return {
      phase: 'respite',
      recentIntensity,
      directive:
        '近期刚经历密集高烈度变故，本轮宜偏重余波善后、情绪消化与日常喘息，避免连续堆叠新危机。',
    };
  }
  const daysSinceMajor =
    input.storyDay !== null &&
    snapshot.last_major_change_day !== null &&
    snapshot.last_major_change_day !== undefined
      ? Math.max(0, input.storyDay - snapshot.last_major_change_day)
      : 0;
  if (recentIntensity === 0 && daysSinceMajor >= 4) {
    return {
      phase: 'brewing',
      recentIntensity,
      directive:
        '已连续多日平稳无波澜，若契合角色动机或既有伏笔，可自然埋下一颗温和引信或小摩擦（零新增依然合法）。',
    };
  }
  return { phase: 'steady', recentIntensity, directive: '' };
}

// ── 角色经历留痕写入工具（上限 3 条 + 精确去重 + 不动原 personality 防 OOC） ──
export const MAX_ENTITY_SCARS = 3;

export function appendEntityScar(entity: EntityRecord, rawScar: string | undefined): boolean {
  if (entity.kind !== 'npc') return false;
  if (entity.locked_fields.includes('scars') || entity.locked_fields.includes('personality')) {
    return false;
  }
  const clean = String(rawScar ?? '').trim();
  if (!clean) return false;
  const list = Array.isArray(entity.scars) ? [...entity.scars] : [];
  if (list.includes(clean)) return false;
  list.push(clean);
  entity.scars = list.slice(-MAX_ENTITY_SCARS);
  return true;
}

// ── 过期暗线自动 [错过] 结算（sweepWorldLedger） ──────────────
export function sweepExpiredThreads(
  threads: ThreadRecord[],
  currentDay: number | null,
  storyTime: string,
  revId: string,
  chatId: string,
  storyOrder: number,
  floor?: number,
): { threads: ThreadRecord[]; memories: MemoryRecord[]; missedIds: string[] } {
  const calendarMode = isCalendarDayMode(storyTime, currentDay);
  const now = parseClockMinutes(storyTime);
  const memories: MemoryRecord[] = [];
  const missedIds: string[] = [];
  const next = threads.map((t) => {
    if (t.status === 'completed' || t.status === 'missed' || t.status === 'cancelled') return t;
    if (currentDay === null || t.due_day === null) return t;
    // 无日历切入公历纪元日时，把旧小相对天数（0..365）安全重锚定为 currentDay + due_day，防止瞬间全量判错过
    if (calendarMode && Math.abs(currentDay) > 1000 && t.due_day >= 0 && t.due_day <= 365 &&
        !isCalendarDayMode(t.last_progress_time, t.due_day)) {
      return { ...t, due_day: currentDay + t.due_day };
    }
    if (t.due_day > currentDay) return t;
    if (t.due_day === currentDay && (t.kind !== 'promise' || now === null || t.due_minute == null || now <= t.due_minute)) return t;
    const outcome = t.kind === 'promise'
      ? `已过约定时间${formatPromiseTime(t)}，尚无履约记录`
      : t.missed_outcome?.trim() || `因无人干预而错失时机（${t.title}）`;
    missedIds.push(t.thread_id);
    const summary = `[错过] ${t.title}：${outcome}`;
    memories.push({
      memory_id: makeId('mem'),
      chat_id: chatId,
      kind: 'episodic',
      owner_ids: t.owner_id ? [t.owner_id] : [],
      entity_ids: t.owner_id ? [t.owner_id, ...t.counterparty_ids] : [...t.counterparty_ids],
      focal_entity_ids: t.owner_id ? [t.owner_id] : [],
      major_change: true,
      concepts: ['错过', '过期结算'],
      open_hooks: [],
      propagation_path: [],
      summary,
      source_type: 'system',
      source_detail: `线程 ${t.thread_id} 到期自动结算`,
      visibility: t.visibility,
      salience: t.kind === 'world_plot' ? 'high' : 'normal',
      pinned: false,
      locked: false,
      reveal_order: storyOrder,
      created_rev_id: revId,
      invalidated_rev_ids: [],
      content_hash: hashText(summary),
      story_time: storyTime,
      story_day: currentDay,
      created_at: Date.now(),
    });
    return {
      ...t,
      status: 'missed' as const,
      result: outcome,
      ended_day: currentDay,
      ended_floor: floor,
      last_progress_time: storyTime,
    };
  });
  return { threads: next, memories, missedIds };
}

// ── 传闻生命周期刷新（latent → ripe → dead） ─────────────────
export function refreshRumors(
  rumors: RumorRecord[],
  currentDay: number | null,
  storyTime?: string,
): RumorRecord[] {
  if (currentDay === null) return rumors;
  const calendarMode = isCalendarDayMode(storyTime, currentDay);
  return rumors.map((r) => {
    // 兼容冷启动/无日历切入公历纪元日时写入的小相对日（0..365），防止瞬间误判过期
    const anchorDay =
      calendarMode &&
      Math.abs(currentDay) > 1000 &&
      r.earliest_reveal_day >= 0 &&
      r.earliest_reveal_day <= 365
        ? (r.created_day ?? currentDay)
        : r.earliest_reveal_day;
    if (
      (r.status === 'latent' || r.status === 'ripe') &&
      currentDay - anchorDay > r.ttl_days
    ) {
      return { ...r, earliest_reveal_day: anchorDay, status: 'dead' as const };
    }
    if (r.status === 'latent' && currentDay >= anchorDay) {
      return { ...r, earliest_reveal_day: anchorDay, status: 'ripe' as const };
    }
    return anchorDay !== r.earliest_reveal_day ? { ...r, earliest_reveal_day: anchorDay } : r;
  });
}

// ── 辅助：实体查找、地名合规与编号分配 ───────────────────────
function isPlayerRef(ref: string, playerName?: string): boolean {
  const clean = ref.trim();
  if (!clean) return false;
  if (clean === 'PLAYER' || clean === '主角' || clean === '玩家' || clean === '你') return true;
  return Boolean(playerName?.trim() && clean.toLowerCase() === playerName.trim().toLowerCase());
}

function resolveEntityIdsStrict(
  entities: EntityRecord[],
  rawRefs: string[],
  playerName?: string,
): {
  ids: string[];
  ghosts: string[];
} {
  const ids: string[] = [];
  const ghosts: string[] = [];
  for (const raw of rawRefs) {
    const clean = raw.trim();
    if (!clean) continue;
    if (isPlayerRef(clean, playerName)) {
      ids.push('PLAYER');
      continue;
    }
    const found = findEntity(entities, clean);
    if (found) ids.push(found.entity_id);
    else ghosts.push(clean);
  }
  return { ids: [...new Set(ids)], ghosts };
}

/** 仅接受明确的旧记录编号。更正只在当前分支生效，不能改变其他知情人的独立版本。 */
export function reconcileIncomingMemories(
  existingVisible: readonly MemoryRecord[],
  incoming: readonly { record: MemoryRecord; supersedesId?: string }[],
  revId: string,
  ancestorRevIds?: Set<string>,
  entities: readonly EntityRecord[] = [],
): { toUpsert: MemoryRecord[]; notes: string[] } {
  const writes = new Map<string, MemoryRecord>();
  const notes: string[] = [];
  const active = new Map(existingVisible.filter((m) => !isMemoryInvalidatedInBranch(m, ancestorRevIds) &&
    (!ancestorRevIds || ancestorRevIds.has(m.created_rev_id))).map((m) => [m.memory_id, m]));
  const canonical = buildEntityCanonicalMap(entities);
  const owner = (id: string) => canonical.get(id) ?? id;
  const corrected = new Map<string, Set<string>>();
  const seen = new Set<string>();
  for (const { record, supersedesId } of incoming) {
    const old = supersedesId ? active.get(supersedesId) : undefined;
    if (old && old.chat_id === record.chat_id && !old.locked && !old.pinned &&
        !isNarrativeRecord(old) && !isNarrativeRecord(record) && old.kind !== 'reflection' && record.kind !== 'reflection' &&
        old.reveal_order <= record.reveal_order &&
        (old.visibility ?? 'public') === (record.visibility ?? 'public') &&
        record.owner_ids.length > 0 && record.owner_ids.every(id => old.owner_ids.some(prev => owner(prev) === owner(id)))) {
      const notified = corrected.get(old.memory_id) ?? new Set<string>();
      for (const id of record.owner_ids) notified.add(owner(id));
      corrected.set(old.memory_id, notified);
    } else if (supersedesId) {
      notes.push('未更正旧记忆：编号或权限不匹配');
    }
    // 同轮逐字段完全一致才去重，保留不同证人、来源、原话与相反的结论。
    const { memory_id, created_at, ...body } = record;
    const key = JSON.stringify(body);
    if (seen.has(key)) continue;
    seen.add(key);
    writes.set(memory_id, record);
  }
  // 一条旧认知可被分头纠正。只为未获通知者保留一个副本，回滚时仍读整条原记录。
  for (const [source, notified] of corrected) {
    const old = active.get(source)!;
    const remaining = old.owner_ids.filter((id) => !notified.has(owner(id)));
    if (remaining.length) {
      const id = makeId('mem');
      writes.set(id, { ...old, memory_id: id, created_rev_id: revId, invalidated_rev_ids: [],
        origin_memory_id: old.origin_memory_id ?? source, owner_ids: remaining,
        visibility: notified.has('PLAYER') ? 'secret' : old.visibility });
    }
    writes.set(source, { ...old, invalidated_rev_ids: [...new Set([...old.invalidated_rev_ids, revId])] });
    notes.push('旧记忆标失效:' + source);
  }
  return { toUpsert: [...writes.values()], notes };
}

/**
 * 传播只新增听者视角的记录，保留每一跳。幕后以本轮推演前的地点、关系和知情范围为准。
 */
export function applyKnowledgePropagations(
  existingVisible: readonly MemoryRecord[],
  newMemories: readonly MemoryRecord[],
  entities: EntityRecord[],
  propagations: readonly KnowledgePropagationInput[],
  ctx: {
    chatId: string;
    revId: string;
    storyTime: string;
    storyDay: number | null;
    storyOrder: number;
    /** 传入旧快照关系边并置 true 时启用幕后跨地传信依据闸 */
    priorRelations?: readonly RelationEdge[];
    enforceRemoteRelationGate?: boolean;
    allowedSceneIds?: ReadonlySet<string>;
    allowedOffscreenIds?: ReadonlySet<string>;
    factionTurnEnabled?: boolean;
    playerName?: string;
    ancestorRevIds?: Set<string>;
    /** 本轮刚被标为失效的旧记忆 ID 集合，防止传播复活刚失效事实 */
    invalidatedInRoundIds?: ReadonlySet<string>;
  },
): { mutatedOrAdded: MemoryRecord[]; notes: string[] } {
  const added: MemoryRecord[] = [];
  const notes: string[] = [];
  const invalidatedNow = new Set<string>(ctx.invalidatedInRoundIds ?? []);
  for (const m of newMemories) {
    if ((m.invalidated_rev_ids ?? []).includes(ctx.revId)) {
      invalidatedNow.add(m.memory_id);
    }
  }
  const isInvalidated = (m: MemoryRecord): boolean =>
    invalidatedNow.has(m.memory_id) || isMemoryInvalidatedInBranch(m, ctx.ancestorRevIds);
  const pool: MemoryRecord[] = [
    ...existingVisible.filter((m) => !isInvalidated(m) && (!ctx.ancestorRevIds || ctx.ancestorRevIds.has(m.created_rev_id))),
    ...newMemories.filter((m) => !isInvalidated(m)),
  ];
  const contacts = ctx.enforceRemoteRelationGate
    ? buildSocialContacts(entities, ctx.priorRelations ?? [], ctx)
    : null;
  // 同轮接力可复用起始编号，但每位转述者只能复述自己实际收到的版本。
  const received = new Map<string, Map<string, MemoryRecord>>();
  const resolveActor = (ref: string) => {
    if (isPlayerRef(ref, ctx.playerName)) return { id: 'PLAYER', label: '主角', entity: undefined };
    const e = findEntity(entities, ref);
    if (!e || e.status !== 'active' || e.kind === 'region') return null;
    return { id: e.entity_id, label: e.name, entity: e };
  };

  for (const prop of propagations) {
    const sourceId = prop.memory_id;
    const from = resolveActor(prop.from_name);
    const to = resolveActor(prop.to_name);
    if (!from || !to || from.id === to.id ||
        (ctx.allowedSceneIds && (!ctx.allowedSceneIds.has(from.id) || !ctx.allowedSceneIds.has(to.id)))) {
      notes.push(`传播拦截:${prop.from_name}→${prop.to_name}`);
      continue;
    }
    if (contacts && !contacts.between(from.id, to.id)) {
      notes.push(`跨地传信依据拦截:${from.label}→${to.label}（不在幕后名单或无联络依据）`);
      continue;
    }

    const src = received.get(sourceId)?.get(from.id) ?? pool.find((m) => m.memory_id === sourceId);
    // 不接受关键词，也不能拿整楼纪要替代实际听到的单项内容。
    if (!src || (ctx.allowedSceneIds && src.visibility === 'secret') ||
        src.kind === 'reflection' || isNarrativeRecord(src) || src.chat_id !== ctx.chatId ||
        src.reveal_order > ctx.storyOrder || (!isOpenFact(src) && !(from.entity
          ? ownsMemory(from.entity, src)
          : src.visibility !== 'secret' && src.owner_ids.includes('PLAYER')))) {
      notes.push(`传播拦截:${from.label}→${to.label}（发送方不知情或来源不明确）`);
      continue;
    }
    const medium = prop.medium.trim() || '口头转述';
    const altered = prop.distorted_summary?.trim();
    const summary = altered || src.summary;
    const distorted = Boolean(altered);
    const fallible = distorted || isUncertainMemory(src);
    const originId = src.origin_memory_id ?? src.memory_id;
    if (to.entity ? alreadyKnows(to.entity, src, pool) :
      pool.some((m) => (m.origin_memory_id ?? m.memory_id) === originId && m.owner_ids.includes('PLAYER'))) continue;

    const hop = { from_id: from.id, to_id: to.id, medium, story_time: ctx.storyTime, distorted };
    // 主角能看见原事件，不代表也能看见幕后两人的私聊。秘密不能靠自报公开渠道解密。
    const isPublic = (!contacts && to.id === 'PLAYER') ||
      (src.visibility !== 'secret' && (prop.is_public || (!contacts && from.id === 'PLAYER')));
    const derived: MemoryRecord = {
      memory_id: makeId('mem'),
      origin_memory_id: originId,
      chat_id: ctx.chatId,
      kind: distorted ? 'rumor' : 'episodic',
      owner_ids: [to.id],
      entity_ids: [...new Set([...src.entity_ids, to.id])],
      focal_entity_ids: to.id === 'PLAYER' ? [...src.focal_entity_ids] : [to.id],
      concepts: [...new Set([...src.concepts, distorted ? '走样转述' : '知情转述'])],
      open_hooks: distorted ? [] : [...src.open_hooks],
      location: src.location,
      summary,
      ...(!distorted ? { full_text: src.full_text, key_dialogue: src.key_dialogue } : {}),
      propagation_path: [...src.propagation_path, hop],
      source_type: 'told',
      source_detail: `经由${from.label}（${medium}）${distorted ? '得知（可能失真）' : '如实转述得知'}`,
      visibility: isPublic ? 'public' : 'secret',
      ...(fallible ? { is_fallible: true } : {}),
      salience: src.salience,
      pinned: false,
      locked: false,
      reveal_order: ctx.storyOrder,
      created_rev_id: ctx.revId,
      invalidated_rev_ids: [],
      content_hash: hashText(`${summary}|told|${to.id}|${src.memory_id}`),
      story_time: ctx.storyTime,
      story_day: ctx.storyDay,
      created_at: Date.now(),
    };
    added.push(derived);
    pool.push(derived);
    if (!received.has(sourceId)) received.set(sourceId, new Map());
    received.get(sourceId)!.set(to.id, derived);
    notes.push(`${distorted ? '走样' : '知情'}传播:${from.label}→${to.label}`);
  }

  return {
    mutatedOrAdded: added,
    notes,
  };
}

/**
 * 三层 LOD 仿真调度（避免 30+ 角色每轮全员乱演）：
 * - Tier 1 (focus, ≤6 人)：近期活跃、背着未了推进项或主动来信的核心幕后人物 → 细推演；
 * - Tier 2 (peripheral)：其余活跃幕后人物与活跃组织 → 进度时钟低频推进；
 * - Tier 3 (background)：待登场/休眠/已故 → 0 token 静默挂机。
 */
export function classifySimulationLod(
  snapshot: WorldSnapshot,
  currentFloor: number,
  offscreenNpcIds: readonly string[],
  maxFocus = 6,
  factionTurnEnabled = true,
  missedThreadIds: readonly string[] = [],
): {
  focusNpcIds: string[];
  peripheralNpcIds: string[];
  peripheralFactionIds: string[];
  missedPromises: ThreadRecord[];
} {
  const offSet = new Set(offscreenNpcIds);
  const eligible = snapshot.entities.filter((e) =>
    e.kind === 'npc' && e.status === 'active' && e.sim_tier !== 'background' && offSet.has(e.entity_id));
  const missed = new Set(missedThreadIds);
  const missedPromises = snapshot.threads.filter((t) =>
    t.kind === 'promise' && t.status === 'missed' && missed.has(t.thread_id) && eligible.some((e) => e.entity_id === t.owner_id));
  const waiting = new Set(missedPromises.map((t) => t.owner_id));
  const threadOwners = new Set(
    snapshot.threads
      .filter((t) => t.status === 'active' || t.status === 'incubating' || t.status === 'converging')
      .map((t) => t.owner_id)
      .filter((x): x is string => Boolean(x)),
  );

  const candidates = eligible
    .map((e) => {
      // 刚错过约定的人仍须获得本轮回应机会，即使该承诺已经从活跃事项中移除。
      let score = waiting.has(e.entity_id) ? 200 : 0;
      if (e.sim_tier === 'focus') score += 100;
      if (threadOwners.has(e.entity_id)) score += 30;
      if (e.state.proactive_reach) score += 25;
      if (isRomanceActive(e)) score += 15;
      const floorGap = Math.max(0, currentFloor - e.last_mentioned_floor);
      if (floorGap <= 6) score += 20 - floorGap * 2;
      return { entity: e, score };
    })
    .sort((a, b) => b.score - a.score);

  const focusNpcIds: string[] = [];
  const peripheralNpcIds: string[] = [];

  for (const item of candidates) {
    if (
      item.entity.sim_tier !== 'peripheral' &&
      focusNpcIds.length < maxFocus &&
      item.score >= 15
    ) {
      focusNpcIds.push(item.entity.entity_id);
    } else {
      peripheralNpcIds.push(item.entity.entity_id);
    }
  }

  // 没有高分焦点时，只从允许细演的人物中补足至多两位。
  if (maxFocus > 0 && focusNpcIds.length === 0 && peripheralNpcIds.length > 0) {
    for (const { entity } of candidates) {
      if (entity.sim_tier === 'peripheral') continue;
      focusNpcIds.push(entity.entity_id);
      peripheralNpcIds.splice(peripheralNpcIds.indexOf(entity.entity_id), 1);
      if (focusNpcIds.length >= Math.min(maxFocus, 2)) break;
    }
  }

  const peripheralFactionIds = factionTurnEnabled
    ? snapshot.entities
        .filter((e) => e.kind === 'faction' && e.status === 'active' && e.sim_tier !== 'background')
        .map((e) => e.entity_id)
    : [];

  return { focusNpcIds, peripheralNpcIds, peripheralFactionIds, missedPromises };
}

function nextThreadId(threads: ThreadRecord[]): string {
  let max = 0;
  for (const t of threads) {
    const m = t.thread_id.match(/^T(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `T${max + 1}`;
}

function applyMetricChange(
  existing: WorldMetric | undefined,
  op: WorldDelta['metric_ops'][number],
  storyDay: number | null = null,
): { metric: WorldMetric; burstResolved: boolean } {
  const kind = existing?.kind ?? op.kind;
  const maxStep = kind === 'growth' ? 8 : 35;
  let value: number;
  const prevValue = existing?.value ?? (kind === 'growth' ? 0 : 50);
  if (!existing) {
    // 新建刻度直接接受模型初值（仅约束在 [0, 100]），不再从虚拟 50 做步长钳制
    const raw =
      op.value !== undefined
        ? op.value
        : (kind === 'growth' ? 0 : 50) + (op.delta ?? 0);
    value = Math.max(0, Math.min(100, raw));
  } else {
    value = prevValue;
    if (op.delta !== undefined) {
      const clampedDelta = Math.max(-maxStep, Math.min(maxStep, op.delta));
      value = Math.max(0, Math.min(100, value + clampedDelta));
    } else if (op.value !== undefined) {
      const diff = op.value - value;
      const clampedDiff = Math.max(-maxStep, Math.min(maxStep, diff));
      value = Math.max(0, Math.min(100, value + clampedDiff));
    }
  }
  const rounded = Math.round(value);
  // 若该高压刻度原先已触及引爆线 (>=80) 且本轮明显泄压回落 (>=15)，记录引爆冷却日防连环爆
  const burstResolved = kind === 'pressure' && prevValue >= 80 && prevValue - rounded >= 15;
  const trend =
    op.trend ??
    (existing
      ? rounded > existing.value
        ? 'rising'
        : rounded < existing.value
          ? 'falling'
          : 'stable'
      : 'stable');
  return {
    burstResolved,
    metric: {
      metric_id: existing?.metric_id ?? op.metric_id ?? makeId('met'),
      name: op.name.trim() || existing?.name || '',
      kind,
      value: rounded,
      trend,
      region_id: op.region_id ?? existing?.region_id ?? null,
      faction_id: op.faction_id ?? existing?.faction_id ?? null,
      visibility: op.visibility ?? existing?.visibility ?? 'public',
      rationale: op.rationale || existing?.rationale || '',
      last_burst_day: burstResolved ? storyDay : (existing?.last_burst_day ?? null),
    },
  };
}

// ── Stage 1 确定性落地 ───────────────────────────────────────
export interface ApplyContext {
  calendarShift?: number;
  resourceFields?: ResourceField[];
  chatId: string;
  revId: string;
  floor: number;
  storyTime: string;
  storyDay: number | null;
  storyOrder: number;
  stanceEnabled: boolean;
  factionTurnEnabled?: boolean;
  physiologyEnabled?: boolean;
  skillsEnabled?: boolean;
  romanceAuto?: boolean;
  romanceTargetGender?: 'opposite' | 'female' | 'male' | 'any';
  playerName?: string;
  ancestorRevIds?: Set<string>;
  existingMemories?: readonly MemoryRecord[];
  rng?: () => number;
}

function cleanStringList(list: readonly string[] | undefined, maxCount = 8): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list ?? []) {
    const s = raw.trim();
    if (!s) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxCount) break;
  }
  return out;
}

/** 只按选中的完整路径取数。缺值可沿用该分支已保存的值，新增路径不采信表单里的旧数值。 */
export function selectResourceFields(
  saved: ResourceField[], available: ResourceField[] = [], keys = saved.map(resourceFieldKey),
): ResourceField[] {
  const byPath = new Map([...saved, ...available].map(f => [resourceFieldKey(f), f]));
  return keys.flatMap(key => byPath.get(key) ?? []);
}

/** 只比较明确的名称和完整路径。别称与正文含义由现场提取判断。 */
export function updateStoryResources(
  p: ProtagonistState,
  { resource_changes: changes, note_resources: note }: Pick<ProtagonistUpdateInput, 'resource_changes' | 'note_resources'>,
  previous?: ProtagonistState,
): void {
  const rows = new Map(p.story_resources?.map(r => [r.name, r.value]));
  if (previous && previous.resources !== p.resources) {
    delete p.resource_note_reviewed;
    delete p.resource_note_exclusions;
  }
  const excluded = new Set(p.resource_note_exclusions);
  if (p.resources && !p.resource_note_reviewed && note) {
    for (const { name, value } of note) if (!rows.has(name) && !excluded.has(name)) rows.set(name, value);
    p.resource_note_reviewed = true;
  }
  // 同一项同时报了不同余量或又改又删时，只搁置这一项；支持按 R1/R2 确定性槽位编号定位已有项。
  const reported = new Map<string, string | null | undefined>();
  for (const { name, value } of changes ?? []) {
    const slot = !rows.has(name) && /^R(\d+)$/i.exec(name.trim());
    const key = slot ? p.story_resources?.[Number(slot[1]) - 1]?.name : name;
    if (key === undefined) continue;
    reported.set(key, reported.has(key) && reported.get(key) !== value ? undefined : value);
  }
  for (const [name, value] of reported) {
    if (value === null) {
      rows.delete(name);
      excluded.add(name);
    } else if (value !== undefined) rows.set(name, value);
  }
  const linked = linkedResourceNames(p.resource_fields);
  for (const name of linked) rows.delete(name);
  // 整理前，已移除、改名或交回剧情的旧名称不能当成缺项补回。
  delete p.resource_note_exclusions;
  if (p.resources && !p.resource_note_reviewed) {
    if (previous?.resources === p.resources) {
      for (const { name } of previous.story_resources ?? []) excluded.add(name);
      for (const name of linkedResourceNames(previous.resource_fields)) excluded.add(name);
    }
    const omitted = [...excluded].filter(name => !rows.has(name) && !linked.has(name));
    if (omitted.length) p.resource_note_exclusions = omitted;
  }
  if (rows.size) p.story_resources = Array.from(rows, ([name, value]) => ({ name, value }));
  else delete p.story_resources;
}

/** 增量更新主角动态状态，并自动清扫已过恢复日的临时异常状态 */
function applyProtagonistState(
  snap: WorldSnapshot,
  upd: ProtagonistUpdateInput | undefined,
  fields: ApplyContext['resourceFields'],
  storyDay: number | null,
  storyTime?: string,
  playerGender?: EntityRecord['gender'],
): void {
  const cur = snap.protagonist ?? { identity: '', outfit: '', status: '', resources: '' };
  if (cur.resource_fields && fields?.length) {
    cur.resource_fields = selectResourceFields(cur.resource_fields, fields);
  }
  if (cur.status_until_day != null && storyDay !== null && cur.status_until_day <= storyDay) {
    cur.status = '';
    cur.status_until_day = null;
    delete cur.status_until_label;
  }
  const nextGender = playerGender ?? upd?.gender;
  if (!cur.gender && nextGender) cur.gender = nextGender;
  if (upd) {
    updateStoryResources(cur, upd);
    for (const key of ['identity', 'outfit'] as const) {
      if (upd[key]) cur[key] = upd[key];
    }
    if (upd.clear_status || upd.status) {
      cur.status = upd.clear_status ? '' : upd.status!;
      cur.status_until_day = null;
      delete cur.status_until_label;
    }
    if (cur.status && upd.status_until_day !== undefined) {
      cur.status_until_day = resolveSafeDay(upd.status_until_day, storyDay, storyTime);
    }
    if (cur.status && upd.status_until_label) cur.status_until_label = upd.status_until_label;
  }
  snap.protagonist = cur.identity || cur.outfit || cur.status || cur.gender || cur.resources || cur.resource_fields || cur.story_resources ? cur : undefined;
}

/** 正名优先。别名只能指向唯一对象；歧义与未匹配分开，避免误删或另建重档。 */
function matchNamedRecord(rows: readonly { name: string; aliases: string[] }[], name: string, aliases: readonly string[] = []) {
  const key = (v: string) => v.trim().toLowerCase();
  const main = key(name);
  const exact = rows.flatMap((row, i) => key(row.name) === main ? [i] : []);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const names = new Set([main, ...aliases.map(key)].filter(Boolean));
  const hits = rows.flatMap((row, i) => [row.name, ...row.aliases].some(v => names.has(key(v))) ? [i] : []);
  return hits.length > 1 ? null : hits[0] ?? -1;
}

function applyItemOps(
  snap: WorldSnapshot,
  ops: readonly KeyItemOpInput[],
  notes: string[],
  playerName?: string,
): void {
  if (!Array.isArray(snap.items)) snap.items = [];
  for (const op of ops) {
    const cleanName = op.name.trim();
    if (!cleanName) continue;
    const idx = matchNamedRecord(snap.items, cleanName, op.aliases);
    if (idx === null) { notes.push(`物品名称有歧义，已跳过:${cleanName}`); continue; }
    if (op.op === 'remove' || op.quantity === 0) {
      if (idx >= 0) {
        const removed = snap.items.splice(idx, 1)[0];
        notes.push(op.quantity === 0 && op.op !== 'remove' ? `数量归零移除物品:${removed.name}` : `移除物品:${removed.name}`);
      }
      continue;
    }
    const cleanOwner = op.owner ? normalizePlayerLabel(op.owner, playerName) : '';
    if (idx >= 0) {
      const cur = snap.items[idx];
      if (op.aliases?.length) {
        cur.aliases = cleanStringList([...cur.aliases, ...op.aliases], 6).filter((a) => a !== cur.name);
      }
      if (cleanOwner) cur.owner = cleanOwner;
      if (op.location) cur.location = op.location.trim();
      if (op.brief) cur.brief = op.brief.trim();
      if (op.detail) cur.detail = op.detail.trim();
      if (op.status !== undefined) {
        cur.status = op.status.trim() || undefined;
      }
      if (op.quantity !== undefined) cur.quantity = op.quantity;
    } else {
      snap.items.push({
        item_id: makeId('itm'),
        name: cleanName,
        aliases: cleanStringList(op.aliases, 6).filter((a) => a !== cleanName),
        owner: cleanOwner || playerName?.trim() || '主角',
        location: op.location ? op.location.trim() : '',
        brief: op.brief ? op.brief.trim() : '',
        ...(op.detail ? { detail: op.detail.trim() } : {}),
        ...(op.status ? { status: op.status.trim() } : {}),
        ...(op.quantity !== undefined ? { quantity: op.quantity } : {}),
      });
    }
  }
}

function applyClueOps(
  snap: WorldSnapshot,
  ops: readonly ClueOpInput[],
  allowPublic: boolean,
  notes: string[],
  playerName?: string,
): boolean {
  snap.clues = normalizeClues(snap.clues, playerName);
  const before = JSON.stringify(snap.clues);
  for (const op of ops) {
    const index = op.clue_id ? snap.clues.findIndex(c => c.clue_id === op.clue_id) : -1;
    const current = snap.clues[index];
    if (op.clue_id && !current) continue;
    if (!allowPublic && current?.visibility === 'public') {
      if (op.op === 'resolve') notes.push(`物理隔离拦截:幕后不可直接结案删除公开线索(${current.title})`);
      continue;
    }
    // 结案必须指明原编号，不按标题猜测要删哪一面。
    if (op.op === 'resolve') {
      if (!current) continue;
      snap.clues.splice(index, 1);
      notes.push(`线索结案:${current.title}${op.resolution ? `（${op.resolution}）` : ''}`);
      continue;
    }
    const playerAware = op.knowers?.some(ref => isPlayerRef(ref, playerName));
    const visibility = !allowPublic ? 'secret' : playerAware ? 'public' : op.visibility ?? current?.visibility ?? 'public';
    // 由秘密转为部分知情时，只采信这次明确提供的公开问题，绝不继承秘密的编号或内容。
    const same = current?.visibility === visibility;
    if (current && !same && !op.question) continue;
    upsertClue(snap.clues, { ...op, visibility, title: same ? current.title : op.title, clue_id: undefined }, playerName);
  }
  return before !== JSON.stringify(snap.clues);
}

function applySkillOps(snap: WorldSnapshot, ops: readonly ProtagonistSkillOpInput[], notes: string[]): void {
  if (!Array.isArray(snap.skills)) snap.skills = [];
  for (const op of ops) {
    const cleanName = op.name.trim();
    if (!cleanName) continue;
    const idx = matchNamedRecord(snap.skills, cleanName, op.aliases);
    if (idx === null) { notes.push(`技能名称有歧义，已跳过:${cleanName}`); continue; }
    if (op.op === 'remove') {
      if (idx >= 0) {
        const removed = snap.skills.splice(idx, 1)[0];
        notes.push(`移除技能:${removed.name}`);
      }
      continue;
    }
    if (idx >= 0) {
      const cur = snap.skills[idx];
      if (op.aliases?.length) {
        cur.aliases = cleanStringList([...cur.aliases, ...op.aliases], 6).filter((a) => a !== cur.name);
      }
      if (op.kind) cur.kind = op.kind.trim();
      if (op.level) cur.level = op.level.trim();
      if (op.brief) cur.brief = op.brief.trim();
      if (op.effect) cur.effect = op.effect.trim();
    } else {
      snap.skills.push({
        skill_id: makeId('skl'),
        name: cleanName,
        aliases: cleanStringList(op.aliases, 6).filter((a) => a !== cleanName),
        ...(op.kind ? { kind: op.kind.trim() } : {}),
        ...(op.level ? { level: op.level.trim() } : {}),
        brief: op.brief ? op.brief.trim() : '',
        ...(op.effect ? { effect: op.effect.trim() } : {}),
      });
    }
  }
}

/** 同步快照中按实体名称引用的外键（物品归属、线索名单、组织首领/控制者、传闻渠道） */
export function renameEntityNameRefs(snap: WorldSnapshot, oldNames: readonly string[], newName: string): void {
  const oldSet = new Set(oldNames.map((n) => n.trim()).filter((n) => n && n !== newName));
  if (oldSet.size === 0) return;
  const swapName = (v: string) => (oldSet.has(v.trim()) ? newName : v);
  const swapList = (list: readonly string[]) => [...new Set(list.map(swapName))];

  for (const item of snap.items ?? []) {
    if (oldSet.has(item.owner.trim())) item.owner = newName;
  }
  for (const clue of snap.clues ?? []) {
    if (clue.related_names?.length) clue.related_names = swapList(clue.related_names);
    if (clue.knowers?.length) clue.knowers = swapList(clue.knowers);
    if (clue.misinformed?.length) clue.misinformed = swapList(clue.misinformed);
  }
  for (const ent of snap.entities) {
    if (ent.leader_name && oldSet.has(ent.leader_name.trim())) ent.leader_name = newName;
    if (ent.controller && oldSet.has(ent.controller.trim())) ent.controller = newName;
  }
  for (const r of snap.rumors) {
    if (r.channels?.length) r.channels = swapList(r.channels);
  }
}

/** 将归档实体 srcId 的全部外键引用与缺失字段无损迁移到目标实体 targetId（游玩新进度优先于预载旧壳） */
export function migrateMergedEntityRefs(
  snap: WorldSnapshot,
  src: EntityRecord,
  dst: EntityRecord,
  dstWasUnintroduced = false,
): void {
  const srcId = src.entity_id;
  const dstId = dst.entity_id;
  const swap = (id: string) => (id === srcId ? dstId : id);

  // 记录不可变合并谱系：不原地篡改历史 MemoryRecord，由检索与投影层按 merged_from_ids 自动归并，保证分支回滚安全
  dst.merged_from_ids = [
    ...new Set([...(dst.merged_from_ids ?? []), srcId, ...(src.merged_from_ids ?? [])]),
  ].filter((id) => id !== dstId);

  // 判断 src 是否承载了比 dst 更新鲜的游玩动态（例如 dst 是冷启动 unintroduced 预载壳，而 src 刚在正文里互动过）
  const srcIsFresher =
    dstWasUnintroduced ||
    (src.last_mentioned_floor ?? 0) > (dst.last_mentioned_floor ?? 0) ||
    (src.last_mentioned_day != null &&
      (dst.last_mentioned_day == null || src.last_mentioned_day > dst.last_mentioned_day));

  // 合并实体元数据与状态字段
  if (!dst.identity_anchor.trim() && src.identity_anchor.trim()) {
    dst.identity_anchor = src.identity_anchor;
  }
  if (!dst.speech_habit && src.speech_habit) dst.speech_habit = src.speech_habit;
  if (!dst.appearance && src.appearance) dst.appearance = src.appearance;
  if (!dst.personality && src.personality) dst.personality = src.personality;
  if (!dst.background && src.background) dst.background = src.background;
  if (!dst.age && src.age) dst.age = src.age;
  if (!dst.birth_date && src.birth_date) dst.birth_date = src.birth_date;
  if (!dst.avatar_ref && src.avatar_ref) dst.avatar_ref = src.avatar_ref;
  if ((!dst.gender || dst.gender === 'other') && src.gender) dst.gender = src.gender;
  if (!dst.attachment_style && src.attachment_style) dst.attachment_style = src.attachment_style;
  if (!dst.core_boundary && src.core_boundary) dst.core_boundary = src.core_boundary;
  if (src.scars?.length) {
    for (const sc of src.scars) appendEntityScar(dst, sc);
  }
  // 按三态语义合并恋爱模式（保护既有 on/blocked）
  const dstMode = effectiveRomanceMode(dst);
  const srcMode = effectiveRomanceMode(src);
  if (dstMode === 'blocked' || (dstMode === 'auto' && srcMode === 'blocked')) {
    dst.romance_mode = 'blocked';
  } else if (dstMode === 'on' || srcMode === 'on') {
    dst.romance_mode = 'on';
  }
  if (!dst.romance_temperament && src.romance_temperament) {
    dst.romance_temperament = src.romance_temperament;
  }
  // 孕哺状态优先，同级才比较生理检查日。
  if (src.physiology) {
    const ongoing = (p: NonNullable<EntityRecord['physiology']>) =>
      p.conception_day != null || p.lactation_month !== undefined;
    const a = src.physiology, b = dst.physiology;
    if (!b || (ongoing(a) !== ongoing(b)
      ? ongoing(a)
      : (a.last_checked_day ?? -Infinity) > (b.last_checked_day ?? -Infinity))) {
      dst.physiology = structuredClone(a);
    }
  }
  for (const fk of [
    'doctrine',
    'leverage',
    'faction_goal',
    'territory',
    'leader_name',
    'external_relations',
    'controller',
    'situation',
  ] as const) {
    if ((!dst[fk] || srcIsFresher) && src[fk]) dst[fk] = src[fk];
  }
  if (!dst.ruler_faction_id && src.ruler_faction_id && src.ruler_faction_id !== dstId) {
    dst.ruler_faction_id = src.ruler_faction_id;
  }
  dst.last_mentioned_floor = Math.max(dst.last_mentioned_floor ?? 0, src.last_mentioned_floor ?? 0);
  if (src.last_mentioned_day != null && (dst.last_mentioned_day == null || src.last_mentioned_day > dst.last_mentioned_day)) {
    dst.last_mentioned_day = src.last_mentioned_day;
  }
  if (src.locked_fields.length) {
    dst.locked_fields = [...new Set([...dst.locked_fields, ...src.locked_fields])];
  }
  if (
    src.state.location_region_id &&
    src.state.location_region_id !== dstId &&
    (!dst.state.location_region_id || srcIsFresher)
  ) {
    dst.state.location_region_id = src.state.location_region_id;
  }
  if (src.state.proactive_reach && (!dst.state.proactive_reach || srcIsFresher)) {
    dst.state.proactive_reach = structuredClone(src.state.proactive_reach);
  }
  if (src.state.last_voice_snippet && (!dst.state.last_voice_snippet || srcIsFresher)) {
    dst.state.last_voice_snippet = src.state.last_voice_snippet;
  }
  // 动作和计划来自同一份进度，不能把预载壳的旧计划接到新动作后面。
  if (src.state.doing && (srcIsFresher || !dst.state.doing)) {
    dst.state.doing = src.state.doing;
    dst.state.next_intent = src.state.next_intent;
  } else if (src.state.next_intent && src.state.doing === dst.state.doing && !dst.state.next_intent) {
    dst.state.next_intent = src.state.next_intent;
  }
  for (const k of [
    'location_detail',
    'mood_state',
    'current_goal',
    'inner_burden',
    'secret_scheme',
    'anomaly_trace',
    'resources',
    'attire_items',
    'injury_stamina',
    'afterglow_note',
  ] as const) {
    if (src.state[k] && (!dst.state[k] || srcIsFresher)) {
      dst.state[k] = src.state[k] as never;
    }
  }

  for (const e of snap.entities) {
    if (e.parent_id === srcId) e.parent_id = e.entity_id === dstId ? null : dstId;
    if (e.ruler_faction_id === srcId) e.ruler_faction_id = e.entity_id === dstId ? null : dstId;
    if (e.state.location_region_id === srcId) {
      e.state.location_region_id = e.entity_id === dstId ? null : dstId;
    }
    if (e.adjacent_region_ids?.includes(srcId)) {
      e.adjacent_region_ids = [
        ...new Set(e.adjacent_region_ids.map(swap).filter((id) => id !== e.entity_id)),
      ];
    }
  }
  for (const t of snap.threads) {
    if (t.owner_id === srcId) t.owner_id = dstId;
    if (t.location_region_id === srcId) t.location_region_id = dstId;
    if (t.counterparty_ids.includes(srcId)) {
      t.counterparty_ids = [...new Set(t.counterparty_ids.map(swap))];
    }
  }
  for (const m of snap.metrics) {
    if (m.region_id === srcId) m.region_id = dstId;
    if (m.faction_id === srcId) m.faction_id = dstId;
  }
  for (const r of snap.rumors) {
    if (r.origin_region_id === srcId) r.origin_region_id = dstId;
    if (r.channels.includes(srcId)) r.channels = [...new Set(r.channels.map(swap))];
  }
  const seenDisclosures = new Set<string>();
  snap.disclosure_edges = snap.disclosure_edges
    .map((d) => ({
      ...d,
      subject_id: swap(d.subject_id),
      object_id: swap(d.object_id),
    }))
    .filter((d) => {
      if (d.subject_id === d.object_id) return false;
      const key = `${d.subject_id}|${d.relation}|${d.object_id}`;
      if (seenDisclosures.has(key)) return false;
      seenDisclosures.add(key);
      return true;
    });

  // 同步快照内所有按名称引用的外键（物品/线索/首领/控制者/传闻渠道）
  renameEntityNameRefs(snap, [src.name, ...src.aliases], dst.name);

  // 合并关系边（迁移端点并去重同向边，以最后互动更新鲜/含游玩历史点的一方优先，防止预载空壳吞掉游玩进度）
  const EMOTION_RANK: Record<NonNullable<RelationEdge['emotion_state']>, number> = {
    normal: 0,
    solitude: 1,
    jealous: 2,
    cold_war: 3,
    crisis: 4,
    ruptured: 5,
  };
  const edgeFreshness = (rel: RelationEdge): number => {
    const maxPtFloor = (rel.history_points ?? []).reduce((m, p) => Math.max(m, p.floor), -1);
    const dayScore = rel.last_interaction_day != null ? rel.last_interaction_day : -1_000_000;
    return maxPtFloor * 10_000_000 + dayScore + (rel.history_points?.length ?? 0);
  };
  // 合并后的方向相同才比较授权。先保留明确授权，再按互动日、正式身份优先。
  const mandates = new Map<string, RelationEdge>();
  const dedupedRels: RelationEdge[] = [];
  for (let rel of snap.relations) {
    const fromId = swap(rel.from_id);
    const toId = swap(rel.to_id);
    if (fromId === toId) continue;
    if (rel.mandate?.trim()) {
      const key = JSON.stringify([fromId, toId]);
      const prev = mandates.get(key);
      const newer = (rel.last_interaction_day ?? -Infinity) > (prev?.last_interaction_day ?? -Infinity);
      if (!prev || newer || (rel.last_interaction_day == prev.last_interaction_day &&
          rel.from_id === fromId && rel.to_id === toId)) mandates.set(key, rel);
    }
    const index = dedupedRels.findIndex((r) => r.from_id === fromId && r.to_id === toId);
    let existing = dedupedRels[index];
    if (existing) {
      // 同一对端点只能保留一条边。公开面沿用公开记录，秘密面只迁移内部历史和带保密标记的印记。
      if ((existing.visibility === 'secret') !== (rel.visibility === 'secret')) {
        if (existing.visibility === 'secret') {
          const hidden = existing;
          existing = dedupedRels[index] = { ...rel, from_id: fromId, to_id: toId };
          rel = hidden;
        }
        rel = {
          from_id: fromId, to_id: toId, summary: '', tags: [], history_points: rel.history_points,
          modifiers: rel.modifiers.map(m => ({ ...m, visibility: 'secret' as const })),
        };
      }
      const relIsNewer = edgeFreshness(rel) > edgeFreshness(existing);
      if (rel.relation_type && (!existing.relation_type || relIsNewer)) {
        existing.relation_type = rel.relation_type;
      }
      if (rel.summary && (!existing.summary || relIsNewer)) {
        existing.summary = rel.summary;
      }
      if (rel.impression && (!existing.impression || relIsNewer)) {
        existing.impression = rel.impression;
      }
      if (rel.stance_value !== undefined && (existing.stance_value === undefined || relIsNewer)) {
        existing.stance_value = rel.stance_value;
        existing.stance_stage = rel.stance_stage;
        existing.stance_daily_gain = rel.stance_daily_gain;
        existing.stance_daily_key = rel.stance_daily_key;
      }
      if (rel.trust_value !== undefined && (existing.trust_value === undefined || relIsNewer)) {
        existing.trust_value = rel.trust_value;
      }
      if (
        rel.affection_value !== undefined &&
        (existing.affection_value === undefined || relIsNewer)
      ) {
        existing.affection_value = rel.affection_value;
        existing.affection_stage = rel.affection_stage;
        existing.affection_daily_gain = rel.affection_daily_gain;
        existing.affection_daily_key = rel.affection_daily_key;
      }
      if (rel.desire_value !== undefined && (existing.desire_value === undefined || relIsNewer)) {
        existing.desire_value = rel.desire_value;
        existing.desire_stage = rel.desire_stage;
      }
      if (rel.formal_title && (!existing.formal_title || relIsNewer)) {
        existing.formal_title = rel.formal_title;
      }
      if (rel.former_title && (!existing.former_title || relIsNewer)) {
        existing.former_title = rel.former_title;
      }
      existing.private_interaction_count =
        (existing.private_interaction_count ?? 0) + (rel.private_interaction_count ?? 0) || undefined;
      existing.neglect_rounds = Math.max(existing.neglect_rounds ?? 0, rel.neglect_rounds ?? 0) || undefined;
      const eRank = EMOTION_RANK[existing.emotion_state ?? 'normal'];
      const rRank = EMOTION_RANK[rel.emotion_state ?? 'normal'];
      if (rRank > eRank) {
        existing.emotion_state = rel.emotion_state;
        existing.emotion_turns_left = rel.emotion_turns_left;
      }
      existing.crisis_strikes = Math.max(existing.crisis_strikes ?? 0, rel.crisis_strikes ?? 0) || undefined;
      if (rel.trust_locked) existing.trust_locked = true;
      existing.trust_unlock_progress =
        Math.max(existing.trust_unlock_progress ?? 0, rel.trust_unlock_progress ?? 0) || undefined;
      if (rel.ever_reached_intimate) existing.ever_reached_intimate = true;
      const mergedMs = [...new Set([...(existing.unlocked_milestones ?? []), ...(rel.unlocked_milestones ?? [])])];
      if (mergedMs.length > 0) existing.unlocked_milestones = mergedMs;
      if (rel.last_affection_type && (!existing.last_affection_type || relIsNewer)) {
        existing.last_affection_type = rel.last_affection_type;
        existing.repeat_affection_streak = rel.repeat_affection_streak;
      }
      if (
        rel.last_interaction_day != null &&
        (existing.last_interaction_day == null || rel.last_interaction_day > existing.last_interaction_day)
      ) {
        existing.last_interaction_day = rel.last_interaction_day;
      }
      if (
        rel.last_desire_decay_day != null &&
        (existing.last_desire_decay_day == null || rel.last_desire_decay_day > existing.last_desire_decay_day)
      ) {
        existing.last_desire_decay_day = rel.last_desire_decay_day;
      }
      if (
        rel.last_stance_decay_day != null &&
        (existing.last_stance_decay_day == null || rel.last_stance_decay_day > existing.last_stance_decay_day)
      ) {
        existing.last_stance_decay_day = rel.last_stance_decay_day;
      }
      existing.tags = [...new Set([...(existing.tags ?? []), ...(rel.tags ?? [])])];
      if (!Array.isArray(existing.modifiers)) existing.modifiers = [];
      for (const mod of rel.modifiers ?? []) {
        if (!existing.modifiers.some((x) => x.label === mod.label)) existing.modifiers.push(mod);
      }
      const seenPts = new Set<string>();
      existing.history_points = [...(existing.history_points ?? []), ...(rel.history_points ?? [])]
        .sort((a, b) => a.floor - b.floor)
        .filter((pt) => {
          const key = `${pt.rev_id}|${pt.axis}|${pt.value}|${pt.reason}`;
          if (seenPts.has(key)) return false;
          seenPts.add(key);
          return true;
        })
        .slice(-60);
    } else {
      dedupedRels.push({ ...rel, from_id: fromId, to_id: toId });
    }
  }
  for (const edge of dedupedRels) {
    const granted = mandates.get(JSON.stringify([edge.from_id, edge.to_id]));
    if (granted) edge.mandate = granted.mandate;
  }
  snap.relations = dedupedRels;
}

const canReveal = (e: EntityRecord) => e.visibility === 'secret' && !e.locked_fields.includes('visibility');

function milestoneVisibility(snap: WorldSnapshot, id: string): 'public' | 'secret' {
  const npc = snap.entities.find(e => e.entity_id === id);
  const edge = snap.relations.find(r => r.from_id === id && r.to_id === 'PLAYER');
  return npc?.visibility === 'secret' || edge?.visibility === 'secret' ? 'secret' : 'public';
}

/** 统一「保密 → 公开（曝光/泄露/主动走向前台）」升格入口（SSOT） */
function promoteEntityToPublic(
  snap: WorldSnapshot,
  e: EntityRecord,
  opts: { floor: number; storyDay: number | null; source: 'stage1' | 'stage2'; revealNote?: string },
  notes: string[],
): boolean {
  if (!canReveal(e)) return false;
  const cleanNote =
    opts.revealNote
      ? opts.revealNote.trim()
      : opts.source === 'stage1'
        ? '正文现身/曝光'
        : '幕后浮出水面';
  e.visibility = 'public';
  e.revealed_at_floor = opts.floor;
  if (opts.storyDay !== null) e.revealed_at_day = opts.storyDay;
  else delete e.revealed_at_day;
  e.reveal_note = cleanNote;
  e.state.changed_fields = [...new Set([...e.state.changed_fields, 'visibility'])];
  if (opts.source === 'stage1') {
    for (const rel of snap.relations) {
      if (rel.visibility === 'secret' && ((rel.from_id === e.entity_id && rel.to_id === 'PLAYER') || (rel.from_id === 'PLAYER' && rel.to_id === e.entity_id))) {
        publishRelationSurface(rel);
      }
    }
  }
  notes.push(`曝光公开:${e.name}（${cleanNote}）`);
  return true;
}

/** 正文与幕后按同一口径解析发源地和渠道。无效的指定来源不能变成即时公开的风声。 */
function resolveRumorSource(
  entities: EntityRecord[],
  input: Pick<WorldDelta['rumor_ops'][number], 'origin_region_id' | 'channels'>,
  notes: string[],
  sceneRegionId?: string | null,
  eligible: (e: EntityRecord) => boolean = e => e.status === 'active',
) {
  const origin = findEntity(entities.filter((e) => e.kind === 'region'), input.origin_region_id);
  if (input.origin_region_id && (!origin || !eligible(origin))) {
    notes.push(`传闻发源地无效:${input.origin_region_id}`);
    return;
  }
  const channels = new Set<string>();
  let originId = origin?.entity_id ?? sceneRegionId ?? null;
  for (const name of input.channels ?? []) {
    const entity = findEntity(entities, name);
    if (!entity || !eligible(entity)) continue;
    channels.add(entity.entity_id);
    if (entity.kind === 'region') originId ??= entity.entity_id;
  }
  if (input.channels?.length && !channels.size) {
    notes.push(`传闻渠道无效:${input.channels.join('、')}`);
    return;
  }
  return { originId, channelIds: [...channels] };
}

function appendRevealPublicRumorIfMissing(
  snap: WorldSnapshot,
  subjectName: string,
  detail: string,
  opts: { originRegionId: string | null; spreadScope: 'local' | 'regional' | 'global'; storyDay: number | null },
): void {
  const cleanName = subjectName.trim();
  if (!cleanName) return;
  const alreadyCovered = snap.rumors.some(
    (r) =>
      r.visibility === 'public' &&
      r.status !== 'dead' &&
      r.core_fact === detail.trim() && r.origin_region_id === opts.originRegionId &&
      (opts.storyDay === null || r.created_day === opts.storyDay || r.earliest_reveal_day === opts.storyDay),
  );
  if (alreadyCovered) return;
  const text = detail.trim();
  snap.rumors.push({
    rumor_id: makeId('rum'),
    status: 'ripe',
    core_fact: text,
    mutated_text: text,
    channels: opts.originRegionId ? [opts.originRegionId] : [],
    origin_region_id: opts.originRegionId,
    created_day: opts.storyDay ?? undefined,
    spread_scope: opts.spreadScope,
    earliest_reveal_day: opts.storyDay ?? 0,
    ttl_days: 7,
    visibility: 'public',
  });
}

/** 动作一旦实际改变，旧计划失效。锁定、未更新和重复上报均不算换动作。 */
export function updateActivity(
  e: EntityRecord, update: Partial<Omit<EntityRecord['state'], 'proactive_reach'>>,
  changed: string[], source: 'scene' | 'backstage' | 'manual',
) {
  const set = <K extends keyof EntityRecord['state']>(key: K, value: EntityRecord['state'][K] | undefined) => {
    if (value === undefined || (source !== 'manual' && e.locked_fields.includes(key))) return;
    if (e.state[key] === value) return;
    e.state[key] = value;
    changed.push(key);
  };
  set('doing', update.doing);
  set('next_intent', update.next_intent ?? (changed.includes('doing') && !e.locked_fields.includes('next_intent') ? '' : undefined));
  set('mood_state', update.mood_state);
  set('current_goal', update.current_goal);
  set('inner_burden', update.inner_burden);
  set('anomaly_trace', update.anomaly_trace);
  set('resources', update.resources);
  set('attire_items', update.attire_items);
  set('injury_stamina', update.injury_stamina);
  set('afterglow_note', update.afterglow_note);
  if (!update.afterglow_note && e.state.afterglow_note && !e.locked_fields.includes('afterglow_note') &&
    changed.some(key => key === 'doing' || key === 'mood_state' || key === 'location_detail')) {
    delete e.state.afterglow_note;
    changed.push('afterglow_note');
  }
}

/** 地区和细处一起迁移，未知地区与字段锁均不能造成新旧地址混搭。 */
function moveEntity(
  e: EntityRecord, regions: EntityRecord[], regionRef: string | null | undefined,
  detail: string | undefined, changed: string[],
): void {
  const id = regionRef == null ? regionRef : findEntity(regions, regionRef)?.entity_id;
  if (regionRef && !id) return;
  const relocating = id !== undefined && id !== e.state.location_region_id;
  if (relocating && (e.locked_fields.includes('location_region_id') ||
    (e.locked_fields.includes('location_detail') && e.state.location_detail !== (detail ?? '')))) return;
  if (relocating) {
    e.state.location_region_id = id;
    changed.push('location_region_id');
  }
  const next = relocating ? detail ?? '' : detail;
  if (next !== undefined && !e.locked_fields.includes('location_detail') && next !== e.state.location_detail) {
    e.state.location_detail = next;
    changed.push('location_detail');
  }
}

/** 只还原同段内被旁白隔开的相邻完整引文。说话人仍由书记员指定，不从旁白猜人。 */
function dialogueSegments(text: string, sources: readonly string[], otherNames: string[]): string[] {
  for (const source of sources) {
    const quotes = [...source.matchAll(/“[^“”\r\n]+”|「[^「」\r\n]+」|『[^『』\r\n]+』|"[^"\r\n]+"/gu)];
    for (let i = 0; i < quotes.length; i++) {
      const parts: string[] = [];
      let offset = 0;
      for (let j = i; j < quotes.length; j++) {
        const q = quotes[j];
        const part = q[0].slice(1, -1);
        if (!text.startsWith(part, offset)) break;
        if (j > i) {
          const prev = quotes[j - 1];
          const gap = source.slice(prev.index + prev[0].length, q.index);
          if (q[0][0] !== prev[0][0] || !/^[^“”「」『』"\r\n。！？!?：:；;.]+[，,][ \t]*$/u.test(gap)) break;
          if (otherNames.some(name => name && gap.includes(name))) break;
        }
        parts.push(part);
        offset += part.length;
        if (offset === text.length) return parts;
      }
    }
  }
  return [];
}

/** 逐句核对本轮原文。署名只建立检索关联，不能让说话者自动获悉整楼内容。 */
function chronicleDialogue(
  input: NonNullable<Stage1Output['chronicle_entry']>['key_dialogue'],
  entities: EntityRecord[],
  ctx: ApplyContext & { dialogueSources?: readonly string[] },
  notes: string[],
) {
  const speakers = new Set<string>();
  if (!Array.isArray(input)) return { speakers, text: input || undefined };
  const lines: string[] = [];
  const source = ctx.dialogueSources;
  let skipped = 0;
  for (const { speaker_name, text } of input) {
    const player = isPlayerRef(speaker_name, ctx.playerName);
    const npc = !player && findEntity(entities, speaker_name);
    const named = npc && npc.kind === 'npc' && npc.status === 'active' && npc.visibility !== 'secret' ? npc : undefined;
    const name = player ? ctx.playerName?.trim() || '主角' : named?.name ?? speaker_name;
    const known = player || named || !source || source.some(s => s.includes(speaker_name));
    let parts: string[] = [];
    if (known && (!source || source.some(s => s.includes(text)))) parts = [text];
    else if (known && source) {
      const others = entities.filter(e => e.kind === 'npc' && e !== named).flatMap(e => [e.name, ...e.aliases]);
      if (!player && ctx.playerName) others.push(ctx.playerName);
      parts = dialogueSegments(text, source, others);
    }
    if (!parts.length) {
      skipped++;
      continue;
    }
    for (const part of parts) lines.push(`${name}：${part}`);
    if (player) speakers.add('PLAYER');
    else if (named) speakers.add(named.entity_id);
  }
  if (skipped) notes.push(`未能核对原文或说话人，略过 ${skipped} 句对白`);
  return { speakers, text: lines.join('\n') || undefined };
}

export function applyStage1Output(
  base: WorldSnapshot,
  out: Stage1Output,
  ctx: ApplyContext & { dialogueSources?: readonly string[] },
): {
  snapshot: WorldSnapshot;
  memories: MemoryRecord[];
  playerRegionId: string | null;
  notes: string[];
  missedThreadIds: string[];
} {
  const snap = cloneSnapshot(base);
  if (ctx.calendarShift !== undefined) rebaseSnapshotDays(snap, ctx.calendarShift, ctx.storyTime);
  const outcomes = new Map<string, GoalOutcome>();
  // 焦点与人物变动只属于本轮，跳过或未完成幕后时也不能继承上轮焦点。
  snap.last_round_highlights = [];
  for (const e of snap.entities) {
    e.state.changed_fields = [];
  }
  const memories: MemoryRecord[] = [];
  const notes: string[] = [];

  // 0. 天时/天气与过夜余波自动失效（跨天或大跳 ≥8 小时自动清空过期天气与昨日余波，防白天挂昨晚睡裙等时间错位）
  const prevKnownDay =
    snap.weather_day ??
    snap.entities.reduce(
      (maxD, e) => (e.last_mentioned_day != null && e.last_mentioned_day > maxD ? e.last_mentioned_day : maxD),
      -1,
    );
  const crossedNewDay = ctx.storyDay !== null && prevKnownDay >= 0 && ctx.storyDay > prevKnownDay;
  const bigTimeJump = typeof out.time_span_hours === 'number' && out.time_span_hours >= 8;
  if (crossedNewDay || bigTimeJump) {
    for (const e of snap.entities) {
      if (e.state.afterglow_note && !e.locked_fields.includes('afterglow_note')) {
        delete e.state.afterglow_note;
      }
    }
  }
  if (out.weather?.trim()) {
    snap.weather = out.weather.trim();
    snap.weather_day = ctx.storyDay;
  } else if (snap.weather) {
    const crossedWeatherDay =
      ctx.storyDay !== null && snap.weather_day != null && ctx.storyDay > snap.weather_day;
    const bigSpanNoDay = ctx.storyDay === null && bigTimeJump;
    if (crossedWeatherDay || bigSpanNoDay) {
      delete snap.weather;
      snap.weather_day = null;
    }
  }

  // 1. 按明确的层级分隔符定位，主角在同一地区移动也要更新细处。
  let playerRegionId: string | null = null;
  if (out.player_location.trim()) {
    const segs = out.player_location
      .split(/\s*[/｜|]\s*/)
      .map((s) => s.trim())
      .filter((s) => Boolean(s));
    const regionsOnly = snap.entities.filter((e) => e.kind === 'region' && e.status !== 'archived');
    let region: EntityRecord | undefined;
    for (let idx = segs.length - 1; idx >= 0; idx--) {
      region = findEntity(regionsOnly, segs[idx]);
      if (region) break;
    }
    const regionName = segs[0] ?? '';
    if (!region && regionName) {
      region = {
        entity_id: makeId('reg'),
        kind: 'region',
        name: regionName,
        aliases: [],
        identity_anchor: regionName,
        locked_fields: [],
        status: 'active',
        last_mentioned_floor: ctx.floor,
        last_mentioned_day: ctx.storyDay,
        state: {
          location_region_id: null,
          location_detail: out.player_location,
          doing: '',
          mood_state: '',
          next_intent: '',
          core_stagnant_rounds: 0,
          changed_fields: ['新建'],
        },
      };
      snap.entities.push(region);
    } else if (region) {
      moveEntity(region, regionsOnly, undefined, out.player_location, region.state.changed_fields);
    }
    playerRegionId = region?.entity_id ?? null;
  }

  // 1.5 暂代名揭晓真名自动合并（含全图外键与按名引用迁移、不可变合并谱系、保护主角名与已故/锁定名）
  for (const ren of out.entity_renames ?? []) {
    const fromName = ren.from_name.trim();
    const toName = ren.to_name.trim();
    if (!fromName || !toName || fromName === toName) continue;
    const src = findEntity(snap.entities, fromName);
    if (!src || src.status === 'deceased' || src.locked_fields.includes('name')) continue;
    if (src.kind === 'npc' && isPlayerRef(toName, ctx.playerName)) {
      notes.push(`拦截将NPC改名为主角:${fromName}→${toName}`);
      continue;
    }
    const dupTarget = findEntity(snap.entities, toName);
    if (dupTarget && dupTarget.entity_id !== src.entity_id) {
      if (dupTarget.status === 'deceased' || dupTarget.kind !== src.kind) continue;
      if (!dupTarget.aliases.includes(src.name)) dupTarget.aliases.push(src.name);
      for (const a of src.aliases) {
        if (
          a !== dupTarget.name &&
          !(dupTarget.kind === 'npc' && isPlayerRef(a, ctx.playerName)) &&
          !dupTarget.aliases.includes(a)
        ) {
          dupTarget.aliases.push(a);
        }
      }
      const dstWasUnintroduced = dupTarget.status === 'unintroduced';
      if (dupTarget.status === 'unintroduced' || dupTarget.status === 'sleeping_auto') {
        dupTarget.status = 'active';
      }
      dupTarget.name_provisional = false;
      if (src.visibility !== 'secret' && canReveal(dupTarget)) {
        dupTarget.visibility = 'public';
      }
      migrateMergedEntityRefs(snap, src, dupTarget, dstWasUnintroduced);
      if (playerRegionId === src.entity_id) playerRegionId = dupTarget.entity_id;
      src.status = 'archived';
      notes.push(`实体合并:${fromName}→${toName}`);
    } else {
      const oldName = src.name;
      src.name = toName;
      src.name_provisional = false;
      if (oldName !== toName && !src.aliases.includes(oldName)) {
        src.aliases.push(oldName);
      }
      renameEntityNameRefs(snap, [oldName], toName);
      notes.push(`揭名转正:${oldName}→${toName}`);
    }
  }

  // 2. 新实体建档（拦截玩家本人与占位词，支持地区树/组织树 parent_name 与邻近地区连线）
  const linkRegionAdjacents = (reg: EntityRecord, names?: readonly string[]) => {
    if (!names?.length) return;
    const regionsPool = snap.entities.filter((x) => x.kind === 'region' && x.status !== 'archived');
    for (const rawAdj of names) {
      const target = findEntity(regionsPool, rawAdj);
      if (!target || target.entity_id === reg.entity_id) continue;
      reg.adjacent_region_ids = [...new Set([...(reg.adjacent_region_ids ?? []), target.entity_id])];
      target.adjacent_region_ids = [
        ...new Set([...(target.adjacent_region_ids ?? []), reg.entity_id]),
      ];
    }
  };
  const pendingNewAdjacents: Array<{ reg: EntityRecord; names: string[] }> = [];
  const pendingEntityLinks: Array<{
    ent: EntityRecord;
    parentName?: string;
    regionName?: string;
    controller?: string;
  }> = [];
  const newlyCreatedSecretIds = new Set<string>();
  for (const ne of out.new_entities) {
    const cleanName = ne.name.trim();
    if (!cleanName) continue;
    if (ne.kind === 'npc' && isPlayerRef(cleanName, ctx.playerName)) {
      notes.push(`拦截主角重复建档:${cleanName}`);
      continue;
    }
    const filterAliases = (list: readonly string[] | undefined, selfName: string, kind: EntityRecord['kind']) =>
      [
        ...new Set(
          (list ?? [])
            .map((a) => a.trim())
            .filter(
              (a) =>
                a &&
                a !== selfName &&
                !(kind === 'npc' && isPlayerRef(a, ctx.playerName)),
            ),
        ),
      ];
    // 按同类型查重：避免 Step 1 自动创建的同名 region（如「青云宗」）静默吞掉同名 faction
    const sameKindEntities = snap.entities.filter((e) => e.kind === ne.kind && e.status !== 'archived');
    const existingEnt = findEntity(sameKindEntities, cleanName);
    if (existingEnt?.status === 'deceased') continue;
    if (existingEnt) {
      // 若同轮 Step 1 player_location 先建了同名地区空壳（或已有缺省旧档），无损补全本条新档案字段
      if (existingEnt.kind === ne.kind) {
        const locked = new Set(existingEnt.locked_fields);
        if (!locked.has('identity_anchor') && (!existingEnt.identity_anchor || existingEnt.identity_anchor === existingEnt.name) && ne.identity_anchor) {
          existingEnt.identity_anchor = ne.identity_anchor.trim();
        }
        if (ne.aliases?.length && !locked.has('aliases')) {
          existingEnt.aliases = [
            ...new Set([...existingEnt.aliases, ...filterAliases(ne.aliases, existingEnt.name, existingEnt.kind)]),
          ];
        }
        for (const k of [
          'appearance',
          'personality',
          'background',
          'age',
          'speech_habit',
          'core_boundary',
          'situation',
          'faction_goal',
          'doctrine',
          'leverage',
          'leader_name',
          'territory',
          'external_relations',
        ] as const) {
          const val = ne[k];
          if (!locked.has(k) && !existingEnt[k] && val) existingEnt[k] = val.trim();
        }
        if (ne.kind === 'npc') {
          for (const k of ['current_goal', 'inner_burden', 'resources'] as const) {
            if (!locked.has(k) && !existingEnt.state[k] && ne[k]) existingEnt.state[k] = ne[k];
          }
        }
        if (!locked.has('gender') && ne.gender && (!existingEnt.gender || existingEnt.gender === 'other')) {
          existingEnt.gender = ne.gender;
        }
        if (ne.kind === 'npc' && !locked.has('birth_date') && !existingEnt.birth_date) {
          const derived = deriveBirthDateFromAge(
            existingEnt.age,
            ne.birth_date ? ne.birth_date : undefined,
            ctx.storyTime,
            `${ctx.chatId}:${existingEnt.name}`,
          );
          if (derived) existingEnt.birth_date = derived;
        }
        if (ne.kind === 'region' && ne.adjacent_names?.length) {
          pendingNewAdjacents.push({ reg: existingEnt, names: ne.adjacent_names });
        }
        if (ne.parent_name || ne.region_name || ne.controller) {
          pendingEntityLinks.push({
            ent: existingEnt,
            parentName: ne.parent_name,
            regionName: ne.region_name,
            controller: ne.controller,
          });
        }
      }
      continue;
    }
    const derivedBirth =
      ne.kind === 'npc'
        ? deriveBirthDateFromAge(
            ne.age ? ne.age : undefined,
            ne.birth_date ? ne.birth_date : undefined,
            ctx.storyTime,
            `${ctx.chatId}:${cleanName}`,
          )
        : undefined;
    const createdEntity: EntityRecord = {
      entity_id: makeId(ne.kind),
      kind: ne.kind,
      name: cleanName,
      ...(ne.name_provisional ? { name_provisional: true } : {}),
      ...(ne.gender ? { gender: ne.gender } : {}),
      ...(ne.attachment_style ? { attachment_style: ne.attachment_style } : {}),
      ...(ne.core_boundary
        ? { core_boundary: ne.core_boundary.trim() }
        : {}),
      ...(ne.visibility ? { visibility: ne.visibility } : {}),
      aliases: filterAliases(ne.aliases, cleanName, ne.kind),
      merged_from_ids: [],
      identity_anchor: ne.identity_anchor,
      ...(ne.appearance ? { appearance: ne.appearance.trim() } : {}),
      ...(ne.personality ? { personality: ne.personality.trim() } : {}),
      ...(ne.background ? { background: ne.background.trim() } : {}),
      ...(ne.age ? { age: ne.age.trim() } : {}),
      speech_habit: ne.speech_habit ? ne.speech_habit.trim() : undefined,
      ...(derivedBirth ? { birth_date: derivedBirth } : {}),
      ...(ne.situation ? { situation: ne.situation.trim() } : {}),
      ...(ne.faction_goal ? { faction_goal: ne.faction_goal.trim() } : {}),
      ...(ne.doctrine ? { doctrine: ne.doctrine.trim() } : {}),
      ...(ne.leverage ? { leverage: ne.leverage.trim() } : {}),
      ...(ne.leader_name ? { leader_name: ne.leader_name.trim() } : {}),
      ...(ne.territory ? { territory: ne.territory.trim() } : {}),
      ...(ne.external_relations
        ? { external_relations: ne.external_relations.trim() }
        : {}),
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: ctx.floor,
      last_mentioned_day: ctx.storyDay,
      state: {
        location_region_id: null,
        location_detail: ne.location_detail ?? '',
        doing: '',
        mood_state: '',
        next_intent: '',
        ...(ne.current_goal ? { current_goal: ne.current_goal } : {}),
        ...(ne.inner_burden ? { inner_burden: ne.inner_burden } : {}),
        ...(ne.resources ? { resources: ne.resources } : {}),
        core_stagnant_rounds: 0,
        changed_fields: ['新建'],
      },
    };
    snap.entities.push(createdEntity);
    if (createdEntity.visibility === 'secret') newlyCreatedSecretIds.add(createdEntity.entity_id);
    pendingEntityLinks.push({
      ent: createdEntity,
      parentName: ne.parent_name,
      regionName: ne.region_name,
      controller: ne.controller,
    });
    if (ne.kind === 'region' && ne.adjacent_names?.length) {
      pendingNewAdjacents.push({ reg: createdEntity, names: ne.adjacent_names });
    }
    notes.push(`建档:${ne.name}`);
  }
  // 延后二次连线：消除同轮 new_entities 中子地区/子组织排在父实体或统治组织之前导致的解析失败
  const allRegionsNow = snap.entities.filter((e) => e.kind === 'region' && e.status !== 'archived');
  const allFactionsNow = snap.entities.filter((e) => e.kind === 'faction' && e.status !== 'archived');
  // 主事方名称和关联 ID 一起写入，建档与现场更新都不能让已消亡组织重新掌权。
  function setRegionController(reg: EntityRecord, name: string, changed?: string[]) {
    const controller = name.trim();
    if (!controller || reg.locked_fields.includes('controller')) return;
    const ruler = findEntity(allFactionsNow, controller);
    if (ruler?.status === 'deceased') return;
    if (controller !== reg.controller) changed?.push('controller');
    reg.controller = controller;
    reg.ruler_faction_id = ruler?.entity_id ?? null;
  }
  for (const link of pendingEntityLinks) {
    const ent = link.ent;
    if (link.parentName && !ent.parent_id) {
      const parentPool =
        ent.kind === 'region'
          ? allRegionsNow
          : ent.kind === 'faction'
            ? [...allFactionsNow, ...allRegionsNow]
            : [];
      const parentEnt = findEntity(parentPool, link.parentName);
      if (parentEnt && parentEnt.status !== 'deceased' && parentEnt.entity_id !== ent.entity_id) {
        ent.parent_id = parentEnt.entity_id;
      }
    }
    if (link.regionName) {
      const regEnt = findEntity(allRegionsNow, link.regionName);
      if (regEnt && regEnt.entity_id !== ent.entity_id) {
        ent.state.location_region_id = regEnt.entity_id;
      }
    } else if (!ent.state.location_region_id && ent.parent_id) {
      const parentEnt = snap.entities.find((e) => e.entity_id === ent.parent_id);
      if (ent.kind === 'region' && parentEnt) {
        ent.state.location_region_id = parentEnt.entity_id;
      } else if (ent.kind === 'faction' && parentEnt?.kind === 'region') {
        ent.state.location_region_id = parentEnt.entity_id;
      }
    }
    if (ent.kind === 'region' && link.controller && !ent.ruler_faction_id) {
      setRegionController(ent, ent.controller || link.controller);
    }
  }
  for (const item of pendingNewAdjacents) {
    linkRegionAdjacents(item.reg, item.names);
  }

  // 3. 提及可曝光身份，只有在场或远程互动才激活角色。
  const stage1RevealedIds = new Set<string>();
  for (const p of out.presence_map) {
    const e = findEntity(snap.entities, p.name);
    if (!e || e.status === 'deceased' || e.status === 'archived') continue;
    e.last_mentioned_floor = ctx.floor;
    e.last_mentioned_day = ctx.storyDay ?? e.last_mentioned_day;
    const interacting = p.mode === 'on_scene' || p.mode === 'remote';
    if (interacting && (e.status === 'sleeping_auto' || e.status === 'unintroduced')) {
      notes.push(`${e.status === 'sleeping_auto' ? '唤醒' : '登场'}:${e.name}`);
      e.status = 'active';
    }
    if (e.visibility === 'secret' && !newlyCreatedSecretIds.has(e.entity_id)) {
      const modeHint =
        p.mode === 'on_scene' ? '当面现身' : p.mode === 'remote' ? '远程现身' : '正文曝光提及';
      if (
        promoteEntityToPublic(
          snap,
          e,
          { floor: ctx.floor, storyDay: ctx.storyDay, source: 'stage1', revealNote: modeHint },
          notes,
        )
      ) {
        stage1RevealedIds.add(e.entity_id);
      }
    }
    if (interacting && e.state.proactive_reach && !e.locked_fields.includes('proactive_reach')) {
      e.state.proactive_reach = null;
    }
  }

  // 4. 在场状态更新（跳过已故与锁定字段，自动唤醒遗漏在 presence_map 外的待登场/休眠实体，并在正文出场/曝光时自动公开保密实体）
  for (const u of out.on_scene_updates) {
    const e = findEntity(snap.entities, u.name);
    if (!e || e.status === 'deceased') continue;
    if (e.status === 'unintroduced' || e.status === 'sleeping_auto') {
      e.status = 'active';
      e.last_mentioned_floor = ctx.floor;
      e.last_mentioned_day = ctx.storyDay ?? e.last_mentioned_day;
      notes.push(`登场:${e.name}`);
    }
    if (
      e.visibility === 'secret' &&
      u.visibility !== 'secret' &&
      (!newlyCreatedSecretIds.has(e.entity_id) || u.visibility === 'public')
    ) {
      if (
        promoteEntityToPublic(
          snap,
          e,
          { floor: ctx.floor, storyDay: ctx.storyDay, source: 'stage1', revealNote: u.reveal_note },
          notes,
        )
      ) {
        stage1RevealedIds.add(e.entity_id);
      }
    } else if (
      stage1RevealedIds.has(e.entity_id) &&
      u.reveal_note
    ) {
      e.reveal_note = u.reveal_note.trim();
    }
    const changed: string[] = [];

    if (u.at_player_location) {
      if (playerRegionId && e.kind !== 'region') moveEntity(e, allRegionsNow, playerRegionId, out.player_location, changed);
    } else {
      moveEntity(e, allRegionsNow, u.region_name, u.location_detail, changed);
    }
    updateActivity(e, u, changed, 'scene');
    recordGoalOutcome(outcomes, e.entity_id, changed, u.goal_outcome?.target === 'current_goal' ? u.goal_outcome : undefined);

    // 增量静态档案补全（核心外貌/性格/身世采用追加合并，绝不用单轮零碎细节抹除原设定；尊重 locked_fields）
    const setProfile = <K extends keyof EntityRecord>(
      key: K,
      val: EntityRecord[K] | undefined,
      mode: 'replace' | 'onlyWhenEmpty' | 'append' = 'replace',
    ) => {
      if (val === undefined || e.locked_fields.includes(key) || (mode === 'onlyWhenEmpty' && e[key])) return;
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!trimmed) return;
        const prev = typeof e[key] === 'string' ? (e[key] as string).trim() : '';
        if (mode === 'append' && prev && !(key === 'identity_anchor' && prev === e.name)) {
          if (prev.includes(trimmed)) return;
          const merged = `${prev}；${trimmed}`;
          if (merged.length > 320) return;
          e[key] = merged as EntityRecord[K];
        } else {
          if (prev === trimmed) return;
          e[key] = trimmed as EntityRecord[K];
        }
      } else if (e[key] === val) return;
      else e[key] = val;
      changed.push(key);
    };
    if (u.aliases?.length && !e.locked_fields.includes('aliases')) {
      const aliasSet = new Set(e.aliases);
      let aliasAdded = false;
      for (const rawAlias of u.aliases) {
        const cleanAlias = rawAlias.trim();
        if (
          cleanAlias &&
          cleanAlias !== e.name &&
          !(e.kind === 'npc' && isPlayerRef(cleanAlias, ctx.playerName)) &&
          !aliasSet.has(cleanAlias)
        ) {
          aliasSet.add(cleanAlias);
          aliasAdded = true;
        }
      }
      if (aliasAdded) {
        e.aliases = [...aliasSet];
        changed.push('aliases');
      }
    }
    if (e.kind === 'npc') {
      if (u.gender && (!e.gender || e.gender === 'other') && !e.locked_fields.includes('gender')) {
        e.gender = u.gender;
        changed.push('gender');
      }
      setProfile('age', u.age);
      setProfile('identity_anchor', u.identity_anchor, 'append');
      setProfile('appearance', u.appearance, 'append');
      setProfile('personality', u.personality, 'append');
      setProfile('background', u.background, 'append');
      setProfile('speech_habit', u.speech_habit, 'append');
      setProfile('core_boundary', u.core_boundary, 'onlyWhenEmpty');
      setProfile('attachment_style', u.attachment_style, 'onlyWhenEmpty');
      if (u.add_scar && appendEntityScar(e, u.add_scar)) {
        changed.push('scars');
      }
      const explicitBirth =
        u.birth_date ? u.birth_date.trim() : undefined;
      if ((explicitBirth || u.age) && !e.locked_fields.includes('birth_date')) {
        const ageForDerive =
          (u.age ? u.age.trim() : undefined) ??
          (explicitBirth ? computeDisplayAge(e.birth_date, ctx.storyTime, e.age) || e.age : e.age);
        const nextBirth = deriveBirthDateFromAge(
          ageForDerive,
          explicitBirth ?? e.birth_date,
          ctx.storyTime,
          `${ctx.chatId}:${e.name}`,
        );
        if (nextBirth && nextBirth !== e.birth_date) {
          e.birth_date = nextBirth;
          changed.push('birth_date');
        }
      }
    } else if (e.kind === 'region') {
      setProfile('appearance', u.appearance, 'append');
      setProfile('background', u.background, 'append');
      setProfile('situation', u.situation);
      if (u.controller) setRegionController(e, u.controller, changed);
      setProfile('external_relations', u.external_relations);
      if (u.adjacent_names?.length) linkRegionAdjacents(e, u.adjacent_names);
    } else if (e.kind === 'faction') {
      setProfile('appearance', u.appearance, 'append');
      setProfile('background', u.background, 'append');
      setProfile('faction_goal', u.faction_goal);
      setProfile('doctrine', u.doctrine);
      setProfile('leverage', u.leverage);
      setProfile('leader_name', u.leader_name);
      setProfile('territory', u.territory);
      setProfile('external_relations', u.external_relations);
    }

    if (changed.length > 0) {
      e.state.changed_fields = [...new Set([...e.state.changed_fields, ...changed])];
    }
  }

  // 5. 约定对象由现场明确指定，正文提到的人不自动成为当事人。
  const chronicleId = out.chronicle_entry?.summary.trim() ? makeId('chr') : undefined;
  for (const p of out.new_promises) {
    const cleanOwnerName = p.owner_name.trim();
    const owner = cleanOwnerName && !isPlayerRef(cleanOwnerName, ctx.playerName)
      ? findEntity(snap.entities, cleanOwnerName) : undefined;
    if (owner?.status === 'deceased') { notes.push(`防诈尸拦截:${owner.kind === 'faction' ? '已消亡组织' : '已故角色'}不可立新约(${owner.name})`); continue; }
    if (cleanOwnerName && !owner && !isPlayerRef(cleanOwnerName, ctx.playerName)) continue;
    if (owner?.status === 'unintroduced' || !p.title.trim() || !p.content.trim()) continue;
    snap.threads.push({
      thread_id: nextThreadId(snap.threads), kind: 'promise', owner_id: owner?.entity_id ?? null, counterparty_ids: ['PLAYER'],
      location_region_id: playerRegionId, title: p.title, content: p.content, frozen: true, visibility: 'public', status: 'active',
      source_memory_id: chronicleId,
      ...promiseDeadline(p, ctx.storyDay, ctx.storyTime), last_progress_time: ctx.storyTime,
    });
  }
  for (const r of out.resolved_promise_ids) {
    const t = snap.threads.find((x) => x.thread_id === r.thread_id);
    if (!r.status || t?.kind !== 'promise' || t.status !== 'active' || !r.result.trim()) continue;
    if (r.status === 'progressed') {
      t.result = r.result.trim();
      continue;
    }
    const action = { completed: '履约', cancelled: '作废', rescheduled: '改期' }[r.status];
    let detail = r.result || t.content;
    if (r.status === 'rescheduled') {
      if (!r.due_label && r.due_day == null) continue;
      const deadline = promiseDeadline(r, ctx.storyDay, ctx.storyTime);
      if (t.due_label === deadline.due_label && t.due_day === deadline.due_day && t.due_minute === deadline.due_minute) continue;
      detail = `${formatPromiseTime(t) || '原约'}改为${formatPromiseTime({ ...t, ...deadline, last_progress_time: ctx.storyTime })}，${r.result}`;
      Object.assign(t, deadline);
    } else {
      t.status = r.status;
      t.result = r.result;
      t.ended_day = ctx.storyDay;
      t.ended_floor = ctx.floor;
    }
    t.last_progress_time = ctx.storyTime;
    if (t.visibility === 'public') {
      const summary = `[${action}] ${t.title}：${detail}`;
      memories.push({
        memory_id: makeId('mem'),
        chat_id: ctx.chatId,
        kind: 'episodic',
        owner_ids: t.owner_id ? [t.owner_id] : [],
        entity_ids: t.owner_id ? [t.owner_id, ...t.counterparty_ids] : [...t.counterparty_ids],
        focal_entity_ids: t.owner_id ? [t.owner_id] : [],
        concepts: ['约定结果', action],
        open_hooks: [],
        location: out.player_location || undefined,
        propagation_path: [],
        summary,
        source_type: 'witnessed',
        source_detail: `第 ${ctx.floor} 楼约定${action}`,
        visibility: 'public',
        salience: 'high',
        pinned: false,
        locked: false,
        reveal_order: ctx.storyOrder,
        created_rev_id: ctx.revId,
        invalidated_rev_ids: [],
        content_hash: hashText(summary),
        story_time: ctx.storyTime,
        story_day: ctx.storyDay,
        created_at: Date.now(),
      });
    }
  }

  // 6. 人物死亡和组织消亡共用退场状态，保留档案与历史，终止未了事务。
  for (const d of out.deceased_reports) {
    const e = findEntity(snap.entities, d.name);
    if (!e || (e.kind !== 'npc' && e.kind !== 'faction') || e.status === 'deceased') continue;
    e.status = 'deceased';
    e.deceased_at = d.deceased_at || ctx.storyTime;
    e.deceased_reason = d.reason;
    e.state.proactive_reach = null;
    const dissolved = e.kind === 'faction';
    const outcome = dissolved ? '已消亡' : '已故';
    if (dissolved) {
      for (const reg of allRegionsNow) {
        if (reg.ruler_faction_id === e.entity_id) reg.ruler_faction_id = null;
        if (reg.controller && findEntity(allFactionsNow, reg.controller) === e) delete reg.controller;
      }
      for (const child of allFactionsNow) {
        if (child.parent_id === e.entity_id && child.status !== 'deceased') child.parent_id = null;
      }
      snap.metrics = snap.metrics.filter((m) => m.faction_id !== e.entity_id);
    }
    for (const th of snap.threads) {
      if (
        th.owner_id === e.entity_id &&
        th.kind !== 'promise' &&
        (th.status === 'active' || th.status === 'incubating' || th.status === 'converging')
      ) {
        th.status = 'cancelled';
        th.result = `因${e.name}${outcome}中止`;
        th.ended_day = ctx.storyDay;
        th.ended_floor = ctx.floor;
        th.last_progress_time = ctx.storyTime;
      }
    }
    const deathSummary = dissolved
      ? `${e.name}已确认消亡/解散（${e.deceased_at || '时间未明'}）：${e.deceased_reason || '原因未明'}`
      : `${e.name}已确认离世（${e.deceased_at || '时间未明'}）：${e.deceased_reason || '死因未明'}`;
    memories.push({
      memory_id: makeId('mem'),
      chat_id: ctx.chatId,
      kind: 'episodic',
      owner_ids: [e.entity_id],
      entity_ids: [e.entity_id],
      focal_entity_ids: [e.entity_id],
      major_change: true,
      concepts: dissolved ? ['消亡', '解散'] : ['死亡', '离世'],
      open_hooks: [],
      location: out.player_location || undefined,
      propagation_path: [],
      summary: deathSummary,
      source_type: 'witnessed',
      source_detail: `第 ${ctx.floor} 楼确认${dissolved ? '消亡' : '死亡'}`,
      visibility: e.visibility,
      salience: 'milestone',
      pinned: false,
      locked: false,
      reveal_order: ctx.storyOrder,
      created_rev_id: ctx.revId,
      invalidated_rev_ids: [],
      content_hash: hashText(deathSummary),
      story_time: ctx.storyTime,
      story_day: ctx.storyDay,
      created_at: Date.now(),
    });
    notes.push(`${outcome}:${e.name}`);
  }

  // 先采纳本轮明示的生日和生死变动，再为公历启用前建档的人物补生日。
  if (parseGregorianYmd(ctx.storyTime)) {
    for (const e of snap.entities) {
      if (e.kind !== 'npc' || e.status === 'deceased' || e.status === 'archived') continue;
      if (!e.age || e.birth_date || e.locked_fields.includes('birth_date')) continue;
      const birth = deriveBirthDateFromAge(e.age, e.birth_date, ctx.storyTime, e.entity_id || e.name);
      if (birth) e.birth_date = birth;
    }
  }

  // 7. 记忆与正面剧情纪要入库（来源校验 + 绝不硬截断 + 去重与旧事实失效标记）
  const incomingMemories: Array<{ record: MemoryRecord; supersedesId?: string }> = [];

  // 7a. 正面剧情纪要（kind: 'chronicle'，含重要原话台词，绝不二次压缩或截断；支持主角引用）
  if (chronicleId && out.chronicle_entry) {
    const ch = out.chronicle_entry;
    const dialogue = chronicleDialogue(ch.key_dialogue, snap.entities, ctx, notes);
    const cleanSummary = ch.summary.trim();
    const focalIds = resolveEntityIdsStrict(snap.entities, ch.focal_names ?? [], ctx.playerName).ids;
    const entIds = resolveEntityIdsStrict(snap.entities, ch.entity_names ?? [], ctx.playerName).ids;
    const presentIds = new Set<string>();
    const mentionedOnlyIds = new Set<string>();
    for (const p of out.presence_map) {
      const id = findEntity(snap.entities, p.name)?.entity_id;
      if (id) (p.mode === 'mentioned' ? mentionedOnlyIds : presentIds).add(id);
    }
    const cleanFocalIds = [...new Set([...presentIds, ...dialogue.speakers, ...focalIds])]
      .filter(id => presentIds.has(id) || !mentionedOnlyIds.has(id));
    incomingMemories.push({
      record: {
        memory_id: chronicleId,
        chat_id: ctx.chatId,
        kind: 'chronicle',
        // 同场只建立检索关联，谁听见哪些内容由下方单项记录指定。
        owner_ids: [],
        entity_ids: [...new Set([...presentIds, ...focalIds, ...entIds, ...dialogue.speakers])],
        focal_entity_ids: cleanFocalIds,
        concepts: ch.concepts ?? [],
        open_hooks: ch.open_hooks ?? [],
        location: ch.location?.trim() || out.player_location || undefined,
        summary: cleanSummary,
        full_text: ch.detail?.trim() || undefined,
        key_dialogue: dialogue.text,
        propagation_path: [],
        source_type: 'witnessed',
        source_detail: `第 ${ctx.floor} 楼正面剧情纪要`,
        visibility: 'public',
        major_change: ch.major_change,
        salience: ch.salience,
        pinned: false,
        locked: false,
        reveal_order: ctx.storyOrder,
        created_rev_id: ctx.revId,
        invalidated_rev_ids: [],
        content_hash: hashText(`${cleanSummary}|${ch.detail ?? ''}|${dialogue.text ?? ''}`),
        story_time: ctx.storyTime,
        story_day: ctx.storyDay,
        created_at: Date.now(),
      },
    });
  }

  const present = new Set(['PLAYER']);
  for (const p of out.presence_map) {
    if (p.mode === 'mentioned') continue;
    const e = findEntity(snap.entities, p.name);
    if (e?.status === 'active' && e.kind !== 'region') present.add(e.entity_id);
  }
  for (const m of out.memory_events) {
    const cleanSummary = m.summary.trim();
    if (!cleanSummary) continue;
    if (!m.source_detail.trim()) {
      notes.push(`丢弃无来源记忆:${cleanSummary.slice(0, 16)}`);
      continue;
    }
    const ownerRes = resolveEntityIdsStrict(snap.entities, m.owner_names, ctx.playerName);
    const ownerIds = ownerRes.ids;
    if (!ownerIds.length || ownerRes.ghosts.length || ownerIds.some((id) => !present.has(id))) {
      notes.push('现场记忆知情者缺失、未建档或未参与，已跳过');
      continue;
    }
    // 新出现的当面转述只记录实际说出口的内容，不从相似旧事复制全文。
    const speaker = m.source_type === 'told' ? m.speaker_name?.trim() : undefined;
    const speakerId = speaker ? resolveEntityIdsStrict(snap.entities, [speaker], ctx.playerName).ids[0] : undefined;
    if (m.source_type === 'told' && (!speakerId || !m.medium?.trim() || m.owner_names.length !== 1 ||
        ownerIds[0] === speakerId || !present.has(speakerId))) {
      notes.push('现场转述双方或来源不明确，已跳过');
      continue;
    }
    const participants = speakerId ? [speakerId, ...ownerIds] : ownerIds;
    const entityIds = resolveEntityIdsStrict(snap.entities, m.entity_names, ctx.playerName).ids;
    const focalIds = resolveEntityIdsStrict(snap.entities, m.focal_names ?? [], ctx.playerName).ids;
    incomingMemories.push({
      supersedesId: m.supersedes_id,
      record: {
        memory_id: makeId('mem'),
        chat_id: ctx.chatId,
        kind: m.source_type === 'rumor' ? 'rumor' : 'episodic',
        owner_ids: participants,
        entity_ids: [...new Set([...participants, ...entityIds, ...focalIds])],
        focal_entity_ids: focalIds.length > 0 ? focalIds : ownerIds.slice(0, 2),
        concepts: m.concepts ?? [],
        open_hooks: m.open_hooks ?? [],
        location: out.player_location || undefined,
        summary: cleanSummary,
        propagation_path: speakerId ? [{ from_id: speakerId, to_id: ownerIds[0], medium: m.medium!,
          story_time: ctx.storyTime, distorted: false }] : [],
        source_type: m.source_type,
        source_detail: m.source_detail,
        visibility: 'public',
        major_change: m.major_change,
        salience: m.salience,
        pinned: false,
        locked: false,
        reveal_order: ctx.storyOrder,
        created_rev_id: ctx.revId,
        invalidated_rev_ids: [],
        content_hash: hashText(cleanSummary),
        story_time: ctx.storyTime,
        story_day: ctx.storyDay,
        created_at: Date.now(),
      },
    });
  }
  const reconciled1 = reconcileIncomingMemories(
    ctx.existingMemories ?? [],
    incomingMemories,
    ctx.revId,
    ctx.ancestorRevIds,
    snap.entities,
  );
  memories.push(...reconciled1.toUpsert);
  notes.push(...reconciled1.notes);

  // 7b. 正面知情传播链结算（排除本轮刚标失效的旧记忆，绝不复活旧事实）
  if ((out.knowledge_propagations?.length ?? 0) > 0) {
    const prop1 = applyKnowledgePropagations(
      ctx.existingMemories ?? [],
      memories,
      snap.entities,
      out.knowledge_propagations,
      { ...ctx, allowedSceneIds: present },
    );
    memories.push(...prop1.mutatedOrAdded);
    notes.push(...prop1.notes);
  }

  // 8. 世界涟漪 → 传闻种子。只有省略发源地才默认在主角所在地发生。
  for (const w of out.world_ripples) {
    const source = resolveRumorSource(snap.entities, w, notes, playerRegionId);
    if (!source) continue;
    const { originId, channelIds } = source;
    snap.rumors.push({
      rumor_id: makeId('rum'),
      status: channelIds.length === 0 ? 'ripe' : 'latent',
      core_fact: `${w.title}：${w.content}`,
      mutated_text: w.mutated_text || `${w.title}：${w.content}`,
      channels: channelIds.length > 0 ? channelIds : originId ? [originId] : [],
      earliest_reveal_day: (ctx.storyDay ?? 0) + (channelIds.length > 0 ? 1 : 0),
      ttl_days: 7,
      visibility: w.visibility,
      origin_region_id: originId,
      created_day: ctx.storyDay,
      spread_scope: w.spread_scope ?? 'regional',
      ...(w.external_sign ? { external_sign: w.external_sign } : {}),
    });
  }

  // 9. 先补全主角状态，关系结算与存档沿用同一性别。
  applyProtagonistState(snap, out.protagonist_update, ctx.resourceFields, ctx.storyDay, ctx.storyTime, out.player_gender);
  const milestoneDrafts: Array<{ entityId: string; entityName: string; summary: string; pin?: boolean }> = [];
  const promotedBaseAffection = new Map<string, { baseAff: number; reason: string }>();
  const relCtx = {
    revId: ctx.revId,
    floor: ctx.floor,
    storyTime: ctx.storyTime,
    storyDay: ctx.storyDay,
    playerName: ctx.playerName,
    playerGender: snap.protagonist?.gender,
    factionTurnEnabled: ctx.factionTurnEnabled,
    stanceEnabled: ctx.stanceEnabled,
    romanceAuto: ctx.romanceAuto,
    romanceTargetGender: ctx.romanceTargetGender,
    milestoneDrafts,
    promotedBaseAffection,
  };
  // 本轮正面/远程互动过的 NPC 先刷新 last_interaction_day，防止正在和主角对话时反被立场时间衰减扣分
  if (ctx.storyDay !== null) {
    for (const p of out.presence_map) {
      if (p.mode !== 'on_scene' && p.mode !== 'remote') continue;
      const ent = findEntity(snap.entities, p.name);
      if (!ent || ent.kind !== 'npc') continue;
      const rel = snap.relations.find((r) => r.from_id === ent.entity_id && r.to_id === 'PLAYER');
      if (rel) rel.last_interaction_day = ctx.storyDay;
    }
  }
  if (ctx.stanceEnabled) {
    notes.push(...applyStanceEvents(snap.relations, snap.entities, out.stance_events, relCtx));
  }
  notes.push(...processAutonomousInteractions(snap.relations, snap.entities, out.presence_map, relCtx, out.romance_events));
  if (snap.entities.some((e) => isRomanceActive(e))) {
    notes.push(...applyRomanceEvents(snap.relations, snap.entities, out.romance_events, relCtx));
  }
  for (const draft of milestoneDrafts) {
    memories.push({
      memory_id: makeId('mem'),
      chat_id: ctx.chatId,
      kind: draft.pin ? 'pinned' : 'episodic',
      owner_ids: [draft.entityId],
      entity_ids: [draft.entityId, 'PLAYER'],
      focal_entity_ids: [draft.entityId],
      concepts: ['关系里程碑', '情感转折'],
      open_hooks: [],
      location: out.player_location || undefined,
      propagation_path: [],
      summary: `${draft.entityName}：${draft.summary}`,
      source_type: 'witnessed',
      source_detail: `第 ${ctx.floor} 楼关系重大节点`,
      visibility: milestoneVisibility(snap, draft.entityId),
      salience: 'milestone',
      pinned: Boolean(draft.pin),
      locked: Boolean(draft.pin),
      reveal_order: ctx.storyOrder,
      created_rev_id: ctx.revId,
      invalidated_rev_ids: [],
      content_hash: hashText(`${draft.entityId}:${draft.summary}`),
      story_time: ctx.storyTime,
      story_day: ctx.storyDay,
      created_at: Date.now(),
    });
  }
  if ((out.social_relation_ops?.length ?? 0) > 0 || ctx.storyDay !== null) {
    notes.push(
      ...applySocialRelationOps(snap.relations, snap.entities, out.social_relation_ops ?? [], relCtx),
    );
  }
  if (ctx.physiologyEnabled) {
    notes.push(
      ...applyPhysiologyEvents(snap.entities, out.physiology_events, ctx.storyDay, ctx.rng),
    );
  }

  // 9.5 剧情续接点、重要物品、未解线索与信息差、（可选）主角技能
  Object.assign(snap, settleContinuations(snap, out.continuation_ops));
  if ((out.item_ops?.length ?? 0) > 0) {
    applyItemOps(snap, out.item_ops, notes, ctx.playerName);
  }
  if ((out.clue_ops?.length ?? 0) > 0) {
    applyClueOps(snap, out.clue_ops, true, notes, ctx.playerName);
  }
  if (ctx.skillsEnabled && (out.skill_ops?.length ?? 0) > 0) {
    applySkillOps(snap, out.skill_ops, notes);
  }

  // 10. 过期暗线自动 [错过] + 传闻生命周期推进
  const swept = sweepExpiredThreads(
    snap.threads,
    ctx.storyDay,
    ctx.storyTime,
    ctx.revId,
    ctx.chatId,
    ctx.storyOrder,
    ctx.floor,
  );
  snap.threads = swept.threads;
  settleGoalProgress(base, snap, outcomes);
  memories.push(...swept.memories);
  snap.rumors = refreshRumors(snap.rumors, ctx.storyDay, ctx.storyTime);

  return {
    snapshot: snap,
    memories,
    playerRegionId,
    notes,
    missedThreadIds: swept.missedIds,
  };
}

// 编号只在当前输入快照内有效。先核对旧清单再一次性应用，删除不引起后续编号错位。
/** 保留原清单前缀时可沿用编号。删除、换序或编辑后整批换号，空清单也保留下一号。 */
export function replaceContinuations(snap: WorldSnapshot, points: string[]) {
  const next = [...new Set(points.map((s) => s.trim()).filter(Boolean))];
  const old = snap.continuation_points;
  const changed = old.some((s, i) => next[i] !== s);
  return {
    continuation_points: next,
    continuation_start: changed ? (snap.continuation_start ?? 1) + old.length : snap.continuation_start,
  };
}

function settleContinuations(snap: WorldSnapshot, ops: Stage1Output['continuation_ops']) {
  const start = snap.continuation_start ?? 1;
  const pending = new Map(snap.continuation_points.map((text, i) => [`C${start + i}`, text]));
  const additions = new Set<string>();
  for (const { op, point_id, text, condition } of ops) {
    if (op === 'add' && !point_id && text) additions.add(condition ? `${text}（条件：${condition}）` : text);
  }
  for (const id of pending.keys()) {
    const reports = ops.filter((o) => o.point_id === id);
    if (reports.length !== 1) continue;
    const { op, evidence } = reports[0];
    if ((op === 'completed' || op === 'invalidated') && evidence) pending.delete(id);
  }
  return replaceContinuations(snap, [...pending.values(), ...additions]);
}

type GoalOutcome = NonNullable<Stage1Output['on_scene_updates'][number]['goal_outcome']>;

/** 依据跟随本次写入。随后改写同一结果或目标时，不可套用上次的依据。 */
function recordGoalOutcome(outcomes: Map<string, GoalOutcome>, id: string, changed: string[], report?: GoalOutcome) {
  const prior = outcomes.get(id);
  if (prior && (changed.includes(prior.change) || changed.includes(prior.target))) outcomes.delete(id);
  if (report && changed.includes(report.change)) outcomes.set(id, report);
}

/** 只有本人已生效的目标得失、个人时钟净变动或结案才重置停滞。 */
function settleGoalProgress(
  base: WorldSnapshot, snap: WorldSnapshot, outcomes: ReadonlyMap<string, GoalOutcome>,
  targets?: ReadonlySet<string>, steps = 0,
): void {
  const priorThreads = new Map(base.threads.map((t) => [t.thread_id, t]));
  const progressed = new Set<string>();
  for (const t of snap.threads) {
    if (t.kind !== 'personal_plot' || !t.owner_id) continue;
    const old = priorThreads.get(t.thread_id);
    if (!old || old.owner_id !== t.owner_id || old.frozen) continue;
    if ((t.status !== old.status && ['completed', 'cancelled', 'missed'].includes(t.status)) ||
        (t.clock_progress ?? 0) !== (old.clock_progress ?? 0)) {
      progressed.add(t.owner_id);
    }
  }
  const previous = new Map(base.entities.map((e) => [e.entity_id, e.state]));
  for (const { entity_id: id, kind, status, state } of snap.entities) {
    const prev = previous.get(id);
    if (!prev || kind !== 'npc' || status !== 'active') continue;
    const report = outcomes.get(id);
    const settled = report && prev[report.target] && prev[report.change] !== state[report.change] &&
      (report.result !== 'redirected' || report.change === report.target);
    if (progressed.has(id) || settled) {
      state.core_stagnant_rounds = 0;
    } else if (targets?.has(id)) {
      state.core_stagnant_rounds += steps;
    }
  }
}

const IN_PERSON_MEDIA = new Set(['当面', '面对面', '现场', '亲口当面', '当面吩咐']);

// ── Stage 2 DiffApplier（白名单 + 冻结 + 锁定 + 防诈尸） ──────
export const publicThreadResultSource = (threadId: string) => `公开线索 ${threadId} 结算`;

export function applyWorldDelta(
  base: WorldSnapshot,
  delta: WorldDelta,
  ctx: ApplyContext & {
    allowedOffscreenIds?: Set<string>;
    authorizedFactions?: ReadonlySet<string>;
    /** Tier 1 焦点幕后 NPC ID 集（传入时 Tier 2 外围角色仅允许低频状态与进度时钟，不得发心声/写反思/发主动来信/累计冷落） */
    focusNpcIds?: ReadonlySet<string>;
    rhythmSteps?: number;
    /** 仅允许本轮触发信念拐点、经历冲突裁决或处于危机/破局态的角色写入经历留痕 scars */
    scarEligibleEntityIds?: ReadonlySet<string>;
  },
): {
  snapshot: WorldSnapshot;
  memories: MemoryRecord[];
  notes: string[];
  revealedEdges: DisclosureEdge[];
  roundNote: string;
} {
  const snap = cloneSnapshot(base);
  const outcomes = new Map<string, GoalOutcome>();
  const rhythmSteps = Math.max(0, Math.round(ctx.rhythmSteps ?? 1));
  const decisions = delta.faction_decisions ?? [];
  const decisionActors = new Map<typeof decisions[number], string>();
  const authorizedFactions = authorizeFactionDecisions(base, decisions, ctx, decisionActors);
  ctx = { ...ctx, authorizedFactions };
  const memories: MemoryRecord[] = [];
  const notes: string[] = [];
  const revealedEdges: DisclosureEdge[] = [];

  // 1. 实体状态更新（锁定、名单与组织授权）
  const updatedEntityIds = new Set<string>();
  let committed = false;
  const markCommitted = () => { committed = true; };
  const explicitFactionDoing = new Set<string>();
  const deliveries = new Map<string, { medium: string; message: string } | null>();
  const candidates = ctx.focusNpcIds ?? ctx.allowedOffscreenIds;
  const eligible = (e: EntityRecord) => isBackstageEntity(e, ctx);
  const focus = (e: EntityRecord) => isFocusNpc(e, ctx, candidates);
  const rhythmTargetIds = candidates && new Set(snap.entities.filter(focus).map(e => e.entity_id));
  let hadMajorWorldChange = false;
  const stage2RevealedEntities: Array<{ entity: EntityRecord; note: string }> = [];
  const stage2RevealedThreads: Array<{ title: string; detail: string; originRegionId: string | null }> = [];
  const activeRegions = snap.entities.filter((x) => x.kind === 'region' && x.status !== 'archived');
  for (const u of delta.entity_updates) {
    const e = u.entity_id ? snap.entities.find((x) => x.entity_id === u.entity_id && x.status !== 'archived')
      : findEntity(snap.entities, u.name);
    if (u.entity_id && u.name && findEntity(snap.entities, u.name) !== e) {
      notes.push(`越界/未知实体拦截:${u.name || u.entity_id}`);
      continue;
    }
    if (!e) {
      notes.push(`越界/未知实体拦截:${u.name || u.entity_id || ''}`);
      continue;
    }
    if (e.status === 'deceased' || e.status === 'unintroduced') {
      notes.push(`${e.status === 'deceased' ? '防诈尸' : '待登场隔离'}拦截:${e.name}`);
      continue;
    }
    if (e.kind === 'faction' && !authorizedFactions.has(e.entity_id)) {
      notes.push(`组织未获本轮决策授权:${e.name}`);
      continue;
    }
    if (!eligible(e)) {
      notes.push(`越界名单拦截:${e.name}`);
      continue;
    }

    const lockedAttempt = e.locked_fields.some(
      (k) => (u as Record<string, unknown>)[k] !== undefined && JSON.stringify((e.state as Record<string, unknown>)[k]) !== JSON.stringify((u as Record<string, unknown>)[k]),
    );
    if (lockedAttempt) notes.push(`锁定字段拦截:${e.name}`);
    const changed: string[] = [];
    const setState = <K extends keyof EntityRecord['state']>(
      key: K,
      val: EntityRecord['state'][K] | undefined,
    ) => {
      if (val === undefined || e.locked_fields.includes(key)) return;
      if (JSON.stringify(e.state[key]) === JSON.stringify(val)) return;
      e.state[key] = val;
      changed.push(key);
    };
    moveEntity(e, activeRegions, u.location_region_id, u.location_detail, changed);
    updateActivity(e, u, changed, 'backstage');
    if (u.clear_secret_scheme && !u.secret_scheme && e.state.secret_scheme && !e.locked_fields.includes('secret_scheme')) {
      delete e.state.secret_scheme;
      changed.push('secret_scheme');
    } else if (!u.clear_secret_scheme) setState('secret_scheme', u.secret_scheme);
    recordGoalOutcome(outcomes, e.entity_id, changed, u.goal_outcome);

    const reach = u.proactive_reach;
    if (reach !== undefined) {
      if (!focus(e) || !rhythmTargetIds || e.locked_fields.includes('proactive_reach')) {
        notes.push(`主动来信拦截:${e.name}（仅限本轮活跃离场焦点人物）`);
      } else if (reach && (!reach.medium.trim() || IN_PERSON_MEDIA.has(reach.medium.trim()))) {
        notes.push(`主动来信拦截:${e.name}（须明确远程或异步渠道，不可当面联络）`);
      } else if (!reach || reach.message.trim()) {
        deliveries.set(e.entity_id, reach);
      }
    }

    const setTop = <K extends keyof EntityRecord>(key: K, val: EntityRecord[K] | undefined) => {
      if (val === undefined || e.locked_fields.includes(key)) return;
      if (e[key] === val) return;
      e[key] = val;
      changed.push(key);
    };
    if (e.kind === 'npc' && u.add_scar) {
      const eligible =
        !ctx.scarEligibleEntityIds || ctx.scarEligibleEntityIds.has(e.entity_id);
      if (!eligible) {
        notes.push(`成长留痕门控拦截:${e.name}（未触发信念拐点或重大冲突）`);
      } else if (appendEntityScar(e, u.add_scar)) {
        changed.push('scars');
        notes.push(`经历留痕:${e.name}(${u.add_scar.trim().slice(0, 20)})`);
      }
    }
    // 人物/组织/地区均允许 secret -> public 曝光或主动走向前台，严禁反向把已公开实体降格成 secret
    if (u.visibility === 'public' && e.visibility === 'secret') {
      if (
        promoteEntityToPublic(
          snap,
          e,
          { floor: ctx.floor, storyDay: ctx.storyDay, source: 'stage2', revealNote: u.reveal_note },
          notes,
        )
      ) {
        hadMajorWorldChange = true;
        stage2RevealedEntities.push({
          entity: e,
          note: e.reveal_note || '浮出水面',
        });
      }
    }
    if (e.kind === 'faction') {
      if (u.doing !== undefined) explicitFactionDoing.add(e.entity_id);
      setTop('doctrine', u.doctrine);
      setTop('leverage', u.leverage);
      setTop('faction_goal', u.faction_goal);
      setTop('territory', u.territory);
      setTop('leader_name', u.leader_name);
      setTop('external_relations', u.external_relations);
    } else if (e.kind === 'region') {
      setTop('situation', u.situation);
      if (u.controller && !e.locked_fields.includes('controller')) {
        const ruler = findEntity(snap.entities.filter(x => x.kind === 'faction'), u.controller);
        if (ruler && authorizedFactions.has(ruler.entity_id)) {
          setTop('controller', u.controller);
          e.ruler_faction_id = ruler.entity_id;
        }
      }
      setTop('external_relations', u.external_relations);
    }

    if (changed.length > 0) {
      updatedEntityIds.add(e.entity_id);
      e.state.changed_fields = [...new Set([...e.state.changed_fields, ...changed])];
    }
  }

  // 只落本人签署的决策。上级获准推进暗线，不继承下级的动向或记忆。
  const decisionHashes = new Set<string>();
  for (const [d, actorName] of decisionActors) {
    const fac = snap.entities.find(e => e.entity_id === d.faction_id && e.kind === 'faction' && e.status === 'active');
    if (!fac) continue;
    const evidence = d.evidence.trim();
    const actor = snap.entities.find(e => e.entity_id === d.actor_id);
    const hiddenDecision = fac.visibility !== 'secret' && actor?.visibility === 'secret';
    const summary = `${fac.name}（${actorName}拍板）：${evidence}`;
    const content_hash = hashText(summary);
    if (decisionHashes.has(content_hash)) continue;
    decisionHashes.add(content_hash);
    if (!hiddenDecision && !explicitFactionDoing.has(fac.entity_id) && !fac.locked_fields.includes('doing')) {
      fac.state.doing = evidence;
      if (!fac.state.changed_fields.includes('doing')) fac.state.changed_fields.push('doing');
    }
    hadMajorWorldChange = true;
    memories.push(MemoryRecordSchema.parse({
      memory_id: makeId('mem'), chat_id: ctx.chatId, kind: 'episodic',
      owner_ids: [fac.entity_id], focal_entity_ids: [fac.entity_id],
      entity_ids: d.actor_id === fac.entity_id ? [fac.entity_id] : [fac.entity_id, d.actor_id],
      concepts: ['势力博弈', FACTION_DECISION_CONCEPT], summary, content_hash,
      location: activeRegions.find(r => r.entity_id === fac.state.location_region_id && r.visibility !== 'secret')?.name,
      visibility: fac.visibility === 'secret' || hiddenDecision ? 'secret' : 'public', salience: 'high', major_change: true,
      source_type: 'witnessed', source_detail: `第 ${ctx.floor} 楼势力博弈决策`,
      created_rev_id: ctx.revId, reveal_order: ctx.storyOrder, created_at: Date.now(),
      story_time: ctx.storyTime, story_day: ctx.storyDay,
    }));
  }

  // 2. 一句第一人称心声（不硬截断语义，尊重锁定字段、待登场隔离与幕后白名单防越权改写在场角色）
  for (const v of delta.voice_snippets) {
    const e = findEntity(snap.entities, v.entity_name);
    if (
      !e ||
      e.status === 'deceased' ||
      e.status === 'unintroduced' ||
      e.locked_fields.includes('last_voice_snippet')
    ) {
      continue;
    }
    if (!focus(e)) {
      notes.push(`幕后白名单/LOD外围拦截心声:${e.name}`);
      continue;
    }
    const text = v.text.trim();
    if (text && text !== e.state.last_voice_snippet) {
      e.state.last_voice_snippet = text;
      committed = true;
    }
  }

  // 3. 推进表四合一操作（严格保护冻结 promise + 终态不可复改 + 防诈尸/待登场 + 封杀幽灵实体引用 + 禁止幕后凭空捏造玩家承诺）
  function settleClock(t: ThreadRecord, op: WorldDelta['thread_ops'][number]) {
    if (op.clock_steps === undefined && !op.clock_delta) return;
    const steps = op.clock_steps ?? t.clock_steps ?? 6;
    const previous = t.status;
    Object.assign(t, threadClockPatch(t, (t.clock_progress ?? 0) + (op.clock_delta ?? 0), steps));
    if (t.status === previous) return;
    if (t.status === 'converging') {
      hadMajorWorldChange = true;
      notes.push(`时钟满格:${t.title}(${steps}/${steps})`);
    } else {
      notes.push(`时钟回退:${t.title}(${t.clock_progress}/${steps})`);
    }
  }
  const TERMINAL_THREAD_STATUSES = new Set(['completed', 'cancelled', 'missed']);
  for (const op of delta.thread_ops) {
    if (op.op === 'add' && op.title && op.content) {
      const kind = op.kind ?? 'personal_plot';
      if (kind === 'promise') {
        notes.push(`物理隔离拦截:幕后不可凭空新建玩家承诺(${op.title})`);
        continue;
      }
      let resolvedOwnerId: string | null = null;
      let ownerRegionId: string | null = null;
      if (op.owner_id?.trim()) {
        const owner = findEntity(snap.entities, op.owner_id);
        if (!owner) {
          notes.push(`幽灵实体拦截:线程「${op.title}」引用了不存在的 ${op.owner_id}`);
          continue;
        }
        if (owner.status === 'deceased' || owner.status === 'unintroduced') {
          notes.push(`隔离拦截:已故或待登场角色不可新建暗线(${owner.name})`);
          continue;
        }
        if (owner.kind === 'faction' && !authorizedFactions.has(owner.entity_id)) {
          notes.push(`未授权组织新建暗线:${owner.name}`);
          continue;
        }
        if (!eligible(owner)) {
          notes.push(`幕后白名单拦截:不可为在场/静默角色新建暗线(${owner.name})`);
          continue;
        }
        resolvedOwnerId = owner.entity_id;
        ownerRegionId = owner.kind === 'region' ? owner.entity_id : owner.state.location_region_id;
      }
      const dupExisting = snap.threads.find((t) => t.title === op.title && t.kind === kind && t.owner_id === resolvedOwnerId);
      if (dupExisting) {
        notes.push(`重复/重开拦截:暗线「${op.title}」与既有记录(${dupExisting.thread_id}/${dupExisting.status})重名`);
        continue;
      }
      const explicitRegionId = op.location_region_id
        ? (findEntity(activeRegions, op.location_region_id)?.entity_id ?? null)
        : null;
      snap.threads.push({
        thread_id: nextThreadId(snap.threads),
        kind,
        owner_id: resolvedOwnerId,
        counterparty_ids: [],
        location_region_id: explicitRegionId ?? ownerRegionId,
        title: op.title,
        content: op.content,
        frozen: false,
        visibility: op.visibility ?? (kind === 'personal_plot' ? 'secret' : 'public'),
        status: 'active',
        catalyst: op.catalyst,
        due_day: resolveSafeDay(op.due_day, ctx.storyDay, ctx.storyTime),
        due_label: op.due_label,
        missed_outcome: op.missed_outcome,
        risk_level: op.risk_level,
        ...(op.external_sign ? { external_sign: op.external_sign } : {}),
        last_progress_time: ctx.storyTime,
      });
      settleClock(snap.threads[snap.threads.length - 1], op);
      committed = true;
      if (kind === 'world_plot') hadMajorWorldChange = true;
    } else if (op.thread_id) {
      const t = snap.threads.find((x) => x.thread_id === op.thread_id);
      if (!t) continue;
      if (TERMINAL_THREAD_STATUSES.has(t.status)) {
        notes.push(`终态线程拦截:${t.thread_id}(已${t.status}不可重复${op.op})`);
        continue;
      }
      if (t.frozen || t.kind === 'promise') {
        notes.push(`冻结拦截:${t.thread_id} 禁止幕后${op.op}`);
        continue;
      }
      // 校验线程归属方的隔离与模块门禁（已故/待登场/关闭势力博弈/在场 NPC 个人暗线均拦截）
      if (t.owner_id) {
        const ownerEnt = snap.entities.find((x) => x.entity_id === t.owner_id);
        if (!ownerEnt || !eligible(ownerEnt)) {
          notes.push(ownerEnt?.kind === 'faction' ? `未授权组织推进:${t.thread_id}`
            : `幕后白名单拦截:暗线归属方不可参与本轮推演(${t.thread_id})`);
          continue;
        }
      }
      if (op.op === 'update') {
        const before = JSON.stringify(t);
        if (op.title !== undefined && op.title.trim()) t.title = op.title.trim();
        if (op.content !== undefined) t.content = op.content;
        if (op.catalyst !== undefined) t.catalyst = op.catalyst;
        if (op.due_day !== undefined && op.due_day !== null) {
          t.due_day = resolveSafeDay(op.due_day, ctx.storyDay, ctx.storyTime);
        } else if (op.due_label !== undefined || op.due_day === null) {
          t.due_day = null;
        }
        if (op.due_label !== undefined) t.due_label = op.due_label;
        if (op.missed_outcome !== undefined) t.missed_outcome = op.missed_outcome;
        if (op.risk_level !== undefined) t.risk_level = op.risk_level;
        // 世界线/日程允许直接转公开；个人暗线(personal_plot)仅当本轮提供了实质曝光内容/外在征兆时才允许走漏败露转公开
        if (op.visibility === 'public' && t.visibility === 'secret') {
          const exposure = op.external_sign?.trim() || op.content?.trim() || op.result?.trim();
          if (t.kind !== 'personal_plot' || exposure) {
            t.visibility = 'public';
            hadMajorWorldChange = true;
            notes.push(`暗线曝光:${t.title}`);
            stage2RevealedThreads.push({
              title: t.title,
              detail: exposure || t.title.trim(),
              originRegionId: t.location_region_id ?? null,
            });
          }
        }
        if (op.location_region_id !== undefined) {
          t.location_region_id =
            op.location_region_id === null
              ? null
              : (findEntity(activeRegions, op.location_region_id)?.entity_id ?? t.location_region_id);
        }
        if (op.external_sign !== undefined) t.external_sign = op.external_sign;
        settleClock(t, op);
        if (before === JSON.stringify(t)) continue;
        committed = true;
        t.last_progress_time = ctx.storyTime;
      } else if (op.op === 'complete') {
        committed = true;
        t.status = 'completed';
        t.result = op.result ?? t.result;
        if (op.external_sign !== undefined) t.external_sign = op.external_sign;
        if (op.location_region_id !== undefined) {
          t.location_region_id =
            op.location_region_id === null
              ? null
              : (findEntity(activeRegions, op.location_region_id)?.entity_id ?? t.location_region_id);
        }
        t.ended_day = ctx.storyDay;
        t.ended_floor = ctx.floor;
        t.last_progress_time = ctx.storyTime;
        if (t.kind === 'world_plot') hadMajorWorldChange = true;
        if (t.visibility === 'public') {
          const summary = `[已了结] ${t.title}：${t.result || t.content}`;
          memories.push({
            memory_id: makeId('mem'),
            chat_id: ctx.chatId,
            kind: 'episodic',
            owner_ids: t.owner_id ? [t.owner_id] : [],
            entity_ids: t.owner_id ? [t.owner_id, ...t.counterparty_ids] : [...t.counterparty_ids],
            focal_entity_ids: t.owner_id ? [t.owner_id] : [],
            concepts: ['公开事件结果', t.kind],
            open_hooks: [],
            propagation_path: [],
            summary,
            source_type: 'system',
            source_detail: publicThreadResultSource(t.thread_id),
            visibility: 'public',
            salience: t.kind === 'world_plot' ? 'high' : 'normal',
            pinned: false,
            locked: false,
            reveal_order: ctx.storyOrder,
            created_rev_id: ctx.revId,
            invalidated_rev_ids: [],
            content_hash: hashText(summary),
            story_time: ctx.storyTime,
            story_day: ctx.storyDay,
            created_at: Date.now(),
          });
        }
      } else if (op.op === 'cancel') {
        committed = true;
        t.status = 'cancelled';
        t.result = op.result ?? t.result;
        if (op.external_sign !== undefined) t.external_sign = op.external_sign;
        t.ended_day = ctx.storyDay;
        t.ended_floor = ctx.floor;
        t.last_progress_time = ctx.storyTime;
      }
    }
  }

  // 4. 双类局势刻度（解析地区/组织引用 + 幅度钳制 + 爆发泄压冷却 + 拦截个人私事刻度）
  const activeFactions = snap.entities.filter((x) => x.kind === 'faction' && x.status !== 'archived');
  for (const op of delta.metric_ops) {
    if (op.personal_owner) {
      notes.push(`个人刻度拦截:${op.name}`);
      continue;
    }
    const idx = snap.metrics.findIndex((m) => op.metric_id ? m.metric_id === op.metric_id : m.name === op.name);
    if (idx < 0 && (op.metric_id || !op.name.trim())) continue;
    const resolvedRegId =
      op.region_id === null
        ? null
        : op.region_id
          ? (findEntity(activeRegions, op.region_id)?.entity_id ?? undefined)
          : undefined;
    const resolvedFacId =
      op.faction_id === null
        ? null
        : op.faction_id
          ? (findEntity(activeFactions, op.faction_id)?.entity_id ?? undefined)
          : undefined;
    const priorFaction = snap.metrics[idx]?.faction_id;
    if ((op.faction_id && (!resolvedFacId || !authorizedFactions.has(resolvedFacId))) ||
        (priorFaction && !authorizedFactions.has(priorFaction))) continue;
    const { metric: updated, burstResolved } = applyMetricChange(
      idx >= 0 ? snap.metrics[idx] : undefined,
      { ...op, region_id: resolvedRegId, faction_id: resolvedFacId },
      ctx.storyDay,
    );
    if (burstResolved) {
      hadMajorWorldChange = true;
      notes.push(`危机爆发泄压:${updated.name}(→${updated.value})`);
    }
    const current = snap.metrics[idx];
    if (!current || (Object.keys(updated) as (keyof WorldMetric)[]).some(k => updated[k] !== current[k])) committed = true;
    if (idx >= 0) snap.metrics[idx] = updated;
    else snap.metrics.push(updated);
  }

  // 5. 传闻操作（仅允许真实活跃实体参与渠道与发源地，严禁待登场/已故实体混入）
  for (const op of delta.rumor_ops) {
    if (op.op === 'add' && op.core_fact) {
      const source = resolveRumorSource(snap.entities, op, notes, null, eligible);
      if (!source) continue;
      const safeReveal =
        resolveSafeDay(op.earliest_reveal_day, ctx.storyDay, ctx.storyTime) ??
        (ctx.storyDay !== null ? ctx.storyDay + 1 : 0);
      snap.rumors.push({
        rumor_id: makeId('rum'),
        status: 'latent',
        core_fact: op.core_fact,
        mutated_text: op.mutated_text ?? op.core_fact,
        channels: source.channelIds,
        earliest_reveal_day: safeReveal,
        ttl_days: op.ttl_days ?? 7,
        visibility: op.visibility ?? 'public',
        origin_region_id: source.originId,
        created_day: ctx.storyDay,
        spread_scope: op.spread_scope ?? 'regional',
        ...(op.external_sign ? { external_sign: op.external_sign } : {}),
      });
      committed = true;
      if ((op.visibility ?? 'public') === 'public') hadMajorWorldChange = true;
    } else if (op.rumor_id) {
      const r = snap.rumors.find((x) => x.rumor_id === op.rumor_id);
      if (!r) continue;
      const before = JSON.stringify(r);
      if (op.op === 'mutate' && op.mutated_text) r.mutated_text = op.mutated_text;
      if (op.op === 'adopt') r.status = 'adopted';
      if (op.external_sign !== undefined) r.external_sign = op.external_sign;
      if (before !== JSON.stringify(r)) committed = true;
    }
  }

  // 5.5 幕后曝光转公开后，若本轮未手写对应公开传闻，自动催生一条可传播公开风声，让消息按传讯速度自然传向主角
  for (const revEnt of stage2RevealedEntities) {
    const e = revEnt.entity;
    const kindZh = e.kind === 'faction' ? '隐秘组织' : e.kind === 'region' ? '隐秘之地' : '暗中人物';
    const detail = `${kindZh}「${e.name}」已浮出水面：${revEnt.note}${e.identity_anchor ? `（${e.identity_anchor}）` : ''}`;
    appendRevealPublicRumorIfMissing(snap, e.name, detail, {
      originRegionId: e.kind === 'region' ? e.entity_id : (e.state.location_region_id ?? null),
      spreadScope: e.kind === 'npc' ? 'regional' : 'global',
      storyDay: ctx.storyDay,
    });
  }
  for (const revTh of stage2RevealedThreads) {
    appendRevealPublicRumorIfMissing(snap, revTh.title, `原暗中动向「${revTh.title}」已走漏曝光：${revTh.detail}`, {
      originRegionId: revTh.originRegionId,
      spreadScope: 'regional',
      storyDay: ctx.storyDay,
    });
  }
  snap.rumors = refreshRumors(snap.rumors, ctx.storyDay, ctx.storyTime);

  // 6. 延迟揭晓边（仅限真实已登场存活实体，避免存原始人名、幽灵或待登场引用，避免覆盖已锁定条目）
  for (const op of delta.disclosure_ops) {
    if (!op.subject_id.trim() || !op.object_id.trim()) continue;
    const subj = findEntity(snap.entities, op.subject_id);
    const obj = findEntity(snap.entities, op.object_id);
    if (!subj || !obj || !eligible(subj) || !eligible(obj) || subj.entity_id === obj.entity_id) {
      notes.push(`揭晓边实体拦截:${op.subject_id}→${op.object_id}`);
      continue;
    }
    const exists = snap.disclosure_edges.find(
      (e) =>
        e.subject_id === subj.entity_id &&
        e.object_id === obj.entity_id &&
        e.relation === op.relation,
    );
    // 缺省或 <=0 的 reveal_order 一律默认 999999（未揭晓），防模型省略字段瞬间剧透马甲真相
    const safeRevealOrder =
      op.reveal_order !== undefined && op.reveal_order > 0 ? op.reveal_order : 999999;
    if (exists) {
      if (!exists.locked && op.reveal_order !== undefined && op.reveal_order > 0) {
        const prevOrder = exists.reveal_order;
        exists.reveal_order = op.reveal_order;
        if (prevOrder !== exists.reveal_order) committed = true;
        if (prevOrder > ctx.storyOrder && exists.reveal_order <= ctx.storyOrder) {
          revealedEdges.push(exists);
        }
      }
      continue;
    }
    const edge: DisclosureEdge = {
      edge_id: makeId('disc'),
      subject_id: subj.entity_id,
      relation: op.relation,
      object_id: obj.entity_id,
      reveal_order: safeRevealOrder,
      locked: false,
    };
    snap.disclosure_edges.push(edge);
    committed = true;
    if (edge.reveal_order <= ctx.storyOrder) revealedEdges.push(edge);
  }

  // 7. 记忆追加（来源校验 + 封杀幽灵/已故/待登场 + 默认保密防剧透 + 去重与失效标记）与反思信念结晶
  const incoming2: Array<{ record: MemoryRecord; supersedesId?: string }> = [];
  const activeStage2Entities = snap.entities.filter(
    (x) => x.status !== 'deceased' && x.status !== 'archived' && x.status !== 'unintroduced',
  );
  for (const m of delta.memory_appends) {
    const cleanSummary = m.summary.trim();
    if (!cleanSummary) continue;
    const content_hash = hashText(`${cleanSummary}${m.full_text ?? ''}`);
    if (decisionHashes.has(content_hash)) continue;
    if (m.source_type === 'told' || (m.source_type === 'witnessed' && !m.source_detail.trim())) {
      notes.push(`丢弃无来源幕后记忆:${cleanSummary.slice(0, 16)}`);
      continue;
    }
    const ownerRes = resolveEntityIdsStrict(activeStage2Entities, m.owner_ids, ctx.playerName);
    const filteredOwners = ownerRes.ids.filter((id) => {
      const owner = activeStage2Entities.find((e) => e.entity_id === id);
      return owner && eligible(owner);
    });
    const entRes = resolveEntityIdsStrict(activeStage2Entities, m.entity_ids, ctx.playerName);
    const focalRes = resolveEntityIdsStrict(activeStage2Entities, m.focal_entity_ids ?? [], ctx.playerName);
    const hearsay = m.source_type === 'rumor';
    if (filteredOwners.length === 0 && (hearsay || m.owner_ids.length > 0)) {
      notes.push(
        `幕后记忆归属拦截:${ownerRes.ghosts.join('、') || m.owner_ids.join('、') || '个人听闻缺少知情者'}`,
      );
      continue;
    }
    if (m.owner_ids.length === 0 && m.entity_ids.length > 0 && entRes.ids.length === 0) {
      notes.push(`幽灵/已故/待登场实体拦截:幕后记忆 entity 引用了 ${entRes.ghosts.join('、')}`);
      continue;
    }
    if (ownerRes.ghosts.length > 0 || entRes.ghosts.length > 0) {
      notes.push(
        `已剔除幕后记忆幽灵引用:${[...new Set([...ownerRes.ghosts, ...entRes.ghosts])].join('、')}`,
      );
    }
    incoming2.push({
      supersedesId: m.supersedes_id,
      record: {
        memory_id: makeId('mem'),
        chat_id: ctx.chatId,
        kind: hearsay ? 'rumor' : 'episodic',
        owner_ids: filteredOwners,
        entity_ids: [...new Set([...filteredOwners, ...entRes.ids, ...focalRes.ids])],
        focal_entity_ids: focalRes.ids.length > 0 ? focalRes.ids : filteredOwners.slice(0, 2),
        concepts: m.concepts,
        open_hooks: m.open_hooks ?? [],
        summary: cleanSummary,
        full_text: m.full_text,
        propagation_path: [],
        source_type: m.source_type,
        source_detail: m.source_detail,
        // 个人听闻可持续记得，面向旁人的风声只从有地域和期限的传闻表投影。
        visibility: hearsay ? 'secret' : m.visibility ?? 'secret',
        is_fallible: m.is_fallible,
        major_change: m.major_change,
        salience: m.salience,
        pinned: false,
        locked: false,
        reveal_order: ctx.storyOrder,
        created_rev_id: ctx.revId,
        invalidated_rev_ids: [],
        content_hash,
        story_time: ctx.storyTime,
        story_day: ctx.storyDay,
        created_at: Date.now(),
      },
    });
  }

  for (const ref of delta.reflections) {
    const e = findEntity(snap.entities, ref.entity_id);
    const insight = ref.insight.trim();
    if (!e || e.kind !== 'npc' || e.status !== 'active' || !insight) continue;
    if (!focus(e)) {
      notes.push(`幕后白名单/LOD外围拦截反思:${e.name}`);
      continue;
    }
    incoming2.push({
      record: {
        memory_id: makeId('ref'),
        chat_id: ctx.chatId,
        kind: 'reflection',
        owner_ids: [e.entity_id],
        entity_ids: [e.entity_id],
        focal_entity_ids: [e.entity_id],
        concepts: ['信念结晶', '反思'],
        open_hooks: [],
        summary: insight,
        propagation_path: [],
        source_type: 'inferred',
        source_detail: ref.trigger || '幕后反思沉淀',
        visibility: 'secret',
        salience: 'high',
        pinned: false,
        locked: false,
        reveal_order: ctx.storyOrder,
        created_rev_id: ctx.revId,
        invalidated_rev_ids: [],
        content_hash: hashText(insight),
        story_time: ctx.storyTime,
        story_day: ctx.storyDay,
        created_at: Date.now(),
      },
    });
  }

  const reconciled2 = reconcileIncomingMemories(
    ctx.existingMemories ?? [],
    incoming2,
    ctx.revId,
    ctx.ancestorRevIds,
    snap.entities,
  );
  memories.push(...reconciled2.toUpsert);
  notes.push(...reconciled2.notes);

  // 9. 幕后非对称关系网变动与知情传播链（启用跨地传信依据闸，幕后变动不刷新玩家互动日）
  if ((delta.social_relation_ops?.length ?? 0) > 0) {
    notes.push(
      ...applySocialRelationOps(snap.relations, snap.entities, delta.social_relation_ops, {
        revId: ctx.revId,
        floor: ctx.floor,
        storyTime: ctx.storyTime,
        storyDay: ctx.storyDay,
        playerName: ctx.playerName,
        isOffscreen: true,
        onChange: markCommitted,
        allowedOffscreenIds: ctx.allowedOffscreenIds,
        authorizedFactions,
        factionTurnEnabled: ctx.factionTurnEnabled,
      }),
    );
  }
  if ((delta.knowledge_propagations?.length ?? 0) > 0) {
    const prop2 = applyKnowledgePropagations(
      ctx.existingMemories ?? [],
      memories,
      base.entities,
      delta.knowledge_propagations,
      { ...ctx, priorRelations: base.relations, enforceRemoteRelationGate: true },
    );
    memories.push(...prop2.mutatedOrAdded);
    notes.push(...prop2.notes);
  }

  // 9.5 幕后忽视度推进与自主情感态结算（严格积累护栏，长期失联主动告别落永久里程碑记忆）
  const stage2Milestones: Array<{ entityId: string; entityName: string; summary: string; pin?: boolean }> = [];
  if (rhythmTargetIds) {
    notes.push(
      ...applyAutonomousStage2RelationOps(
        snap.relations,
        snap.entities,
        delta.autonomous_relation_ops ?? [],
        rhythmTargetIds,
        {
          revId: ctx.revId,
          floor: ctx.floor,
          storyTime: ctx.storyTime,
          storyDay: ctx.storyDay,
          playerName: ctx.playerName,
          stanceEnabled: ctx.stanceEnabled,
          isOffscreen: true,
          onChange: markCommitted,
          rhythmSteps,
          milestoneDrafts: stage2Milestones,
        },
      ),
    );
  }
  // 分手核验完毕才投递本轮最后一封有效来信。只对轮前已有的来信累计真实等待步数。
  if (rhythmTargetIds) for (const e of snap.entities) {
    if (!focus(e) || e.locked_fields.includes('proactive_reach')) continue;
    const prior = e.state.proactive_reach;
    const delivery = deliveries.get(e.entity_id);
    const letter = delivery === undefined ? prior : delivery;
    if (!letter && !prior) continue;
    const unanswered = prior ? prior.unanswered_rounds + rhythmSteps : 0;
    const stage = unanswered >= 2 ? 'escalated' : 'delivered';
    const changed = delivery !== undefined && (prior?.message !== letter?.message || prior?.medium !== letter?.medium);
    if (!changed && (!prior || !rhythmSteps)) continue;
    e.state.proactive_reach = letter ? { medium: letter.medium.trim(), message: letter.message.trim(),
      stage, unanswered_rounds: unanswered } : null;
    if (changed) {
      e.state.changed_fields = [...new Set([...e.state.changed_fields, 'proactive_reach'])];
      committed = true;
    }
  }
  for (const draft of stage2Milestones) {
    memories.push({
      memory_id: makeId('mem'),
      chat_id: ctx.chatId,
      kind: draft.pin ? 'pinned' : 'episodic',
      owner_ids: [draft.entityId],
      entity_ids: [draft.entityId, 'PLAYER'],
      focal_entity_ids: [draft.entityId],
      major_change: true,
      concepts: ['关系里程碑', '主动离开'],
      open_hooks: [],
      propagation_path: [],
      summary: draft.summary,
      source_type: 'system',
      source_detail: `第 ${ctx.floor} 楼幕后自主关系决策`,
      visibility: milestoneVisibility(snap, draft.entityId),
      salience: 'milestone',
      pinned: Boolean(draft.pin),
      locked: Boolean(draft.pin),
      reveal_order: ctx.storyOrder,
      created_rev_id: ctx.revId,
      invalidated_rev_ids: [],
      content_hash: hashText(`${draft.entityId}:${draft.summary}`),
      story_time: ctx.storyTime,
      story_day: ctx.storyDay,
      created_at: Date.now(),
    });
  }

  if ((delta.clue_ops?.length ?? 0) > 0) {
    if (applyClueOps(snap, delta.clue_ops, false, notes, ctx.playerName)) committed = true;
  }

  settleGoalProgress(base, snap, outcomes, rhythmTargetIds ?? updatedEntityIds, rhythmSteps);
  // 同一次结算决定是否有台账，快照、纪要和完成通知共用这组焦点。
  const stripIds = (s: string) => s.replace(/[（(]\s*(?:npc|faction|reg|T|clu|itm|mem|scn)_[a-z0-9_]+\s*[）)]/gi, '').trim();
  const note = stripIds(delta.narrative_note.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n'));
  const hasChanges = committed || updatedEntityIds.size || stage2RevealedEntities.length || memories.length;
  const roundNote = hasChanges ? note : '';
  snap.last_round_highlights = roundNote ? delta.focal_highlights.map(stripIds).filter(Boolean).slice(0, 3) : [];
  if (decisionHashes.size) {
    snap.last_faction_turn_day = ctx.storyDay ?? 0;
  }
  if (hadMajorWorldChange && ctx.storyDay !== null) {
    snap.last_major_change_day = ctx.storyDay;
  }

  return { snapshot: snap, memories, notes, revealedEdges, roundNote };
}
