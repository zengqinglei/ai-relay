/**
 * 展示时区与 UTC 之间的换算：列表按展示时区渲染，接口收 UTC，筛选选中的日期须按展示时区换算，
 * 不能直接 `toISOString()`（那是浏览器时区）。只用原生 `Intl`，不引入日期库。
 */

/**
 * 实际生效的展示时区：设置值能被当前运行时的 `Intl` 使用就用它，为空或用不了（时区数据库更名等）
 * 时回落到浏览器时区。`AppDate` 管道与按时区请求数据的地方（如仪表盘统计）共用这一处判定，
 * 列表显示的时区与请求里带的时区不会不一致。
 */
export function resolveDisplayTimeZone(timeZone?: string | null): string {
  if (timeZone) {
    try {
      // 原样返回设置值：resolvedOptions() 会把 Asia/Kolkata 规范成旧名 Asia/Calcutta
      new Intl.DateTimeFormat('en-US', { timeZone });
      return timeZone;
    } catch {
      // 回落到浏览器时区
    }
  }
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function resolveZone(timeZone?: string): string {
  return resolveDisplayTimeZone(timeZone);
}

/** 某个时刻在该时区的日历日，`YYYY-MM-DD`；传入此刻即该时区的今天。 */
export function zonedCalendarDate(instant: string | number | Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant instanceof Date ? instant : new Date(instant));
}

/**
 * `YYYY-MM-DD` 日历日加减天数；纯日历运算，与时区无关。用 `setUTCFullYear` 而不是 `Date.UTC`：
 * 后者会把 0–99 年读成 1900 年代。
 */
export function addCalendarDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const result = new Date(0);
  result.setUTCFullYear(year, month - 1, day + days);
  return result.toISOString().slice(0, 10);
}

/**
 * 某个时刻在指定时区的偏移（毫秒）。
 *
 * 做法是把该时刻在目标时区的**墙上读数**当成 UTC 再取差值，这样不必内置时区数据库。
 */
function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);

  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  // hour 在 hour12:false 下午夜可能给出 24，取模归零
  const wallAsUtc = Date.UTC(
    read('year'),
    read('month') - 1,
    read('day'),
    read('hour') % 24,
    read('minute'),
    read('second'),
  );

  // 两边对齐到整秒再相减：`Intl` 只给到秒，否则毫秒被算进偏移。
  return wallAsUtc - (instant.getTime() - instant.getMilliseconds());
}

const DAY_MS = 86_400_000;

/** 墙上读数对应的时刻：在切换点两侧取偏移并反算验证。重复的本地时间取较早一次，跳过的没有解。 */
function wallInstant(wall: number, timeZone: string): number | null {
  const offsets = new Set([
    zoneOffsetMs(new Date(wall - DAY_MS), timeZone),
    zoneOffsetMs(new Date(wall + DAY_MS), timeZone),
  ]);
  const candidates = [...offsets]
    .map((offset) => wall - offset)
    .filter((instant) => instant + zoneOffsetMs(new Date(instant), timeZone) === wall);
  return candidates.length ? Math.min(...candidates) : null;
}

/** 先按日历推进，再用目标日期的时区偏移换算。夏令时切换时，相邻零点可能相差 23 或 25 小时。 */
function zonedMidnightIso(date: Date, dayOffset: number, timeZone?: string): string {
  const zone = resolveZone(timeZone);
  const wall = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate() + dayOffset);
  // 有的时区在零点拨快，这一天没有零点：用拨快前的偏移换算，正好落在跳变后的第一个时刻。
  const instant = wallInstant(wall, zone) ?? wall - zoneOffsetMs(new Date(wall - DAY_MS), zone);
  return new Date(instant).toISOString();
}

/** 取选择器的本地年月日，返回该日在展示时区的零点（UTC ISO）。 */
export function zonedStartOfDayIso(date: Date, timeZone?: string): string {
  return zonedMidnightIso(date, 0, timeZone);
}

/** 展示时区次日零点（UTC ISO），用作按日筛选的不含上界。 */
export function zonedStartOfNextDayIso(date: Date, timeZone?: string): string {
  return zonedMidnightIso(date, 1, timeZone);
}

/**
 * 把 UTC ISO 串还原成展示时区里的那一天，用于回填选择器；返回浏览器本地 `Date`，
 * 其年月日等于该时刻在 `timeZone` 里的日历日。
 */
export function isoToZonedDate(iso: string, timeZone?: string): Date | null {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) {
    return null;
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: resolveZone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);

  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  return new Date(read('year'), read('month') - 1, read('day'));
}

/** 展示时区里某天某个时间的 UTC ISO；被夏令时跳过的时间返回 null，重复的取较早一次。 */
export function zonedDateTimeIso(date: Date, time: string, timeZone: string): string | null {
  const [hours, minutes] = time.split(':').map(Number);
  const wall = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), hours, minutes);
  const instant = wallInstant(wall, timeZone);
  return instant === null ? null : new Date(instant).toISOString();
}

/** 展示时区的 24 小时制读数，供原生 time 输入回显。 */
export function zonedClockTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}
