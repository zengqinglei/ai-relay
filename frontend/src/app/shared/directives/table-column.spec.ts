import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmTableImports } from '@spartan-ng/helm/table';

import { focusWithKeyboard } from '../utils/keyboard-focus.testing';
import { columnType } from '../utils/table-column-meta';
import { TableColumnImports, type ColumnLike } from './table-column';

import type { TableColumnType } from '../utils/table-features';

/** TanStack 列的最小替身：`getSize()` 取列定义的 `size`。 */
function column(definition: ReturnType<typeof columnType>): ColumnLike {
  return { getSize: () => definition.size, columnDef: definition };
}

@Component({
  imports: [TableColumnImports, HlmTableImports],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div [style.width.px]="width()">
      <table hlmTable style="width: 100%">
        <thead>
          <tr>
            <th hlmTh appColumn="title">Name</th>
            <th hlmTh [appColumn]="amount">Amount</th>
            <th hlmTh [appColumn]="date">Date</th>
            <th hlmTh [appColumn]="actions">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td hlmTd appColumn="title">
              <span data-testid="title">{{ name() }}</span>
            </td>
            <td hlmTd [appColumn]="amount">12.50</td>
            <td hlmTd appColumn="date">2026-12-15</td>
            <td hlmTd [appColumn]="actions"><button type="button">Edit</button></td>
          </tr>
          <tr>
            <td hlmTd appColumn="title">
              <div class="flex min-w-0 items-center gap-2">
                <span aria-hidden="true">AB</span>
                <div class="flex min-w-0 flex-col">
                  <span class="truncate" data-testid="inner">{{ inner() }}</span>
                  <span class="truncate">alice</span>
                </div>
              </div>
            </td>
            <td hlmTd [appColumn]="amount">1</td>
            <td hlmTd appColumn="date">2026-12-15</td>
            <td hlmTd [appColumn]="actions"></td>
          </tr>
        </tbody>
      </table>
    </div>
  `,
})
class Host {
  readonly width = signal(800);
  readonly name = signal('Short');
  readonly inner = signal('Short');
  readonly amount = column(columnType('amount'));
  /** 手写表格带选项的列直接传 `columnType(...)` 的结果。 */
  readonly date = columnType('date', { expander: true });
  readonly actions = columnType('actions', { slots: 3 });
}

@Component({
  imports: [TableColumnImports, HlmTableImports],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- 容器压到 1px：固定布局下列宽只取声明宽度，不吃视口余量 -->
    <div style="width: 1px">
      <table hlmTable>
        <thead>
          <tr>
            <th hlmTh appColumn="dateRange">Period</th>
          </tr>
        </thead>
        <tbody>
          @for (text of samples; track text) {
            <tr>
              <td hlmTd appColumn="dateRange">{{ text }}</td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
})
class DateRangeHost {
  // 各语言日期写法里较长的几种（英文月份名、带点缩写、斜杠数字）
  readonly samples = [
    '2026-09-28 ~ 2027-12-31',
    'Sep 28, 2026 ~ Dec 28, 2027',
    '28 sept. 2026 ~ 28 déc. 2027',
  ];
}

@Component({
  imports: [TableColumnImports, HlmTableImports, HlmButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div style="width: 1px">
      <table hlmTable>
        <thead>
          <tr>
            <th hlmTh [appColumn]="actions">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td hlmTd [appColumn]="actions">
              <button hlmBtn size="icon" variant="ghost" type="button">
                <span class="block size-4"></span>
              </button>
            </td>
          </tr>
          <tr>
            <td hlmTd [appColumn]="actions">
              <div class="flex">
                <button hlmBtn size="icon" variant="ghost" type="button">
                  <span class="block size-4"></span>
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  `,
})
class ActionsHost {
  // 槽位多于按钮数，格内留有余量，靠右才可观察
  readonly actions = columnType('actions', { slots: 2 });
}

