import {
  makeId,
  type EntityRecord,
  type RelationEdge,
  type RomanceEventInput,
  type RomanceTemperament,
  type SocialRelationOpInput,
  type StanceEventInput,
} from '@/storage/schema';

// ── 立场单轴（非恋爱 NPC 对主角的距离） ────────────────────
const STANCE_STAGES = [
  { name: '对立', min: 0 },
  { name: '提防', min: 17 },
  { name: '路人', min: 34 },
  { name: '相熟', min: 51 },
  { name: '交好', min: 68 },
  { name: '亲近', min: 84 },
] as const;

const STANCE_STRENGTH: Record<string, number> = { 微: 2, 小: 4, 中: 6, 大: 9 };
const STANCE_SINGLE_ROUND_CAP = 10;
const STANCE_DAILY_CAP = 16;
const STANCE_DECAY_START_DAYS = 15;
const STANCE_DECAY_FLOOR = 34; // 「路人」下界，负端只能由事件驱动
const HYSTERESIS = 2;

const clamp100 = (n: number): number => Math.max(0, Math.min(100, Math.round(n * 10) / 10));

function stageForValue(
  value: number,
  table: ReadonlyArray<{ name: string; min: number }>,
): string {
  for (let i = table.length - 1; i >= 0; i--) {
    if (value >= table[i].min) return table[i].name;
  }
  return table[0].name;
}

function stageWithHysteresis(
  value: number,
  currentLabel: string | undefined,
  table: ReadonlyArray<{ name: string; min: number }>,
  asymmetricDropOnly: boolean,
): string {
  const v = clamp100(value);
  const idx = table.findIndex((s) => s.name === currentLabel);
  if (idx < 0) return stageForValue(v, table);
  const min = table[idx].min;
  const max = idx + 1 < table.length ? table[idx + 1].min - 0.1 : 100;
  const upperBound = asymmetricDropOnly ? max : max + HYSTERESIS;
  if (v >= min - HYSTERESIS && v <= upperBound) return table[idx].name;
  return stageForValue(v, table);
}

function stageMidpoint(
  label: string,
  table: ReadonlyArray<{ name: string; min: number }>,
): number | null {
  const idx = table.findIndex((s) => s.name === label);
  if (idx < 0) return null;
  const max = idx + 1 < table.length ? table[idx + 1].min - 0.1 : 100;
  return Math.floor((table[idx].min + max) / 2);
}

export function getOrCreateRelation(
  relations: RelationEdge[],
  fromId: string,
  toId: string,
): RelationEdge {
  let edge = relations.find((r) => r.from_id === fromId && r.to_id === toId);
  if (!edge) {
    edge = { from_id: fromId, to_id: toId, summary: '', tags: [], modifiers: [], history_points: [] };
    relations.push(edge);
  }
  if (!Array.isArray(edge.modifiers)) edge.modifiers = [];
  return edge;
}

function pushPoint(
  edge: RelationEdge,
  axis: 'stance' | 'affection' | 'desire' | 'diplomacy',
  value: number,
  stageLabel: string,
  reason: string,
  ctx: { revId: string; floor: number; storyTime: string },
): void {
  edge.history_points.push({
    rev_id: ctx.revId,
    floor: ctx.floor,
    story_time: ctx.storyTime,
    axis,
    value,
    stage_label: stageLabel,
    reason: reason.slice(0, 80),
  });
  if (edge.history_points.length > 60) {
    edge.history_points.splice(0, edge.history_points.length - 60);
  }
}

export interface RelationSettlementContext {
  revId: string;
  floor: number;
  storyTime: string;
  storyDay: number | null;
  playerName?: string;
  /** Stage 2 幕后结算置 true，避免幕后单方面变动误刷新 NPC 与玩家的互动日 */
  isOffscreen?: boolean;
}

function findLiveNpc(entities: EntityRecord[], ref: string): EntityRecord | undefined {
  const clean = ref.trim();
  if (!clean) return undefined;
  return entities.find(
    (e) =>
      e.kind === 'npc' &&
      e.status !== 'deceased' &&
      e.status !== 'archived' &&
      (e.entity_id === clean || e.name === clean || e.aliases.includes(clean)),
  );
}

