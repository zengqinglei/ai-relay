import type {
  AppColumnMeta,
  AppTableFeatures,
  TableColumnAlign,
  TableColumnPriority,
  TableColumnType,
} from './table-features';
import type {
  Column,
  ColumnDef,
  ColumnVisibilityState,
  RowData,
  Table,
} from '@tanstack/table-core';

export type TableViewport = 'mobile' | 'tablet' | 'desktop';

export interface ColumnPreset {
  /** 定宽列的宽度（px，按 16px 根字号，渲染成 rem）；弹性列没有，吸收余量。 */
  size?: number;
  /** 弹性列的下限；定宽列等于 `size`。 */
  minSize: number;
  align: TableColumnAlign;
  numeric?: boolean;
  /** 分余量的权重；0 表示不放大（勾选、行操作）。 */
  grow: number;
  /** 放大的上限（px），到顶后余量让给其他列；不设则不封顶。 */
  maxSize?: number;
}

/**
 * 各列类型的宽度与对齐，即规范「列宽与对齐」的参考宽度（px，按 16px 根字号）：
 *
 * | 类型 | 下限 | 余量权重 | 对齐 |
 * | --- | --- | --- | --- |
 * | `title` 名称主列 / `summary` 摘要 | 144 / 200，放大到 480 封顶 | 3 | 左 |
 * | `wrap` 可折行说明 | 160 | 3 | 左 |
 * | `metric` 统计表同组指标 | 96 | 1 | 居中，等宽数字 |
 * | `text` 短文本 / `code` 短编号 | 144 / 120 | 2 | 左 |
 * | `status` 状态 | 112 | 1 | 左 |
 * | `date` 日期 / `datetime` 日期时间 / `dateRange` 起止日期（一行 `起 ~ 止`） | 128 / 176 / 224 | 1 | 左 |
 * | `count` 数量 / `percent` 百分比 | 96 / 96 | 不放大 | 右，等宽数字 |
 * | `amount` 金额、余额、盈亏 / `rate` 汇率 | 128 / 128 | 不放大 | 右，等宽数字 |
 * | `control` 勾选 | 48 | 不放大 | 左 |
 * | `actions` 行操作 | 按平铺按钮数（`slots`），`<sm` 一个 | 不放大 | 右 |
 *
 * `title` 的 144 是展开箭头加约 90px 文字；头像等装饰不计入下限，放不下时自行隐藏（见用户表的 `@container/identity`）。
 *
 * 下限之和决定放不放得下（`TableFit`）；放得下时余量按权重分给各列，主列到上限后让给其他列，
 * 宽屏下各列一起变宽而不是只拉长首列。数字列不放大：变宽只会让数字离表头更远、与右侧列更挤。最窄档仍放不下时各列保持下限，表格在容器内横向滚动。
 */
export const COLUMN_PRESETS: Readonly<Record<TableColumnType, ColumnPreset>> = {
  title: { minSize: 144, align: 'start', grow: 3, maxSize: 480 },
  summary: { minSize: 200, align: 'start', grow: 3, maxSize: 480 },
  wrap: { minSize: 160, align: 'start', grow: 3 },
  metric: { minSize: 96, align: 'center', numeric: true, grow: 1 },
  text: { size: 144, minSize: 144, align: 'start', grow: 2 },
  code: { size: 120, minSize: 120, align: 'start', grow: 2 },
  status: { size: 112, minSize: 112, align: 'start', grow: 1 },
  date: { size: 128, minSize: 128, align: 'start', grow: 1 },
  datetime: { size: 176, minSize: 176, align: 'start', grow: 1 },
  dateRange: { size: 224, minSize: 224, align: 'start', grow: 1 },
  count: { size: 96, minSize: 96, align: 'end', numeric: true, grow: 0 },
  percent: { size: 96, minSize: 96, align: 'end', numeric: true, grow: 0 },
  amount: { size: 128, minSize: 128, align: 'end', numeric: true, grow: 0 },
  rate: { size: 128, minSize: 128, align: 'end', numeric: true, grow: 0 },
  control: { size: 48, minSize: 48, align: 'start', grow: 0 },
  // 宽度由 CSS 按槽数算（随粗指针与 `sm` 断点变化），这里的数只作 TanStack 的占位
  actions: { size: 48, minSize: 48, align: 'end', grow: 0 },
};

