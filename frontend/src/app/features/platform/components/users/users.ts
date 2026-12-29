import { DOCUMENT } from '@angular/common';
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
  lucideBan,
  lucideBriefcase,
  lucideCircleCheck,
  lucideLockOpen,
  lucideMail,
  lucideMailCheck,
  lucidePlus,
  lucideRefreshCw,
  lucideSearch,
  lucideShieldCheck,
  lucideUser,
  lucideUsers,
  lucideX,
} from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import {
  HlmInputGroup,
  HlmInputGroupInput,
  HlmInputGroupAddon,
} from '@spartan-ng/helm/input-group';
import { HlmKbdImports } from '@spartan-ng/helm/kbd';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { PaginationState, RowSelectionState, SortingState } from '@tanstack/angular-table';
import { tap, of, combineLatest, defer, EMPTY, Observable, Subject } from 'rxjs';
import { catchError, debounceTime, finalize, startWith, switchMap } from 'rxjs/operators';

import { PageHeader } from '../../../../core/components/page-header/page-header';
import { ReauthenticateDialog } from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { injectReauthentication } from '../../../../core/components/reauthenticate-dialog/reauthentication';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { FacetedFilter } from '../../../../shared/components/faceted-filter/faceted-filter';
import { ListFilterReset } from '../../../../shared/components/list-filter-reset/list-filter-reset';
import { StatusSegmentFilter } from '../../../../shared/components/status-segment-filter/status-segment-filter';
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
import { RoleBriefDto } from '../../dtos/role.dto';
// 裁掉这几个 DTO 之后剩余项能并成一行，而 prettier 会要求那样写；
// 条件块不能随形态换折行方式，因此在这里固定住
// prettier-ignore
import {
  BatchOperationOutputDto,
  CreateUserInputDto,
  GetUsersInputDto,
  ResetUserPasswordInputDto,
  UpdateUserInputDto,
  UserManagementOutputDto,
} from '../../dtos/user-management.dto';
import { RoleService } from '../../services/role-service';
import { UserManagementService } from '../../services/user-management-service';
import { BatchRolesDialog } from './widgets/batch-roles-dialog/batch-roles-dialog';
import { ResetUserPasswordDialog } from './widgets/reset-user-password-dialog/reset-user-password-dialog';
import { UserEditDialog } from './widgets/user-edit-dialog/user-edit-dialog';
import { UserRolesDialog } from './widgets/user-roles-dialog/user-roles-dialog';
import { UserTable } from './widgets/user-table/user-table';

const USER_SORT_COLUMNS = ['username', 'email', 'lastLoginTime', 'creationTime'] as const;
const DEFAULT_USER_SORTING: SortingState = [{ id: 'creationTime', desc: true }];

type UserStatusScope = 'true' | 'false' | 'all';

/** 停用的人会不断累积，列表默认只看启用的；默认范围不写进地址，看全部写 `isActive=all`。 */
const DEFAULT_STATUS_SCOPE: UserStatusScope = 'true';

function readStatusScope(params: ParamMap): UserStatusScope {
  const value = params.get('isActive');
  return value === 'true' || value === 'false' || value === 'all' ? value : DEFAULT_STATUS_SCOPE;
}

