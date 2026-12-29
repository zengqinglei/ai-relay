import { Directive } from '@angular/core';
import { classes } from '@spartan-ng/helm/utils';

/**
 * 状态徽章前的圆点：用 `::before` 画一个当前文字色的小圆点，不插 DOM，颜色随徽章变体走。
 * 由 `app-status-badge` 内部挂在 `hlmBadge` 上；页面的状态一律用该组件并传 `tone`（界面规范 §2.3），不直接挂本指令。
 */
@Directive({ selector: '[appStatusDot]' })
export class StatusDot {
  constructor() {
    classes(
      () =>
        "before:size-1.5 before:shrink-0 before:rounded-full before:bg-current before:content-['']",
    );
  }
}
