import { NgTemplateOutlet } from '@angular/common';
import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideChevronDown } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmToggleGroupImports } from '@spartan-ng/helm/toggle-group';

import { OverflowFit } from '../../directives/overflow-fit';

export interface StatusSegment {
  value: string;
  label: string;
  /** 很少单独查看的状态（如停用、过期、归档）：固定收进末格「更多」。 */
  more?: boolean;
}

/**
 * 列表的主状态分段，单选，始终只有一格选中。「全部」默认在首位；放不下的从后往前收进末格「更多」，标了 `more`
 * 的始终在里面。选中的放不下时换到行内；固定收起的由末格显示它的文字。
 */
@Component({
  selector: 'app-status-segment-filter',
  imports: [
    NgTemplateOutlet,
    TranslocoDirective,
    NgIcon,
    HlmButton,
    ...HlmDropdownMenuImports,
    ...HlmToggleGroupImports,
    OverflowFit,
  ],
  providers: [provideIcons({ lucideChevronDown })],
  templateUrl: './status-segment-filter.html',
  host: { class: 'block min-w-0 max-w-full max-sm:w-full' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StatusSegmentFilter {
  readonly label = input.required<string>();
  readonly options = input.required<readonly StatusSegment[]>();
  /** 选中的状态，「全部」为 null。 */
  readonly value = input<string | null>(null);
  readonly valueChange = output<string | null>();
  /** 默认范围不是「全部」时把「全部」放到末位，默认项由 `options` 的首项给出。 */
  readonly allLast = input(false, { transform: booleanAttribute });

  private readonly current = computed(() => this.value() ?? 'all');
  /** 可以排在行内的分段。 */
  protected readonly segments = computed<readonly StatusSegment[]>(() => {
    const all = { value: 'all', label: '' };
    const inline = this.options().filter((option) => !option.more);
    return this.allLast() ? [...inline, all] : [all, ...inline];
  });
  /** 固定收起的分段。 */
  protected readonly folded = computed(() => this.options().filter((option) => option.more));
  /** 选中的是固定收起的那一段时，由末格显示。 */
  protected readonly picked = computed(() =>
    this.folded().find((option) => option.value === this.current()),
  );
  protected readonly selected = computed(() =>
    this.segments().findIndex((segment) => segment.value === this.current()),
  );

  protected hiddenSegments(fit: OverflowFit): StatusSegment[] {
    return [...this.segments().filter((_, index) => !fit.isVisible(index)), ...this.folded()];
  }

  protected select(value: unknown): void {
    // 菜单里已选中的项再点不算切换，与行内一致
    if (typeof value !== 'string' || value === this.current()) return;
    this.valueChange.emit(value === 'all' ? null : value);
  }
}
