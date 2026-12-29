import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { BrnDialogState } from '@spartan-ng/brain/dialog';
import { HlmCommandImports } from '@spartan-ng/helm/command';

import { CommandPaletteService } from '../../../core/services/command-palette-service';
import { SystemDirectoryService } from '../../../core/services/system-directory-service';
import { NAVIGATION_ICONS, NavigationService } from '../../services/navigation-service';

/**
 * 命令面板：列出当前区按权限裁剪后的菜单与可切换的区域，选中即跳转。每个布局放一个，⌘K / Ctrl+K
 * 开合；入口按钮只调 {@link CommandPaletteService}。
 */
@Component({
  selector: 'app-command-palette',
  standalone: true,
  // prettier-ignore
  imports: [
    NgIcon,
    ...HlmCommandImports,
    TranslocoDirective,
  ],
  providers: [provideIcons(NAVIGATION_ICONS)],
  host: { '(document:keydown)': 'onKeydown($event)' },
  templateUrl: './command-palette.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CommandPalette {
  readonly directory = inject(SystemDirectoryService);
  protected readonly palette = inject(CommandPaletteService);
  private readonly navigation = inject(NavigationService);
  private readonly router = inject(Router);

  protected readonly menuGroups = this.navigation.menuGroups;
  protected readonly otherAreas = computed(() =>
    this.navigation.areaOptions().filter((area) => !area.current),
  );

  protected onKeydown(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.palette.toggle();
    }
  }

  protected onStateChange(state: BrnDialogState): void {
    if (state === 'closed') {
      this.palette.close();
    }
  }

  protected goToArea(route: string): void {
    this.palette.close();
    this.navigation.goToArea(route);
  }

  protected go(route: string): void {
    this.palette.close();
    void this.router.navigateByUrl(route);
  }
}
