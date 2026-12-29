// prettier-ignore
import {
  ChangeDetectionStrategy,
  Component,
  createEnvironmentInjector,
  DestroyRef,
  effect,
  EnvironmentInjector,
  inject,
  NO_ERRORS_SCHEMA,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RouterTestingHarness } from '@angular/router/testing';
import { translateSignal, TranslocoService } from '@jsverse/transloco';
import { page, userEvent } from 'vitest/browser';

import { LanguageSwitcher } from '../../../core/components/language-switcher/language-switcher';
import { ThemeModeToggle } from '../../../core/components/theme-mode-toggle/theme-mode-toggle';
import { ConfirmService } from '../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../core/i18n/transloco.testing';
import { provideAppRouter } from '../../../core/routing/router-config';
import { AuthorizationService } from '../../../core/services/authorization-service';
import { LayoutService } from '../../../core/services/layout-service';
import { DefaultLayout } from '../../default/default-layout';
import { WorkspaceLayout } from '../../workspace/workspace-layout';
import { DefaultSidebar } from '../default-sidebar/default-sidebar';
import { UserMenu } from '../user-menu/user-menu';
import { DefaultHeader } from './default-header';

/**
 * 页面标题只在带页头的布局里设置；离开布局（去登录页、落地页）时页头负责清掉，
 * 否则浏览器标签页会一直挂着上一个布局页的标题。
 */
describe('DefaultHeader page title', () => {
  it('clears the page title when the header leaves with its layout', () => {
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        provideAppRouter([]),
        ...provideTranslocoTesting(),
      ],
    });
    const layout = TestBed.inject(LayoutService);
    // 只构造类、不渲染模板：页头随布局销毁时，它所在的注入上下文随之销毁
    const scope = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    scope.runInContext(() => new DefaultHeader());

    layout.title.set('Users');
    layout.trail.set([{ label: 'Tenants', link: '/platform/tenants' }]);
    expect(layout.title()).toBe('Users');

    scope.destroy();

    expect(layout.title()).toBe('');
    expect(layout.trail()).toEqual([]);
  });
});