export function applyStanceEvents(
  relations: RelationEdge[],
  entities: EntityRecord[],
  events: StanceEventInput[],
  ctx: RelationSettlementContext,
): string[] {
  const notes: string[] = [];
  const grouped = new Map<string, StanceEventInput[]>();
  for (const ev of events) {
    const entity = findLiveNpc(entities, ev.entity_name);
    if (!entity) continue;
    const list = grouped.get(entity.entity_id) ?? [];
    list.push(ev);
    grouped.set(entity.entity_id, list);
  }

  for (const [entityId, list] of grouped) {
    const entity = entities.find((e) => e.entity_id === entityId);
    if (!entity || entity.kind !== 'npc' || entity.status === 'deceased' || entity.romance_enabled) {
      continue;
    }
    const name = entity.name;
    const existingEdge = relations.find(
      (r) => r.from_id === entity.entity_id && r.to_id === 'PLAYER',
    );
    let value = existingEdge?.stance_value;
    let changed = false;
    const reasons: string[] = [];

    // 1. 开局（仅在尚未落值时接受一次）
    const initEv = list.find((e) => e.kind === 'init' && e.init_stage);
    if (initEv && value === undefined && initEv.init_stage) {
      const mid = stageMidpoint(initEv.init_stage, STANCE_STAGES);
      if (mid !== null) {
        value = mid;
        changed = true;
        reasons.push(`开局(${initEv.init_stage})`);
      }
    }

    // 2. 增量结算（先分桶、仅夹涨桶；兼容未填 init_stage 但带 direction+strength 的 init 事件）
    let gain = 0;
    let drop = 0;
    let hasInitDelta = false;
    for (const ev of list) {
      const isInitWithDelta = ev.kind === 'init' && !initEv && Boolean(ev.direction && ev.strength);
      if ((ev.kind !== 'shift' && !isInitWithDelta) || !ev.direction || !ev.strength) continue;
      const pts = Object.hasOwn(STANCE_STRENGTH, ev.strength) ? STANCE_STRENGTH[ev.strength] : 0;
      if (!pts) continue;
      if (isInitWithDelta) hasInitDelta = true;
      if (ev.direction === '拉近') gain += pts;
      else drop += pts;
      if (ev.evidence.trim()) reasons.push(ev.evidence.trim().slice(0, 36));
    }

    let edge = existingEdge;
    if (gain > 0 || drop > 0) {
      edge = existingEdge ?? getOrCreateRelation(relations, entity.entity_id, 'PLAYER');
      const cur = value ?? (hasInitDelta ? (stageMidpoint('路人', STANCE_STAGES) ?? 42) : 50);
      const dayKey = ctx.storyDay !== null ? String(ctx.storyDay) : ctx.storyTime.slice(0, 10);
      const usedDaily = edge.stance_daily_key === dayKey ? (edge.stance_daily_gain ?? 0) : 0;
      const cappedGain = Math.min(
        gain,
        STANCE_SINGLE_ROUND_CAP,
        Math.max(0, STANCE_DAILY_CAP - usedDaily),
      );
      value = clamp100(cur + cappedGain - drop);
      edge.stance_daily_key = dayKey;
      edge.stance_daily_gain = usedDaily + cappedGain;
      edge.last_interaction_day = ctx.storyDay ?? edge.last_interaction_day;
      changed = true;
    }

    if (changed && value !== undefined) {
      edge = edge ?? getOrCreateRelation(relations, entity.entity_id, 'PLAYER');
      edge.stance_value = value;
      edge.stance_stage = stageWithHysteresis(value, edge.stance_stage, STANCE_STAGES, true);
      if (ctx.storyDay !== null && edge.last_interaction_day == null) {
        edge.last_interaction_day = ctx.storyDay;
      }
      const reason = reasons.join('；') || '互动变化';
      pushPoint(edge, 'stance', value, edge.stance_stage, reason, ctx);
      notes.push(`${name}立场→${edge.stance_stage}`);
    }
  }

  // 3. 长期未互动时间衰减（地板为「路人」）
  if (ctx.storyDay !== null) {
    for (const entity of entities) {
      if (entity.kind !== 'npc' || entity.status !== 'active' || entity.romance_enabled) continue;
      const edge = relations.find((r) => r.from_id === entity.entity_id && r.to_id === 'PLAYER');
      if (!edge || edge.stance_value === undefined || edge.last_interaction_day == null) continue;
      const gap = ctx.storyDay - edge.last_interaction_day;
      if (gap > STANCE_DECAY_START_DAYS && edge.stance_value > STANCE_DECAY_FLOOR) {
        const decay = Math.min(edge.stance_value - STANCE_DECAY_FLOOR, gap - STANCE_DECAY_START_DAYS);
        edge.stance_value = clamp100(edge.stance_value - decay);
        edge.stance_stage = stageWithHysteresis(
          edge.stance_value,
          edge.stance_stage,
          STANCE_STAGES,
          true,
        );
        edge.last_interaction_day = ctx.storyDay - STANCE_DECAY_START_DAYS;
      }
    }
  }

  return notes;
}

