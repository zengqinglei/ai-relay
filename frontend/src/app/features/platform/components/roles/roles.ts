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
import { lucidePlus, lucideRefreshCw, lucideSearch, lucideShieldCheck } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import {
  HlmInputGroup,
  HlmInputGroupAddon,
  HlmInputGroupInput,
} from '@spartan-ng/helm/input-group';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { PaginationState, SortingState } from '@tanstack/angular-table';
// prettier-ignore
import {
  Observable,
  tap,
  combineLatest,
  defer,
  EMPTY,
  of,
  Subject,
} from 'rxjs';
// prettier-ignore
import {
  catchError,
  debounceTime,
  finalize,
  startWith,
  switchMap,
} from 'rxjs/operators';

import { PageHeader } from '../../../../core/components/page-header/page-header';
import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { injectReauthentication } from '../../../../core/components/reauthenticate-dialog/reauthentication';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LayoutService } from '../../../../core/services/layout-service';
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
  CreateRoleInputDto,
  GetRolesInputDto,
  RoleOutputDto,
  UpdateRoleInputDto,
} from '../../dtos/role.dto';
import { RoleService } from '../../services/role-service';
import { PermissionGrantDialog } from '../../widgets/permission-grant-dialog/permission-grant-dialog';
import { RoleEditDialog } from './widgets/role-edit-dialog/role-edit-dialog';
import { RoleTable } from './widgets/role-table/role-table';

// 只列实体自身的列：userCount / permissionCount 是聚合出来的派生值，后端无法据其排序。
const ROLE_SORT_COLUMNS = ['displayName', 'sort', 'creationTime'] as const;
const DEFAULT_ROLE_SORTING: SortingState = [{ id: 'sort', desc: false }];

