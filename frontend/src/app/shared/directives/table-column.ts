import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  Directive,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';

import {
  COLUMN_PRESETS,
  columnType,
  type ColumnTypeDef,
  isFlexibleColumn,
} from '../utils/table-column-meta';
import { TruncatedTooltip } from './truncated-tooltip';

import type { AppColumnMeta, TableColumnType } from '../utils/table-features';

/** TanStack `Column` 里共享层用到的部分。 */
export interface ColumnLike {
  getSize(): number;
  columnDef: { minSize?: number; meta?: AppColumnMeta };
}

/** 不截断的列：内容是控件或允许折行。 */
const UNTRUNCATED: ReadonlySet<TableColumnType> = new Set(['actions', 'control', 'wrap']);

/** 手写表格的列：类型名，或需要 `slots`、`expander` 等选项时传 `columnType(...)` 的结果。 */
export type ColumnInput = ColumnLike | ColumnTypeDef | TableColumnType;

/**
 * 把列定义（TanStack `Column`、`columnType(...)` 的结果或类型名）换算成单元格属性，供 `TableFit` 量宽与全局样式排版：
 * `data-column-type`、`data-align`、`data-numeric`、弹性列的 `data-column-min`（下限 px）、
 * 定宽列的 `--column-size`（rem，随根字号缩放）与操作列的 `--column-slots`。
 */
function columnTraits(input: ColumnInput) {
  const def = typeof input === 'string' ? columnType(input) : input;
  const meta = 'columnDef' in def ? def.columnDef.meta : def.meta;
  const minSize = 'columnDef' in def ? def.columnDef.minSize : def.minSize;
  const type: TableColumnType = meta?.type ?? 'text';
  const preset = COLUMN_PRESETS[type];
  const flexible = isFlexibleColumn(type);
  const size = 'columnDef' in def ? def.getSize() : def.size;
  return {
    type,
    align: meta?.align ?? preset.align,
    numeric: meta?.numeric ?? preset.numeric ?? false,
    min: flexible ? (minSize ?? preset.minSize) : null,
    size: flexible || type === 'actions' ? null : `${size / 16}rem`,
    slots: type === 'actions' ? (meta?.slots ?? 1) : null,
  };
}

const HOST = {
  '[attr.data-column-type]': 'traits().type',
  '[attr.data-align]': 'traits().align',
  '[attr.data-numeric]': "traits().numeric ? '' : null",
  '[attr.data-column-min]': 'traits().min',
  '[style.--column-size]': 'traits().size',
  '[style.--column-slots]': 'traits().slots',
};

/**
 * 表头单元格：`<th hlmTh [appColumn]="header.column">`；手写表格 `<th hlmTh appColumn="date">`，
 * 带选项时 `[appColumn]="columns.actions"`（组件字段持有 `columnType('actions', { slots: 2 })`）。
 */
@Directive({ selector: 'th[appColumn]', host: HOST })
export class TableColumnHead {
  readonly appColumn = input.required<ColumnInput>();
  protected readonly traits = computed(() => columnTraits(this.appColumn()));
}

/** 单元格内会自行截断的文字。 */
const CELL_TEXT_SELECTOR = '.truncate, [class*="line-clamp-"]';

/**
 * 数据单元格：属性同 `TableColumnHead`，并给被截断的内容统一提供全文入口——悬停或键盘聚焦显示单元格全文，
 * 放得下时不提示，也不多一个 Tab 停靠点。单元格内自行截断的文字（`truncate`、`line-clamp-*`，如主列的名称与次要标识）
 * 自动一并测量；内层自带全文提示（`appTruncatedTooltip`）的元素及其后代跳过，由它自己提示。
 * 操作、勾选与可折行列（`wrap`）不截断，不包测量元素，也不建观察器。
 */
@Component({
  // 扩展原生 td（属性选择器），与 Spartan 的 hlmTd 同形；表格单元格不能换成自定义元素
  // eslint-disable-next-line @angular-eslint/component-selector
  selector: 'td[appColumn]',
  imports: [HlmTooltipImports, NgTemplateOutlet, TruncatedTooltip],
  host: HOST,
  template: `
    <ng-template #body><ng-content /></ng-template>
    @if (untruncated()) {
      <ng-container [ngTemplateOutlet]="body" />
    } @else {
      <!-- 焦点环画在内侧：单元格 overflow: hidden，外侧的环会被裁掉 -->
      <span
        #cell
        #tip="appTruncatedTooltip"
        class="-m-2 block truncate rounded-sm p-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
        [hlmTooltip]="text()"
        [appTruncatedTooltip]="targets()"
        [attr.tabindex]="tip.truncated() ? 0 : null"
        ><ng-container [ngTemplateOutlet]="body"
      /></span>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TableColumnCell {
  readonly appColumn = input.required<ColumnInput>();
  protected readonly traits = computed(() => columnTraits(this.appColumn()));
  protected readonly untruncated = computed(() => UNTRUNCATED.has(this.traits().type));
  private readonly cell = viewChild<ElementRef<HTMLElement>>('cell');
  protected readonly text = signal('');
  protected readonly targets = signal<HTMLElement[]>([]);

  constructor() {
    let mutation: MutationObserver | undefined;
    afterNextRender(() => {
      const cell = this.cell()?.nativeElement;
      if (!cell) return;
      this.read(cell);
      mutation = new MutationObserver(() => this.read(cell));
      mutation.observe(cell, { characterData: true, childList: true, subtree: true });
    });
    inject(DestroyRef).onDestroy(() => mutation?.disconnect());
  }

  private read(cell: HTMLElement): void {
    const inner = Array.from(cell.querySelectorAll<HTMLElement>(CELL_TEXT_SELECTOR)).filter(
      (el) => el.closest('[data-truncated-tooltip]') === cell,
    );
    // 复合单元格（头像、名称、徽章、次要标识）只提示会截断的文字，按顺序分隔；纯文本单元格提示全文
    const texts = (inner.length ? inner : [cell]).map(flatText).filter(Boolean);
    this.text.set(texts.join(' · '));
    const targets = [cell, ...inner];
    // 内容变化不一定换测量元素；同一组元素不重建观察器
    const current = this.targets();
    if (targets.length !== current.length || targets.some((el, i) => el !== current[i])) {
      this.targets.set(targets);
    }
  }
}

function flatText(element: HTMLElement): string {
  return element.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

export const TableColumnImports = [TableColumnHead, TableColumnCell] as const;
