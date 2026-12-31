import { isCalendarDayMode, parseClockMinutes, parseStoryDay, type ThreadRecord } from '@/storage/schema';

// 时辰取中点（子时 00:00、丑时 02:00），仅用于按时长估算跨日。
const SHICHEN = ['子时', '丑时', '寅时', '卯时', '辰时', '巳时', '午时', '未时', '申时', '酉时', '戌时', '亥时'];

function storyMinutes(text: string): number | null {
  const clock = text.match(/(?<!\d)\d{1,2}:\d{2}(?!\d)/);
  if (clock) return parseClockMinutes(clock[0]);
  const index = SHICHEN.findIndex((name) => text.includes(name));
  return index < 0 ? null : index * 120;
}

/** 明示日期优先。其他历法只累计跨过的自然日，不推测月长或闰年。 */
export function advanceStoryDay({
  storyTime, prevStoryTime = '', prevStoryDay, daysElapsed, timeSpanHours,
}: {
  storyTime: string;
  prevStoryTime?: string;
  prevStoryDay: number | null;
  daysElapsed?: number | null;
  timeSpanHours?: number | null;
}): number | null {
  const explicit = parseStoryDay(storyTime, null);
  if (explicit !== null) return explicit;
  if (prevStoryDay === null && !storyTime.trim() && daysElapsed == null && timeSpanHours == null) return null;

  const base = prevStoryDay ?? 1;
  if (typeof daysElapsed === 'number' && Number.isFinite(daysElapsed) && daysElapsed >= 0) {
    return base + Math.min(36_500, Math.trunc(daysElapsed));
  }
  if (typeof timeSpanHours === 'number' && Number.isFinite(timeSpanHours) && timeSpanHours > 0) {
    const prevMinutes = storyMinutes(prevStoryTime);
    const crossedDays = prevMinutes !== null && storyMinutes(storyTime) !== null
      ? Math.max(0, Math.floor((prevMinutes + timeSpanHours * 60) / 1440))
      : Math.floor(timeSpanHours / 24);
    return base + crossedDays;
  }
  return base;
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
