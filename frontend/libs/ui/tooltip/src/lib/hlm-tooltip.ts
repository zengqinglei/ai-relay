import {
  FlexibleConnectedPositionStrategy,
  FlexibleConnectedPositionStrategyOrigin,
  OverlayPositionBuilder,
  OverlayRef,
} from '@angular/cdk/overlay';
import { Directive, ElementRef, inject } from '@angular/core';
import {
  BrnTooltip,
  BrnTooltipPosition,
  provideBrnTooltipDefaultOptions,
} from '@spartan-ng/brain/tooltip';
import { fitInsideViewport, hlm, HLM_VIEWPORT_MARGIN } from '@spartan-ng/helm/utils';
import { cva } from 'class-variance-authority';

export const DEFAULT_TOOLTIP_SVG_CLASS =
  'bg-foreground fill-foreground z-50 block size-2.5 translate-y-[calc(-50%-2px)] rotate-45 rounded-[2px]';

export const DEFAULT_TOOLTIP_CONTENT_CLASSES = hlm(
  'data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 rounded-md px-3 py-1.5 text-xs bg-foreground text-background data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 w-fit origin-(--radix-tooltip-content-transform-origin) text-balance',
);

export const tooltipPositionVariants = cva('absolute', {
  variants: {
    position: {
      top: 'bottom-0 left-[calc(50%-5px)] translate-x-(--hlm-tooltip-arrow-x,0px) translate-y-full',
      bottom:
        '-top-2.5 left-[calc(50%-5px)] translate-x-(--hlm-tooltip-arrow-x,0px) translate-y-0 rotate-180',
      left: '-end-2.5 top-[calc(50%-5px)] translate-y-0 rotate-270 rtl:-rotate-270',
      right: '-start-2.5 top-[calc(50%-5px)] translate-y-0 rotate-90 rtl:-rotate-90',
    },
  },
});

/** 箭头中心离提示左右边的最小距离（px）：让开圆角。 */
const ARROW_INSET = 12;

/**
 * 项目补充：上下放置的提示左右放不下时，仍留在上方或下方并平移回视口，箭头继续指着触发元素（与 Radix、Floating UI 一致）。
 * Brain 的回退顺序会换到左右两侧，盖住同一行相邻的控件；鼠标移过去时提示又因被悬停而不收起，相邻控件点不到。
 */
function keepOnSide(
  strategy: FlexibleConnectedPositionStrategy,
  origin: FlexibleConnectedPositionStrategyOrigin,
): FlexibleConnectedPositionStrategy {
  let pane: HTMLElement | undefined;
  const attach = strategy.attach.bind(strategy);
  strategy.attach = (overlayRef: OverlayRef) => {
    pane = overlayRef.overlayElement;
    // 比视口还宽时平移留不出边距，先把宽度限在两侧边距之内，由内容折行
    overlayRef.updateSize({ maxWidth: `calc(100% - ${2 * HLM_VIEWPORT_MARGIN}px)` });
    attach(overlayRef);
  };
  const withPositions = strategy.withPositions.bind(strategy);
  strategy.withPositions = (positions) =>
    withPositions(
      positions[0].originX === 'center'
        ? positions.filter((position) => position.originX === 'center')
        : positions,
    );
  const apply = strategy.apply.bind(strategy);
  strategy.apply = () => {
    apply();
    const trigger = origin instanceof ElementRef ? origin.nativeElement : origin;
    if (!pane || !(trigger instanceof Element)) return;
    const tip = pane.getBoundingClientRect();
    const anchor = trigger.getBoundingClientRect();
    const reach = Math.max(tip.width / 2 - ARROW_INSET, 0);
    const offset = anchor.left + anchor.width / 2 - (tip.left + tip.width / 2);
    pane.style.setProperty(
      '--hlm-tooltip-arrow-x',
      `${Math.min(Math.max(offset, -reach), reach)}px`,
    );
  };
  return strategy;
}

@Directive({
  selector: '[hlmTooltip]',
  exportAs: 'hlmTooltip',
  providers: [
    // 项目补充（Spartan #1959 的绕过）：Brain 已设 8px 视口边距，但弹性尺寸与 CDK 的起始侧判断让它失效；
    // 经共享的定位构建器统一改为四边留白并推入，见 fitInsideViewport；上下放置的不换到侧面，见 keepOnSide
    {
      provide: OverlayPositionBuilder,
      useFactory: () => {
        const builder = inject(OverlayPositionBuilder, { skipSelf: true });
        const fitted = Object.create(builder) as OverlayPositionBuilder;
        fitted.flexibleConnectedTo = (origin) =>
          keepOnSide(fitInsideViewport(builder.flexibleConnectedTo(origin)), origin);
        return fitted;
      },
    },
    provideBrnTooltipDefaultOptions({
      svgClasses: DEFAULT_TOOLTIP_SVG_CLASS,
      tooltipContentClasses: DEFAULT_TOOLTIP_CONTENT_CLASSES,
      arrowClasses: (position: BrnTooltipPosition) => hlm(tooltipPositionVariants({ position })),
    }),
  ],
  hostDirectives: [
    {
      directive: BrnTooltip,
      inputs: [
        'brnTooltip: hlmTooltip',
        'position',
        'hideDelay',
        'showDelay',
        'sideOffset',
        'tooltipDisabled',
      ],
    },
  ],
})
export class HlmTooltip {}
