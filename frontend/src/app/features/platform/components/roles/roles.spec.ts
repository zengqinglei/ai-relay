import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
// prettier-ignore
import {
  signal,
} from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { Router, provideRouter } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { toast } from '@spartan-ng/brain/sonner';
import { PaginationState, SortingState } from '@tanstack/angular-table';
import { of, Subject, throwError } from 'rxjs';

import {
  confirmWithCode,
  reauthenticateClosed,
  reauthenticateForm,
  reauthenticationAuthStub,
  reauthenticationRequired,
} from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { acceptConfirmAction } from '../../../../core/feedback/confirm-action.testing';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { pseudoLocalize } from '../../../../core/i18n/pseudo-locale.testing';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthService } from '../../../../core/services/auth-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { StartupService } from '../../../../core/services/startup-service';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { GetRolesInputDto, RoleOutputDto } from '../../dtos/role.dto';
import { RoleService } from '../../services/role-service';
import { Roles } from './roles';
import { RoleTable } from './widgets/role-table/role-table';

import type { MockedObject } from 'vitest';

/** 角色页面的查询闭环；与用户页各自实现，因此各写一份。 */
describe('Roles page query round trip', () => {
  let fixture: ComponentFixture<Roles>;
  let component: Roles;
  let router: Router;
  let service: Pick<MockedObject<RoleService>, 'getRoles' | 'deleteRole'>;

  function lastQuery(): GetRolesInputDto {
    const calls = vi.mocked(service.getRoles).mock.calls;
    const query = calls.at(-1)?.[0];
    if (!query) {
      throw new Error('The list request was never sent');
    }

    return query;
  }

  /** 真实的子表实例：事件必须从它的 output 发出，才能覆盖模板里的绑定名。 */
  function table(): RoleTable {
    return fixture.debugElement.query(By.directive(RoleTable)).componentInstance as RoleTable;
  }

  beforeEach(async () => {
    service = {
      getRoles: vi.fn().mockName('RoleService.getRoles'),
      deleteRole: vi.fn().mockReturnValue(of(undefined)),
    };
    service.getRoles.mockReturnValue(of({ items: [], totalCount: 0 }) as never);

    await TestBed.configureTestingModule({
      imports: [Roles],
      providers: [
        provideRouter([{ path: 'platform/roles', children: [] }]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en']),
        { provide: RoleService, useValue: service },
        { provide: StartupService, useValue: { status: signal('success' as const) } },
      ],
    }).compileComponents();

    router = TestBed.inject(Router);
    await router.navigate(['/platform/roles']);

    TestBed.inject(AuthorizationService).setPermissions({
      permissions: [PERMISSIONS.roles.default],
      isSuperAdmin: false,
      versionToken: 'r1',
    });

    // 先建好设置上下文（连带语言服务），与应用启动一致；否则子表格首次渲染时才注入它，
    // 激活语言会让外层 *transloco 在视图未建完时重建。
    TestBed.inject(AccountPreferencesService);
    fixture = TestBed.createComponent(Roles);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('fits pseudo-localized actions to the container as labels change and keeps refresh focused', async () => {
    const host = fixture.nativeElement as HTMLElement;
    const toolbar = host.querySelector<HTMLElement>('[appToolbarFit]')!;
    const refresh = toolbar.querySelector<HTMLButtonElement>('button[data-toolbar-action]')!;
    const fit = () => toolbar.dataset['toolbarFit'];
    const translated = pseudoLocalize('Refresh');
    TestBed.inject(TranslocoService).setTranslation(
      {
        common: { refresh: translated, resetFilters: pseudoLocalize('Reset') },
      },
      'en',
    );
    toolbar.style.width = '720px';
    await expect.poll(() => refresh.ariaLabel).toBe(translated);
    await expect.poll(fit).toBe('expanded');
    TestBed.inject(TranslocoService).setTranslation(
      { common: { refresh: pseudoLocalize('Refresh the list of administrator roles') } },
      'en',
    );
    await expect.poll(fit).toBe('collapsed');
    const centered = (selector: string) => {
      const inner = refresh.querySelector(selector)!.getBoundingClientRect();
      const outer = refresh.getBoundingClientRect();
      expect(Math.abs(inner.left + inner.width / 2 - outer.left - outer.width / 2)).toBeLessThan(1);
    };
    centered('ng-icon');
    service.getRoles.mockReturnValueOnce(new Subject() as never);
    refresh.focus();
    refresh.click();
    await fixture.whenStable();
    expect(document.activeElement).toBe(refresh);
    centered('hlm-spinner');
    toolbar.style.width = '1400px';
    await expect.poll(fit).toBe('expanded');
    expect(toolbar.querySelector('button[data-toolbar-action]')).toBe(refresh);
    expect(refresh.offsetWidth).toBeGreaterThan(refresh.offsetHeight);
  });

  it('offers role creation only to a user with the create permission', async () => {
    await fixture.whenStable();
    expect(service.getRoles).toHaveBeenCalled();
    const host = fixture.nativeElement as HTMLElement;
    const createButton = () => host.querySelector('button:has(ng-icon[name="lucidePlus"])');
    expect(createButton()).toBeNull();

    TestBed.inject(AuthorizationService).setPermissions({
      permissions: [PERMISSIONS.roles.default, PERMISSIONS.roles.create],
      isSuperAdmin: false,
      versionToken: 'r2',
    });
    await fixture.whenStable();
    expect(createButton()).not.toBeNull();
  });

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

    table().sortingChange.emit([{ id: 'displayName', desc: true }] as SortingState);
    await fixture.whenStable();

    // 停在第 3 页换排序，看到的是另一批数据的第 3 页，等于结果错乱。
    expect(router.url).toContain('page=1');
    expect(lastQuery().offset).toBe(0);
    expect(lastQuery().sorting).toBeTruthy();
  });

  it('goes back to the last page when the current one runs out of rows', async () => {
    vi.mocked(service.getRoles).mockImplementation(((query: { offset?: number }) =>
      of({ items: [], totalCount: query.offset ? 20 : 0 })) as never);
    await router.navigate(['/platform/roles'], { queryParams: { page: 2, pageSize: 20 } });
    await fixture.whenStable();

    expect(router.parseUrl(router.url).queryParams['page']).toBe('1');
    expect(lastQuery().offset).toBe(0);
  });

  it('restores component state from the URL on reload and back/forward navigation', async () => {
    await router.navigate(['/platform/roles'], {
      queryParams: { page: 2, pageSize: 50, keyword: 'admin' },
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.pagination()).toEqual(expect.objectContaining({ pageIndex: 1, pageSize: 50 }));
    expect(lastQuery().keyword).toBe('admin');
  });

  it('keeps loading on while a superseded request is cancelled and the new one is in flight', async () => {
    const first = new Subject<{ items: RoleOutputDto[]; totalCount: number }>();
    const second = new Subject<{ items: RoleOutputDto[]; totalCount: number }>();
    service.getRoles.mockReturnValueOnce(first as never).mockReturnValueOnce(second as never);

    table().paginationChange.emit({ pageIndex: 1, pageSize: 20 } as PaginationState);
    await fixture.whenStable();
    expect(component.loading()).toBe(true);

    // 第一页还没返回就翻到下一页：旧请求被取消，它的 finalize 不能把新请求的加载状态关掉。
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
    name: 'auditor',
    displayName: 'Auditor',
    isDefault: false,
    isStatic: false,
    sort: 1,
    userCount: 0,
    permissionCount: 0,
    creationTime: '2026-01-01T00:00:00Z',
  };

  /** 以首次请求失败重建页面：此时没有任何旧行可保留。 */
  async function openWithFailedFirstLoad(): Promise<void> {
    fixture.destroy();
    service.getRoles.mockReturnValue(throwError(() => new Error('boom')) as never);
    fixture = TestBed.createComponent(Roles);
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
    expect(component.roles()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();

    const requests = service.getRoles.mock.calls.length;
    service.getRoles.mockReturnValue(of({ items: [loadedRow], totalCount: 1 }) as never);
    table().retry.emit();
    await fixture.whenStable();

    expect(service.getRoles).toHaveBeenCalledTimes(requests + 1);
    expect(component.loadError()).toBeNull();
    expect(component.roles()).toHaveLength(1);
  });

  it('clears the rows and offers a retry when a refresh fails', async () => {
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    service.getRoles.mockReturnValue(of({ items: [loadedRow], totalCount: 1 }) as never);
    component.reload();
    await fixture.whenStable();

    service.getRoles.mockReturnValue(throwError(() => new Error('boom')) as never);
    component.reload();
    await fixture.whenStable();

    expect(component.roles()).toEqual([]);
    expect(component.loadError()).not.toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });
  it('locks delete before confirmation and unlocks after cancellation', async () => {
    let answer!: (value: boolean) => void;
    const confirm = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const pending = component.onDelete(loadedRow);
    const duplicate = component.onDelete(loadedRow);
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

  it('leaves failed deletion feedback to the confirmation and keeps the list', async () => {
    service.deleteRole.mockReturnValue(throwError(() => new Error('Conflict')));
    vi.spyOn(TestBed.inject(ConfirmService), 'open').mockImplementation(acceptConfirmAction);
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const before = service.getRoles.mock.calls.length;
    await component.onDelete(loadedRow);
    expect(service.deleteRole).toHaveBeenCalledOnce();
    expect(service.getRoles).toHaveBeenCalledTimes(before);
    expect(notify).not.toHaveBeenCalled();
  });

  // 删除角色属于管理他人：会话不满足时确认身份，验证后原样重发同一个删除
  it('verifies the administrator and replays the role deletion', async () => {
    const auth = TestBed.inject(AuthService);
    Object.assign(auth, reauthenticationAuthStub());
    service.deleteRole
      .mockReturnValueOnce(throwError(() => reauthenticationRequired()))
      .mockReturnValueOnce(of(undefined));
    vi.spyOn(TestBed.inject(ConfirmService), 'open').mockImplementation(acceptConfirmAction);

    const pending = component.onDelete(loadedRow);
    await expect.poll(() => reauthenticateForm()).not.toBeNull();
    await confirmWithCode(fixture, '123456');
    await pending;

    expect(auth.completeStepUp).toHaveBeenCalledExactlyOnceWith({ code: '123456' });
    expect(service.deleteRole).toHaveBeenCalledTimes(2);
    expect(service.deleteRole).toHaveBeenLastCalledWith(loadedRow.id);
    expect(await reauthenticateClosed(fixture)).toBe(true);
  });

  it('closes the confirmation on component destruction without a success toast', async () => {
    const response = new Subject<void>();
    service.deleteRole.mockReturnValue(response);
    const notify = vi.spyOn(toast, 'success').mockImplementation(() => '');
    const pending = component.onDelete(loadedRow);
    await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')[1].click();
    await vi.waitFor(() => expect(service.deleteRole).toHaveBeenCalledOnce());
    expect(response.observed).toBe(true);
    fixture.destroy();
    await pending;
    expect(response.observed).toBe(false);
    expect(component.deletingId()).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  // 页面骨架（各列表页同一写法，这里以角色页为代表）：滚动列的直接子项不收缩。
  // 带 overflow-hidden 的子项（如直接放进来的表格外框）否则会被压到剩余高度，内容被裁且滚不到
  it('never squeezes a clipping child of the scroll column', () => {
    const host = fixture.nativeElement as HTMLElement;
    host.style.display = 'block';
    host.style.height = '400px';
    const column = host.querySelector<HTMLElement>('.overflow-y-auto')!;
    const frame = document.createElement('div');
    frame.style.overflow = 'hidden';
    const content = document.createElement('div');
    content.style.height = '1200px';
    frame.append(content);
    column.append(frame);

    expect(frame.getBoundingClientRect().height).toBe(1200);
    expect(column.scrollHeight).toBeGreaterThan(column.clientHeight);
  });
});
