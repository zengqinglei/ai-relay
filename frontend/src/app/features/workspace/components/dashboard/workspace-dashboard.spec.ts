import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
// prettier-ignore
import {
  provideRouter,
} from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { Observable, of, throwError } from 'rxjs';

import enTexts from '../../../../../../public/i18n/en.json';
import enWorkspace from '../../../../../../public/i18n/workspace/en.json';
import { pseudoCatalog } from '../../../../core/i18n/pseudo-locale.testing';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { CommandPaletteService } from '../../../../core/services/command-palette-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { StartupService } from '../../../../core/services/startup-service';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { TruncatedTooltip } from '../../../../shared/directives/truncated-tooltip';
import {
  TwoFactorStatusOutputDto,
  UserSessionOutputDto,
} from '../../../../shared/dtos/account-security.dto';
import { parkPointer } from '../../../../shared/utils/pointer.testing';
import { WorkbenchService } from '../../services/workbench-service';
import { WorkspaceDashboard } from './workspace-dashboard';

/** 工作台：常用动作与快捷入口按状态和权限出现，安全检查不把「未取回」当成「未开启」，加载失败可重试。 */
describe('WorkspaceDashboard', () => {
  let fixture: ComponentFixture<WorkspaceDashboard>;
  let twoFactor: () => Observable<TwoFactorStatusOutputDto>;
  let sessions: () => Observable<UserSessionOutputDto[]>;

  async function setup(permissions: string[] = []): Promise<WorkspaceDashboard> {
    await TestBed.configureTestingModule({
      imports: [WorkspaceDashboard],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en']),
        {
          provide: WorkbenchService,
          useValue: { getTwoFactorStatus: () => twoFactor(), getSessions: () => sessions() },
        },
        { provide: StartupService, useValue: { status: signal('success' as const) } },
      ],
    }).compileComponents();

    TestBed.inject(AuthorizationService).setPermissions({
      permissions,
      isSuperAdmin: false,
      versionToken: 'r1',
    });
    // 先建好设置上下文（连带语言服务），否则首帧渲染途中创建它会让结构指令重入。
    TestBed.inject(AccountPreferencesService);
    fixture = TestBed.createComponent(WorkspaceDashboard);
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture.componentInstance;
  }

  beforeEach(() => {
    twoFactor = () =>
      of({
        enabled: false,
        passkeys: [],
        passkeysAvailable: true,
        recoveryCodesLeft: 0,
        requiredByPolicy: false,
      });
    sessions = () => of([]);
  });

  afterEach(() => fixture?.destroy());

  it('opens the command palette from the search box', async () => {
    vi.spyOn(Navigator.prototype, 'platform', 'get').mockReturnValue('Win32');
    await setup();
    const search = fixture.nativeElement.querySelector('[data-testid="workbench-search"]');
    expect(search.querySelector('kbd').textContent).toBe('Ctrl K');

    search.click();

    expect(TestBed.inject(CommandPaletteService).isOpen()).toBe(true);
    TestBed.inject(CommandPaletteService).close();
  });

  // 欢迎区有搜索入口时顶栏收起同一个入口；离开这一页要复位，否则别的页面顶栏也没有搜索
  it('hides the header search only while the workbench is shown', async () => {
    await setup();
    const layout = TestBed.inject(LayoutService);
    expect(layout.pageHasSearch()).toBe(true);

    fixture.destroy();
    expect(layout.pageHasSearch()).toBe(false);
  });

  it('adds the admin platform shortcut only with platform access', async () => {
    const withoutAccess = await setup();
    expect(withoutAccess.shortcuts().map((link) => link.route)).not.toContain('/platform');

    fixture.destroy();
    TestBed.resetTestingModule();
    const withAccess = await setup([PERMISSIONS.users.default]);
    const administration = withAccess.shortcuts().find((link) => link.route === '/platform');
    expect(administration).toBeDefined();
    expect(administration!.label).toBe('menu.platform');
  });

  /**
   * 截断的卡片标签聚焦时给出全文、失焦收起（真实计时器）；放得下的断言提示指令判定为未启用，
   * 不靠等一段时间没看到提示。
   */
  async function expectCardTooltip(card: HTMLElement, text: string, truncated: boolean) {
    const directive = fixture.debugElement
      .queryAll(By.directive(TruncatedTooltip))
      .find((element) => element.nativeElement === card)!
      .injector.get(TruncatedTooltip);
    expect(directive.truncated(), text).toBe(truncated);
    if (!truncated) {
      return;
    }
    const tooltip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
    // 先处理滚动再聚焦。聚焦引起的滚动事件可能在提示打开后才派发，Spartan 会在滚动时收起提示。
    const { scrollX, scrollY } = window;
    const onScroll = vi.fn();
    window.addEventListener('scroll', onScroll, { once: true });
    try {
      card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      if (window.scrollX !== scrollX || window.scrollY !== scrollY) {
        await expect.poll(() => onScroll.mock.calls.length).toBe(1);
      }
    } finally {
      window.removeEventListener('scroll', onScroll);
    }
    card.focus({ preventScroll: true });
    await expect.poll(() => tooltip()?.textContent?.trim()).toBe(text);
    card.blur();
    await expect.poll(() => tooltip()).toBeNull();
  }

  // 伪语言按标签容量放宽文案（frontend-i18n.md §5）：卡片收到最小宽度 13rem 时标签仍单行、不撑出卡片，
  // 截断的标签聚焦时给出全文，放得下的不提示
  it('keeps pseudo-locale shortcut labels on one line at the minimum card width', async () => {
    await setup([PERMISSIONS.users.default]);
    TestBed.inject(TranslocoService).setTranslation(
      pseudoCatalog({ ...enTexts, workspace: enWorkspace }),
      'en',
    );
    fixture.detectChanges();
    await fixture.whenStable();
    const host: HTMLElement = fixture.nativeElement;
    const nav = host.querySelector<HTMLElement>('[data-testid="workbench-shortcuts"] nav')!;
    nav.style.width = '13rem';
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await fixture.whenStable();
    // 卡片布局定下来之后把残留的物理指针移开：落在哪张卡片上，它的提示就会在聚焦之前先被悬停打开
    await parkPointer();
    await expect.poll(() => document.querySelector('[role="tooltip"]')).toBeNull();

    const cards = Array.from(nav.querySelectorAll<HTMLElement>('a[hlmCard]'));
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      const label = card.querySelector<HTMLElement>('.truncate')!;
      const text = label.textContent!.trim();
      // 文案来自词条：伪语言的方括号在，写死的文案没有
      expect(text).toMatch(/^\[.+\]$/);
      expect(label.getBoundingClientRect().width, text).toBeGreaterThan(0);
      const lineHeight = Number.parseFloat(getComputedStyle(label).lineHeight);
      expect(label.getBoundingClientRect().height, text).toBeLessThan(lineHeight * 1.5);
      expect(card.scrollWidth, text).toBeLessThanOrEqual(card.clientWidth);
      const truncated = label.scrollWidth > label.clientWidth;
      await expectCardTooltip(card, text, truncated);
    }
    // 受压确实发生：最长的英文标签（Account & security）按容量放宽后，在最小宽度的卡片里放不下
    const security = nav.querySelector<HTMLElement>(
      'a[href="/workspace/settings/security"] .truncate',
    )!;
    expect(security.scrollWidth).toBeGreaterThan(security.clientWidth);
    expect(nav.scrollWidth).toBeLessThanOrEqual(nav.clientWidth);
  });

  it('suggests turning on two-factor only when it is known to be off', async () => {
    const dashboard = await setup();
    expect(dashboard.quickActions().map((action) => action.icon)).toContain('lucideLock');

    fixture.destroy();
    TestBed.resetTestingModule();
    twoFactor = () =>
      of({
        enabled: true,
        passkeys: [],
        passkeysAvailable: true,
        recoveryCodesLeft: 8,
        requiredByPolicy: false,
      });
    const enabled = await setup();
    expect(enabled.quickActions().map((action) => action.icon)).not.toContain('lucideLock');
  });

  it('does not report two-factor as off before its status arrives', async () => {
    twoFactor = () => throwError(() => new Error('offline'));
    const dashboard = await setup();

    expect(dashboard.securityChecks().twoFactorEnabled).toBeNull();
    expect(dashboard.securityPassed()).toBe(false);
    expect(dashboard.quickActions().map((action) => action.icon)).not.toContain('lucideLock');
  });

  it('shows how many security checks pass', async () => {
    twoFactor = () =>
      of({
        enabled: true,
        passkeys: [],
        passkeysAvailable: true,
        recoveryCodesLeft: 8,
        requiredByPolicy: false,
      });
    const dashboard = await setup();

    // 测试用户的邮箱未验证：有邮件能力时两项里通过一项，没有时只评价两步验证
    expect(dashboard.securityProgress()).toEqual({ done: 1, total: 2 });
  });

  it('moves the relative time of devices forward with a minute clock and stops it when destroyed', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      vi.setSystemTime(Date.parse('2026-10-13T12:00:00Z'));
      sessions = () =>
        of([
          {
            id: 's1',
            creationTime: '2026-10-01T00:00:00Z',
            lastSeenTime: '2026-10-13T11:59:30Z',
            userAgent: null,
            isCurrent: true,
          },
        ]);
      const dashboard = await setup();
      const time = () =>
        (fixture.nativeElement as HTMLElement)
          .querySelector('[data-testid="workbench-devices"] app-relative-time-label time')
          ?.textContent?.trim();
      // 单测词条为空，"刚刚"回落成键名
      expect(time()).toBe('common.time.justNow');

      vi.advanceTimersByTime(60_000);
      fixture.detectChanges();
      expect(time()).toBe('1 minute ago');

      const before = dashboard.now();
      fixture.destroy();
      vi.advanceTimersByTime(120_000);
      expect(dashboard.now()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries loading devices after a failure', async () => {
    sessions = () => throwError(() => new Error('offline'));
    const dashboard = await setup();
    expect(dashboard.sessionsFailed()).toBe(true);

    sessions = () =>
      of([
        {
          id: 's1',
          creationTime: '2026-10-01T00:00:00Z',
          lastSeenTime: '2026-10-12T00:00:00Z',
          userAgent: null,
          isCurrent: true,
        },
      ]);
    dashboard.loadSessions();

    expect(dashboard.sessionsFailed()).toBe(false);
    expect(dashboard.deviceRows()).toHaveLength(1);
  });
});
