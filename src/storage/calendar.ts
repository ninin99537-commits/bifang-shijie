import { hashText } from './record-integrity';
import type { ThreadRecord } from './schema';

const MONTH_DAYS_NON_LEAP = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** 校验公历年月日是否真实存在（拒绝 2025-02-31 静默顺延） */
export function isValidGregorianYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay = month === 2 ? (isLeap ? 29 : 28) : MONTH_DAYS_NON_LEAP[month - 1];
  return day <= maxDay;
}

/** 构造安全 UTC 纪元日（修复 JS Date.UTC 对 0~99 年强制加 1900 的百年偏移坑，超界返回 NaN 供上游过滤） */
export function utcDateToEpochDay(year: number, month: number, day: number): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  const ms = d.getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : Number.NaN;
}

export const CALENDAR_YMD_RE = /(?<!\d)(\d{3,6})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/;
const STORY_DAY_RE = /(?:第\s*(\d+)\s*[天日]|\bday\s*(\d+)\b(?!:\d{2}))/i;
const DAY_INPUT_RE = new RegExp('^(?:' + CALENDAR_YMD_RE.source + '日?|' + STORY_DAY_RE.source + ')$', 'i');
const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const HAS_WEEKDAY_RE = /星期[一二三四五六日天]|周[一二三四五六日天]|礼拜[一二三四五六日天]|\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/i;
/** 仅在明确为 1900~2100 现代公历且原文未标星期时补注星期几；古代/星历/异界/第几天原样不动。 */
export function formatStoryTimeWithWeekday(storyTime: string): string {
  const clean = storyTime.trim();
  if (!clean || HAS_WEEKDAY_RE.test(clean)) return storyTime;
  const m = clean.match(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})(?:日|号)?/);
  if (!m) return storyTime;
  const [full, y, mo, d] = [m[0], Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || y > 2100 || !isValidGregorianYmd(y, mo, d)) return storyTime;
  return storyTime.replace(full, `${full}（${WEEKDAY_ZH[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]}）`);
}

/** 明示纪年优先。只有时分、没有日期时才用纪元日大小推断。 */
export function isCalendarDayMode(time: string | undefined, day: number | null): boolean {
  if (time && CALENDAR_YMD_RE.test(time)) return parseStoryDay(time) !== null;
  if (time && (parseStoryDay(time) !== null || /[年月日历纪]/.test(time))) return false;
  return day !== null && Math.abs(day) > 1000;
}

/** 公历优先于同一句中的「第几天」，提取契约和剧情时钟共用。 */
export function parseStoryDay(text: string, fallbackDay: number | null = null): number | null {
  const date = text.match(CALENDAR_YMD_RE);
  if (date) {
    const [, y, m, d] = date.map(Number);
    const epoch = isValidGregorianYmd(y, m, d) ? utcDateToEpochDay(y, m, d) : NaN;
    return Number.isFinite(epoch) ? epoch : fallbackDay;
  }
  const day = text.match(STORY_DAY_RE);
  const n = day ? Number(day[1] ?? day[2]) : NaN;
  return Number.isSafeInteger(n) ? n : fallbackDay;
}

/** 结构化日期字段只接受完整日期、天数或整数。 */
export function parseDayInput(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v !== 'string') return null;
  const text = v.trim();
  if (!/^-?\d+$/.test(text)) return DAY_INPUT_RE.test(text) ? parseStoryDay(text) : null;
  const day = Number(text);
  return Number.isSafeInteger(day) ? day : null;
}

export function parseGregorianYmd(text?: string): { year: number; month: number; day: number } | null {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const m = s.match(/(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 100 || year > 9999 || !isValidGregorianYmd(year, month, day)) return null;
  return { year, month, day };
}

function parseMonthDayOnly(text?: string): { month: number; day: number } | null {
  const s = String(text ?? '').trim();
  if (!s || /\d{4}/.test(s)) return null;
  const m = s.match(/(?:^|\D)(\d{1,2})\s*[-/月.]\s*(\d{1,2})(?:\s*日|号|$|\D)/);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > (month === 2 ? 29 : MONTH_DAYS_NON_LEAP[month - 1])) {
    return null;
  }
  return { month, day };
}