/** 与真实页面同一写法设置标题；页面自己的标题从 h2 起。 */
@Component({
  selector: 'app-test-users-page',
  template: '<h2>Content</h2>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class UsersPage {
  constructor() {
    const layout = inject(LayoutService);
    const title = translateSignal('page.users');
    effect(() => layout.title.set(title()));
  }
}

@Component({
  selector: 'app-test-roles-page',
  template: '<h2>Content</h2>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class RolesPage {
  constructor() {
    inject(LayoutService).title.set('Roles');
  }
}

/** 嵌套页：与真实页面同一写法设置上级，离开时清空。 */
@Component({
  selector: 'app-test-user-detail-page',
  template: '<h2>Content</h2>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class UserDetailPage {
  constructor() {
    const layout = inject(LayoutService);
    layout.trail.set([{ label: 'Users', link: '/workspace/users' }]);
    layout.title.set('User detail');
    inject(DestroyRef).onDestroy(() => layout.trail.set([]));
  }
}

@Component({
  selector: 'app-test-untitled-page',
  template: '<h2>Content</h2>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class UntitledPage {}

/**
 * 两种已登录布局的 h1 都由页头按 `LayoutService.title` 输出（视觉隐藏），未设标题不输出；
 * 抽屉与对话框的名称仍取自各自的标题，不受它影响。
 */
describe('Layout page heading', () => {
  async function setUp(): Promise<RouterTestingHarness> {
    // 与标题无关、又各自依赖会话与后端的部件不渲染
    TestBed.overrideComponent(DefaultLayout, {
      remove: { imports: [DefaultSidebar] },
      add: { schemas: [NO_ERRORS_SCHEMA] },
    });
    // prettier-ignore
    TestBed.overrideComponent(DefaultHeader, {
      remove: {
        imports: [
          UserMenu,
          ThemeModeToggle,
          LanguageSwitcher,
        ],
      },
      add: { schemas: [NO_ERRORS_SCHEMA] },
    });
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        provideAppRouter([
          {
            path: 'platform',
            component: DefaultLayout,
            children: [
              { path: 'users', component: UsersPage },
              { path: 'roles', component: RolesPage },
            ],
          },
          {
            path: 'workspace',
            component: WorkspaceLayout,
            children: [
              { path: 'users', component: UsersPage },
              { path: 'users/detail', component: UserDetailPage },
              { path: 'untitled', component: UntitledPage },
            ],
          },
        ]),
        // 工作空间顶栏菜单按权限裁剪，这里全部放行
        {
          provide: AuthorizationService,
          useValue: { hasAny: () => true, canAccessPlatform: () => true },
        },
        ...provideTranslocoTesting(['en', 'zh-CN']),
      ],
    });
    const transloco = TestBed.inject(TranslocoService);
    transloco.setTranslation({ page: { users: 'Users' } }, 'en');
    transloco.setTranslation({ page: { users: '用户管理' } }, 'zh-CN');
    return RouterTestingHarness.create();
  }

  async function visit(harness: RouterTestingHarness, url: string): Promise<void> {
    await harness.navigateByUrl(url);
    await harness.fixture.whenStable();
  }

  /** 按文档顺序列出全部标题：缺 h1、多出 h1 与跳级都会体现在这里。 */
  function headings(harness: RouterTestingHarness): string[] {
    const host = harness.fixture.nativeElement as HTMLElement;
    return [...host.querySelectorAll('h1, h2, h3, h4, h5, h6')].map(
      (heading) => `${heading.tagName.toLowerCase()} ${heading.textContent?.trim()}`,
    );
  }

  it.each(['/platform/users', '/workspace/users'])(
    'outputs the page title as the only h1, visually hidden, at %s',
    async (url) => {
      const harness = await setUp();
      await visit(harness, url);

      expect(headings(harness)).toEqual(['h1 Users', 'h2 Content']);
      const h1 = (harness.fixture.nativeElement as HTMLElement).querySelector('h1')!;
      expect(h1.classList).toContain('sr-only');
      expect(h1.hasAttribute('aria-hidden')).toBe(false);
    },
  );

  it('names shortcuts after the modifier key of the platform', async () => {
    vi.spyOn(Navigator.prototype, 'platform', 'get').mockReturnValue('Win32');
    const harness = await setUp();
    const host = harness.fixture.nativeElement as HTMLElement;

    await visit(harness, '/platform/users');
    expect(host.querySelector('[data-testid="header-search"] kbd')!.textContent).toBe('Ctrl K');
    await visit(harness, '/workspace/users');
    expect(host.querySelector('[data-testid="header-search"] kbd')!.textContent).toBe('Ctrl K');
  });

  it('follows route changes and outputs no h1 for a page without a title', async () => {
    const harness = await setUp();
    await visit(harness, '/platform/users');

    await visit(harness, '/platform/roles');
    expect(headings(harness)).toEqual(['h1 Roles', 'h2 Content']);

    // 换布局时页头随旧布局销毁并清空标题，上一页的标题不会带过来
    await visit(harness, '/workspace/untitled');
    expect(headings(harness)).toEqual(['h2 Content']);
  });

  it('shows the breadcrumb above the topbar content only for nested pages', async () => {
    const harness = await setUp();
    const host = harness.fixture.nativeElement as HTMLElement;
    // 顶栏页头里没有面包屑，正文上方的面包屑只在设了上级时出现
    await visit(harness, '/workspace/users');
    expect(host.querySelector('app-page-breadcrumb')).toBeNull();

    await visit(harness, '/workspace/users/detail');
    const crumb = host.querySelector('app-page-breadcrumb')!;
    expect(crumb.closest('header')).toBeNull();
    expect(crumb.querySelector('[data-testid="breadcrumb-parent"] a')!.getAttribute('href')).toBe(
      '/workspace/users',
    );
    expect(crumb.querySelector('[data-slot="breadcrumb-page"]')!.textContent!.trim()).toBe(
      'User detail',
    );
    // 与正文同在纵向 flex 列里：面包屑只占一行，正文拿走其余高度（宿主带 flex-1 时会和正文平分）
    expect(crumb.getBoundingClientRect().height).toBeLessThan(64);

    // 嵌套页离开时清空上级，回到一级页面不留旧上级
    await visit(harness, '/workspace/users');
    expect(host.querySelector('app-page-breadcrumb')).toBeNull();
  });

  it('follows the active language', async () => {
    const harness = await setUp();
    await visit(harness, '/workspace/users');

    TestBed.inject(TranslocoService).setActiveLang('zh-CN');
    await harness.fixture.whenStable();

    expect(headings(harness)).toEqual(['h1 用户管理', 'h2 Content']);
  });

  it('leaves sheet and dialog names to their own titles', async () => {
    // 导航抽屉的触发器只在窄屏显示
    await page.viewport(390, 844);
    onTestFinished(() => page.viewport(1280, 800));
    const harness = await setUp();
    await visit(harness, '/workspace/users');
    const host = harness.fixture.nativeElement as HTMLElement;
    const body = host.ownerDocument.body;
    // 浮层挂在 document 上；名称取 aria-labelledby 指向的元素
    const nameOf = (overlay: Element) =>
      body.ownerDocument.getElementById(overlay.getAttribute('aria-labelledby')!)?.textContent;

    // 窄屏导航抽屉
    await userEvent.click(
      host.querySelector<HTMLButtonElement>('[data-testid="workspace-nav-trigger"]')!,
    );
    await vi.waitFor(() => expect(body.querySelector('[role="dialog"]')).not.toBeNull());
    const sheet = body.querySelector('[role="dialog"]')!;
    expect(nameOf(sheet)?.trim()).toBe(sheet.querySelector('h2')!.textContent!.trim());

    void TestBed.inject(ConfirmService).open({ header: 'Delete user', message: 'Sure?' });
    await vi.waitFor(() => expect(body.querySelector('[role="alertdialog"]')).not.toBeNull());
    expect(nameOf(body.querySelector('[role="alertdialog"]')!)?.trim()).toBe('Delete user');

    expect(headings(harness)[0]).toBe('h1 Users');
    body.querySelectorAll('.cdk-overlay-container').forEach((container) => container.remove());
  });
});
