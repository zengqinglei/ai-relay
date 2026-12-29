import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  TemplateRef,
  computed,
  contentChild,
  inject,
  input,
  output,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideListFilter, lucideRotateCcw } from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSheetImports } from '@spartan-ng/helm/sheet';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';

import { ToolbarFit } from '../../directives/toolbar-fit';
import { dateRangeSamples } from '../../utils/date-range-query';

@Component({
  selector: 'app-list-filter-reset',
  host: { class: 'contents' },
  // prettier-ignore
  imports: [
    NgTemplateOutlet,
    NgIcon,
    HlmButton,
    HlmBadge,
    ...HlmSheetImports,
    HlmTooltip,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideListFilter, lucideRotateCcw })],
  templateUrl: './list-filter-reset.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ListFilterReset {
  readonly active = input.required<boolean>();
  readonly rangeSelected = input(false);
  /** 日期区间的格式化函数与占位文字：工具栏按它们在当前语言下的最长写法给区间控件定宽。 */
  readonly rangeFormat = input<(dates: [Date, Date]) => string>();
  readonly rangePlaceholder = input('');
  readonly resetFilters = output<void>();
  protected readonly range = contentChild<TemplateRef<unknown>>('dateRange');
  protected readonly fit = inject(ToolbarFit);
  /** 收起时没有日期区间可收进筛选面板：重置与其他操作一样只留图标，不为它单开面板。 */
  protected readonly iconOnly = computed(() => this.fit.collapsed() && !this.range());
  protected readonly rangeTexts = computed(() => {
    const format = this.rangeFormat();
    return [...(format ? dateRangeSamples(format) : []), this.rangePlaceholder()];
  });
}
