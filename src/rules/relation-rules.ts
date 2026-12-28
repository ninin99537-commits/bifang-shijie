import {
  isEntityRomanceActive,
  makeId,
  type AttachmentStyle,
  type AutonomousRelationOpInput,
  type EntityGender,
  type EntityRecord,
  type RelationEdge,
  type RomanceEventInput,
  type RomanceMode,
  type RomanceTargetGender,
  type RomanceTemperament,
  type SocialRelationOpInput,
  type StanceEventInput,
  type WorldSnapshot,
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
  const cleanReason = reason.trim();
  edge.history_points.push({ rev_id: ctx.revId, floor: ctx.floor, story_time: ctx.storyTime, axis, value, stage_label: stageLabel, reason: cleanReason });
  if (cleanReason && !edge.summary.trim()) edge.summary = cleanReason;
  if (edge.history_points.length > 60) edge.history_points.splice(0, edge.history_points.length - 60);
}

/** 构造每日涨幅上限键：有数值日用数字，无数值日剥离中文时段词避免同日早晚绕过上限 */
function normalizeDailyCapKey(storyDay: number | null, storyTime: string): string {
  if (storyDay !== null) return String(storyDay);
  const cleaned = String(storyTime ?? '')
    .trim()
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '')
    .replace(/(?:凌晨|清晨|早晨|早上|上午|中午|正午|午后|下午|傍晚|黄昏|晚上|夜晚|深夜|午夜|子时|丑时|寅时|卯时|辰时|巳时|午时|未时|申时|酉时|戌时|亥时)/g, '')
    .trim();
  return cleaned || String(storyTime ?? '').trim();
}

export interface RelationSettlementContext {
  revId: string;
  floor: number;
  storyTime: string;
  storyDay: number | null;
  playerName?: string;
  playerPersona?: string;
  stanceEnabled?: boolean;
  factionTurnEnabled?: boolean;
  romanceAuto?: boolean;
  romanceTargetGender?: RomanceTargetGender;
  /** Stage 2 幕后结算置 true，避免幕后单方面变动误刷新 NPC 与玩家的互动日 */
  isOffscreen?: boolean;
  /** Stage 2 允许变动的幕后 NPC 白名单（防幕后越权改动在场角色关系） */
  allowedOffscreenIds?: ReadonlySet<string>;
  /** 本轮按剧情时间折算的有效节奏步数（默认 1；短时间碎片推进时为 0，单次大跳封顶 1~2） */
  rhythmSteps?: number;
  /** 可选：收集本轮关系重大节点（如正式破局/主动分手/定情告白）以自动写入永久里程碑记忆 */
  milestoneDrafts?: Array<{ entityId: string; entityName: string; summary: string; pin?: boolean }>;
  /** 可选：本轮刚由自主互动晋升恋爱线的角色底子，交由 applyRomanceEvents 统一落值（不吞 init_affection_stage） */
  promotedBaseAffection?: Map<string, { baseAff: number; reason: string }>;
}

/** 统一计算 NPC 当前恋爱控制三态 */
export function effectiveRomanceMode(entity: EntityRecord): RomanceMode {
  return entity.romance_mode ?? 'auto';
}

export function isRomanceActive(entity: EntityRecord): boolean {
  return isEntityRomanceActive(entity);
}

const RELATIONAL_GENDER_NOISE_RE =
  /(?:前|现|新|老|他|她|我|你|的|给|向|追|恋|暗恋|喜欢|和|与)?(?:女朋友|女友|男朋友|男友|妻子|老婆|丈夫|老公|闺蜜|兄弟|拉拉队|学姐|学长|学妹|学弟|四分卫)/g;
const NEGATED_GENDER_NOISE_RE = /(?:不是|并非|非)(?:女性|女生|女|男性|男生|男)/g;

/** 从玩家人设文本中安全识别主角性别（供 romance_target_gender='opposite' 自动匹配异性） */
export function inferPlayerGender(playerPersona?: string): EntityGender | null {
  const s = String(playerPersona ?? '').trim();
  if (!s) return null;
  const explicit = s.match(
    /(?:性\s*别|\bgender|\bsex)\s*[:：是为=]?\s*(女性|女生|女|female|woman|f\b|男性|男生|男|male|man|m\b)/i,
  );
  if (explicit) {
    return /女|female|woman|^f$/i.test(explicit[1]) ? 'female' : 'male';
  }
  const cleaned = s.replace(NEGATED_GENDER_NOISE_RE, ' ').replace(RELATIONAL_GENDER_NOISE_RE, ' ');
  const hasFemale =
    /(?:^|[\s，,。；;：:、/(\[【])(女|女性|女生|少女|女孩|女高中生|女大学生|女主)(?=$|[\s，,。；;、/)\]】]|[0-9一二三四五六七八九十]+岁)/.test(
      cleaned,
    ) ||
    /(?:[0-9一二三四五六七八九十]+岁|一名|一位|是个|身为)(女性|女生|少女|女孩|女高中生|女大学生)/.test(
      cleaned,
    );
  const hasMale =
    /(?:^|[\s，,。；;：:、/(\[【])(男|男性|男生|少年|男孩|男高中生|男大学生|男主)(?=$|[\s，,。；;、/)\]】]|[0-9一二三四五六七八九十]+岁)/.test(
      cleaned,
    ) ||
    /(?:[0-9一二三四五六七八九十]+岁|一名|一位|是个|身为)(男性|男生|少年|男孩|男高中生|男大学生)/.test(
      cleaned,
    );
  if (hasFemale && !hasMale) return 'female';
  if (hasMale && !hasFemale) return 'male';
  return null;
}

/** 识别 NPC 性别（优先读显式 gender；兼容旧档从生理标记或无歧义身份词安全推断，排除穿着与他称关系词） */
export function inferEntityGender(entity: EntityRecord): EntityGender | null {
  if (entity.gender) return entity.gender;
  if (entity.physiology?.applicable) return 'female';
  const cleaned = String(entity.identity_anchor ?? '')
    .replace(NEGATED_GENDER_NOISE_RE, ' ')
    .replace(RELATIONAL_GENDER_NOISE_RE, ' ');
  const femaleHit =
    /(女性|女生|少女|女孩|女士|小姐|魔女|巫女|女警|女教|女高中生|女大学生|女仆|修女|女王|公主)/.test(
      cleaned,
    );
  const maleHit =
    /(男性|男生|少年|男孩|男士|先生|男警|男教|男高中生|男大学生|王子|骑士|少爷|公子)/.test(
      cleaned,
    );
  if (femaleHit && !maleHit) return 'female';
  if (maleHit && !femaleHit) return 'male';
  return null;
}

