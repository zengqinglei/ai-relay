import { BreakpointObserver, BreakpointState, MediaMatcher } from '@angular/cdk/layout';
import { inject, Signal, computed } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { fromEvent, map } from 'rxjs';

import { TableViewport } from './table-column-meta';

/** 表格列可见性的两个断点，与 Tailwind 的 `md` / `lg` 对齐。 */
const MEDIUM_VIEWPORT = '(min-width: 768px)';
const LARGE_VIEWPORT = '(min-width: 1024px)';
/** Tailwind `sm`：操作列平铺按钮与「…」里窄屏副本的分界。 */
const SMALL_VIEWPORT = '(min-width: 40rem)';

/**
 * 当前视口档位（mobile / tablet / desktop），须在注入上下文里调用；带吸附操作列的表格只把它当上限，
 * 容器放不下时由 `TableFit` 再降一档。
 */
export function tableViewportSignal(): Signal<TableViewport> {
  const breakpointObserver = inject(BreakpointObserver);

  const state = toSignal(breakpointObserver.observe([MEDIUM_VIEWPORT, LARGE_VIEWPORT]), {
    initialValue: {
      matches: false,
      breakpoints: { [MEDIUM_VIEWPORT]: false, [LARGE_VIEWPORT]: false },
    } satisfies BreakpointState,
  });

  return computed(() => {
    const breakpoints = state().breakpoints;
    if (breakpoints[LARGE_VIEWPORT] === true) return 'desktop';
    if (breakpoints[MEDIUM_VIEWPORT] === true) return 'tablet';
    return 'mobile';
  });
}

/**
 * 视口是否达到 Tailwind `sm`，须在注入上下文里调用。行操作菜单里平铺按钮的窄屏副本按它条件渲染，
 * 不能只用 `sm:hidden` 藏起：CDK 菜单按指令收集菜单项，键盘打开时焦点会落到隐藏项上。
 */
export function smViewportSignal(): Signal<boolean> {
  const query = inject(MediaMatcher).matchMedia(SMALL_VIEWPORT);
  return toSignal(
    fromEvent<MediaQueryListEvent>(query, 'change').pipe(map((event) => event.matches)),
    { initialValue: query.matches },
  );
}
