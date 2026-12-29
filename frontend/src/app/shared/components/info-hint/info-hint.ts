import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideInfo } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmPopoverImports } from '@spartan-ng/helm/popover';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';

import { PopoverAria } from '../../directives/popover-aria';

/**
 * 标题、标签旁的说明：一个信息图标。鼠标悬停或键盘聚焦时用 Tooltip 显示说明；点按（含触屏，Tooltip 按设计
 * 不响应触摸）打开同文的 Popover，再点一次、点别处或按 Escape 收起，打开期间不再出 Tooltip，免得同时两份。
 *
 * 说明要让读屏不打开也能读到时，由使用方另把同一段文字关联到控件（设置行放进 Field 的隐藏描述）。
 * 按钮在粗指针下按项目约定放大到 44px，负外边距让它不撑高所在的标题行。
 */
@Component({
  selector: 'app-info-hint',
  imports: [NgIcon, HlmButton, HlmTooltipImports, HlmPopoverImports, PopoverAria],
  providers: [provideIcons({ lucideInfo })],
  templateUrl: './info-hint.html',
  // 行内原子盒：嵌在文字里不拆开所在段落；在 flex 行里随 items-center 居中
  host: { class: 'inline-flex align-middle' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InfoHint {
  /** 说明文字；换行处分行显示。 */
  readonly text = input.required<string>();
  /** 按钮与弹出框的可访问名（如“说明：锁定时长”）；不给时用说明文字本身。 */
  readonly label = input<string>();

  protected readonly open = signal(false);
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');

  protected onStateChanged(state: 'open' | 'closed'): void {
    this.open.set(state === 'open');
    if (state === 'open') {
      // 打开前 Tooltip 可能已经弹出（鼠标悬停，或点按让按钮带上 focus-visible），禁用只挡住之后的弹出。
      // Brain 没有公开的收起方法：按 Tooltip 自己的“指针离开”收起它（按收起延迟异步关闭）
      this.trigger().nativeElement.dispatchEvent(
        new PointerEvent('pointerleave', { pointerType: 'mouse' }),
      );
    }
  }
}
