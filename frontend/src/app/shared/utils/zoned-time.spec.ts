import {
  addCalendarDays,
  isoToZonedDate,
  resolveDisplayTimeZone,
  zonedCalendarDate,
  zonedStartOfDayIso,
  zonedStartOfNextDayIso,
} from './zoned-time';

/**
 * 展示时区与 UTC 的换算。时区一律显式传入，输入日期用浏览器本地 `Date` 构造（与日期选择器一致），
 * 结果不随运行机器的时区变化。
 */
describe('zoned-time', () => {
  /** 浏览器本地的某一天，与日期选择器给出的形态一致。 */
  function day(year: number, month: number, date: number): Date {
    return new Date(year, month - 1, date);
  }

  /** 只比日历日：回填选择器时它只认年月日。 */
  function calendarDay(value: Date | null): [number, number, number] | null {
    return value ? [value.getFullYear(), value.getMonth() + 1, value.getDate()] : null;
  }

  it.each([
    ['UTC', '2026-03-01T00:00:00.000Z', '2026-03-02T00:00:00.000Z'],
    ['Asia/Shanghai', '2026-02-28T16:00:00.000Z', '2026-03-01T16:00:00.000Z'],
    // 半小时偏移：只按整小时算偏移的实现会差 30 分钟
    ['Asia/Kolkata', '2026-02-28T18:30:00.000Z', '2026-03-01T18:30:00.000Z'],
    ['America/Los_Angeles', '2026-03-01T08:00:00.000Z', '2026-03-02T08:00:00.000Z'],
    // 日界线两侧的极端偏移（+14 与 -11）
    ['Pacific/Kiritimati', '2026-02-28T10:00:00.000Z', '2026-03-01T10:00:00.000Z'],
    ['Pacific/Pago_Pago', '2026-03-01T11:00:00.000Z', '2026-03-02T11:00:00.000Z'],
  ])('converts a whole day in %s to its UTC bounds', (zone, start, end) => {
    expect(zonedStartOfDayIso(day(2026, 3, 1), zone)).toBe(start);
    expect(zonedStartOfNextDayIso(day(2026, 3, 1), zone)).toBe(end);
  });

  // 夏令时切换当天两端的偏移不同：只按一个偏移换算，上界或下界会差整整一小时
  it('uses the summer offset at the next midnight when DST starts', () => {
    // 纽约 2026-03-08 02:00 拨快：零点仍是 EST(-5)，当天结束时已是 EDT(-4)
    expect(zonedStartOfDayIso(day(2026, 3, 8), 'America/New_York')).toBe(
      '2026-03-08T05:00:00.000Z',
    );
    expect(zonedStartOfNextDayIso(day(2026, 3, 8), 'America/New_York')).toBe(
      '2026-03-09T04:00:00.000Z',
    );
  });

  // 零点拨快的时区这一天没有零点；按错的偏移换算会落到前一天 23 点
  it.each([
    ['America/Santiago', day(2026, 9, 6), '2026-09-06T04:00:00.000Z'],
    ['America/Havana', day(2026, 3, 8), '2026-03-08T05:00:00.000Z'],
    ['Atlantic/Azores', day(2026, 3, 29), '2026-03-29T01:00:00.000Z'],
  ])('starts the day at the first existing instant when %s skips midnight', (zone, date, start) => {
    const previous = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1);
    expect(zonedStartOfDayIso(date, zone)).toBe(start);
    expect(zonedStartOfNextDayIso(previous, zone)).toBe(start);
  });

  it('uses the first of two midnights when the clock goes back over midnight', () => {
    expect(zonedStartOfDayIso(day(2026, 11, 1), 'America/Havana')).toBe('2026-11-01T04:00:00.000Z');
  });

  it('uses the standard offset at the next midnight when DST ends', () => {
    // 纽约 2026-11-01 02:00 拨回：这一天有 25 个小时
    expect(zonedStartOfDayIso(day(2026, 11, 1), 'America/New_York')).toBe(
      '2026-11-01T04:00:00.000Z',
    );
    expect(zonedStartOfNextDayIso(day(2026, 11, 1), 'America/New_York')).toBe(
      '2026-11-02T05:00:00.000Z',
    );
  });

  it('applies the DST shift on the southern hemisphere calendar too', () => {
    // 悉尼 2026-04-05 03:00 拨回（AEDT +11 → AEST +10），2026-10-04 02:00 拨快
    expect(zonedStartOfDayIso(day(2026, 4, 5), 'Australia/Sydney')).toBe(
      '2026-04-04T13:00:00.000Z',
    );
    expect(zonedStartOfNextDayIso(day(2026, 4, 5), 'Australia/Sydney')).toBe(
      '2026-04-05T14:00:00.000Z',
    );
    expect(zonedStartOfDayIso(day(2026, 10, 4), 'Australia/Sydney')).toBe(
      '2026-10-03T14:00:00.000Z',
    );
    expect(zonedStartOfNextDayIso(day(2026, 10, 4), 'Australia/Sydney')).toBe(
      '2026-10-04T13:00:00.000Z',
    );
  });

  it('ignores the time of day carried by the picked date', () => {
    const late = new Date(2026, 2, 1, 23, 45, 30, 500);

    expect(zonedStartOfDayIso(late, 'Asia/Shanghai')).toBe('2026-02-28T16:00:00.000Z');
    expect(zonedStartOfNextDayIso(late, 'Asia/Shanghai')).toBe('2026-03-01T16:00:00.000Z');
  });

  it('advances to midnight across the year boundary', () => {
    expect(zonedStartOfNextDayIso(day(2026, 12, 31), 'Asia/Shanghai')).toBe(
      '2026-12-31T16:00:00.000Z',
    );
  });

  it('uses the full length of the selected calendar day', () => {
    const length = (picked: Date, zone: string) =>
      Date.parse(zonedStartOfNextDayIso(picked, zone)) -
      Date.parse(zonedStartOfDayIso(picked, zone));
    const hours = (count: number) => count * 3_600_000;

    expect(length(day(2026, 6, 15), 'America/New_York')).toBe(hours(24));
    expect(length(day(2026, 3, 8), 'America/New_York')).toBe(hours(23));
    expect(length(day(2026, 11, 1), 'America/New_York')).toBe(hours(25));
  });

  it('restores the calendar day in the display zone, not in the browser zone', () => {
    // 同一时刻：上海已是 3 月 1 日，UTC 仍是 2 月 28 日
    const instant = '2026-02-28T16:00:00.000Z';

    const shanghai = isoToZonedDate(instant, 'Asia/Shanghai');
    expect(calendarDay(shanghai)).toEqual([2026, 3, 1]);
    // 返回浏览器本地零点：选择器只认年月日，带时分会在某些时区被显示成另一天
    expect([shanghai!.getHours(), shanghai!.getMinutes(), shanghai!.getSeconds()]).toEqual([
      0, 0, 0,
    ]);
    expect(calendarDay(isoToZonedDate(instant, 'UTC'))).toEqual([2026, 2, 28]);
  });

  it('returns null for a value that is not a date', () => {
    expect(isoToZonedDate('not-a-date', 'UTC')).toBeNull();
    expect(isoToZonedDate('', 'UTC')).toBeNull();
  });

  // 与 AppDate 管道同一口径：未设置展示时区时按浏览器默认时区换算
  it('falls back to the browser time zone when no display zone is set', () => {
    const browserZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const picked = day(2026, 3, 8);

    expect(zonedStartOfDayIso(picked)).toBe(zonedStartOfDayIso(picked, browserZone));
    expect(zonedStartOfNextDayIso(picked, '')).toBe(zonedStartOfNextDayIso(picked, browserZone));
    expect(calendarDay(isoToZonedDate(zonedStartOfNextDayIso(picked)))).toEqual([2026, 3, 9]);
  });

  it('uses a configured time zone the runtime can render and the browser one otherwise', () => {
    const browser = new Intl.DateTimeFormat().resolvedOptions().timeZone;

    expect(resolveDisplayTimeZone('Asia/Kolkata')).toBe('Asia/Kolkata');
    expect(resolveDisplayTimeZone(null)).toBe(browser);
    expect(resolveDisplayTimeZone('Mars/Olympus')).toBe(browser);
  });

  it('tells the calendar day of an instant in the given time zone', () => {
    const instant = new Date('2026-10-13T20:00:00Z');

    expect(zonedCalendarDate(instant, 'UTC')).toBe('2026-10-13');
    expect(zonedCalendarDate(instant, 'Asia/Shanghai')).toBe('2026-10-14');
    expect(zonedCalendarDate('2026-10-13T20:00:00Z', 'America/New_York')).toBe('2026-10-13');
  });

  it('adds calendar days across month, year and leap-day boundaries', () => {
    expect(addCalendarDays('2026-10-13', -13)).toBe('2026-09-30');
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addCalendarDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addCalendarDays('0099-12-31', 1)).toBe('0100-01-01');
  });
});