function parseExactNumericAge(ageText?: string): number | null {
  const s = String(ageText ?? '').trim();
  if (!s) return null;
  const m = s.match(/^(?:约|大约|年约|现年|age\s*)?(\d{1,3})\s*(?:周岁|岁|years?\s*old|yo|y\/o)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 && n <= 150 ? n : null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 仅接受 24 小时制时间。说明文字与相对日期一律由模型结合剧情判定。 */
export function parseClockMinutes(text: string): number | null {
  const clock = text.trim().match(/(?:^|[T\s])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return clock ? Number(clock[1]) * 60 + Number(clock[2]) : null;
}

export function deadlineFields(t: ThreadRecord, calendar: boolean) {
  const day = t.due_day;
  const date = day == null ? null : new Date(day * 86_400_000);
  const minute = t.due_minute;
  return {
    day: calendar
      ? date && Number.isFinite(date.getTime()) ? date.toISOString().split('T')[0] : ''
      : String(day ?? ''),
    clock: day == null || minute == null ? '' : `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`,
  };
}

/** 同时给出原约和锚定的最终期限，避免次日把「明天」又往后推一天。 */
export function formatPromiseTime(t: ThreadRecord): string {
  const label = t.due_label ? `「${t.due_label}」` : '';
  if (t.due_day === null) return label;
  const calendar = isCalendarDayMode(t.last_progress_time, t.due_day);
  const { day, clock } = deadlineFields(t, calendar);
  const deadline = (calendar ? day : `第${day}天`) + (clock ? ' ' + clock : '');
  return '（截至' + deadline + (label && deadline !== t.due_label ? '，立约时说' + label : '') + '）';
}

/** 沿用固定的 365 天分布，同一人物跨设备得到相同的月日。 */
function seededBirthday(seedKey: string) {
  let day = parseInt(hashText(seedKey), 16) % 365 + 1;
  let month = 1;
  while (day > MONTH_DAYS_NON_LEAP[month - 1]) {
    day -= MONTH_DAYS_NON_LEAP[month - 1];
    month++;
  }
  return { month, day };
}

function birthdayDay(year: number, month: number, day: number): number {
  return month === 2 && day === 29 && !isValidGregorianYmd(year, month, day) ? 28 : day;
}

/** 完整生日优先。只有数字年龄和公历剧情时间都明确时才补出生年份。 */
export function deriveBirthDateFromAge(
  ageText: string | undefined,
  existingBirthDate: string | undefined,
  storyTime: string | undefined,
  seedKey: string,
): string | undefined {
  const cleanBirth = String(existingBirthDate ?? '').trim();
  const fullBirth = parseGregorianYmd(cleanBirth);
  if (fullBirth) {
    return `${String(fullBirth.year).padStart(4, '0')}-${pad2(fullBirth.month)}-${pad2(fullBirth.day)}`;
  }

  const story = parseGregorianYmd(storyTime);
  const ageNum = parseExactNumericAge(ageText);
  const mdOnly = parseMonthDayOnly(cleanBirth);

  if (story && ageNum !== null) {
    const { month, day } = mdOnly ?? seededBirthday(seedKey);
    const passed = month < story.month || (month === story.month && day <= story.day);
    const birthYear = story.year - ageNum - (passed ? 0 : 1);
    if (birthYear >= 100) {
      const safeDay = birthdayDay(birthYear, month, day);
      return `${String(birthYear).padStart(4, '0')}-${pad2(month)}-${pad2(safeDay)}`;
    }
  }

  return mdOnly ? `${pad2(mdOnly.month)}-${pad2(mdOnly.day)}` : cleanBirth || undefined;
}

/** 根据出生日期与当前剧情时刻动态计算精确年龄（跨生日自动长一岁；无公历时回退 age 文本） */
export function computeDisplayAge(birthDate: string | undefined, storyTime: string | undefined, fallbackAge?: string): string {
  const b = parseGregorianYmd(birthDate);
  const s = parseGregorianYmd(storyTime);
  if (b && s) {
    const months = (s.year - b.year) * 12 + (s.month - b.month) - (s.day < b.day ? 1 : 0);
    const yrs = Math.floor(months / 12);
    if (yrs > 0 && yrs <= 200) return `${yrs}岁`;
    if (yrs === 0) {
      if (months >= 1) return `${months}个月`;
      const days = utcDateToEpochDay(s.year, s.month, s.day) - utcDateToEpochDay(b.year, b.month, b.day);
      return days > 0 ? `${days}天` : '刚出生';
    }
  }
  return String(fallbackAge ?? '').trim();
}

/** 计算距下次公历生日的临近提醒（0天=今日生日，1~3天=X天后生日，其余返回空串；兼容跨年与闰日） */
export function computeBirthdayReminder(
  birthDate: string | undefined,
  storyTime: string | undefined,
): string {
  const s = parseGregorianYmd(storyTime);
  if (!s) return '';
  const birth = parseGregorianYmd(birthDate) ?? parseMonthDayOnly(birthDate);
  if (!birth) return '';
  const { month, day } = birth;
  const birthday = (year: number) => utcDateToEpochDay(year, month, birthdayDay(year, month, day));
  const today = utcDateToEpochDay(s.year, s.month, s.day);
  const thisYear = birthday(s.year);
  const diffDays = (thisYear < today ? birthday(s.year + 1) : thisYear) - today;
  if (diffDays === 0) return '今日生日';
  if (diffDays > 0 && diffDays <= 3) return `${diffDays}天后生日`;
  return '';
}
