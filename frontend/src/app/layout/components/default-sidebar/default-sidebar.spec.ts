import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { Translation, TranslocoService } from '@jsverse/transloco';
import { HlmSidebarImports, HlmSidebarService } from '@spartan-ng/helm/sidebar';
import { Subject } from 'rxjs';

import enTexts from '../../../../../public/i18n/en.json';
import { lineCount, pseudoCatalog } from '../../../core/i18n/pseudo-locale.testing';
import { provideTranslocoTesting } from '../../../core/i18n/transloco.testing';
import { AuthorizationService } from '../../../core/services/authorization-service';
import { LayoutService } from '../../../core/services/layout-service';
import { SystemDirectoryService } from '../../../core/services/system-directory-service';
import {
  PERMISSIONS,
  PLATFORM_ENTRY_PERMISSIONS,
} from '../../../shared/constants/permission.constants';
import { TruncatedTooltip } from '../../../shared/directives/truncated-tooltip';
import { expectTouchTarget, setCoarsePointer } from '../../../shared/utils/coarse-pointer.testing';
import { focusWithKeyboard } from '../../../shared/utils/keyboard-focus.testing';
import { parkPointer } from '../../../shared/utils/pointer.testing';
import { NavigationService } from '../../services/navigation-service';
import { DefaultSidebar } from './default-sidebar';

// 空词条下 translate() 回落成键名，所以这里按**键**断言：分组骨架与文案无关，
// 改一句中文不该让这组用例变红。
const WORK = 'layout.sidebar.groupWork';
const BUSINESS = 'layout.sidebar.groupBusiness';
const IDENTITY = 'layout.sidebar.groupIdentity';
const INTEGRATIONS = 'layout.sidebar.groupIntegrations';
const AUDIT = 'layout.sidebar.groupAudit';
const SYSTEM = 'layout.sidebar.groupSystem';

/**
 * 侧栏菜单的信息架构：钉住两个区的分组骨架、不留兜底组、个人设置只在工作空间、
 * 权限不足的组整组消失。
 */
describe('DefaultSidebar menu groups', () => {
  /** 只构造类，不渲染模板：分组是类上的 computed，模板依赖与信息架构无关的 sidebar 上下文。 */
  function build(options: { platform: boolean; permissions?: readonly string[] }): DefaultSidebar {
    const granted = new Set(options.permissions ?? []);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        // 真实 LayoutService 的 isPlatform 由路由派生，要靠导航才能切换；
        // 本组用例要的只是"当前在哪个区"这一个输入。
        {
          provide: LayoutService,
          useValue: {
            isPlatform: signal(options.platform),
            isHostScope: signal(options.platform),
            currentUrl: signal(options.platform ? '/platform' : '/workspace/dashboard'),
          },
        },
        {
          provide: AuthorizationService,
          useValue: {
            hasAny: (...permissions: string[]) => permissions.some((p) => granted.has(p)),
            canAccessPlatform: () => options.platform,
          },
        },
        ...provideTranslocoTesting(),
      ],
    });

    return TestBed.runInInjectionContext(() => new DefaultSidebar());
  }

  const groupsOf = (sidebar: DefaultSidebar) => sidebar.menuGroups().map((group) => group.label);
  const routesOf = (sidebar: DefaultSidebar) =>
    sidebar.menuGroups().flatMap((group) => group.items.map((item) => item.route));

  it('orders workspace groups as work → business with no fallback group', () => {
    const sidebar = build({ platform: false });

    expect(groupsOf(sidebar)).toEqual([WORK, BUSINESS]);
    expect(routesOf(sidebar)).toEqual([
      '/workspace/dashboard',
      '/workspace/chat',
      '/workspace/subscriptions',
      '/workspace/usage',
    ]);
  });

  // 个人设置只有头像菜单一个入口；工作空间侧由上一条的精确 toEqual 覆盖，这里只查平台侧。
  it('leaves the personal settings entry out of the menu tree', () => {
    const everything = Object.values(PERMISSIONS).map((group) => group.default);

    expect(routesOf(build({ platform: true, permissions: everything }))).not.toContain(
      '/workspace/settings',
    );
  });

  it('orders platform groups work → identity & access → developer → audit → system', () => {
    const permissions = [
      PERMISSIONS.users.default,
      PERMISSIONS.roles.default,
      PERMISSIONS.settings.default,
      PERMISSIONS.operationRecords.default,
      PERMISSIONS.openApplications.default,
    ];
    const expected = [WORK, IDENTITY];
    expected.push(INTEGRATIONS);
    expected.push(AUDIT);
    expected.push(SYSTEM);

    const sidebar = build({ platform: true, permissions });

    expect(groupsOf(sidebar)).toEqual(expected);
    expect(routesOf(sidebar)).toContain('/platform/settings');
  });

  // 能看到任一平台菜单项的账号都必须进得了 /platform，反之入口权限也不能放进一个看不到任何菜单的空平台：
  // 少一项，那个岗位的账号菜单为空、还会被重定向走；多一项，进来只看到工作组。
  it('matches platform entry permissions one-to-one with platform menu items', () => {
    const everything = Object.values(PERMISSIONS).map((group) => group.default);
    const allRoutes = routesOf(build({ platform: true, permissions: everything }));
    TestBed.resetTestingModule();

    expect(routesOf(build({ platform: true, permissions: PLATFORM_ENTRY_PERMISSIONS }))).toEqual(
      allRoutes,
    );
    // 仪表盘随平台常驻，它的权限只决定统计是否可见；其余入口权限各自带出一个菜单项
    for (const permission of PLATFORM_ENTRY_PERMISSIONS) {
      TestBed.resetTestingModule();
      expect(
        routesOf(build({ platform: true, permissions: [permission] })).length,
        permission,
      ).toBeGreaterThan(permission === PERMISSIONS.dashboard.default ? 0 : 1);
    }
  });

  // 权限不足时整组消失，不留一个空标题——空标题看起来像加载失败。
  it('shows only the work group on the platform without admin permissions', () => {
    const sidebar = build({ platform: true });

    expect(groupsOf(sidebar)).toEqual([WORK]);
    expect(routesOf(sidebar)).toEqual(['/platform']);
  });
});

