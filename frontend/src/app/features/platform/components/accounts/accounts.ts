import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, Params } from '@angular/router';
import {
  translateObjectSignal,
  TranslocoDirective,
  TranslocoService,
  translateSignal,
} from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucidePlus,
  lucideServer,
  lucideEllipsis,
  lucidePencil,
  lucideEye,
  lucideRefreshCw,
} from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSheetImports } from '@spartan-ng/helm/sheet';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { ColumnDef, PaginationState } from '@tanstack/angular-table';
import {
  Subject,
  EMPTY,
  catchError,
  combineLatest,
  defer,
  distinctUntilChanged,
  finalize,
  map,
  of,
  startWith,
  switchMap,
} from 'rxjs';

import { PageHeader } from '../../../../core/components/page-header/page-header';
import { RelayTable } from '../../../../core/components/relay-table/relay-table';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { ProviderGroupService } from '../../../../core/services/relay-service';
import { FacetedFilter } from '../../../../shared/components/faceted-filter/faceted-filter';
import { ListFilterReset } from '../../../../shared/components/list-filter-reset/list-filter-reset';
import { StatPanel } from '../../../../shared/components/stat-panel/stat-panel';
import { StatusBadge } from '../../../../shared/components/status-badge/status-badge';
import { StatusSegmentFilter } from '../../../../shared/components/status-segment-filter/status-segment-filter';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { ColumnValue } from '../../../../shared/directives/column-value';
import { ToolbarFit } from '../../../../shared/directives/toolbar-fit';
import {
  AccountTokenOutputDto,
  providers,
  authMethods,
} from '../../../../shared/dtos/account-token.dto';
import { AppDate } from '../../../../shared/pipes/app-date-pipe';
import { AppNumber } from '../../../../shared/pipes/app-number-pipe';
import { columnType } from '../../../../shared/utils/table-column-meta';
import { AppTableFeatures } from '../../../../shared/utils/table-features';
import {
  listRequests,
  paginationFromQuery,
  tableStateToQuery,
  lastPageWhenEmptied,
} from '../../../../shared/utils/table-query-state';
import { smViewportSignal } from '../../../../shared/utils/table-viewport';
import { AccountTokenService } from '../../services/account-token-service';
import { AccountEditor } from './widgets/account-editor/account-editor';
import { ModelTest } from './widgets/model-test/model-test';

