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
// prettier-ignore
import {
  lucideArrowUpDown,
  lucideBan,
  lucideChevronRight,
  lucideCircleCheck,
  lucideEllipsis,
  lucideKey,
  lucideLockOpen,
  lucideShieldCheck,
  lucideShieldOff,
  lucidePencil,
  lucideSortAsc,
  lucideSortDesc,
  lucideTrash2,
  lucideUsers,
} from '@ng-icons/lucide';
import { HlmAvatarImports } from '@spartan-ng/helm/avatar';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmCheckbox } from '@spartan-ng/helm/checkbox';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmTableImports } from '@spartan-ng/helm/table';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import {
  ColumnDef,
  PaginationState,
  RowSelectionState,
  SortingState,
} from '@tanstack/angular-table';

import { TableLoadError } from '../../../../../../core/components/table-load-error/table-load-error';
import { AccountPreferencesService } from '../../../../../../core/services/account-preferences-service';
import { AuthService } from '../../../../../../core/services/auth-service';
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
import {
  tableSortAria,
  type TableSortAria,
  tableSortIcon,
  toggleTableSort,
} from '../../../../../../shared/utils/table-sorting';
import {
  smViewportSignal,
  tableViewportSignal,
} from '../../../../../../shared/utils/table-viewport';
import { RoleBriefDto } from '../../../../dtos/role.dto';
import { UserManagementOutputDto } from '../../../../dtos/user-management.dto';

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline';

