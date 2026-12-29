import { ChangeDetectionStrategy, Component, ElementRef, inject } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCheck } from '@ng-icons/lucide';
import { BrnSelectItem, injectBrnSelectBase } from '@spartan-ng/brain/select';
import { classes } from '@spartan-ng/helm/utils';

@Component({
  selector: 'hlm-select-item',
  exportAs: 'hlmSelectItem',
  imports: [NgIcon],
  providers: [provideIcons({ lucideCheck })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  hostDirectives: [{ directive: BrnSelectItem, inputs: ['id', 'disabled', 'value'] }],
  host: { 'data-slot': 'select-item', '(pointermove)': '_activateOnPointerMove($event)' },
  template: `
    <ng-content />
    @if (_active()) {
      <ng-icon
        name="lucideCheck"
        class="absolute end-2 flex items-center justify-center text-[length:--spacing(4)]"
        aria-hidden="true"
      />
    }
  `,
})
export class HlmSelectItem {
  private readonly _brnSelectItem = inject(BrnSelectItem);
  private readonly _select = injectBrnSelectBase();
  private readonly _element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** 为 true 时放行本组件补发的 mouseenter，交给 Brain 按原逻辑激活。 */
  private _replayingMouseEnter = false;

  protected readonly _active = this._brnSelectItem.active;

  constructor() {
    classes(
      () =>
        'data-highlighted:bg-accent data-highlighted:text-accent-foreground not-data-[variant=destructive]:data-highlighted:**:text-accent-foreground gap-2 rounded-sm py-1.5 ps-2 pe-8 text-sm *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2 relative flex w-full cursor-default items-center outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 [&_ng-icon]:pointer-events-none [&_ng-icon]:shrink-0',
    );
    // Brain 在 mouseenter 时把选项设为活动项。列表按键盘打开、滚到当前值后，选项移到静止的指针下，
    // 浏览器只补发 pointerover/mouseenter 等边界事件，活动项就被换成指针下的选项。
    // 拦下 mouseenter（目标上的捕获监听先于 Brain 的监听），改为指针真实移动时补发给 Brain（Radix 同样跟随 pointermove）。
    this._element.addEventListener(
      'mouseenter',
      (event) => {
        if (!this._replayingMouseEnter) event.stopImmediatePropagation();
      },
      { capture: true },
    );
  }

  protected _activateOnPointerMove(event: PointerEvent): void {
    if (event.pointerType === 'touch' || this._select.keyManager.activeItem === this._brnSelectItem) return;
    this._replayingMouseEnter = true;
    try {
      this._element.dispatchEvent(new MouseEvent('mouseenter'));
    } finally {
      this._replayingMouseEnter = false;
    }
  }
}
