import { isMemoryInvalidatedInBranch } from '@/storage/repository';
import {
  cloneSnapshot,
  computeDisplayAge,
  deriveBirthDateFromAge,
  hashText,
  isValidGregorianYmd,
  makeId,
  utcDateToEpochDay,
  type ClueOpInput,
  type ClueRecord,
  type CommSpeed,
  type DisclosureEdge,
  type EntityRecord,
  type KeyItemOpInput,
  type KeyItemRecord,
  type KnowledgePropagationInput,
  type MemoryRecord,
  type ProtagonistSkill,
  type ProtagonistSkillOpInput,
  type ProtagonistUpdateInput,
  type RelationEdge,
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
  type AutonomousRelationSignal,
} from './relation-rules';
export { detectAutonomousRelationSignals, type AutonomousRelationSignal };
import { applyPhysiologyEvents } from './physiology-rules';

const PLACEHOLDER_RE =
  /^(未知|不详|不明|无|没有|暂无|待定|未具名|无变化|没有变化|无明显变化|暂无变化|暂无明显变化|未变化|未在正文显露|正文未显露|正文未提|正文未提及|未显露|未提及|未表露|暂未显露|暂未提及|未体现|未明确|未出现|尚未明确|无暗线|暂无暗线|无异常|暂无异常|无明显异常|无心事|暂无心事|无目标|暂无目标|依旧|照旧|维持原状|不变|同上|同前|沿用上轮|略|—|--|n\/a|none|null)[。．.!！?？…\s]*$/i;

/** 识别「未知/同上/无变化」等模型占位词，防止覆盖已有有效状态 */
export function isPlaceholderText(text: string | undefined | null): boolean {
  return PLACEHOLDER_RE.test(String(text ?? '').trim());
}

/**
 * 实质文本变化判据（移植老彼方 2026-12-19 实测判据）：
 * 仅忽略空白与标点差异，避免“加个句号就当成新进展”的假变化，也绝不把“点头答应→摇头拒绝”误判为未变。
 */
function normalizeCompareText(v: string | undefined | null): string {
  return String(v ?? '').trim().replace(/[\s\p{P}\p{S}]+/gu, '');
}
export function isSubstantiveTextChange(prev: string | undefined | null, next: string | undefined | null): boolean {
  return normalizeCompareText(prev) !== normalizeCompareText(next);
}

/** 推断当前世界的传讯速度（古代/近代/现代），供冷启动与传播时滞开箱即用 */
export function inferCommSpeed(storyTime: string, worldBaseline = ''): CommSpeed {
  const sample = `${storyTime} ${worldBaseline}`;
  const modernHint =
    /(手机|智能机|微信|短信|互联网|网络|电脑|Snapchat|Instagram|电话|邮件|高铁|飞机|星际|光脑|全息)/i;
  if (modernHint.test(sample)) return 'modern';
  const yearMatch = storyTime.match(/(\d{3,6})\s*[-/年]/);
  if (yearMatch) {
    const y = Number(yearMatch[1]);
    if (y >= 1970) return 'modern';
    if (y >= 1840) return 'early_modern';
    return 'ancient';
  }
  const earlyModernHint = /(电报|蒸汽|报馆|邸报|火车|民国|蒸汽机|邮局|报纸|殖民)/;
  if (earlyModernHint.test(sample)) return 'early_modern';
  const ancientHint =
    /(年号|朝廷|衙门|官府|江湖|宗门|修仙|镖局|驿站|陛下|皇上|太子|县令|骑士|领主|魔法|飞鸽|元[年初]|天启|开元|贞观|永乐|大明|大唐|大宋)/;
  if (ancientHint.test(sample)) return 'ancient';
  return 'modern';
}

// ── 时间解析与边界守卫 ───────────────────────────────────────
const CALENDAR_YMD_RE = /(\d{3,6})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})/;

/** 判断当前是否处于公历/绝对纪元日体系（兼容 1973 年前负纪元日与 1970~1972 小正值） */
export function isCalendarDayMode(
  storyTime: string | undefined,
  currentDay: number | null,
): boolean {
  if (currentDay === null) return false;
  if (storyTime && CALENDAR_YMD_RE.test(storyTime)) return true;
  return Math.abs(currentDay) > 1000;
}

export function parseStoryDay(storyTime: string, fallbackDay: number | null = null): number | null {
  const s = String(storyTime ?? '').trim();
  if (!s) return fallbackDay;
  // 优先支持 3~6 位年份的 ISO / 中文年月日（防「2018-09-03 第1天」被低精度相对日劫持）
  const dateMatch = s.match(CALENDAR_YMD_RE);
  if (dateMatch) {
    const y = Number(dateMatch[1]);
    const m = Number(dateMatch[2]);
    const d = Number(dateMatch[3]);
    if (isValidGregorianYmd(y, m, d)) {
      return utcDateToEpochDay(y, m, d);
    }
  }
  // 回退支持 "第12天" / "Day 12"
  const dayMatch = s.match(/(?:第\s*(\d+)\s*[天日]|day\s*(\d+))/i);
  if (dayMatch) return Number(dayMatch[1] ?? dayMatch[2]);
  return fallbackDay;
}

/** 防止绝对纪元日（含 1970 年前负纪元日）混入模型写的相对小天数（如 3）导致误判过期或永不过期 */
function resolveSafeDay(
  candidateDay: number | null | undefined,
  currentDay: number | null,
  storyTime?: string,
): number | null {
  if (candidateDay === null || candidateDay === undefined || !Number.isFinite(candidateDay)) {
    return null;
  }
  const rounded = Math.trunc(candidateDay);
  const calendarMode = isCalendarDayMode(storyTime, currentDay);
  // 仅当当前公历纪元日远离 1970-1971（|currentDay| >= 500）时，才把 0..499 视作相对偏移天数，避免误伤 1970~1971 年合法公历日
  if (currentDay !== null && calendarMode && Math.abs(currentDay) >= 500 && rounded > 0 && rounded < 500) {
    return currentDay + rounded;
  }
  if (currentDay !== null && calendarMode && Math.abs(currentDay) >= 500 && rounded === 0) {
    return currentDay;
  }
  return rounded;
}

