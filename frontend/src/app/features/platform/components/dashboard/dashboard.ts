import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoDirective, translateSignal } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideArrowDownRight,
  lucideArrowUpRight,
  lucideBuilding2,
  lucideCalendar,
  lucideChevronRight,
  lucideCircleCheck,
  lucideDatabase,
  lucideIdCard,
  lucideInfo,
  lucideLock,
  lucideMailWarning,
  lucideSettings,
  lucideShieldAlert,
  lucideShieldCheck,
  lucideUsers,
} from '@ng-icons/lucide';
import { HlmAvatarImports } from '@spartan-ng/helm/avatar';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HLM_CHART_THEME, HlmChartImports, hlmChartTooltip } from '@spartan-ng/helm/chart';
import { HlmDatePickerTrigger, HlmDateRangePicker } from '@spartan-ng/helm/date-picker';
import { HlmEmptyImports } from '@spartan-ng/helm/empty';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmToggleGroupImports } from '@spartan-ng/helm/toggle-group';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { areaY, defineChart, lineY } from '@tanstack/charts';
import { scaleLinear } from '@tanstack/charts/scales/linear';
import { scalePoint } from '@tanstack/charts/scales/point';
import { Subject, catchError, interval, of, switchMap } from 'rxjs';

import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthService } from '../../../../core/services/auth-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { ListEmpty } from '../../../../shared/components/list-empty/list-empty';
import { RelativeTimeLabel } from '../../../../shared/components/relative-time-label/relative-time-label';
import { StatPanel } from '../../../../shared/components/stat-panel/stat-panel';
import { StatusBadge } from '../../../../shared/components/status-badge/status-badge';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { TruncatedTooltip } from '../../../../shared/directives/truncated-tooltip';
import { formatAppDate } from '../../../../shared/pipes/app-date-pipe';
import { AppNumber, formatAppNumber } from '../../../../shared/pipes/app-number-pipe';
import { evenCategoryTicks } from '../../../../shared/utils/category-ticks';
import { firstDayOfWeek } from '../../../../shared/utils/locale-week';
import { changeOf, sparklineOf } from '../../../../shared/utils/stat-trend';
import { resolveDisplayTimeZone, zonedCalendarDate } from '../../../../shared/utils/zoned-time';
import { OperationRecordOutputDto } from '../../dtos/operation-record.dto';
import {
  PlatformStatisticsOutputDto,
  StatisticValueDto,
  StatisticsQuery,
} from '../../dtos/platform-statistics.dto';
import { OperationRecordService } from '../../services/operation-record-service';
import { PlatformStatisticsService } from '../../services/platform-statistics-service';
import { OperationRecordDetail } from '../operation-records/widgets/operation-record-detail/operation-record-detail';
import { operationRecordActor } from '../operation-records/widgets/operation-record-detail/operation-record-texts';
import { injectOperationActionSentence } from '../operation-records/widgets/operation-record-table/operation-action-sentence';
// prettier-ignore
import {
  CalendarRange,
  RangePreset,
  WEEKLY_DEFAULT_DAYS,
  WEEKLY_MIN_DAYS,
  bucketLabels,
  bucketTitle,
  groupByWeek,
  sumByGroups,
  weekLabel,
  fromCalendarDate,
  parseRange,
  presetOf,
  presetRange,
  rangeDays,
  toCalendarDate,
} from './dashboard-calendar';

type KpiId = 'totalUsers' | 'newUsers' | 'activeUsers' | 'failedLoginAlerts';

/** 指标卡数值从这里起用紧凑写法（1.2万、48.2K），完整整数放进提示。 */
const COMPACT_FROM = 10_000;

/** 一张指标卡：值、与上一区间的变化与按桶序列。`change` 为 null 时没有可比口径（上一区间为 0 或无数据）。 */
interface KpiView {
  id: KpiId;
  value: number;
  /** 显示的数值：一万以上用紧凑写法。 */
  valueText: string;
  /** 紧凑写法时的完整整数，放进提示；否则为 null。 */
  valueFull: string | null;
  /** 相对上一区间的变化率（比例，按整数百分比取整，徽章配色与显示一致）。 */
  change: number | null;
  /** 数值上升是不是坏事（登录失败）：决定变化徽章的配色。 */
  higherIsWorse: boolean;
  /** 迷你趋势；没有按桶序列时为 null，不画。 */
  sparkline: ReturnType<typeof sparklineOf>;
}

