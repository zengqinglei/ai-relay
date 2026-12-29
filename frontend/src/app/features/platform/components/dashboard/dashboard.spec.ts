import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Observable, Subject, of, throwError } from 'rxjs';
import { page, userEvent } from 'vitest/browser';

import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { StartupService } from '../../../../core/services/startup-service';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { formatAppDate } from '../../../../shared/pipes/app-date-pipe';
import { PlatformStatisticsOutputDto, StatisticsQuery } from '../../dtos/platform-statistics.dto';
import { OperationRecordService } from '../../services/operation-record-service';
import { PlatformStatisticsService } from '../../services/platform-statistics-service';
import { Dashboard } from './dashboard';

/**
 * 仪表盘的区间、加载状态与权限：统计要 `App.Dashboard`，没有时不发请求；区间写在 URL 上，带实际生效的
 * 展示时区请求；重新加载期间淡化旧数据并按它自己的区间标注，任何一次失败都清空并原位给重试；只保留最后一次请求。
 */
describe('Dashboard', () => {
  /** 2026-10-13 12:00 UTC；展示时区设为 UTC，今天就是 10-13。 */
  const NOW = Date.parse('2026-10-13T12:00:00Z');
  let fixture: ComponentFixture<Dashboard>;
  let timeZone: ReturnType<typeof signal<string | null>>;
  let getStatistics: ReturnType<
    typeof vi.fn<(query: StatisticsQuery) => Observable<PlatformStatisticsOutputDto>>
  >;
  let getOperationRecords: ReturnType<typeof vi.fn>;

  function statistics(query: StatisticsQuery, newUsers = 3): PlatformStatisticsOutputDto {
    const days =
      (Date.parse(`${query.endDate}T00:00:00Z`) - Date.parse(`${query.startDate}T00:00:00Z`)) /
        86_400_000 +
      1;
    const buckets = Array.from({ length: days }, (_, index) =>
      new Date(Date.parse(`${query.startDate}T00:00:00Z`) + index * 86_400_000).toISOString(),
    );
    const series = (value: number) => buckets.map(() => value);
    return {
      range: {
        startDate: query.startDate,
        endDate: query.endDate,
        timeZone: query.timeZone,
        granularity: days === 1 ? 'hour' : 'day',
        start: buckets[0],
        end: new Date(NOW).toISOString(),
        previousStart: buckets[0],
        previousEnd: buckets[0],
      },
      buckets,
      totalUsers: { value: 10, previous: 8, series: series(10) },
      newUsers: { value: newUsers, previous: 0, series: series(1) },
      activeUsers: { value: 6, previous: 6, series: series(2) },
      succeededLogins: { value: 40, previous: 20, series: series(5) },
      failedLoginAlerts: { value: 2, previous: 4, series: series(1) },
      attention: { lockedUsers: 1, adminsWithoutTwoFactor: 2, unconfirmedEmailUsers: 3 },
    };
  }

  async function setup(permissions: string[], url = '/'): Promise<Dashboard> {
    await TestBed.configureTestingModule({
      imports: [Dashboard],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en'], {
          getTranslation: (lang) =>
            of(
              lang.startsWith('operationRecords/')
                ? { actions: { 'user.created': 'Created user {{target}}' } }
                : {},
            ),
        }),
        { provide: PlatformStatisticsService, useValue: { getStatistics } },
        {
          provide: OperationRecordService,
          useValue: { getOperationRecords },
        },
        { provide: StartupService, useValue: { status: signal('success' as const) } },
        {
          provide: AccountPreferencesService,
          useValue: { timeZone, displayLocale: signal('en') },
        },
      ],
    }).compileComponents();

    TestBed.inject(AuthorizationService).setPermissions({
      permissions,
      isSuperAdmin: false,
      versionToken: 'r1',
    });
    await TestBed.inject(Router).navigateByUrl(url);
    fixture = TestBed.createComponent(Dashboard);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.componentInstance;
  }

  async function navigate(url: string): Promise<void> {
    await TestBed.inject(Router).navigateByUrl(url);
    fixture.detectChanges();
    await fixture.whenStable();
  }

  const query = (testId: string): HTMLElement | null =>
    fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

  const lastQuery = () => getStatistics.mock.calls.at(-1)?.[0];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    timeZone = signal<string | null>('UTC');
    getStatistics = vi.fn((statisticsQuery: StatisticsQuery) => of(statistics(statisticsQuery)));
    getOperationRecords = vi.fn(() => of({ items: [], totalCount: 0 }));
  });

  afterEach(async () => {
    fixture?.destroy();
    vi.useRealTimers();
  });

  it('shows no statistics and sends no request without the dashboard permission', async () => {
    await setup([PERMISSIONS.users.default]);

    expect(getStatistics).not.toHaveBeenCalled();
    expect(query('dashboard-range')).toBeNull();
    expect(query('kpi-totalUsers')).toBeNull();
  });

  it('loads the last 7 days in the display time zone by default', async () => {
    const dashboard = await setup([PERMISSIONS.dashboard.default]);

    expect(getStatistics).toHaveBeenCalledExactlyOnceWith({
      startDate: '2026-10-07',
      endDate: '2026-10-13',
      timeZone: 'UTC',
    });
    expect(dashboard.preset()).toBe('7d');
    expect(dashboard.summary()).toMatchObject({ preset: '7d', days: 7 });
  });

  it('asks with the browser time zone when the configured one cannot be used', async () => {
    timeZone.set('Mars/Olympus');

    await setup([PERMISSIONS.dashboard.default]);

    expect(lastQuery()?.timeZone).toBe(new Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('keeps the current preset selected when it is clicked again', async () => {
    const dashboard = await setup([PERMISSIONS.dashboard.default]);
    const current = fixture.nativeElement.querySelector(
      '[data-testid="dashboard-range"] [data-state="on"]',
    ) as HTMLButtonElement;

    current.click();
    fixture.detectChanges();

    expect(current.getAttribute('data-state')).toBe('on');
    expect(dashboard.preset()).toBe('7d');
    expect(getStatistics).toHaveBeenCalledOnce();
  });

  it('writes a preset to the URL and asks for that range', async () => {
    const dashboard = await setup([PERMISSIONS.dashboard.default]);

    dashboard.setPreset('today');
    await fixture.whenStable();

    expect(TestBed.inject(Router).url).toContain('startDate=2026-10-13&endDate=2026-10-13');
    expect(lastQuery()).toMatchObject({ startDate: '2026-10-13', endDate: '2026-10-13' });
    expect(dashboard.preset()).toBe('today');
  });

  it('restores a custom range from the URL and selects no preset', async () => {
    const dashboard = await setup(
      [PERMISSIONS.dashboard.default],
      '/?startDate=2026-09-01&endDate=2026-09-30',
    );

    expect(lastQuery()).toMatchObject({ startDate: '2026-09-01', endDate: '2026-09-30' });
    expect(dashboard.preset()).toBeNull();
  });

  it.each([
    '/?startDate=2026-10-01',
    '/?startDate=2026-10-10&endDate=2026-10-01',
    '/?startDate=2026-10-01&endDate=2026-10-14',
    '/?startDate=2025-01-01&endDate=2026-10-13',
    '/?startDate=2026-02-30&endDate=2026-03-01',
  ])('falls back to the last 7 days for an unusable URL range %s', async (url) => {
    await setup([PERMISSIONS.dashboard.default], url);

    expect(lastQuery()).toMatchObject({ startDate: '2026-10-07', endDate: '2026-10-13' });
  });

  it('takes the picked calendar days as they are and goes back to 7 days when cleared', async () => {
    const dashboard = await setup([PERMISSIONS.dashboard.default]);

    // 选择器给的是浏览器本地 Date，年月日就是选中的日历日，不经 UTC 换算
    dashboard.onRangePicked([new Date(2026, 8, 1), new Date(2026, 8, 15)]);
    await fixture.whenStable();
    expect(lastQuery()).toMatchObject({ startDate: '2026-09-01', endDate: '2026-09-15' });

    dashboard.onRangePicked(null);
    await fixture.whenStable();
    expect(lastQuery()).toMatchObject({ startDate: '2026-10-07', endDate: '2026-10-13' });
  });

  // 触发器比日历窄且贴近视口一侧（此宽度下区间选择器换行到行首）：默认 center 只有上下两个候选、没有对边回退，
  // CDK 会把浮层压到剩余宽度，日历伸出浮层；指定 start/end 时放不下会换到对边
  it('opens the range calendar at full width inside the viewport next to an edge', async () => {
    await page.viewport(768, 900);
    onTestFinished(() => page.viewport(1280, 800));
    await setup([PERMISSIONS.dashboard.default]);
    onTestFinished(() => document.querySelector('.cdk-overlay-container')?.remove());
    const trigger = query('dashboard-range-picker')!.querySelector('button')!;

    await userEvent.click(trigger);
    await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('true');

    const pane = document.querySelector<HTMLElement>('.cdk-overlay-pane')!.getBoundingClientRect();
    const calendar = document
      .querySelector<HTMLElement>('.cdk-overlay-pane hlm-calendar-range')!
      .getBoundingClientRect();
    expect(calendar.width).toBeGreaterThan(0);
    expect(pane.width).toBeGreaterThanOrEqual(calendar.width);
    expect(calendar.left).toBeGreaterThanOrEqual(0);
    expect(calendar.right).toBeLessThanOrEqual(window.innerWidth);
  });

  it('does not request recent operations without the dashboard permission', async () => {
    await setup([PERMISSIONS.operationRecords.default]);

    expect(getOperationRecords).not.toHaveBeenCalled();
    expect(query('dashboard-recent')).toBeNull();
  });

  it('sends a single request when retrying recent operations', async () => {
    getOperationRecords.mockReturnValueOnce(throwError(() => new Error('offline')));
    const dashboard = await setup([
      PERMISSIONS.dashboard.default,
      PERMISSIONS.operationRecords.default,
    ]);
    expect(dashboard.recentRecordsFailed()).toBe(true);

    dashboard.loadRecentRecords();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(getOperationRecords).toHaveBeenCalledTimes(2);
    expect(dashboard.recentRecords()).toEqual([]);
  });

  // 骨架、暂无与失败共用定高：三态切换时面板高度不变，失败保留 role="alert" 与重试
  it('keeps the recent operations panel height across loading, failure and empty', async () => {
    const pending = new Subject<never>();
    getOperationRecords.mockReturnValueOnce(pending);
    const dashboard = await setup([
      PERMISSIONS.dashboard.default,
      PERMISSIONS.operationRecords.default,
    ]);
    const panel = () => query('dashboard-recent')!;
    const heights: number[] = [];
    expect(panel().querySelector('[aria-busy="true"]')).not.toBeNull();
    heights.push(panel().getBoundingClientRect().height);

    pending.error(new Error('offline'));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(panel().querySelector('app-list-empty [role="alert"]')).not.toBeNull();
    heights.push(panel().getBoundingClientRect().height);

    panel().querySelector<HTMLButtonElement>('[data-testid="list-retry"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(dashboard.recentRecords()).toEqual([]);
    expect(panel().querySelector('ul > li > app-list-empty')).not.toBeNull();
    heights.push(panel().getBoundingClientRect().height);

    expect(new Set(heights).size).toBe(1);
  });

  it('shows the full target on hover for a shortened recent operation', async () => {
    const targetId = '12345678-90ab-cdef-1234-567890abcdef';
    getOperationRecords.mockReturnValue(
      of({
        items: [
          {
            id: 'r1',
            action: 'user.created',
            targetId,
            outcome: 'succeeded',
            creationTime: new Date(NOW - 60_000).toISOString(),
          },
        ],
        totalCount: 1,
      }),
    );
    await setup([PERMISSIONS.dashboard.default, PERMISSIONS.operationRecords.default]);
    const sentence = query('dashboard-recent')!.querySelector<HTMLElement>(
      '[data-testid="recent-action"]',
    )!;
    await expect.poll(() => sentence.textContent.trim()).toBe('Created user 12345678…');
    expect(sentence.tabIndex).toBe(0);
    await userEvent.hover(sentence);
    await expect
      .poll(() => document.querySelector('[role="tooltip"]')?.textContent?.trim())
      .toBe(`Created user ${targetId}`);
  });

  it('shows the target of a recent operation and opens one record detail at a time', async () => {
    const record = (id: string, targetName?: string) => ({
      id,
      action: 'order.shipped',
      targetId: `target-${id}`,
      targetName,
      authorizationBasis: 'App.Orders.Ship',
      outcome: 'failed' as const,
      failureCode: 'Order:Unknown',
      creationTime: new Date(NOW - 60_000).toISOString(),
    });
    getOperationRecords.mockReturnValue(
      of({ items: [record('r1', 'Order 42'), record('r2')], totalCount: 2 }),
    );
    const dashboard = await setup([
      PERMISSIONS.dashboard.default,
      PERMISSIONS.operationRecords.default,
    ]);

    // 名称优先，没有名称时取标识；未登记的动作码裸显示，句子里没有目标，补在旁边
    expect(dashboard.recentRows().map((row) => row.target)).toEqual(['Order 42', 'target-r2']);
    expect(query('dashboard-recent')?.textContent).toContain('Order 42');
    const toggles = () => [
      ...query('dashboard-recent')!.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'),
    ];
    expect(query('dashboard-recent')?.querySelector('app-operation-record-detail')).toBeNull();

    toggles()[0].click();
    fixture.detectChanges();
    expect(toggles()[0].getAttribute('aria-expanded')).toBe('true');
    const detail = query('dashboard-recent')?.querySelector('app-operation-record-detail');
    expect(detail?.textContent).toContain('Order:Unknown');
    // 窄屏折叠掉的目标名称在详情里仍在，标识也在
    expect(detail?.textContent).toContain('Order 42');
    expect(detail?.textContent).toContain('target-r1');

    toggles()[1].click();
    fixture.detectChanges();
    expect(toggles().map((toggle) => toggle.getAttribute('aria-expanded'))).toEqual([
      'false',
      'true',
    ]);
  });

  it('shows anonymous actors as anonymous and keeps the impersonator visible', async () => {
    getOperationRecords.mockReturnValue(
      of({
        items: [
          {
            id: 'r1',
            action: 'auth.login.failed',
            targetId: 'someone',
            outcome: 'failed',
            creationTime: new Date(NOW - 5 * 60_000).toISOString(),
          },
          {
            id: 'r2',
            action: 'user.updated',
            targetId: 'u-1',
            outcome: 'succeeded',
            actorId: 'u-2',
            actorName: 'Ada Lovelace',
            impersonatorName: 'Support',
            creationTime: new Date(NOW - 26 * 3_600_000).toISOString(),
          },
        ],
        totalCount: 2,
      }),
    );
    const dashboard = await setup([
      PERMISSIONS.dashboard.default,
      PERMISSIONS.operationRecords.default,
    ]);

    expect(dashboard.recentRows().map((row) => [row.actor, row.initials])).toEqual([
      [undefined, '?'],
      ['Ada Lovelace', 'AL'],
    ]);
    const times = [...query('dashboard-recent')!.querySelectorAll('app-relative-time-label time')];
    expect(times[0]?.textContent?.trim()).toBe('5 minutes ago');
    // 单测词条为空，文案回落成键名
    expect(times[1]?.textContent?.trim()).toBe('common.time.yesterdayAt');
    // 单测词条为空，文案回落成键名
    expect(query('dashboard-recent')?.textContent).toContain('platform.dashboard.recent.anonymous');
    expect(query('dashboard-recent')?.textContent).toContain(
      'platform.dashboard.recent.impersonatedBy',
    );
  });

  it('writes large values compactly and keeps the full number for the tooltip', async () => {
    getStatistics.mockImplementationOnce((statisticsQuery) =>
      of({
        ...statistics(statisticsQuery),
        totalUsers: { value: 48_200, previous: 40_000, series: [40_000, 48_200] },
      }),
    );
    const dashboard = await setup([PERMISSIONS.dashboard.default]);

    expect(dashboard.kpis().find((kpi) => kpi.id === 'totalUsers')).toMatchObject({
      valueText: '48.2K',
      valueFull: '48,200',
      change: 0.21,
    });
  });

  it('compares with the previous range and draws a sparkline only from a series', async () => {
    const dashboard = await setup([PERMISSIONS.dashboard.default]);

    const totalUsers = dashboard.kpis().find((kpi) => kpi.id === 'totalUsers');
    // 上期 8、本期 10：变化率是比例 0.25，界面写 +25%
    expect(totalUsers).toMatchObject({ value: 10, valueText: '10', valueFull: null, change: 0.25 });
    expect(query('kpi-totalUsers')?.textContent).toContain('+25%');
    expect(totalUsers?.sparkline).not.toBeNull();
    // 上一区间为 0 时没有可比口径，不给百分比
    expect(dashboard.kpis().find((kpi) => kpi.id === 'newUsers')?.change).toBeNull();
    expect(query('kpi-totalUsers')?.querySelector('button[aria-label]')).not.toBeNull();
  });

  it('keeps the comparison on one line however long the wording is', async () => {
    await setup([PERMISSIONS.dashboard.default]);
    fixture.detectChanges();

    // 完整口径放在提示里，卡片上的说法再长也只截断、不把这一行撑高
    const captions = Array.from(
      fixture.nativeElement.querySelectorAll('[data-testid="kpi-comparison"]'),
    ) as HTMLElement[];
    expect(captions.length).toBeGreaterThan(0);
    for (const caption of captions) {
      const badge = caption.parentElement!.querySelector('[hlmBadge]')!;
      expect(caption.parentElement!.getBoundingClientRect().height).toBeLessThanOrEqual(
        badge.getBoundingClientRect().height + 1,
      );
    }
  });

  it('offers daily or weekly only for ranges of two weeks or more, weekly by default past 31 days', async () => {
    const dashboard = await setup([PERMISSIONS.dashboard.default]);
    expect([dashboard.trendView(), dashboard.canChooseTrendView()]).toEqual(['day', false]);

    await navigate('/?startDate=2026-09-14&endDate=2026-10-13');
    expect([dashboard.trendView(), dashboard.canChooseTrendView()]).toEqual(['day', true]);
    dashboard.chosenTrendView.set('week');
    expect(dashboard.trendView()).toBe('week');

    // 换区间回到该区间的默认粒度
    await navigate('/?startDate=2026-08-01&endDate=2026-10-13');
    expect(dashboard.trendView()).toBe('week');

    await navigate('/?startDate=2026-10-13&endDate=2026-10-13');
    expect([dashboard.trendView(), dashboard.canChooseTrendView()]).toEqual(['hour', false]);
  });

  /** 实际渲染出来的横轴标签：最下面一行的文字，按从左到右的顺序。 */
  async function axisLabels(): Promise<SVGTextElement[]> {
    const chart = query('dashboard-trend')!;
    let labels: SVGTextElement[] = [];
    await vi.waitFor(() => {
      const texts = Array.from(chart.querySelectorAll<SVGTextElement>('svg text'));
      // 横轴标签在最下面一行
      const bottom = Math.max(...texts.map((text) => text.getBoundingClientRect().top));
      labels = texts.filter((text) => Math.abs(text.getBoundingClientRect().top - bottom) < 1);
      expect(labels.length).toBeGreaterThan(2);
    });
    return labels;
  }

  // 比的是图表给每个刻度的坐标（居中标签的 x），不量文字包围盒：包围盒随字体与平台的整像素取整抖动
  // （Linux 无头 Chromium 上同样等间隔的标签中心相差近 1px），而一年按日的窄图上相邻两点只差不到 1px，
  // 放宽到像素级容差就分不出"差一个点"的不等间隔。坐标保留两位小数，容差按此给
  function expectEvenlySpaced(labels: readonly SVGTextElement[]): void {
    // 缺失或空的 x 经 Number 会变成 0，所有间距都为 0 也算"等间隔"：先确认每个标签真的带着坐标
    const positions = labels.map((label) => {
      const x = label.getAttribute('x')?.trim();
      expect(x, 'axis label x').toBeTruthy();
      return Number(x);
    });
    expect(positions.every(Number.isFinite)).toBe(true);
    const gaps = positions.slice(1).map((position, index) => position - positions[index]);
    for (const gap of gaps) {
      expect(gap).toBeGreaterThan(0);
      expect(gap).toBeCloseTo(gaps[0], 1);
    }
  }

  // 横轴刻度等间隔、最近一个时段必有标签：类目轴把每天都当刻度候选，图表库的碰撞去重只防重叠、不保证等间隔
  it('spaces the trend axis labels evenly and labels the latest day', async () => {
    await setup([PERMISSIONS.dashboard.default]);
    await navigate('/?startDate=2026-09-14&endDate=2026-10-13');
    fixture.detectChanges();

    const labels = await axisLabels();
    expectEvenlySpaced(labels);
    const lastBucket = formatAppDate('2026-10-13T00:00:00.000Z', 'monthDay', 'UTC', 'en');
    expect(labels.at(-1)!.textContent?.trim()).toBe(lastBucket);
  });

  // 一年按日、手机宽度：点距不到 1px 时刻度照样等间隔
  it('keeps the axis labels evenly spaced for a year of days on a narrow screen', async () => {
    await page.viewport(390, 844);
    onTestFinished(() => page.viewport(1280, 800));
    const dashboard = await setup([PERMISSIONS.dashboard.default]);
    await navigate('/?startDate=2025-10-14&endDate=2026-10-13');
    dashboard.chosenTrendView.set('day');
    fixture.detectChanges();

    expectEvenlySpaced(await axisLabels());
  });

  it('lists attention items with a positive count, colored by severity, linked only with permission', async () => {
    const withoutUsers = await setup([PERMISSIONS.dashboard.default]);
    expect(
      withoutUsers.attention().map((item) => [item.id, item.severity, item.action, item.route]),
    ).toEqual([
      ['lockedUsers', 'destructive', 'handle', null],
      ['adminsWithoutTwoFactor', 'warning', 'review', null],
      ['unconfirmedEmailUsers', 'warning', 'review', null],
    ]);

    fixture.destroy();
    TestBed.resetTestingModule();
    const withUsers = await setup([PERMISSIONS.dashboard.default, PERMISSIONS.users.default]);
    expect(withUsers.attention()[0].route).toBe('/platform/users');
    // 件数含停用的人，跳转也要看全部
    expect(withUsers.attention().map((item) => item.queryParams)).toEqual([
      { isActive: 'all' },
      { isActive: 'all' },
      { isActive: 'all', isEmailVerified: 'false' },
    ]);
  });

  it('keeps the count of an attention item visible apart from its name', async () => {
    await setup([PERMISSIONS.dashboard.default]);
    fixture.detectChanges();

    // 名称在窄栏里会截断，数量独立成徽章，截断不会把它带走
    const rows = Array.from(query('dashboard-attention')!.querySelectorAll('li'));
    expect(rows.map((row) => row.querySelector('[hlmBadge]')?.textContent?.trim())).toEqual([
      '1',
      '2',
      '3',
    ]);
  });

  it('keeps only the latest request when the range changes quickly', async () => {
    const first = new Subject<PlatformStatisticsOutputDto>();
    const dashboard = await setup([PERMISSIONS.dashboard.default]);
    getStatistics.mockImplementationOnce(() => first);
    dashboard.setPreset('30d');
    await fixture.whenStable();
    dashboard.setPreset('7d');
    await fixture.whenStable();

    // 30 天的响应晚于 7 天回来，也不能覆盖当前区间
    first.next(statistics({ startDate: '2026-09-14', endDate: '2026-10-13', timeZone: 'UTC' }, 99));
    expect(dashboard.statistics()?.range.startDate).toBe('2026-10-07');
  });

  it('offers a retry when the first load fails', async () => {
    getStatistics.mockReturnValueOnce(throwError(() => new Error('offline')));
    const dashboard = await setup([PERMISSIONS.dashboard.default]);

    expect(query('dashboard-load-failed')).not.toBeNull();

    dashboard.loadStatistics();
    fixture.detectChanges();
    expect(dashboard.statistics()).not.toBeNull();
    expect(query('dashboard-load-failed')).toBeNull();
  });

  it('dims the earlier data while a new range loads and clears it when the request fails', async () => {
    const pending = new Subject<PlatformStatisticsOutputDto>();
    const dashboard = await setup([PERMISSIONS.dashboard.default]);
    getStatistics.mockReturnValueOnce(pending);

    dashboard.setPreset('30d');
    await fixture.whenStable();
    fixture.detectChanges();

    // 在途时保留旧区间的数据并淡化
    expect(dashboard.statistics()?.range.startDate).toBe('2026-10-07');
    expect(query('kpi-totalUsers')?.parentElement?.classList).toContain('opacity-50');

    pending.error(new Error('offline'));
    fixture.detectChanges();

    // 失败清空，原位给重试；重试成功后恢复
    expect(dashboard.statistics()).toBeNull();
    expect(query('dashboard-load-failed')).not.toBeNull();
    expect(query('kpi-totalUsers')).toBeNull();

    dashboard.loadStatistics();
    fixture.detectChanges();
    expect(dashboard.statistics()?.range.startDate).toBe('2026-09-14');
    expect(query('dashboard-load-failed')).toBeNull();
  });

  it('keeps comparing the same progress for kept data after the time zone moves past midnight', async () => {
    const dashboard = await setup([PERMISSIONS.dashboard.default]);
    expect(dashboard.includesToday()).toBe(true);
    getStatistics.mockReturnValueOnce(new Subject<PlatformStatisticsOutputDto>());

    // UTC 12:00 在 +14 时区已是 10-14：新区间请求在途，保留的仍是截到此刻的 10-07 – 10-13
    timeZone.set('Pacific/Kiritimati');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(lastQuery()?.endDate).toBe('2026-10-14');
    expect(dashboard.statistics()?.range.endDate).toBe('2026-10-13');
    expect(dashboard.includesToday()).toBe(true);
  });

  it('compares the whole previous range once the kept range has ended', async () => {
    getStatistics.mockImplementationOnce((statisticsQuery) =>
      of({
        ...statistics(statisticsQuery),
        range: {
          ...statistics(statisticsQuery).range,
          endDate: '2026-10-12',
          end: '2026-10-13T00:00:00Z',
        },
      }),
    );
    const dashboard = await setup([PERMISSIONS.dashboard.default]);

    expect(dashboard.includesToday()).toBe(false);
  });
});
