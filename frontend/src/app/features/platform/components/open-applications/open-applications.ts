import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ParamMap, Params, Router } from '@angular/router';
import { TranslocoDirective, TranslocoService, translateSignal } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideGlobe,
  lucideIdCard,
  lucideLockKeyhole,
  lucideMonitor,
  lucidePlus,
  lucideRefreshCw,
  lucideSearch,
  lucideUnlock,
} from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import {
  HlmInputGroup,
  HlmInputGroupInput,
  HlmInputGroupAddon,
} from '@spartan-ng/helm/input-group';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { PaginationState, SortingState } from '@tanstack/angular-table';
import { tap, firstValueFrom, combineLatest, defer, EMPTY, Subject } from 'rxjs';
import { catchError, debounceTime, finalize, startWith, switchMap } from 'rxjs/operators';

import { PageHeader } from '../../../../core/components/page-header/page-header';
import { PageHeaderHost } from '../../../../core/components/page-header/page-header-slot';
import { PageTabs } from '../../../../core/components/page-tabs/page-tabs';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { FacetedFilter } from '../../../../shared/components/faceted-filter/faceted-filter';
import { ListFilterReset } from '../../../../shared/components/list-filter-reset/list-filter-reset';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { ToolbarFit } from '../../../../shared/directives/toolbar-fit';
import {
  keywordMatchesQuery,
  lastPageWhenEmptied,
  listRequests,
  paginationFromQuery,
  sortingFromQuery,
  tableStateToQuery,
  toApiSorting,
} from '../../../../shared/utils/table-query-state';
import {
  OpenApplicationScopeOutputDto,
  CreateOpenApplicationInputDto,
  GetOpenApplicationsInputDto,
  OpenApplicationClientType,
  OpenApplicationOutputDto,
  OpenApplicationType,
  UpdateOpenApplicationInputDto,
} from '../../dtos/open-application.dto';
import { OpenApplicationService } from '../../services/open-application-service';
import { OpenApplicationEditDialog } from './widgets/open-application-edit-dialog/open-application-edit-dialog';
import { OpenApplicationTable } from './widgets/open-application-table/open-application-table';
import {
  SecretRevealDialog,
  SecretRevealKind,
} from './widgets/secret-reveal-dialog/secret-reveal-dialog';
import { ServiceApisPanel } from './widgets/service-apis-panel/service-apis-panel';
import { ServiceClientsPanel } from './widgets/service-clients-panel/service-clients-panel';

const APPLICATION_SORT_COLUMNS = ['clientId', 'creationTime'] as const;
const DEFAULT_APPLICATION_SORTING: SortingState = [{ id: 'creationTime', desc: true }];

/** 页签：交互应用、机器客户端、服务 API；`apps` 是默认页签，不写进 URL。 */
type OpenApplicationTab = 'apps' | 'clients' | 'apis';