/**
 * 菜单文案随词条到达更新：首次读菜单时词条可能还在路上，靠同步 translate() 会把键名
 * 留在菜单上。
 */
describe('DefaultSidebar menu labels', () => {
  it('shows the translated labels once translations arrive after the first read', () => {
    const translations = new Subject<Translation>();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: LayoutService,
          useValue: {
            isPlatform: signal(false),
            isHostScope: signal(false),
            currentUrl: signal('/workspace/dashboard'),
          },
        },
        {
          provide: AuthorizationService,
          useValue: { hasAny: () => true, canAccessPlatform: () => false },
        },
        ...provideTranslocoTesting(['en'], { getTranslation: () => translations }),
      ],
    });
    const sidebar = TestBed.runInInjectionContext(() => new DefaultSidebar());
    const labels = () => sidebar.menuGroups().map((group) => group.label);
    expect(labels()).not.toContain('Work');

    translations.next({ layout: { sidebar: { groupWork: 'Work', groupBusiness: 'Business' } } });
    translations.complete();

    expect(labels()).toEqual(['Work', 'Business']);
  });
});

/** 与默认布局同样的包法：侧栏放在 hlmSidebarWrapper 里，宽度变量与折叠状态都从这里来。 */
@Component({
  selector: 'app-test-sidebar-host',
  imports: [DefaultSidebar, ...HlmSidebarImports],
  template: `<div hlmSidebarWrapper class="h-svh"><app-default-sidebar /></div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class SidebarHost {}

/**
 * 伪语言按标签容量放宽文案（frontend-i18n.md §5）：展开的侧栏里分组标题与菜单项仍完整放下；
 * 品牌块的应用名随项目改名、长度不定，放不下时单行截断，不撑出侧栏。
 */
describe('DefaultSidebar pseudo locale', () => {
  for (const platform of [true, false]) {
    it(`fits the ${platform ? 'platform' : 'workspace'} menu into the expanded sidebar`, async () => {
      TestBed.configureTestingModule({
        // prettier-ignore
        providers: [
          provideRouter([]),
          provideHttpClient(),
          provideHttpClientTesting(),
        { provide: SystemDirectoryService, useValue: { systems: signal([]), switchTo: vi.fn() } },
          {
            provide: LayoutService,
            useValue: {
              isPlatform: signal(platform),
              isHostScope: signal(platform),
              currentUrl: signal(platform ? '/platform' : '/workspace/dashboard'),
              homeRoute: signal('/workspace/dashboard'),
            },
          },
          {
            provide: AuthorizationService,
            useValue: { hasAny: () => true, canAccessPlatform: () => true },
          },
          ...provideTranslocoTesting(),
        ],
      });
      TestBed.inject(TranslocoService).setTranslation(pseudoCatalog(enTexts), 'en');
      const fixture = TestBed.createComponent(SidebarHost);
      TestBed.inject(HlmSidebarService).setOpen(true);
      fixture.autoDetectChanges();
      await fixture.whenStable();
      const host = fixture.nativeElement as HTMLElement;

      const sidebar = Array.from(
        host.querySelectorAll<HTMLElement>('[data-sidebar="sidebar"]'),
      ).find((panel) => panel.getBoundingClientRect().width > 0)!;
      const labels = Array.from(
        sidebar.querySelectorAll<HTMLElement>(
          '[data-sidebar="group-label"], [data-slot="sidebar-menu-button"] > span:last-child',
        ),
      );
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) {
        const text = label.textContent!.trim();
        // 文案来自词条：伪语言的方括号在，写死的文案没有
        expect(text).toMatch(/^\[.+\]$/);
        expect(label.getBoundingClientRect().width, text).toBeGreaterThan(0);
        // 完整放下：没被截断，也没折成两行
        if (label.scrollWidth > label.clientWidth)
          expect(getComputedStyle(label).textOverflow).toBe('ellipsis');
        expect(lineCount(label), text).toBe(1);
      }

      // 单系统品牌块只保留应用名，不再显示区域。
      const brand = Array.from(
        sidebar.querySelectorAll<HTMLElement>('[data-testid="system-home"] > span'),
      );
      expect(brand).toHaveLength(1);
      for (const line of brand) {
        const box = line.getBoundingClientRect();
        expect(box.width > 0 && box.height > 0, line.textContent!).toBe(true);
        expect(line.textContent!.trim()).toMatch(/^\[.+\]$/);
        expect(lineCount(line), line.textContent!).toBe(1);
      }
      expect(sidebar.scrollWidth).toBeLessThanOrEqual(sidebar.clientWidth);
    });
  }
});

/** 菜单可能超过一屏、名称可能放不下：折叠后仍能滚到末项，展开时被截断的名称有全文入口。 */
describe('DefaultSidebar overflowing menu', () => {
  const LONG = 'Cross-border settlement reconciliation workspace';

  async function render(open: boolean) {
    const item = (index: number) => ({
      label: index === 0 ? LONG : `Item ${index}`,
      route: `/item-${index}`,
      icon: 'lucideUserCog',
    });
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: NavigationService,
          useValue: {
            menuGroups: signal([
              { label: 'Work', items: Array.from({ length: 40 }, (_, index) => item(index)) },
            ]),
            isItemActive: () => false,
          },
        },
        { provide: SystemDirectoryService, useValue: { systems: signal([]), switchTo: vi.fn() } },
        ...provideTranslocoTesting(),
      ],
    });
    const fixture = TestBed.createComponent(SidebarHost);
    const sidebar = TestBed.inject(HlmSidebarService);
    sidebar.setOpen(open);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const link = (index: number) => host.querySelector<HTMLElement>(`a[href="/item-${index}"]`)!;
    return { fixture, host, link, sidebar };
  }

  const tooltip = () => document.querySelector('[role="tooltip"]')?.textContent?.trim();

  it('scrolls the collapsed menu to its last item', async () => {
    const { host, link } = await render(false);
    const content = host.querySelector<HTMLElement>('[data-slot="sidebar-content"]')!;
    expect(content.scrollHeight).toBeGreaterThan(content.clientHeight);
    // overflow: hidden 也能用脚本滚动，所以先断言用户滚得动
    expect(getComputedStyle(content).overflowY).toBe('auto');
    expect(getComputedStyle(content).overflowX).toBe('hidden');

    link(39).scrollIntoView({ block: 'nearest' });
    expect(link(39).getBoundingClientRect().bottom).toBeLessThanOrEqual(
      content.getBoundingClientRect().bottom,
    );
  });

  it('shows the full name only for a cut item when expanded and for every item when collapsed', async () => {
    await parkPointer();
    const { fixture, host, link, sidebar } = await render(true);
    const truncated = (index: number) =>
      fixture.debugElement
        .queryAll(By.directive(TruncatedTooltip))
        .find((element) => element.nativeElement === link(index))!
        .injector.get(TruncatedTooltip)
        .truncated();
    expect(host.querySelector('[data-collapsible="icon"]')).toBeNull();

    await focusWithKeyboard(link(0));
    await expect.poll(tooltip).toBe(LONG);
    link(0).blur();
    await expect.poll(tooltip).toBeUndefined();
    expect(truncated(1)).toBe(false);

    sidebar.setOpen(false);
    await expect.poll(() => truncated(1)).toBe(true);
    await focusWithKeyboard(link(1));
    await expect.poll(tooltip).toBe('Item 1');
    link(1).blur();

    sidebar.setOpen(true);
    await expect.poll(() => truncated(1)).toBe(false);
    expect(truncated(0)).toBe(true);
  });
});

/** 折叠成图标轨时按钮原本只有 32px 见方；触屏下侧栏加宽，按钮宽高都到 44px 且整块可点。 */
describe('DefaultSidebar touch targets', () => {
  afterEach(() => setCoarsePointer(false));

  it('keeps every collapsed menu button a full 44px target on touch screens', async () => {
    await setCoarsePointer(true);
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SystemDirectoryService, useValue: { systems: signal([]), switchTo: vi.fn() } },
        ...provideTranslocoTesting(),
      ],
    });
    const fixture = TestBed.createComponent(SidebarHost);
    TestBed.inject(HlmSidebarService).setOpen(false);
    fixture.detectChanges();
    await fixture.whenStable();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[data-collapsible="icon"]')).not.toBeNull();
    const buttons = host.querySelectorAll('[data-slot="sidebar-menu-button"]');
    expect(buttons.length).toBeGreaterThan(0);
    buttons.forEach(expectTouchTarget);
    // 只露图标：按钮放大后，没收起的文字会从图标旁边露出来
    const labels = Array.from(host.querySelectorAll('[data-slot="sidebar-menu-button"] > span'));
    expect(labels.filter((label) => label.getBoundingClientRect().width > 0)).toEqual([]);
    expect(host.querySelector('[data-testid="sidebar-search"]')).toBeNull();
    expect(host.querySelector('[data-testid="user-menu-trigger"]')).toBeNull();
  });
});