function parseClockMinutes(storyTime: string): number | null {
  const m = String(storyTime ?? '').match(/(?:^|[\sT第日天])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?=$|\s|[^\d:])/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function clampStoryTime(candidate: string, previous: string): { storyTime: string; note?: string } {
  const next = candidate.trim().replace(/\b24:00\b/g, '23:59');
  if (!next || isPlaceholderText(next)) {
    return { storyTime: previous, note: previous ? '未提供有效新时间，沿用上轮' : undefined };
  }
  const prevDay = parseStoryDay(previous, null);
  const nextDay = parseStoryDay(next, null);
  if (prevDay !== null && nextDay !== null) {
    if (nextDay < prevDay) {
      return { storyTime: previous, note: `检测到剧情时间倒退（${next} < ${previous}），已沿用上轮时间` };
    }
    if (nextDay === prevDay) {
      const prevMin = parseClockMinutes(previous);
      const nextMin = parseClockMinutes(next);
      if (prevMin !== null && nextMin !== null && nextMin < prevMin) {
        return { storyTime: previous, note: `检测到同日时刻倒退（${next} < ${previous}），已沿用上轮时间` };
      }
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
  storyDay: number | null;
  hasUrgentEvent: boolean;
  minTriggerHours?: number;
}): BackstageClockStep {
  const prevPending = Math.max(0, Number(input.prevClock?.pending_hours ?? 0) || 0);
  const prevRhythm = Math.max(0, Number(input.prevClock?.rhythm_hours ?? 0) || 0);
  const dayAdvanced =
    input.prevStoryDay !== null && input.storyDay !== null && input.storyDay > input.prevStoryDay
      ? input.storyDay - input.prevStoryDay
      : 0;

  const hasSpan =
    input.timeSpanHours !== null && Number.isFinite(input.timeSpanHours) && input.timeSpanHours >= 0;
  const effectiveDeltaHours = hasSpan
    ? input.timeSpanHours!
    : dayAdvanced > 0 ? dayAdvanced * 12 : DEFAULT_UNKNOWN_SPAN_HOURS;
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

// ── 机制 B：Smallville 式时空与利益碰撞雷达（纯代码零 token） ──
export interface CoLocationCollision {
  place: string;
  actors: Array<{ id: string; name: string; kind: EntityRecord['kind'] }>;
  tension: string;
}

function extractPlaceTokens(entity: EntityRecord, regionNameById: Map<string, string>): string[] {
  const tokens: string[] = [];
  const detail = entity.state.location_detail.trim();
  if (detail) {
    // 取首段具体场所，切掉分号后的备选时段描述
    const primary = detail.split(/[；;]/)[0]?.trim() ?? '';
    for (const seg of primary.split(/\s*[/｜|、,，]\s*/)) {
      const clean = seg.trim();
      if (clean.length >= 2 && clean.length <= 24) tokens.push(clean);
    }
  }
  if (tokens.length === 0 && entity.state.location_region_id) {
    const rName = regionNameById.get(entity.state.location_region_id);
    if (rName) tokens.push(rName);
  }
  return [...new Set(tokens)];
}

export function detectCoLocationCollisions(
  snapshot: WorldSnapshot,
  offscreenNpcIds: readonly string[],
  maxItems = 4,
  factionTurnEnabled = true,
): CoLocationCollision[] {
  const offSet = new Set(offscreenNpcIds);
  const regionNameById = new Map(
    snapshot.entities.filter((e) => e.kind === 'region').map((e) => [e.entity_id, e.name]),
  );
  // 仅收集活跃非静默幕后 NPC 与（势力博弈开启时的）活跃非静默组织
  const actors = snapshot.entities.filter(
    (e) =>
      e.status === 'active' &&
      e.sim_tier !== 'background' &&
      ((e.kind === 'npc' && offSet.has(e.entity_id)) ||
        (factionTurnEnabled && e.kind === 'faction')),
  );
  if (actors.length < 2) return [];

  const parentRegionIds = new Set(
    snapshot.entities
      .filter((e) => e.kind === 'region' && e.parent_id)
      .map((e) => e.parent_id as string),
  );
  const broadRegionNames = new Set(
    snapshot.entities
      .filter((e) => e.kind === 'region' && parentRegionIds.has(e.entity_id))
      .map((e) => e.name),
  );

  const byPlace = new Map<string, EntityRecord[]>();
  for (const actor of actors) {
    const places = extractPlaceTokens(actor, regionNameById).filter((p) => !broadRegionNames.has(p));
    for (const place of places) {
      const list = byPlace.get(place) ?? [];
      if (!list.some((x) => x.entity_id === actor.entity_id)) list.push(actor);
      byPlace.set(place, list);
    }
  }

  const isRelationTense = (rel: RelationEdge): boolean =>
    Boolean((rel.modifiers ?? []).some((m) => m.unresolved && m.polarity !== 'positive')) ||
    (rel.trust_value !== undefined && rel.trust_value < 35) ||
    (rel.stance_value !== undefined && rel.stance_value < 35);

  const findTension = (group: EntityRecord[]): { text: string; tense: boolean } => {
    const ids = new Set(group.map((e) => e.entity_id));
    for (const rel of snapshot.relations) {
      if (!ids.has(rel.from_id) || !ids.has(rel.to_id)) continue;
      const negMod = (rel.modifiers ?? []).find((m) => m.unresolved && m.polarity !== 'positive');
      if (negMod) return { text: `存在未解心结「${negMod.label}」`, tense: true };
      if (isRelationTense(rel)) {
        return { text: `关系紧张：${rel.relation_type || '低信任'}${rel.summary ? `（${rel.summary}）` : ''}`, tense: true };
      }
      if (rel.relation_type) return { text: `既有关系：${rel.relation_type}`, tense: false };
    }
    return { text: '同处一地，存在幕后偶遇、听闻风声或利益摩擦机会', tense: false };
  };

  const results: Array<CoLocationCollision & { priority: number }> = [];
  const seenPairs = new Set<string>();

  for (const [place, group] of byPlace.entries()) {
    if (group.length < 2) continue;
    const picked = group.slice(0, 3);
    const pairKey = picked.map((e) => e.entity_id).sort().join('|');
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    const { text: tension, tense } = findTension(picked);
    results.push({
      place,
      actors: picked.map((e) => ({ id: e.entity_id, name: e.name, kind: e.kind })),
      tension,
      priority: (tense ? 10 : 0) + picked.length,
    });
  }

  // 补充：即使不在完全同一具体房间，若两个活跃幕后方存在未解负向心结或低信任/低立场数值，也列入碰撞雷达
  for (const rel of snapshot.relations) {
    const a = actors.find((e) => e.entity_id === rel.from_id);
    const b = actors.find((e) => e.entity_id === rel.to_id);
    if (!a || !b || !isRelationTense(rel)) continue;
    const negMod = (rel.modifiers ?? []).find((m) => m.unresolved && m.polarity === 'negative');
    const pairKey = [a.entity_id, b.entity_id].sort().join('|');
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    results.push({
      place: '利益交锋面',
      actors: [
        { id: a.entity_id, name: a.name, kind: a.kind },
        { id: b.entity_id, name: b.name, kind: b.kind },
      ],
      tension: negMod
        ? `未解负向心结「${negMod.label}」`
        : `${rel.relation_type || '低信任关系'}${rel.summary ? `：${rel.summary}` : ''}`,
      priority: 12,
    });
  }

  return results
    .sort((a, b) => b.priority - a.priority)
    .slice(0, maxItems)
    .map(({ place, actors: act, tension }) => ({ place, actors: act, tension }));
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
    ancestorRevIds?: Set<string>;
    excludeIds?: ReadonlySet<string>;
    maxItems?: number;
  },
): MemoryRecord[] {
  const maxItems = Math.max(1, Math.min(4, input.maxItems ?? 2));
  const minLagOrder = input.storyOrder - 3;
  if (minLagOrder < 0) return [];
  const excluded = input.excludeIds ?? new Set<string>();

  const scored: Array<{ mem: MemoryRecord; priority: number }> = [];
  for (const m of visibleMemories) {
    if (m.kind === 'reflection') continue;
    if (m.reveal_order > minLagOrder) continue;
    if (excluded.has(m.memory_id)) continue;
    if (isMemoryInvalidatedInBranch(m, input.ancestorRevIds)) continue;

    const hasHooks = (m.open_hooks?.length ?? 0) > 0;
    const isMissed =
      m.concepts.includes('错过') ||
      m.concepts.includes('过期结算') ||
      m.summary.startsWith('[错过]');
    const isMilestone = m.salience === 'milestone' || m.pinned;
    const isHigh = m.salience === 'high';
    if (!hasHooks && !isMissed && !isMilestone && !isHigh) continue;

    let priority = 0;
    if (hasHooks) priority += 4;
    if (isMissed) priority += 4;
    if (isMilestone) priority += 3;
    else if (isHigh) priority += 1;
    scored.push({ mem: m, priority });
  }
  if (scored.length === 0) return [];

  scored.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.mem.reveal_order - b.mem.reveal_order ||
      a.mem.memory_id.localeCompare(b.mem.memory_id),
  );
  // 按 storyOrder 偏移轮转，避免每轮重复把同一两条旧账塞给 Stage 2
  const pool = scored.slice(0, Math.min(scored.length, 10)).map((x) => x.mem);
  const start = Math.abs(input.storyOrder) % pool.length;
  const picked: MemoryRecord[] = [];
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
    if (mem.reveal_order < recentOrderFloor) continue;
    if (isMemoryInvalidatedInBranch(mem, input.ancestorRevIds)) continue;
    const isHeavy =
      mem.concepts.some((c) => c === '错过' || c === '死亡' || c === '主动离开' || c === '离世') ||
      /(?:正式破局|正式分手|已确认离世|主动告别并断联)/.test(mem.summary);
    if (isHeavy) recentIntensity++;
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

// ── 角色经历留痕写入工具（上限 3 条 + 相似度去重 + 不动原 personality 防 OOC） ──
export const MAX_ENTITY_SCARS = 3;

export function appendEntityScar(entity: EntityRecord, rawScar: string | undefined): boolean {
  if (entity.kind !== 'npc') return false;
  if (entity.locked_fields.includes('scars') || entity.locked_fields.includes('personality')) {
    return false;
  }
  const clean = String(rawScar ?? '').trim();
  if (!clean || clean.length < 4 || isPlaceholderText(clean)) return false;
  const list = Array.isArray(entity.scars) ? [...entity.scars] : [];
  if (list.some((s) => !isSubstantiveTextChange(s, clean) || bigramJaccard(s, clean) >= 0.7)) {
    return false;
  }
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
): { threads: ThreadRecord[]; memories: MemoryRecord[]; missedIds: string[] } {
  if (currentDay === null) return { threads, memories: [], missedIds: [] };
  const calendarMode = isCalendarDayMode(storyTime, currentDay);
  const memories: MemoryRecord[] = [];
  const missedIds: string[] = [];
  const next = threads.map((t) => {
    if (
      t.due_day === null ||
      t.status === 'completed' ||
      t.status === 'missed' ||
      t.status === 'cancelled'
    ) {
      return t;
    }
    // 无日历切入公历纪元日时，把旧小相对天数（0..365）安全重锚定为 currentDay + due_day，防止瞬间全量判错过
    if (calendarMode && Math.abs(currentDay) > 1000 && t.due_day >= 0 && t.due_day <= 365) {
      return { ...t, due_day: currentDay + t.due_day };
    }
    if (t.due_day >= currentDay) {
      return t;
    }
    const outcome = t.missed_outcome?.trim() || `因无人干预而错失时机（${t.title}）`;
    missedIds.push(t.thread_id);
    const summary = `[错过] ${t.title}：${outcome}`;
    memories.push({
      memory_id: makeId('mem'),
      chat_id: chatId,
      kind: 'episodic',
      owner_ids: t.owner_id ? [t.owner_id] : [],
      entity_ids: t.owner_id ? [t.owner_id, ...t.counterparty_ids] : [...t.counterparty_ids],
      focal_entity_ids: t.owner_id ? [t.owner_id] : [],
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
export function findEntity(
  entities: EntityRecord[],
  idOrName?: string | null,
  includeArchived = false,
): EntityRecord | undefined {
  if (!idOrName) return undefined;
  const q = idOrName.trim();
  if (!q) return undefined;
  const low = q.toLowerCase();
  const pool = includeArchived ? entities : entities.filter((e) => e.status !== 'archived');
  return (
    pool.find((e) => e.entity_id === q) ??
    pool.find((e) => e.name.toLowerCase() === low) ??
    pool.find((e) => e.aliases.some((a) => a.toLowerCase() === low))
  );
}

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

function normalizeCharSet(text: string): Set<string> {
  const clean = text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2));
  }
  if (set.size === 0 && clean) set.add(clean);
  return set;
}

function bigramOverlap(a: string, b: string): number {
  const sa = normalizeCharSet(a);
  const sb = normalizeCharSet(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / Math.min(sa.size, sb.size);
}

function bigramJaccard(a: string, b: string): number {
  const sa = normalizeCharSet(a);
  const sb = normalizeCharSet(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter);
}

/**
 * 记忆写入演化（对齐 Mem0 去重/覆写 + Graphiti 双时态失效边）：
 * - 若新记录携带 supersedes_hint，优先匹配旧记忆标为 invalidated_rev_id = revId（不硬删，回滚自动恢复）；
 * - 与当前有效历史记忆高度重复（完全同 hash 或同类型 Jaccard >= 0.86、无 supersedes_hint）的新记录跳过（NOOP），绝不靠单字词表猜自然语言语义极性。
 */
export function reconcileIncomingMemories(
  existingVisible: readonly MemoryRecord[],
  incoming: readonly { record: MemoryRecord; supersedesHint?: string }[],
  revId: string,
  ancestorRevIds?: Set<string>,
): { toUpsert: MemoryRecord[]; notes: string[] } {
  const toUpsert: MemoryRecord[] = [];
  const notes: string[] = [];
  const mutatedById = new Map<string, MemoryRecord>();
  const isInvalidated = (m: MemoryRecord): boolean =>
    isMemoryInvalidatedInBranch(m, ancestorRevIds);
  const activePool: MemoryRecord[] = existingVisible.filter((m) => !isInvalidated(m));

  for (const item of incoming) {
    const rec = item.record;
    const recVis = rec.visibility ?? 'public';
    const hasSupersedes = Boolean(item.supersedesHint?.trim());

    if (hasSupersedes) {
      const hint = item.supersedesHint!.trim();
      const hintCoreLen = hint.replace(/[\s\p{P}\p{S}]+/gu, '').length;
      if (hintCoreLen >= 4) {
        const scoredCandidates: Array<{ idx: number; old: MemoryRecord; score: number }> = [];
        for (let i = activePool.length - 1; i >= 0; i--) {
          const old = activePool[i];
          if (old.locked || old.pinned) continue;
          // 严禁 supersedes_hint 失效正面剧情纪要 chronicle，且严禁幕后 secret 记忆失效公开记忆
          if (old.kind === 'chronicle') continue;
          const oldVis = old.visibility ?? 'public';
          if (recVis === 'secret' && oldVis === 'public') continue;
          const shareEntity =
            rec.entity_ids.length === 0 ||
            old.entity_ids.length === 0 ||
            old.entity_ids.some((id) => rec.entity_ids.includes(id));
          if (!shareEntity) continue;
          const score = Math.max(
            bigramOverlap(hint, old.summary),
            old.summary.includes(hint) ? 1 : 0,
          );
          if (score >= 0.45) {
            scoredCandidates.push({ idx: i, old, score });
          }
        }
        // 按匹配度降序最多失效前 2 条，防止短提示词误伤全库无关记忆
        const toInvalidate = scoredCandidates
          .sort((a, b) => b.score - a.score || b.idx - a.idx)
          .slice(0, 2);
        const dropSet = new Set(toInvalidate.map((x) => x.old.memory_id));
        for (const { old } of toInvalidate) {
          const prevIds = new Set<string>(old.invalidated_rev_ids ?? []);
          prevIds.add(revId);
          const updated: MemoryRecord = {
            ...old,
            invalidated_rev_ids: [...prevIds],
          };
          mutatedById.set(updated.memory_id, updated);
          notes.push(`旧记忆标失效:${old.summary.slice(0, 24)}`);
        }
        for (let i = activePool.length - 1; i >= 0; i--) {
          if (dropSet.has(activePool[i].memory_id)) activePool.splice(i, 1);
        }
      }
    }

    const isDup =
      !hasSupersedes &&
      activePool.some((old) => {
        const oldVis = old.visibility ?? 'public';
        if (oldVis !== recVis) return false;
        const shareEntity =
          rec.entity_ids.length === 0 ||
          old.entity_ids.length === 0 ||
          old.entity_ids.some((id) => rec.entity_ids.includes(id));
        if (!shareEntity) return false;
        if (old.content_hash === rec.content_hash) return true;
        if (
          old.kind === rec.kind &&
          old.created_rev_id === rec.created_rev_id &&
          bigramJaccard(old.summary, rec.summary) >= 0.86
        ) {
          return true;
        }
        // 同楼 Stage 1 双写去重：仅比对 summary 相似度，且不误杀携带独立新伏笔(open_hooks)的局部细节记忆
        const hasNewHook = (rec.open_hooks ?? []).some((h) => !(old.open_hooks ?? []).includes(h));
        if (
          !hasNewHook &&
          old.created_rev_id === rec.created_rev_id &&
          old.kind === 'chronicle' &&
          rec.kind === 'episodic' &&
          rec.source_type === 'witnessed' &&
          (bigramJaccard(old.summary, rec.summary) >= 0.55 ||
            bigramOverlap(rec.summary, old.summary) >= 0.68)
        ) {
          return true;
        }
        return false;
      });
    if (isDup) {
      notes.push(`记忆去重跳过:${rec.summary.slice(0, 24)}`);
      continue;
    }

    toUpsert.push(rec);
    activePool.push(rec);
  }

  // 按 memory_id 合并且 mutatedById 优先，避免同批后条失效前条时未失效副本反向覆盖
  const merged = new Map<string, MemoryRecord>();
  for (const r of toUpsert) merged.set(r.memory_id, r);
  for (const [id, r] of mutatedById) merged.set(id, r);
  return {
    toUpsert: [...merged.values()],
    notes,
  };
}

/**
 * 知情传播链结算（Talk of the Town + 老彼方跨地传信依据闸 + 不可变回滚安全）：
 * 信息沿着 `from → to` 关系边扩散；
 * - 绝不原地改写历史 Revision 的旧 MemoryRecord（改为派生带当前 created_rev_id 的新记录，删楼/重 roll 零污染）；
 * - 对非公开记忆强制要求 from 知情（防无知者泄密）；
 * - 幕后跨地非公开私聊要求旧快照中双方本就存在关系边或身处同地，防凭空瞬移情报；
 * - 如实转述告知主角时自动升格 visibility='public'，走样传话则派生 is_fallible: true 主观记忆。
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
    ...existingVisible.filter((m) => !isInvalidated(m)),
    ...newMemories.filter((m) => !isInvalidated(m)),
  ];
  const entityById = new Map(entities.map((e) => [e.entity_id, e]));

  const resolveActor = (ref: string): { id: string; label: string } | null => {
    const clean = ref.trim();
    if (!clean) return null;
    if (isPlayerRef(clean, ctx.playerName)) {
      return { id: 'PLAYER', label: '主角' };
    }
    const e = findEntity(entities, clean);
    if (!e || e.status === 'deceased' || e.status === 'unintroduced') return null;
    return { id: e.entity_id, label: e.name };
  };

  const hasKnownLocation = (e: EntityRecord): boolean =>
    Boolean(e.state.location_region_id || e.state.location_detail.trim());

  const areConfirmedDifferentLocations = (aId: string, bId: string): boolean => {
    const a = entityById.get(aId);
    const b = entityById.get(bId);
    if (!a || !b) return false;
    // 只有双方均有明确位置记录且不重合时，才判定为「跨地」；未标位置的新建人物不误拦截
    if (!hasKnownLocation(a) || !hasKnownLocation(b)) return false;
    if (a.state.location_region_id && a.state.location_region_id === b.state.location_region_id) {
      return false;
    }
    const la = a.state.location_detail.trim();
    const lb = b.state.location_detail.trim();
    if (la && lb && (la === lb || la.includes(lb) || lb.includes(la))) {
      return false;
    }
    return true;
  };

  const hasPriorRelation = (aId: string, bId: string): boolean => {
    const rels = ctx.priorRelations ?? [];
    if (
      rels.some(
        (r) => (r.from_id === aId && r.to_id === bId) || (r.from_id === bId && r.to_id === aId),
      )
    ) {
      return true;
    }
    // 同属一个组织/阵营也视为具备联络依据
    const factionsOf = (id: string): Set<string> => {
      const set = new Set<string>();
      for (const r of rels) {
        if (r.from_id === id && entityById.get(r.to_id)?.kind === 'faction') set.add(r.to_id);
        if (r.to_id === id && entityById.get(r.from_id)?.kind === 'faction') set.add(r.from_id);
      }
      return set;
    };
    const fa = factionsOf(aId);
    if (fa.size > 0) {
      for (const f of factionsOf(bId)) {
        if (fa.has(f)) return true;
      }
    }
    return false;
  };

  for (const prop of propagations) {
    const hint = prop.memory_hint.trim();
    if (!hint) continue;
    const from = resolveActor(prop.from_name);
    const to = resolveActor(prop.to_name);
    if (!from || !to || from.id === to.id) {
      notes.push(`传播拦截:${prop.from_name}→${prop.to_name}`);
      continue;
    }
    const isPublicChannel = Boolean(prop.is_public);
    // Stage 2 幕后物理隔离：严禁从幕后直接向主角传信注入公开记忆或冒用主角发信（须走 proactive_reach/传闻）
    if (ctx.enforceRemoteRelationGate && (from.id === 'PLAYER' || to.id === 'PLAYER')) {
      notes.push(`幕后传播隔离拦截:${from.label}→${to.label}（幕后不得直接向主角注入记忆）`);
      continue;
    }
    if (
      ctx.enforceRemoteRelationGate &&
      !isPublicChannel &&
      areConfirmedDifferentLocations(from.id, to.id) &&
      !hasPriorRelation(from.id, to.id)
    ) {
      notes.push(`跨地传信依据拦截:${from.label}→${to.label}（既不同地也无既有关系边）`);
      continue;
    }

    // 仅在 from 真正知情（或源记忆为无归属公开事实）的记忆中定位源记忆，严禁无知者或主角泄露他人私密心声
    const fromEnt = from.id === 'PLAYER' ? undefined : entities.find((e) => e.entity_id === from.id);
    const fromIdSet =
      from.id === 'PLAYER'
        ? null
        : new Set([from.id, ...(fromEnt?.merged_from_ids ?? [])]);
    let best: { mem: MemoryRecord; score: number } | null = null;
    for (const mem of pool) {
      const text = `${mem.summary} ${mem.full_text ?? ''} ${(mem.open_hooks ?? []).join(' ')}`;
      const baseScore = text.includes(hint) ? 1 : bigramOverlap(hint, text);
      if (baseScore < 0.35) continue;
      const fromKnows =
        from.id === 'PLAYER'
          ? (mem.visibility ?? 'public') === 'public' && mem.kind !== 'reflection'
          : (mem.owner_ids ?? []).some((id) => fromIdSet!.has(id));
      const isOpenPublicFact =
        (mem.visibility ?? 'public') === 'public' && mem.owner_ids.length === 0 && mem.kind !== 'reflection';
      if (!fromKnows && !isOpenPublicFact) continue;
      const score = baseScore + (fromKnows ? 0.25 : 0);
      if (!best || score > best.score) best = { mem, score };
    }
    if (!best) {
      notes.push(`传播拦截:${from.label}→${to.label}（发送方并不知情或源记忆不存在）`);
      continue;
    }

    const srcMem = best.mem;
    const medium = prop.medium.trim() || '口头转述';
    const distorted = Boolean(prop.distorted_summary?.trim());
    // 如实转述时，若听者早已知情或主角本来就在正面剧情现场，跳过冗余自复制
    if (!distorted && ((to.id === 'PLAYER' && srcMem.kind === 'chronicle') || (to.id !== 'PLAYER' && (srcMem.owner_ids ?? []).includes(to.id)))) {
      continue;
    }
    const hop = { from_id: from.id, to_id: to.id, medium, story_time: ctx.storyTime, distorted };
    const nextPath = [...(srcMem.propagation_path ?? []), hop];

    if (!distorted) {
      const derived: MemoryRecord = {
        memory_id: makeId('mem'),
        chat_id: ctx.chatId,
        // 转述派生记录一律归为 episodic，绝不复制出双份正面剧情纪要 chronicle
        kind: 'episodic',
        owner_ids: to.id === 'PLAYER' ? [] : [to.id],
        entity_ids: [...new Set([...srcMem.entity_ids, ...(to.id === 'PLAYER' ? [] : [to.id])])],
        focal_entity_ids: to.id === 'PLAYER' ? [...srcMem.focal_entity_ids] : [to.id],
        concepts: [...new Set([...(srcMem.concepts ?? []), '知情转述'])],
        open_hooks: [...(srcMem.open_hooks ?? [])],
        location: srcMem.location,
        summary: srcMem.summary,
        full_text: srcMem.full_text,
        key_dialogue: srcMem.key_dialogue,
        propagation_path: nextPath,
        source_type: 'told',
        source_detail: `经由${from.label}（${medium}）如实转述得知`,
        visibility:
          to.id === 'PLAYER' || isPublicChannel ? 'public' : (srcMem.visibility ?? 'secret'),
        ...(srcMem.is_fallible ? { is_fallible: true } : {}),
        salience: srcMem.salience,
        pinned: false,
        locked: false,
        reveal_order: ctx.storyOrder,
        created_rev_id: ctx.revId,
        invalidated_rev_ids: [],
        content_hash: hashText(`${srcMem.summary}|told|${to.id}|${srcMem.memory_id}`),
        story_time: ctx.storyTime,
        story_day: ctx.storyDay,
        created_at: Date.now(),
      };
      added.push(derived);
      pool.push(derived);
      notes.push(`知情传播:${from.label}→${to.label}`);
    } else {
      const distortedText = prop.distorted_summary!.trim();
      const derived: MemoryRecord = {
        memory_id: makeId('mem'),
        chat_id: ctx.chatId,
        kind: 'rumor',
        owner_ids: to.id === 'PLAYER' ? [] : [to.id],
        entity_ids: [...new Set([...srcMem.entity_ids, ...(to.id === 'PLAYER' ? [] : [to.id])])],
        focal_entity_ids: to.id === 'PLAYER' ? [...srcMem.focal_entity_ids] : [to.id],
        concepts: [...new Set([...(srcMem.concepts ?? []), '走样转述'])],
        open_hooks: [...(srcMem.open_hooks ?? [])],
        location: srcMem.location,
        summary: distortedText,
        propagation_path: nextPath,
        source_type: 'told',
        source_detail: `经由${from.label}（${medium}）得知（可能失真）`,
        visibility: to.id === 'PLAYER' || isPublicChannel ? 'public' : 'secret',
        is_fallible: true,
        salience: srcMem.salience,
        pinned: false,
        locked: false,
        reveal_order: ctx.storyOrder,
        created_rev_id: ctx.revId,
        invalidated_rev_ids: [],
        content_hash: hashText(distortedText),
        story_time: ctx.storyTime,
        story_day: ctx.storyDay,
        created_at: Date.now(),
      };
      added.push(derived);
      pool.push(derived);
      notes.push(`走样传播:${from.label}→${to.label}`);
    }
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
): {
  focusNpcIds: string[];
  peripheralNpcIds: string[];
  peripheralFactionIds: string[];
} {
  const offSet = new Set(offscreenNpcIds);
  const threadOwners = new Set(
    snapshot.threads
      .filter((t) => t.status === 'active' || t.status === 'incubating' || t.status === 'converging')
      .map((t) => t.owner_id)
      .filter((x): x is string => Boolean(x)),
  );

  const candidates = snapshot.entities
    .filter((e) => e.kind === 'npc' && e.status === 'active' && offSet.has(e.entity_id))
    .map((e) => {
      let score = 0;
      if (e.sim_tier === 'focus') score += 100;
      else if (e.sim_tier === 'background') score -= 100;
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
    if (item.entity.sim_tier === 'background') continue;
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

  // 若无任何高分 focus 但确有幕后人，至少保底提 2 人进焦点以免世界静止
  if (focusNpcIds.length === 0 && peripheralNpcIds.length > 0) {
    const promoted = peripheralNpcIds.splice(0, Math.min(2, peripheralNpcIds.length));
    focusNpcIds.push(...promoted);
  }

  const peripheralFactionIds = factionTurnEnabled
    ? snapshot.entities
        .filter((e) => e.kind === 'faction' && e.status === 'active' && e.sim_tier !== 'background')
        .map((e) => e.entity_id)
    : [];

  return { focusNpcIds, peripheralNpcIds, peripheralFactionIds };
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
  playerPersona?: string;
  ancestorRevIds?: Set<string>;
  existingMemories?: readonly MemoryRecord[];
  rng?: () => number;
}

const NORMAL_STATUS_RE = /^(正常|健康|良好|恢复正常|已痊愈|无异常)[。．.!！\s]*$/;

function cleanStringList(list: readonly string[] | undefined, maxCount = 8): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list ?? []) {
    const s = raw.trim();
    if (!s || isPlaceholderText(s)) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxCount) break;
  }
  return out;
}

function mergeStringList(
  prev: readonly string[] | undefined,
  next: readonly string[] | undefined,
  maxCount = 8,
): string[] {
  return cleanStringList([...(prev ?? []), ...(next ?? [])], maxCount);
}

const ZH_SMALL_NUM: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseStatusUntilDay(
  label: string | undefined,
  storyDay: number | null,
  storyTime?: string,
): number | null {
  if (!label) return null;
  const s = label.trim();
  if (!s) return null;
  const parsed = parseStoryDay(s, null);
  if (parsed !== null) return resolveSafeDay(parsed, storyDay, storyTime);
  if (storyDay !== null) {
    if (/(明天|明日|次日)/.test(s)) return storyDay + 1;
    if (/后天/.test(s)) return storyDay + 2;
    const relNum = s.match(/(\d+)\s*(?:天|日)(?:后|内)?/);
    if (relNum) return storyDay + Number(relNum[1]);
    const relZh = s.match(/([一二两三四五六七八九十])\s*(?:天|日)(?:后|内)?/);
    if (relZh && ZH_SMALL_NUM[relZh[1]]) return storyDay + ZH_SMALL_NUM[relZh[1]];
  }
  return null;
}

/** 增量更新主角动态状态，并自动清扫已过恢复日的临时异常状态 */
function applyProtagonistState(
  snap: WorldSnapshot,
  upd: ProtagonistUpdateInput | undefined,
  storyDay: number | null,
  storyTime?: string,
): void {
  const cur = snap.protagonist
    ? { ...snap.protagonist }
    : { identity: '', outfit: '', status: '', resources: '' };
  let touched = Boolean(snap.protagonist);

  // 先执行跨日过期清扫：恢复日已到时自动复位临时异常状态
  if (
    cur.status &&
    !NORMAL_STATUS_RE.test(cur.status) &&
    storyDay !== null &&
    cur.status_until_day !== null &&
    cur.status_until_day !== undefined &&
    cur.status_until_day <= storyDay
  ) {
    cur.status = '';
    cur.status_until_day = null;
    cur.status_until_label = undefined;
  }

  if (upd) {
    if (upd.identity !== undefined && !isPlaceholderText(upd.identity)) {
      cur.identity = upd.identity.trim();
      touched = true;
    }
    if (upd.outfit !== undefined && !isPlaceholderText(upd.outfit)) {
      cur.outfit = upd.outfit.trim();
      touched = true;
    }
    if (upd.resources !== undefined && !isPlaceholderText(upd.resources)) {
      cur.resources = upd.resources.trim();
      touched = true;
    }
    if (upd.status !== undefined) {
      const s = upd.status.trim();
      if (NORMAL_STATUS_RE.test(s) || isPlaceholderText(s)) {
        cur.status = '';
        cur.status_until_day = null;
        cur.status_until_label = undefined;
        touched = true;
      } else if (s) {
        const statusChanged = isSubstantiveTextChange(cur.status, s);
        cur.status = s;
        touched = true;
        const hasNewUntil =
          (upd.status_until_day !== undefined && upd.status_until_day !== null) ||
          (upd.status_until_label !== undefined && !isPlaceholderText(upd.status_until_label));
        if (statusChanged && !hasNewUntil) {
          // 换了新异常状态但未指定恢复期：清除上一条旧状态的过期锚点，防旧“明天恢复”误杀新骨折
          cur.status_until_day = null;
          cur.status_until_label = undefined;
        }
        const resolvedUntil =
          upd.status_until_day !== undefined && upd.status_until_day !== null
            ? resolveSafeDay(upd.status_until_day, storyDay, storyTime)
            : parseStatusUntilDay(upd.status_until_label, storyDay, storyTime);
        if (resolvedUntil !== null) cur.status_until_day = resolvedUntil;
        if (upd.status_until_label !== undefined) {
          cur.status_until_label = isPlaceholderText(upd.status_until_label)
            ? undefined
            : upd.status_until_label.trim();
        }
      }
    } else if (
      upd.status_until_day !== undefined ||
      upd.status_until_label !== undefined
    ) {
      if (upd.status_until_day !== undefined) {
        cur.status_until_day = resolveSafeDay(upd.status_until_day, storyDay, storyTime);
      } else if (upd.status_until_label !== undefined) {
        const parsed = parseStatusUntilDay(upd.status_until_label, storyDay, storyTime);
        if (parsed !== null) cur.status_until_day = parsed;
      }
      if (upd.status_until_label !== undefined) {
        cur.status_until_label = isPlaceholderText(upd.status_until_label)
          ? undefined
          : upd.status_until_label.trim();
      }
      touched = true;
    }
  }

  if (touched && (cur.identity || cur.outfit || cur.status || cur.resources)) {
    snap.protagonist = cur;
  } else if (touched && !cur.identity && !cur.outfit && !cur.status && !cur.resources) {
    snap.protagonist = undefined;
  }
}

function findItemLoose(items: KeyItemRecord[], name: string, aliases?: readonly string[]): number {
  const candidates = [name, ...(aliases ?? [])]
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (candidates.length === 0) return -1;
  return items.findIndex((it) => {
    const pool = [it.name, ...it.aliases].map((a) => a.trim().toLowerCase());
    return candidates.some((c) => pool.includes(c));
  });
}

function applyItemOps(snap: WorldSnapshot, ops: readonly KeyItemOpInput[], notes: string[]): void {
  if (!Array.isArray(snap.items)) snap.items = [];
  for (const op of ops) {
    const cleanName = op.name.trim();
    if (!cleanName || isPlaceholderText(cleanName)) continue;
    const idx = findItemLoose(snap.items, cleanName, op.aliases);
    if (op.op === 'remove' || op.quantity === 0) {
      if (idx >= 0) {
        const removed = snap.items.splice(idx, 1)[0];
        notes.push(op.quantity === 0 && op.op !== 'remove' ? `数量归零移除物品:${removed.name}` : `移除物品:${removed.name}`);
      }
      continue;
    }
    if (idx >= 0) {
      const cur = snap.items[idx];
      if (op.aliases?.length) {
        cur.aliases = cleanStringList([...cur.aliases, ...op.aliases], 6).filter((a) => a !== cur.name);
      }
      if (op.owner && !isPlaceholderText(op.owner)) cur.owner = op.owner.trim();
      if (op.location && !isPlaceholderText(op.location)) cur.location = op.location.trim();
      if (op.brief && !isPlaceholderText(op.brief)) cur.brief = op.brief.trim();
      if (op.detail && !isPlaceholderText(op.detail)) cur.detail = op.detail.trim();
      if (op.status !== undefined) {
        cur.status = isPlaceholderText(op.status) ? undefined : op.status.trim();
      }
      if (op.quantity !== undefined) cur.quantity = op.quantity;
    } else {
      snap.items.push({
        item_id: makeId('itm'),
        name: cleanName,
        aliases: cleanStringList(op.aliases, 6).filter((a) => a !== cleanName),
        owner: op.owner && !isPlaceholderText(op.owner) ? op.owner.trim() : '主角',
        location: op.location && !isPlaceholderText(op.location) ? op.location.trim() : '',
        brief: op.brief && !isPlaceholderText(op.brief) ? op.brief.trim() : '',
        ...(op.detail && !isPlaceholderText(op.detail) ? { detail: op.detail.trim() } : {}),
        ...(op.status && !isPlaceholderText(op.status) ? { status: op.status.trim() } : {}),
        ...(op.quantity !== undefined ? { quantity: op.quantity } : {}),
      });
    }
  }
}

function findClueLoose(clues: ClueRecord[], clueId: string | undefined, title: string): number {
  if (clueId?.trim()) {
    const byId = clues.findIndex((c) => c.clue_id === clueId.trim());
    if (byId >= 0) return byId;
  }
  const target = title.trim().toLowerCase();
  if (!target) return -1;
  return clues.findIndex((c) => c.title.trim().toLowerCase() === target);
}

function applyClueOps(
  snap: WorldSnapshot,
  ops: readonly ClueOpInput[],
  allowPublic: boolean,
  notes: string[],
): void {
  if (!Array.isArray(snap.clues)) snap.clues = [];
  for (const op of ops) {
    const cleanTitle = op.title.trim();
    const idx = findClueLoose(snap.clues, op.clue_id, cleanTitle);
    if (op.op === 'resolve') {
      if (idx >= 0) {
        const target = snap.clues[idx];
        // Stage 2 (allowPublic=false) 严禁越权删除玩家公开线索，保持物理隔离
        if (!allowPublic && target.visibility === 'public') {
          notes.push(`物理隔离拦截:幕后不可直接结案删除公开线索(${target.title})`);
          continue;
        }
        const closed = snap.clues.splice(idx, 1)[0];
        notes.push(`线索结案:${closed.title}${op.resolution ? `（${op.resolution.trim().slice(0, 24)}）` : ''}`);
      }
      continue;
    }
    if (!cleanTitle || isPlaceholderText(cleanTitle)) continue;
    if (idx >= 0) {
      const cur = snap.clues[idx];
      if (op.kind) cur.kind = op.kind;
      // Stage 2 (allowPublic=false) 严禁把 secret 线索提为 public 穿透物理隔离直通主 AI 蓝灯
      if (allowPublic && op.visibility === 'public') cur.visibility = 'public';
      else if (op.visibility === 'secret' && cur.visibility !== 'public') cur.visibility = 'secret';
      if (op.question && !isPlaceholderText(op.question)) cur.question = op.question.trim();
      if (op.related_names?.length) {
        cur.related_names = mergeStringList(cur.related_names, op.related_names, 8);
      }
      if (op.knowers && op.knowers.length > 0) {
        const mergedKnowers = mergeStringList(cur.knowers, op.knowers, 10);
        if (mergedKnowers.length > 0) {
          cur.knowers = mergedKnowers;
          // 已掌握真相者自动从误判/不知情名单移除，保持互斥
          const knowerSet = new Set(mergedKnowers);
          cur.misinformed = (cur.misinformed ?? []).filter((n) => !knowerSet.has(n));
        }
      }
      if (op.misinformed && op.misinformed.length > 0) {
        const knowerSet = new Set(cur.knowers ?? []);
        const nextMis = cleanStringList(op.misinformed, 10).filter((n) => !knowerSet.has(n));
        if (nextMis.length > 0) {
          cur.misinformed = mergeStringList(cur.misinformed, nextMis, 10);
        }
      }
      if (op.confirmed_facts?.length) {
        cur.confirmed_facts = mergeStringList(cur.confirmed_facts, op.confirmed_facts, 6);
      }
      if (op.next_step !== undefined) {
        cur.next_step = isPlaceholderText(op.next_step) ? undefined : op.next_step.trim();
      }
    } else {
      const question = op.question?.trim();
      if (!question || isPlaceholderText(question)) continue;
      const knowers = cleanStringList(op.knowers, 10);
      const knowerSet = new Set(knowers);
      const misinformed = cleanStringList(op.misinformed, 10).filter((n) => !knowerSet.has(n));
      snap.clues.push({
        clue_id: makeId('clu'),
        title: cleanTitle,
        kind: op.kind ?? 'clue',
        visibility: allowPublic ? (op.visibility ?? 'public') : 'secret',
        question,
        related_names: cleanStringList(op.related_names, 8),
        knowers,
        misinformed,
        confirmed_facts: cleanStringList(op.confirmed_facts, 6),
        ...(op.next_step && !isPlaceholderText(op.next_step) ? { next_step: op.next_step.trim() } : {}),
      });
    }
  }
}

function findSkillLoose(skills: ProtagonistSkill[], name: string, aliases?: readonly string[]): number {
  const candidates = [name, ...(aliases ?? [])]
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (candidates.length === 0) return -1;
  return skills.findIndex((s) => {
    const pool = [s.name, ...s.aliases].map((a) => a.trim().toLowerCase());
    return candidates.some((c) => pool.includes(c));
  });
}

function applySkillOps(snap: WorldSnapshot, ops: readonly ProtagonistSkillOpInput[], notes: string[]): void {
  if (!Array.isArray(snap.skills)) snap.skills = [];
  for (const op of ops) {
    const cleanName = op.name.trim();
    if (!cleanName || isPlaceholderText(cleanName)) continue;
    const idx = findSkillLoose(snap.skills, cleanName, op.aliases);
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
      if (op.kind && !isPlaceholderText(op.kind)) cur.kind = op.kind.trim();
      if (op.level && !isPlaceholderText(op.level)) cur.level = op.level.trim();
      if (op.brief && !isPlaceholderText(op.brief)) cur.brief = op.brief.trim();
      if (op.effect && !isPlaceholderText(op.effect)) cur.effect = op.effect.trim();
    } else {
      snap.skills.push({
        skill_id: makeId('skl'),
        name: cleanName,
        aliases: cleanStringList(op.aliases, 6).filter((a) => a !== cleanName),
        ...(op.kind && !isPlaceholderText(op.kind) ? { kind: op.kind.trim() } : {}),
        ...(op.level && !isPlaceholderText(op.level) ? { level: op.level.trim() } : {}),
        brief: op.brief && !isPlaceholderText(op.brief) ? op.brief.trim() : '',
        ...(op.effect && !isPlaceholderText(op.effect) ? { effect: op.effect.trim() } : {}),
      });
    }
  }
}

/** 同步快照中按实体名称引用的外键（物品归属、线索名单、组织首领/控制者、传闻渠道） */
function renameEntityNameRefs(snap: WorldSnapshot, oldNames: readonly string[], newName: string): void {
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
  // 生理状态优先保留已怀孕/哺乳或更新鲜的游玩数据
  if (src.physiology) {
    const srcHasProgress =
      src.physiology.conception_day != null ||
      src.physiology.lactation_month !== undefined ||
      src.physiology.last_intercourse_day != null;
    const dstHasProgress =
      dst.physiology != null &&
      (dst.physiology.conception_day != null ||
        dst.physiology.lactation_month !== undefined ||
        dst.physiology.last_intercourse_day != null);
    if (!dst.physiology || (srcHasProgress && !dstHasProgress) || (srcIsFresher && !dstHasProgress)) {
      dst.physiology = structuredClone(src.physiology);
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
  for (const k of [
    'location_detail',
    'doing',
    'mood_state',
    'next_intent',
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
  const dedupedRels: RelationEdge[] = [];
  for (const rel of snap.relations) {
    const fromId = swap(rel.from_id);
    const toId = swap(rel.to_id);
    if (fromId === toId) continue;
    const existing = dedupedRels.find((r) => r.from_id === fromId && r.to_id === toId);
    if (existing) {
      const relIsNewer = edgeFreshness(rel) > edgeFreshness(existing);
      if (rel.relation_type && (!existing.relation_type || relIsNewer)) {
        existing.relation_type = rel.relation_type;
      }
      if (rel.summary && (!existing.summary || relIsNewer)) {
        existing.summary = rel.summary;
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
  snap.relations = dedupedRels;
}

/** 统一「保密 → 公开（曝光/泄露/主动走向前台）」升格入口（SSOT） */
function promoteEntityToPublic(
  snap: WorldSnapshot,
  e: EntityRecord,
  opts: { floor: number; storyDay: number | null; source: 'stage1' | 'stage2'; revealNote?: string },
  notes: string[],
): boolean {
  if (e.visibility !== 'secret' || e.locked_fields.includes('visibility')) return false;
  const cleanNote =
    opts.revealNote && !isPlaceholderText(opts.revealNote)
      ? opts.revealNote.trim().slice(0, 40)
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
        rel.visibility = 'public';
      }
    }
  }
  notes.push(`曝光公开:${e.name}（${cleanNote}）`);
  return true;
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
      (r.core_fact.includes(cleanName) || r.mutated_text.includes(cleanName)) &&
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

export function applyStage1Output(
  base: WorldSnapshot,
  out: Stage1Output,
  ctx: ApplyContext,
): {
  snapshot: WorldSnapshot;
  memories: MemoryRecord[];
  playerRegionId: string | null;
  notes: string[];
  missedThreadIds: string[];
} {
  const snap = cloneSnapshot(base);
  // 每轮重置本轮变动标记，确保“本轮人物变动”严格只反映当前楼层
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
  if (out.weather?.trim() && !isPlaceholderText(out.weather)) {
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

  // 1. 解析/创建主角所在地区（拦截占位词，优先匹配最具体已有地区）
  let playerRegionId: string | null = null;
  if (out.player_location.trim() && !isPlaceholderText(out.player_location)) {
    const segs = out.player_location
      .split(/\s*[/｜|]\s*/)
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && !isPlaceholderText(s));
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
    } else if (region && !region.state.location_detail) {
      region.state.location_detail = out.player_location;
    }
    playerRegionId = region?.entity_id ?? null;
  }

  // 1.5 暂代名揭晓真名自动合并（含全图外键与按名引用迁移、不可变合并谱系、保护主角名与已故/锁定名）
  for (const ren of out.entity_renames ?? []) {
    const fromName = ren.from_name.trim();
    const toName = ren.to_name.trim();
    if (!fromName || !toName || fromName === toName || isPlaceholderText(toName)) continue;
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
      if (src.visibility !== 'secret' && dupTarget.visibility === 'secret') {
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
    if (!cleanName || isPlaceholderText(cleanName)) continue;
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
                !isPlaceholderText(a) &&
                !(kind === 'npc' && isPlayerRef(a, ctx.playerName)),
            ),
        ),
      ];
    // 按同类型查重：避免 Step 1 自动创建的同名 region（如「青云宗」）静默吞掉同名 faction
    const sameKindEntities = snap.entities.filter((e) => e.kind === ne.kind && e.status !== 'archived');
    const existingEnt = findEntity(sameKindEntities, cleanName);
    if (existingEnt) {
      // 若同轮 Step 1 player_location 先建了同名地区空壳（或已有缺省旧档），无损补全本条新档案字段
      if (existingEnt.kind === ne.kind) {
        if ((!existingEnt.identity_anchor || existingEnt.identity_anchor === existingEnt.name) && ne.identity_anchor && !isPlaceholderText(ne.identity_anchor)) {
          existingEnt.identity_anchor = ne.identity_anchor.trim();
        }
        if (ne.aliases?.length && !existingEnt.locked_fields.includes('aliases')) {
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
          'controller',
          'faction_goal',
          'doctrine',
          'leverage',
          'leader_name',
          'territory',
          'external_relations',
        ] as const) {
          const val = ne[k];
          if (!existingEnt[k] && val && !isPlaceholderText(val)) {
            existingEnt[k] = val.trim() as never;
          }
        }
        if (ne.gender && (!existingEnt.gender || existingEnt.gender === 'other')) {
          existingEnt.gender = ne.gender;
        }
        if (ne.kind === 'npc' && !existingEnt.birth_date) {
          const derived = deriveBirthDateFromAge(
            ne.age && !isPlaceholderText(ne.age) ? ne.age : existingEnt.age,
            ne.birth_date && !isPlaceholderText(ne.birth_date) ? ne.birth_date : undefined,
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
            ne.age && !isPlaceholderText(ne.age) ? ne.age : undefined,
            ne.birth_date && !isPlaceholderText(ne.birth_date) ? ne.birth_date : undefined,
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
      ...(ne.core_boundary && !isPlaceholderText(ne.core_boundary)
        ? { core_boundary: ne.core_boundary.trim() }
        : {}),
      ...(ne.visibility ? { visibility: ne.visibility } : {}),
      aliases: filterAliases(ne.aliases, cleanName, ne.kind),
      merged_from_ids: [],
      identity_anchor: ne.identity_anchor,
      ...(ne.appearance && !isPlaceholderText(ne.appearance) ? { appearance: ne.appearance.trim() } : {}),
      ...(ne.personality && !isPlaceholderText(ne.personality) ? { personality: ne.personality.trim() } : {}),
      ...(ne.background && !isPlaceholderText(ne.background) ? { background: ne.background.trim() } : {}),
      ...(ne.age && !isPlaceholderText(ne.age) ? { age: ne.age.trim() } : {}),
      speech_habit: ne.speech_habit && !isPlaceholderText(ne.speech_habit) ? ne.speech_habit.trim() : undefined,
      ...(derivedBirth ? { birth_date: derivedBirth } : {}),
      ...(ne.situation && !isPlaceholderText(ne.situation) ? { situation: ne.situation.trim() } : {}),
      ...(ne.controller && !isPlaceholderText(ne.controller) ? { controller: ne.controller.trim() } : {}),
      ...(ne.faction_goal && !isPlaceholderText(ne.faction_goal) ? { faction_goal: ne.faction_goal.trim() } : {}),
      ...(ne.doctrine && !isPlaceholderText(ne.doctrine) ? { doctrine: ne.doctrine.trim() } : {}),
      ...(ne.leverage && !isPlaceholderText(ne.leverage) ? { leverage: ne.leverage.trim() } : {}),
      ...(ne.leader_name && !isPlaceholderText(ne.leader_name) ? { leader_name: ne.leader_name.trim() } : {}),
      ...(ne.territory && !isPlaceholderText(ne.territory) ? { territory: ne.territory.trim() } : {}),
      ...(ne.external_relations && !isPlaceholderText(ne.external_relations)
        ? { external_relations: ne.external_relations.trim() }
        : {}),
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: ctx.floor,
      last_mentioned_day: ctx.storyDay,
      state: {
        location_region_id: ne.kind === 'region' ? null : playerRegionId,
        location_detail: ne.location_detail ?? out.player_location,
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
      controller: createdEntity.controller,
    });
    if (ne.kind === 'region' && ne.adjacent_names?.length) {
      pendingNewAdjacents.push({ reg: createdEntity, names: ne.adjacent_names });
    }
    notes.push(`建档:${ne.name}`);
  }
  // 延后二次连线：消除同轮 new_entities 中子地区/子组织排在父实体或统治组织之前导致的解析失败
  const allRegionsNow = snap.entities.filter((e) => e.kind === 'region' && e.status !== 'archived');
  const allFactionsNow = snap.entities.filter((e) => e.kind === 'faction' && e.status !== 'archived');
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
      if (parentEnt && parentEnt.entity_id !== ent.entity_id) {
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
      const ruler = findEntity(allFactionsNow, link.controller);
      if (ruler) ent.ruler_faction_id = ruler.entity_id;
    }
  }
  for (const item of pendingNewAdjacents) {
    linkRegionAdjacents(item.reg, item.names);
  }

  // 3. 在场/提及标记 + 自动唤醒休眠/待登场角色 + 保密实体正文曝光转公开（支持别名命中）
  const stage1RevealedIds = new Set<string>();
  for (const p of out.presence_map) {
    const e = findEntity(snap.entities, p.name);
    if (!e || e.status === 'deceased' || e.status === 'archived') continue;
    e.last_mentioned_floor = ctx.floor;
    e.last_mentioned_day = ctx.storyDay ?? e.last_mentioned_day;
    if (e.status === 'sleeping_auto') {
      e.status = 'active';
      notes.push(`唤醒:${e.name}`);
    } else if (e.status === 'unintroduced') {
      e.status = 'active';
      notes.push(`登场:${e.name}`);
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
    if (
      (p.mode === 'on_scene' || p.mode === 'remote') &&
      e.state.proactive_reach &&
      !e.locked_fields.includes('proactive_reach')
    ) {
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
      u.reveal_note &&
      !isPlaceholderText(u.reveal_note)
    ) {
      e.reveal_note = u.reveal_note.trim().slice(0, 40);
    }
    const changed: string[] = [];
    let coreChanged = false;
    const setField = <K extends keyof EntityRecord['state']>(
      key: K,
      val: EntityRecord['state'][K] | undefined,
    ) => {
      if (val === undefined || e.locked_fields.includes(key)) return;
      if (typeof val === 'string') {
        if (isPlaceholderText(val)) return;
        if (!isSubstantiveTextChange(e.state[key] as string | undefined, val)) return;
      } else if (e.state[key] === val) {
        return;
      }
      e.state[key] = val;
      changed.push(key);
      if (key === 'doing' || key === 'mood_state' || key === 'location_detail') {
        coreChanged = true;
      }
    };
    setField('doing', u.doing);
    setField('mood_state', u.mood_state);
    setField('next_intent', u.next_intent);
    setField('current_goal', u.current_goal);
    setField('inner_burden', u.inner_burden);
    setField('anomaly_trace', u.anomaly_trace);
    setField('resources', u.resources);
    setField('location_detail', u.location_detail);
    setField('attire_items', u.attire_items);
    setField('injury_stamina', u.injury_stamina);
    setField('afterglow_note', u.afterglow_note);
    if (coreChanged && u.afterglow_note === undefined && e.state.afterglow_note && !e.locked_fields.includes('afterglow_note')) {
      delete e.state.afterglow_note;
    }

    // 增量静态档案补全（核心外貌/性格/身世采用追加合并，绝不用单轮零碎细节抹除原设定；尊重 locked_fields）
    const setProfile = <K extends keyof EntityRecord>(
      key: K,
      val: EntityRecord[K] | undefined,
      mode: 'replace' | 'onlyWhenEmpty' | 'append' = 'replace',
    ) => {
      if (val === undefined || e.locked_fields.includes(key) || (mode === 'onlyWhenEmpty' && e[key])) return;
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!trimmed || isPlaceholderText(trimmed)) return;
        const prev = typeof e[key] === 'string' ? (e[key] as string).trim() : '';
        if (mode === 'append' && prev) {
          const prevNorm = normalizeCompareText(prev);
          const nextNorm = normalizeCompareText(trimmed);
          if (!nextNorm || prevNorm.includes(nextNorm)) return;
          const coversPrev = nextNorm.includes(prevNorm);
          const merged = coversPrev ? trimmed : `${prev.replace(/[。；;]+$/, '')}；${trimmed}`;
          if (merged === prev || (!coversPrev && merged.length > 320)) return;
          e[key] = merged as EntityRecord[K];
        } else {
          if (!isSubstantiveTextChange(prev, trimmed)) return;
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
          !isPlaceholderText(cleanAlias) &&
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
      setProfile('appearance', u.appearance, 'append');
      setProfile('personality', u.personality, 'append');
      setProfile('background', u.background, 'append');
      setProfile('speech_habit', u.speech_habit, 'onlyWhenEmpty');
      setProfile('core_boundary', u.core_boundary, 'onlyWhenEmpty');
      setProfile('attachment_style', u.attachment_style, 'onlyWhenEmpty');
      if (u.add_scar && appendEntityScar(e, u.add_scar)) {
        changed.push('scars');
      }
      const explicitBirth =
        u.birth_date && !isPlaceholderText(u.birth_date) ? u.birth_date.trim() : undefined;
      if ((explicitBirth || u.age) && !e.locked_fields.includes('birth_date')) {
        const ageForDerive =
          (u.age && !isPlaceholderText(u.age) ? u.age.trim() : undefined) ??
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
      setProfile('controller', u.controller);
      if (u.controller && !isPlaceholderText(u.controller) && !e.locked_fields.includes('controller')) {
        const ruler = findEntity(
          snap.entities.filter((x) => x.kind === 'faction' && x.status !== 'archived'),
          u.controller,
        );
        e.ruler_faction_id = ruler?.entity_id ?? null;
      }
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

    if (coreChanged) {
      e.state.core_stagnant_rounds = 0;
    }
    if (changed.length > 0) {
      e.state.changed_fields = [...new Set([...e.state.changed_fields, ...changed])];
    }
  }

  // 5. 新承诺（写入即冻结，仅拒绝已故角色；主角自己立约或模糊称呼绝不误删，并自动关联标题/正文提及的活跃对象）
  for (const p of out.new_promises) {
    const cleanOwnerName = p.owner_name.trim();
    let owner = cleanOwnerName && !isPlayerRef(cleanOwnerName, ctx.playerName) ? findEntity(snap.entities, cleanOwnerName) : undefined;
    if (!owner) {
      const promiseText = `${p.title} ${p.content}`;
      owner = snap.entities.find(
        (e) => e.kind === 'npc' && e.status === 'active' && [e.name, ...e.aliases].some((n) => n.trim().length >= 2 && promiseText.includes(n.trim())),
      );
    }
    if (owner?.status === 'deceased') { notes.push(`防诈尸拦截:已故角色不可立新约(${owner.name})`); continue; }
    const rawDue = p.due_day ?? (p.due_label ? parseStatusUntilDay(p.due_label, ctx.storyDay, ctx.storyTime) : null);
    snap.threads.push({
      thread_id: nextThreadId(snap.threads), kind: 'promise', owner_id: owner?.entity_id ?? null, counterparty_ids: ['PLAYER'],
      location_region_id: playerRegionId, title: p.title, content: p.content, frozen: true, visibility: 'public', status: 'active',
      due_day: resolveSafeDay(rawDue, ctx.storyDay, ctx.storyTime), due_label: p.due_label, last_progress_time: ctx.storyTime,
    });
  }
  for (const r of out.resolved_promise_ids) {
    const t = snap.threads.find((x) => x.thread_id === r.thread_id);
    if (!t || t.status === 'completed' || t.status === 'cancelled') continue;
    t.status = r.status;
    t.result = r.result;
    t.ended_day = ctx.storyDay;
    t.ended_floor = ctx.floor;
    t.last_progress_time = ctx.storyTime;
    if (t.visibility === 'public') {
      const summary = `[${r.status === 'completed' ? '履约' : '作废'}] ${t.title}：${r.result || t.content}`;
      memories.push({
        memory_id: makeId('mem'),
        chat_id: ctx.chatId,
        kind: 'episodic',
        owner_ids: t.owner_id ? [t.owner_id] : [],
        entity_ids: t.owner_id ? [t.owner_id, ...t.counterparty_ids] : [...t.counterparty_ids],
        focal_entity_ids: t.owner_id ? [t.owner_id] : [],
        concepts: ['约定结果', r.status === 'completed' ? '履约' : '作废'],
        open_hooks: [],
        location: out.player_location || undefined,
        propagation_path: [],
        summary,
        source_type: 'witnessed',
        source_detail: `第 ${ctx.floor} 楼约定结案`,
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

  // 6. 已故报告（仅限 NPC，防诈尸权威锚点：清空主动交汇、中止未了个人暗线/日程、落里程碑死亡记忆）
  for (const d of out.deceased_reports) {
    const e = findEntity(snap.entities, d.name);
    if (!e || e.kind !== 'npc' || e.status === 'deceased') continue;
    e.status = 'deceased';
    e.deceased_at = d.deceased_at || ctx.storyTime;
    e.deceased_reason = d.reason;
    e.state.proactive_reach = null;
    for (const th of snap.threads) {
      if (
        th.owner_id === e.entity_id &&
        th.kind !== 'promise' &&
        (th.status === 'active' || th.status === 'incubating' || th.status === 'converging')
      ) {
        th.status = 'cancelled';
        th.result = `因${e.name}已故中止`;
        th.ended_day = ctx.storyDay;
        th.last_progress_time = ctx.storyTime;
      }
    }
    const deathSummary = `${e.name}已确认离世（${e.deceased_at || '时间未明'}）：${e.deceased_reason || '死因未明'}`;
    memories.push({
      memory_id: makeId('mem'),
      chat_id: ctx.chatId,
      kind: 'episodic',
      owner_ids: [e.entity_id],
      entity_ids: [e.entity_id],
      focal_entity_ids: [e.entity_id],
      concepts: ['死亡', '离世'],
      open_hooks: [],
      location: out.player_location || undefined,
      propagation_path: [],
      summary: deathSummary,
      source_type: 'witnessed',
      source_detail: `第 ${ctx.floor} 楼确认死亡`,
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
    notes.push(`已故:${e.name}`);
  }

  // 7. 记忆与正面剧情纪要入库（来源校验 + 绝不硬截断 + 去重与旧事实失效标记）
  const incomingMemories: Array<{ record: MemoryRecord; supersedesHint?: string }> = [];

  // 7a. 正面剧情纪要（kind: 'chronicle'，含重要原话台词，绝不二次压缩或截断；支持主角引用）
  if (out.chronicle_entry?.summary.trim()) {
    const ch = out.chronicle_entry;
    const cleanSummary = ch.summary.trim();
    const focalIds = resolveEntityIdsStrict(snap.entities, ch.focal_names ?? [], ctx.playerName).ids;
    const entIds = resolveEntityIdsStrict(snap.entities, ch.entity_names ?? [], ctx.playerName).ids;
    const onSceneIds = out.presence_map
      .filter((p) => p.mode === 'on_scene')
      .map((p) => findEntity(snap.entities, p.name)?.entity_id)
      .filter((x): x is string => Boolean(x));
    incomingMemories.push({
      record: {
        memory_id: makeId('chr'),
        chat_id: ctx.chatId,
        kind: 'chronicle',
        // 只有本轮明确在场的人才是这段正面剧情的目击者。被谈论的焦点人物不自动获得知情权。
        owner_ids: [...new Set(onSceneIds)],
        entity_ids: [...new Set([...onSceneIds, ...focalIds, ...entIds])],
        focal_entity_ids: focalIds.length > 0 ? focalIds : onSceneIds.slice(0, 3),
        concepts: ch.concepts ?? [],
        open_hooks: ch.open_hooks ?? [],
        location: ch.location?.trim() || out.player_location || undefined,
        summary: cleanSummary,
        full_text: ch.detail?.trim() || undefined,
        key_dialogue: ch.key_dialogue?.trim() || undefined,
        propagation_path: [],
        source_type: 'witnessed',
        source_detail: `第 ${ctx.floor} 楼正面剧情纪要`,
        visibility: 'public',
        salience: ch.salience,
        pinned: false,
        locked: false,
        reveal_order: ctx.storyOrder,
        created_rev_id: ctx.revId,
        invalidated_rev_ids: [],
        content_hash: hashText(`${cleanSummary}|${ch.detail ?? ''}|${ch.key_dialogue ?? ''}`),
        story_time: ctx.storyTime,
        story_day: ctx.storyDay,
        created_at: Date.now(),
      },
    });
  }

  for (const m of out.memory_events) {
    const cleanSummary = m.summary.trim();
    if (!cleanSummary) continue;
    if ((m.source_type === 'witnessed' || m.source_type === 'told') && !m.source_detail.trim()) {
      notes.push(`丢弃无来源记忆:${cleanSummary.slice(0, 16)}`);
      continue;
    }
    const ownerRes = resolveEntityIdsStrict(snap.entities, m.owner_names, ctx.playerName);
    // PLAYER 是真实的知情主体。保留这个标记，避免“主角独知”被空数组误判成公开事实。
    const ownerIds = ownerRes.ids;
    // 若模型显式指定了知情人物但全为未建档幽灵名，拦截并不再静默降格成无归属全局公开事实
    if (m.owner_names.length > 0 && ownerRes.ids.length === 0) {
      notes.push(`幽灵实体拦截记忆归属:${ownerRes.ghosts.join('、') || m.owner_names.join('、')}`);
      continue;
    }
    const entityIds = resolveEntityIdsStrict(snap.entities, m.entity_names, ctx.playerName).ids;
    const focalIds = resolveEntityIdsStrict(snap.entities, m.focal_names ?? [], ctx.playerName).ids;
    incomingMemories.push({
      supersedesHint: m.supersedes_hint,
      record: {
        memory_id: makeId('mem'),
        chat_id: ctx.chatId,
        kind: m.source_type === 'rumor' ? 'rumor' : 'episodic',
        owner_ids: ownerIds,
        entity_ids: [...new Set([...ownerIds, ...entityIds, ...focalIds])],
        focal_entity_ids: focalIds.length > 0 ? focalIds : ownerIds.slice(0, 2),
        concepts: m.concepts ?? [],
        open_hooks: m.open_hooks ?? [],
        location: out.player_location || undefined,
        summary: cleanSummary,
        propagation_path: [],
        source_type: m.source_type,
        source_detail: m.source_detail,
        visibility: 'public',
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
  );
  memories.push(...reconciled1.toUpsert);
  notes.push(...reconciled1.notes);

  // 7b. 正面知情传播链结算（排除本轮刚标失效的旧记忆，绝不复活旧事实）
  if ((out.knowledge_propagations?.length ?? 0) > 0) {
    const invalidatedNow1 = new Set(
      reconciled1.toUpsert
        .filter((x) => (x.invalidated_rev_ids ?? []).includes(ctx.revId))
        .map((x) => x.memory_id),
    );
    const prop1 = applyKnowledgePropagations(
      ctx.existingMemories ?? [],
      memories,
      snap.entities,
      out.knowledge_propagations,
      { ...ctx, invalidatedInRoundIds: invalidatedNow1 },
    );
    const byId = new Map(memories.map((x) => [x.memory_id, x]));
    for (const rec of prop1.mutatedOrAdded) byId.set(rec.memory_id, rec);
    memories.splice(0, memories.length, ...byId.values());
    notes.push(...prop1.notes);
  }

  // 8. 世界涟漪 → 传闻种子（仅保留真实已建档实体 ID，拦截未建档幽灵实体名）
  for (const w of out.world_ripples) {
    const channelIds = [
      ...new Set(
        w.channels
          .map((n) => findEntity(snap.entities, n)?.entity_id)
          .filter((x): x is string => Boolean(x)),
      ),
    ];
    snap.rumors.push({
      rumor_id: makeId('rum'),
      status: channelIds.length === 0 ? 'ripe' : 'latent',
      core_fact: `${w.title}：${w.content}`,
      mutated_text: w.mutated_text || `${w.title}：${w.content}`,
      channels: channelIds.length > 0 ? channelIds : playerRegionId ? [playerRegionId] : [],
      earliest_reveal_day: (ctx.storyDay ?? 0) + (channelIds.length > 0 ? 1 : 0),
      ttl_days: 7,
      visibility: w.visibility,
      origin_region_id: playerRegionId,
      created_day: ctx.storyDay,
      spread_scope: 'regional',
    });
  }

  // 9. 立场、自主情感线晋升、恋爱与生理纯函数结算（即使本轮事件数组为空，也照常执行时间衰减与印记过期清理）
  const milestoneDrafts: Array<{ entityId: string; entityName: string; summary: string; pin?: boolean }> = [];
  const promotedBaseAffection = new Map<string, { baseAff: number; reason: string }>();
  const relCtx = {
    revId: ctx.revId,
    floor: ctx.floor,
    storyTime: ctx.storyTime,
    storyDay: ctx.storyDay,
    playerName: ctx.playerName,
    playerPersona: ctx.playerPersona,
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
  notes.push(...processAutonomousInteractions(snap.relations, snap.entities, out.presence_map, relCtx));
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
      visibility: 'public',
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

  // 9.5 剧情续接点、主角动态状态、重要物品、未解线索与信息差、（可选）主角技能
  if (out.continuation_points !== undefined) {
    snap.continuation_points = cleanStringList(out.continuation_points, 4);
  }
  applyProtagonistState(snap, out.protagonist_update, ctx.storyDay, ctx.storyTime);
  if ((out.item_ops?.length ?? 0) > 0) {
    applyItemOps(snap, out.item_ops, notes);
  }
  if ((out.clue_ops?.length ?? 0) > 0) {
    applyClueOps(snap, out.clue_ops, true, notes);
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
  );
  snap.threads = swept.threads;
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

// ── Stage 2 DiffApplier（白名单 + 冻结 + 锁定 + 防诈尸） ──────
export function applyWorldDelta(
  base: WorldSnapshot,
  delta: WorldDelta,
  ctx: ApplyContext & {
    allowedOffscreenIds?: Set<string>;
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
} {
  const snap = cloneSnapshot(base);
  const rhythmSteps = Math.max(0, Math.round(ctx.rhythmSteps ?? 1));
  const memories: MemoryRecord[] = [];
  const notes: string[] = [];
  const revealedEdges: DisclosureEdge[] = [];

  // 1. 实体状态更新（防诈尸 / 锁定保护 / 可选白名单 / 实质文本变化判据 / 暗线防意外清空）
  const updatedEntityIds = new Set<string>();
  const reachTouchedEntityIds = new Set<string>();
  let hadMajorWorldChange = false;
  const stage2RevealedEntities: Array<{ entity: EntityRecord; note: string }> = [];
  const stage2RevealedThreads: Array<{ title: string; detail: string; originRegionId: string | null }> = [];
  const activeRegions = snap.entities.filter((x) => x.kind === 'region' && x.status !== 'archived');
  for (const u of delta.entity_updates) {
    const e = findEntity(snap.entities, u.entity_id) ?? findEntity(snap.entities, u.name);
    if (!e) continue;
    if (e.status === 'deceased' || e.status === 'unintroduced') {
      notes.push(`${e.status === 'deceased' ? '防诈尸' : '待登场隔离'}拦截:${e.name}`);
      continue;
    }
    if (e.kind === 'faction' && ctx.factionTurnEnabled === false) {
      notes.push(`势力博弈关闭拦截:${e.name}`);
      continue;
    }
    if (
      ctx.allowedOffscreenIds &&
      e.kind === 'npc' &&
      !ctx.allowedOffscreenIds.has(e.entity_id)
    ) {
      notes.push(`越界名单拦截:${e.name}`);
      continue;
    }

    updatedEntityIds.add(e.entity_id);
    const changed: string[] = [];
    let coreChanged = false;
    const setState = <K extends keyof EntityRecord['state']>(
      key: K,
      val: EntityRecord['state'][K] | undefined,
    ) => {
      if (val === undefined || e.locked_fields.includes(key)) return;
      if (typeof val === 'string') {
        if (isPlaceholderText(val)) return;
        // 暗线账本清空保护：旧账无收尾词时忽略空串，防模型漏填误抹多年暗线
        if (
          key === 'secret_scheme' &&
          !val.trim() &&
          e.state.secret_scheme?.trim() &&
          !/(已完成|已收尾|已作废|已放弃|败露|结束)/.test(e.state.secret_scheme)
        ) {
          return;
        }
        if (!isSubstantiveTextChange(e.state[key] as string | undefined, val)) return;
      } else if (JSON.stringify(e.state[key]) === JSON.stringify(val)) {
        return;
      }
      e.state[key] = val;
      changed.push(key);
      if (key === 'doing' || key === 'mood_state' || key === 'location_detail') {
        coreChanged = true;
      }
    };
    setState('doing', u.doing);
    setState('mood_state', u.mood_state);
    setState('next_intent', u.next_intent);
    setState('current_goal', u.current_goal);
    setState('inner_burden', u.inner_burden);
    setState('secret_scheme', u.secret_scheme);
    setState('anomaly_trace', u.anomaly_trace);
    setState('resources', u.resources);
    setState('location_detail', u.location_detail);
    if (u.location_region_id !== undefined) {
      if (u.location_region_id === null) {
        setState('location_region_id', null);
      } else {
        const resolvedReg = findEntity(activeRegions, u.location_region_id);
        if (resolvedReg) setState('location_region_id', resolvedReg.entity_id);
      }
    }
    setState('afterglow_note', u.afterglow_note);
    if (coreChanged && u.afterglow_note === undefined && e.state.afterglow_note && !e.locked_fields.includes('afterglow_note')) {
      delete e.state.afterglow_note;
    }

    const isTier2Npc = Boolean(
      ctx.focusNpcIds && e.kind === 'npc' && !ctx.focusNpcIds.has(e.entity_id),
    );
    if (u.proactive_reach === null) {
      setState('proactive_reach', null);
      reachTouchedEntityIds.add(e.entity_id);
    } else if (u.proactive_reach && u.proactive_reach.message.trim() && !isTier2Npc) {
      const prev = e.state.proactive_reach;
      const unanswered = prev ? prev.unanswered_rounds + 1 : 0;
      setState('proactive_reach', {
        medium: u.proactive_reach.medium,
        message: u.proactive_reach.message.trim(),
        stage: unanswered >= 2 ? 'escalated' : 'delivered',
        unanswered_rounds: unanswered,
      });
      reachTouchedEntityIds.add(e.entity_id);
    }

    const setTop = <K extends keyof EntityRecord>(key: K, val: EntityRecord[K] | undefined) => {
      if (val === undefined || e.locked_fields.includes(key)) return;
      if (typeof val === 'string') {
        if (isPlaceholderText(val)) return;
        if (!isSubstantiveTextChange(e[key] as string | undefined, val)) return;
      } else if (e[key] === val) {
        return;
      }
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
      setTop('doctrine', u.doctrine);
      setTop('leverage', u.leverage);
      setTop('faction_goal', u.faction_goal);
      setTop('territory', u.territory);
      setTop('leader_name', u.leader_name);
      setTop('external_relations', u.external_relations);
    } else if (e.kind === 'region') {
      setTop('situation', u.situation);
      setTop('controller', u.controller);
      if (u.controller && !isPlaceholderText(u.controller) && !e.locked_fields.includes('controller')) {
        const ruler = findEntity(
          snap.entities.filter((x) => x.kind === 'faction' && x.status !== 'archived'),
          u.controller,
        );
        e.ruler_faction_id = ruler?.entity_id ?? null;
      }
      setTop('external_relations', u.external_relations);
    }

    if (coreChanged) {
      e.state.core_stagnant_rounds = 0;
    } else if (rhythmSteps > 0 && !isTier2Npc && !e.locked_fields.includes('doing')) {
      e.state.core_stagnant_rounds += rhythmSteps;
    }
    if (changed.length > 0) {
      e.state.changed_fields = [...new Set([...e.state.changed_fields, ...changed])];
    }
  }

  // 仅对 Tier 1 焦点（未传 focusNpcIds 时为全部幕后白名单）活跃 NPC 递增停滞与未回应来信步数，Tier 2 外围角色走静默低频节奏
  const rhythmTargetIds = ctx.focusNpcIds ?? ctx.allowedOffscreenIds;
  if (rhythmTargetIds && rhythmSteps > 0) {
    for (const e of snap.entities) {
      if (e.kind !== 'npc' || e.status !== 'active' || !rhythmTargetIds.has(e.entity_id)) {
        continue;
      }
      if (!updatedEntityIds.has(e.entity_id) && !e.locked_fields.includes('doing')) {
        e.state.core_stagnant_rounds += rhythmSteps;
      }
      if (
        e.state.proactive_reach &&
        !reachTouchedEntityIds.has(e.entity_id) &&
        !e.locked_fields.includes('proactive_reach')
      ) {
        const nextUnanswered = (e.state.proactive_reach.unanswered_rounds ?? 0) + rhythmSteps;
        e.state.proactive_reach = {
          ...e.state.proactive_reach,
          unanswered_rounds: nextUnanswered,
          stage: nextUnanswered >= 2 ? 'escalated' : 'delivered',
        };
      }
    }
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
    if (ctx.allowedOffscreenIds && e.kind === 'npc' && !ctx.allowedOffscreenIds.has(e.entity_id)) {
      notes.push(`幕后白名单拦截心声:${e.name}`);
      continue;
    }
    if (ctx.focusNpcIds && e.kind === 'npc' && !ctx.focusNpcIds.has(e.entity_id)) {
      notes.push(`LOD外围拦截心声:${e.name}`);
      continue;
    }
    const text = v.text.trim();
    if (text && !isPlaceholderText(text)) e.state.last_voice_snippet = text;
  }

  // 3. 推进表四合一操作（严格保护冻结 promise + 终态不可复改 + 防诈尸/待登场 + 封杀幽灵实体引用 + 禁止幕后凭空捏造玩家承诺）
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
        if (owner.kind === 'faction' && ctx.factionTurnEnabled === false) {
          notes.push(`势力博弈关闭拦截:不可为组织新建暗线(${owner.name})`);
          continue;
        }
        if (
          ctx.allowedOffscreenIds &&
          owner.kind === 'npc' &&
          !ctx.allowedOffscreenIds.has(owner.entity_id)
        ) {
          notes.push(`幕后白名单拦截:不可为在场/静默角色新建暗线(${owner.name})`);
          continue;
        }
        resolvedOwnerId = owner.entity_id;
        ownerRegionId = owner.kind === 'region' ? owner.entity_id : owner.state.location_region_id;
      }
      const normTitle = (s: string) => s.trim().replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
      const normNewTitle = normTitle(op.title);
      const dupExisting = normNewTitle.length >= 2 && snap.threads.find((t) => normTitle(t.title) === normNewTitle && (t.owner_id === resolvedOwnerId || !t.owner_id || !resolvedOwnerId));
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
        due_day: resolveSafeDay(
          op.due_day ?? (op.due_label ? parseStatusUntilDay(op.due_label, ctx.storyDay, ctx.storyTime) : null),
          ctx.storyDay,
          ctx.storyTime,
        ),
        due_label: op.due_label,
        missed_outcome: op.missed_outcome,
        risk_level: op.risk_level,
        ...(op.external_sign ? { external_sign: op.external_sign } : {}),
        ...(op.clock_steps ? { clock_steps: op.clock_steps, clock_progress: Math.max(0, Math.min(op.clock_steps, op.clock_delta ?? 0)) } : {}),
        last_progress_time: ctx.storyTime,
      });
      if (kind === 'world_plot') hadMajorWorldChange = true;
    } else if (op.thread_id) {
      const t = snap.threads.find((x) => x.thread_id === op.thread_id);
      if (!t) continue;
      if (TERMINAL_THREAD_STATUSES.has(t.status)) {
        notes.push(`终态线程拦截:${t.thread_id}(已${t.status}不可重复${op.op})`);
        continue;
      }
      // 校验线程归属方的隔离与模块门禁（已故/待登场/关闭势力博弈/在场 NPC 个人暗线均拦截）
      if (t.owner_id) {
        const ownerEnt = snap.entities.find((x) => x.entity_id === t.owner_id);
        if (ownerEnt) {
          if (ownerEnt.status === 'deceased' || ownerEnt.status === 'unintroduced') {
            notes.push(`隔离拦截:已故或待登场归属线程不可操作(${t.thread_id})`);
            continue;
          }
          if (ownerEnt.kind === 'faction' && ctx.factionTurnEnabled === false) {
            notes.push(`势力博弈关闭拦截:不可操作组织线程(${t.thread_id})`);
            continue;
          }
          if (
            ctx.allowedOffscreenIds &&
            ownerEnt.kind === 'npc' &&
            t.kind === 'personal_plot' &&
            !ctx.allowedOffscreenIds.has(ownerEnt.entity_id)
          ) {
            notes.push(`幕后白名单拦截:不可操作在场/静默角色个人暗线(${t.thread_id})`);
            continue;
          }
        }
      }
      if (op.op === 'update') {
        if (t.frozen) {
          notes.push(`冻结拦截:${t.thread_id}`);
          continue;
        }
        if (op.title !== undefined && op.title.trim()) t.title = op.title.trim();
        if (op.content !== undefined) t.content = op.content;
        if (op.catalyst !== undefined) t.catalyst = op.catalyst;
        if (op.due_day !== undefined && op.due_day !== null) {
          t.due_day = resolveSafeDay(op.due_day, ctx.storyDay, ctx.storyTime);
        } else if (op.due_label !== undefined) {
          const parsedDue = parseStatusUntilDay(op.due_label, ctx.storyDay, ctx.storyTime);
          if (parsedDue !== null) t.due_day = parsedDue;
        }
        if (op.due_label !== undefined) t.due_label = op.due_label;
        if (op.missed_outcome !== undefined) t.missed_outcome = op.missed_outcome;
        if (op.risk_level !== undefined) t.risk_level = op.risk_level;
        // 世界线/日程允许直接转公开；个人暗线(personal_plot)仅当本轮提供了实质曝光内容/外在征兆时才允许走漏败露转公开
        if (op.visibility === 'public' && t.visibility === 'secret') {
          const hasExposureContext = Boolean(
            (op.content && op.content.trim()) ||
              (op.external_sign && op.external_sign.trim()) ||
              (op.result && op.result.trim()),
          );
          if (t.kind !== 'personal_plot' || hasExposureContext) {
            t.visibility = 'public';
            hadMajorWorldChange = true;
            notes.push(`暗线曝光:${t.title}`);
            stage2RevealedThreads.push({
              title: t.title,
              detail: (op.external_sign || op.content || t.content || t.title).trim(),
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
        if (op.clock_steps !== undefined) {
          t.clock_steps = op.clock_steps;
          t.clock_progress = Math.min(t.clock_progress ?? 0, op.clock_steps);
        }
        if (typeof op.clock_delta === 'number' && op.clock_delta !== 0) {
          const steps = t.clock_steps ?? 6;
          t.clock_steps = steps;
          t.clock_progress = Math.max(0, Math.min(steps, (t.clock_progress ?? 0) + op.clock_delta));
          if (t.clock_progress >= steps) {
            t.status = 'converging';
            hadMajorWorldChange = true;
            notes.push(`时钟满格:${t.title}(${t.clock_progress}/${steps})`);
          } else if (t.status === 'converging') {
            t.status = 'active';
            notes.push(`时钟回退:${t.title}(${t.clock_progress}/${steps})`);
          }
        }
        t.last_progress_time = ctx.storyTime;
      } else if (op.op === 'complete') {
        if (t.frozen) {
          notes.push(`冻结承诺禁止幕后越权完结:${t.thread_id}`);
          continue;
        }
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
            source_detail: `公开线索 ${t.thread_id} 结算`,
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
        if (t.frozen) {
          notes.push(`冻结承诺禁止幕后越权取消:${t.thread_id}`);
          continue;
        }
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
  const npcsForMetricGuard = snap.entities.filter((e) => e.kind === 'npc' && e.status !== 'archived');
  const activeFactions = snap.entities.filter((x) => x.kind === 'faction' && x.status !== 'archived');
  for (const op of delta.metric_ops) {
    const idx = snap.metrics.findIndex(
      (m) => (op.metric_id && m.metric_id === op.metric_id) || m.name === op.name,
    );
    if (idx < 0) {
      const cleanName = op.name.trim();
      if (!cleanName) continue;
      // 拦截新建个人级刻度（如「某人的房租/热度」），引导放进 personal_plot
      const isPersonal = npcsForMetricGuard.some((n) =>
        [n.name, ...n.aliases]
          .filter((x) => x.trim().length >= 2)
          .some((x) => cleanName.startsWith(`${x.trim()}的`) || cleanName.startsWith(`${x.trim()}·`)),
      );
      if (isPersonal) {
        notes.push(`个人刻度拦截:${cleanName}`);
        continue;
      }
    }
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
    const { metric: updated, burstResolved } = applyMetricChange(
      idx >= 0 ? snap.metrics[idx] : undefined,
      { ...op, region_id: resolvedRegId, faction_id: resolvedFacId },
      ctx.storyDay,
    );
    if (burstResolved) {
      hadMajorWorldChange = true;
      notes.push(`危机爆发泄压:${updated.name}(→${updated.value})`);
    }
    if (idx >= 0) snap.metrics[idx] = updated;
    else snap.metrics.push(updated);
  }

  // 5. 传闻操作（仅允许真实活跃实体参与渠道与发源地，严禁待登场/已故实体混入）
  const liveEntitiesForStage2 = snap.entities.filter(
    (x) => x.status !== 'deceased' && x.status !== 'archived' && x.status !== 'unintroduced',
  );
  const regionIdSet = new Set(activeRegions.map((r) => r.entity_id));
  for (const op of delta.rumor_ops) {
    if (op.op === 'add' && op.core_fact) {
      const originEnt = op.origin_region_id
        ? findEntity(activeRegions, op.origin_region_id)
        : undefined;
      const channelIds = [
        ...new Set(
          (op.channels ?? [])
            .map((c) => findEntity(liveEntitiesForStage2, c)?.entity_id)
            .filter((x): x is string => Boolean(x)),
        ),
      ];
      const fallbackRegionId = channelIds.find((c) => regionIdSet.has(c)) ?? null;
      const safeReveal =
        resolveSafeDay(op.earliest_reveal_day, ctx.storyDay, ctx.storyTime) ??
        (ctx.storyDay !== null ? ctx.storyDay + 1 : 0);
      snap.rumors.push({
        rumor_id: makeId('rum'),
        status: 'latent',
        core_fact: op.core_fact,
        mutated_text: op.mutated_text ?? op.core_fact,
        channels: channelIds,
        earliest_reveal_day: safeReveal,
        ttl_days: op.ttl_days ?? 7,
        visibility: op.visibility ?? 'public',
        origin_region_id: originEnt?.entity_id ?? fallbackRegionId,
        created_day: ctx.storyDay,
        spread_scope: op.spread_scope ?? 'regional',
        ...(op.external_sign ? { external_sign: op.external_sign } : {}),
      });
      if ((op.visibility ?? 'public') === 'public') hadMajorWorldChange = true;
    } else if (op.rumor_id) {
      const r = snap.rumors.find((x) => x.rumor_id === op.rumor_id);
      if (!r) continue;
      if (op.op === 'mutate' && op.mutated_text) r.mutated_text = op.mutated_text;
      if (op.op === 'adopt') r.status = 'adopted';
      if (op.external_sign !== undefined) r.external_sign = op.external_sign;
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
    const subj = findEntity(liveEntitiesForStage2, op.subject_id);
    const obj = findEntity(liveEntitiesForStage2, op.object_id);
    if (!subj || !obj || subj.entity_id === obj.entity_id) {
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
    if (edge.reveal_order <= ctx.storyOrder) revealedEdges.push(edge);
  }

  // 7. 记忆追加（来源校验 + 封杀幽灵/已故/待登场 + 默认保密防剧透 + 去重与失效标记）与反思信念结晶
  const incoming2: Array<{ record: MemoryRecord; supersedesHint?: string }> = [];
  const activeStage2Entities = snap.entities.filter(
    (x) => x.status !== 'deceased' && x.status !== 'archived' && x.status !== 'unintroduced',
  );
  for (const m of delta.memory_appends) {
    const cleanSummary = m.summary.trim();
    if (!cleanSummary) continue;
    if ((m.source_type === 'witnessed' || m.source_type === 'told') && !m.source_detail.trim()) {
      notes.push(`丢弃无来源幕后记忆:${cleanSummary.slice(0, 16)}`);
      continue;
    }
    const ownerRes = resolveEntityIdsStrict(activeStage2Entities, m.owner_ids, ctx.playerName);
    const filteredOwners = ownerRes.ids.filter((id) => {
      if (id === 'PLAYER') return false;
      if (ctx.allowedOffscreenIds) {
        const ent = snap.entities.find((x) => x.entity_id === id);
        if (ent?.kind === 'npc' && !ctx.allowedOffscreenIds.has(id)) return false;
      }
      return true;
    });
    const entRes = resolveEntityIdsStrict(activeStage2Entities, m.entity_ids, ctx.playerName);
    const focalRes = resolveEntityIdsStrict(activeStage2Entities, m.focal_entity_ids ?? [], ctx.playerName);
    if (m.owner_ids.length > 0 && filteredOwners.length === 0) {
      notes.push(
        `幕后记忆归属拦截:${ownerRes.ghosts.join('、') || m.owner_ids.join('、')}`,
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
      supersedesHint: m.supersedes_hint,
      record: {
        memory_id: makeId('mem'),
        chat_id: ctx.chatId,
        kind: m.source_type === 'rumor' ? 'rumor' : 'episodic',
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
        // 幕后推演追加的记忆默认 secret（防止暗线记忆直接回流给主 AI 剧透），显式 public 传闻/事件除外
        visibility: m.visibility ?? (m.source_type === 'rumor' ? 'public' : 'secret'),
        is_fallible: m.is_fallible,
        salience: m.salience,
        pinned: false,
        locked: false,
        reveal_order: ctx.storyOrder,
        created_rev_id: ctx.revId,
        invalidated_rev_ids: [],
        content_hash: hashText(`${cleanSummary}${m.full_text ?? ''}`),
        story_time: ctx.storyTime,
        story_day: ctx.storyDay,
        created_at: Date.now(),
      },
    });
  }

  for (const ref of delta.reflections) {
    const e = findEntity(snap.entities, ref.entity_id);
    const insight = ref.insight.trim();
    if (!e || e.status === 'deceased' || e.status === 'unintroduced' || !insight) continue;
    if (ctx.allowedOffscreenIds && e.kind === 'npc' && !ctx.allowedOffscreenIds.has(e.entity_id)) {
      notes.push(`幕后白名单拦截反思:${e.name}`);
      continue;
    }
    if (ctx.focusNpcIds && e.kind === 'npc' && !ctx.focusNpcIds.has(e.entity_id)) {
      notes.push(`LOD外围拦截反思:${e.name}`);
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
  );
  memories.push(...reconciled2.toUpsert);
  notes.push(...reconciled2.notes);

  // 9. 幕后非对称关系网变动与知情传播链（启用跨地传信依据闸，幕后变动不刷新玩家互动日）
  const priorRelationsSnapshot = base.relations;
  if ((delta.social_relation_ops?.length ?? 0) > 0) {
    notes.push(
      ...applySocialRelationOps(snap.relations, snap.entities, delta.social_relation_ops, {
        revId: ctx.revId,
        floor: ctx.floor,
        storyTime: ctx.storyTime,
        storyDay: ctx.storyDay,
        playerName: ctx.playerName,
        isOffscreen: true,
        allowedOffscreenIds: ctx.allowedOffscreenIds,
        factionTurnEnabled: ctx.factionTurnEnabled,
      }),
    );
  }
  if ((delta.knowledge_propagations?.length ?? 0) > 0) {
    const invalidatedNow2 = new Set(
      reconciled2.toUpsert
        .filter((x) => (x.invalidated_rev_ids ?? []).includes(ctx.revId))
        .map((x) => x.memory_id),
    );
    const prop2 = applyKnowledgePropagations(
      ctx.existingMemories ?? [],
      memories,
      snap.entities,
      delta.knowledge_propagations,
      {
        ...ctx,
        priorRelations: priorRelationsSnapshot,
        enforceRemoteRelationGate: true,
        invalidatedInRoundIds: invalidatedNow2,
      },
    );
    const byId = new Map(memories.map((x) => [x.memory_id, x]));
    for (const rec of prop2.mutatedOrAdded) byId.set(rec.memory_id, rec);
    memories.splice(0, memories.length, ...byId.values());
    notes.push(...prop2.notes);
  }

  // 9.5 幕后忽视度推进与自主情感态结算（严格积累护栏，长期失联主动告别落永久里程碑记忆）
  const stage2Milestones: Array<{ entityId: string; entityName: string; summary: string; pin?: boolean }> = [];
  const autonomousTargetIds = ctx.focusNpcIds ?? ctx.allowedOffscreenIds;
  if (autonomousTargetIds) {
    notes.push(
      ...applyAutonomousStage2RelationOps(
        snap.relations,
        snap.entities,
        delta.autonomous_relation_ops ?? [],
        autonomousTargetIds,
        {
          revId: ctx.revId,
          floor: ctx.floor,
          storyTime: ctx.storyTime,
          storyDay: ctx.storyDay,
          playerName: ctx.playerName,
          playerPersona: ctx.playerPersona,
          stanceEnabled: ctx.stanceEnabled,
          isOffscreen: true,
          rhythmSteps,
          milestoneDrafts: stage2Milestones,
        },
      ),
    );
  }
  for (const draft of stage2Milestones) {
    memories.push({
      memory_id: makeId('mem'),
      chat_id: ctx.chatId,
      kind: draft.pin ? 'pinned' : 'episodic',
      owner_ids: [draft.entityId],
      entity_ids: [draft.entityId, 'PLAYER'],
      focal_entity_ids: [draft.entityId],
      concepts: ['关系里程碑', '主动离开'],
      open_hooks: [],
      propagation_path: [],
      summary: draft.summary,
      source_type: 'system',
      source_detail: `第 ${ctx.floor} 楼幕后自主关系决策`,
      visibility: 'public',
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
    applyClueOps(snap, delta.clue_ops, false, notes);
  }

  if (delta.focal_highlights.length > 0) {
    snap.last_round_highlights = delta.focal_highlights.slice(0, 3);
  }
  if (delta.faction_turn_ran && ctx.factionTurnEnabled !== false) {
    snap.last_faction_turn_day = ctx.storyDay ?? 0;
  }
  if (hadMajorWorldChange && ctx.storyDay !== null) {
    snap.last_major_change_day = ctx.storyDay;
  }

  return { snapshot: snap, memories, notes, revealedEdges };
}
