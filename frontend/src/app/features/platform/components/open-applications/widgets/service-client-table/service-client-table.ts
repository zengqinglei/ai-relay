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
import {
  lucideChevronRight,
  lucideEllipsis,
  lucideInbox,
  lucidePencil,
  lucideRefreshCw,
  lucideTrash2,
} from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmTableImports } from '@spartan-ng/helm/table';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { ColumnDef } from '@tanstack/angular-table';

import { TableLoadError } from '../../../../../../core/components/table-load-error/table-load-error';
import { AccountPreferencesService } from '../../../../../../core/services/account-preferences-service';
import { ListEmpty } from '../../../../../../shared/components/list-empty/list-empty';
import {
  type ReadonlyListItem,
  ReadonlyListPopover,
} from '../../../../../../shared/components/readonly-list-popover/readonly-list-popover';
import { StatusBadge } from '../../../../../../shared/components/status-badge/status-badge';
import {
  TableLoading,
  TableLoadingBody,
} from '../../../../../../shared/components/table-loading/table-loading';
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
import {
  smViewportSignal,
  tableViewportSignal,
} from '../../../../../../shared/utils/table-viewport';
import { ServiceClientOutputDto } from '../../../../dtos/open-application.dto';

/**
 * 机器客户端表格：数据由页签全量取回、在页面上过滤，不分页不排序。编辑、重置密钥、删除平铺
 * （后两者 destructive 样式）；`<sm` 全部收进菜单，破坏性项在分隔线之后。
 */
@Component({
  selector: 'app-service-client-table',
  imports: [
    ListEmpty,
    StatusBadge,
    NgTemplateOutlet,
    ColumnValue,
    ReadonlyListPopover,
    TableFit,
    ...TableColumnImports,
    TableLoadError,
    TableLoading,
    TableLoadingBody,
    TruncatedTooltip,
    AppDate,
    AppNumber,
    NgIcon,
    HlmBadge,
    HlmButton,
    ...HlmDropdownMenuImports,
    ...HlmTableImports,
    ...HlmTooltipImports,
    TranslocoDirective,
  ],
  providers: [
    provideIcons({
      lucideChevronRight,
      lucideEllipsis,
      lucideInbox,
      lucidePencil,
      lucideRefreshCw,
      lucideTrash2,
    }),
  ],
  templateUrl: './service-client-table.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServiceClientTable {
  protected readonly displayTimeZone = inject(AccountPreferencesService).timeZone;
  protected readonly displayLocale = inject(AccountPreferencesService).displayLocale;

  readonly clients = input<ServiceClientOutputDto[]>([]);
  readonly loading = input(false);
  readonly filtered = input(false);
  /** 筛选无匹配时的「清除筛选」：由所属页面或面板清空本列表的全部筛选与搜索。 */
  readonly clearFilters = output<void>();
  /** 加载失败的原因：有值且没有行时显示错误态与重试，与"暂无数据"区分。 */
  readonly loadError = input<string | null>(null);
  readonly retry = output<void>();
  readonly edit = output<ServiceClientOutputDto>();
  readonly resetSecret = output<ServiceClientOutputDto>();
  readonly delete = output<ServiceClientOutputDto>();

  protected readonly tableViewport = tableViewportSignal();
  protected readonly smViewport = smViewportSignal();
  private readonly tableFit = viewChild(TableFit);
  protected readonly foldLevel = computed(() => this.tableFit()?.level() ?? this.tableViewport());

  protected readonly columns: ColumnDef<AppTableFeatures, ServiceClientOutputDto>[] = [
    {
      accessorKey: 'clientId',
      id: 'client',
      enableHiding: false,
      ...columnType('title'),
    },
    {
      accessorKey: 'kind',
      id: 'kind',
      enableHiding: false,
      ...columnType('text', { priority: 'primary', locked: true }),
    },
    {
      accessorKey: 'scopes',
      id: 'scopes',
      ...columnType('summary', { priority: 'secondary', detail: true }),
    },
    {
      accessorKey: 'tokenExchange',
      id: 'exchange',
      ...columnType('text', { priority: 'secondary', detail: true }),
    },
    {
      accessorKey: 'creationTime',
      id: 'creationTime',
      ...columnType('datetime', { priority: 'tertiary', detail: true }),
    },
    { id: 'actions', enableHiding: false, ...columnType('actions', { slots: 3 }) },
  ];

  protected readonly columnLabelKeys: Readonly<Record<string, string>> = {
    client: 'openApp.serviceClient.col.client',
    kind: 'openApp.serviceClient.col.kind',
    scopes: 'openApp.serviceClient.col.scopes',
    exchange: 'openApp.serviceClient.col.exchange',
    creationTime: 'openApp.serviceClient.col.createdAt',
  };

  readonly hasCollapsedColumns = computed(() => this.foldLevel() !== 'desktop');

  protected readonly table = injectAppTable(() => ({
    data: this.clients(),
    columns: this.columns,
    getRowId: (row) => row.id,
    enableSorting: false,
    state: {
      columnVisibility: tableColumnVisibility(this.columns, this.foldLevel()),
    },
  }));

  protected detailColumns() {
    return hiddenDetailColumns(this.table);
  }

  protected scopeItems(client: ServiceClientOutputDto): ReadonlyListItem[] {
    return client.scopes.map((scope) => ({ id: scope, label: scope }));
  }
}