@Component({
  selector: 'app-users',
  imports: [
    NgIcon,
    HlmButton,
    ToolbarFit,
    ListFilterReset,
    HlmSpinner,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupAddon,
    ...HlmKbdImports,
    ...HlmTooltipImports,
    StatusSegmentFilter,
    FacetedFilter,
    PageHeader,
    TranslocoDirective,
    UserTable,
    UserRolesDialog,
    BatchRolesDialog,
    UserEditDialog,
    ResetUserPasswordDialog,
    ReauthenticateDialog,
  ],
  providers: [
    provideIcons({
      lucidePlus,
      lucideRefreshCw,
      lucideSearch,
      lucideCircleCheck,
      lucideBan,
      lucideMailCheck,
      lucideMail,
      lucideShieldCheck,
      lucideBriefcase,
      lucideUser,
      lucideUsers,
      lucideLockOpen,
      lucideX,
    }),
  ],
  // Esc 取消选择挂在 document 上：点空白处或 Safari 点按钮后焦点落在 body，挂宿主收不到
  host: { '(document:keydown.escape)': 'onEscape($event)' },
  templateUrl: './users.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Users {
  readonly resettingTwoFactorId = signal<string | null>(null);

  // 仅防确认流程重入，不驱动行内禁用或 spinner。
  readonly activationId = signal<string | null>(null);
  readonly deletingId = signal<string | null>(null);
  readonly unlockingId = signal<string | null>(null);

  private readonly service = inject(UserManagementService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly confirmService = inject(ConfirmService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly layoutService = inject(LayoutService);
  private readonly roleService = inject(RoleService);
  private readonly authorizationService = inject(AuthorizationService);
  private readonly transloco = inject(TranslocoService);

  private readonly searchSubject = new Subject<string>();
  private readonly refreshRequests = new Subject<void>();
  private readonly queryParams = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });

  users = signal<UserManagementOutputDto[]>([]);
  totalRecords = signal(0);
  loading = signal(false);
  /** 列表加载失败且没有旧行可保留时的原因：有值时表格显示错误态与重试，不显示"暂无数据"。 */
  loadError = signal<string | null>(null);

  // 列表状态全部来源于 URL 查询参数（刷新 / 前进后退 / 分享皆可复原）。
  readonly pagination = computed(() => paginationFromQuery(this.queryParams()));
  readonly sorting = computed(() =>
    sortingFromQuery(this.queryParams(), USER_SORT_COLUMNS, DEFAULT_USER_SORTING),
  );

  editDialogVisible = signal(false);
  editDialogLoading = signal(false);
  selectedUser = signal<UserManagementOutputDto | null>(null);
  resetPasswordDialogVisible = signal(false);
  resettingUserId = signal<string | null>(null);
  /**
   * 管理他人的敏感操作（新建带角色、改邮箱或标为已验证、启停用、换角色、批量操作、重置口令与两步验证）
   * 要求管理员本人近期验证过：服务端要求时弹出「确认是你本人」，验证后原请求自动重发。
   */
  protected readonly reauth = injectReauthentication();
  /** 正在等确认身份的是哪个操作，决定对话框里的说明。 */
  protected readonly reauthAction = signal<'manage' | 'resetPassword' | 'resetTwoFactor'>('manage');

  // 搜索框即时值：随 URL 回填，输入时乐观更新，防抖后写回 URL。
  readonly searchQuery = signal(this.route.snapshot.queryParamMap.get('keyword') ?? '');
  // 筛选控件的取值由 URL 状态驱动。
  readonly statusScope = computed(() => readStatusScope(this.queryParams()));
  readonly selectedIsEmailVerified = computed(() =>
    readBoolean(this.queryParams().get('isEmailVerified')),
  );
  readonly selectedRoles = computed(() => this.queryParams().getAll('roles'));
  /** 除状态外是否还有筛选或搜索。 */
  private readonly hasOtherFilters = computed(() => {
    const commonFilters = this.searchQuery().trim().length > 0 || this.selectedRoles().length > 0;
    return commonFilters || this.selectedIsEmailVerified() !== null;
  });
  // 是否处于筛选/搜索态：用于区分「暂无数据」与「无匹配结果」的空状态；默认状态范围不算筛选。
  readonly hasActiveFilters = computed(
    () => this.hasOtherFilters() || this.statusScope() !== DEFAULT_STATUS_SCOPE,
  );
  /** 只看部分状态时，搜不到的人可能在别的状态里。 */
  readonly canSearchAll = computed(() => this.hasOtherFilters() && this.statusScope() !== 'all');
  private readonly activeOptionsTexts = {
    active: translateSignal('users.status.active', {}, { scope: 'users' }),
    inactive: translateSignal('users.status.inactive', {}, { scope: 'users' }),
  };
  readonly activeOptions = computed(() => [
    { label: this.activeOptionsTexts.active(), value: 'true' },
    { label: this.activeOptionsTexts.inactive(), value: 'false' },
  ]);

  private readonly emailVerifiedOptionsTexts = {
    emailVerified: translateSignal('users.status.emailVerified', {}, { scope: 'users' }),
    emailUnverified: translateSignal('users.status.emailUnverified', {}, { scope: 'users' }),
  };
  readonly emailVerifiedOptions = computed(() => [
    {
      label: this.emailVerifiedOptionsTexts.emailVerified(),
      value: true,
      icon: 'lucideMailCheck',
    },
    {
      label: this.emailVerifiedOptionsTexts.emailUnverified(),
      value: false,
      icon: 'lucideMail',
    },
  ]);
  /** 角色筛选项来自角色 API，新建的角色立即出现在筛选器里。 */
  readonly availableRoles = signal<RoleBriefDto[]>([]);
  readonly roleOptions = computed(() =>
    this.availableRoles().map((role) => ({
      label: role.displayName,
      value: role.name,
      icon: 'lucideUser',
    })),
  );
  // 操作入口按权限裁剪。
  readonly canCreateUser = computed(() => this.authorizationService.has(PERMISSIONS.users.create));
  readonly canUpdateUser = computed(() => this.authorizationService.has(PERMISSIONS.users.update));
  readonly canDeleteUser = computed(() => this.authorizationService.has(PERMISSIONS.users.delete));
  readonly canManageUserRoles = computed(() =>
    this.authorizationService.has(PERMISSIONS.users.manageRoles),
  );
  /** 当前页勾选的用户（按 Id）。只在当前页内有效：翻页、筛选、排序或批量操作完成后清空。 */
  readonly rowSelection = signal<RowSelectionState>({});
  /** 批量操作的目标：只取当前显示的行里勾选的，不信任选择状态里残留的其他 Id。 */
  readonly selectedIds = computed(() => {
    const selection = this.rowSelection();
    return this.users()
      .map((user) => user.id)
      .filter((id) => selection[id]);
  });
  /** 有任一批量操作可用时才显示多选列。 */
  readonly canBatch = computed(() => this.canUpdateUser() || this.canManageUserRoles());
  readonly batchRolesVisible = signal(false);
  readonly batchBusy = signal(false);

  readonly rolesDialogVisible = signal(false);
  readonly rolesDialogUser = signal<UserManagementOutputDto | null>(null);

  openRolesDialog(user: UserManagementOutputDto): void {
    this.rolesDialogUser.set(user);
    this.rolesDialogVisible.set(true);
  }

  /** 角色变更会改变有效权限，保存后刷新列表与当前用户权限。 */
  onRolesSaved(): void {
    this.rolesDialogVisible.set(false);
    this.refreshRequests.next();
    this.authorizationService.reload().subscribe({ error: () => undefined });
  }

  readonly rolesLoading = signal(false);
  readonly rolesError = signal<string | null>(null);
  loadRoleOptions(): void {
    if (this.rolesLoading()) return;
    this.rolesLoading.set(true);
    this.rolesError.set(null);
    this.roleService
      .getOptions()
      .pipe(
        finalize(() => this.rolesLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (roles) => this.availableRoles.set(roles),
        error: (error) => this.rolesError.set(applicationErrorMessage(error)),
      });
  }

  constructor() {
    // 角色选项端点要求 ManageRoles；无该权限时不请求，避免制造必然 403 的噪声。
    if (this.authorizationService.has(PERMISSIONS.users.manageRoles)) {
      this.loadRoleOptions();
    }

    this.searchSubject
      .pipe(debounceTime(300), takeUntilDestroyed(this.destroyRef))
      .subscribe((keyword) => {
        if (!keywordMatchesQuery(keyword, this.route.snapshot.queryParamMap)) {
          this.updateQuery({ keyword: keyword.trim() || null, page: 1 }, true);
        }
      });

    // 选择只在当前页内有效：翻页、筛选、排序（都写在 URL 上）时清空。
    this.route.queryParamMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.rowSelection.set({}));

    // 搜索框即时值随 URL 回填（前进后退 / 分享链接场景）。
    effect(() => this.searchQuery.set(this.queryParams().get('keyword') ?? ''));

    // URL 变化或显式刷新时重新拉取列表；失败一律清空行与总数，显示失败与重试。
    combineLatest([
      listRequests(this.route.queryParamMap, (params) => this.queryFromParams(params)),
      this.refreshRequests.pipe(startWith(undefined)),
    ])
      .pipe(
        // 开始状态放进当前请求的订阅里：switchMap 先取消旧请求（其 finalize 置 false）再订阅新请求，
        // 写在 switchMap 外的话，旧请求的 finalize 会在新请求还没返回时把 loading 关掉。
        switchMap(([input]) =>
          defer(() => {
            this.loading.set(true);
            return this.service.getUsers(input).pipe(
              catchError((error: unknown) => {
                this.users.set([]);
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
        this.users.set(data.items);
        // 刷新后已不在本页的行不再算作选中
        this.rowSelection.update((selection) =>
          Object.fromEntries(
            data.items.filter((user) => selection[user.id]).map((user) => [user.id, true]),
          ),
        );
        this.totalRecords.set(data.totalCount);
      });

    const title = translateSignal('users.page.title', {}, { scope: 'users' });
    const hostTitle = translateSignal('layout.sidebar.platformUsers');
    effect(() =>
      this.layoutService.title.set(this.layoutService.isHostScope() ? hostTitle() : title()),
    );
  }

  onSearchQueryChange(value: string) {
    this.searchQuery.set(value);
    this.searchSubject.next(value);
  }

  /** 空态「清除筛选」：一次导航清空筛选与搜索并回到第一页，保留排序与每页条数；待写回的搜索一并作废。 */
  clearFilters(): void {
    this.searchQuery.set('');
    this.searchSubject.next('');
    this.updateQuery({
      keyword: null,
      isActive: null,
      isEmailVerified: null,
      roles: null,
      page: 1,
    });
  }

  onStatusScopeChange(scope: string): void {
    this.updateQuery({ isActive: scope === DEFAULT_STATUS_SCOPE ? null : scope, page: 1 });
  }

  onEmailVerifiedChange(value: boolean | null | undefined) {
    this.updateQuery({ isEmailVerified: serializeBoolean(value), page: 1 });
  }
  onRolesChange(values: string[]) {
    this.updateQuery({ roles: values.length ? values : null, page: 1 });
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

  readonly editingUserId = signal<string | null>(null);
  readonly editDialogError = signal<string | null>(null);
  retryUserDetail(): void {
    const id = this.editingUserId();
    if (id) this.openEditDialog(id);
  }

  openAddDialog() {
    this.editingUserId.set(null);
    this.editDialogError.set(null);
    this.selectedUser.set(null);
    this.editDialogVisible.set(true);
  }

  openEditDialog(id: string) {
    this.editingUserId.set(id);
    this.editDialogError.set(null);
    this.selectedUser.set(null);
    this.editDialogVisible.set(true);
    this.editDialogLoading.set(true);

    this.service
      .getUser(id)
      .pipe(
        finalize(() => this.editDialogLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (user) => this.selectedUser.set(user),
        error: (error) => this.editDialogError.set(applicationErrorMessage(error)),
      });
  }

  // 新建（带角色）、改邮箱或标为已验证要求管理员近期验证过：服务端要求时确认身份后重发。
  readonly handleSave = (data: CreateUserInputDto | UpdateUserInputDto) => {
    this.reauthAction.set('manage');
    const selected = this.selectedUser();
    return this.reauth
      .execute(() =>
        selected
          ? this.service.updateUser(selected.id, data as UpdateUserInputDto)
          : this.service.createUser(data as CreateUserInputDto),
      )
      .pipe(
        tap(() => {
          toast.success(this.transloco.translate('common.success'), {
            description: this.transloco.translate(
              selected ? 'users.toast.updated' : 'users.toast.created',
            ),
          });
          this.editDialogVisible.set(false);
          this.reloadList();
        }),
      );
  };

  async handleToggleActive(user: UserManagementOutputDto) {
    if (this.activationId() !== null) return;
    this.activationId.set(user.id);

    try {
      const confirmed = await this.confirmService.open({
        owner: this.destroyRef,
        action: () =>
          this.guarded(() =>
            user.isActive ? this.service.disableUser(user.id) : this.service.enableUser(user.id),
          ),
        message: this.transloco.translate(
          user.isActive ? 'users.confirm.disableMessage' : 'users.confirm.enableMessage',
          { name: user.username },
        ),
        header: this.transloco.translate(
          user.isActive ? 'users.confirm.disableHeader' : 'users.confirm.enableHeader',
        ),
        confirmText: this.transloco.translate('common.ok'),
        cancelText: this.transloco.translate('common.cancel'),
      });
      if (!confirmed) {
        return;
      }

      toast.success(this.transloco.translate('common.success'), {
        description: this.transloco.translate(
          user.isActive ? 'users.toast.disabled' : 'users.toast.enabled',
        ),
      });
      this.reloadList();
    } finally {
      this.activationId.set(null);
    }
  }

  async handleDelete(user: UserManagementOutputDto) {
    if (this.deletingId() !== null) return;
    this.deletingId.set(user.id);

    try {
      if (user.isSuperAdmin) {
        toast.warning(this.transloco.translate('users.toast.cannotDeleteSummary'), {
          description: this.transloco.translate('users.toast.cannotDeleteSuperAdmin'),
        });
        return;
      }

      const confirmed = await this.confirmService.open({
        owner: this.destroyRef,
        action: () => this.service.deleteUser(user.id),
        message: this.transloco.translate('users.confirm.deleteMessage', { name: user.username }),
        header: this.transloco.translate('users.confirm.deleteHeader'),
        confirmText: this.transloco.translate('common.ok'),
        cancelText: this.transloco.translate('common.cancel'),
        variant: 'destructive',
      });
      if (!confirmed) {
        return;
      }

      toast.success(this.transloco.translate('common.success'), {
        description: this.transloco.translate('users.toast.deleted'),
      });
      this.reloadList();
    } finally {
      this.deletingId.set(null);
    }
  }
  async handleUnlock(user: UserManagementOutputDto) {
    if (this.unlockingId() !== null) return;
    this.unlockingId.set(user.id);

    try {
      const confirmed = await this.confirmService.open({
        owner: this.destroyRef,
        action: () => this.service.unlockUser(user.id),
        message: this.transloco.translate('users.confirm.unlockMessage', { name: user.username }),
        header: this.transloco.translate('users.confirm.unlockHeader'),
        confirmText: this.transloco.translate('common.ok'),
        cancelText: this.transloco.translate('common.cancel'),
      });
      if (!confirmed) {
        return;
      }

      toast.success(this.transloco.translate('common.success'), {
        description: this.transloco.translate('users.toast.unlocked'),
      });
      this.reloadList();
    } finally {
      this.unlockingId.set(null);
    }
  }

  async handleResetTwoFactor(user: UserManagementOutputDto) {
    if (this.resettingTwoFactorId() !== null) return;
    this.resettingTwoFactorId.set(user.id);
    let submitted = false;
    try {
      const confirmed = await this.confirmService.open({
        message: this.transloco.translate('users.confirm.resetTwoFactorMessage', {
          name: user.username,
        }),
        header: this.transloco.translate('users.confirm.resetTwoFactorHeader'),
        confirmText: this.transloco.translate('common.ok'),
        cancelText: this.transloco.translate('common.cancel'),
        variant: 'destructive',
      });
      if (!confirmed) {
        return;
      }

      this.resetTwoFactor(user);
      submitted = true;
    } finally {
      if (!submitted) this.resettingTwoFactorId.set(null);
    }
  }

  private resetTwoFactor(user: UserManagementOutputDto) {
    this.reauthAction.set('resetTwoFactor');
    this.reauth
      .execute(() => this.service.resetTwoFactor(user.id))
      .pipe(finalize(() => this.resettingTwoFactorId.set(null)))
      .subscribe({
        next: () => {
          toast.success(this.transloco.translate('common.success'), {
            description: this.transloco.translate('users.toast.twoFactorReset'),
          });
          this.reloadList();
        },
        error: (error) => this.showRequestError(error),
      });
  }

  openResetPasswordDialog(id: string) {
    this.resettingUserId.set(id);
    this.resetPasswordDialogVisible.set(true);
  }

  // 重置口令总要管理员的会话刚认证过：不够新时先确认身份再重试。
  readonly handleResetPassword = (data: ResetUserPasswordInputDto) => {
    this.reauthAction.set('resetPassword');
    const id = this.resettingUserId();
    if (!id) {
      return of(undefined);
    }

    return this.reauth
      .execute(() => this.service.resetPassword(id, data))
      .pipe(
        tap(() => {
          toast.success(this.transloco.translate('common.success'), {
            description: this.transloco.translate('users.toast.passwordReset'),
          });
          this.resetPasswordDialogVisible.set(false);
          this.resettingUserId.set(null);
        }),
      );
  };

  private queryFromParams(params: ParamMap): GetUsersInputDto {
    const pagination = paginationFromQuery(params);
    const scope = readStatusScope(params);
    const roles = params.getAll('roles');
    return {
      offset: pagination.pageIndex * pagination.pageSize,
      limit: pagination.pageSize,
      keyword: params.get('keyword') || undefined,
      isActive: scope === 'all' ? undefined : scope === 'true',
      isEmailVerified: readBoolean(params.get('isEmailVerified')) ?? undefined,
      roles: roles.length ? roles : undefined,
      // prettier-ignore
      sorting: toApiSorting(
        sortingFromQuery(params, USER_SORT_COLUMNS, DEFAULT_USER_SORTING)
          .map((item) => ({ ...item, id: item.id === 'lastLoginTime' ? 'lastLogin.Time' : item.id }))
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

  clearSelection(): void {
    this.rowSelection.set({});
  }

  /**
   * 对话框、菜单已处理的 Esc 会 preventDefault；鼠标打开的菜单焦点仍在触发按钮上，Esc 不经菜单，
   * 所以浮层里还开着菜单、对话框或下拉列表时也不清。焦点在输入框里时 Esc 留给输入框本身。
   */
  protected onEscape(event: Event): void {
    const target = event.target;
    const inField =
      target instanceof HTMLElement &&
      !!target.closest('input, textarea, select, [contenteditable="true"]');
    const overlayOpen = !!this.document.querySelector(
      '.cdk-overlay-container :is([role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"])',
    );
    if (!event.defaultPrevented && !inField && !overlayOpen) {
      this.clearSelection();
    }
  }

  async batchSetActive(active: boolean): Promise<void> {
    if (this.batchBusy()) return;
    this.batchBusy.set(true);
    // 确认与重试始终针对打开时的选择，后台刷新不能悄悄改变写入目标。
    const ids = this.selectedIds();
    let result!: BatchOperationOutputDto;
    try {
      const confirmed = await this.confirmService.open({
        owner: this.destroyRef,
        action: () =>
          this.guarded(() =>
            active
              ? this.service.batchEnableUsers({ ids })
              : this.service.batchDisableUsers({ ids }),
          ).pipe(
            tap((value) => {
              result = value;
            }),
          ),
        message: this.text(active ? 'users.batch.enableMessage' : 'users.batch.disableMessage', {
          count: ids.length,
        }),
        header: this.text(active ? 'users.batch.enableHeader' : 'users.batch.disableHeader'),
        confirmText: this.text('common.ok'),
        cancelText: this.text('common.cancel'),
        variant: active ? undefined : 'destructive',
      });
      if (confirmed) this.completeBatch(result);
    } finally {
      this.batchBusy.set(false);
    }
  }

  async batchUnlock(): Promise<void> {
    if (this.batchBusy()) return;
    this.batchBusy.set(true);
    const ids = this.selectedIds();
    let result!: BatchOperationOutputDto;
    try {
      const confirmed = await this.confirmService.open({
        owner: this.destroyRef,
        action: () =>
          this.service.batchUnlockUsers({ ids }).pipe(
            tap((value) => {
              result = value;
            }),
          ),
        message: this.text('users.batch.unlockMessage', { count: ids.length }),
        header: this.text('users.batch.unlockHeader'),
        confirmText: this.text('common.ok'),
        cancelText: this.text('common.cancel'),
      });
      if (confirmed) this.completeBatch(result);
    } finally {
      this.batchBusy.set(false);
    }
  }

  readonly batchAssignRoles = (roleIds: string[]) =>
    this.guarded(() =>
      this.service.batchAssignUserRoles({ ids: this.selectedIds(), roleIds }),
    ).pipe(
      tap((result) => {
        this.reportBatch(result);
        this.clearSelection();
        this.reloadList();
        this.batchRolesVisible.set(false);
        // 角色变化会改变有效权限，选中的可能包括自己。
        this.authorizationService.reload().subscribe({ error: () => undefined });
      }),
    );

  /**
   * 管理他人的写操作：本地身份形态经确认身份（服务端要求时验证后重发，取消时完成而不发值）；
   * 资源服务的二次验证由全局拦截器完成，这里原样发出。
   */
  readonly guarded = <T>(request: () => Observable<T>): Observable<T> => {
    this.reauthAction.set('manage');
    return this.reauth.execute(request);
  };

  /**
   * 执行一次批量操作并汇总逐条结果：全部成功给成功提示；有失败时列出失败的用户与原因（说明来自
   * 服务端，已本地化）。完成后清空选择并刷新当前页；整批被拒（如角色不存在）时保留选择以便重试。
   */
  private completeBatch(result: BatchOperationOutputDto): void {
    this.reportBatch(result);
    this.rowSelection.set({});
    this.reloadList();
  }

  private reportBatch(result: BatchOperationOutputDto): void {
    const failed = result.items.filter((item) => !item.succeeded);
    const succeeded = result.items.length - failed.length;
    if (failed.length === 0) {
      toast.success(this.text('common.success'), {
        description: this.text('users.batch.allSucceeded', { count: succeeded }),
      });
      return;
    }

    const names = new Map(this.users().map((user) => [user.id, user.username]));
    const reasons = failed.map(
      (item) => `${names.get(item.id) ?? item.id}: ${item.message ?? item.errorCode ?? ''}`,
    );
    toast.warning(this.text('users.batch.partial', { succeeded, failed: failed.length }), {
      description: reasons.join('\n'),
      duration: 10_000,
    });
  }

  /** 事件发生时的一次性文案；两种形态共用一个入口，调用处不必各写一遍条件分支。 */
  private text(key: string, params?: Record<string, unknown>): string {
    return this.transloco.translate(key, params);
  }

  private showRequestError(error: unknown): void {
    toast.error(this.transloco.translate('common.requestError'), {
      description: applicationErrorMessage(error),
    });
  }
}

function readBoolean(value: string | null): boolean | null {
  return value === 'true' ? true : value === 'false' ? false : null;
}

function serializeBoolean(value: boolean | null | undefined): string | null {
  return value === true ? 'true' : value === false ? 'false' : null;
}