/** 登录趋势的一个点：长表形态，一个时段两行（成功、失败）；`key` 是桶起点或周的首日，唯一。 */
interface TrendRow {
  key: string;
  series: 'succeeded' | 'failed';
  count: number;
}

/** 登录趋势横轴的候选刻度步长（每隔几个时段一个刻度）：按小时 1、2、3、4、6、12 小时，按日 1、2、3 天与整周，按周 1、2、4 周。 */
const TREND_TICK_STEPS: Readonly<Record<'hour' | 'day' | 'week', readonly number[]>> = {
  hour: [1, 2, 3, 4, 6, 12],
  day: [1, 2, 3, 7, 14],
  week: [1, 2, 4, 8],
};

/** 纵轴刻度标签与边距大约占去的宽度（px）：图表构建时只拿得到整张图的宽度，扣掉它作为横轴可用宽度的估算。 */
const TREND_Y_AXIS_WIDTH = 56;

/** 需要关注的一项：计数大于 0 才出现，`route` 是处理入口，`severity` 决定图标的颜色。 */
interface AttentionView {
  id: 'lockedUsers' | 'adminsWithoutTwoFactor' | 'unconfirmedEmailUsers' | 'disabledTenants';
  count: number;
  icon: string;
  severity: 'destructive' | 'warning' | 'neutral';
  /** 处理动作的文案：锁定账户要"处理"，其余"查看"。 */
  action: 'handle' | 'review';
  /** 处理入口；看得到统计但没有目标页权限时为 null，只显示数量。 */
  route: string | null;
  queryParams?: Record<string, string>;
}

/** 快捷入口：按权限出现，文案复用菜单词条。 */
interface QuickLinkView {
  label: string;
  icon: string;
  route: string;
}

/** 最近操作的一行。 */
interface RecentRecordView {
  record: OperationRecordOutputDto;
  /** 操作人；匿名请求（如匿名登录失败）为 undefined，显示"匿名"。 */
  actor: string | undefined;
  /** 目标：名称优先，没有名称时取标识；只在动作未登记、句子里没有目标时显示。记录不带目标类型，不按动作码猜。 */
  target: string;
  initials: string;
  avatarClass: string;
}

/** 头像底色按操作人轮换，取图表令牌的淡底，不写色值。 */
const AVATAR_CLASSES = [
  'bg-chart-1/15 text-chart-1',
  'bg-chart-2/15 text-chart-2',
  'bg-chart-3/15 text-chart-3',
  'bg-chart-4/15 text-chart-4',
  'bg-chart-5/15 text-chart-5',
] as const;

/**
 * 平台仪表盘：问候、统计区间（今天 / 7 天 / 30 天 / 自定义）、指标卡、登录趋势、需要关注、最近操作与快捷入口。
 * 统计数据要 `App.Dashboard`，没有时只显示问候与快捷入口；统计按当前作用域（宿主或本租户）计算。
 * 区间写在 URL 上，刷新与前进后退可还原；请求带实际生效的展示时区，服务端按它切区间与统计桶。
 */