describe('TableColumn', () => {
  it('right-aligns action buttons placed directly or wrapped, keeping each icon centered', async () => {
    const fixture = TestBed.createComponent(ActionsHost);
    fixture.autoDetectChanges();
    const cells = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('td')];
    await expect.poll(() => cells[0].dataset['columnType']).toBe('actions');
    for (const cell of cells) {
      const button = cell.querySelector('button')!.getBoundingClientRect();
      const icon = cell.querySelector('span')!.getBoundingClientRect();
      const contentEnd =
        cell.getBoundingClientRect().right - parseFloat(getComputedStyle(cell).paddingRight);
      expect(button.right).toBeCloseTo(contentEnd, 0);
      expect(icon.left + icon.width / 2).toBeCloseTo(button.left + button.width / 2, 0);
    }
  });

  it('fits a start ~ end date range on one line in a dateRange column', async () => {
    const fixture = TestBed.createComponent(DateRangeHost);
    fixture.autoDetectChanges();
    const cells = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('td')];
    await expect.poll(() => cells[0].dataset['columnType']).toBe('dateRange');
    // 单元格截断时自身的 scrollWidth 不变：用 Range 量文字本身的宽度，与格内可用宽度比
    for (const cell of cells) {
      const style = getComputedStyle(cell);
      const available =
        cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode()!;
      const range = document.createRange();
      range.selectNodeContents(text);
      expect(range.getBoundingClientRect().width).toBeLessThanOrEqual(available);
    }
  });

  function create() {
    const fixture = TestBed.createComponent(Host);
    fixture.autoDetectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const heads = () => [...element.querySelectorAll<HTMLElement>('th')];
    const cells = () => [...element.querySelectorAll<HTMLElement>('td')];
    return { fixture, element, heads, cells };
  }

  it('renders type, alignment and size from a TanStack column, a columnType result or a type name', async () => {
    const { heads } = create();
    await expect.poll(() => heads()[1].dataset['columnType']).toBe('amount');
    const [title, amount, date, actions] = heads();
    expect(title.dataset['columnMin']).toBe('144');
    expect(title.style.getPropertyValue('--column-size')).toBe('');
    expect(amount.dataset['align']).toBe('end');
    expect(amount.hasAttribute('data-numeric')).toBe(true);
    expect(getComputedStyle(amount).textAlign).toBe('end');
    expect(Math.round(amount.getBoundingClientRect().width)).toBe(128);
    expect(Math.round(date.getBoundingClientRect().width)).toBe(160);
    expect(actions.style.getPropertyValue('--column-slots')).toBe('3');
  });

  it('keeps the width variables out of a table nested in a cell', async () => {
    const { element } = create();
    const nested = document.createElement('table');
    nested.innerHTML = '<thead><tr><th>Inner</th></tr></thead>';
    const date = element.querySelectorAll<HTMLElement>('td')[2];
    date.append(nested);
    await expect.poll(() => date.style.getPropertyValue('--column-size')).not.toBe('');
    expect(getComputedStyle(nested.querySelector('th')!).getPropertyValue('--column-size')).toBe(
      '',
    );
  });

  it('measures text that truncates itself inside the cell without any marker', async () => {
    const { fixture, element } = create();
    const wrapper = () =>
      element
        .querySelector<HTMLElement>('[data-testid="inner"]')
        ?.closest<HTMLElement>('[data-truncated-tooltip]');
    await expect.poll(() => wrapper()?.getAttribute('tabindex')).toBeNull();
    const long = 'A very long name '.repeat(20).trim();
    fixture.componentInstance.inner.set(long);
    await expect.poll(() => wrapper()?.getAttribute('tabindex')).toBe('0');
    // 提示只含会截断的文字，按顺序分隔，不混入头像首字母
    await focusWithKeyboard(wrapper()!);
    await expect
      .poll(() => document.querySelector('[role="tooltip"]')?.textContent?.trim())
      .toBe(`${long} · alice`);
    fixture.componentInstance.inner.set('Short');
    await expect.poll(() => wrapper()?.getAttribute('tabindex')).toBeNull();
  });

  it('sizes the actions column by its slots, with or without rows', async () => {
    const { heads, fixture } = create();
    // 细指针、sm 及以上：内边距 16 + 分隔线 1 + 3 槽 × (32 + 2) − 2
    await expect.poll(() => Math.round(heads()[3].getBoundingClientRect().width)).toBe(117);
    const before = heads()[3].getBoundingClientRect().width;
    (fixture.nativeElement as HTMLElement).querySelector('tbody')!.remove();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(heads()[3].getBoundingClientRect().width).toBe(before);
  });

  it('offers the full text only when the cell is cut', async () => {
    const { fixture, cells } = create();
    const wrapper = () => cells()[0].querySelector<HTMLElement>(':scope > span')!;
    await expect.poll(() => wrapper()).not.toBeNull();
    await expect.poll(() => wrapper().getAttribute('tabindex')).toBeNull();

    fixture.componentInstance.name.set('A very long name that cannot fit '.repeat(10));
    fixture.componentInstance.width.set(400);
    await expect.poll(() => wrapper().getAttribute('tabindex')).toBe('0');
    await focusWithKeyboard(wrapper());
    await expect
      .poll(() => document.querySelector('[role="tooltip"]')?.textContent)
      .toContain('A very long name');
  });

  it('does not wrap control-like cells', async () => {
    const { cells } = create();
    await expect.poll(() => cells()[3].dataset['columnType']).toBe('actions');
    expect(cells()[3].querySelector(':scope > span')).toBeNull();
    expect(cells()[3].querySelector(':scope > button')).not.toBeNull();
  });
});

/** 手写表格与 TanStack 列走同一份换算。 */
it.each<TableColumnType>(['count', 'percent', 'amount', 'rate'])(
  'right-aligns %s columns with tabular numbers',
  (type) => {
    const { meta } = columnType(type);
    expect(meta.align).toBe('end');
    expect(meta.numeric).toBe(true);
  },
);
