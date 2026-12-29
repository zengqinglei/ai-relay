import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideChevronRight, lucideDatabase, lucideUserPen } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmTableImports } from '@spartan-ng/helm/table';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { ColumnDef, PaginationState } from '@tanstack/angular-table';

import { TableLoadError } from '../../../../../../core/components/table-load-error/table-load-error';
import { AccountPreferencesService } from '../../../../../../core/services/account-preferences-service';
import { ListEmpty } from '../../../../../../shared/components/list-empty/list-empty';
import { StatusBadge } from '../../../../../../shared/components/status-badge/status-badge';
import {
  TableLoading,
  TableLoadingBody,
} from '../../../../../../shared/components/table-loading/table-loading';
import { TablePaginator } from '../../../../../../shared/components/table-paginator/table-paginator';
import { ColumnValue } from '../../../../../../shared/directives/column-value';
import { TableColumnImports } from '../../../../../../shared/directives/table-column';
import { TableFit } from '../../../../../../shared/directives/table-fit';
import { TruncatedTooltip } from '../../../../../../shared/directives/truncated-tooltip';
import { AppDate } from '../../../../../../shared/pipes/app-date-pipe';
import { AppNumber } from '../../../../../../shared/pipes/app-number-pipe';
import {
  columnType,
  hiddenDetailColumns,
  tableColumnVisibility,
} from '../../../../../../shared/utils/table-column-meta';
import {
  injectAppTable,
  type AppTableFeatures,
} from '../../../../../../shared/utils/table-features';
import { resolveTableUpdater } from '../../../../../../shared/utils/table-query-state';
import { tableViewportSignal } from '../../../../../../shared/utils/table-viewport';
import { OperationRecordOutputDto } from '../../../../dtos/operation-record.dto';
import { OperationRecordDetail } from '../operation-record-detail/operation-record-detail';
import {
  operationFailureReason,
  operationRecordActor,
} from '../operation-record-detail/operation-record-texts';
import { injectOperationActionSentence } from './operation-action-sentence';

@Component({
  selector: 'app-operation-record-table',
  imports: [
    ListEmpty,
    NgTemplateOutlet,
    ColumnValue,
    TableLoadError,
    TableLoading,
    TableLoadingBody,
    StatusBadge,
    AppDate,
    AppNumber,
    NgIcon,
    HlmButton,
    OperationRecordDetail,
    TablePaginator,
    ...HlmTableImports,
    ...HlmTooltipImports,
    TableFit,
    ...TableColumnImports,
    TruncatedTooltip,
    TranslocoDirective,
  ],
  providers: [
    provideIcons({
      lucideChevronRight,
      lucideDatabase,
      lucideUserPen,
    }),
  ],
  templateUrl: './operation-record-table.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OperationRecordTable {
  // 统一按展示时区渲染，避免同一时刻在不同页面显示成不同时间。
  protected readonly displayTimeZone = inject(AccountPreferencesService).timeZone;
  protected readonly displayLocale = inject(AccountPreferencesService).displayLocale;
  private readonly actionSentence = injectOperationActionSentence();

  readonly records = input<OperationRecordOutputDto[]>([]);
  readonly totalCount = input(0);
  readonly pagination = input<PaginationState>({ pageIndex: 0, pageSize: 20 });
  readonly loading = input(false);
  readonly filtered = input(false);
  /** 筛选无匹配时的「清除筛选」：由所属页面或面板清空本列表的全部筛选与搜索。 */
  readonly clearFilters = output<void>();
  /** 加载失败的原因：有值且没有行时显示错误态与重试，与"暂无数据"区分。 */
  readonly loadError = input<string | null>(null);
  readonly retry = output<void>();

  readonly paginationChange = output<PaginationState>();

  protected readonly tableViewport = tableViewportSignal();
  private readonly tableFit = viewChild(TableFit);

  /**
   * 四列：时间、操作人、操作内容、结果。句子不含操作人，避免同一名字在一行出现两遍；成败独立成列
   * 才能单独筛选与告警（NIST AU-3）。目标标识、授权依据、链路标识放展开区；本页只读，没有操作列。
   */
  protected readonly columns: ColumnDef<AppTableFeatures, OperationRecordOutputDto>[] = [
    {
      accessorKey: 'creationTime',
      id: 'creationTime',
      enableSorting: false,
      enableHiding: false,
      // 展开箭头在时间列：链路标识与主体标识从不占列，各档位都有内容要展开
      ...columnType('datetime', { expander: true }),
    },
    {
      accessorKey: 'actorName',
      id: 'actor',
      enableSorting: false,
      ...columnType('text', { priority: 'secondary', detail: true }),
    },
    {
      accessorKey: 'action',
      id: 'action',
      enableSorting: false,
      enableHiding: false,
      ...columnType('title'),
    },
    {
      accessorKey: 'outcome',
      id: 'outcome',
      enableSorting: false,
      // 最窄一档时间列（含展开箭头）已占约 208px，结果让位进展开详情，给操作内容留宽
      ...columnType('status', { priority: 'secondary', detail: true }),
    },
  ];

  private readonly columnVisibility = computed(() =>
    tableColumnVisibility(this.columns, this.tableFit()?.level() ?? this.tableViewport()),
  );

  protected readonly table = injectAppTable(() => ({
    data: this.records(),
    columns: this.columns,
    getRowId: (row) => row.id,
    manualPagination: true,
    rowCount: this.totalCount(),
    onPaginationChange: (updater) =>
      this.paginationChange.emit(resolveTableUpdater(updater, this.pagination())),
    state: {
      columnVisibility: this.columnVisibility(),
      pagination: this.pagination(),
    },
  }));

  /** 列标签的词条键：表头与展开详情共用，切换语言时两处一起更新。 */
  protected readonly columnLabelKeys: Readonly<Record<string, string>> = {
    creationTime: 'operationRecords.table.colTime',
    actor: 'operationRecords.table.colActor',
    action: 'operationRecords.table.colAction',
    outcome: 'operationRecords.table.colOutcome',
  };

  /** 展开详情里列出的列：被折叠的数据列，按列定义顺序；追查字段由记录详情接在后面。 */
  protected detailColumns() {
    return hiddenDetailColumns(this.table);
  }

  readonly currentPage = computed(() => this.pagination().pageIndex + 1);
  readonly totalPages = computed(() => Math.max(1, this.table.getPageCount()));

  failureReason(record: OperationRecordOutputDto): string | null {
    return operationFailureReason(record);
  }

  isSucceeded(record: OperationRecordOutputDto): boolean {
    return record.outcome === 'succeeded';
  }

  /** 操作人；都缺失时模板显示"匿名"，回落规则见 {@link operationRecordActor}。 */
  actorOf(record: OperationRecordOutputDto): string | undefined {
    return operationRecordActor(record);
  }

  /** 每条记录的操作句子，按记录 Id 取；模板里的 t 表达不了"缺词条"，因此在这里选词条。 */
  protected readonly recordTexts = computed(
    () =>
      new Map(
        this.records().map((record) => [record.id, { sentence: this.actionSentence(record) }]),
      ),
  );

  /** 每页条数变化：回到第一页并广播新的分页状态。 */
  changePageSize(pageSize: number): void {
    this.paginationChange.emit({ pageIndex: 0, pageSize });
  }
}
