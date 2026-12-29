import { describe, expect, it } from 'vitest';

import {
  dateRangeFormatter,
  dateRangeFromQuery,
  dateRangeParser,
  dateRangeSamples,
  dateRangeToQuery,
  parseZonedInstant,
  validTimeRange,
} from './date-range-query';

describe('date-range-query', () => {
  it('samples one range per month of the current year so the longest month name is measured', () => {
    const samples = dateRangeSamples(dateRangeFormatter('en'));
    expect(samples).toHaveLength(12);
    expect(new Set(samples).size).toBe(12);
    const year = new Date().getFullYear();
    expect(samples[0]).toContain(String(year));
    expect(samples[0].split(' ~ ')).toHaveLength(2);
  });

  it('keeps only complete, parseable and ordered ranges', () => {
    expect(validTimeRange('2026-11-18T16:00:00.000Z', '2026-11-19T16:00:00.000Z')).toEqual({
      startTime: '2026-11-18T16:00:00.000Z',
      endTime: '2026-11-19T16:00:00.000Z',
    });
    expect(validTimeRange('2026-11-18T16:00:00.000Z', null)).toBeNull();
    expect(validTimeRange('2026-11-01', '2026-11-07')).toBeNull();
    expect(validTimeRange('2026-11-01T00:00:00', '2026-11-07T00:00:00Z')).toBeNull();
    expect(validTimeRange('2026-11-19T08:00:00+08:00', '2026-11-19T01:00:00Z')).toEqual({
      startTime: '2026-11-19T00:00:00.000Z',
      endTime: '2026-11-19T01:00:00.000Z',
    });
    expect(validTimeRange('not-a-date', '2026-11-19T16:00:00.000Z')).toBeNull();
    expect(validTimeRange('2026-11-20T00:00:00.000Z', '2026-11-19T00:00:00.000Z')).toBeNull();
  });

  it('rejects impossible calendar days and keeps sub-millisecond precision', () => {
    expect(validTimeRange('2026-02-30T00:00:00Z', '2026-03-05T00:00:00Z')).toBeNull();
    expect(validTimeRange('2026-11-19T24:00:00Z', '2026-11-20T01:00:00Z')).toBeNull();
    // 同一毫秒内颠倒：按完整小数位比较
    expect(
      validTimeRange('2026-11-19T08:34:56.1234567Z', '2026-11-19T08:34:56.1234566Z'),
    ).toBeNull();
    expect(
      validTimeRange('2026-11-19T08:34:56.1234566Z', '2026-11-19T08:34:56.1234567Z'),
    ).not.toBeNull();
    expect(validTimeRange('2026-11-12T16:00:00Z', '2026-11-19T08:34:56.1234567Z')).toEqual({
      startTime: '2026-11-12T16:00:00.000Z',
      endTime: '2026-11-19T08:34:56.1234567Z',
    });
    expect(parseZonedInstant('2026-11-19T08:34:56.1234567+08:00')?.iso).toBe(
      '2026-11-19T00:34:56.1234567Z',
    );
  });

  it('turns calendar days into the whole days of the display time zone in UTC', () => {
    const query = dateRangeToQuery(
      [new Date(2026, 10, 12), new Date(2026, 10, 19)],
      'Asia/Shanghai',
    );

    expect(query).toEqual({
      startTime: '2026-11-11T16:00:00.000Z',
      endTime: '2026-11-19T16:00:00.000Z',
    });
    expect(dateRangeToQuery(null, 'Asia/Shanghai')).toEqual({ startTime: null, endTime: null });
  });

  it('restores the selected days from the URL and ignores invalid ranges', () => {
    const range = dateRangeFromQuery(
      '2026-11-11T16:00:00.000Z',
      '2026-11-19T16:00:00.000Z',
      'Asia/Shanghai',
    );

    expect(range?.map((day) => [day.getFullYear(), day.getMonth(), day.getDate()])).toEqual([
      [2026, 10, 12],
      [2026, 10, 19],
    ]);
    expect(dateRangeFromQuery('2026-11-11T16:00:00.000Z', null, 'Asia/Shanghai')).toBeUndefined();
  });

  it.each([
    [new Date(2026, 2, 8), '2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z'],
    [new Date(2026, 10, 1), '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z'],
  ] as const)('round-trips a single New York DST day %s', (day, startTime, endTime) => {
    const zone = 'America/New_York';
    expect(dateRangeToQuery([day, day], zone)).toEqual({ startTime, endTime });
    expect(dateRangeFromQuery(startTime, endTime, zone)).toEqual([day, day]);
  });

  it('keeps a partial final day from a precise URL range', () => {
    const start = '2026-11-11T16:00:00Z';
    const midnight = '2026-11-19T16:00:00.0000000Z';
    expect(dateRangeFromQuery(start, midnight, 'Asia/Shanghai')?.[1]).toEqual(
      new Date(2026, 10, 19),
    );
    const end = '2026-11-19T16:00:00.0000001Z';
    expect(dateRangeFromQuery(start, end, 'Asia/Shanghai')?.[1]).toEqual(new Date(2026, 10, 20));
  });

  it('formats and parses the same text', () => {
    const format = dateRangeFormatter('en');
    const parse = dateRangeParser('en');
    const text = format([new Date(2026, 10, 12), new Date(2026, 10, 19)]);

    expect(parse(text)?.map((day) => day.getDate())).toEqual([12, 19]);
    expect(parse('2026-11-12 ~ 2026-11-19')?.map((day) => day.getDate())).toEqual([12, 19]);
    expect(parse('2026-11-12')).toBeNull();
  });
});
