import {
  DestroyRef,
  Directive,
  ElementRef,
  afterEveryRender,
  inject,
  input,
  signal,
} from '@angular/core';

/**
 * 一行里能放下哪几项（按原顺序的序号）。放不下时给「更多」留出位置，从前往后放；选中的一项始终在内。
 */
export function fitItems(
  widths: readonly number[],
  gap: number,
  moreWidth: number,
  available: number,
  selected: number,
): number[] {
  const all = widths.map((_, index) => index);
  const total = (items: readonly number[]) =>
    items.reduce((sum, index) => sum + widths[index], 0) + gap * Math.max(items.length - 1, 0);
  if (total(all) <= available) return all;
  const room = available - moreWidth - gap;
  let kept = selected >= 0 ? [selected] : [];
  for (const index of all) {
    if (index === selected) continue;
    const next = [...kept, index];
    if (total(next) > room) break;
    kept = next;
  }
  return kept.sort((a, b) => a - b);
}

/**
 * 页签或分段一行放不下时，算出留在行内的项，其余由使用方收进「更多」菜单；不折行，也不横向滚动。
 *
 * 宿主里标 `data-overflow-ruler` 的是量尺：与可见的一行同样写法，始终列出全部项（各标 `data-overflow-item`）和
 * 「更多」按钮（标 `data-overflow-more`），隐藏、`inert`、不占位，宽度随宿主。结果只看量尺，与当前显示了几项无关，
 * 所以不会来回抖动（同 `ToolbarFit`）。宽度、文字、计数、语言或字体变化时重量。
 */
@Directive({ selector: '[appOverflowFit]', exportAs: 'appOverflowFit' })
export class OverflowFit {
  /** 选中项的序号，没有时为 -1。 */
  readonly selected = input.required<number>({ alias: 'appOverflowFit' });

  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly fitted = signal<readonly number[] | null>(null, {
    equal: (a, b) => a?.join() === b?.join(),
  });
  private readonly observed = new WeakSet<Element>();
  private readonly resize = new ResizeObserver(() => this.measure());

  constructor() {
    afterEveryRender({ read: () => this.measure() });
    inject(DestroyRef).onDestroy(() => this.resize.disconnect());
  }

  /** 第几项留在行内；量之前全部留着。 */
  isVisible(index: number): boolean {
    return this.fitted()?.includes(index) ?? true;
  }

  private measure(): void {
    const ruler = this.host.querySelector<HTMLElement>('[data-overflow-ruler]');
    if (!ruler?.clientWidth) return;
    const items = Array.from(ruler.querySelectorAll<HTMLElement>('[data-overflow-item]'));
    const more = ruler.querySelector<HTMLElement>('[data-overflow-more]');
    for (const element of [ruler, ...items]) {
      if (this.observed.has(element)) continue;
      this.observed.add(element);
      this.resize.observe(element);
    }
    const style = getComputedStyle(ruler);
    this.fitted.set(
      fitItems(
        items.map((item) => item.getBoundingClientRect().width),
        parseFloat(style.columnGap) || 0,
        more?.getBoundingClientRect().width ?? 0,
        // 半像素余量：宽度由各项撑出来时，两边的小数舍入不同
        ruler.getBoundingClientRect().width -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight) +
          0.5,
        this.selected(),
      ),
    );
  }
}
