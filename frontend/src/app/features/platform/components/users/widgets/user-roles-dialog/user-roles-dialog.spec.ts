import { HttpErrorResponse } from '@angular/common/http';
import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { toast } from '@spartan-ng/brain/sonner';
import { Observable, of, Subject, throwError } from 'rxjs';

import { ApplicationHttpError } from '../../../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import { renderSubmission } from '../../../../../../core/validation/form-submission.testing';
import {
  expectTouchTarget,
  setCoarsePointer,
  tapAt,
} from '../../../../../../shared/utils/coarse-pointer.testing';
import { RoleBriefDto } from '../../../../dtos/role.dto';
import {
  UpdateUserRolesInputDto,
  UserManagementOutputDto,
} from '../../../../dtos/user-management.dto';
import { UserManagementService } from '../../../../services/user-management-service';
import { UserRolesDialog } from './user-roles-dialog';

import type { Mock } from 'vitest';

/**
 * 用户角色分配：本对话框自己发 `PUT /users/{id}/roles`，提交的是整组角色 Id（替换语义）。
 *
 * 提交集合算错的后果是静默改权：漏一个就收回了一个角色，多一个就多授了一组权限。
 */
@Component({
  imports: [UserRolesDialog],
  template: `
    <app-user-roles-dialog
      [(open)]="open"
      [user]="user()"
      [availableRoles]="availableRoles()"
      [rolesLoading]="rolesLoading()"
      [rolesError]="rolesError()"
      (saved)="savedCount = savedCount + 1"
    />
  `,
})
class HostComponent {
  readonly open = signal(true);
  readonly user = signal<UserManagementOutputDto | null>(null);
  readonly roles: RoleBriefDto[] = [
    { id: 'role-admin', name: 'admin', displayName: 'Administrator' },
    { id: 'role-auditor', name: 'auditor', displayName: 'Auditor' },
    { id: 'role-viewer', name: 'viewer', displayName: 'Viewer' },
  ];
  readonly availableRoles = signal(this.roles);
  readonly rolesLoading = signal(false);
  readonly rolesError = signal<string | null>(null);
  savedCount = 0;
}