@Component({
  selector: 'app-accounts',
  imports: [
    HlmSkeleton,
    NgIcon,
    HlmButton,
    StatusBadge,
    HlmInput,
    ...HlmDropdownMenuImports,
    ...HlmSheetImports,
    ...HlmTooltipImports,
    PageHeader,
    RelayTable,
    FacetedFilter,
    ListFilterReset,
    StatusSegmentFilter,
    StatPanel,
    ColumnValue,
    ToolbarFit,
    AppDate,
    AppNumber,
    TranslocoDirective,
    ModelTest,
    AccountEditor,
  ],
  providers: [
    provideIcons({
      lucidePlus,
      lucideServer,
      lucideEllipsis,
      lucideEye,
      lucidePencil,
      lucideRefreshCw,
    }),
  ],
  templateUrl: './accounts.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Accounts {
  protected readonly enumNames = translateObjectSignal('relay.labels');
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly service = inject(AccountTokenService);
  private readonly layout = inject(LayoutService);
  private readonly auth = inject(AuthorizationService);
  private readonly confirm = inject(ConfirmService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = inject(TranslocoService);
  protected readonly preferences = inject(AccountPreferencesService);
  protected readonly canCreate = computed(() => this.auth.has(PERMISSIONS.accounts.create));
  protected readonly canUpdate = computed(() => this.auth.has(PERMISSIONS.accounts.update));
  protected readonly canDelete = computed(() => this.auth.has(PERMISSIONS.accounts.delete));
  protected readonly canTest = computed(() => this.auth.has(PERMISSIONS.accounts.test));
  protected readonly desktop = smViewportSignal();
  protected readonly params = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });
  protected readonly pagination = computed(() => paginationFromQuery(this.params()));
  private readonly unknownGroup = translateSignal(
    'accounts.unavailableGroup',
    {},
    { scope: 'accounts' },
  );
  private readonly accountGroups = toSignal(
    inject(ProviderGroupService)
      .accountGroups()
      .pipe(
        map((groups) => groups.map((g) => ({ value: g.id, label: g.name }))),
        catchError(() => of(null)),
      ),
  );
  protected readonly groups = computed(() => this.accountGroups() ?? []);
  protected readonly loadingGroups = computed(() => this.accountGroups() === undefined);
  protected groupNames(ids: string[]) {
    return ids
      .map((id) => this.groups().find((g) => g.value === id)?.label ?? this.unknownGroup())
      .join(', ');
  }
  protected readonly filtered = computed(() =>
    ['keyword', 'providerGroupIds', 'provider', 'authMethod', 'isActive'].some((k) =>
      this.params().has(k),
    ),
  );
  protected readonly providers = computed(() =>
    providers.map((value) => ({ value, label: this.enumNames()[value] ?? '' })),
  );
  protected readonly methods = computed(() =>
    authMethods.map((value) => ({ value, label: this.enumNames()[value] ?? '' })),
  );
  protected readonly refresh = new Subject<void>();
  protected readonly metrics = toSignal(
    this.refresh.pipe(
      startWith(undefined),
      switchMap(() => this.service.metrics().pipe(catchError(() => of(null)))),
    ),
  );
  protected readonly rows = signal<AccountTokenOutputDto[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly total = signal(0);
  protected readonly testing = signal<AccountTokenOutputDto | null>(null);
  protected readonly editing = signal<AccountTokenOutputDto | null | undefined>(undefined);
  protected readonly details = toSignal(
    this.route.queryParamMap.pipe(
      map((p) => p.get('detail')),
      distinctUntilChanged(),
      switchMap((id) =>
        id
          ? this.service.get(id).pipe(
              startWith(undefined),
              catchError(() => of(null)),
            )
          : of(null),
      ),
    ),
  );
  protected readonly labels: Record<string, string> = {
    name: 'accounts.name',
    groups: 'accounts.groups',
    created: 'accounts.created',
    provider: 'accounts.provider',
    authMethod: 'accounts.authMethod',
    status: 'accounts.status',
    concurrency: 'accounts.concurrency',
    usage: 'accounts.today',
    cost: 'accounts.cost',
  };
  protected readonly columns: ColumnDef<AppTableFeatures, AccountTokenOutputDto>[] = [
    { id: 'name', ...columnType('title') },
    { id: 'provider', ...columnType('text', { priority: 'secondary', detail: true }) },
    { id: 'groups', ...columnType('text', { priority: 'secondary', detail: true }) },
    { id: 'created', ...columnType('datetime', { priority: 'tertiary', detail: true }) },
    { id: 'authMethod', ...columnType('text', { priority: 'tertiary', detail: true }) },
    { id: 'status', ...columnType('status', { priority: 'primary', locked: true }) },
    { id: 'concurrency', ...columnType('count', { priority: 'tertiary', detail: true }) },
    { id: 'usage', ...columnType('count', { priority: 'secondary', detail: true }) },
    { id: 'cost', ...columnType('amount', { priority: 'tertiary', detail: true }) },
    { id: 'actions', ...columnType('actions', { slots: 3 }) },
  ];
  constructor() {
    const title = translateSignal('accounts.title', {}, { scope: 'accounts' });
    effect(() => this.layout.title.set(title()));
    combineLatest([
      listRequests(this.route.queryParamMap, (p) => {
        const { pageIndex, pageSize } = paginationFromQuery(p);
        const keyword = p.get('keyword')?.trim();
        const providerGroupIds = p.getAll('providerGroupIds');
        const provider = providers.find((v) => v === p.get('provider'));
        const authMethod = authMethods.find((v) => v === p.get('authMethod'));
        const enabled = p.get('isActive');
        return {
          offset: pageIndex * pageSize,
          limit: pageSize,
          ...(keyword ? { keyword } : {}),
          ...(providerGroupIds.length ? { providerGroupIds } : {}),
          ...(provider ? { provider } : {}),
          ...(authMethod ? { authMethod } : {}),
          ...(enabled === 'true' || enabled === 'false' ? { isActive: enabled === 'true' } : {}),
        };
      }),
      this.refresh.pipe(startWith(undefined)),
    ])
      .pipe(
        switchMap(([query]) =>
          defer(() => {
            this.loading.set(true);
            return this.service.list(query).pipe(
              catchError((error: unknown) => {
                this.rows.set([]);
                this.total.set(0);
                this.error.set(applicationErrorMessage(error));
                return EMPTY;
              }),
              finalize(() => this.loading.set(false)),
            );
          }),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((result) => {
        const last = lastPageWhenEmptied(result, this.pagination());
        if (last) {
          this.navigate({ page: last });
          return;
        }
        this.rows.set(result.items);
        this.total.set(result.totalCount);
        this.error.set(null);
      });
  }
  protected navigate(queryParams: Params) {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
    });
  }
  protected paginate(state: PaginationState) {
    this.navigate(tableStateToQuery(state, []));
  }
  protected reset() {
    this.navigate({
      keyword: null,
      providerGroupIds: null,
      provider: null,
      authMethod: null,
      isActive: null,
      page: 1,
    });
  }
  protected async command(row: AccountTokenOutputDto, action: 'delete' | 'reset') {
    const header = this.translate.translate(`accounts.${action}`);
    if (
      await this.confirm.open({
        owner: this.destroyRef,
        header,
        message: this.translate.translate('accounts.switch', { name: row.name, action: header }),
        variant: action === 'delete' ? 'destructive' : 'default',
        action: () =>
          action === 'delete' ? this.service.remove(row.id) : this.service.reset(row.id),
      })
    )
      this.refresh.next();
  }
  protected async toggle(row: AccountTokenOutputDto) {
    const action = this.translate.translate(row.isActive ? 'accounts.disable' : 'accounts.enable');
    if (
      await this.confirm.open({
        owner: this.destroyRef,
        variant: row.isActive ? 'destructive' : 'default',
        header: action,
        message: this.translate.translate('accounts.switch', { action, name: row.name }),
        action: () => this.service.toggle(row),
      })
    )
      this.refresh.next();
  }
}
