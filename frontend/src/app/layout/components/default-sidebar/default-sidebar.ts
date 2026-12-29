// prettier-ignore
import {
  ChangeDetectionStrategy, Component, inject,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { HlmSidebarImports, HlmSidebarService } from '@spartan-ng/helm/sidebar';

import { LayoutService } from '../../../core/services/layout-service';
import { TruncatedTooltip } from '../../../shared/directives/truncated-tooltip';
import { MenuItem, NAVIGATION_ICONS, NavigationService } from '../../services/navigation-service';
import { SystemSwitcher } from '../system-switcher/system-switcher';

@Component({
  selector: 'app-default-sidebar',
  standalone: true,
  // prettier-ignore
  imports: [
    RouterLink,
    NgIcon,
    ...HlmSidebarImports,
    SystemSwitcher,
    TruncatedTooltip,
    TranslocoDirective,
  ],
  // prettier-ignore
  providers: [provideIcons({
    ...NAVIGATION_ICONS,
  })],
  // 侧栏用 inset 变体：主内容区（hlmSidebarInset）按兄弟元素的 peer 状态浮成圆角面板，而 hlm-sidebar
  // 包在本组件里、不是它的兄弟，所以把 peer 与桌面端的状态属性转到组件宿主上。手机端侧栏是抽屉，不转。
  host: {
    class: 'peer',
    '[attr.data-variant]': "sidebarService.isMobile() ? null : 'inset'",
    '[attr.data-state]': 'sidebarService.isMobile() ? null : sidebarService.state()',
  },
  templateUrl: './default-sidebar.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DefaultSidebar {
  readonly layoutService = inject(LayoutService);
  private readonly navigation = inject(NavigationService);
  protected readonly sidebarService = inject(HlmSidebarService);

  readonly menuGroups = this.navigation.menuGroups;

  isItemActive(item: MenuItem): boolean {
    return this.navigation.isItemActive(item);
  }
}
