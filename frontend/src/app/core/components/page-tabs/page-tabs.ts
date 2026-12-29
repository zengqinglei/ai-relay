import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideChevronDown } from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmTabsImports } from '@spartan-ng/helm/tabs';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';

import { OverflowFit } from '../../../shared/directives/overflow-fit';
import { AppNumber } from '../../../shared/pipes/app-number-pipe';
import { AccountPreferencesService } from '../../services/account-preferences-service';

export interface PageTab {
  value: string;
  label: string;
  /** 待关注件数；`loading` 放小转圈，`failed` 显示 —，不给就不显示。 */
  count?: number | 'loading' | 'failed';
  /** 件数的含义：行内页签在悬停、聚焦与读屏时给出，「更多」里显示在名称下方。 */
  hint?: string;
}

/**
 * 页面标题下的页签：Spartan 下划线页签，靠起始侧、按文字宽度排。一行放不下时多出来的收进「更多」，
 * 当前页签始终露出，收起部分的件数合计标在「更多」上。抽屉、弹窗里的页签用 `appTabsScroll`。
 */
@Component({
  selector: 'app-page-tabs',
  imports: [
    NgTemplateOutlet,
    TranslocoDirective,
    NgIcon,
    HlmBadge,
    HlmButton,
    HlmSpinner,
    ...HlmDropdownMenuImports,
    ...HlmTabsImports,
    ...HlmTooltipImports,
    OverflowFit,
    AppNumber,
  ],
  providers: [provideIcons({ lucideChevronDown })],
  host: { class: 'block min-w-0' },
  templateUrl: './page-tabs.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PageTabs {
  readonly tabs = input.required<readonly PageTab[]>();
  readonly value = input.required<string>();
  /** 页签组的可访问名称。 */
  readonly label = input.required<string>();
  readonly valueChange = output<string>();

  protected readonly locale = inject(AccountPreferencesService).displayLocale;
  protected readonly selected = computed(() =>
    this.tabs().findIndex((tab) => tab.value === this.value()),
  );

  protected hiddenTabs(fit: OverflowFit): PageTab[] {
    return this.tabs().filter((_, index) => !fit.isVisible(index));
  }

  /** 件数合计；没有数字或合计为 0 时不标。 */
  protected total(tabs: readonly PageTab[]): number | undefined {
    const sum = tabs.reduce((n, { count }) => n + (typeof count === 'number' ? count : 0), 0);
    return sum || undefined;
  }

  protected change(value: string): void {
    if (value && value !== this.value()) this.valueChange.emit(value);
  }
}