/** 角色页。列表状态（分页、排序、关键字）落在 URL 查询参数上。 */
@Component({
  selector: 'app-roles',
  imports: [
    NgIcon,
    HlmButton,
    PageHeader,
    ToolbarFit,
    ListFilterReset,
    HlmSpinner,
    HlmInputGroup,
    HlmInputGroupAddon,
    HlmInputGroupInput,
    ...HlmTooltipImports,
    RoleTable,
    RoleEditDialog,
    PermissionGrantDialog,
    ReauthenticateDialog,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucidePlus, lucideRefreshCw, lucideSearch, lucideShieldCheck })],
  templateUrl: './roles.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Roles {
  // 仅防确认流程重入，不驱动行内禁用或 spinner。
  readonly deletingId = signal<string | null>(null);

  private readonly roleService = inject(RoleService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly confirmService = inject(ConfirmService);
  private readonly authorizationService = inject(AuthorizationService);
  private readonly layoutService = inject(LayoutService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  /** 角色的新建、修改、删除与授权替换要求管理员近期验证过：服务端要求时确认身份后重发。 */
  protected readonly reauth = injectReauthentication();
  private readonly transloco = inject(TranslocoService);

  private readonly searchSubject = new Subject<string>();
  private readonly refreshRequests = new Subject<void>();
  private readonly queryParams = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });

  readonly roles = signal<RoleOutputDto[]>([]);
  readonly totalCount = signal(0);
  readonly loading = signal(false);
  /** 列表加载失败且没有旧行可保留时的原因：有值时表格显示错误态与重试，不显示"暂无数据"。 */
  readonly loadError = signal<string | null>(null);

  // 列表状态全部来源于 URL 查询参数（刷新 / 前进后退 / 分享皆可复原）。
  readonly pagination = computed(() => paginationFromQuery(this.queryParams()));
  readonly sorting = computed(() =>
    sortingFromQuery(this.queryParams(), ROLE_SORT_COLUMNS, DEFAULT_ROLE_SORTING),
  );

  // 搜索框即时值：随 URL 回填，输入时乐观更新，防抖后写回 URL。
  readonly searchQuery = signal(this.route.snapshot.queryParamMap.get('keyword') ?? '');
  // 是否处于筛选/搜索态：用于区分「暂无数据」与「无匹配结果」的空状态。
  readonly hasActiveFilters = computed(() => this.searchQuery().trim().length > 0);

  readonly editDialogOpen = signal(false);
  readonly editingRole = signal<RoleOutputDto | null>(null);
  readonly permissionDialogOpen = signal(false);
  readonly permissionRole = signal<RoleOutputDto | null>(null);

  // 操作入口按权限裁剪；前端隐藏只影响体验，后端仍逐个请求校验。
  readonly canCreate = computed(() => this.authorizationService.has(PERMISSIONS.roles.create));
  readonly canUpdate = computed(() => this.authorizationService.has(PERMISSIONS.roles.update));
  readonly canDelete = computed(() => this.authorizationService.has(PERMISSIONS.roles.delete));
  readonly canManagePermissions = computed(() =>
    this.authorizationService.has(PERMISSIONS.roles.managePermissions),
  );

  constructor() {
    this.searchSubject
      .pipe(debounceTime(300), takeUntilDestroyed(this.destroyRef))
      .subscribe((keyword) => {
        if (!keywordMatchesQuery(keyword, this.route.snapshot.queryParamMap)) {
          this.updateQuery({ keyword: keyword.trim() || null, page: 1 }, true);
        }
      });

    // 搜索框即时值随 URL 回填（前进后退 / 分享链接场景）。
    effect(() => this.searchQuery.set(this.queryParams().get('keyword') ?? ''));

    const firstLoad = of(undefined);

    // URL 变化或显式刷新时重新拉取列表；失败一律清空行与总数，显示失败与重试。
    firstLoad
      .pipe(
        switchMap(() =>
          combineLatest([
            listRequests(this.route.queryParamMap, (params) => this.queryFromParams(params)),
            this.refreshRequests.pipe(startWith(undefined)),
          ]),
        ),
        // 开始状态放进当前请求的订阅里：switchMap 先取消旧请求（其 finalize 置 false）再订阅新请求，
        // 写在 switchMap 外的话，旧请求的 finalize 会在新请求还没返回时把 loading 关掉。
        switchMap(([input]) =>
          defer(() => {
            this.loading.set(true);
            return this.roleService.getRoles(input).pipe(
              catchError((error: unknown) => {
                this.roles.set([]);
                this.totalCount.set(0);
                this.loadError.set(applicationErrorMessage(error));
                return EMPTY;
              }),
              finalize(() => this.loading.set(false)),
            );
          }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((result) => {
        this.loadError.set(null);
        const lastPage = lastPageWhenEmptied(result, this.pagination());
        if (lastPage) {
          this.updateQuery({ page: lastPage }, true);
          return;
        }
        this.roles.set([...result.items]);
        this.totalCount.set(result.totalCount);
      });

    // 面包屑末级文案由页面自行设置，与其他平台页保持同一约定。
    const title = translateSignal('roles.title', {}, { scope: 'roles' });
    const hostTitle = translateSignal('layout.sidebar.platformRoles');
    effect(() =>
      this.layoutService.title.set(this.layoutService.isHostScope() ? hostTitle() : title()),
    );
  }

  reload(): void {
    this.refreshRequests.next();
  }

  /** 空态「清除筛选」：一次导航清空筛选与搜索并回到第一页，保留排序与每页条数；待写回的搜索一并作废。 */
  clearFilters(): void {
    this.searchQuery.set('');
    this.searchSubject.next('');
    this.updateQuery({ keyword: null, page: 1 });
  }

  onSearchQueryChange(value: string): void {
    this.searchQuery.set(value);
    this.searchSubject.next(value);
  }

  onPaginationChange(pagination: PaginationState): void {
    this.updateQuery(tableStateToQuery(pagination, this.sorting()));
  }

  onSortingChange(sorting: SortingState): void {
    this.updateQuery({
      ...tableStateToQuery({ ...this.pagination(), pageIndex: 0 }, sorting),
      page: 1,
    });
  }

  openCreate(): void {
    this.editingRole.set(null);
    this.editDialogOpen.set(true);
  }

  openEdit(role: RoleOutputDto): void {
    this.editingRole.set(role);
    this.editDialogOpen.set(true);
  }

  openPermissions(role: RoleOutputDto): void {
    this.permissionRole.set(role);
    this.permissionDialogOpen.set(true);
  }

  readonly onSave = (payload: CreateRoleInputDto | UpdateRoleInputDto): Observable<unknown> => {
    const editing = this.editingRole();
    return this.guarded(() =>
      editing
        ? this.roleService.updateRole(editing.id, payload as UpdateRoleInputDto)
        : this.roleService.createRole(payload as CreateRoleInputDto),
    ).pipe(
      tap(() => {
        this.editDialogOpen.set(false);
        this.reload();
        toast.success(this.transloco.translate('roles.saved'));
      }),
    );
  };

  async onDelete(role: RoleOutputDto): Promise<void> {
    if (this.deletingId() !== null) return;
    this.deletingId.set(role.id);

    try {
      const confirmed = await this.confirmService.open({
        owner: this.destroyRef,
        action: () => this.guarded(() => this.roleService.deleteRole(role.id)),
        header: this.transloco.translate('roles.deleteTitle'),
        message: this.transloco.translate('roles.deleteDescription', { name: role.displayName }),
        confirmText: this.transloco.translate('common.delete'),
        variant: 'destructive',
      });

      if (!confirmed) {
        return;
      }

      this.reload();
      toast.success(this.transloco.translate('roles.deleted'));
    } finally {
      this.deletingId.set(null);
    }
  }

  /**
   * 写操作：本地身份形态经确认身份（服务端要求时验证后重发，取消时完成而不发值）；
   * 资源服务的二次验证由全局拦截器完成，这里原样发出。
   */
  readonly guarded = <T>(request: () => Observable<T>): Observable<T> => {
    return this.reauth.execute(request);
  };

  /** 权限保存后刷新列表与当前用户权限：撤销自己的权限应当立即反映到菜单上。 */
  onPermissionsSaved(): void {
    this.permissionDialogOpen.set(false);
    this.reload();
    this.authorizationService.reload().subscribe({ error: () => undefined });
  }

  private queryFromParams(params: ParamMap): GetRolesInputDto {
    const pagination = paginationFromQuery(params);
    return {
      offset: pagination.pageIndex * pagination.pageSize,
      limit: pagination.pageSize,
      keyword: params.get('keyword') || undefined,
      sorting: toApiSorting(sortingFromQuery(params, ROLE_SORT_COLUMNS, DEFAULT_ROLE_SORTING)),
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
}