@Component({
  selector: 'app-user-table',
  imports: [
    ListEmpty,
    NgTemplateOutlet,
    ColumnValue,
    ReadonlyListPopover,
    StatusBadge,
    TableFit,
    ...TableColumnImports,
    TruncatedTooltip,
    TableLoadError,
    TableLoading,
    TableLoadingBody,
    AppDate,
    AppNumber,
    NgIcon,
    HlmBadge,
    HlmButton,
    HlmCheckbox,
    HlmSpinner,
    TablePaginator,
    ...HlmAvatarImports,
    ...HlmDropdownMenuImports,
    ...HlmTableImports,
    ...HlmTooltipImports,
    TranslocoDirective,
  ],
  providers: [
    provideIcons({
      lucideArrowUpDown,
      lucideBan,
      lucideChevronRight,
      lucideCircleCheck,
      lucideEllipsis,
      lucideKey,
      lucideLockOpen,
      lucideShieldCheck,
      lucideShieldOff,
      lucidePencil,
      lucideSortAsc,
      lucideSortDesc,
      lucideTrash2,
      lucideUsers,
    }),
  ],
  templateUrl: './user-table.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UserTable {
  isPlatformAccount(_user: UserManagementOutputDto): boolean {
    return false;
  }

  private readonly authService = inject(AuthService);
  // 统一按展示时区渲染，避免同一时刻在不同页面显示成不同时间。
  protected readonly displayTimeZone = inject(AccountPreferencesService).timeZone;
  protected readonly displayLocale = inject(AccountPreferencesService).displayLocale;

  readonly resettingTwoFactorId = input<string | null>(null);
  readonly users = input<UserManagementOutputDto[]>([]);
  readonly totalCount = input(0);
  readonly pagination = input<PaginationState>({ pageIndex: 0, pageSize: 20 });
  readonly sorting = input<SortingState>([]);
  readonly loading = input(false);
  readonly filtered = input(false);
  /** 筛选无匹配时的「清除筛选」：由所属页面或面板清空本列表的全部筛选与搜索。 */
  readonly clearFilters = output<void>();
  /** 当前只看部分状态、又带着其他条件：无匹配时可以改在全部用户里找。 */
  readonly canSearchAll = input(false);
  readonly searchAll = output<void>();
  /** 加载失败的原因：有值且没有行时显示错误态与重试，与"暂无数据"区分。 */
  readonly loadError = input<string | null>(null);
  readonly retry = output<void>();

  /**
   * 行操作按权限裁剪。默认全开，未启用权限模块的生成物行为不变；
   * 隐藏只影响体验，服务端仍对每个请求独立校验。
   */
  readonly canUpdate = input(true);
  readonly canDelete = input(true);
  readonly canManageRoles = input(false);

  /** 只出现在溢出菜单里的操作；分配角色（及本地身份下的编辑）在桌面端是行内按钮。 */
  readonly hasMenuOnlyActions = computed(() => this.canUpdate() || this.canDelete());
  /** 一个可用操作都没有时不渲染溢出菜单，避免留下点开即空的按钮。 */
  readonly hasRowActions = computed(() => this.hasMenuOnlyActions() || this.canManageRoles());

  /**
   * 是否显示多选列：有批量操作可用时由页面打开。选择状态归页面所有（翻页、筛选、排序时由页面清空），
   * 表格只回报勾选变化；选择只在当前页内有效。
   */
  readonly selectable = input(false);
  readonly rowSelection = input<RowSelectionState>({});
  readonly rowSelectionChange = output<RowSelectionState>();

  readonly paginationChange = output<PaginationState>();
  readonly sortingChange = output<SortingState>();
  readonly edit = output<string>();
  readonly toggleActive = output<UserManagementOutputDto>();
  readonly resetPassword = output<string>();
  readonly unlock = output<UserManagementOutputDto>();
  readonly resetTwoFactor = output<UserManagementOutputDto>();
  readonly delete = output<UserManagementOutputDto>();
  /** 角色分配是独立命令，与资料编辑分开触发。 */
  readonly manageRoles = output<UserManagementOutputDto>();

  protected readonly tableViewport = tableViewportSignal();
  /** 达到 `sm` 时操作列平铺；菜单里的窄屏副本按它渲染，键盘焦点不会落到隐藏项。 */
  protected readonly smViewport = smViewportSignal();
  private readonly tableFit = viewChild(TableFit);
  /** 实际折叠档位：视口给上限，容器放不下再降一档（见 TableFit，与容器上的 data-table-fit 同值）。 */
  protected readonly foldLevel = computed(() => this.tableFit()?.level() ?? this.tableViewport());

  protected readonly columns: ColumnDef<AppTableFeatures, UserManagementOutputDto>[] = [
    {
      id: 'select',
      enableSorting: false,
      enableHiding: false,
      ...columnType('control', { headClass: 'ps-4', cellClass: 'ps-4' }),
    },
    {
      accessorKey: 'username',
      id: 'username',
      enableHiding: false,
      ...columnType('title'),
    },
    // 用户列已有显示名与用户名可供识别，邮箱先让位；平板宽度留着"最近登录"，便于发现长期不用的账号
    {
      accessorKey: 'email',
      id: 'email',
      ...columnType('text', { priority: 'tertiary', detail: true }),
    },
    {
      accessorKey: 'roles',
      id: 'roles',
      enableSorting: false,
      ...columnType('text', { priority: 'secondary', detail: true }),
    },
    {
      accessorKey: 'isActive',
      id: 'status',
      enableSorting: false,
      enableHiding: false,
      ...columnType('status', { priority: 'primary', locked: true }),
    },
    {
      accessorKey: 'lastLoginTime',
      id: 'lastLoginTime',
      ...columnType('datetime', { priority: 'secondary', detail: true }),
    },
    {
      accessorKey: 'creationTime',
      id: 'creationTime',
      ...columnType('datetime', { priority: 'tertiary', detail: true }),
    },
    {
      id: 'actions',
      enableSorting: false,
      enableHiding: false,
      // 平铺的行内按钮加「…」
      ...columnType('actions', { slots: 3 }),
    },
  ];

  private readonly columnVisibility = computed(() => ({
    ...tableColumnVisibility(this.columns, this.foldLevel()),
    select: this.selectable(),
  }));

  /** 列标签的词条键：表头与展开详情共用，切换语言时两处一起更新。 */
  protected readonly columnLabelKeys: Readonly<Record<string, string>> = {
    username: 'users.table.colUser',
    email: 'users.table.colEmail',
    roles: 'users.table.colRole',
    status: 'users.table.colStatus',
    lastLoginTime: 'users.table.colLastLogin',
    creationTime: 'users.table.colCreatedAt',
  };

  readonly hasCollapsedColumns = computed(() => this.foldLevel() !== 'desktop');

  /** 展开详情里列出的列：被折叠的数据列，按列定义顺序。 */
  protected detailColumns() {
    return hiddenDetailColumns(this.table);
  }

  protected readonly table = injectAppTable(() => ({
    data: this.users(),
    columns: this.columns,
    getRowId: (row) => row.id,
    manualPagination: true,
    manualSorting: true,
    rowCount: this.totalCount(),
    // 加载中表格里还是上一页的行，此时勾选的会是看不见的旧数据
    enableRowSelection: !this.loading(),
    onPaginationChange: (updater) =>
      this.paginationChange.emit(resolveTableUpdater(updater, this.pagination())),
    onSortingChange: (updater) =>
      this.sortingChange.emit(resolveTableUpdater(updater, this.sorting())),
    onRowSelectionChange: (updater) =>
      this.rowSelectionChange.emit(resolveTableUpdater(updater, this.rowSelection())),
    state: {
      columnVisibility: this.columnVisibility(),
      rowSelection: this.rowSelection(),
      pagination: this.pagination(),
      sorting: this.sorting(),
    },
  }));

  readonly currentPage = computed(() => this.pagination().pageIndex + 1);
  readonly totalPages = computed(() => Math.max(1, this.table.getPageCount()));

  toggleSort(columnId: string): void {
    toggleTableSort(this.table, columnId);
  }

  sortIcon(columnId: string): string {
    return tableSortIcon(this.table, columnId);
  }

  sortAria(columnId: string): TableSortAria {
    return tableSortAria(this.table, columnId);
  }

  /** 每页条数变化：回到第一页并广播新的分页状态。 */
  changePageSize(pageSize: number): void {
    this.paginationChange.emit({ pageIndex: 0, pageSize });
  }

  getVisibleRoles(user: UserManagementOutputDto): RoleBriefDto[] {
    return (user.roles ?? []).slice(0, 2);
  }

  getHiddenRoles(user: UserManagementOutputDto): RoleBriefDto[] {
    return (user.roles ?? []).slice(2);
  }

  /** 面板列出全部角色：显示名为主，稳定名称与之不同时附在下面。 */
  getRoleListItems(user: UserManagementOutputDto): ReadonlyListItem[] {
    return (user.roles ?? []).map((role) => ({
      id: role.id,
      label: role.displayName,
      detail: role.name,
    }));
  }

  isSuperAdmin(user: UserManagementOutputDto): boolean {
    return user.isSuperAdmin;
  }

  /** 当前登录者本人：不能停用或删除自己（服务端同样拒绝）。 */
  isSelf(user: UserManagementOutputDto): boolean {
    return user.id === this.authService.currentUser()?.id;
  }

  isOtherSuperAdmin(user: UserManagementOutputDto): boolean {
    return user.isSuperAdmin && user.id !== this.authService.currentUser()?.id;
  }

  /** 他人查看内置超管行时，菜单内原因说明的元素 id，供被禁用的菜单项 aria-describedby 引用；其他行为 null。 */
  superAdminReasonId(user: UserManagementOutputDto): string | null {
    return this.isOtherSuperAdmin(user) ? `user-super-admin-${user.id}` : null;
  }

  /** 该行菜单分隔线之后是否有破坏性项（重置凭据、停用、删除）。 */
  hasDestructiveActions(user: UserManagementOutputDto): boolean {
    if (this.canUpdate() && !this.isPlatformAccount(user)) {
      return true;
    }
    return (
      (this.canUpdate() && user.isActive) || (this.canDelete() && !this.isPlatformAccount(user))
    );
  }

  /** 当前视口下菜单分隔线之前是否有项（`sm` 起不渲染行内按钮的窄屏副本）；没有时不渲染分隔线。 */
  hasMenuLead(user: UserManagementOutputDto): boolean {
    if (this.canUpdate() && !this.isPlatformAccount(user) && user.isLockedOut) {
      return true;
    }
    if (this.canUpdate() && !user.isActive) {
      return true;
    }
    if (this.smViewport()) {
      return false;
    }
    if (this.canUpdate() && !this.isPlatformAccount(user)) {
      return true;
    }
    return this.canManageRoles();
  }

  /** 角色徽章样式：角色由管理员自由创建，统一用中性样式，只按是否默认角色弱区分。 */
  getRoleVariant(): BadgeVariant {
    return 'outline';
  }
}
