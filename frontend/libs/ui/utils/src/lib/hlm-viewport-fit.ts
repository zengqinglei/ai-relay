import { FlexibleConnectedPositionStrategy, OverlayRef } from '@angular/cdk/overlay';

/** 锚定浮层与视口四边的留白（px），与 Brain Tooltip 的边距相同。 */
export const HLM_VIEWPORT_MARGIN = 8;

/**
 * 项目补充（Spartan #1959 的绕过，上游提供边距与推入输入后移除）：锚定浮层四边都留出视口边距。
 *
 * 先用 CDK 的公开选项：视口边距、关掉弹性尺寸（它把长内容塞进锚点到视口边的空隙，不认边距）、放不下时推入。
 * 这些仍会贴边：CDK 判断放得下时起始侧（左、上）只比到 0；推入不计 Brain 随后经 transform 加上的侧向偏移。
 * 所以每次定位后按面板最终渲染的矩形再修正一次，修正量写在独立的 CSS `translate` 上，重算前先清掉，
 * CDK 的锚点选择与 Brain 的偏移照常生效。
 *
 * @param locked 锁定位置（配合 `withLockedPosition(true)`）：只在打开后首次定位时修正，之后沿用同一修正量，
 *   面板随锚点滚动（锚点滚出视口时面板跟着出去），不在每次重算时被夹回视口里。
 */
export function fitInsideViewport(
  strategy: FlexibleConnectedPositionStrategy,
  locked = false,
): FlexibleConnectedPositionStrategy {
  let pane: HTMLElement | undefined;
  let corrected = false;
  const attach = strategy.attach.bind(strategy);
  strategy.attach = (overlayRef: OverlayRef) => {
    pane = overlayRef.overlayElement;
    corrected = false;
    attach(overlayRef);
  };
  const apply = strategy.apply.bind(strategy);
  strategy.apply = () => {
    if (!pane || (locked && corrected)) {
      apply();
      return;
    }
    pane.style.translate = '';
    apply();
    corrected = keepInside(pane);
  };
  return strategy
    .withViewportMargin(HLM_VIEWPORT_MARGIN)
    .withFlexibleDimensions(false)
    .withPush(true);
}

/** 把面板平移回视口边距以内；面板比可用宽（高）度还大时贴起始侧边距。面板还没有尺寸时返回 false。 */
function keepInside(pane: HTMLElement): boolean {
  const rect = pane.getBoundingClientRect();
  if (!rect.width && !rect.height) return false;
  const { clientWidth, clientHeight } = pane.ownerDocument.documentElement;
  const shift = (start: number, end: number, size: number) =>
    start < HLM_VIEWPORT_MARGIN || end - start > size - 2 * HLM_VIEWPORT_MARGIN
      ? HLM_VIEWPORT_MARGIN - start
      : end > size - HLM_VIEWPORT_MARGIN
        ? size - HLM_VIEWPORT_MARGIN - end
        : 0;
  const dx = shift(rect.left, rect.right, clientWidth);
  const dy = shift(rect.top, rect.bottom, clientHeight);
  if (dx || dy) pane.style.translate = `${dx}px ${dy}px`;
  return true;
}
