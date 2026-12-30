import type { EntityRecord, ManualPhysiologyPatch, PhysiologyEventInput, PhysiologyMeta } from '@/storage/schema';

export const PROTECTION_FACTOR: Record<string, number> = {
  无: 1.0,
  体外射精: 0.25,
  避孕套: 0.05,
  安全套: 0.05,
  短效避孕药: 0.03,
  紧急避孕药: 0.15,
  宫内节育器: 0.01,
  结扎: 0.0,
};

export const PROTECTION_LABELS = Object.keys(PROTECTION_FACTOR);

function computePhase(cycleDay: number, cycleLen: number): string {
  const ovulation = Math.max(10, cycleLen - 14);
  if (cycleDay <= 5) return '月经期';
  if (cycleDay < ovulation - 1) return '卵泡期';
  if (cycleDay <= ovulation + 1) return '排卵期';
  return '黄体期';
}

/** 玩家手动校准女性生理状态（与后续时间推进、6 周疑似、自然断奶完全共用同一套锚点语义） */
export function applyManualPhysiologyPatch(
  current: PhysiologyMeta | undefined,
  patch: ManualPhysiologyPatch,
  storyDay: number | null,
): PhysiologyMeta | undefined {
  if (patch.mode === 'clear') return undefined;
  if (patch.mode === 'inapplicable') {
    return { applicable: false, awareness: '未知', last_checked_day: storyDay };
  }
  const cycleLen = current?.cycle_length_days ?? 28;
  if (patch.mode === 'cycle' || patch.mode === 'ovulation') {
    const cycleDay = patch.mode === 'ovulation'
      ? Math.max(10, cycleLen - 14)
      : Math.max(1, Math.min(cycleLen, current?.conception_day == null && current?.lactation_month === undefined ? (current?.cycle_day ?? 7) : 7));
    return {
      applicable: true,
      cycle_length_days: cycleLen,
      cycle_day: cycleDay,
      phase: computePhase(cycleDay, cycleLen),
      awareness: '未知',
      last_checked_day: storyDay,
      ...(current?.protection ? { protection: current.protection } : {}),
    };
  }
  if (patch.mode === 'pregnant') {
    const weeks = Math.max(0, Math.min(42, Math.round(patch.weeks ?? 0)));
    const awareness = patch.awareness ?? '未知';
    return {
      applicable: true,
      cycle_length_days: cycleLen,
      cycle_day: 1,
      conception_day: storyDay !== null ? storyDay - weeks * 7 : 0,
      conception_unanchored: storyDay === null,
      pregnancy_week: weeks,
      phase: `孕${weeks}周`,
      awareness,
      last_checked_day: storyDay,
    };
  }
  const months = Math.max(0, Math.min(36, Math.round((patch.months ?? 0) * 10) / 10));
  const days = Math.min(1080, Math.round(months * 30));
  return {
    applicable: true,
    cycle_length_days: cycleLen,
    cycle_day: 1,
    lactation_month: months,
    lactation_days: days,
    phase: `哺乳期${months}月`,
    awareness: '已确认',
    last_checked_day: storyDay,
  };
}

function baseConceptionProbability(cycleDay: number, cycleLen: number): number {
  const ovulation = Math.max(10, cycleLen - 14);
  const diff = Math.abs(cycleDay - ovulation);
  if (diff === 0) return 0.3;
  if (diff === 1) return 0.24;
  if (diff === 2) return 0.15;
  if (diff <= 4) return 0.06;
  return 0.01;
}

function cloneOrInitMeta(entity: EntityRecord, rng: () => number): PhysiologyMeta {
  if (entity.physiology) {
    return structuredClone(entity.physiology);
  }
  const cycleLen = 26 + Math.floor(rng() * 7);
  return {
    applicable: true,
    cycle_length_days: cycleLen,
    cycle_day: 1 + Math.floor(rng() * cycleLen),
    awareness: '未知',
    last_checked_day: null,
  };
}

