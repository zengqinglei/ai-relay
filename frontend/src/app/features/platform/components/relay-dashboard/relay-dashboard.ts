import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { toSignal, toObservable } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoDirective, translateSignal } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideInfo, lucideCalendar, lucideRefreshCw, lucideChartLine } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmChartImports } from '@spartan-ng/helm/chart';
import { HlmDatePickerTrigger, HlmDateRangePicker } from '@spartan-ng/helm/date-picker';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmToggleGroupImports } from '@spartan-ng/helm/toggle-group';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { catchError, of, switchMap, timer, EMPTY } from 'rxjs';

import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { ListEmpty } from '../../../../shared/components/list-empty/list-empty';
import { StatPanel } from '../../../../shared/components/stat-panel/stat-panel';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { AppDate } from '../../../../shared/pipes/app-date-pipe';
import { AppNumber } from '../../../../shared/pipes/app-number-pipe';
import { dateRangeFormatter } from '../../../../shared/utils/date-range-query';
import { sparklineOf } from '../../../../shared/utils/stat-trend';
import {
  resolveDisplayTimeZone,
  zonedCalendarDate,
  zonedStartOfDayIso,
  zonedStartOfNextDayIso,
} from '../../../../shared/utils/zoned-time';
import { RelayMetricsService } from '../../services/relay-metrics-service';
import {
  CalendarRange,
  RangePreset,
  fromCalendarDate,
  parseRange,
  presetOf,
  presetRange,
  toCalendarDate,
} from '../dashboard/dashboard-calendar';
import { trendOptions } from './trend-options';

@Component({
  selector: 'app-relay-dashboard',
  imports: [
    TranslocoDirective,
    RouterLink,
    NgIcon,
    HlmButton,
    ...HlmChartImports,
    HlmDatePickerTrigger,
    HlmDateRangePicker,
    HlmSkeleton,
    ...HlmToggleGroupImports,
    ...HlmTooltipImports,
    ListEmpty,
    StatPanel,
    AppNumber,
    AppDate,
  ],
  providers: [provideIcons({ lucideInfo, lucideCalendar, lucideRefreshCw, lucideChartLine })],
  templateUrl: './relay-dashboard.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RelayDashboard {
  private readonly layout = inject(LayoutService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly authorization = inject(AuthorizationService);
  private readonly metrics = inject(RelayMetricsService);
  private readonly preferences = inject(AccountPreferencesService);
  protected readonly mine = this.route.snapshot.data['mine'] === true;
  protected readonly allowed = computed(
    () => this.mine || this.authorization.has(PERMISSIONS.dashboard.default),
  );
  protected readonly locale = this.preferences.displayLocale;
  protected readonly zone = computed(() => resolveDisplayTimeZone(this.preferences.timeZone()));
  private readonly minute = toSignal(timer(0, 60000));
  private readonly today = computed(() => {
    this.minute();
    return zonedCalendarDate(Date.now(), this.zone());
  });
  private readonly params = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });
  private readonly range = computed(
    () =>
      parseRange(this.params().get('startDate'), this.params().get('endDate'), this.today()) ??
      presetRange(this.mine ? 'today' : '7d', this.today()),
  );
  protected readonly preset = computed(() => presetOf(this.range(), this.today()));
  protected readonly pickerRange = computed<[Date, Date]>(() => [
    fromCalendarDate(this.range().startDate),
    fromCalendarDate(this.range().endDate),
  ]);
  protected readonly maxPickerDate = computed(() => fromCalendarDate(this.today()));
  protected readonly formatPickerRange = computed(() => dateRangeFormatter(this.locale()));
  protected readonly refresh = signal(0);
  protected readonly period = signal(this.mine ? 30 : 0);
  protected readonly tokens = signal(false);
  protected readonly query = computed(() =>
    this.allowed()
      ? {
          start: zonedStartOfDayIso(this.pickerRange()[0], this.zone()),
          end: zonedStartOfNextDayIso(this.pickerRange()[1], this.zone()),
          period: this.period(),
          version: this.refresh(),
        }
      : null,
  );
  protected readonly data = toSignal(
    toObservable(this.query).pipe(
      switchMap((q) =>
        q
          ? (q.period ? timer(0, q.period * 1000) : of(0)).pipe(
              switchMap(() =>
                this.metrics.load(q.start, q.end, this.mine).pipe(catchError(() => of(null))),
              ),
            )
          : EMPTY,
      ),
    ),
  );
  protected readonly sparkline = computed(() =>
    sparklineOf(
      this.data()?.trend.map((p) => p.requests),
      'var(--chart-1)',
    ),
  );
  protected readonly text = translateSignal(
    this.mine ? 'platform.relay.workspace' : 'platform.relay.title',
    {},
    { scope: 'platform' },
  );
  private readonly requests = translateSignal('platform.relay.requests', {}, { scope: 'platform' });
  private readonly input = translateSignal('platform.relay.input', {}, { scope: 'platform' });
  private readonly output = translateSignal('platform.relay.output', {}, { scope: 'platform' });
  private readonly byKey = translateSignal('platform.relay.byKey', {}, { scope: 'platform' });
  protected readonly charts = computed(() => {
    const data = this.data();
    if (!data) return [];
    const trend = data.trend;
    const series = this.tokens()
      ? [
          {
            label: this.input(),
            points: trend.map((p) => ({ time: p.time, count: p.inputTokens })),
          },
          {
            label: this.output(),
            points: trend.map((p) => ({ time: p.time, count: p.outputTokens })),
          },
        ]
      : [
          {
            label: this.requests(),
            points: trend.map((p) => ({ time: p.time, count: p.requests })),
          },
        ];
    const keys = data.keys.map((k) => ({
      label: k.apiKeyName,
      points: k.trend.map((p) => ({ time: p.time, count: p.requests })),
    }));
    const end = this.query()?.end ?? '';
    const chart = trendOptions('usage', this.text(), series, this.zone(), this.locale(), end);
    if (this.mine) return [chart];
    return [chart, trendOptions('keys', this.byKey(), keys, this.zone(), this.locale(), end)];
  });
  constructor() {
    effect(() => this.layout.title.set(this.text()));
  }
  protected setPeriod(value: unknown): void {
    this.period.set(Number(value) || 0);
  }
  protected setPreset(value: RangePreset | readonly RangePreset[] | null | undefined): void {
    const preset = Array.isArray(value) ? value[0] : value;
    if (preset) this.navigateTo(presetRange(preset as RangePreset, this.today()));
  }
  protected onRangePicked(range: [Date, Date] | null): void {
    this.navigateTo(
      range?.[0] && range[1]
        ? { startDate: toCalendarDate(range[0]), endDate: toCalendarDate(range[1]) }
        : presetRange(this.mine ? 'today' : '7d', this.today()),
    );
  }
  private navigateTo(range: CalendarRange): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { ...range },
      queryParamsHandling: 'merge',
    });
  }
}