// ── 恋爱双轴（标记即开，与立场互斥） ─────────────────────────
const AFFECTION_STAGES = [
  { name: '陌生', min: 0 },
  { name: '认识', min: 16 },
  { name: '熟悉', min: 31 },
  { name: '朋友', min: 51 },
  { name: '暧昧', min: 71 },
  { name: '倾心', min: 86 },
  { name: '挚爱', min: 96 },
] as const;

const DESIRE_STAGES = [
  { name: '无感', min: 0 },
  { name: '有性趣', min: 21 },
  { name: '想要', min: 46 },
  { name: '饥渴', min: 76 },
] as const;

const TEMPERAMENT_FACTOR: Record<RomanceTemperament, { sens: number; sticky: number }> = {
  内敛: { sens: 0.7, sticky: 0.9 },
  常规: { sens: 1.0, sticky: 1.0 },
  外放: { sens: 1.4, sticky: 1.0 },
  慢热: { sens: 0.6, sticky: 0.6 },
  病娇: { sens: 1.6, sticky: 0.2 },
};

const AFFECTION_PTS: Record<string, number> = { 微: 0.5, 小: 1.5, 中: 3, 大: 6 };
const DESIRE_GAIN_PTS: Record<string, number> = { 微: 1, 小: 3, 中: 6, 大: 12 };
const DESIRE_DROP_TABLE: Record<string, Record<string, number>> = {
  性行为: { 微: 15, 小: 22, 中: 28, 大: 35 },
  自慰: { 微: 5, 小: 8, 中: 12, 大: 18 },
  冷静收场: { 微: 5, 小: 10, 中: 15, 大: 20 },
};
const AFFECTION_DROP_TYPES = new Set(['冷落爽约', '言语伤人', '失信欺骗', '越界']);
const AFFECTION_DROP_RE = /(冷落|爽约|伤人|伤害|争吵|吵架|背叛|失信|欺骗|越界|拒绝|疏远|冷战|羞辱|讨厌|反感)/;
const DESIRE_DROP_RE = /(性行为|做爱|交合|亲热结束|高潮|发泄|自慰|冷静|退烧|扫兴|打断)/;
const TITLE_EVENT_MAP: Record<string, string> = {
  确认关系: '恋人',
  婚约: '订婚',
  结婚: '夫妻',
  无恋爱的性关系: '炮友',
  分手: '无',
  离婚: '无',
};
const VALID_TAGS = new Set([
  '青梅竹马',
  '主仆',
  '单恋',
  '冷战',
  '心结',
  '猜忌',
  '占有欲',
  '依赖',
  '口是心非',
  '敌意',
  '恐惧',
  '厌恶',
]);
const DESIRE_FLOOR: Record<string, number> = {
  陌生: 0,
  认识: 0,
  熟悉: 10,
  朋友: 15,
  暧昧: 30,
  倾心: 45,
  挚爱: 60,
};
const AFFECTION_ROUND_CAP = 8;
const AFFECTION_DAILY_CAP = 12;
const DESIRE_ROUND_CAP = 20;
const DESIRE_DAILY_DECAY = 2;

