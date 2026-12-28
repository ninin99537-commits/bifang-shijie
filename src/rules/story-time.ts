import {
  CALENDAR_YMD_RE, isCalendarDayMode, isValidGregorianYmd, parseStoryDay, utcDateToEpochDay, type ThreadRecord,
} from '@/storage/schema';

/** 只有远离 1970 年时才把模型填的小数字当相对偏移，保留早年和负纪元日。 */
export function resolveSafeDay(value: number | null | undefined, day: number | null, time?: string): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const n = Math.trunc(value);
  return day !== null && Math.abs(day) >= 500 && isCalendarDayMode(time, day) && n >= 0 && n < 500 ? day + n : n;
}

const digits = '零一二三四五六七八九';

/** 星期从周一算起，纪元日 0 是周四。裸「周五」取本日或下一个周五。 */
function weekdayDate(text: string, day: number): number | null {
  const match = text.match(/(本|这|下下|下)?个?(?:周|星期|礼拜)([一二三四五六日天])/);
  if (!match) return null;
  const weekday = ((day + 3) % 7 + 7) % 7;
  const offset = Math.min('一二三四五六日天'.indexOf(match[2]), 6) - weekday;
  const weeks = match[1] === '下下' ? 2 : Number(match[1] === '下' || (!match[1] && offset < 0));
  return day + offset + 7 * weeks;
}

function numeral(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const [tens, units] = text.replace('两', '二').split('十');
  if (units === undefined) return Number([...tens].map((c) => digits.indexOf(c)).join(''));
  return (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
}

export function parseDueDay(label: string | undefined, day: number | null, time?: string): number | null {
  if (!label || /每个?(?:天|日|周|星期|礼拜|月)/.test(label)) return null;
  const parsed = parseStoryDay(label);
  if (CALENDAR_YMD_RE.test(label)) return parsed;
  if (parsed !== null) return resolveSafeDay(parsed, day, time);
  if (day === null) return null;
  const md = label.match(/(\d{1,2})月(\d{1,2})[日号]?/);
  if (md) {
    if (!isCalendarDayMode(time, day)) return null;
    const today = new Date(day * 86_400_000);
    const m = Number(md[1]), d = Number(md[2]);
    const month = today.getUTCMonth() + 1;
    const nextYear = m < month || (m === month && d < today.getUTCDate());
    const year = today.getUTCFullYear() + Number(nextYear);
    return isValidGregorianYmd(year, m, d) ? utcDateToEpochDay(year, m, d) : null;
  }
  if (/今天|今日|今晚|今早/.test(label)) return day;
  if (/明天|明日|明晚|明早|次日/.test(label)) return day + 1;
  if (/后天/.test(label)) return day + 2;
  const relative = label.match(/(\d+|[一二两三四五六七八九十]{1,3})\s*[天日](?:后|内)?/);
  if (relative) return day + numeral(relative[1]);
  return isCalendarDayMode(time, day) ? weekdayDate(label, day) : null;
}

/** 只读取明确的钟点。取时段末端，「下午四点到五点」的后半句承接下午。 */
export function parseClockMinutes(text: string, period = ''): number | null {
  const clock = /(?<![\d:：])(?:(凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|晚)\s*)?(\d{1,2}|[零一二两三四五六七八九十]{1,3})(?:[:：]([0-5]\d)(?:[:：][0-5]\d)?(?![\d:：])|[点时](?!间|候)(半|一刻|三刻|[\d零一二两三四五六七八九十]{1,3}分?)?)/g;
  let result: number | null = null;
  for (const [, part, hours, mm, cn] of text.matchAll(clock)) {
    period = part ?? period;
    let hour = numeral(hours);
    const minute = cn === '半' ? 30 : cn === '一刻' ? 15 : cn === '三刻' ? 45
      : numeral((mm ?? cn ?? '0').replace(/分$/, ''));
    if (/下午|傍晚|晚/.test(period) && hour < 12) hour += 12;
    if (period === '中午' && hour < 6) hour += 12;
    if (period === '凌晨' && hour === 12) hour = 0;
    result = hour < 24 && minute < 60 ? hour * 60 + minute : null;
  }
  return result;
}

/** 相对日期只在立约或改期时锚定。备选日取最晚的完整选项，不能把前一项的钟点搬到另一日。 */
export function promiseDeadline(
  label: string | undefined, day: number | null, time: string, numericDay: number | null = null,
): Pick<ThreadRecord, 'due_day' | 'due_minute' | 'due_label'> {
  const options = (label ?? '').split(/或者?/).map((part, index, parts) => {
    const terms = part.split(/最晚|最迟|宽限到|宽限至|截止到?|[至到](?=\s*(?:本|下|周|星期|[今明][天日早晚]|次日|后天|第|\d+[-年月/]))/);
    const end = terms.pop()!;
    let date = parseDueDay(end, day, time);
    // 「下午四点或五点」只省略了第二个钟点所属的日期和时段。
    const prior = terms.join(' ') || (index > 0 && parseClockMinutes(end) !== null ? parts[index - 1] : '');
    const period = date === null ? prior.match(/凌晨|清晨|早上?|上午|中午|下午|傍晚|晚上?/g)?.at(-1) : undefined;
    date ??= parseDueDay(prior, day, time) ?? numericDay;
    let minute = /左右|前后|以后|之后|大约|大概/.test(end) ? null : parseClockMinutes(end, period);
    // 只给最后一项加明示宽限，避免「四点，宽限一小时，最晚五点」重复加一小时。
    const grace = end.match(/宽限\s*(半|\d+|[一二两三四五六七八九十]{1,3})\s*(分钟|小时)/);
    if (grace && date !== null && minute !== null) {
      const amount = grace[1] === '半' ? 0.5 : numeral(grace[1]);
      minute += Math.ceil(amount * (grace[2] === '小时' ? 60 : 1));
      date += Math.floor(minute / 1440);
      minute %= 1440;
    }
    return { due_day: date, due_minute: minute, due_label: label };
  });
  return options.sort((a, b) => (b.due_day ?? Infinity) - (a.due_day ?? Infinity)
    || (b.due_minute ?? 1440) - (a.due_minute ?? 1440))[0];
}
