import { FlexibleConnectedPositionStrategy } from '@angular/cdk/overlay';
import { Directive, inject } from '@angular/core';
import { BrnPopover } from '@spartan-ng/brain/popover';
import { fitInsideViewport } from '@spartan-ng/helm/utils';

@Directive({
  selector: '[hlmPopover],hlm-popover',
  exportAs: 'hlmPopover',
  hostDirectives: [
    {
      directive: BrnPopover,
      inputs: [
        'align',
        'aria-modal',
        'attachTo',
        'autoFocus',
        'closeOnOutsidePointerEvents',
        'offsetX',
        'restoreFocus',
        'scrollStrategy',
        'sideOffset',
        'state',
      ],
      outputs: ['stateChanged', 'closed'],
    },
  ],
  host: { 'data-slot': 'popover' },
})
export class HlmPopover {
  constructor() {
    // 项目补充（Spartan #1959 的绕过）：Brain 的锚定定位不留视口边距、也不推入，且没有对应输入；
    // getPositionStrategy 是受保护方法，只能在本实例上包一层。四边留白与推入见 fitInsideViewport；
    // 锁定位置让滚动时沿用首次的推入量跟随锚点，不像 Brain 关推入时担心的那样钉在视口里
    const popover = inject(BrnPopover) as unknown as {
      getPositionStrategy(): unknown;
    };
    const positionStrategy = popover.getPositionStrategy.bind(popover);
    popover.getPositionStrategy = () => {
      const strategy = positionStrategy();
      return strategy instanceof FlexibleConnectedPositionStrategy
        ? fitInsideViewport(strategy, true).withLockedPosition(true)
        : strategy;
    };
  }
}