/** 列内行展开箭头占的宽度（px）：按钮 2rem，负外边距与间距相抵。 */
export const EXPANDER_SIZE = 32;

const FLEXIBLE: ReadonlySet<TableColumnType> = new Set(['title', 'summary', 'wrap', 'metric']);

/** 弹性列（只声明下限，余量按权重放大）还是定宽列。 */
export function isFlexibleColumn(type: TableColumnType): boolean {
  return FLEXIBLE.has(type);
}

/** 操作列吸附右侧，背景与分隔线跟随行状态。 */
const ACTIONS_HEAD_CLASS = 'sticky end-0 z-20 bg-muted border-s border-border';
const ACTIONS_CELL_CLASS =
  'sticky end-0 z-10 bg-card group-hover:bg-muted/50 border-s border-border';

/** `columnType` 的结果：TanStack 列定义的宽度与 `meta`，手写表格直接传给 `[appColumn]`。 */
export interface ColumnTypeDef {
  size: number;
  minSize: number;
  meta: AppColumnMeta;
}

/**
 * 按列类型产出 TanStack 列定义的 `size`/`minSize` 与列元数据：
 * `{ id: 'creationTime', ...columnType('datetime', { priority: 'tertiary', detail: true }) }`。
 *
 * - `title` 是行的主列，始终显示；`control`、`actions` 也始终显示。
 * - `actions` 传 `slots`：`sm` 及以上平铺的最多按钮数（含「…」），列宽按它定，空表与加载时不跳。
 * - 定宽列内含展开箭头时传 `expander: true`：宽度加上展开控件，列始终显示。
 */
export function columnType(
  type: TableColumnType,
  meta: Omit<Partial<AppColumnMeta>, 'type' | 'align' | 'numeric'> = {},
): ColumnTypeDef {
  const preset = COLUMN_PRESETS[type];
  const extra = meta.expander && preset.size !== undefined ? EXPANDER_SIZE : 0;
  const pinned = type === 'title' || type === 'control' || type === 'actions' || meta.expander;
  return {
    size: (preset.size ?? preset.minSize) + extra,
    minSize: preset.minSize + extra,
    meta: {
      priority: 'secondary',
      ...(type === 'actions'
        ? { headClass: ACTIONS_HEAD_CLASS, cellClass: ACTIONS_CELL_CLASS }
        : {}),
      ...meta,
      ...(pinned ? { priority: 'primary', locked: true } : {}),
      type,
      align: preset.align,
      numeric: preset.numeric,
    },
  };
}

/** 列在某一折叠档位下是否显示：mobile 只留 primary，tablet 加 secondary，desktop 全部。 */
export function isColumnShown(
  priority: TableColumnPriority | undefined,
  viewport: TableViewport,
): boolean {
  return (
    priority === undefined ||
    priority === 'primary' ||
    (priority === 'secondary' && viewport !== 'mobile') ||
    (priority === 'tertiary' && viewport === 'desktop')
  );
}

export function tableColumnVisibility<TData extends RowData>(
  columns: readonly ColumnDef<AppTableFeatures, TData>[],
  viewport: TableViewport,
): ColumnVisibilityState {
  return Object.fromEntries(
    columns.flatMap((column) => {
      const id = 'id' in column ? column.id : undefined;
      if (!id) {
        return [];
      }

      const meta = column.meta;
      return [[id, meta?.locked === true || isColumnShown(meta?.priority, viewport)]];
    }),
  );
}

/**
 * 行展开详情要列出的列：登记了 `meta.detail` 且当前被折叠隐藏的列，按列定义顺序。
 * 详情的标题与表头取同一份标签，值与单元格取同一个值模板（详情形态给完整内容）。
 */
export function hiddenDetailColumns<TData extends RowData>(
  table: Table<AppTableFeatures, TData>,
): Column<AppTableFeatures, TData, unknown>[] {
  return table
    .getAllLeafColumns()
    .filter((column) => column.columnDef.meta?.detail === true && !column.getIsVisible());
}
