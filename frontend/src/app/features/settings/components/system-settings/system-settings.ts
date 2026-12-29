import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, NavigationEnd, Router } from '@angular/router';
import { TranslocoDirective, translateObjectSignal, translateSignal } from '@jsverse/transloco';
import { provideIcons } from '@ng-icons/core';
import {
  lucideActivity,
  lucideArchive,
  lucideGlobe,
  lucideLogIn,
  lucideMail,
  lucideSettings,
  lucideShieldCheck,
  lucideUserPlus,
} from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmEmptyImports } from '@spartan-ng/helm/empty';
import { filter, map } from 'rxjs';

import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { LayoutService } from '../../../../core/services/layout-service';
import {
  groupPath,
  groupSettings,
  settingsInScope,
} from '../../../../core/settings/setting-groups';
// prettier-ignore
import { provideSettingWriteGuard,
  SETTING_REAUTHENTICATION,
} from '../../setting-write-guard';
import { SettingsPageState } from '../../settings-page-state';
import { SettingsPanelLink, SettingsShell } from '../../widgets/settings-shell/settings-shell';

/**
 * 各分组在面板导航上的图标。只影响外观：没登记的分组照样出现，用通用图标。
 * 面板本身由后端分组决定，这里**不是**面板清单。
 */
const GROUP_ICONS: Readonly<Record<string, string>> = {
  Display: 'lucideGlobe',
  Registration: 'lucideUserPlus',
  Security: 'lucideShieldCheck',
  Email: 'lucideMail',
  ExternalLogin: 'lucideLogIn',
  Operations: 'lucideActivity',
  Retention: 'lucideArchive',
};

/**
 * 系统设置：本租户（或宿主）下所有人的默认值与策略。一个后端分组就是一个面板，名称、顺序与可见性
 * 都来自后端，前端不另列面板清单。
 */
@Component({
  selector: 'app-system-settings',
  providers: [
    SettingsPageState,
    // 写入要求近期验证（敏感设置：安全策略、外部连接与机密值）时确认身份，验证后重发；本人取消即不写
    ...provideSettingWriteGuard(),
    provideIcons({
      lucideActivity,
      lucideArchive,
      lucideGlobe,
      lucideLogIn,
      lucideMail,
      lucideSettings,
      lucideShieldCheck,
      lucideUserPlus,
    }),
  ],
  // prettier-ignore
  imports: [
    ...HlmEmptyImports,
    HlmButton,
    ReauthenticateDialog,
    SettingsShell,
    TranslocoDirective,
  ],
  templateUrl: './system-settings.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SystemSettings {
  private readonly layoutService = inject(LayoutService);
  /** 页面标题；平台侧与菜单同名。 */
  private readonly title = translateSignal('settings.system.title', {}, { scope: 'settings' });
  private readonly hostTitle = translateSignal('layout.sidebar.platformSettings');
  protected readonly heading = computed(() =>
    this.layoutService.isHostScope() ? this.hostTitle() : this.title(),
  );
  private readonly pageState = inject(SettingsPageState);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  /** 各面板的设置写入经此确认身份（见 {@link provideSettingWriteGuard}）。 */
  protected readonly reauth = inject(SETTING_REAUTHENTICATION);
  /** 各分组的说明：整段取成对象，词条到达与语言切换时随之重算；未登记的分组没有说明。 */
  private readonly groupDescriptions = translateObjectSignal(
    'settings.groupDescriptions',
    {},
    { scope: 'settings' },
  );
  /** 整组都是进程级设置时的说明：生效范围接在面板说明后，延迟放进标题旁的提示。 */
  private readonly hostScopeTexts = translateObjectSignal(
    'settings.hostScope',
    {},
    { scope: 'settings' },
  );

  protected readonly panels = computed<SettingsPanelLink[]>(() => {
    const descriptions: Readonly<Record<string, string>> = this.groupDescriptions();
    const hostScope: Readonly<Record<string, string>> = this.hostScopeTexts();
    return groupSettings(settingsInScope(this.pageState.settings(), 'system')).map((group) => {
      // 进程级设置整个系统共用一份：说清影响谁、多久在所有服务器生效
      const hostOnly = group.settings.every((setting) => setting.allowsHostScope);
      const description = descriptions[group.key] ?? '';
      return {
        path: groupPath(group.key),
        label: group.label,
        icon: GROUP_ICONS[group.key] ?? 'lucideSettings',
        description,
        hint: hostOnly ? hostScope['hint'] : undefined,
      };
    });
  });

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  protected readonly loading = this.pageState.loading;

  /** 设置已取回、却没有一个可管理的分组（只有系统设置的入口权限）。 */
  protected readonly noPanels = computed(
    () => this.pageState.loaded() && !this.pageState.loadError() && this.panels().length === 0,
  );

  /**
   * 首次加载失败的原因，仅在还没进入任何面板时由本页显示：
   * 带着面板地址进来时，面板自己会显示同一个错误态。
   */
  protected readonly loadError = computed(() => {
    this.url(); // 子路由随导航变化，地址变了要重算
    return this.route.firstChild?.snapshot.paramMap.has('group')
      ? null
      : this.pageState.loadError();
  });

  /** 错误态里的重试：取回后面板导航出现，再按惯例落到第一个面板。 */
  protected reload(): void {
    this.pageState.load();
  }

  constructor() {
    effect(() => this.layoutService.title.set(this.heading()));

    // 没带面板（直接进 /platform/settings）或带了一个不存在的面板（旧链接、换了上下文）时，
    // 落到第一个面板。面板要等设置取回才知道，所以不能写成路由表里的静态重定向。
    // 一个可管理的分组都没有时，带着面板地址进来（收藏的旧链接）也回到不带面板的地址，空态只由本页给出一份。
    effect(() => {
      const panels = this.panels();
      if (!this.pageState.loaded()) {
        return;
      }

      const current = this.url().split(/[?#]/)[0].split('/').pop();
      if (panels.length === 0) {
        if (this.route.firstChild?.snapshot.paramMap.has('group')) {
          void this.router.navigate(['.'], { relativeTo: this.route, replaceUrl: true });
        }
        return;
      }

      if (!panels.some((panel) => panel.path === current)) {
        void this.router.navigate([panels[0].path], { relativeTo: this.route, replaceUrl: true });
      }
    });
  }
}