export function applyRomanceEvents(
  relations: RelationEdge[],
  entities: EntityRecord[],
  events: RomanceEventInput[],
  ctx: RelationSettlementContext,
): string[] {
  const notes: string[] = [];
  const grouped = new Map<string, RomanceEventInput[]>();
  for (const ev of events) {
    const entity = findLiveNpc(entities, ev.entity_name);
    if (!entity) continue;
    const list = grouped.get(entity.entity_id) ?? [];
    list.push(ev);
    grouped.set(entity.entity_id, list);
  }

  for (const entity of entities) {
    if (
      entity.kind !== 'npc' ||
      entity.status === 'deceased' ||
      entity.status === 'archived' ||
      !entity.romance_enabled
    ) {
      continue;
    }
    const list = grouped.get(entity.entity_id) ?? [];
    const edge = getOrCreateRelation(relations, entity.entity_id, 'PLAYER');
    const factor = TEMPERAMENT_FACTOR[entity.romance_temperament ?? '常规'];

    let affGain = 0;
    let affDrop = 0;
    let affTouched = false;
    let desGain = 0;
    let desDrop = 0;
    let desTouched = false;
    let reasons: string[] = [];

    // 1. 开局基线（仅填缺省）
    const initEv = list.find((e) => e.axis === 'init');
    if (initEv) {
      if (edge.affection_value === undefined && initEv.init_affection_stage) {
        const hit = AFFECTION_STAGES.find((s) => s.name === initEv.init_affection_stage);
        if (hit) {
          edge.affection_value = hit.min;
          affTouched = true;
          reasons.push(`开局(${hit.name})`);
        }
      }
      if (edge.desire_value === undefined && initEv.init_desire_stage) {
        const hit = DESIRE_STAGES.find((s) => s.name === initEv.init_desire_stage);
        if (hit) {
          edge.desire_value = hit.min;
          desTouched = true;
        }
      }
      if (!edge.formal_title && initEv.init_title) {
        edge.formal_title = initEv.init_title;
      }
    }

    // 2. 事件分桶
    for (const ev of list) {
      if (ev.axis === 'affection' && ev.strength) {
        const base = Object.hasOwn(AFFECTION_PTS, ev.strength) ? AFFECTION_PTS[ev.strength] : 0;
        if (base > 0) {
          affTouched = true;
          if (AFFECTION_DROP_TYPES.has(ev.type) || AFFECTION_DROP_RE.test(ev.type)) {
            affDrop += base * factor.sens;
          } else {
            affGain += base * factor.sens;
          }
          if (ev.evidence.trim()) reasons.push(ev.evidence.trim().slice(0, 36));
        }
      } else if (ev.axis === 'desire' && ev.strength) {
        if (Object.hasOwn(DESIRE_DROP_TABLE, ev.type)) {
          const base = DESIRE_DROP_TABLE[ev.type][ev.strength] ?? 0;
          if (base > 0) {
            desTouched = true;
            // 情欲回落只乘粘性，不乘敏感度
            desDrop += base * factor.sticky;
          }
        } else if (DESIRE_DROP_RE.test(ev.type)) {
          const fallbackTable = /(自慰)/.test(ev.type)
            ? DESIRE_DROP_TABLE.自慰
            : /(冷静|退烧|扫兴|打断)/.test(ev.type)
              ? DESIRE_DROP_TABLE.冷静收场
              : DESIRE_DROP_TABLE.性行为;
          const base = fallbackTable[ev.strength] ?? 0;
          if (base > 0) {
            desTouched = true;
            desDrop += base * factor.sticky;
          }
        } else {
          const base = Object.hasOwn(DESIRE_GAIN_PTS, ev.strength) ? DESIRE_GAIN_PTS[ev.strength] : 0;
          if (base > 0) {
            desTouched = true;
            desGain += base * factor.sens;
          }
        }
      } else if (ev.axis === 'title') {
        // 名分变更必须附原文依据
        if (!ev.evidence.trim()) {
          notes.push(`${entity.name}名分事件缺依据已拒`);
          continue;
        }
        const nextTitle = Object.hasOwn(TITLE_EVENT_MAP, ev.type)
          ? TITLE_EVENT_MAP[ev.type]
          : undefined;
        if (nextTitle) {
          edge.formal_title = nextTitle;
          reasons.push(`名分→${nextTitle}`);
        }
      } else if (ev.axis === 'tags' && ev.tags?.length) {
        const cleaned = [...new Set(ev.tags.filter((t) => VALID_TAGS.has(t)))].slice(0, 5);
        if (cleaned.length > 0) edge.tags = cleaned;
      }
    }

    // 3. 好感落值（先夹涨桶，再相抵）
    if (affTouched) {
      const cur = edge.affection_value ?? 0;
      const dayKey = ctx.storyDay !== null ? String(ctx.storyDay) : ctx.storyTime.slice(0, 10);
      const used = edge.affection_daily_key === dayKey ? (edge.affection_daily_gain ?? 0) : 0;
      const cappedGain = Math.min(
        affGain,
        AFFECTION_ROUND_CAP,
        Math.max(0, AFFECTION_DAILY_CAP - used),
      );
      edge.affection_value = clamp100(cur + cappedGain - affDrop);
      edge.affection_daily_key = dayKey;
      edge.affection_daily_gain = used + cappedGain;
    }
    if (edge.affection_value !== undefined) {
      edge.affection_stage = stageWithHysteresis(
        edge.affection_value,
        edge.affection_stage,
        AFFECTION_STAGES,
        false,
      );
      if (affTouched) {
        pushPoint(
          edge,
          'affection',
          edge.affection_value,
          edge.affection_stage,
          reasons.join('；') || '恋爱互动',
          ctx,
        );
        notes.push(`${entity.name}好感→${edge.affection_stage}`);
      }
    }

    // 4. 情欲时间回落 + 地板截断（只截断回落，不抬升）
    let elapsedDays = 0;
    if (
      ctx.storyDay !== null &&
      edge.last_interaction_day != null &&
      ctx.storyDay > edge.last_interaction_day
    ) {
      elapsedDays = ctx.storyDay - edge.last_interaction_day;
    }
    const timeDecay = elapsedDays * DESIRE_DAILY_DECAY * factor.sticky;
    if (desTouched || (edge.desire_value !== undefined && timeDecay > 0)) {
      const cur = edge.desire_value ?? 0;
      const afterGain = clamp100(cur + Math.min(desGain, DESIRE_ROUND_CAP));
      const floor = DESIRE_FLOOR[edge.affection_stage ?? '陌生'] ?? 0;
      const actualDrop = Math.min(desDrop + timeDecay, Math.max(0, afterGain - floor));
      edge.desire_value = clamp100(afterGain - actualDrop);
      edge.desire_stage = stageWithHysteresis(
        edge.desire_value,
        edge.desire_stage,
        DESIRE_STAGES,
        false,
      );
      if (desTouched) {
        pushPoint(edge, 'desire', edge.desire_value, edge.desire_stage, '情欲变化', ctx);
      }
    }
    if (ctx.storyDay !== null && (affTouched || desTouched || timeDecay > 0)) {
      edge.last_interaction_day = ctx.storyDay;
    }
  }

  return notes;
}

