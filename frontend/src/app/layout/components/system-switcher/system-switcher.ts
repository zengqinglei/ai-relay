// prettier-ignore
import { ChangeDetectionStrategy, Component, inject,
  computed,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCheck, lucideChevronsUpDown } from '@ng-icons/lucide';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmSidebarImports, HlmSidebarService } from '@spartan-ng/helm/sidebar';

import { LayoutService } from '../../../core/services/layout-service';
import { SystemDirectoryService } from '../../../core/services/system-directory-service';
import { Logo } from '../../../shared/components/logo/logo';

@Component({
  selector: 'app-system-switcher',
  // prettier-ignore
  imports: [RouterLink, Logo, ...HlmSidebarImports,
    NgIcon, ...HlmDropdownMenuImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideCheck, lucideChevronsUpDown })],
  templateUrl: './system-switcher.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SystemSwitcher {
  readonly layout = inject(LayoutService);
  private readonly sidebar = inject(HlmSidebarService);
  readonly side = computed(() => (this.sidebar.isMobile() ? 'bottom' : 'right'));
  readonly directory = inject(SystemDirectoryService);
  readonly currentName = computed(
    () => this.directory.systems().find((system) => system.isCurrent)?.displayName ?? '',
  );
}
