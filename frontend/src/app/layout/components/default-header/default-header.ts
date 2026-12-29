import { ChangeDetectionStrategy, Component, DestroyRef, inject, input } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideSearch } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmKbdImports } from '@spartan-ng/helm/kbd';
import { HlmSeparatorImports } from '@spartan-ng/helm/separator';
import { HlmSidebarTrigger } from '@spartan-ng/helm/sidebar';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';

import { LanguageSwitcher } from '../../../core/components/language-switcher/language-switcher';
import { ThemeModeToggle } from '../../../core/components/theme-mode-toggle/theme-mode-toggle';
import { CommandPaletteService } from '../../../core/services/command-palette-service';
import { LayoutService } from '../../../core/services/layout-service';
import { shortcutLabel } from '../../../shared/utils/shortcut-label';
import { PageBreadcrumb } from '../page-breadcrumb/page-breadcrumb';
import { UserMenu } from '../user-menu/user-menu';
import { WorkspaceNav } from '../workspace-nav/workspace-nav';

@Component({
  selector: 'app-default-header',
  standalone: true,
  imports: [
    // 基础布局依赖；通知 / 本地化组件按条件补充。
    HlmButton,
    NgIcon,
    ThemeModeToggle,
    HlmSidebarTrigger,
    PageBreadcrumb,
    ...HlmKbdImports,
    ...HlmSeparatorImports,
    ...HlmTooltipImports,
    UserMenu,
    WorkspaceNav,
    LanguageSwitcher,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideSearch })],
  templateUrl: './default-header.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DefaultHeader {
  /**
   * `sidebar`：配合侧栏，左侧是折叠按钮与面包屑，搜索在右侧控件最前，头像在最右。
   * `topbar`：没有侧栏，左侧是品牌与导航，头像放在最右。
   */
  readonly layout = input<'sidebar' | 'topbar'>('sidebar');

  readonly layoutService = inject(LayoutService);
  protected readonly commandPalette = inject(CommandPaletteService);
  protected readonly sidebarShortcut = shortcutLabel('B');
  protected readonly searchShortcut = shortcutLabel('K');

  constructor() {
    // 离开布局时清掉页面标题与面包屑上级：页头随布局销毁、早于下一页设置标题，不清的话认证页会挂着上一页的标题。
    inject(DestroyRef).onDestroy(() => {
      this.layoutService.title.set('');
      this.layoutService.trail.set([]);
    });
  }
}
