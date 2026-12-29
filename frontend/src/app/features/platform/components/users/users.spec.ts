// prettier-ignore
import {
  HttpErrorResponse,
  provideHttpClient,
} from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, DeferBlockState, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, provideRouter } from '@angular/router';
import { toast } from '@spartan-ng/brain/sonner';
import { BrnToggleGroupItem } from '@spartan-ng/brain/toggle-group';
import { PaginationState, SortingState } from '@tanstack/angular-table';
import { of, Subject, throwError } from 'rxjs';

import {
  confirmWithCode,
  confirmWithPassword,
  reauthenticateCancelButton,
  reauthenticateClosed,
  reauthenticateErrorText,
  reauthenticateForm,
  reauthenticationAuthStub,
  reauthenticationRequired,
} from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { ApplicationHttpError } from '../../../../core/errors/application-http-error';
import { acceptConfirmAction } from '../../../../core/feedback/confirm-action.testing';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthService } from '../../../../core/services/auth-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { StartupService } from '../../../../core/services/startup-service';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { GetUsersInputDto } from '../../dtos/user-management.dto';
import { UserManagementService } from '../../services/user-management-service';
import { Users } from './users';
import { UserTable } from './widgets/user-table/user-table';

import type { MockedObject } from 'vitest';

/** 用户页面的查询闭环：子表事件 → URL query → 列表请求参数，覆盖子表用例测不到的模板绑定与映射。 */
describe('Users page query round trip', () => {
  let fixture: ComponentFixture<Users>;
  let component: Users;
  let router: Router;
  const currentUser = signal<unknown>(null);
  /** 确认身份用到的认证中心入口：可用方式、二次验证与口令确认。 */
  let auth: ReturnType<typeof reauthenticationAuthStub>;
  // prettier-ignore
  let service: Pick<
    MockedObject<UserManagementService>,
    | 'disableUser'
    | 'getUsers'
    | 'batchDisableUsers'
    | 'resetTwoFactor'
    | 'resetPassword'
    | 'updateUser'
  >;

  function lastQuery(): GetUsersInputDto {
    const calls = vi.mocked(service.getUsers).mock.calls;
    const query = calls.at(-1)?.[0];
    if (!query) {
      throw new Error('The list request was never sent');
    }

    return query;
  }

  // 分段项的值是绑定的输入，不反映到 DOM 属性上，从指令实例读
  const statusItems = () =>
    fixture.debugElement
      .queryAll(By.css('[data-testid="user-status-filter"] [data-value]'))
      .map((node) => ({
        value: node.injector.get(BrnToggleGroupItem).value(),
        button: node.nativeElement as HTMLButtonElement,
      }));
  const statusItem = (value: string) => statusItems().find((item) => item.value === value)!.button;
  const selectedStatus = () =>
    statusItems()
      .filter((item) => item.button.getAttribute('data-state') === 'on')
      .map((item) => item.value);

  /** 真实的子表实例：事件必须从它的 output 发出，才能覆盖模板里的绑定名。 */
  function table(): UserTable {
    return fixture.debugElement.query(By.directive(UserTable)).componentInstance as UserTable;
  }

  beforeEach(async () => {
    auth = reauthenticationAuthStub();
    service = {
      disableUser: vi.fn(),
      getUsers: vi.fn().mockName('UserManagementService.getUsers'),
      batchDisableUsers: vi.fn().mockName('UserManagementService.batchDisableUsers'),
      resetTwoFactor: vi.fn().mockName('UserManagementService.resetTwoFactor'),
      resetPassword: vi.fn().mockName('UserManagementService.resetPassword'),
      updateUser: vi.fn().mockName('UserManagementService.updateUser'),
    };
    service.getUsers.mockReturnValue(of({ items: [], totalCount: 0 }) as never);

    await TestBed.configureTestingModule({
      imports: [Users],
      providers: [
        provideRouter([{ path: 'platform/users', children: [] }]),
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AuthService,
          useValue: {
            ...auth,
            currentUser,
            loadUser: () => of(undefined),
            signInAgain: vi.fn(),
          },
        },
        ...provideTranslocoTesting(['en']),
        { provide: UserManagementService, useValue: service },
        { provide: ConfirmService, useValue: { open: acceptConfirmAction } },
        { provide: StartupService, useValue: { status: signal('success' as const) } },
      ],
    }).compileComponents();

    router = TestBed.inject(Router);
    await router.navigate(['/platform/users']);

    TestBed.inject(AuthorizationService).setPermissions({
      permissions: [PERMISSIONS.users.default],
      isSuperAdmin: false,
      versionToken: 'r1',
    });

    // 先建好设置上下文（连带语言服务），与应用启动一致；否则子表格首次渲染时才注入它，
    // 激活语言会让外层 *transloco 在视图未建完时重建。
    TestBed.inject(AccountPreferencesService);
    fixture = TestBed.createComponent(Users);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  describe('confirming the administrator', () => {
    // 管理员会话不满足近期多因素：弹出确认身份，用验证器验证后原样重发同一个重置（请求体不带任何证明）
    it('verifies with an authenticator code and replays the two-factor reset', async () => {
      const target = { id: 'user-2', username: 'bob' } as never;
      service.resetTwoFactor.mockReturnValueOnce(throwError(() => reauthenticationRequired()));
      service.resetTwoFactor.mockReturnValueOnce(of(undefined));

      await component.handleResetTwoFactor(target);
      await fixture.whenStable();
      expect(reauthenticateForm()).not.toBeNull();

      await confirmWithCode(fixture, '123456');

      expect(auth.completeStepUp).toHaveBeenCalledExactlyOnceWith({ code: '123456' });
      expect(service.resetTwoFactor).toHaveBeenCalledTimes(2);
      expect(service.resetTwoFactor).toHaveBeenLastCalledWith('user-2');
      expect(await reauthenticateClosed(fixture)).toBe(true);
      expect(component.resettingTwoFactorId()).toBeNull();
    });

    // 没有第二因子的管理员超出有效期：对话框只给口令，口令确认后重发，新口令原样不变
    it('confirms with the password for an account without a second factor', async () => {
      service.resetPassword.mockReturnValueOnce(
        throwError(() => reauthenticationRequired('Auth:ReauthenticationRequired')),
      );
      service.resetPassword.mockReturnValueOnce(of(undefined));

      component.openResetPasswordDialog('user-2');
      component.handleResetPassword({ password: 'New!Passw0rd' }).subscribe();
      await fixture.whenStable();

      await confirmWithPassword(fixture, 'admin-password');

      expect(auth.verifyPassword).toHaveBeenCalledExactlyOnceWith('admin-password');
      expect(service.resetPassword).toHaveBeenLastCalledWith('user-2', {
        password: 'New!Passw0rd',
      });
      expect(component.resetPasswordDialogVisible()).toBe(false);
    });

    // 验证码不对时原因留在对话框里，原操作不重发；换对的码后才重发一次
    it('keeps a rejected code inside the dialog and replays only after it passes', async () => {
      const update = { email: 'bob@example.test', isEmailVerified: true };
      service.updateUser.mockReturnValueOnce(throwError(() => reauthenticationRequired()));
      service.updateUser.mockReturnValueOnce(of(undefined) as never);
      auth.completeStepUp.mockReturnValueOnce(
        throwError(() => rejection('Auth:TwoFactorCodeInvalid', 'Wait for the next code.')),
      );
      component.selectedUser.set({ id: 'user-2', username: 'bob' } as never);

      component.handleSave(update).subscribe();
      await fixture.whenStable();
      await confirmWithCode(fixture, '000000');

      expect(service.updateUser).toHaveBeenCalledOnce();
      expect(reauthenticateErrorText()).toBe('Wait for the next code.');

      await confirmWithCode(fixture, '123456');

      expect(service.updateUser).toHaveBeenCalledTimes(2);
      expect(service.updateUser).toHaveBeenLastCalledWith('user-2', update);
    });

    // 批量停用被要求确认身份而本人取消：不重发、不提示成功，选择保留
    it('drops a batch when the administrator cancels the verification', async () => {
      const success = vi.spyOn(toast, 'success');
      service.batchDisableUsers.mockReturnValueOnce(throwError(() => reauthenticationRequired()));
      component.rowSelection.set({});

      const done = component.batchSetActive(false);
      await fixture.whenStable();
      reauthenticateCancelButton()!.click();
      await done;

      expect(service.batchDisableUsers).toHaveBeenCalledOnce();
      expect(success).not.toHaveBeenCalled();
      expect(await reauthenticateClosed(fixture)).toBe(true);
    });
  });

  function rejection(code: string, detail = code): ApplicationHttpError {
    return ApplicationHttpError.from(
      new HttpErrorResponse({ status: 400, error: { code, detail } }),
    );
  }

  it('writes paging to the URL and refetches the new page', async () => {
    table().paginationChange.emit({ pageIndex: 2, pageSize: 20 } as PaginationState);
    await fixture.whenStable();

    // 页码在 URL 里是 1 基（可分享、可前进后退），发给接口的是 offset。
    expect(router.url).toContain('page=3');
    expect(lastQuery().offset).toBe(40);
    expect(lastQuery().limit).toBe(20);
  });

  it('resets to the first page and offset 0 when rows per page changes', async () => {
    table().paginationChange.emit({ pageIndex: 3, pageSize: 20 } as PaginationState);
    await fixture.whenStable();

    table().paginationChange.emit({ pageIndex: 0, pageSize: 50 } as PaginationState);
    await fixture.whenStable();

    expect(lastQuery().offset).toBe(0);
    expect(lastQuery().limit).toBe(50);
  });

  it('writes sorting to the URL, resets to page one and maps it to the API sort', async () => {
    table().paginationChange.emit({ pageIndex: 2, pageSize: 20 } as PaginationState);
    await fixture.whenStable();

    table().sortingChange.emit([{ id: 'username', desc: true }] as SortingState);
    await fixture.whenStable();

    // 停在第 3 页换排序，看到的是另一批数据的第 3 页，等于结果错乱。
    expect(router.url).toContain('page=1');
    expect(lastQuery().offset).toBe(0);
    expect(lastQuery().sorting).toBe('username desc');
  });

  it('maps the last login table column to the entity path while preserving URL state', async () => {
    table().sortingChange.emit([{ id: 'lastLoginTime', desc: true }]);
    await fixture.whenStable();

    expect(router.url).toContain('sort=lastLoginTime');
    expect(lastQuery().sorting).toBe('lastLogin.Time desc');
  });

  // 启停用户在所有形态都受 Users.Update 保护，表格的更新开关必须跟随该权限
  it('passes the update permission to the table', () => {
    expect(table().canUpdate()).toBe(false);

    TestBed.inject(AuthorizationService).setPermissions({
      permissions: [PERMISSIONS.users.default, PERMISSIONS.users.update],
      isSuperAdmin: false,
      versionToken: 'r2',
    });
    fixture.detectChanges();

    expect(table().canUpdate()).toBe(true);
  });

  it('uses the DTO default when the URL contains an unknown sort column', async () => {
    await router.navigate(['/platform/users'], {
      queryParams: { sort: 'passwordHash', direction: 'asc' },
    });
    await fixture.whenStable();

    expect(lastQuery().sorting).toBe('creationTime desc');
  });

  it('goes back to the last page when the current one runs out of rows', async () => {
    vi.mocked(service.getUsers).mockImplementation(((query: { offset?: number }) =>
      of({ items: [], totalCount: query.offset ? 20 : 0 })) as never);
    await router.navigate(['/platform/users'], { queryParams: { page: 2, pageSize: 20 } });
    await fixture.whenStable();

    expect(router.parseUrl(router.url).queryParams['page']).toBe('1');
    expect(lastQuery().offset).toBe(0);
  });

  it('restores component state from the URL on reload and back/forward navigation', async () => {
    await router.navigate(['/platform/users'], {
      queryParams: { page: 2, pageSize: 50, keyword: 'alice' },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.pagination()).toEqual(expect.objectContaining({ pageIndex: 1, pageSize: 50 }));
    expect(lastQuery().keyword).toBe('alice');
  });

  it('keeps loading on while a superseded request is cancelled and the new one is in flight', async () => {
    const first = new Subject<never>();
    const second = new Subject<{ items: never[]; totalCount: number }>();
    service.getUsers.mockReturnValueOnce(first as never).mockReturnValueOnce(second as never);

    table().paginationChange.emit({ pageIndex: 1, pageSize: 20 } as PaginationState);
    await fixture.whenStable();
    expect(component.loading()).toBe(true);

    // 上一页还没返回就翻页：旧请求被取消，它的 finalize 不能把新请求的加载状态关掉。
    table().paginationChange.emit({ pageIndex: 2, pageSize: 20 } as PaginationState);
    await fixture.whenStable();
    expect(component.loading()).toBe(true);

    second.next({ items: [], totalCount: 0 });
    second.complete();
    expect(component.loading()).toBe(false);
  });

  /** 加载成功时的一行：表格会真的渲染它，字段要齐。 */
  const loadedRow = {
    id: 'row-1',
    username: 'alice',
    email: 'alice@example.test',
    displayName: 'Alice',
    isEmailVerified: false,
    isActive: true,
    isSuperAdmin: false,
    roles: [],
    creationTime: '2026-01-01T00:00:00Z',
  };

  /** 以首次请求失败重建页面：此时没有任何旧行可保留。 */
  async function openWithFailedFirstLoad(): Promise<void> {
    fixture.destroy();
    service.getUsers.mockReturnValue(throwError(() => new Error('boom')) as never);
    fixture = TestBed.createComponent(Users);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('shows the load failure with retry instead of the empty state when the first load fails', async () => {
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    await openWithFailedFirstLoad();

    // 没有旧行时不能落到"暂无数据"：表格拿到失败原因，显示错误态与重试
    expect(component.loadError()).toBe('boom');
    expect(table().loadError()).toBe('boom');
    expect(component.users()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();

    const requests = service.getUsers.mock.calls.length;
    service.getUsers.mockReturnValue(of({ items: [loadedRow], totalCount: 1 }) as never);
    table().retry.emit();
    await fixture.whenStable();

    expect(service.getUsers).toHaveBeenCalledTimes(requests + 1);
    expect(component.loadError()).toBeNull();
    expect(component.users()).toHaveLength(1);
  });

  it('clears the rows and offers a retry when a refresh fails', async () => {
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    service.getUsers.mockReturnValue(of({ items: [loadedRow], totalCount: 1 }) as never);
    component.reloadList();
    await fixture.whenStable();

    service.getUsers.mockReturnValue(throwError(() => new Error('boom')) as never);
    component.reloadList();
    await fixture.whenStable();

    expect(component.users()).toEqual([]);
    expect(component.loadError()).not.toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not refetch when only a parameter outside the list query changes', async () => {
    await router.navigate(['/platform/users'], { queryParams: { keyword: 'alice' } });
    await fixture.whenStable();
    const calls = service.getUsers.mock.calls.length;

    await router.navigate(['/platform/users'], {
      queryParams: { keyword: 'alice', panel: 'detail' },
    });
    await fixture.whenStable();

    expect(service.getUsers).toHaveBeenCalledTimes(calls);
  });

  it('renders the failure reason and a retry button that refetches, not the empty state', async () => {
    await openWithFailedFirstLoad();
    // 表格包在 @defer 里，测试环境不会自己渲染它
    const [deferred] = await fixture.getDeferBlocks();
    await deferred.render(DeferBlockState.Complete);

    const host = fixture.nativeElement as HTMLElement;
    const retry = host.querySelector<HTMLButtonElement>('[data-testid="list-retry"]');
    expect(retry).not.toBeNull();
    expect(host.textContent).toContain('boom');
    expect(host.textContent).not.toMatch(/No users yet|users\.table\.emptyTitle/);

    const requests = service.getUsers.mock.calls.length;
    service.getUsers.mockReturnValue(of({ items: [], totalCount: 0 }) as never);
    retry?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    // 重试成功且确实为空：这时才显示"暂无数据"
    expect(service.getUsers).toHaveBeenCalledTimes(requests + 1);
    expect(host.querySelector('[data-testid="list-retry"]')).toBeNull();
    expect(host.textContent).toMatch(/No users yet|users\.table\.emptyTitle/);
  });

  // 服务端列表：清除由页面一次导航完成，保留每页条数，由既有订阅按无筛选条件重查
  it('clears every filter and the search from the filtered empty state and restores the results', async () => {
    service.getUsers.mockImplementation(
      (query: GetUsersInputDto) =>
        (query.keyword || query.isActive === false || query.roles
          ? of({ items: [], totalCount: 0 })
          : of({ items: [loadedRow], totalCount: 1 })) as never,
    );
    await router.navigate(['/platform/users'], {
      queryParams: {
        keyword: 'nobody',
        isActive: 'false',
        roles: 'auditor',
        page: 2,
        pageSize: 50,
      },
    });
    await fixture.whenStable();
    const [deferred] = await fixture.getDeferBlocks();
    await deferred.render(DeferBlockState.Complete);
    const host = fixture.nativeElement as HTMLElement;
    // isActive=false 是有效选项，选中「停用」而不是默认的「启用」
    expect(selectedStatus()).toEqual(['false']);
    // 搜索框里还有一次尚未写回 URL 的输入：清除后推进过防抖窗口，也不能再被写回
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    try {
      component.onSearchQueryChange('nobody-else');
      const clear = host.querySelector<HTMLButtonElement>('[data-testid="list-clear-filters"]');
      expect(clear).not.toBeNull();
      clear!.click();
      await vi.advanceTimersByTimeAsync(1000);
    } finally {
      vi.useRealTimers();
    }
    await fixture.whenStable();
    fixture.detectChanges();

    const params = router.parseUrl(router.url).queryParams;
    expect(params).toEqual({ page: '1', pageSize: '50' });
    expect(lastQuery()).toEqual(expect.objectContaining({ keyword: undefined, roles: undefined }));
    expect(lastQuery().isActive).toBe(true);
    expect(component.searchQuery()).toBe('');
    expect(component.hasActiveFilters()).toBe(false);
    expect(host.textContent).toContain('alice');
    expect(host.querySelector('[data-testid="list-clear-filters"]')).toBeNull();
    expect(selectedStatus()).toEqual(['true']);
  });

  // 默认只看启用的、不写进地址；已选项再点不取消、不重复请求；切换状态保留其他筛选
  it('shows active users by default and keeps the default out of the URL', async () => {
    await router.navigate(['/platform/users'], { queryParams: { roles: 'auditor', page: 2 } });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(statusItems().map((item) => item.value)).toEqual(['true', 'false', 'all']);
    expect(selectedStatus()).toEqual(['true']);
    expect(lastQuery().isActive).toBe(true);

    const calls = service.getUsers.mock.calls.length;
    statusItem('true').click();
    await fixture.whenStable();
    expect(service.getUsers).toHaveBeenCalledTimes(calls);

    statusItem('all').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.parseUrl(router.url).queryParams).toEqual({
      roles: 'auditor',
      isActive: 'all',
      page: '1',
    });
    expect(lastQuery().isActive).toBeUndefined();
    expect(lastQuery().roles).toEqual(['auditor']);
    expect(selectedStatus()).toEqual(['all']);

    statusItem('true').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(router.parseUrl(router.url).queryParams).toEqual({ roles: 'auditor', page: '1' });
    expect(lastQuery().isActive).toBe(true);
    expect(component.hasActiveFilters()).toBe(true);
  });

  it('falls back to the default status when the URL carries an unknown one', async () => {
    await router.navigate(['/platform/users'], { queryParams: { isActive: 'nope' } });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(selectedStatus()).toEqual(['true']);
    expect(lastQuery().isActive).toBe(true);
    expect(component.hasActiveFilters()).toBe(false);
  });

  // 停用的人默认不在列表里：搜不到时一步改在全部用户里找，搜索词保留
  it('offers to search every user when the search misses in the default status', async () => {
    service.getUsers.mockImplementation(
      (query: GetUsersInputDto) =>
        (query.isActive === undefined
          ? of({ items: [loadedRow], totalCount: 1 })
          : of({ items: [], totalCount: 0 })) as never,
    );
    await router.navigate(['/platform/users'], { queryParams: { keyword: 'alice' } });
    await fixture.whenStable();
    const [deferred] = await fixture.getDeferBlocks();
    await deferred.render(DeferBlockState.Complete);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    host.querySelector<HTMLButtonElement>('[data-testid="list-search-all"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(router.parseUrl(router.url).queryParams).toEqual({
      keyword: 'alice',
      isActive: 'all',
      page: '1',
    });
    expect(lastQuery().keyword).toBe('alice');
    expect(host.textContent).toContain('Alice');
  });

  it('does not offer to search every user while all of them are already searched', async () => {
    await router.navigate(['/platform/users'], {
      queryParams: { keyword: 'nobody', isActive: 'all' },
    });
    await fixture.whenStable();
    const [deferred] = await fixture.getDeferBlocks();
    await deferred.render(DeferBlockState.Complete);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[data-testid="list-clear-filters"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="list-search-all"]')).toBeNull();
  });

  describe('batch operations', () => {
    function grant(...permissions: string[]): void {
      TestBed.inject(AuthorizationService).setPermissions({
        permissions: [PERMISSIONS.users.default, ...permissions],
        isSuperAdmin: false,
        versionToken: `r-${permissions.join()}`,
      });
      fixture.detectChanges();
    }

    it('shows the selection column only when a bulk action is permitted', () => {
      expect(table().selectable()).toBe(false);

      grant(PERMISSIONS.users.manageRoles);

      expect(table().selectable()).toBe(true);
    });

    const secondRow = { ...loadedRow, id: 'row-2', username: 'bob', displayName: 'Bob' };

    async function loadRows(...rows: (typeof loadedRow)[]): Promise<void> {
      service.getUsers.mockReturnValue(of({ items: rows, totalCount: rows.length }) as never);
      component.reloadList();
      await fixture.whenStable();
    }

    it('clears the selection when the page, filter or sorting changes', async () => {
      grant(PERMISSIONS.users.update);
      await loadRows(loadedRow);
      table().rowSelectionChange.emit({ 'row-1': true });
      expect(component.selectedIds()).toEqual(['row-1']);

      table().paginationChange.emit({ pageIndex: 1, pageSize: 20 } as PaginationState);
      await fixture.whenStable();

      expect(component.selectedIds()).toEqual([]);
    });

    it('clears the selection on Esc even when focus is on the page body', async () => {
      grant(PERMISSIONS.users.update);
      await loadRows(loadedRow);
      table().rowSelectionChange.emit({ 'row-1': true });

      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      expect(component.selectedIds()).toEqual([]);
    });

    it('keeps the selection when Esc was handled by an overlay or typed in a field', async () => {
      grant(PERMISSIONS.users.update);
      await loadRows(loadedRow);
      table().rowSelectionChange.emit({ 'row-1': true });

      const handled = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      handled.preventDefault();
      document.body.dispatchEvent(handled);
      const input = document.createElement('input');
      document.body.append(input);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      input.remove();

      expect(component.selectedIds()).toEqual(['row-1']);
    });

    it('keeps the selection on Esc while a menu opened by mouse is still showing', async () => {
      grant(PERMISSIONS.users.update);
      await loadRows(loadedRow);
      table().rowSelectionChange.emit({ 'row-1': true });
      const overlay = document.createElement('div');
      overlay.className = 'cdk-overlay-container';
      overlay.innerHTML = '<div role="menu"></div>';
      document.body.append(overlay);

      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      overlay.remove();

      expect(component.selectedIds()).toEqual(['row-1']);
    });

    it('reports partial failures, clears the selection and reloads the page', async () => {
      grant(PERMISSIONS.users.update);
      await loadRows(loadedRow, secondRow);
      service.batchDisableUsers.mockReturnValue(
        of({
          items: [
            { id: 'row-1', succeeded: true },
            {
              id: 'row-2',
              succeeded: false,
              errorCode: 'User:SelfDisableForbidden',
              message: 'No',
            },
          ],
        }) as never,
      );
      const warning = vi.spyOn(toast, 'warning');
      const requests = service.getUsers.mock.calls.length;
      table().rowSelectionChange.emit({ 'row-1': true, 'row-2': true });

      await component.batchSetActive(false);

      expect(service.batchDisableUsers).toHaveBeenCalledWith({ ids: ['row-1', 'row-2'] });
      expect(warning).toHaveBeenCalledOnce();
      expect(component.selectedIds()).toEqual([]);
      expect(service.getUsers.mock.calls.length).toBe(requests + 1);
    });

    it('does not let rows of the previous page be selected while the next page loads', async () => {
      grant(PERMISSIONS.users.update);
      await loadRows(loadedRow);
      const nextPage = new Subject<{ items: (typeof loadedRow)[]; totalCount: number }>();
      service.getUsers.mockReturnValue(nextPage as never);

      table().paginationChange.emit({ pageIndex: 1, pageSize: 20 } as PaginationState);
      await fixture.whenStable();
      // 表格包在 @defer 里，测试里要显式渲染
      const [tableBlock] = await fixture.getDeferBlocks();
      await tableBlock.render(DeferBlockState.Complete);
      const selectAll = fixture.nativeElement.querySelector(
        'thead [role="checkbox"]',
      ) as HTMLButtonElement;
      selectAll.click();
      fixture.detectChanges();

      expect(selectAll.disabled).toBe(true);
      expect(component.selectedIds()).toEqual([]);

      // 即使选择状态里残留了旧行，新页到达后也不会把它们当作批量目标
      table().rowSelectionChange.emit({ 'row-1': true });
      nextPage.next({ items: [secondRow], totalCount: 21 });
      nextPage.complete();
      await fixture.whenStable();

      expect(component.selectedIds()).toEqual([]);
      expect(component.rowSelection()).toEqual({});
    });
  });
  it('reports success and refreshes only after the confirmation action succeeds', async () => {
    service.disableUser.mockReturnValue(of(undefined));
    const notify = vi.spyOn(toast, 'success').mockImplementation(() => '');
    const before = service.getUsers.mock.calls.length;
    await component.handleToggleActive(loadedRow);
    expect(service.disableUser).toHaveBeenCalledWith(loadedRow.id);
    expect(notify).toHaveBeenCalledOnce();
    expect(service.getUsers.mock.calls.length).toBeGreaterThan(before);
  });

  it('does not toast or refresh a failed confirmation action', async () => {
    service.disableUser.mockReturnValue(throwError(() => new Error('Conflict')));
    const success = vi.spyOn(toast, 'success').mockImplementation(() => '');
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const before = service.getUsers.mock.calls.length;
    await component.handleToggleActive(loadedRow);
    expect(service.disableUser).toHaveBeenCalledOnce();
    expect(success).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(service.getUsers).toHaveBeenCalledTimes(before);
  });

  it('locks toggle before confirmation and unlocks after cancellation', async () => {
    let answer!: (value: boolean) => void;
    const confirm = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const pending = component.handleToggleActive(loadedRow);
    const duplicate = component.handleToggleActive(loadedRow);
    fixture.detectChanges();
    try {
      expect(confirm).toHaveBeenCalledOnce();
      expect(component.activationId()).toBeTruthy();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('tbody button hlm-spinner'),
      ).toBeNull();
    } finally {
      answer(false);
      await Promise.all([pending, duplicate]);
    }
    expect(component.activationId()).toBeFalsy();
  });

  it('locks delete before confirmation and unlocks after cancellation', async () => {
    let answer!: (value: boolean) => void;
    const confirm = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const pending = component.handleDelete(loadedRow);
    const duplicate = component.handleDelete(loadedRow);
    fixture.detectChanges();
    try {
      expect(confirm).toHaveBeenCalledOnce();
      expect(component.deletingId()).toBeTruthy();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('tbody button hlm-spinner'),
      ).toBeNull();
    } finally {
      answer(false);
      await Promise.all([pending, duplicate]);
    }
    expect(component.deletingId()).toBeFalsy();
  });

  it('locks unlock before confirmation and unlocks after cancellation', async () => {
    let answer!: (value: boolean) => void;
    const confirm = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const pending = component.handleUnlock(loadedRow);
    const duplicate = component.handleUnlock(loadedRow);
    fixture.detectChanges();
    try {
      expect(confirm).toHaveBeenCalledOnce();
      expect(component.unlockingId()).toBeTruthy();
      expect(
        (fixture.nativeElement as HTMLElement).querySelector('tbody button hlm-spinner'),
      ).toBeNull();
    } finally {
      answer(false);
      await Promise.all([pending, duplicate]);
    }
    expect(component.unlockingId()).toBeFalsy();
  });

  it('locks reset two-factor before confirmation and unlocks after cancellation', async () => {
    let answer!: (value: boolean) => void;
    const confirm = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const pending = component.handleResetTwoFactor(loadedRow);
    const duplicate = component.handleResetTwoFactor(loadedRow);
    fixture.detectChanges();
    try {
      expect(confirm).toHaveBeenCalledOnce();
      expect(component.resettingTwoFactorId()).toBeTruthy();
      expect(table().resettingTwoFactorId()).toBe(component.resettingTwoFactorId());
    } finally {
      answer(false);
      await Promise.all([pending, duplicate]);
    }
    expect(component.resettingTwoFactorId()).toBeFalsy();
  });

  it('locks batch disable before confirmation and unlocks after cancellation', async () => {
    let answer!: (value: boolean) => void;
    const confirm = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const pending = component.batchSetActive(false);
    const duplicate = component.batchSetActive(false);
    fixture.detectChanges();
    try {
      expect(confirm).toHaveBeenCalledOnce();
      expect(component.batchBusy()).toBeTruthy();
      expect(component.batchBusy()).toBe(component.batchBusy());
    } finally {
      answer(false);
      await Promise.all([pending, duplicate]);
    }
    expect(component.batchBusy()).toBeFalsy();
  });

  it('locks batch unlock before confirmation and unlocks after cancellation', async () => {
    let answer!: (value: boolean) => void;
    const confirm = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const pending = component.batchUnlock();
    const duplicate = component.batchUnlock();
    fixture.detectChanges();
    try {
      expect(confirm).toHaveBeenCalledOnce();
      expect(component.batchBusy()).toBeTruthy();
      expect(component.batchBusy()).toBe(component.batchBusy());
    } finally {
      answer(false);
      await Promise.all([pending, duplicate]);
    }
    expect(component.batchBusy()).toBeFalsy();
  });
});
