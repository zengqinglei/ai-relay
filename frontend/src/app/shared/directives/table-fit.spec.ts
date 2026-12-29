import { ChangeDetectionStrategy, Component, computed, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { columnType, TableViewport } from '../utils/table-column-meta';
import { TableColumnImports, type ColumnInput } from './table-column';
import { growColumns, TableFit } from './table-fit';

import type { TableColumnType } from '../utils/table-features';

/**
 * 每档显示的列：模拟优先级折叠。下限之和 desktop 856px（144+200+128+112+96+176）、tablet 584px。
 * `extra` 模拟由外部加入的勾选列（48px）。
 */
const COLUMNS: Record<TableViewport, TableColumnType[]> = {
  desktop: ['title', 'summary', 'date', 'status', 'count', 'datetime'],
  tablet: ['title', 'summary', 'date', 'status'],
  mobile: ['title', 'status'],
};

@Component({
  imports: [TableFit, TableColumnImports],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div [appTableFit]="ceiling()" [style.width.px]="width()">
      @defer (when shown()) {
        <div style="overflow-x: auto">
          <table style="width: 100%; border-collapse: collapse">
            <thead>
              <tr>
                @for (column of columns(); track $index) {
                  <th [appColumn]="column">{{ text() }}</th>
                }
              </tr>
            </thead>
            <tbody>
              <tr>
                @for (column of columns(); track $index) {
                  <td [appColumn]="column">{{ text() }}</td>
                }
              </tr>
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
class Host {
  readonly ceiling = signal<TableViewport>('desktop');
  readonly width = signal(1400);
  readonly shown = signal(true);
  readonly extra = signal(false);
  /** 全是定宽列的表（下限之和 336px），各档相同。 */
  readonly fixedOnly = signal(false);
  readonly text = signal('x');
  readonly fit = viewChild.required(TableFit);
  /** 大于 0 时改用「主列 + 日期（desktop）+ 操作列」，操作列按此槽数定宽。 */
  readonly slots = signal(0);
  readonly columns = computed<ColumnInput[]>(() => {
    const slots = this.slots();
    if (slots > 0) {
      const level = this.fit().level();
      return [
        'title',
        ...(level === 'desktop' ? (['date'] as const) : []),
        columnType('actions', { slots }),
      ];
    }
    return this.typed();
  });
  private readonly typed = computed<TableColumnType[]>(() => [
    ...(this.extra() ? (['control'] as const) : []),
    ...(this.fixedOnly() ? (['date', 'status', 'count'] as const) : COLUMNS[this.fit().level()]),
  ]);
}

/**
 * 真实布局下的列宽与折叠档位：Vitest 浏览器模式有真实的 ResizeObserver、排版与全局样式。
 */
describe('TableFit', () => {
  async function settle(): Promise<void> {
    for (let frame = 0; frame < 3; frame++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  }

  function create(setup: (host: Host) => void = () => undefined): {
    host: Host;
    widths: () => number[];
  } {
    const fixture = TestBed.createComponent(Host);
    setup(fixture.componentInstance);
    fixture.autoDetectChanges();
    const element = fixture.nativeElement as HTMLElement;
    return {
      host: fixture.componentInstance,
      widths: () =>
        [...element.querySelectorAll('th')].map((cell) =>
          Math.round(cell.getBoundingClientRect().width),
        ),
    };
  }

  it('spreads the spare width by type weight and caps the main columns', async () => {
    const { host, widths } = create();
    for (const [width, expected] of [
      [1400, [325, 381, 188, 172, 96, 236]],
      [1920, [480, 480, 277, 261, 96, 325]],
      [900, [159, 215, 133, 117, 96, 181]],
    ] as const) {
      host.width.set(width);
      await expect.poll(() => widths()).toEqual(expected);
    }
  });

  it('folds down a level at a time once the column floors no longer fit', async () => {
    const { host, widths } = create();
    await expect.poll(() => host.fit().level()).toBe('desktop');
    host.width.set(800);
    await expect.poll(() => host.fit().level()).toBe('tablet');
    await expect.poll(() => widths()).toEqual([225, 281, 155, 139]);
    host.width.set(500);
    await expect.poll(() => host.fit().level()).toBe('mobile');
  });

  it('keeps the column floors at the narrowest level and scrolls inside the container', async () => {
    const { host, widths } = create((h) => h.width.set(250));
    await expect.poll(() => host.fit().level()).toBe('mobile');
    await expect.poll(() => widths()).toEqual([144, 112]);
    const scroller = document.querySelector<HTMLElement>('[style*="overflow-x"]')!;
    expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
  });

  it('restores the wider level once the container grows again', async () => {
    const { host } = create();
    await settle();
    host.width.set(800);
    await expect.poll(() => host.fit().level()).toBe('tablet');
    host.width.set(1400);
    await expect.poll(() => host.fit().level()).toBe('desktop');
  });

  it('never goes wider than the viewport ceiling', async () => {
    const { host } = create((h) => h.ceiling.set('mobile'));
    await expect.poll(() => host.fit().level()).toBe('mobile');
  });

  it('measures a table that appears after the container was observed', async () => {
    const { host } = create((h) => {
      h.shown.set(false);
      h.width.set(800);
    });
    await settle();
    host.shown.set(true);
    await expect.poll(() => host.fit().level()).toBe('tablet');
  });

  it('judges again when a column is added from outside at the same level', async () => {
    const { host } = create((h) => h.width.set(900));
    await expect.poll(() => host.fit().level()).toBe('desktop');
    host.extra.set(true);
    await expect.poll(() => host.fit().level()).toBe('tablet');
    host.extra.set(false);
    await expect.poll(() => host.fit().level()).toBe('desktop');
  });

  it('measures declared widths when every column is fixed', async () => {
    const { host } = create((h) => h.fixedOnly.set(true));
    await expect.poll(() => host.fit().level()).toBe('desktop');
    // 下限之和是声明宽度 128+112+96，而不是浏览器摊满表宽后的 1400
    const table = document.querySelector('table')!;
    await expect.poll(() => table.style.getPropertyValue('--table-min-width')).toBe('336px');
  });

  it('judges again when a column of the same type changes its declared width', async () => {
    // 下限 144 + 128 + 操作列：1 槽 49 放得下 350，3 槽 117 放不下
    const { host } = create((h) => {
      h.width.set(350);
      h.slots.set(1);
    });
    await expect.poll(() => host.fit().level()).toBe('desktop');
    host.slots.set(3);
    await expect.poll(() => host.fit().level()).toBe('tablet');
    host.slots.set(1);
    await expect.poll(() => host.fit().level()).toBe('desktop');
  });

  it('does not depend on the cell text', async () => {
    const { host } = create((h) => h.width.set(900));
    await expect.poll(() => host.fit().level()).toBe('desktop');
    host.text.set('a very long label '.repeat(20));
    await settle();
    expect(host.fit().level()).toBe('desktop');
  });
});

describe('growColumns', () => {
  const column = (min: number, grow: number, max = Infinity) => ({ min, grow, max });

  it('spreads the spare width by weight on top of the floors', () => {
    expect(growColumns([column(100, 3), column(100, 1)], 400)).toEqual([250, 150]);
  });

  it('hands what a capped column cannot take to the others', () => {
    expect(growColumns([column(100, 3, 200), column(100, 1)], 500)).toEqual([200, 300]);
  });

  it('lets capped columns keep growing when nothing else can', () => {
    expect(growColumns([column(100, 3, 200), column(48, 0)], 400)).toEqual([352, 48]);
  });

  it('never grows a zero-weight column', () => {
    expect(growColumns([column(48, 0), column(100, 1)], 300)).toEqual([48, 252]);
  });
});