function resolveParticipantId(
  entities: EntityRecord[],
  ref: string,
  playerName?: string,
): string | null {
  const clean = ref.trim();
  if (!clean) return null;
  if (
    clean === 'PLAYER' ||
    clean === '主角' ||
    clean === '玩家' ||
    clean === '你' ||
    (playerName?.trim() && clean.toLowerCase() === playerName.trim().toLowerCase())
  ) {
    return 'PLAYER';
  }
  const hit = entities.find(
    (e) =>
      e.status !== 'archived' &&
      e.status !== 'deceased' &&
      (e.entity_id === clean || e.name === clean || e.aliases.includes(clean)),
  );
  return hit ? hit.entity_id : null;
}

const SOCIAL_PLACEHOLDER_RE = /^(未知|不详|无|没有|暂无|无变化|不变|同上|略|—|none|null)[。．.!！\s]*$/i;

/**
 * 非对称全实体关系网结算（NPC↔NPC / NPC↔组织 / 组织↔组织 / NPC↔玩家）：
 * 支持有向关系类型、正交信任/敬畏维度、以及带来源与期限的具名心结/恩情印记（Modifiers）。
 * 严禁为不存在的幽灵实体创建关系边。
 */
export function applySocialRelationOps(
  relations: RelationEdge[],
  entities: EntityRecord[],
  ops: readonly SocialRelationOpInput[],
  ctx: RelationSettlementContext,
): string[] {
  const notes: string[] = [];

  // 先清理全部已过期的具名印记
  if (ctx.storyDay !== null) {
    for (const rel of relations) {
      if (rel.modifiers?.length) {
        rel.modifiers = rel.modifiers.filter(
          (m) => m.expires_day == null || m.expires_day >= ctx.storyDay!,
        );
      }
    }
  }

  for (const op of ops) {
    const fromId = resolveParticipantId(entities, op.from_name, ctx.playerName);
    const toId = resolveParticipantId(entities, op.to_name, ctx.playerName);
    if (!fromId || !toId || fromId === toId) {
      notes.push(`关系拦截:${op.from_name}→${op.to_name}`);
      continue;
    }

    const edge = getOrCreateRelation(relations, fromId, toId);
    if (op.relation_type?.trim() && !SOCIAL_PLACEHOLDER_RE.test(op.relation_type.trim())) {
      edge.relation_type = op.relation_type.trim();
    }
    if (op.summary?.trim() && !SOCIAL_PLACEHOLDER_RE.test(op.summary.trim())) {
      edge.summary = op.summary.trim();
    }
    if (typeof op.trust_delta === 'number' && Number.isFinite(op.trust_delta) && op.trust_delta !== 0) {
      const cur = edge.trust_value ?? 50;
      edge.trust_value = clamp100(cur + Math.max(-25, Math.min(25, op.trust_delta)));
    }
    if (
      typeof op.respect_delta === 'number' &&
      Number.isFinite(op.respect_delta) &&
      op.respect_delta !== 0
    ) {
      const cur = edge.respect_fear_value ?? 40;
      edge.respect_fear_value = clamp100(cur + Math.max(-25, Math.min(25, op.respect_delta)));
    }

    if (op.add_modifier?.label.trim()) {
      const label = op.add_modifier.label.trim();
      const expiresDay =
        op.add_modifier.ttl_days && ctx.storyDay !== null
          ? ctx.storyDay + op.add_modifier.ttl_days
          : null;
      const existing = edge.modifiers.find((m) => m.label === label);
      if (existing) {
        existing.polarity = op.add_modifier.polarity;
        existing.intensity = op.add_modifier.intensity;
        existing.source_story_time = ctx.storyTime;
        existing.expires_day = expiresDay;
        existing.unresolved = true;
      } else {
        edge.modifiers.push({
          modifier_id: makeId('mod'),
          label,
          polarity: op.add_modifier.polarity,
          intensity: op.add_modifier.intensity,
          source_story_time: ctx.storyTime,
          expires_day: expiresDay,
          unresolved: true,
        });
      }
      notes.push(`关系印记:${op.from_name}→${op.to_name}(${label})`);
    }

    if (op.resolve_modifier_label?.trim()) {
      const targetLabel = op.resolve_modifier_label.trim();
      const hit = edge.modifiers.find(
        (m) => m.unresolved && (m.label === targetLabel || m.label.includes(targetLabel)),
      );
      if (hit) {
        hit.unresolved = false;
        notes.push(`化解心结:${op.from_name}→${op.to_name}(${hit.label})`);
      }
    }

    if (!(ctx.isOffscreen && toId === 'PLAYER')) {
      edge.last_interaction_day = ctx.storyDay ?? edge.last_interaction_day;
    }

    if (op.bidirectional) {
      const rev = getOrCreateRelation(relations, toId, fromId);
      if (
        op.relation_type?.trim() &&
        !SOCIAL_PLACEHOLDER_RE.test(op.relation_type.trim()) &&
        !rev.relation_type
      ) {
        rev.relation_type = op.relation_type.trim();
      }
      if (op.summary?.trim() && !SOCIAL_PLACEHOLDER_RE.test(op.summary.trim()) && !rev.summary) {
        rev.summary = op.summary.trim();
      }
      if (!(ctx.isOffscreen && fromId === 'PLAYER')) {
        rev.last_interaction_day = ctx.storyDay ?? rev.last_interaction_day;
      }
    }
  }

  return notes;
}