function findActiveNpcForPhysiology(
  entities: readonly EntityRecord[],
  ref: string,
): EntityRecord | undefined {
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

/** 女性生理监测结算：按剧情日推进周期/孕周/哺乳期，代码查表掷骰判定受孕（不原地污染旧 PhysiologyMeta 引用） */
export function applyPhysiologyEvents(
  entities: EntityRecord[],
  events: PhysiologyEventInput[],
  storyDay: number | null,
  rng: () => number = Math.random,
): string[] {
  const notes: string[] = [];
  const grouped = new Map<string, PhysiologyEventInput[]>();
  for (const ev of events) {
    if (ev.kind === 'ignore') continue;
    const entity = findActiveNpcForPhysiology(entities, ev.entity_name);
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
      entity.status === 'archived'
    ) {
      continue;
    }
    const list = grouped.get(entity.entity_id) ?? [];
    if (!entity.physiology && list.length === 0) continue;

    // 1. 先处理 init / applicable（男性角色默认不自动初始化女性生理追踪，除非显式 init applicable=true）
    const initEv = list.find((e) => e.kind === 'init');
    if (!entity.physiology && entity.gender === 'male' && initEv?.applicable !== true) {
      continue;
    }

    const meta = cloneOrInitMeta(entity, rng);

    const cycleLen = meta.cycle_length_days ?? 28;
    meta.cycle_length_days = cycleLen;
    let cycleDayCalibrated = false;
    if (initEv) {
      if (initEv.applicable !== undefined) meta.applicable = initEv.applicable;
      if (initEv.cycle_day !== undefined) {
        meta.cycle_day = Math.max(1, Math.min(cycleLen, initEv.cycle_day));
        cycleDayCalibrated = true;
        if (meta.conception_day == null && meta.lactation_month === undefined) {
          meta.phase = computePhase(meta.cycle_day, cycleLen);
        }
      }
      if (initEv.protection) meta.protection = initEv.protection;
      if (initEv.awareness) meta.awareness = initEv.awareness;
    }
    if (!meta.applicable) {
      entity.physiology = meta;
      continue;
    }

    // 2. 按剧情日推进周期或孕周（若本轮刚通过 init 明确校正 cycle_day，跳过本轮常规周期 delta 推偏）
    if (storyDay !== null) {
      // 无日历受孕首次进入公历日时，用当前剧情日安全锚定 conception_day，防止 0 → 42 周一夜暴跳
      if (meta.conception_day != null && meta.conception_unanchored) {
        meta.conception_day = storyDay;
        meta.conception_unanchored = false;
        meta.pregnancy_week = meta.pregnancy_week ?? 0;
        meta.phase = `孕${meta.pregnancy_week}周`;
      }
      const prevDay = meta.last_checked_day;
      if (prevDay != null && storyDay > prevDay) {
        const delta = storyDay - prevDay;
        if (meta.conception_day != null) {
          meta.pregnancy_week = Math.max(
            0,
            Math.min(42, Math.floor((storyDay - meta.conception_day) / 7)),
          );
          meta.phase = `孕${meta.pregnancy_week}周`;
          if (meta.pregnancy_week >= 6 && meta.awareness === '未知') {
            meta.awareness = '疑似';
            notes.push(`${entity.name}经期推迟显露早孕体征（知晓→疑似）`);
          }
        } else if (meta.lactation_month !== undefined) {
          // 以精确天数为单一累进源，避免单日推进 delta/30 四舍五入为 0 导致永久卡死
          const nextDays = Math.min(
            1080,
            (meta.lactation_days ?? Math.round(meta.lactation_month * 30)) + delta,
          );
          meta.lactation_days = nextDays;
          meta.lactation_month = Math.min(36, Math.round((nextDays / 30) * 10) / 10);
          if (meta.lactation_month >= 18) {
            meta.lactation_month = undefined;
            meta.lactation_days = undefined;
            meta.cycle_day = 1;
            meta.phase = computePhase(1, cycleLen);
            notes.push(`${entity.name}自然断奶，生理周期恢复`);
          } else {
            // 哺乳满 6 个月后恢复自然周期流转（避免永久卡死在原受孕排卵日 30% 峰值）
            if (meta.lactation_month >= 6 && !cycleDayCalibrated) {
              const curDay = meta.cycle_day ?? 1;
              meta.cycle_day = ((curDay - 1 + delta) % cycleLen) + 1;
            }
            meta.phase = `哺乳期${meta.lactation_month}月`;
          }
        } else if (!cycleDayCalibrated) {
          const curDay = meta.cycle_day ?? 1;
          meta.cycle_day = ((curDay - 1 + delta) % cycleLen) + 1;
          meta.phase = computePhase(meta.cycle_day, cycleLen);
        }
      } else if (!meta.phase) {
        meta.phase =
          meta.conception_day != null
            ? `孕${Math.max(0, Math.min(42, Math.floor((storyDay - meta.conception_day) / 7)))}周`
            : meta.lactation_month !== undefined
              ? `哺乳期${meta.lactation_month}月`
              : computePhase(meta.cycle_day ?? 1, cycleLen);
      }
      meta.last_checked_day = storyDay;
    } else if (!meta.phase) {
      meta.phase =
        meta.conception_day != null
          ? `孕${meta.pregnancy_week ?? 0}周`
          : meta.lactation_month !== undefined
            ? `哺乳期${meta.lactation_month}月`
            : computePhase(meta.cycle_day ?? 1, cycleLen);
    }

    // 3. 处理性行为 / 受孕判定（跨楼持久化 last_intercourse_day：同一剧情日只判一次，多次加成封顶 ×1.3）
    let judgedToday =
      storyDay !== null &&
      meta.last_intercourse_day != null &&
      meta.last_intercourse_day === storyDay;
    // 同一天有多条 intercourse 事件时，按防护风险最高（PROTECTION_FACTOR 最大）的一条做受孕判定，防止第一条戴套跳过第二条无防护
    const intercourseEvents = list
      .filter((ev) => ev.kind === 'intercourse')
      .map((ev) => {
        const protKey = (ev.protection ?? meta.protection ?? '').trim();
        const factor = protKey && Object.hasOwn(PROTECTION_FACTOR, protKey) ? PROTECTION_FACTOR[protKey] : -1;
        return { ev, protKey, factor };
      })
      .filter((x) => x.factor >= 0)
      .sort((a, b) => b.factor - a.factor || (b.ev.count ?? 1) - (a.ev.count ?? 1));
    const highestRiskIntercourse = intercourseEvents[0];
    let intercourseHandled = false;

    for (const ev of list) {
      if (ev.kind === 'awareness' && ev.awareness) {
        if (meta.conception_day == null) continue;
        meta.awareness = ev.awareness;
        notes.push(`${entity.name}怀孕知晓→${ev.awareness}`);
      } else if (ev.kind === 'birth') {
        if (meta.conception_day == null) continue;
        meta.conception_day = null;
        meta.conception_unanchored = false;
        meta.pregnancy_week = undefined;
        meta.lactation_days = 0;
        meta.lactation_month = 0;
        // 分娩后重置周期锚点至第 1 天，避免残留受孕时的排卵日
        meta.cycle_day = 1;
        meta.awareness = '已确认';
        meta.phase = '哺乳期0月';
        notes.push(`${entity.name}分娩→哺乳期`);
      } else if (ev.kind === 'wean') {
        if (meta.lactation_month === undefined) continue;
        meta.lactation_month = undefined;
        meta.lactation_days = undefined;
        meta.cycle_day = 1;
        meta.phase = computePhase(1, cycleLen);
        notes.push(`${entity.name}断奶→生理周期恢复`);
      } else if (ev.kind === 'intercourse') {
        if (meta.conception_day != null || judgedToday || intercourseHandled || !highestRiskIntercourse) continue;
        intercourseHandled = true;
        const { ev: bestEv, protKey } = highestRiskIntercourse;
        const totalCount = intercourseEvents.reduce((acc, x) => acc + Math.max(1, x.ev.count ?? 1), 0);
        judgedToday = true;
        if (storyDay !== null) meta.last_intercourse_day = storyDay;
        const base = baseConceptionProbability(meta.cycle_day ?? 14, cycleLen);
        const lactationFactor =
          meta.lactation_month !== undefined && meta.lactation_month < 6 ? 0.15 : 1.0;
        const repeatBoost = Math.min(1.3, 1 + Math.max(0, Math.max(bestEv.count ?? 1, totalCount) - 1) * 0.1);
        const prob = Math.min(0.95, base * PROTECTION_FACTOR[protKey] * repeatBoost * lactationFactor);
        const roll = rng();
        if (roll < prob) {
          if (storyDay !== null) {
            meta.conception_day = storyDay;
            meta.conception_unanchored = false;
            meta.pregnancy_week = 0;
            meta.lactation_month = undefined;
            meta.lactation_days = undefined;
            meta.cycle_day = 1;
            meta.awareness = '未知';
            meta.phase = '孕0周';
            notes.push(`${entity.name}触发受孕（本人未知，p=${prob.toFixed(3)}）`);
          } else {
            meta.conception_day = 0;
            meta.conception_unanchored = true;
            meta.pregnancy_week = 0;
            meta.lactation_month = undefined;
            meta.lactation_days = undefined;
            meta.cycle_day = 1;
            meta.awareness = '未知';
            meta.phase = '孕0周';
            notes.push(`${entity.name}触发受孕（无日历锚点，p=${prob.toFixed(3)}）`);
          }
        }
      }
    }

    entity.physiology = meta;
  }

  return notes;
}
