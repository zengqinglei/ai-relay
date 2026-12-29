import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  TemplateRef,
  computed,
  contentChild,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideChevronRight, lucideInbox } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmTableImports } from '@spartan-ng/helm/table';
import { ColumnDef, PaginationState } from '@tanstack/angular-table';

import { ListEmpty } from '../../../shared/components/list-empty/list-empty';
import {
  TableLoading,
  TableLoadingBody,
} from '../../../shared/components/table-loading/table-loading';
import { TablePaginator } from '../../../shared/components/table-paginator/table-paginator';
import { ColumnValueContext } from '../../../shared/directives/column-value';
import { TableColumnImports } from '../../../shared/directives/table-column';
import { TableFit } from '../../../shared/directives/table-fit';
import { AppNumber } from '../../../shared/pipes/app-number-pipe';
import {
  hiddenDetailColumns,
  tableColumnVisibility,
} from '../../../shared/utils/table-column-meta';
import { injectAppTable, AppTableFeatures } from '../../../shared/utils/table-features';
import { resolveTableUpdater } from '../../../shared/utils/table-query-state';
import { tableViewportSignal } from '../../../shared/utils/table-viewport';
import { AccountPreferencesService } from '../../services/account-preferences-service';
import { TableLoadError } from '../table-load-error/table-load-error';

@Component({
  selector: 'app-relay-table',
  imports: [
    NgTemplateOutlet,
    NgIcon,
    HlmButton,
    ...HlmTableImports,
    ...TableColumnImports,
    TableFit,
    TableLoading,
    TableLoadingBody,
    TablePaginator,
    TableLoadError,
    AppNumber,
    ListEmpty,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideChevronRight, lucideInbox })],
  templateUrl: './relay-table.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RelayTable<T extends { id: string }> {
  readonly rows = input.required<T[]>();
  readonly total = input.required<number>();
  readonly columns = input.required<ColumnDef<AppTableFeatures, T>[]>();
  readonly labels = input.required<Record<string, string>>();
  readonly loading = input(false);
  readonly filtered = input(false);
  readonly error = input<string | null>(null);
  readonly pagination = input.required<PaginationState>();
  readonly paginationChange = output<PaginationState>();
  readonly retry = output<void>();
  readonly clearFilters = output<void>();
  protected readonly value = contentChild.required<TemplateRef<ColumnValueContext<T>>>(TemplateRef);
  protected readonly locale = inject(AccountPreferencesService).displayLocale;
  protected readonly viewport = tableViewportSignal();
  private readonly fit = viewChild(TableFit);
  private readonly visible = computed(() =>
    tableColumnVisibility(this.columns(), this.fit()?.level() ?? this.viewport()),
  );
  protected readonly table = injectAppTable(() => ({
    data: this.rows(),
    columns: this.columns(),
    getRowId: (row) => row.id,
    manualPagination: true,
    manualSorting: true,
    rowCount: this.total(),
    getRowCanExpand: () => true,
    onPaginationChange: (updater) =>
      this.paginationChange.emit(resolveTableUpdater(updater, this.pagination())),
    state: { columnVisibility: this.visible(), pagination: this.pagination() },
  }));
  protected hidden() {
    return hiddenDetailColumns(this.table);
  }
}