/** 严格校验性别定向护栏：防止同性兄弟/普通男性配角在自然私聊中误触发恋爱线 */
export function matchesRomanceGenderGate(
  entity: EntityRecord,
  targetGender: RomanceTargetGender = 'opposite',
  playerPersona?: string,
): boolean {
  if (targetGender === 'any') return true;
  const npcGender = inferEntityGender(entity);
  if (!npcGender) return false;
  if (targetGender === 'female') return npcGender === 'female';
  if (targetGender === 'male') return npcGender === 'male';
  // opposite 模式：自动识别主角性别，只允许异性自然晋升；主角性别未明时不盲目猜测
  const playerGender = inferPlayerGender(playerPersona);
  if (playerGender === 'male') return npcGender === 'female';
  if (playerGender === 'female') return npcGender === 'male';
  return false;
}

const ATTACHMENT_MOD: Record<AttachmentStyle, { sens: number; sticky: number; crisisTrustFloor: number }> = {
  secure: { sens: 1.0, sticky: 1.0, crisisTrustFloor: 20 },
  anxious: { sens: 1.15, sticky: 0.75, crisisTrustFloor: 28 },
  avoidant: { sens: 0.85, sticky: 1.1, crisisTrustFloor: 22 },
  disorganized: { sens: 1.25, sticky: 0.65, crisisTrustFloor: 26 },
};

/**
 * Stage 1 自主互动计数与双轨自然晋升（对齐 V13.3 防讨好铁律 + 性别定向护栏）：
 * - 公事交互（business）永不累计私聊计数，也永不自然晋升；
 * - 实质私人互动清零忽视计数 neglect_rounds，并累计 private_interaction_count；
 * - 满足性别护栏 + auto 模式时：
 *   ① 立场 ≥ 相熟(51) 且私聊累计 ≥ 3 轮；或
 *   ② 本轮出现明确追求/暧昧试探/私约/危机相救（interaction_kind === 'romantic_signal'）
 *   自动激活情感线，并平滑承接既有信任与立场底子，绝不洗白清零。
 */
export function processAutonomousInteractions(
  relations: RelationEdge[],
  entities: EntityRecord[],
  presenceMap: ReadonlyArray<{
    name: string;
    mode: 'on_scene' | 'mentioned' | 'remote';
    interaction_kind?: 'private' | 'business' | 'romantic_signal' | 'conflict';
  }>,
  ctx: RelationSettlementContext,
): string[] {
  const notes: string[] = [];
  const autoEnabled = ctx.romanceAuto !== false;
  const targetGender = ctx.romanceTargetGender ?? 'opposite';

  // 同轮按实体去重（若模型重复上报同一在场 NPC，优先保留 romantic_signal > private > conflict > business）
  const KIND_PRIORITY: Record<string, number> = {
    romantic_signal: 4,
    private: 3,
    conflict: 2,
    business: 1,
  };
  const dedupedByNpc = new Map<
    string,
    { entity: EntityRecord; kind?: 'private' | 'business' | 'romantic_signal' | 'conflict' }
  >();
  for (const p of presenceMap) {
    if (p.mode !== 'on_scene' && p.mode !== 'remote') continue;
    const entity = findLiveNpc(entities, p.name);
    if (!entity) continue;
    const prev = dedupedByNpc.get(entity.entity_id);
    if (!prev || (KIND_PRIORITY[p.interaction_kind ?? ''] ?? 0) > (KIND_PRIORITY[prev.kind ?? ''] ?? 0)) {
      dedupedByNpc.set(entity.entity_id, { entity, kind: p.interaction_kind });
    }
  }

  for (const { entity, kind } of dedupedByNpc.values()) {
    const edge = relations.find((r) => r.from_id === entity.entity_id && r.to_id === 'PLAYER');

    // 有直接互动即清零忽视计数（含远程回复）
    if (edge && (edge.neglect_rounds ?? 0) > 0) {
      edge.neglect_rounds = 0;
    }

    if (kind === 'business') continue;

    const mode = effectiveRomanceMode(entity);
    if (mode === 'blocked' || isRomanceActive(entity) || !autoEnabled) continue;

    // 仅在真正发生私人互动或暧昧信号时累计计数；先验性别定向护栏，避免给永不可晋升的同性 NPC 创建空关系边
    if (kind === 'private' || kind === 'romantic_signal') {
      const genderOk = matchesRomanceGenderGate(entity, targetGender, ctx.playerPersona);
      if (!genderOk) continue;

      const targetEdge = edge ?? getOrCreateRelation(relations, entity.entity_id, 'PLAYER');
      targetEdge.private_interaction_count = (targetEdge.private_interaction_count ?? 0) + 1;

      const stanceVal = targetEdge.stance_value ?? 42;
      // 若立场单轴关闭，则直接按私聊满 3 轮自然晋升；开启时需立场 >= 相熟(51)
      const reachedByPrivate =
        targetEdge.private_interaction_count >= 3 &&
        (ctx.stanceEnabled === false || stanceVal >= 51);
      // 明确追求/暧昧信号须在非对立/非提防（立场 >= 34）下才自然晋升，防止强撩仇人洗白
      const reachedBySignal =
        kind === 'romantic_signal' && (ctx.stanceEnabled === false || stanceVal >= 34);
      if (reachedByPrivate || reachedBySignal) {
        entity.romance_mode = 'on';
        const reasonText = reachedBySignal
          ? '自主激活情感线（明确信号）'
          : '自主激活情感线（私聊累积）';
        // 平滑承接已有立场好感底子，不硬洗回 0 也不强行拉高负向基础
        if (targetEdge.affection_value === undefined) {
          const baseAff = Math.max(16, Math.min(48, Math.round(stanceVal * 0.65)));
          if (ctx.promotedBaseAffection) {
            ctx.promotedBaseAffection.set(entity.entity_id, { baseAff, reason: reasonText });
          } else {
            targetEdge.affection_value = baseAff;
            targetEdge.affection_stage = stageForValue(baseAff, AFFECTION_STAGES);
            pushPoint(
              targetEdge,
              'affection',
              baseAff,
              targetEdge.affection_stage,
              reasonText,
              ctx,
            );
          }
        }
        if (targetEdge.trust_value === undefined) {
          targetEdge.trust_value = Math.max(25, Math.min(60, Math.round(stanceVal * 0.85)));
        }
        targetEdge.last_interaction_day = ctx.storyDay ?? targetEdge.last_interaction_day;
        notes.push(
          `自主激活情感线:${entity.name}(${reachedBySignal ? '明确暧昧/追求信号' : `私聊满${targetEdge.private_interaction_count}轮`})`,
        );
      }
    }
  }

  return notes;
}