describe('UserRolesDialog', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let replaceUserRoles: Mock<(id: string, data: UpdateUserRolesInputDto) => Observable<unknown>>;

  const alice: UserManagementOutputDto = {
    id: 'user-1',
    username: 'alice',
    email: 'alice@example.test',
    isActive: true,
    isEmailVerified: true,
    isSuperAdmin: false,
    roles: [{ id: 'role-auditor', name: 'auditor', displayName: 'Auditor' }],
    creationTime: '2026-08-14T00:00:00Z',
  };

  /** 对话框渲染在 document 上的浮层里。 */
  function saveButton(): HTMLButtonElement {
    return document.querySelector<HTMLButtonElement>('hlm-dialog-footer button:last-of-type')!;
  }

  function submittedRoleIds(call = -1): string[] {
    return [...replaceUserRoles.mock.calls.at(call)![1].roleIds].sort();
  }

  async function toggle(roleId: string): Promise<void> {
    document.querySelector<HTMLButtonElement>(`#role-${roleId}`)!.click();
    await fixture.whenStable();
  }

  beforeEach(async () => {
    replaceUserRoles = vi.fn().mockName('UserManagementService.replaceUserRoles');
    replaceUserRoles.mockReturnValue(of([]));
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    vi.spyOn(toast, 'error').mockImplementation(() => '');

    TestBed.configureTestingModule({
      imports: [HostComponent],
      // prettier-ignore
      providers: [
        provideZonelessChangeDetection(),
        ...provideTranslocoTesting(['en']),
        { provide: UserManagementService, useValue: { replaceUserRoles } },
      ],
    });

    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    host.user.set(alice);
    await fixture.whenStable();
  });

  afterEach(() => fixture.destroy());

  it('labels every role checkbox with the role name', async () => {
    for (const role of host.roles) {
      const label = document.querySelector(`label[for="role-${role.id}"]`);
      expect(label?.textContent).toContain(role.displayName);
      expect(document.getElementById(`role-${role.id}`)).not.toBeNull();
    }
  });

  // 整行是 label：点在行尾的空白处也勾选，再点一次取消（不会因 label 转发而勾两次）
  it('toggles a role from anywhere on its row', async () => {
    const dialog = fixture.debugElement.query(By.directive(UserRolesDialog))
      .componentInstance as UserRolesDialog;
    const row = document.querySelector<HTMLElement>('label[for="role-role-viewer"]')!;
    expect(dialog.isSelected('role-viewer')).toBe(false);

    await tapAt(row, row.getBoundingClientRect().width / 2 - 8, 0);
    await fixture.whenStable();
    expect(dialog.isSelected('role-viewer')).toBe(true);

    await tapAt(document.getElementById('role-role-viewer')!, 0, 0);
    await fixture.whenStable();
    expect(dialog.isSelected('role-viewer')).toBe(false);
  });

  // 代码名用来区分相近的角色：与显示名只差大小写时不重复
  it('shows the role code only when it differs from the display name', async () => {
    host.availableRoles.set([
      { id: 'role-admin', name: 'Admin', displayName: 'Administrator' },
      { id: 'role-member', name: 'Member', displayName: 'Member' },
      { id: 'role-ops', name: 'ops', displayName: 'OPS' },
    ]);
    await fixture.whenStable();
    const textOf = (id: string) =>
      [...document.querySelectorAll(`label[for="role-${id}"] span span`)].map((span) =>
        span.textContent?.trim(),
      );

    expect(textOf('role-admin')).toEqual(['Administrator', 'Admin']);
    expect(textOf('role-member')).toEqual(['Member']);
    expect(textOf('role-ops')).toEqual(['OPS']);
  });

  // 列表滚动区左侧没有内边距：触屏下行首要留出 14px，复选框命中区的左沿才不被裁掉
  it('keeps the left edge of each role checkbox tappable on coarse pointers', async () => {
    await setCoarsePointer(true);
    onTestFinished(() => setCoarsePointer(false));
    await fixture.whenStable();
    const dialog = fixture.debugElement.query(By.directive(UserRolesDialog))
      .componentInstance as UserRolesDialog;

    for (const role of host.roles) {
      expectTouchTarget(document.getElementById(`role-${role.id}`)!);
    }

    await tapAt(document.getElementById('role-role-admin')!, -20, 0);
    await fixture.whenStable();
    expect(dialog.isSelected('role-admin')).toBe(true);
  });

  // 定高取能放下各状态的最小档（h-120：英文说明折两行时，失败态的 Empty 加重试放不进 h-96）：加载、失败、空态都不出现正文滚动；
  // 三态共用的占位区本身也等高（外层弹窗定高会掩盖差异，所以直接量占位区）
  it('fits the loading, failed and empty states in the fixed height without scrolling', async () => {
    const body = () =>
      document.querySelector<HTMLElement>('[data-slot="dialog-content"] [data-dialog-body]')!;
    const heights: number[] = [];
    const fits = () => {
      expect(body().scrollHeight).toBeLessThanOrEqual(body().clientHeight);
      heights.push(
        body().querySelector('[data-testid="roles-placeholder"]')!.getBoundingClientRect().height,
      );
    };

    host.availableRoles.set([]);
    host.rolesLoading.set(true);
    await fixture.whenStable();
    expect(body().querySelector('app-list-loading')).not.toBeNull();
    fits();

    host.rolesLoading.set(false);
    host.rolesError.set('Role options failed');
    await fixture.whenStable();
    expect(body().querySelector('[data-testid="list-retry"]')).not.toBeNull();
    fits();

    host.rolesError.set(null);
    await fixture.whenStable();
    expect(body().querySelector('app-list-empty')).not.toBeNull();
    fits();
    expect(heights).toEqual([240, 240, 240]);
  });

  // 高度在打开时确定：加载中只有行骨架（不叠加空态、不放裸 spinner），加载完成（含为空）弹窗高度不变
  it('keeps the dialog height from loading to an empty or filled role list', async () => {
    host.availableRoles.set([]);
    host.rolesLoading.set(true);
    await fixture.whenStable();
    const content = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;
    const empty = () => content.querySelector('app-list-empty');
    const loading = () => content.querySelector('app-list-loading');
    expect([loading(), empty()].map(Boolean)).toEqual([true, false]);
    expect(content.querySelector('[data-dialog-body] hlm-spinner')).toBeNull();
    const height = content.offsetHeight;

    host.rolesLoading.set(false);
    await fixture.whenStable();
    expect([loading(), empty()].map(Boolean)).toEqual([false, true]);
    expect(content.offsetHeight).toBe(height);

    host.availableRoles.set(host.roles);
    await fixture.whenStable();
    expect([loading(), empty()].map(Boolean)).toEqual([false, false]);
    expect(content.offsetHeight).toBe(height);
  });

  // 加载中焦点在标题，角色到达后接到首个复选框；打开时角色已就绪则直接落在复选框
  it('moves the focus from the title to the first role once the roles arrive', async () => {
    host.open.set(false);
    host.rolesLoading.set(true);
    await fixture.whenStable();
    host.open.set(true);
    await fixture.whenStable();
    await expect
      .poll(() => document.activeElement)
      .toBe(document.querySelector('[data-slot="dialog-title"]'));

    host.rolesLoading.set(false);
    await fixture.whenStable();
    await expect.poll(() => document.activeElement?.id).toBe('role-role-admin');
  });

  it('focuses the first role when the roles are ready on opening', async () => {
    await expect.poll(() => document.activeElement?.id).toBe('role-role-admin');
  });

  it('starts from the roles the user already has', async () => {
    const dialog = fixture.debugElement.query(By.directive(UserRolesDialog))
      .componentInstance as UserRolesDialog;

    expect(dialog.isSelected('role-auditor')).toBe(true);
    expect(dialog.isSelected('role-admin')).toBe(false);
  });

  // 替换语义：提交的是勾选后的完整集合，未改动的既有角色也要在里面
  it('submits the complete selection, keeping untouched roles and dropping unchecked ones', async () => {
    await toggle('role-admin');
    await toggle('role-viewer');
    await toggle('role-viewer');

    saveButton().click();
    await fixture.whenStable();

    expect(replaceUserRoles).toHaveBeenCalledOnce();
    expect(replaceUserRoles.mock.calls[0][0]).toBe('user-1');
    expect(submittedRoleIds()).toEqual(['role-admin', 'role-auditor']);
    expect(toast.success).toHaveBeenCalledOnce();
    expect(host.savedCount).toBe(1);
  });

  it('submits an empty list when every role is removed', async () => {
    await toggle('role-auditor');

    saveButton().click();
    await fixture.whenStable();

    expect(submittedRoleIds()).toEqual([]);
  });

  it('blocks a second submit while the request is in flight', async () => {
    const response = new Subject<RoleBriefDto[]>();
    replaceUserRoles.mockReturnValue(response);

    saveButton().click();
    await fixture.whenStable();
    expect(saveButton().disabled).toBe(true);
    saveButton().click();
    await fixture.whenStable();

    expect(replaceUserRoles).toHaveBeenCalledOnce();

    response.next([]);
    response.complete();
    await fixture.whenStable();
    await expect.poll(() => saveButton().disabled).toBe(false);
  });

  it('shows the server reason, keeps the selection and allows retrying when saving fails', async () => {
    const rejected = ApplicationHttpError.from(
      new HttpErrorResponse({
        status: 400,
        error: { errors: [{ field: 'roleIds', detail: 'Role does not exist.', code: 'X:Y' }] },
      }),
    );
    replaceUserRoles.mockReturnValue(throwError(() => rejected));
    await toggle('role-admin');

    saveButton().click();
    await fixture.whenStable();

    const title = (fixture.debugElement.children[0].componentInstance as UserRolesDialog)[
      'transloco'
    ].translate('common.requestError');
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(title, {
      description: 'Role does not exist.',
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(host.savedCount).toBe(0);
    await expect.poll(() => saveButton().disabled).toBe(false);

    replaceUserRoles.mockReturnValue(of([]));
    saveButton().click();
    await fixture.whenStable();
    expect(submittedRoleIds()).toEqual(['role-admin', 'role-auditor']);
  });

  // 对话框不销毁：上一个用户的勾选留到下一个用户，提交即替换掉对方的角色
  it('reloads the selection from the next user when reopened', async () => {
    await toggle('role-admin');
    host.open.set(false);
    await fixture.whenStable();

    host.user.set({ ...alice, id: 'user-2', username: 'bob', roles: [] });
    host.open.set(true);
    await fixture.whenStable();

    saveButton().click();
    await fixture.whenStable();
    expect(replaceUserRoles.mock.calls[0][0]).toBe('user-2');
    expect(submittedRoleIds()).toEqual([]);
  });

  it('sends nothing without a user', async () => {
    host.user.set(null);
    await fixture.whenStable();

    saveButton().click();
    await fixture.whenStable();

    expect(replaceUserRoles).not.toHaveBeenCalled();
  });

  it('review R1 compares role selections with the initial set before confirming exit', async () => {
    const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'open').mockResolvedValue(false);
    const dialog = fixture.debugElement.children[0].componentInstance as UserRolesDialog;
    expect(dialog.selectionDirty()).toBe(false);
    await toggle('role-auditor');
    expect(dialog.selectionDirty()).toBe(true);
    await renderSubmission(fixture, () =>
      document.querySelector<HTMLButtonElement>('app-dialog-close button')!.click(),
    );
    expect(confirm).toHaveBeenCalledOnce();
    expect(host.open()).toBe(true);
    await toggle('role-auditor');
    expect(dialog.selectionDirty()).toBe(false);
  });
});
