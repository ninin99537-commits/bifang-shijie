import { isCalendarDayMode, type ThreadRecord } from '@/storage/schema';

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
