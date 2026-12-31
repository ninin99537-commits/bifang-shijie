import { isCalendarDayMode, parseClockMinutes, parseStoryDay, type ThreadRecord, type WorldSnapshot } from '@/storage/schema';

// 时辰取中点（子时 00:00、丑时 02:00），仅用于按时长估算跨日。
const SHICHEN = ['子时', '丑时', '寅时', '卯时', '辰时', '巳时', '午时', '未时', '申时', '酉时', '戌时', '亥时'];

export function storyMinutes(text: string): number | null {
  const clock = text.match(/(?<!\d)\d{1,2}:\d{2}(?!\d)/);
  if (clock) return parseClockMinutes(clock[0]);
  const index = SHICHEN.findIndex((name) => text.includes(name));
  return index < 0 ? null : index * 120;
}

export function sameDayClockRegressed(previous: string, next: string): boolean {
  const before = parseStoryDay(previous);
  const after = parseStoryDay(next);
  if (before !== after) return false;
  if (before === null) {
    const datePart = (s: string) => s.replace(/(?:\d{1,2}:\d{2}(?::\d{2})?|[子丑寅卯辰巳午未申酉戌亥]时)$/, '').trim();
    const date = datePart(previous);
    if (!date || date !== datePart(next)) return false;
  }
  const from = storyMinutes(previous), to = storyMinutes(next);
  return from !== null && to !== null && to < from;
}

interface StoryStep {
  storyTime: string;
  prevStoryTime?: string;
  prevStoryDay: number | null;
  daysElapsed?: number | null;
  timeSpanHours?: number | null;
}

function elapsedDays({ daysElapsed, timeSpanHours, prevStoryTime = '', storyTime }: StoryStep): number {
  if (typeof daysElapsed === 'number' && Number.isFinite(daysElapsed) && daysElapsed >= 0) {
    return Math.min(36_500, Math.trunc(daysElapsed));
  }
  if (typeof timeSpanHours === 'number' && Number.isFinite(timeSpanHours) && timeSpanHours > 0) {
    const prevMinutes = storyMinutes(prevStoryTime);
    return prevMinutes !== null && storyMinutes(storyTime) !== null
      ? Math.max(0, Math.floor((prevMinutes + timeSpanHours * 60) / 1440))
      : Math.floor(timeSpanHours / 24);
  }
  return 0;
}

/** 明示日期决定新坐标。首次获知公历日期时，只把实际跨过的自然日计入剧情。 */
export function resolveStoryStep(input: StoryStep) {
  const { storyTime, prevStoryTime, prevStoryDay: prev, daysElapsed, timeSpanHours } = input;
  const elapsed = elapsedDays(input);
  const unknown = prev === null && !storyTime.trim() && daysElapsed == null && timeSpanHours == null;
  const storyDay = unknown ? null : parseStoryDay(storyTime, (prev ?? 1) + elapsed);
  const calendarShift = prev !== null && storyDay !== null && parseStoryDay(storyTime) !== null &&
    isCalendarDayMode(prevStoryTime, prev) !== isCalendarDayMode(storyTime, storyDay)
    ? storyDay - prev - elapsed : undefined;
  const dayAdvanced = prev === null || storyDay === null || calendarShift !== undefined
    ? elapsed : Math.max(0, storyDay - prev);
  return { storyDay, dayAdvanced, calendarShift };
}

export function advanceStoryDay(input: StoryStep): number | null {
  return resolveStoryStep(input).storyDay;
}

/** 只平移本轮工作副本中的绝对日，周期、持续天数、原始记忆与旧版本不动。 */
export function rebaseSnapshotDays(snap: WorldSnapshot, shift: number, time: string): void {
  if (snap.last_faction_turn_day != null) snap.last_faction_turn_day += shift;
  if (snap.last_major_change_day != null) snap.last_major_change_day += shift;
  if (snap.weather_day != null) snap.weather_day += shift;
  if (snap.protagonist?.status_until_day != null) snap.protagonist.status_until_day += shift;
  for (const m of snap.metrics) if (m.last_burst_day != null) m.last_burst_day += shift;
  for (const t of snap.threads) {
    if (t.due_day != null && (!isCalendarDayMode(time, null) || !isCalendarDayMode(t.last_progress_time, null))) {
      t.due_day += shift;
      t.last_progress_time = time;
    }
    if (t.ended_day != null) t.ended_day += shift;
  }
  for (const r of snap.rumors) {
    r.earliest_reveal_day += shift;
    if (r.created_day != null) r.created_day += shift;
  }
  for (const r of snap.relations) {
    for (const key of ['stance_daily_key', 'affection_daily_key'] as const) {
      const day = r[key];
      if (day && /^-?\d+$/.test(day)) r[key] = String(Number(day) + shift);
    }
    if (r.last_interaction_day != null) r.last_interaction_day += shift;
    if (r.last_stance_decay_day != null) r.last_stance_decay_day += shift;
    if (r.last_desire_decay_day != null) r.last_desire_decay_day += shift;
    for (const m of r.modifiers ?? []) if (m.expires_day != null) m.expires_day += shift;
  }
  for (const e of snap.entities) {
    if (e.last_mentioned_day != null) e.last_mentioned_day += shift;
    if (e.revealed_at_day != null) e.revealed_at_day += shift;
    const p = e.physiology;
    if (!p) continue;
    if (p.last_checked_day != null) p.last_checked_day += shift;
    if (p.conception_day != null && !p.conception_unanchored) p.conception_day += shift;
    if (p.last_intercourse_day != null) p.last_intercourse_day += shift;
  }
}

/** 只有远离 1970 年时才把模型填的小数字当相对偏移，保留早年和负纪元日。 */
export function resolveSafeDay(value: number | null | undefined, day: number | null, time?: string): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const n = Math.trunc(value);
  return day !== null && Math.abs(day) >= 500 && isCalendarDayMode(time, day) && n >= 0 && n < 500 ? day + n : n;
}

export function promiseDeadline(
  input: Partial<Pick<ThreadRecord, 'due_day' | 'due_minute' | 'due_label'>>,
  day: number | null,
  time: string,
): Pick<ThreadRecord, 'due_day' | 'due_minute' | 'due_label'> {
  const due_day = resolveSafeDay(input.due_day, day, time);
  return {
    due_day,
    due_minute: due_day === null ? null : input.due_minute ?? null,
    due_label: input.due_label?.trim() || undefined,
  };
}
