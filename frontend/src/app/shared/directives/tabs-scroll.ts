import { Directive, ElementRef, afterRenderEffect, inject } from '@angular/core';
import { BrnTabsList } from '@spartan-ng/brain/tabs';

/** 触发器焦点环的宽度（px）：贴着页签条边缘时环会被裁掉，算作没有完全露出。 */
const FOCUS_RING = 3;

/**
 * 页签条单行显示：放得下时按使用处的宽度排布，放不下时在条内左右滑动，选中的页签没有完全露出就滑到中间。
 * 只改页签条自己的横向位置，不带动页面；按两个矩形的差值算，从右到左的语言同样适用。
 *
 * 没有用 Spartan 的 `hlm-paginated-tabs-list`：它靠两端箭头翻动，不能用手指滑，
 * `aria-label` 也落不到内层的 tablist 上。
 *
 * ```html
 * <hlm-tabs-list appTabsScroll class="w-full" [attr.aria-label]="...">
 * ```
 */
@Directive({
  selector: '[appTabsScroll]',
  host: {
    class: 'no-scrollbar max-w-full shrink-0 justify-center-safe overflow-x-auto overflow-y-hidden',
  },
})
export class TabsScroll {
  private readonly list = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly tabs = inject(BrnTabsList, { self: true });

  constructor() {
    afterRenderEffect(() => this.revealSelected());
    // 计数晚到、字体加载或容器变窄也会把选中项挤出去，这些变化不改变选中状态，按尺寸重新判断
    afterRenderEffect((onCleanup) => {
      const resize = new ResizeObserver(() => this.revealSelected());
      resize.observe(this.list);
      for (const trigger of this.tabs.triggers()) resize.observe(trigger.elementRef.nativeElement);
      onCleanup(() => resize.disconnect());
    });
  }

  private revealSelected(): void {
    const { list } = this;
    const selected = this.tabs.triggers().find((trigger) => trigger.selected());
    if (!selected || list.scrollWidth <= list.clientWidth) return;
    const outer = list.getBoundingClientRect();
    const inner = selected.elementRef.nativeElement.getBoundingClientRect();
    if (inner.left >= outer.left + FOCUS_RING && inner.right <= outer.right - FOCUS_RING) return;
    list.scrollLeft += inner.left - outer.left - (outer.width - inner.width) / 2;
  }
}
