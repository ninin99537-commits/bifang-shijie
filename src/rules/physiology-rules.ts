import type { EntityRecord, PhysiologyEventInput, PhysiologyMeta } from '@/storage/schema';

const PROTECTION_FACTOR: Record<string, number> = {
  无: 1.0,
  体外射精: 0.25,
  避孕套: 0.05,
  安全套: 0.05,
  短效避孕药: 0.03,
  紧急避孕药: 0.15,
  宫内节育器: 0.01,
  结扎: 0.0,
};

function computePhase(cycleDay: number, cycleLen: number): string {
  const ovulation = Math.max(10, cycleLen - 14);
  if (cycleDay <= 5) return '月经期';
  if (cycleDay < ovulation - 1) return '卵泡期';
  if (cycleDay <= ovulation + 1) return '排卵期';
  return '黄体期';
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

function ensureMeta(entity: EntityRecord, rng: () => number): PhysiologyMeta {
  if (!entity.physiology) {
    // 首次建档随机锁定 26~32 天周期长度
    const cycleLen = 26 + Math.floor(rng() * 7);
    entity.physiology = {
      applicable: true,
      cycle_length_days: cycleLen,
      cycle_day: 1 + Math.floor(rng() * cycleLen),
      awareness: '未知',
      last_checked_day: null,
      warnings: [],
    };
  }
  return entity.physiology;
}

/** 女性生理监测纯函数：按剧情日推进周期/孕周/哺乳期，代码查表掷骰判定受孕 */
export function applyPhysiologyEvents(
  entities: EntityRecord[],
  events: PhysiologyEventInput[],
  storyDay: number | null,
  rng: () => number = Math.random,
): string[] {
  const notes: string[] = [];
  const grouped = new Map<string, PhysiologyEventInput[]>();
  for (const ev of events) {
    const list = grouped.get(ev.entity_name) ?? [];
    list.push(ev);
    grouped.set(ev.entity_name, list);
  }

  for (const entity of entities) {
    if (entity.kind !== 'npc' || entity.status === 'deceased') continue;
    const list = grouped.get(entity.name) ?? [];
    if (!entity.physiology && list.length === 0) continue;

    const meta = ensureMeta(entity, rng);
    const warnings: string[] = [];

    // 1. 先处理 init / applicable
    const initEv = list.find((e) => e.kind === 'init');
    if (initEv) {
      if (initEv.applicable !== undefined) meta.applicable = initEv.applicable;
      if (initEv.cycle_day !== undefined) meta.cycle_day = initEv.cycle_day;
      if (initEv.protection) meta.protection = initEv.protection;
      if (initEv.awareness) meta.awareness = initEv.awareness;
    }
    if (!meta.applicable) {
      meta.warnings = [];
      continue;
    }

    const cycleLen = meta.cycle_length_days ?? 28;
    meta.cycle_length_days = cycleLen;

    // 2. 按剧情日推进周期或孕周
    if (storyDay !== null) {
      const prevDay = meta.last_checked_day;
      if (prevDay != null && storyDay > prevDay) {
        const delta = storyDay - prevDay;
        if (meta.conception_day != null) {
          meta.pregnancy_week = Math.min(42, Math.floor((storyDay - meta.conception_day) / 7));
          meta.phase = `孕${meta.pregnancy_week}周`;
        } else if (meta.lactation_month !== undefined) {
          meta.lactation_month = Math.round((meta.lactation_month + delta / 30) * 10) / 10;
          meta.phase = `哺乳期${meta.lactation_month}月`;
        } else {
          const curDay = meta.cycle_day ?? 1;
          meta.cycle_day = ((curDay - 1 + delta) % cycleLen) + 1;
          meta.phase = computePhase(meta.cycle_day, cycleLen);
        }
      } else if (!meta.phase) {
        meta.phase =
          meta.conception_day != null
            ? `孕${Math.max(0, Math.floor((storyDay - meta.conception_day) / 7))}周`
            : computePhase(meta.cycle_day ?? 1, cycleLen);
      }
      meta.last_checked_day = storyDay;
    }

    // 3. 处理性行为 / 受孕判定（同一剧情日只判一次，多次加成封顶 ×1.3）
    let judgedToday = false;
    for (const ev of list) {
      if (ev.kind === 'awareness' && ev.awareness) {
        meta.awareness = ev.awareness;
        notes.push(`${entity.name}怀孕知晓→${ev.awareness}`);
      } else if (ev.kind === 'birth') {
        meta.conception_day = null;
        meta.pregnancy_week = undefined;
        meta.lactation_month = 0;
        meta.awareness = '已确认';
        meta.phase = '哺乳期0月';
        notes.push(`${entity.name}分娩→哺乳期`);
      } else if (ev.kind === 'intercourse') {
        if (meta.conception_day != null || judgedToday) continue;
        const protKey = (ev.protection ?? '').trim();
        if (!protKey || !Object.hasOwn(PROTECTION_FACTOR, protKey)) {
          warnings.push(`防护缺失或无法识别（"${protKey || '空'}"），已跳过受孕判定`);
          continue;
        }
        judgedToday = true;
        const base = baseConceptionProbability(meta.cycle_day ?? 14, cycleLen);
        const repeatBoost = Math.min(1.3, 1 + Math.max(0, (ev.count ?? 1) - 1) * 0.1);
        const prob = Math.min(0.95, base * PROTECTION_FACTOR[protKey] * repeatBoost);
        const roll = rng();
        if (roll < prob && storyDay !== null) {
          meta.conception_day = storyDay;
          meta.pregnancy_week = 0;
          meta.awareness = '未知';
          meta.phase = '孕0周';
          notes.push(`${entity.name}触发受孕（本人未知，p=${prob.toFixed(3)}）`);
        }
      }
    }

    meta.warnings = warnings;
  }

  return notes;
}
