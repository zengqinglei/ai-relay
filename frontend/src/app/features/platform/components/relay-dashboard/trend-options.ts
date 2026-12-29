import { HLM_CHART_THEME, hlmChartTooltip } from '@spartan-ng/helm/chart';
import { areaY, defineChart, lineY } from '@tanstack/charts';
import { scaleLinear } from '@tanstack/charts/scales/linear';
import { scalePoint } from '@tanstack/charts/scales/point';

import { formatAppDate } from '../../../../shared/pipes/app-date-pipe';
import { formatAppNumber } from '../../../../shared/pipes/app-number-pipe';
import { evenCategoryTicks } from '../../../../shared/utils/category-ticks';

interface Point {
  time: string;
  count: number;
  series: number;
}
interface Series {
  label: string;
  points: { time: string; count: number }[];
}
export function trendOptions(
  id: string,
  title: string,
  series: Series[],
  zone: string,
  locale: string | undefined,
  end: string,
) {
  const keys = series[0]?.points.map((p) => p.time) ?? [];
  if (!keys.length) return null;
  const short = Date.parse(end) - Date.parse(keys[0]!) <= 86400000;
  const labels = keys.map((time) =>
    formatAppDate(
      time,
      short
        ? 'time'
        : keys.length > 1 && Date.parse(keys[1]!) - Date.parse(keys[0]!) < 86400000
          ? 'monthDayTime'
          : 'monthDay',
      zone,
      locale,
    ),
  );
  const colors = [
    'var(--chart-1)',
    'var(--chart-2)',
    'var(--chart-4)',
    'var(--chart-5)',
    'var(--chart-3)',
  ];
  const lines = series.map(({ label, points }, i) => ({
    label,
    color: colors[i % colors.length]!,
    data: points.map((p) => ({ ...p, series: i })),
  }));
  const gradient = `${id}-area`;
  const definition = defineChart({
    chart: ({ width }) => ({
      gradients: [
        {
          id: gradient,
          x1: 0,
          y1: 0,
          x2: 0,
          y2: 1,
          stops: [
            { offset: 0, color: colors[0]!, opacity: 0.3 },
            { offset: 1, color: colors[0]!, opacity: 0 },
          ],
        },
      ],
      marks: [
        areaY(lines[0]!.data, { x: 'time', y1: 0, y2: 'count', fill: `url(#${gradient})` }),
        ...lines.map((line) =>
          lineY(line.data, {
            x: 'time',
            y: 'count',
            z: 'series',
            stroke: line.color,
            strokeWidth: 2,
          }),
        ),
      ],
      scales: {
        x: {
          scale: () => scalePoint<string>(),
          axis: {
            ticks: {
              values: evenCategoryTicks(keys, labels, { axisWidth: width - 54, fontSize: 11 }),
              format: (key: string) => labels[keys.indexOf(key)] ?? '',
            },
            tickLabels: { thin: true },
          },
        },
        y: {
          scale: scaleLinear,
          nice: true,
          grid: true,
          axis: { ticks: { format: (v: number) => formatAppNumber(v, 'compact', locale) } },
        },
      },
      theme: HLM_CHART_THEME,
    }),
    tooltip: hlmChartTooltip<Point, string, number>({
      content: (points) => {
        const time = points[0]?.datum.time ?? '';
        const until = keys[keys.indexOf(time) + 1] ?? end;
        return {
          title: `${formatAppDate(time, 'monthDayTime', zone, locale)} – ${formatAppDate(until, 'monthDayTime', zone, locale)}`,
          rows: lines.map(({ label, color }, i) => ({
            label,
            color,
            value: formatAppNumber(
              points.find((p) => p.datum.series === i)?.datum.count ?? 0,
              'integer',
              locale,
            ),
          })),
        };
      },
    }),
  });
  return { options: { definition, ariaLabel: title, height: 226 }, lines };
}