@Component({
  selector: 'app-dashboard',
  standalone: true,
  // prettier-ignore
  imports: [
    ...HlmEmptyImports,
    RouterLink,
    NgIcon,
    HlmBadge,
    HlmButton,
    HlmSkeleton,
    HlmDateRangePicker,
    HlmDatePickerTrigger,
    ...HlmToggleGroupImports,
    ...HlmTooltipImports,
    ...HlmChartImports,
    StatPanel,
    AppNumber,
    ...HlmAvatarImports,
    ListEmpty,
    OperationRecordDetail,
    TruncatedTooltip,
    RelativeTimeLabel,
    StatusBadge,
    TranslocoDirective,
  ],
  // prettier-ignore
  providers: [provideIcons({
    lucideArrowDownRight, lucideArrowUpRight, lucideBuilding2, lucideCalendar, lucideChevronRight,
    lucideCircleCheck, lucideDatabase, lucideIdCard, lucideInfo, lucideLock, lucideMailWarning,
    lucideSettings, lucideShieldAlert, lucideShieldCheck, lucideUsers,
  })],
  templateUrl: './dashboard.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Dashboard {
  readonly layoutService = inject(LayoutService);
  private readonly authService = inject(AuthService);
  private readonly authorization = inject(AuthorizationService);
  private readonly statisticsService = inject(PlatformStatisticsService);
  private readonly accountPreferences = inject(AccountPreferencesService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly operationRecordService = inject(OperationRecordService);
  private readonly actionSentence = injectOperationActionSentence();
  protected readonly displayLocale = this.accountPreferences.displayLocale;

  readonly canViewStatistics = computed(() =>
    this.authorization.has(PERMISSIONS.dashboard.default),
  );

  /** 实际生效的展示时区，与 `appDate` 同一判定；统计请求带它，服务端按它切区间。 */
  readonly timeZone = computed(() => resolveDisplayTimeZone(this.accountPreferences.timeZone()));

  /** 分钟级时钟：「今天」的判定与相对时间随它更新。 */
  readonly now = signal(Date.now());
  readonly today = computed(() => zonedCalendarDate(this.now(), this.timeZone()));

  private readonly queryParams = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });

  /** URL 上的区间；没有或不合法时回到近 7 天。 */
  readonly range = computed<CalendarRange>(
    () =>
      parseRange(
        this.queryParams().get('startDate'),
        this.queryParams().get('endDate'),
        this.today(),
      ) ?? presetRange('7d', this.today()),
  );
  /** 区间恰好是某个预设时分段选中它，自定义区间不选中任何一档。 */
  readonly preset = computed(() => presetOf(this.range(), this.today()));
  readonly pickerRange = computed<[Date, Date]>(() => [
    fromCalendarDate(this.range().startDate),
    fromCalendarDate(this.range().endDate),
  ]);
  readonly maxPickerDate = computed(() => fromCalendarDate(this.today()));
  /** 区间按钮上的文字：月 / 日 – 月 / 日。 */
  readonly formatPickerRange = computed(() => {
    const locale = this.displayLocale();
    return (dates: [Date | null, Date | null]) =>
      dates
        .filter((date): date is Date => date !== null)
        .map((date) => formatAppDate(date, 'monthDay', undefined, locale))
        .join(' – ');
  });

  readonly statistics = signal<PlatformStatisticsOutputDto | null>(null);
  /** 当前请求在途：首次加载显示骨架，已有数据时淡化原内容。 */
  readonly loading = signal(false);
  readonly loadFailed = signal(false);
  private readonly statisticsRequests = new Subject<StatisticsQuery>();

  /** 显示名优先，没有时用用户名。 */
  readonly userName = computed(() => {
    const user = this.authService.currentUser();
    return user?.displayName || user?.username || '';
  });

  /** 按展示时区取当前小时，决定早上好 / 下午好 / 晚上好。 */
  readonly greetingPart = computed<'morning' | 'afternoon' | 'evening'>(() => {
    const hour = Number(
      new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        hourCycle: 'h23',
        timeZone: this.timeZone(),
      }).format(new Date(this.now())),
    );
    return hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening';
  });

  /** 指标卡标题与口径说明的词条键，逐个写出：动态拼接的键不在 i18n 静态检查之内。 */
  protected readonly kpiTitleKeys: Record<KpiId, string> = {
    totalUsers: 'platform.dashboard.kpi.totalUsers',
    newUsers: 'platform.dashboard.kpi.newUsers',
    activeUsers: 'platform.dashboard.kpi.activeUsers',
    failedLoginAlerts: 'platform.dashboard.kpi.failedLoginAlerts',
  };
  protected readonly kpiInfoKeys: Record<KpiId, string> = {
    totalUsers: 'platform.dashboard.kpi.info.totalUsers',
    newUsers: 'platform.dashboard.kpi.info.newUsers',
    activeUsers: 'platform.dashboard.kpi.info.activeUsers',
    failedLoginAlerts: 'platform.dashboard.kpi.info.failedLoginAlerts',
  };

  /** 需要关注各项的名称与说明词条，同样逐个写出；数量单独显示，不进名称。 */
  protected readonly attentionKeys: Record<AttentionView['id'], { title: string; hint: string }> = {
    lockedUsers: {
      title: 'platform.dashboard.attention.lockedUsers',
      hint: 'platform.dashboard.attention.lockedUsersHint',
    },
    adminsWithoutTwoFactor: {
      title: 'platform.dashboard.attention.adminsWithoutTwoFactor',
      hint: 'platform.dashboard.attention.adminsWithoutTwoFactorHint',
    },
    unconfirmedEmailUsers: {
      title: 'platform.dashboard.attention.unconfirmedEmailUsers',
      hint: 'platform.dashboard.attention.unconfirmedEmailUsersHint',
    },
    disabledTenants: {
      title: 'platform.dashboard.attention.disabledTenants',
      hint: 'platform.dashboard.attention.disabledTenantsHint',
    },
  };

  /** 统计结果对应的区间天数；重新加载期间页面仍按旧数据自己的区间标注。 */
  readonly statisticsDays = computed(() => {
    const range = this.statistics()?.range;
    return range ? rangeDays(range) : 0;
  });
  /**
   * 区间含今天时比较的是「相同进度」，已经结束的区间比较整段。按响应自己判断：截到此刻的区间，终点仍落在
   * 响应时区的结束日内；完整区间终点是次日起点。不用当前的今天——重新加载期间保留的旧数据可能属于另一个时区或昨天。
   */
  readonly includesToday = computed(() => {
    const range = this.statistics()?.range;
    return !!range && zonedCalendarDate(range.end, range.timeZone) === range.endDate;
  });

  readonly kpis = computed<KpiView[]>(() => {
    const statistics = this.statistics();
    if (!statistics) {
      return [];
    }

    const locale = this.displayLocale();
    const view = (
      id: KpiId,
      metric: StatisticValueDto | undefined,
      higherIsWorse = false,
    ): KpiView[] =>
      metric
        ? [
            {
              id,
              value: metric.value,
              valueText: formatAppNumber(
                metric.value,
                metric.value >= COMPACT_FROM ? 'compact' : 'integer',
                locale,
              ),
              valueFull:
                metric.value >= COMPACT_FROM
                  ? formatAppNumber(metric.value, 'integer', locale)
                  : null,
              change: changeOf(metric.value, metric.previous),
              higherIsWorse,
              sparkline: sparklineOf(
                metric.series,
                higherIsWorse ? 'var(--chart-3)' : 'var(--chart-1)',
              ),
            },
          ]
        : [];
    return [
      ...view('totalUsers', statistics.totalUsers),
      ...view('newUsers', statistics.newUsers),
      ...view('activeUsers', statistics.activeUsers),
      ...view('failedLoginAlerts', statistics.failedLoginAlerts, true),
    ];
  });

  readonly attention = computed<AttentionView[]>(() => {
    const counts = this.statistics()?.attention;
    if (!counts) {
      return [];
    }

    const items: (AttentionView & { route: string; permission: string })[] = [
      // 件数含停用的人，用户列表默认只看启用的：跳转写明 isActive=all，点进去的人数才对得上
      {
        id: 'lockedUsers',
        count: counts.lockedUsers,
        icon: 'lucideLock',
        severity: 'destructive',
        action: 'handle',
        route: '/platform/users',
        queryParams: { isActive: 'all' },
        permission: PERMISSIONS.users.default,
      },
      {
        id: 'adminsWithoutTwoFactor',
        count: counts.adminsWithoutTwoFactor,
        icon: 'lucideShieldAlert',
        severity: 'warning',
        action: 'review',
        route: '/platform/users',
        queryParams: { isActive: 'all' },
        permission: PERMISSIONS.users.default,
      },
      {
        id: 'unconfirmedEmailUsers',
        count: counts.unconfirmedEmailUsers,
        icon: 'lucideMailWarning',
        severity: 'warning',
        action: 'review',
        route: '/platform/users',
        queryParams: { isActive: 'all', isEmailVerified: 'false' },
        permission: PERMISSIONS.users.default,
      },
    ];
    return items
      .filter((item) => item.count > 0)
      .map(({ permission, route, ...item }) => ({
        ...item,
        route: this.authorization.has(permission) ? route : null,
      }));
  });

  /** 用户在多日区间里选的按日 / 按周；切换区间时清空，回到该区间的默认粒度。 */
  readonly chosenTrendView = signal<'day' | 'week' | null>(null);
  /** 区间不少于 14 天才提供按周，超过 31 天默认按周；单日按小时，不提供切换。 */
  readonly canChooseTrendView = computed(
    () =>
      this.statistics()?.range.granularity === 'day' && this.statisticsDays() >= WEEKLY_MIN_DAYS,
  );
  readonly trendView = computed<'hour' | 'day' | 'week'>(() => {
    if (this.statistics()?.range.granularity === 'hour') {
      return 'hour';
    }
    if (!this.canChooseTrendView()) {
      return 'day';
    }
    return this.chosenTrendView() ?? (this.statisticsDays() > WEEKLY_DEFAULT_DAYS ? 'week' : 'day');
  });

  private readonly succeededLabel = translateSignal(
    'platform.dashboard.trend.succeeded',
    {},
    { scope: 'platform' },
  );
  private readonly failedLabel = translateSignal(
    'platform.dashboard.trend.failed',
    {},
    { scope: 'platform' },
  );
  private readonly trendAriaLabel = translateSignal(
    'platform.dashboard.trend.ariaLabel',
    {},
    { scope: 'platform' },
  );

  /**
   * 登录趋势：成功次数画渐变面积与直线，失败登录告警条数画直线（琥珀色）；横轴按桶的真实起点在响应时区里写，
   * 提示框显示该时段的起止与成功、失败告警两行。按周时把日桶按界面语言的周起始日合并。颜色取图表令牌，不写色值。
   */
  readonly trendChart = computed(() => {
    const statistics = this.statistics();
    if (!statistics?.buckets.length) {
      return null;
    }

    const { range, buckets } = statistics;
    const locale = this.displayLocale();
    const succeeded = statistics.succeededLogins.series ?? [];
    const failed = statistics.failedLoginAlerts.series ?? [];
    const ends = [...buckets.slice(1), range.end];

    let keys: string[];
    let labels: string[];
    let titles: string[];
    let succeededCounts: number[];
    let failedCounts: number[];
    if (this.trendView() === 'week') {
      const groups = groupByWeek(buckets, range.timeZone, firstDayOfWeek(locale));
      keys = groups.map((group) => group.firstDate);
      labels = groups.map((group) => weekLabel(group, locale));
      titles = labels;
      succeededCounts = sumByGroups(succeeded, groups);
      failedCounts = sumByGroups(failed, groups);
    } else {
      keys = buckets;
      labels = bucketLabels(buckets, range.granularity, range.timeZone, locale);
      titles = buckets.map((bucket, index) =>
        bucketTitle(bucket, ends[index], range.granularity, range.timeZone, locale),
      );
      succeededCounts = succeeded;
      failedCounts = failed;
    }

    const labelOf = new Map(keys.map((key, index) => [key, labels[index]]));
    const titleOf = new Map(keys.map((key, index) => [key, titles[index]]));
    const succeededRows: TrendRow[] = keys.map((key, index) => ({
      key,
      series: 'succeeded',
      count: succeededCounts[index] ?? 0,
    }));
    const failedRows: TrendRow[] = keys.map((key, index) => ({
      key,
      series: 'failed',
      count: failedCounts[index] ?? 0,
    }));
    const succeededText = this.succeededLabel();
    const failedText = this.failedLabel();

    return {
      // 响应式定义：横轴刻度要按图表实际宽度决定步长
      definition: defineChart({
        chart: ({ width }) => ({
          gradients: [
            {
              id: 'dashboard-trend-fill',
              x1: 0,
              y1: 0,
              x2: 0,
              y2: 1,
              stops: [
                { offset: 0, color: 'var(--chart-1)', opacity: 0.3 },
                { offset: 1, color: 'var(--chart-1)', opacity: 0 },
              ],
            },
          ],
          marks: [
            areaY(succeededRows, {
              x: 'key',
              y1: 0,
              y2: 'count',
              fill: 'url(#dashboard-trend-fill)',
            }),
            lineY(succeededRows, {
              x: 'key',
              y: 'count',
              z: 'series',
              stroke: 'var(--chart-1)',
              strokeWidth: 2,
            }),
            lineY(failedRows, {
              x: 'key',
              y: 'count',
              z: 'series',
              stroke: 'var(--chart-3)',
              strokeWidth: 2,
            }),
          ],
          scales: {
            x: {
              scale: () => scalePoint<string>(),
              axis: {
                // 等间隔取刻度、最近一个时段必有标签；thin 只作兜底，估算正确时不会再删标签
                ticks: {
                  values: evenCategoryTicks(keys, labels, {
                    axisWidth: width - TREND_Y_AXIS_WIDTH,
                    fontSize: width < 360 ? 10 : 11,
                    steps: TREND_TICK_STEPS[this.trendView()],
                  }),
                  format: (key: string) => labelOf.get(key) ?? '',
                },
                tickLabels: { thin: true },
              },
            },
            y: {
              scale: scaleLinear,
              nice: true,
              grid: true,
              axis: {
                ticks: { format: (value: number) => formatAppNumber(value, 'compact', locale) },
              },
            },
          },
          theme: HLM_CHART_THEME,
        }),
        tooltip: hlmChartTooltip<TrendRow, string, number>({
          content: (points) => {
            const key = points[0]?.datum.key ?? '';
            const countOf = (series: TrendRow['series']) =>
              points.find((point) => point.datum.series === series)?.datum.count ?? 0;
            return {
              title: titleOf.get(key) ?? '',
              rows: [
                {
                  label: succeededText,
                  value: formatAppNumber(countOf('succeeded'), 'integer', locale),
                  color: 'var(--chart-1)',
                },
                {
                  label: failedText,
                  value: formatAppNumber(countOf('failed'), 'integer', locale),
                  color: 'var(--chart-3)',
                },
              ],
            };
          },
        }),
      }),
      ariaLabel: this.trendAriaLabel(),
      height: 240,
    };
  });

  /** 趋势头部的环比，与指标卡同一规则：取整，上一区间为 0 时不比较。 */
  readonly trendChange = computed(() => {
    const succeeded = this.statistics()?.succeededLogins;
    return succeeded ? changeOf(succeeded.value, succeeded.previous) : null;
  });

  /** 有登录趋势时「需要关注」占右侧一栏，没有时占满整行。 */
  readonly hasTrend = computed(() => this.trendChart() !== null);

  /** 最近操作也是仪表盘统计的一部分：没有仪表盘权限时不请求、不显示。 */
  readonly canViewRecentRecords = computed(
    () => this.canViewStatistics() && this.authorization.has(PERMISSIONS.operationRecords.default),
  );
  readonly recentRecords = signal<OperationRecordOutputDto[] | null>(null);
  /** 展开了详情的那条最近操作；同时只展开一条。 */
  readonly expandedRecentId = signal<string | null>(null);
  readonly recentRecordsFailed = signal(false);
  private readonly recentRecordRequests = new Subject<void>();

  /** 最近操作的句子，按记录 Id 取；句子模板在 operationRecords scope，随语言切换重算。 */
  protected readonly recentSentences = computed(
    () =>
      new Map(
        (this.recentRecords() ?? []).map((record) => [record.id, this.actionSentence(record)]),
      ),
  );

  readonly recentRows = computed<RecentRecordView[]>(() =>
    (this.recentRecords() ?? []).map((record) => {
      // 与操作记录表同一回落：服务端判定操作人就是目标（自证类动作）时取目标名
      const actor = operationRecordActor(record);
      const seed = record.actorId ?? actor ?? '';
      const hash = [...seed].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
      return {
        record,
        actor,
        target: record.targetName ?? record.targetId,
        initials: initialsOf(actor),
        avatarClass: AVATAR_CLASSES[hash % AVATAR_CLASSES.length],
      };
    }),
  );

  /**
   * 页头副标题的各段：区间说明 · 成功登录次数 · 需要处理的项数。只给出数据，由模板翻译，
   * 词条加载与语言切换时随之更新；区间按统计结果自己的区间说明，重新加载期间也不错位。
   */
  readonly summary = computed(() => {
    const statistics = this.statistics();
    if (!statistics) {
      return null;
    }
    const range = statistics.range;
    const preset = presetOf(range, this.today());
    return {
      preset,
      days: rangeDays(range),
      customText: preset
        ? ''
        : this.formatPickerRange()([
            fromCalendarDate(range.startDate),
            fromCalendarDate(range.endDate),
          ]),
      signIns: formatAppNumber(statistics.succeededLogins.value, 'integer', this.displayLocale()),
      attention: this.attention().length,
    };
  });

  /** 快捷入口按权限出现，名称与侧栏菜单一致；仪表盘自己不列。 */
  readonly quickLinks = computed<QuickLinkView[]>(() => {
    const host = this.layoutService.isHostScope();
    const links: (QuickLinkView & { permission: string })[] = [
      {
        label: host ? 'layout.sidebar.platformUsers' : 'layout.sidebar.users',
        icon: 'lucideUsers',
        route: '/platform/users',
        permission: PERMISSIONS.users.default,
      },
      {
        label: host ? 'layout.sidebar.platformRoles' : 'layout.sidebar.roles',
        icon: 'lucideShieldCheck',
        route: '/platform/roles',
        permission: PERMISSIONS.roles.default,
      },
      {
        label: 'layout.sidebar.openApplications',
        icon: 'lucideIdCard',
        route: '/platform/open-applications',
        permission: PERMISSIONS.openApplications.default,
      },
      {
        label: host ? 'layout.sidebar.platformOperationRecords' : 'layout.sidebar.operationRecords',
        icon: 'lucideDatabase',
        route: '/platform/operation-records',
        permission: PERMISSIONS.operationRecords.default,
      },
      {
        label: host ? 'layout.sidebar.platformSettings' : 'layout.sidebar.systemSettings',
        icon: 'lucideSettings',
        route: '/platform/settings',
        permission: PERMISSIONS.settings.default,
      },
    ];
    return links.filter((link) => this.authorization.has(link.permission));
  });

  /** 请求身份：区间与生效时区；任一变化都重新请求，分钟级时钟本身不触发。 */
  private readonly query = computed<StatisticsQuery | null>(
    () => {
      if (!this.canViewStatistics()) {
        return null;
      }
      const { startDate, endDate } = this.range();
      return { startDate, endDate, timeZone: this.timeZone() };
    },
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );

  constructor() {
    const title = translateSignal('platform.dashboard.title', {}, { scope: 'platform' });
    const hostTitle = translateSignal('layout.sidebar.platformHome');
    effect(() =>
      this.layoutService.title.set(this.layoutService.isHostScope() ? hostTitle() : title()),
    );

    interval(60_000)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.now.set(Date.now()));

    // 只保留最后一次请求；失败时清空，原位显示失败与重试
    this.statisticsRequests
      .pipe(
        switchMap((query) =>
          this.statisticsService.getStatistics(query).pipe(catchError(() => of(null))),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((statistics) => {
        this.loading.set(false);
        this.statistics.set(statistics);
        this.loadFailed.set(!statistics);
      });

    // 权限到达后（含刷新页面时权限晚于组件）、区间或时区变化时取统计；没有权限不发请求
    effect(() => {
      const query = this.query();
      if (query) {
        untracked(() => {
          this.chosenTrendView.set(null);
          this.request(query);
        });
      }
    });

    // 首次加载与重试走同一个入口，只保留最后一次请求
    this.recentRecordRequests
      .pipe(
        switchMap(() =>
          this.operationRecordService
            .getOperationRecords({ offset: 0, limit: 5 })
            .pipe(catchError(() => of(null))),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((page) => {
        if (page) {
          this.recentRecords.set(page.items);
        } else {
          this.recentRecordsFailed.set(true);
        }
      });
    // 只在可见性变为真时取一次；权限重载但结论不变时不重取
    effect(() => {
      if (this.canViewRecentRecords()) {
        this.loadRecentRecords();
      }
    });
  }

  /** 分段控件不可取消选中（`nullable` 为假），单选时只会给出另一档的值。 */
  setPreset(value: RangePreset | readonly RangePreset[] | null | undefined): void {
    const preset = Array.isArray(value) ? value[0] : value;
    if (preset == null || preset === this.preset()) {
      return;
    }
    this.navigateTo(presetRange(preset as RangePreset, this.today()));
  }

  /** 选择器清空时回到近 7 天；选中的是浏览器本地 `Date`，按年月日取日历日。 */
  onRangePicked(range: [Date, Date] | null): void {
    this.navigateTo(
      range?.[0] && range[1]
        ? { startDate: toCalendarDate(range[0]), endDate: toCalendarDate(range[1]) }
        : presetRange('7d', this.today()),
    );
  }

  loadStatistics(): void {
    const query = this.query();
    if (query) {
      this.request(query);
    }
  }

  loadRecentRecords(): void {
    this.recentRecordsFailed.set(false);
    this.recentRecordRequests.next();
  }

  toggleRecentDetail(id: string): void {
    this.expandedRecentId.update((current) => (current === id ? null : id));
  }

  private request(query: StatisticsQuery): void {
    this.loading.set(true);
    this.loadFailed.set(false);
    this.statisticsRequests.next(query);
  }

  private navigateTo(range: CalendarRange): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { startDate: range.startDate, endDate: range.endDate },
      queryParamsHandling: 'merge',
    });
  }
}

/** 头像里的字：拉丁名取首字母（最多两个），其他取末两个字符（中文姓名的名）。 */
function initialsOf(name: string | undefined): string {
  if (!name) {
    return '?';
  }
  if (/^[A-Za-z]/.test(name)) {
    return name
      .split(/\s+/)
      .map((part) => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
  }
  return name.slice(-2);
}