function findLiveNpc(entities: EntityRecord[], ref: string): EntityRecord | undefined {
  const clean = ref.trim();
  if (!clean) return undefined;
  const low = clean.toLowerCase();
  return entities.find(
    (e) =>
      e.kind === 'npc' &&
      e.status !== 'unintroduced' &&
      e.status !== 'deceased' &&
      e.status !== 'archived' &&
      (e.entity_id === clean ||
        e.name.toLowerCase() === low ||
        e.aliases.some((a) => a.toLowerCase() === low)),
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
    if (!entity || entity.kind !== 'npc' || entity.status === 'deceased' || isRomanceActive(entity)) {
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
        reasons.push(
          initEv.evidence?.trim()
            ? `开局(${initEv.init_stage})：${initEv.evidence.trim()}`
            : `开局(${initEv.init_stage})`,
        );
      }
    }

    // 2. 增量结算（先分桶、仅夹涨桶；兼容未填 init_stage 但带 direction+strength 的 init 事件；尊重已决裂态防无因复好）
    let gain = 0;
    let drop = 0;
    let hasInitDelta = false;
    let repairedFromRupture = false;
    const isRupturedStance = existingEdge?.emotion_state === 'ruptured';
    for (const ev of list) {
      const isInitWithDelta = ev.kind === 'init' && !initEv && Boolean(ev.direction && ev.strength);
      if ((ev.kind !== 'shift' && !isInitWithDelta) || !ev.direction || !ev.strength) continue;
      const pts = Object.hasOwn(STANCE_STRENGTH, ev.strength) ? STANCE_STRENGTH[ev.strength] : 0;
      if (!pts) continue;
      if (isInitWithDelta) hasInitDelta = true;
      if (ev.direction === '拉近') {
        if (isRupturedStance && !repairedFromRupture) {
          // 非恋爱已决裂角色需重大实质弥补（强度「大」且具原文依据）才解冻回到提防，否则阻断普通涨分
          if (ev.strength === '大' && ev.evidence.trim()) {
            repairedFromRupture = true;
            reasons.push(`弥补缓和(${ev.evidence.trim()})`);
          }
          continue;
        }
        gain += pts;
      } else {
        drop += pts;
      }
      if (ev.evidence.trim()) reasons.push(ev.evidence.trim());
    }

    let edge = existingEdge;
    if (repairedFromRupture && edge) {
      edge.emotion_state = 'normal';
      edge.emotion_turns_left = 0;
      edge.crisis_strikes = 0;
      value = Math.max(value ?? 12, 22);
      edge.last_interaction_day = ctx.storyDay ?? edge.last_interaction_day;
      changed = true;
      notes.push(`${name}决裂关系弥补缓和`);
    }
    if (gain > 0 || drop > 0) {
      edge = existingEdge ?? getOrCreateRelation(relations, entity.entity_id, 'PLAYER');
      const cur = value ?? (hasInitDelta ? (stageMidpoint('路人', STANCE_STAGES) ?? 42) : 50);
      const dayKey = normalizeDailyCapKey(ctx.storyDay, ctx.storyTime);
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

  // 2.5 非恋爱活跃 NPC 的有限周期情绪态（cold_war/solitude/jealous）每轮自然递减，防止持续在场时永久卡死
  for (const entity of entities) {
    if (entity.kind !== 'npc' || entity.status !== 'active' || isRomanceActive(entity)) continue;
    const edge = relations.find((r) => r.from_id === entity.entity_id && r.to_id === 'PLAYER');
    if (
      edge &&
      (edge.emotion_state === 'cold_war' ||
        edge.emotion_state === 'solitude' ||
        edge.emotion_state === 'jealous')
    ) {
      const left = Math.max(0, (edge.emotion_turns_left ?? 1) - 1);
      edge.emotion_turns_left = left;
      if (left === 0) {
        edge.emotion_state = 'normal';
        notes.push(`${entity.name}情绪期满自然平复`);
      }
    }
  }

  // 3. 长期未互动时间衰减（地板为「路人」，独立记录 last_stance_decay_day 绝不篡改真实 last_interaction_day）
  if (ctx.storyDay !== null) {
    for (const entity of entities) {
      if (entity.kind !== 'npc' || entity.status !== 'active' || isRomanceActive(entity)) continue;
      const edge = relations.find((r) => r.from_id === entity.entity_id && r.to_id === 'PLAYER');
      if (!edge || edge.stance_value === undefined || edge.last_interaction_day == null) continue;
      const gap = ctx.storyDay - edge.last_interaction_day;
      if (gap > STANCE_DECAY_START_DAYS && edge.stance_value > STANCE_DECAY_FLOOR) {
        const prevDecayAnchor = edge.last_stance_decay_day ?? edge.last_interaction_day + STANCE_DECAY_START_DAYS;
        const deltaDays = Math.max(0, ctx.storyDay - prevDecayAnchor);
        if (deltaDays > 0) {
          const decay = Math.min(edge.stance_value - STANCE_DECAY_FLOOR, deltaDays);
          edge.stance_value = clamp100(edge.stance_value - decay);
          edge.stance_stage = stageWithHysteresis(
            edge.stance_value,
            edge.stance_stage,
            STANCE_STAGES,
            true,
          );
          edge.last_stance_decay_day = ctx.storyDay;
        }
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
const H3_BOUNDARY_RE = /(强行|越界|逼迫|死缠|强吻|推拒仍|踩底线|绝对底线|无视抗拒)/;
const SLEAZY_FLIRT_RE = /(轻浮|油腻|谄媚|广撒网|脚踏两条船|花言巧语|敷衍调情)/;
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
      entity.status === 'unintroduced' ||
      entity.status === 'deceased' ||
      entity.status === 'archived' ||
      !isRomanceActive(entity)
    ) {
      continue;
    }
    const list = grouped.get(entity.entity_id) ?? [];
    const promotedSeed = ctx.promotedBaseAffection?.get(entity.entity_id);
    const existingEdge = relations.find((r) => r.from_id === entity.entity_id && r.to_id === 'PLAYER');
    if (!existingEdge && list.length === 0 && !promotedSeed) continue;
    const edge = existingEdge ?? getOrCreateRelation(relations, entity.entity_id, 'PLAYER');

    // 0. 优先沉淀可选依恋类型与核心底线，确保首次确立依恋风格在本轮立即生效
    for (const ev of list) {
      if (ev.attachment_style && !entity.attachment_style) {
        entity.attachment_style = ev.attachment_style;
      }
      if (ev.core_boundary?.trim() && !SOCIAL_PLACEHOLDER_RE.test(ev.core_boundary.trim()) && !entity.core_boundary) {
        entity.core_boundary = ev.core_boundary.trim();
      }
    }

    const baseFactor = TEMPERAMENT_FACTOR[entity.romance_temperament ?? '常规'];
    const attachMod = entity.attachment_style ? ATTACHMENT_MOD[entity.attachment_style] : null;
    const factor = {
      sens: baseFactor.sens * (attachMod?.sens ?? 1.0),
      sticky: baseFactor.sticky * (attachMod?.sticky ?? 1.0),
    };
    const trustFloor = attachMod?.crisisTrustFloor ?? 20;

    let affGain = 0;
    let affDrop = 0;
    let affTouched = false;
    let initSetAffection = false;
    let desGain = 0;
    let desDrop = 0;
    let desTouched = false;
    let hadNegativeThisRound = false;
    let hadSincerePositiveThisRound = false;
    let reconciledThisRound = false;
    let rupturedThisRound = false;
    let emotionTriggeredThisRound = false;
    let strikeCountedThisRound = false;
    const reasons: string[] = [];

    // 1. 开局基线（仅填缺省）
    const initEv = list.find((e) => e.axis === 'init');
    if (initEv) {
      if (edge.affection_value === undefined && initEv.init_affection_stage) {
        const hit = AFFECTION_STAGES.find((s) => s.name === initEv.init_affection_stage);
        if (hit) {
          edge.affection_value = hit.min;
          affTouched = true;
          initSetAffection = true;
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
    // 本轮刚由自主互动晋升且未给显式 init_affection_stage 时，在此统一承接原立场底子（只落一条历史点）
    if (promotedSeed && edge.affection_value === undefined) {
      edge.affection_value = promotedSeed.baseAff;
      affTouched = true;
      initSetAffection = true;
      reasons.push(promotedSeed.reason);
    }

    // 1.5 先处理明确和解 / 重大弥补（reconcile）与正式破局（rupture）
    for (const ev of list) {
      if (ev.axis === 'reconcile') {
        if (!ev.evidence.trim()) continue;
        reconciledThisRound = true;
        if (edge.emotion_state === 'ruptured') {
          // 重大弥补重开：保留永久记忆，回到克制起点（绝不一步洗回热恋）
          edge.emotion_state = 'normal';
          edge.emotion_turns_left = 0;
          edge.crisis_strikes = 0;
          edge.trust_locked = false;
          edge.trust_unlock_progress = 0;
          edge.trust_value = Math.max(edge.trust_value ?? 10, edge.ever_reached_intimate ? 25 : 15);
          edge.affection_value = Math.min(edge.affection_value ?? 20, edge.ever_reached_intimate ? 31 : 16);
          affTouched = true;
          reasons.push(`弥补重开(${ev.evidence.trim()})`);
          notes.push(`${entity.name}关系破局重开`);
        } else if (
          edge.emotion_state === 'cold_war' ||
          edge.emotion_state === 'jealous' ||
          edge.emotion_state === 'solitude' ||
          edge.emotion_state === 'crisis'
        ) {
          edge.emotion_state = 'normal';
          edge.emotion_turns_left = 0;
          edge.crisis_strikes = Math.max(0, (edge.crisis_strikes ?? 0) - 1);
          edge.trust_value = clamp100((edge.trust_value ?? 40) + 4);
          reasons.push(`和解缓和(${ev.evidence.trim()})`);
          notes.push(`${entity.name}情绪缓和`);
        }
      }
    }

    // 1.5 优先处理破局与分手/离婚名分，防止同轮数组中排在前面的正向好感/确认关系反过来洗白或产出矛盾里程碑
    for (const ev of list) {
      if (ev.axis === 'rupture') {
        if (!ev.evidence.trim()) {
          notes.push(`${entity.name}破局事件缺原文依据已拒`);
          continue;
        }
        rupturedThisRound = true;
        if (edge.emotion_state !== 'ruptured') {
          const prevTitle =
            edge.formal_title && edge.formal_title !== '无' ? edge.formal_title : edge.affection_stage;
          if (prevTitle) edge.former_title = prevTitle;
          edge.formal_title = '无';
          edge.emotion_state = 'ruptured';
          edge.emotion_turns_left = 0;
          edge.crisis_strikes = 0;
          edge.trust_value = Math.min(edge.trust_value ?? 15, 12);
          affDrop += 12;
          affTouched = true;
          hadNegativeThisRound = true;
          reasons.push(`正式破局(${ev.evidence.trim()})`);
          notes.push(`${entity.name}正式破局/分手`);
          ctx.milestoneDrafts?.push({
            entityId: entity.entity_id,
            entityName: entity.name,
            summary: `与主角关系正式破局${prevTitle ? `（原为${prevTitle}）` : ''}：${ev.evidence.trim()}`,
            pin: true,
          });
        }
      } else if (ev.axis === 'title' && (ev.type === '分手' || ev.type === '离婚')) {
        if (!ev.evidence.trim()) {
          notes.push(`${entity.name}名分事件缺依据已拒`);
          continue;
        }
        const nextTitle = TITLE_EVENT_MAP[ev.type];
        const prevTitle =
          edge.formal_title && edge.formal_title !== '无' ? edge.formal_title : edge.affection_stage;
        if (prevTitle) edge.former_title = prevTitle;
        edge.emotion_state = 'ruptured';
        edge.emotion_turns_left = 0;
        edge.crisis_strikes = 0;
        edge.trust_value = Math.min(edge.trust_value ?? 15, 12);
        affDrop += 12;
        affTouched = true;
        rupturedThisRound = true;
        hadNegativeThisRound = true;
        ctx.milestoneDrafts?.push({
          entityId: entity.entity_id,
          entityName: entity.name,
          summary: `与主角正式${ev.type}${prevTitle ? `（原为${prevTitle}）` : ''}：${ev.evidence.trim()}`,
          pin: true,
        });
        edge.formal_title = nextTitle;
        reasons.push(`名分→${nextTitle}`);
      }
    }

    const isRupturedNow = () => edge.emotion_state === 'ruptured' || rupturedThisRound;

    // 2. 事件分桶（实时校验破局冻结态，防同轮或跨轮事件绕过/洗白）
    for (const ev of list) {
      if (
        !ev.axis ||
        ev.axis === 'init' ||
        ev.axis === 'reconcile' ||
        ev.axis === 'rupture' ||
        (ev.axis === 'title' && (ev.type === '分手' || ev.type === '离婚'))
      ) {
        continue;
      }
      // 仅在非破局且非负向轴上沉淀具名卡点（拦截占位词）
      if (
        ev.milestone?.trim() &&
        !SOCIAL_PLACEHOLDER_RE.test(ev.milestone.trim()) &&
        !isRupturedNow() &&
        ev.axis !== 'boundary'
      ) {
        const ms = ev.milestone.trim();
        const prev = edge.unlocked_milestones ?? [];
        if (!prev.includes(ms)) {
          edge.unlocked_milestones = [...prev, ms];
          notes.push(`${entity.name}达成关系卡点:${ms}`);
        }
      }

      if (ev.axis === 'boundary') {
        // H3 跨阶越界 / 踩底线 / 轻浮油腻反制（已破局时不覆写回 cold_war）
        hadNegativeThisRound = true;
        const pts = Object.hasOwn(AFFECTION_PTS, ev.strength ?? '中')
          ? AFFECTION_PTS[ev.strength ?? '中']
          : 3;
        affDrop += pts * 1.2 * factor.sens;
        affTouched = true;
        const trustPenalty = H3_BOUNDARY_RE.test(`${ev.type} ${ev.evidence}`) ? 12 : 7;
        edge.trust_value = clamp100((edge.trust_value ?? 45) - trustPenalty);
        if (SLEAZY_FLIRT_RE.test(`${ev.type} ${ev.evidence}`)) {
          edge.trust_locked = true;
          edge.trust_unlock_progress = 0;
          notes.push(`${entity.name}因轻浮讨好锁信`);
        } else if (!isRupturedNow()) {
          edge.crisis_strikes = (edge.crisis_strikes ?? 0) + 1;
          strikeCountedThisRound = true;
          edge.emotion_state = edge.crisis_strikes >= 2 ? 'crisis' : 'cold_war';
          edge.emotion_turns_left = edge.emotion_state === 'cold_war' ? 5 : 0;
          emotionTriggeredThisRound = true;
          notes.push(`${entity.name}越界设防(裂痕${edge.crisis_strikes})`);
        }
        if (ev.evidence.trim()) reasons.push(`越界(${ev.evidence.trim()})`);
      } else if (ev.axis === 'mood' && !isRupturedNow()) {
        const t = `${ev.type} ${ev.evidence}`;
        if (/吃醋|嫉妒|醋意|偏心/.test(t)) {
          if (edge.emotion_state !== 'jealous') {
            edge.emotion_state = 'jealous';
            edge.emotion_turns_left = 3;
            emotionTriggeredThisRound = true;
            notes.push(`${entity.name}进入吃醋态(3轮)`);
          }
        } else if (/独处|静一静|回避|退缩/.test(t)) {
          edge.emotion_state = 'solitude';
          edge.emotion_turns_left = 3;
          emotionTriggeredThisRound = true;
          notes.push(`${entity.name}进入独处缓冲(3轮)`);
        } else if (/冷战|冷处理|赌气/.test(t)) {
          edge.emotion_state = 'cold_war';
          edge.emotion_turns_left = 5;
          emotionTriggeredThisRound = true;
          notes.push(`${entity.name}进入冷战(5轮)`);
        }
      } else if (ev.axis === 'affection' && ev.strength) {
        const base = Object.hasOwn(AFFECTION_PTS, ev.strength) ? AFFECTION_PTS[ev.strength] : 0;
        if (base > 0) {
          const isDrop =
            AFFECTION_DROP_TYPES.has(ev.type) ||
            AFFECTION_DROP_RE.test(ev.type) ||
            H3_BOUNDARY_RE.test(ev.type);
          if (isDrop) {
            affTouched = true;
            hadNegativeThisRound = true;
            affDrop += base * factor.sens;
            edge.trust_value = clamp100((edge.trust_value ?? 45) - Math.ceil(base));
            edge.repeat_affection_streak = 0;
          } else if (!isRupturedNow()) {
            affTouched = true;
            hadSincerePositiveThisRound = true;
            // 同质套路边际递减（连续 ≥3 轮同类日常套路正向加分折半）
            const normType = ev.type.trim() || '日常互动';
            if (edge.last_affection_type === normType) {
              edge.repeat_affection_streak = (edge.repeat_affection_streak ?? 1) + 1;
            } else {
              edge.last_affection_type = normType;
              edge.repeat_affection_streak = 1;
            }
            const dimFactor = (edge.repeat_affection_streak ?? 1) >= 3 ? 0.5 : 1.0;
            affGain += base * factor.sens * dimFactor;
            if (!edge.trust_locked) {
              edge.trust_value = clamp100((edge.trust_value ?? 40) + Math.min(4, Math.ceil(base * 0.6)));
            }
          }
          if (ev.evidence.trim()) reasons.push(ev.evidence.trim());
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
        } else if (!isRupturedNow()) {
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
          if (nextTitle === '恋人' || nextTitle === '订婚' || nextTitle === '夫妻') {
            if (isRupturedNow()) {
              notes.push(`${entity.name}破局冻结态拦截名分确立`);
              continue;
            }
            edge.unlocked_milestones = [...new Set([...(edge.unlocked_milestones ?? []), '双向定情'])];
            edge.ever_reached_intimate = true;
            ctx.milestoneDrafts?.push({
              entityId: entity.entity_id,
              entityName: entity.name,
              summary: `与主角确立「${nextTitle}」关系：${ev.evidence.trim()}`,
              pin: true,
            });
            edge.formal_title = nextTitle;
            reasons.push(`名分→${nextTitle}`);
          } else {
            if (isRupturedNow()) {
              notes.push(`${entity.name}破局冻结态拦截名分变更(${nextTitle})`);
              continue;
            }
            edge.formal_title = nextTitle;
            reasons.push(`名分→${nextTitle}`);
          }
        }
      } else if (ev.axis === 'tags' && ev.tags?.length) {
        const cleaned = ev.tags.filter((t) => VALID_TAGS.has(t));
        if (cleaned.length > 0) {
          edge.tags = [...new Set([...(edge.tags ?? []), ...cleaned])].slice(-5);
        }
      }
    }

    // 2.5 轻浮锁信解锁进度 + 有限周期情绪态自然推进与期满清除（每轮自然递减防静默死锁，跳过本轮新触发）
    if (edge.trust_locked && hadSincerePositiveThisRound && !hadNegativeThisRound) {
      const isCrisisRescue = list.some((e) => /危机|相救|护住|解围/.test(`${e.type} ${e.evidence}`));
      edge.trust_unlock_progress = (edge.trust_unlock_progress ?? 0) + (isCrisisRescue ? 3 : 1);
      if (edge.trust_unlock_progress >= 3) {
        edge.trust_locked = false;
        edge.trust_unlock_progress = 0;
        notes.push(`${entity.name}恢复信任（锁信解除）`);
      }
    }
    if (
      !reconciledThisRound &&
      !emotionTriggeredThisRound &&
      !isRupturedNow() &&
      (edge.emotion_state === 'cold_war' ||
        edge.emotion_state === 'jealous' ||
        edge.emotion_state === 'solitude')
    ) {
      if (edge.emotion_state === 'cold_war' && list.length > 0 && !hadSincerePositiveThisRound) {
        edge.trust_value = clamp100((edge.trust_value ?? 40) - 1);
      }
      const left = Math.max(0, (edge.emotion_turns_left ?? 1) - 1);
      edge.emotion_turns_left = left;
      if (left === 0) {
        edge.emotion_state = 'normal';
        notes.push(`${entity.name}情绪期满自然平复`);
      }
    }

    // 3. 好感落值（先夹涨桶，再相抵；增量攀升受卡点门控防纯数值刷满）
    if (affTouched) {
      const cur = edge.affection_value ?? 0;
      const dayKey = normalizeDailyCapKey(ctx.storyDay, ctx.storyTime);
      const used = edge.affection_daily_key === dayKey ? (edge.affection_daily_gain ?? 0) : 0;
      const cappedGain = Math.min(
        affGain,
        AFFECTION_ROUND_CAP,
        Math.max(0, AFFECTION_DAILY_CAP - used),
      );
      let nextAff = clamp100(cur + cappedGain - affDrop);
      if (!initSetAffection && cappedGain > 0) {
        const msCount = (edge.unlocked_milestones ?? []).length;
        const hasFormal = Boolean(edge.formal_title && edge.formal_title !== '无');
        // 朋友(70)→暧昧(71+) 需至少 1 个具名卡点；暧昧(85)→倾心/挚爱(86+) 需 ≥2 卡点或已确立名分
        if (cur <= 70 && nextAff > 70 && msCount < 1 && !hasFormal) {
          nextAff = 70;
          notes.push(`${entity.name}好感触及暧昧卡点上限(70)，需节点事件突破`);
        } else if (cur <= 85 && nextAff > 85 && msCount < 2 && !hasFormal) {
          nextAff = 85;
          notes.push(`${entity.name}好感触及倾心卡点上限(85)，需郑重节点或名分突破`);
        }
      }
      edge.affection_value = nextAff;
      edge.affection_daily_key = dayKey;
      edge.affection_daily_gain = used + cappedGain;
      if (nextAff >= 71) edge.ever_reached_intimate = true;
    }

    // 3.5 T+2 信任危机裂痕缓冲（单轮最多累记一次 strike，防单次越界同时击穿信任阈值直接从 0 跳 2）
    if (!isRupturedNow() && edge.trust_value !== undefined) {
      if (edge.trust_value < trustFloor && hadNegativeThisRound && !strikeCountedThisRound) {
        edge.crisis_strikes = (edge.crisis_strikes ?? 0) + 1;
        strikeCountedThisRound = true;
        edge.emotion_state = 'crisis';
        edge.emotion_turns_left = 0;
        if (edge.crisis_strikes >= 2) {
          notes.push(`${entity.name}关系裂痕已达摊牌临界（trust=${edge.trust_value}）`);
        }
      } else if (
        !hadNegativeThisRound &&
        !strikeCountedThisRound &&
        hadSincerePositiveThisRound &&
        edge.trust_value >= trustFloor + 12 &&
        (edge.emotion_state === 'crisis' || (edge.crisis_strikes ?? 0) > 0)
      ) {
        edge.crisis_strikes = 0;
        if (edge.emotion_state === 'crisis') edge.emotion_state = 'normal';
      }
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

    // 4. 情欲时间回落 + 地板截断（独立衰减锚点，不篡改 last_interaction_day）
    let elapsedDays = 0;
    const decayAnchor = edge.last_desire_decay_day ?? edge.last_interaction_day;
    if (ctx.storyDay !== null && decayAnchor != null && ctx.storyDay > decayAnchor) {
      elapsedDays = ctx.storyDay - decayAnchor;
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
      if (ctx.storyDay !== null) edge.last_desire_decay_day = ctx.storyDay;
    }
    if (ctx.storyDay !== null && (affTouched || desTouched)) {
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
  const low = clean.toLowerCase();
  if (
    clean === 'PLAYER' ||
    clean === '主角' ||
    clean === '玩家' ||
    clean === '你' ||
    (playerName?.trim() && low === playerName.trim().toLowerCase())
  ) {
    return 'PLAYER';
  }
  const hit = entities.find(
    (e) =>
      e.status !== 'unintroduced' &&
      e.status !== 'archived' &&
      e.status !== 'deceased' &&
      (e.entity_id === clean ||
        e.name.toLowerCase() === low ||
        e.aliases.some((a) => a.toLowerCase() === low)),
  );
  return hit ? hit.entity_id : null;
}

const SOCIAL_PLACEHOLDER_RE =
  /^(未知|不明|不详|待定|未提及|无|没有|暂无|无变化|不变|同上|略|—|none|null)[。．.!！\s]*$/i;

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

  const entityById = new Map(entities.map((e) => [e.entity_id, e]));
  const isBlockedInOffscreen = (id: string): boolean => {
    if (!ctx.isOffscreen || id === 'PLAYER') return false;
    const ent = entityById.get(id);
    if (!ent) return true;
    if (ent.kind === 'faction' && ctx.factionTurnEnabled === false) return true;
    if (ctx.allowedOffscreenIds && ent.kind === 'npc' && !ctx.allowedOffscreenIds.has(id)) return true;
    return false;
  };

  for (const op of ops) {
    const fromId = resolveParticipantId(entities, op.from_name, ctx.playerName);
    const toId = resolveParticipantId(entities, op.to_name, ctx.playerName);
    if (!fromId || !toId || fromId === toId) {
      notes.push(`关系拦截:${op.from_name}→${op.to_name}`);
      continue;
    }
    if (isBlockedInOffscreen(fromId) || isBlockedInOffscreen(toId)) {
      notes.push(`幕后隔离拦截关系:${op.from_name}→${op.to_name}`);
      continue;
    }

    const existedBefore = relations.some((r) => r.from_id === fromId && r.to_id === toId);
    const edge = getOrCreateRelation(relations, fromId, toId);
    if (!existedBefore && ctx.isOffscreen) {
      // 幕后新建的秘密勾结/联盟边强制标 secret，严禁泄露进主 AI 世界书
      edge.visibility = 'secret';
    }
    // 幕后仅允许写入新建/原本即 secret 的关系边定位与摘要；已公开关系边禁止被幕后覆写表面文案防剧透
    const canWriteSurfaceText = !ctx.isOffscreen || edge.visibility === 'secret';
    if (canWriteSurfaceText) {
      if (op.relation_type?.trim() && !SOCIAL_PLACEHOLDER_RE.test(op.relation_type.trim())) {
        edge.relation_type = op.relation_type.trim();
        if (!ctx.isOffscreen) edge.visibility = 'public';
      }
      if (op.summary?.trim() && !SOCIAL_PLACEHOLDER_RE.test(op.summary.trim())) {
        edge.summary = op.summary.trim();
        if (!ctx.isOffscreen) edge.visibility = 'public';
      }
    }
    if (typeof op.trust_delta === 'number' && Number.isFinite(op.trust_delta) && op.trust_delta !== 0) {
      const cur = edge.trust_value ?? 50;
      edge.trust_value = clamp100(cur + Math.max(-25, Math.min(25, op.trust_delta)));
    }

    if (op.add_modifier?.label.trim()) {
      const label = op.add_modifier.label.trim();
      const expiresDay =
        op.add_modifier.ttl_days && ctx.storyDay !== null
          ? ctx.storyDay + op.add_modifier.ttl_days
          : null;
      const existing = edge.modifiers.find((m) => m.label === label);
      const modVis: 'public' | 'secret' = ctx.isOffscreen ? 'secret' : 'public';
      if (existing) {
        existing.polarity = op.add_modifier.polarity;
        existing.intensity = op.add_modifier.intensity;
        existing.source_story_time = ctx.storyTime;
        existing.expires_day = expiresDay;
        existing.unresolved = true;
        if (!ctx.isOffscreen) existing.visibility = 'public';
      } else {
        edge.modifiers.push({
          modifier_id: makeId('mod'),
          label,
          polarity: op.add_modifier.polarity,
          intensity: op.add_modifier.intensity,
          source_story_time: ctx.storyTime,
          expires_day: expiresDay,
          unresolved: true,
          visibility: modVis,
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
      const revExisted = relations.some((r) => r.from_id === toId && r.to_id === fromId);
      const rev = getOrCreateRelation(relations, toId, fromId);
      if (!revExisted && ctx.isOffscreen) {
        rev.visibility = 'secret';
      }
      const canWriteRevSurface = !ctx.isOffscreen || rev.visibility === 'secret';
      if (canWriteRevSurface) {
        if (
          op.relation_type?.trim() &&
          !SOCIAL_PLACEHOLDER_RE.test(op.relation_type.trim()) &&
          !rev.relation_type
        ) {
          rev.relation_type = op.relation_type.trim();
          if (!ctx.isOffscreen) rev.visibility = 'public';
        }
        if (op.summary?.trim() && !SOCIAL_PLACEHOLDER_RE.test(op.summary.trim()) && !rev.summary) {
          rev.summary = op.summary.trim();
          if (!ctx.isOffscreen) rev.visibility = 'public';
        }
      }
      // 双向关系同步镜像信任增量与心结/恩情印记，不再静默丢弃
      if (typeof op.trust_delta === 'number' && Number.isFinite(op.trust_delta) && op.trust_delta !== 0) {
        const curRev = rev.trust_value ?? 50;
        rev.trust_value = clamp100(curRev + Math.max(-25, Math.min(25, op.trust_delta)));
      }
      if (op.add_modifier?.label.trim()) {
        const label = op.add_modifier.label.trim();
        const expiresDay =
          op.add_modifier.ttl_days && ctx.storyDay !== null
            ? ctx.storyDay + op.add_modifier.ttl_days
            : null;
        const existingRev = rev.modifiers.find((m) => m.label === label);
        const modVis: 'public' | 'secret' = ctx.isOffscreen ? 'secret' : 'public';
        if (existingRev) {
          existingRev.polarity = op.add_modifier.polarity;
          existingRev.intensity = op.add_modifier.intensity;
          existingRev.source_story_time = ctx.storyTime;
          existingRev.expires_day = expiresDay;
          existingRev.unresolved = true;
          if (!ctx.isOffscreen) existingRev.visibility = 'public';
        } else {
          rev.modifiers.push({
            modifier_id: makeId('mod'),
            label,
            polarity: op.add_modifier.polarity,
            intensity: op.add_modifier.intensity,
            source_story_time: ctx.storyTime,
            expires_day: expiresDay,
            unresolved: true,
            visibility: modVis,
          });
        }
      }
      if (op.resolve_modifier_label?.trim()) {
        const targetLabel = op.resolve_modifier_label.trim();
        const hitRev = rev.modifiers.find(
          (m) => m.unresolved && (m.label === targetLabel || m.label.includes(targetLabel)),
        );
        if (hitRev) hitRev.unresolved = false;
      }
      if (!(ctx.isOffscreen && fromId === 'PLAYER')) {
        rev.last_interaction_day = ctx.storyDay ?? rev.last_interaction_day;
      }
    }
  }

  return notes;
}

// ── Stage 2 幕后自主情感雷达与确定性结算 ──────────────────────
export interface AutonomousRelationSignal {
  entity_id: string;
  name: string;
  stage: string;
  attachment_style?: AttachmentStyle;
  core_boundary?: string;
  neglect_rounds: number;
  emotion_state: NonNullable<RelationEdge['emotion_state']>;
  crisis_strikes: number;
  unresolved_neg_modifiers: string[];
  directive: string;
}

/** 纯代码计算幕后情感自主驱动信号（0 token，供 Stage 2 Turn 0 雷达提示） */
export function detectAutonomousRelationSignals(
  snapshot: WorldSnapshot,
  offscreenNpcIds: readonly string[],
  stanceEnabled = true,
): AutonomousRelationSignal[] {
  const offSet = new Set(offscreenNpcIds);
  const out: AutonomousRelationSignal[] = [];
  for (const npc of snapshot.entities) {
    if (npc.kind !== 'npc' || npc.status !== 'active' || !offSet.has(npc.entity_id)) continue;
    const edge = snapshot.relations.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER');
    if (!edge) continue;
    const romanceOn = isRomanceActive(npc);
    const highStance = stanceEnabled && (edge.stance_value ?? 0) >= 68;
    if (!romanceOn && !highStance) continue;

    const neglect = edge.neglect_rounds ?? 0;
    const state = edge.emotion_state ?? 'normal';
    const strikes = edge.crisis_strikes ?? 0;
    const negMods = (edge.modifiers ?? [])
      .filter((m) => m.unresolved && m.polarity === 'negative')
      .map((m) => m.label);

    if (state === 'ruptured') continue;
    if (neglect < 3 && state === 'normal' && strikes === 0 && negMods.length < 2) continue;

    let directive = '';
    const hasIgnoredReach = Boolean(
      npc.state.proactive_reach && npc.state.proactive_reach.unanswered_rounds >= 1,
    );
    if (neglect >= 10 && hasIgnoredReach) {
      directive =
        '重度长期失联（≥10 轮且先前主动联系遭无视）：若符合角色性格，允许提交 autonomous_relation_ops(rupture_leave) 留信告别或彻底退回疏远。';
    } else if (strikes >= 2 || state === 'crisis') {
      directive =
        '关系裂痕已达摊牌临界：请通过 proactive_reach 主动找主角当面对质/摊牌（常规矛盾把最终分手或挽回留到正面正文演完）。';
    } else if (neglect >= 6) {
      directive =
        '中度冷落（6~9 轮未互动）：按依恋风格可发出最后试探、转入冷战(cold_war)或独处缓冲(solitude)。';
    } else if (neglect >= 3) {
      directive =
        '轻度冷落（3~5 轮未互动）：按依恋风格可自主决定是否发来一条自然试探消息(proactive_reach)。';
    } else if (negMods.length >= 2) {
      directive = `累计 ${negMods.length} 条未解负向心结：可自主转入冷战/独处缓冲，或主动挑明摊牌。`;
    } else {
      directive = `当前处于「${state}」态：请尊重该情绪态自然演化，勿突然遗忘或无因讨好。`;
    }

    out.push({
      entity_id: npc.entity_id,
      name: npc.name,
      stage: romanceOn ? (edge.affection_stage ?? '认识') : (edge.stance_stage ?? '交好'),
      attachment_style: npc.attachment_style,
      core_boundary: npc.core_boundary,
      neglect_rounds: neglect,
      emotion_state: state,
      crisis_strikes: strikes,
      unresolved_neg_modifiers: negMods.slice(0, 3),
      directive,
    });
  }
  return out.slice(0, 6);
}

/** Stage 2 幕后忽视度推进与自主情绪/分手留信落盘（带严格积累护栏，防情绪化秒分手） */
export function applyAutonomousStage2RelationOps(
  relations: RelationEdge[],
  entities: EntityRecord[],
  ops: readonly AutonomousRelationOpInput[],
  offscreenNpcIds: ReadonlySet<string>,
  ctx: RelationSettlementContext,
): string[] {
  const notes: string[] = [];

  // 1. 幕后活跃的情感线 / 交好以上 NPC 按有效时间步累计忽视轮数（非恋爱情绪递减已由 Stage 1 统一执行，避免同轮双扣）
  const stanceOn = ctx.stanceEnabled !== false;
  const rhythmSteps = Math.max(0, Math.round(ctx.rhythmSteps ?? 1));
  if (rhythmSteps > 0) {
    for (const npc of entities) {
      if (npc.kind !== 'npc' || npc.status !== 'active' || !offscreenNpcIds.has(npc.entity_id)) {
        continue;
      }
      const edge = relations.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER');
      if (!edge || edge.emotion_state === 'ruptured') continue;
      const romanceOn = isRomanceActive(npc);
      if (romanceOn || (stanceOn && npc.romance_mode !== 'blocked' && (edge.stance_value ?? 0) >= 68)) {
        edge.neglect_rounds = (edge.neglect_rounds ?? 0) + rhythmSteps;
      }
    }
  }

  // 2. 应用 Stage 2 提交的自主关系态变动（严格校验资格、屏蔽态与积累护栏）
  for (const op of ops) {
    if (!op.action) continue;
    const npc = findLiveNpc(entities, op.entity_name);
    if (!npc || !offscreenNpcIds.has(npc.entity_id)) continue;
    const edge = relations.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER');
    const romanceOn = isRomanceActive(npc);
    const eligible =
      romanceOn || (stanceOn && npc.romance_mode !== 'blocked' && (edge?.stance_value ?? 0) >= 68);
    if (!edge || !eligible) continue;

    if (op.attachment_style && !npc.attachment_style) npc.attachment_style = op.attachment_style;
    if (op.core_boundary?.trim() && !SOCIAL_PLACEHOLDER_RE.test(op.core_boundary.trim()) && !npc.core_boundary) {
      npc.core_boundary = op.core_boundary.trim();
    }

    if (edge.emotion_state === 'ruptured') continue;

    if (op.action === 'cold_war') {
      edge.emotion_state = 'cold_war';
      edge.emotion_turns_left = 5;
      notes.push(`幕后自主冷战:${npc.name}`);
    } else if (op.action === 'solitude') {
      edge.emotion_state = 'solitude';
      edge.emotion_turns_left = 3;
      notes.push(`幕后自主独处:${npc.name}`);
    } else if (op.action === 'crisis_warning') {
      edge.emotion_state = 'crisis';
      edge.emotion_turns_left = 0;
      edge.crisis_strikes = Math.max(edge.crisis_strikes ?? 0, 1);
      notes.push(`幕后关系裂痕预警:${npc.name}`);
    } else if (op.action === 'ease_mood') {
      if (
        edge.emotion_state === 'cold_war' ||
        edge.emotion_state === 'solitude' ||
        edge.emotion_state === 'jealous'
      ) {
        edge.emotion_state = 'normal';
        edge.emotion_turns_left = 0;
        notes.push(`幕后情绪平复:${npc.name}`);
      }
    } else if (op.action === 'rupture_leave') {
      const neglect = edge.neglect_rounds ?? 0;
      const ignoredReach = Boolean(npc.state.proactive_reach && npc.state.proactive_reach.unanswered_rounds >= 1);
      // 严守“长期彻底失联(≥10轮且主动试探被无视)”才允许幕后留信离开，否则自动降级为裂痕摊牌预警，把分手一幕留到正面正文
      if (neglect >= 10 && ignoredReach) {
        const prevTitle =
          edge.formal_title && edge.formal_title !== '无'
            ? edge.formal_title
            : romanceOn
              ? edge.affection_stage
              : edge.stance_stage;
        if (prevTitle) edge.former_title = prevTitle;
        edge.formal_title = '无';
        edge.emotion_state = 'ruptured';
        edge.emotion_turns_left = 0;
        edge.crisis_strikes = 0;
        edge.trust_value = Math.min(edge.trust_value ?? 15, 10);
        if (romanceOn && edge.affection_value !== undefined) {
          edge.affection_value = Math.min(edge.affection_value, 28);
          edge.affection_stage = stageForValue(edge.affection_value, AFFECTION_STAGES);
          pushPoint(
            edge,
            'affection',
            edge.affection_value,
            edge.affection_stage,
            `长期失联主动告别(${op.reason || '彻底失望离开'})`,
            ctx,
          );
        } else if (!romanceOn && edge.stance_value !== undefined) {
          edge.stance_value = Math.min(edge.stance_value, 12);
          edge.stance_stage = stageForValue(edge.stance_value, STANCE_STAGES);
        }
        const leaveDesc = romanceOn ? '主动告别并断联' : '失望断交并疏远';
        notes.push(`幕后长期失联${leaveDesc}:${npc.name}(失联${neglect}轮)`);
        ctx.milestoneDrafts?.push({
          entityId: npc.entity_id,
          entityName: npc.name,
          summary: `${npc.name}因长期失联（连续${neglect}轮未得回应）${leaveDesc}：${op.reason || '彻底失望离开'}`,
          pin: true,
        });
      } else {
        edge.emotion_state = 'crisis';
        edge.emotion_turns_left = 0;
        edge.crisis_strikes = Math.max(edge.crisis_strikes ?? 0, 2);
        notes.push(`幕后分手拦截→转为正面摊牌预警:${npc.name}(失联仅${neglect}轮，须当面摊牌)`);
      }
    }
  }

  return notes;
}
