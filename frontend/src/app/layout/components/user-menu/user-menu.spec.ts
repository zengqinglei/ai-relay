import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { provideTranslocoTesting } from '../../../core/i18n/transloco.testing';
import { AuthService } from '../../../core/services/auth-service';
import { AuthorizationService } from '../../../core/services/authorization-service';
import { LayoutService } from '../../../core/services/layout-service';
import { UserMenu } from './user-menu';

// 空词条下 translate() 回落成键名，所以按**键**断言：改一句中文不该让这组用例变红。
const WORKSPACE = 'menu.workspace';
const PLATFORM = 'menu.platform';
const PERSONAL_SETTINGS = 'menu.personalSettings';
const LOGOUT = 'menu.logout';

/**
 * 头像菜单的构成按完整序列断言：个人设置在这里有入口（管理平台也能直达），且没有「切换租户」
 * （见 docs/standards/frontend-navigation.md「导航与菜单分组」）。
 */
describe('UserMenu items', () => {
  /**
   * `platform`（当前所在区）与 `canAccessPlatform`（能否进管理侧）是独立输入：
   * "回管理平台"只在管理员待在工作空间时出现。
   */
  function build(options: {
    platform: boolean;
    canAccessPlatform?: boolean;
    workspace?: string;
  }): UserMenu {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        // 真实 LayoutService 的 isPlatform 由路由派生，要靠导航才能切换；
        // 本组用例要的只是"当前在哪个区"这一个输入。
        {
          provide: LayoutService,
          useValue: {
            scopePath: (route: string) => route,
            isPlatform: signal(options.platform),
            isHostScope: signal(false),
            currentUrl: signal(options.platform ? '/platform' : '/workspace/dashboard'),
          },
        },
        {
          provide: AuthorizationService,
          useValue: { canAccessPlatform: () => options.canAccessPlatform ?? options.platform },
        },
        // currentUser / current 只被模板用到，这组用例只构造类；给出去是为了满足注入。
        { provide: AuthService, useValue: { currentUser: signal(null), logout: () => undefined } },
        ...provideTranslocoTesting(),
      ],
    });

    return TestBed.runInInjectionContext(() => new UserMenu());
  }

  // 分隔线不是菜单项，只是视觉分隔；比较序列时去掉它。
  const labelsOf = (menu: UserMenu) =>
    menu
      .userMenuItems()
      .filter((item) => !item.separator)
      .map((item) => item.label);

  const personalItems = [PERSONAL_SETTINGS];

  it('shows only the personal group and sign-out to a regular user', () => {
    expect(labelsOf(build({ platform: false }))).toEqual([...personalItems, LOGOUT]);
  });

  it('adds an entry back to the workspace on the platform', () => {
    expect(labelsOf(build({ platform: true }))).toEqual([WORKSPACE, ...personalItems, LOGOUT]);
  });

  it('adds an entry to the admin platform for an admin in the workspace', () => {
    const menu = build({ platform: false, canAccessPlatform: true });
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    expect(labelsOf(menu)).toEqual([PLATFORM, ...personalItems, LOGOUT]);

    menu.userMenuItems().find((item) => item.label === PLATFORM)!.action!();
    expect(navigate).toHaveBeenCalledWith(['/platform']);
  });

  it('points personal settings to the workspace settings page, even on the admin platform', () => {
    const menu = build({ platform: true });
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigate').mockResolvedValue(true);

    menu.userMenuItems().find((item) => item.label === PERSONAL_SETTINGS)!.action!();

    // /platform/settings 是系统默认值与策略（管理动作），两者不能混
    expect(navigate).toHaveBeenCalledWith(['/workspace/settings']);
  });
});

/** 头像：没有图片时显示首字母，不向站外要默认头像；触发器与菜单头部同一写法。 */
describe('UserMenu avatar', () => {
  async function render(
    variant: 'sidebar' | 'topbar',
    avatar?: string,
  ): Promise<ComponentFixture<UserMenu>> {
    const user = {
      username: 'alice',
      displayName: 'Mia Chen',
      email: 'alice@example.test',
      tenantId: null,
      avatar,
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: LayoutService,
          useValue: {
            scopePath: (route: string) => route,
            isPlatform: signal(false),
            isHostScope: signal(false),
            currentUrl: signal('/workspace/dashboard'),
          },
        },
        { provide: AuthorizationService, useValue: { canAccessPlatform: () => false } },
        { provide: AuthService, useValue: { currentUser: signal(user), logout: () => undefined } },
        ...provideTranslocoTesting(),
      ],
    });
    const fixture = TestBed.createComponent(UserMenu);
    fixture.componentRef.setInput('variant', variant);
    await fixture.whenStable();
    (fixture.nativeElement as HTMLElement).querySelector('button')!.click();
    await expect.poll(() => document.querySelector('hlm-dropdown-menu')).not.toBeNull();
    return fixture;
  }

  /** 触发器与菜单头部各一个头像。 */
  const avatars = () => [...document.querySelectorAll<HTMLElement>('[data-slot="avatar"]')];

  for (const variant of ['sidebar', 'topbar'] as const) {
    it(`shows the initial without requesting an image in the ${variant} variant`, async () => {
      await render(variant);

      expect(avatars()).toHaveLength(2);
      for (const avatar of avatars()) {
        expect(avatar.querySelector('img')).toBeNull();
        const fallback = avatar.querySelector<HTMLElement>('[data-slot="avatar-fallback"]')!;
        expect(fallback.textContent?.trim()).toBe('M');
        expect(getComputedStyle(fallback).visibility).toBe('visible');
      }
    });

    it(`shows the uploaded image in the ${variant} variant`, async () => {
      const image =
        'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      await render(variant, image);

      expect(avatars().map((avatar) => avatar.querySelector('img')?.src)).toEqual([image, image]);
    });
  }
});
