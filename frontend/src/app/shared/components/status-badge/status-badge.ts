import { BreakpointObserver } from '@angular/cdk/layout';
import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideInfo } from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmPopoverImports } from '@spartan-ng/helm/popover';
import { HlmTooltip } from '@spartan-ng/helm/tooltip';
import { map } from 'rxjs';

import { PopoverAria } from '../../directives/popover-aria';
import { StatusDot } from '../../directives/status-dot';
import { TruncatedTooltip } from '../../directives/truncated-tooltip';

import type { BadgeVariants } from '@spartan-ng/helm/badge';

const COARSE_POINTER = '(pointer: coarse)';

/** 状态档位（界面规范 §2.3）：颜色只提示需要处理的情况，不用 success。 */
export type StatusTone = 'neutral' | 'muted' | 'warning' | 'destructive';

/** 档位到徽章变体的对照；不用本组件的地方（如自绘状态）按它取色。 */
export const STATUS_TONE_VARIANTS: Record<StatusTone, BadgeVariants['variant']> = {
  neutral: 'secondary',
  muted: 'outline',
  warning: 'warning',
  destructive: 'destructive',
};

let nextReasonId = 0;

/**
 * 状态徽章，带状态圆点；`tone` 给档位，组件换算成徽章变体。非正常状态有记录原因时传 `reason`：整枚徽章变成可聚焦按钮，尾部带 i 图标，
 * 悬停或聚焦显示 Tooltip（原因并进按钮的可访问名称），触屏点按打开 Popover（经 `aria-describedby` 关联）；读屏都读得到同一段文字。
 * 窄列加 `truncate`：徽章随容器收窄、文字单行省略，截断时可聚焦并经 Tooltip 显示全文（有原因时全文并进原因提示）。
 * 放在表格列单元格（`td[appColumn]`）里时自动截断，长译文不越出列宽。
 */
@Component({
  selector: 'app-status-badge',
  imports: [
    HlmBadge,
    StatusDot,
    HlmTooltip,
    ...HlmPopoverImports,
    PopoverAria,
    NgTemplateOutlet,
    NgIcon,
    TruncatedTooltip,
  ],
  providers: [provideIcons({ lucideInfo })],
  templateUrl: './status-badge.html',
  host: {
    class: 'inline-flex align-middle',
    '[class.shrink-0]': '!truncated()',
    '[class.min-w-0]': 'truncated()',
    '[class.max-w-full]': 'truncated()',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StatusBadge {
  readonly label = input.required<string>();
  readonly tone = input<StatusTone>('neutral');
  /** 非正常状态的原因；为空时就是普通徽章。 */
  readonly reason = input<string | null>();
  /** 窄列单行截断，截断时提示全文。 */
  readonly truncate = input(false, { transform: booleanAttribute });
  /** 单元格内容常经值模板（`ngTemplateOutlet`）渲染，注入不到单元格组件，按 DOM 位置判断。 */
  private readonly inTableCell = signal(false);
  /** 实际是否截断：显式要求，或位于表格列单元格里。 */
  protected readonly truncated = computed(() => this.truncate() || this.inTableCell());

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterNextRender(() => this.inTableCell.set(host.closest('td[data-column-type]') !== null));
  }
  protected readonly coarsePointer = toSignal(
    inject(BreakpointObserver)
      .observe(COARSE_POINTER)
      .pipe(map(({ breakpoints }) => breakpoints[COARSE_POINTER] === true)),
    { initialValue: false },
  );
  protected readonly variant = computed(() => STATUS_TONE_VARIANTS[this.tone()]);
  protected readonly reasonId = `status-badge-reason-${nextReasonId++}`;
}
