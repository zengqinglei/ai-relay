import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideChevronRight, lucideEllipsis, lucideInbox, lucidePencil } from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmTableImports } from '@spartan-ng/helm/table';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { ColumnDef } from '@tanstack/angular-table';

import { TableLoadError } from '../../../../../../core/components/table-load-error/table-load-error';
import { ListEmpty } from '../../../../../../shared/components/list-empty/list-empty';
import { StatusBadge } from '../../../../../../shared/components/status-badge/status-badge';
import {
  TableLoading,
  TableLoadingBody,
} from '../../../../../../shared/components/table-loading/table-loading';
import { ColumnValue } from '../../../../../../shared/directives/column-value';
import { TableColumnImports } from '../../../../../../shared/directives/table-column';
import { TableFit } from '../../../../../../shared/directives/table-fit';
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
import { ServiceApiOutputDto } from '../../../../dtos/open-application.dto';

/** 服务 API 表格：全量展示；只有编辑，没有删除（停用在编辑里），内置 API 只读、不给操作。 */
@Component({
  selector: 'app-service-api-table',
  imports: [
    ListEmpty,
    StatusBadge,
    NgTemplateOutlet,
    ColumnValue,
    TableFit,
    ...TableColumnImports,
    TableLoadError,
    TableLoading,
    TableLoadingBody,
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
    }),
  ],
  templateUrl: './service-api-table.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServiceApiTable {
  readonly apis = input<ServiceApiOutputDto[]>([]);
  readonly loading = input(false);
  readonly loadError = input<string | null>(null);
  readonly retry = output<void>();
  readonly edit = output<ServiceApiOutputDto>();

  protected readonly tableViewport = tableViewportSignal();
  protected readonly smViewport = smViewportSignal();
  private readonly tableFit = viewChild(TableFit);
  protected readonly foldLevel = computed(() => this.tableFit()?.level() ?? this.tableViewport());

  protected readonly columns: ColumnDef<AppTableFeatures, ServiceApiOutputDto>[] = [
    {
      accessorKey: 'name',
      id: 'name',
      enableHiding: false,
      ...columnType('title'),
    },
    {
      accessorKey: 'audience',
      id: 'audience',
      ...columnType('code', { priority: 'secondary', detail: true }),
    },
    {
      accessorKey: 'ownerClientId',
      id: 'owner',
      ...columnType('code', { priority: 'secondary', detail: true }),
    },
    {
      accessorKey: 'external',
      id: 'external',
      ...columnType('status', { priority: 'tertiary', detail: true }),
    },
    {
      accessorKey: 'exchangeTarget',
      id: 'exchangeTarget',
      ...columnType('status', { priority: 'tertiary', detail: true }),
    },
    {
      accessorKey: 'disabled',
      id: 'status',
      enableHiding: false,
      ...columnType('status', { priority: 'primary', locked: true }),
    },
    { id: 'actions', enableHiding: false, ...columnType('actions', { slots: 1 }) },
  ];

  protected readonly columnLabelKeys: Readonly<Record<string, string>> = {
    name: 'openApp.serviceApi.col.name',
    audience: 'openApp.serviceApi.col.audience',
    owner: 'openApp.serviceApi.col.owner',
    external: 'openApp.serviceApi.col.external',
    exchangeTarget: 'openApp.serviceApi.col.exchangeTarget',
    status: 'openApp.serviceApi.col.status',
  };

  readonly hasCollapsedColumns = computed(() => this.foldLevel() !== 'desktop');

  protected readonly table = injectAppTable(() => ({
    data: this.apis(),
    columns: this.columns,
    getRowId: (row) => row.name,
    enableSorting: false,
    state: {
      columnVisibility: tableColumnVisibility(this.columns, this.foldLevel()),
    },
  }));

  protected detailColumns() {
    return hiddenDetailColumns(this.table);
  }
}
