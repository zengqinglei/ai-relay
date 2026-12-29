import {
  afterEveryRender,
  afterNextRender,
  ChangeDetectorRef,
  DestroyRef,
  Directive,
  ElementRef,
  inject,
  signal,
} from '@angular/core';
import { buttonVariants } from '@spartan-ng/helm/button';

/** 日期区间控件的宽度，由量尺按当前语言的样本实测后写在宿主上，供内联控件与量尺共用。 */
const RANGE_WIDTH = '--toolbar-range-width';

/**
 * 日期区间量尺：与输入框同字号，取样本中最宽的一行，加上输入框外框（边框、内边距、清空与
 * 日历两枚按钮，触屏按钮放大到 44px）和少许余量，再限制在 12–24rem。
 */
const RANGE_RULER =
  'grid min-w-48 max-w-96 ps-2.5 pe-[4.5rem] text-base whitespace-pre pointer-coarse:pe-[7rem] md:text-sm';

/**
 * 左组始终显示，按搜索框最小宽和各分面的自然宽度相加。右组常驻一把不可交互的展开态量尺，
 * 只渲染按钮标签和图标占位。收起时不读取图标按钮的宽度，临界点不会反复切换。
 */
@Directive({
  selector: '[appToolbarFit]',
  exportAs: 'appToolbarFit',
  host: {
    class: 'relative',
    '[attr.data-toolbar-fit]': "collapsed() ? 'collapsed' : 'expanded'",
  },
})
export class ToolbarFit {
  readonly collapsed = signal(false);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly ruler = document.createElement('div');
  private readonly range = document.createElement('span');
  private labels: string[] = [];
  private rangeTexts = '';

  constructor() {
    const cd = inject(ChangeDetectorRef);
    const resize = new ResizeObserver(() => cd.markForCheck());
    const changes = new MutationObserver(() => cd.markForCheck());
    afterNextRender(() => {
      const clip = document.createElement('div');
      clip.className = 'invisible absolute inset-x-0 top-0 h-0 overflow-hidden';
      clip.inert = true;
      this.ruler.className = 'flex w-max gap-2';
      this.range.className = RANGE_RULER;
      clip.append(this.ruler);
      this.host.append(clip);
      resize.observe(this.host);
      resize.observe(this.ruler);
      changes.observe(this.host, { childList: true, characterData: true, subtree: true });
      changes.observe(document.documentElement, { attributeFilter: ['lang'] });
      void document.fonts.ready.then(() => cd.markForCheck());
    });
    afterEveryRender(() => this.measure());
    inject(DestroyRef).onDestroy(() => {
      resize.disconnect();
      changes.disconnect();
    });
  }

  private measure(): void {
    if (!this.ruler.isConnected || !this.host.clientWidth) return;
    const left = this.host.querySelector<HTMLElement>('[data-toolbar-left]');
    const actions = this.host.querySelectorAll<HTMLElement>('[data-toolbar-action]');
    const labels = Array.from(actions, (button) => button.ariaLabel!);
    const rangeMarker = this.host.querySelector<HTMLElement>('[data-toolbar-range]');
    const rangeTexts = Array.from(rangeMarker?.children ?? [], (line) => line.textContent).join(
      '\n',
    );
    if (
      labels.length !== this.labels.length ||
      labels.some((label, i) => label !== this.labels[i])
    ) {
      this.labels = labels;
      this.ruler.replaceChildren(
        ...labels.map((label) => {
          const span = document.createElement('span');
          span.className = buttonVariants();
          const icon = document.createElement('span');
          icon.dataset['icon'] = 'inline-start';
          icon.className = 'size-4';
          span.append(icon, label);
          return span;
        }),
      );
    }
    if (rangeTexts !== this.rangeTexts) {
      this.rangeTexts = rangeTexts;
      this.range.replaceChildren(
        ...Array.from(rangeMarker?.children ?? [], (line) => line.cloneNode(true)),
      );
    }
    if (rangeMarker) {
      if (!this.range.isConnected) this.ruler.prepend(this.range);
      const rangeWidth = `${this.range.getBoundingClientRect().width}px`;
      if (this.host.style.getPropertyValue(RANGE_WIDTH) !== rangeWidth) {
        this.host.style.setProperty(RANGE_WIDTH, rangeWidth);
      }
    } else {
      this.range.remove();
    }
    let width = this.ruler.getBoundingClientRect().width;
    if (left) {
      const controls = Array.from(left.children, (child) => child as HTMLElement);
      const gap = parseFloat(getComputedStyle(left).columnGap);
      width += parseFloat(getComputedStyle(this.host).columnGap) + gap * (controls.length - 1);
      for (const control of controls) {
        width += control.matches('hlm-input-group')
          ? parseFloat(getComputedStyle(control).minWidth)
          : control.scrollWidth;
      }
    }
    this.collapsed.set(this.host.clientWidth < 640 || width > this.host.clientWidth);
  }
}