@Component({
  selector: 'app-open-applications',
  imports: [
    NgIcon,
    HlmButton,
    PageHeader,
    PageTabs,
    ToolbarFit,
    ListFilterReset,
    HlmSpinner,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupAddon,
    ...HlmTooltipImports,
    FacetedFilter,
    TranslocoDirective,
    OpenApplicationTable,
    OpenApplicationEditDialog,
    SecretRevealDialog,
    ServiceClientsPanel,
    ServiceApisPanel,
  ],
  providers: [
    PageHeaderHost,
    provideIcons({
      lucideIdCard,
      lucidePlus,
      lucideRefreshCw,
      lucideSearch,
      lucideGlobe,
      lucideMonitor,
      lucideUnlock,
      lucideLockKeyhole,
    }),
  ],
  templateUrl: './open-applications.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OpenApplications {
  // 仅防确认流程重入，不驱动行内禁用或 spinner。
  readonly deletingId = signal<string | null>(null);
  readonly resettingSecretId = signal<string | null>(null);

  private readonly service = inject(OpenApplicationService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly confirmService = inject(ConfirmService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly layoutService = inject(LayoutService);
  private readonly authorizationService = inject(AuthorizationService);
  private readonly transloco = inject(TranslocoService);

  private readonly searchSubject = new Subject<string>();
  private readonly refreshRequests = new Subject<void>();
  private readonly queryParams = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });

  applications = signal<OpenApplicationOutputDto[]>([]);
  totalRecords = signal(0);
  loading = signal(false);
  /** 列表加载失败且没有旧行可保留时的原因：有值时表格显示错误态与重试，不显示"暂无数据"。 */
  loadError = signal<string | null>(null);

  // 列表状态全部来源于 URL 查询参数（刷新 / 前进后退 / 分享皆可复原）。
  readonly pagination = computed(() => paginationFromQuery(this.queryParams()));
  readonly sorting = computed(() =>
    sortingFromQuery(this.queryParams(), APPLICATION_SORT_COLUMNS, DEFAULT_APPLICATION_SORTING),
  );

  // 操作入口按权限裁剪；前端隐藏只影响体验，后端仍逐个请求校验。
  readonly canCreate = computed(() =>
    this.authorizationService.has(PERMISSIONS.openApplications.create),
  );
  readonly canUpdate = computed(() =>
    this.authorizationService.has(PERMISSIONS.openApplications.update),
  );
  readonly canDelete = computed(() =>
    this.authorizationService.has(PERMISSIONS.openApplications.delete),
  );
  readonly canResetSecret = computed(() =>
    this.authorizationService.has(PERMISSIONS.openApplications.resetSecret),
  );
  /** 机器客户端与服务 API 两个页签：没有权限时不显示页签条，只有应用列表。 */
  readonly canManageServices = computed(() =>
    this.authorizationService.has(PERMISSIONS.openApplications.serviceAccess),
  );
  readonly tab = computed(() => this.tabOf(this.queryParams()));

  editDialogVisible = signal(false);
  editDialogLoading = signal(false);
  selectedApplication = signal<OpenApplicationOutputDto | null>(null);
  readonly scopes = signal<OpenApplicationScopeOutputDto[]>([]);
  readonly scopesLoading = signal(false);
  readonly scopesError = signal<string | null>(null);
  loadScopes(): void {
    if (this.scopesLoading()) return;
    this.scopesLoading.set(true);
    this.scopesError.set(null);
    this.service
      .getScopes()
      .pipe(
        finalize(() => this.scopesLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (scopes) => this.scopes.set(scopes),
        error: (error) => this.scopesError.set(applicationErrorMessage(error)),
      });
  }

  // 揭示密钥弹窗（重置 / 新建后复用同一实例）。
  secretDialogVisible = signal(false);

  /** 弹窗可见性变化的唯一入口：关闭时清空 secret 与所属应用，免得下次打开显示上一次的 secret。 */
  onSecretDialogVisibleChange(visible: boolean): void {
    if (!visible) {
      this.secretValue.set('');
      this.secretApplication.set(null);
    }
    this.secretDialogVisible.set(visible);
  }
  secretValue = signal('');
  secretKind = signal<SecretRevealKind>('created');
  secretApplication = signal<Pick<OpenApplicationOutputDto, 'clientId' | 'displayName'> | null>(
    null,
  );

  // 搜索框即时值：随 URL 回填，输入时乐观更新，防抖后写回 URL。
  readonly searchQuery = signal(this.route.snapshot.queryParamMap.get('keyword') ?? '');
  // FacetedFilter 的取值由 URL 状态驱动。
  readonly selectedApplicationType = computed(
    () => (this.queryParams().get('applicationType') as OpenApplicationType | null) ?? null,
  );
  readonly selectedClientType = computed(
    () => (this.queryParams().get('clientType') as OpenApplicationClientType | null) ?? null,
  );
  // 是否处于筛选/搜索态：用于区分「暂无数据」与「无匹配结果」的空状态。
  readonly hasActiveFilters = computed(
    () =>
      this.searchQuery().trim().length > 0 ||
      this.selectedApplicationType() !== null ||
      this.selectedClientType() !== null,
  );

  private readonly applicationTypeOptionsTexts = {
    web: translateSignal('openApp.appType.web', {}, { scope: 'openApp' }),
    native: translateSignal('openApp.appType.native', {}, { scope: 'openApp' }),
  };
  readonly applicationTypeOptions = computed(() => [
    {
      label: this.applicationTypeOptionsTexts.web(),
      value: 'web' as const,
      icon: 'lucideGlobe',
    },
    {
      label: this.applicationTypeOptionsTexts.native(),
      value: 'native' as const,
      icon: 'lucideMonitor',
    },
  ]);

  private readonly clientTypeOptionsTexts = {
    publicLabel: translateSignal('openApp.clientType.publicLabel', {}, { scope: 'openApp' }),
    confidentialLabel: translateSignal(
      'openApp.clientType.confidentialLabel',
      {},
      { scope: 'openApp' },
    ),
  };
  readonly clientTypeOptions = computed(() => [
    {
      label: this.clientTypeOptionsTexts.publicLabel(),
      value: 'public' as const,
      icon: 'lucideUnlock',
    },
    {
      label: this.clientTypeOptionsTexts.confidentialLabel(),
      value: 'confidential' as const,
      icon: 'lucideLockKeyhole',
    },
  ]);

  constructor() {
    this.loadScopes();
    this.searchSubject
      .pipe(debounceTime(300), takeUntilDestroyed(this.destroyRef))
      .subscribe((keyword) => {
        if (!keywordMatchesQuery(keyword, this.route.snapshot.queryParamMap)) {
          this.updateQuery({ keyword: keyword.trim() || null, page: 1 }, true);
        }
      });

    // 搜索框即时值随 URL 回填（前进后退 / 分享链接场景）。
    effect(() => this.searchQuery.set(this.queryParams().get('keyword') ?? ''));

    // URL 变化或显式刷新时重新拉取列表；失败一律清空行与总数，显示失败与重试。
    combineLatest([
      listRequests(this.route.queryParamMap, (params) =>
        this.tabOf(params) === 'apps' ? this.queryFromParams(params) : null,
      ),
      this.refreshRequests.pipe(startWith(undefined)),
    ])
      .pipe(
        // 开始状态放进当前请求的订阅里：switchMap 先取消旧请求（其 finalize 置 false）再订阅新请求，
        // 写在 switchMap 外的话，旧请求的 finalize 会在新请求还没返回时把 loading 关掉。
        // 其他页签各自取数：这里只在应用页签上拉取应用列表
        switchMap(([input]) =>
          input === null
            ? EMPTY
            : defer(() => {
                this.loading.set(true);
                return this.service.getOpenApplications(input).pipe(
                  catchError((error: unknown) => {
                    this.applications.set([]);
                    this.totalRecords.set(0);
                    this.loadError.set(applicationErrorMessage(error));
                    return EMPTY;
                  }),
                  finalize(() => this.loading.set(false)),
                );
              }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((data) => {
        this.loadError.set(null);
        const lastPage = lastPageWhenEmptied(data, this.pagination());
        if (lastPage) {
          this.updateQuery({ page: lastPage }, true);
          return;
        }
        this.applications.set(data.items);
        this.totalRecords.set(data.totalCount);
      });

    const title = translateSignal('openApp.page.title', {}, { scope: 'openApp' });
    effect(() => this.layoutService.title.set(title()));
  }

  onSearchQueryChange(value: string) {
    this.searchQuery.set(value);
    this.searchSubject.next(value);
  }

  /** 空态「清除筛选」：一次导航清空筛选与搜索并回到第一页，保留页签、排序与每页条数；待写回的搜索一并作废。 */
  clearFilters(): void {
    this.searchQuery.set('');
    this.searchSubject.next('');
    this.updateQuery({ keyword: null, applicationType: null, clientType: null, page: 1 });
  }

  onApplicationTypeChange(value: OpenApplicationType | null | undefined) {
    this.updateQuery({ applicationType: value ?? null, page: 1 });
  }

  onClientTypeChange(value: OpenApplicationClientType | null | undefined) {
    this.updateQuery({ clientType: value ?? null, page: 1 });
  }

  onPaginationChange(pagination: PaginationState) {
    this.updateQuery(tableStateToQuery(pagination, this.sorting()));
  }

  onSortingChange(sorting: SortingState) {
    this.updateQuery({
      ...tableStateToQuery({ ...this.pagination(), pageIndex: 0 }, sorting),
      page: 1,
    });
  }

  reloadList() {
    this.refreshRequests.next();
  }

  readonly editingApplicationId = signal<string | null>(null);
  readonly editDialogError = signal<string | null>(null);
  retryApplicationDetail(): void {
    const id = this.editingApplicationId();
    if (id) this.openEditDialog(id);
  }

  openAddDialog() {
    // 服务 API 可能刚在同一页的另一个页签里新建或停用：每次打开编辑器都重新读取可选 scope
    this.loadScopes();
    this.editingApplicationId.set(null);
    this.editDialogError.set(null);
    this.selectedApplication.set(null);
    this.editDialogVisible.set(true);
  }

  openEditDialog(id: string) {
    this.loadScopes();
    this.editingApplicationId.set(id);
    this.editDialogError.set(null);
    this.selectedApplication.set(null);
    this.editDialogVisible.set(true);
    this.editDialogLoading.set(true);

    this.service
      .getOpenApplication(id)
      .pipe(
        finalize(() => this.editDialogLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (application) => this.selectedApplication.set(application),
        error: (error) => this.editDialogError.set(applicationErrorMessage(error)),
      });
  }

  readonly handleSave = (data: CreateOpenApplicationInputDto | UpdateOpenApplicationInputDto) => {
    const selected = this.selectedApplication();

    const request = selected
      ? this.service.updateOpenApplication(selected.id, data as UpdateOpenApplicationInputDto)
      : this.service.createOpenApplication(data as CreateOpenApplicationInputDto);

    return request.pipe(
      tap((result) => {
        toast.success(this.transloco.translate('common.success'), {
          description: this.transloco.translate(
            selected ? 'openApp.toast.updated' : 'openApp.toast.created',
          ),
        });
        this.editDialogVisible.set(false);

        // 创建或转为 Confidential 时，明文 Secret 只在本次响应中提供。
        if (result.clientSecret) {
          this.secretValue.set(result.clientSecret);
          this.secretKind.set('created');
          this.secretApplication.set(result);
          this.secretDialogVisible.set(true);
        }

        this.reloadList();
      }),
    );
  };

  async handleDelete(id: string) {
    if (this.deletingId() !== null) return;
    this.deletingId.set(id);

    try {
      const confirmed = await this.confirmService.open({
        owner: this.destroyRef,
        action: () => this.service.deleteOpenApplication(id),
        message: this.transloco.translate('openApp.confirm.deleteMessage'),
        header: this.transloco.translate('openApp.confirm.deleteHeader'),
        confirmText: this.transloco.translate('common.ok'),
        cancelText: this.transloco.translate('common.cancel'),
        variant: 'destructive',
      });
      if (!confirmed) {
        return;
      }

      toast.success(this.transloco.translate('common.success'), {
        description: this.transloco.translate('openApp.toast.deleted'),
      });
      this.reloadList();
    } finally {
      this.deletingId.set(null);
    }
  }

  async handleResetSecret(id: string) {
    if (this.resettingSecretId() !== null) return;
    this.resettingSecretId.set(id);

    try {
      const confirmed = await this.confirmService.open({
        message: this.transloco.translate('openApp.confirm.resetSecretMessage'),
        header: this.transloco.translate('openApp.confirm.resetSecretHeader'),
        confirmText: this.transloco.translate('common.ok'),
        cancelText: this.transloco.translate('common.cancel'),
        variant: 'destructive',
      });
      if (!confirmed) {
        return;
      }

      // 重置入口在列表行上，所属应用取自当前列表
      const application = this.applications().find((item) => item.id === id) ?? null;

      try {
        const result = await firstValueFrom(this.service.resetSecret(id));

        this.secretValue.set(result.clientSecret);
        this.secretKind.set('reset');
        this.secretApplication.set(application);
        this.secretDialogVisible.set(true);
        this.reloadList();
      } catch (error: unknown) {
        this.showRequestError(error);
      }
    } finally {
      this.resettingSecretId.set(null);
    }
  }

  /** 切换页签只保留页签本身：各页签的查询参数互不继承。 */
  setTab(tab: string): void {
    if (tab === this.tab()) return;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { tab: tab === 'apps' ? null : tab },
    });
  }

  /** 非法值与无权限时回到应用页签。 */
  private tabOf(params: ParamMap): OpenApplicationTab {
    const tab = params.get('tab');
    return (tab === 'clients' || tab === 'apis') && this.canManageServices() ? tab : 'apps';
  }

  private queryFromParams(params: ParamMap): GetOpenApplicationsInputDto {
    const pagination = paginationFromQuery(params);
    return {
      offset: pagination.pageIndex * pagination.pageSize,
      limit: pagination.pageSize,
      keyword: params.get('keyword') || undefined,
      applicationType: (params.get('applicationType') as OpenApplicationType | null) ?? undefined,
      clientType: (params.get('clientType') as OpenApplicationClientType | null) ?? undefined,
      sorting: toApiSorting(
        sortingFromQuery(params, APPLICATION_SORT_COLUMNS, DEFAULT_APPLICATION_SORTING),
      ),
    };
  }

  private updateQuery(queryParams: Params, replaceUrl = false): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl,
    });
  }

  private showRequestError(error: unknown): void {
    toast.error(this.transloco.translate('common.requestError'), {
      description: applicationErrorMessage(error),
    });
  }
}
