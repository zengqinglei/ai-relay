import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { toast } from '@spartan-ng/brain/sonner';
import { throwError, Observable, Subject, of } from 'rxjs';

import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import {
  renderSubmission,
  rejectedField,
} from '../../../../../../core/validation/form-submission.testing';
import { PASSWORD_MIN_LENGTH } from '../../../../../../core/validation/password-rule';
import { RoleBriefDto } from '../../../../dtos/role.dto';
import {
  CreateUserInputDto,
  UpdateUserInputDto,
  UserManagementOutputDto,
} from '../../../../dtos/user-management.dto';
import { UserEditDialog } from './user-edit-dialog';

/**
 * 用户新建与编辑共用一个对话框，两种模式的字段集与提交载荷不同：
 * 新建带用户名、初始口令、启用状态与（有权时的）初始角色；编辑只改资料，
 * 用户名不可改，角色与启停各有独立入口和权限。父级提供请求和成功副作用，弹窗持有提交与字段错误。
 */
@Component({
  imports: [UserEditDialog],
  template: `
    <app-user-edit-dialog
      [(visible)]="visible"
      [loading]="loading()"
      [editing]="editing()"
      [loadError]="loadError()"
      (retry)="retried = retried + 1"
      [user]="user()"
      [availableRoles]="roles"
      [rolesLoading]="rolesLoading()"
      [rolesError]="rolesError()"
      (reloadRoles)="rolesReloaded = rolesReloaded + 1"
      [canAssignRoles]="canAssignRoles()"
      [saveAction]="saveAction"
    />
  `,
})
class HostComponent {
  readonly visible = signal(true);
  readonly editing = signal(false);
  readonly loadError = signal<string | null>(null);
  retried = 0;
  readonly loading = signal(false);
  readonly rolesLoading = signal(false);
  readonly rolesError = signal<string | null>(null);
  rolesReloaded = 0;
  readonly saving = signal(false);
  readonly user = signal<UserManagementOutputDto | null>(null);
  readonly canAssignRoles = signal(false);
  readonly roles: RoleBriefDto[] = [
    { id: 'role-admin', name: 'admin', displayName: 'Administrator' },
    { id: 'role-auditor', name: 'auditor', displayName: 'Auditor' },
  ];
  readonly saved: (CreateUserInputDto | UpdateUserInputDto)[] = [];
  request: Observable<unknown> = of(undefined);
  readonly saveAction = (dto: CreateUserInputDto | UpdateUserInputDto) => {
    this.saved.push(dto);
    return this.request;
  };
}

describe('UserEditDialog', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;

  const existing: UserManagementOutputDto = {
    id: 'user-1',
    username: 'alice',
    email: 'alice@example.test',
    displayName: 'Alice',
    isActive: true,
    isEmailVerified: true,
    isSuperAdmin: false,
    roles: [{ id: 'role-auditor', name: 'auditor', displayName: 'Auditor' }],
    creationTime: '2026-08-14T00:00:00Z',
  };

  type Field = 'username' | 'email' | 'displayName' | 'password';

  function dialog(): UserEditDialog {
    return fixture.debugElement.query(By.directive(UserEditDialog))
      .componentInstance as UserEditDialog;
  }

  /** 对话框渲染在 document 上的浮层里。 */
  function submitButton(): HTMLButtonElement {
    return document.querySelector<HTMLButtonElement>('hlm-dialog-footer button[type="submit"]')!;
  }

  function errorKinds(field: Field): string[] {
    return dialog()
      .userForm[field]()
      .errors()
      .map((error) => error.kind);
  }

  /** 显示出来的校验提示：未触碰的字段错误元素在，但处于 hidden。 */
  function shownErrorCount(): number {
    return Array.from(document.querySelectorAll<HTMLElement>('hlm-field-error')).filter(
      (element) => !element.hidden,
    ).length;
  }

  async function fill(values: Partial<Record<Field, string>>): Promise<void> {
    for (const [field, value] of Object.entries(values)) {
      dialog().userForm[field as Field]().value.set(value);
    }
    await fixture.whenStable();
  }

  async function fillValidCreate(): Promise<void> {
    await fill({
      username: 'bob_01',
      email: 'bob@example.test',
      displayName: '   ',
      password: ' Create!Passw0rd ',
    });
  }

  async function switchToEdit(): Promise<void> {
    host.user.set(existing);
    await fixture.whenStable();
  }

  beforeEach(async () => {
    vi.spyOn(toast, 'error').mockImplementation(() => '');

    TestBed.configureTestingModule({
      imports: [HostComponent],
      // prettier-ignore
      providers: [
        provideZonelessChangeDetection(),
        ...provideTranslocoTesting(['en']),
      ],
    });

    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => fixture.destroy());

  it('associates every field and switch label with its control', () => {
    for (const id of [
      'user-username',
      'user-email',
      'user-display-name',
      'user-password',
      'user-is-active',
      'user-email-verified',
    ]) {
      expect(document.querySelector(`label[for="${id}"]`)).not.toBeNull();
      expect(document.getElementById(id)).not.toBeNull();
    }
  });

  // 开关的说明与标签同属一个字段：说明随开关一起出现，读的是该开关自己的提示
  it('describes each switch inside its own field', () => {
    for (const [id, hint] of [
      ['user-is-active', 'users.editDialog.activeHint'],
      ['user-email-verified', 'users.editDialog.emailVerifiedHint'],
    ]) {
      const field = document.querySelector(`label[for="${id}"]`)!.closest('[hlmField]')!;
      const description = field.querySelector('[hlmFieldDescription]')?.textContent?.trim();
      // 测试不装词条，缺失的键原样渲染：正好能看出读的是哪一条
      expect(description).toBe(hint);
      expect(field.contains(document.getElementById(id))).toBe(true);
      // 读屏软件聚焦开关时要连同说明一起读：开关按钮的 aria-describedby 指向这条说明
      const describedBy = field.querySelector('[role="switch"]')?.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy!)?.textContent?.trim()).toBe(description);
    }
  });

  // 开关各占整行（宽屏两栏布局下也是）：开关与上方输入框的右缘对齐，说明不被半栏挤成两行
  it('lines each switch up with the right edge of the inputs above', () => {
    const inputsRight = document.getElementById('user-email')!.getBoundingClientRect().right;

    // prettier-ignore
    for (const id of [
      'user-is-active',
      'user-email-verified',
    ]) {
      const right = document.getElementById(id)!.getBoundingClientRect().right;
      expect(Math.abs(right - inputsRight)).toBeLessThanOrEqual(1);
    }
  });

  // 宽度固定为两栏布局的宽度，不随内容伸缩：新建与编辑两态、说明长短不同时对话框不忽宽忽窄
  it('keeps the dialog at its two-column width regardless of content', () => {
    expect(document.querySelector('hlm-dialog-content')!.getBoundingClientRect().width).toBe(672);
  });

  it('waits for save before showing errors and starts clean after reopening', async () => {
    const input =
      document.querySelector<HTMLInputElement>('#user-username') ??
      document.querySelector<HTMLInputElement>('[role="dialog"] input');
    expect(input).not.toBeNull();
    input!.focus();
    input!.blur();
    await fixture.whenStable();
    expect(shownErrorCount()).toBe(0);
    submitButton().click();
    await fixture.whenStable();
    expect(shownErrorCount()).toBeGreaterThan(0);
    dialog().userForm.username().value.set('valid_name');
    await fixture.whenStable();
    expect(input!.getAttribute('aria-invalid')).not.toBe('true');
    host.visible.set(false);
    await fixture.whenStable();
    host.visible.set(true);
    await fixture.whenStable();
    expect(shownErrorCount()).toBe(0);
  });

  it('does not submit an empty create form and reveals the errors on submit', async () => {
    expect(shownErrorCount()).toBe(0);

    submitButton().click();
    await fixture.whenStable();

    expect(host.saved).toEqual([]);
    expect(errorKinds('username')).toContain('required');
    expect(errorKinds('email')).toContain('required');
    expect(errorKinds('password')).toContain('required');
    expect(shownErrorCount()).toBeGreaterThan(0);
  });

  // 与服务端规则一致：长度 3~64、字母数字下划线，长度与字符集共用一条提示
  it.each(['ab', 'bob smith', 'bob-smith', '用户名', 'a'.repeat(65)])(
    'rejects %j as a username',
    async (username) => {
      await fillValidCreate();
      await fill({ username });

      expect(errorKinds('username')).toEqual(['usernamePattern']);
      submitButton().click();
      expect(host.saved).toEqual([]);
    },
  );

  // 与后端口径一致：首尾空白不是邮箱的一部分，校验与提交都使用规范化后的同一值。
  it('normalizes a pasted email before validating and submitting it', async () => {
    await fillValidCreate();
    await fill({ email: ' bob@example.test ' });

    submitButton().click();
    await fixture.whenStable();
    expect(errorKinds('email')).toEqual([]);
    expect(host.saved[0]).toMatchObject({ email: 'bob@example.test' });
  });

  it('rejects an invalid email and a short initial password', async () => {
    await fillValidCreate();
    await fill({ email: 'not-an-email', password: 'x'.repeat(PASSWORD_MIN_LENGTH - 1) });

    expect(errorKinds('email')).toEqual(['email']);
    expect(errorKinds('password')).toEqual(['minLength']);
    submitButton().click();
    expect(host.saved).toEqual([]);
  });

  // 口令原样提交（空白是口令的一部分），空白显示名不提交；无角色分配权限时即便模型里有角色也不提交
  it('sends the trimmed create payload with the password as typed and no roles without permission', async () => {
    await fillValidCreate();
    dialog().userForm.roleIds().value.set(['role-admin']);
    await fixture.whenStable();

    submitButton().click();

    expect(host.saved).toEqual([
      {
        username: 'bob_01',
        email: 'bob@example.test',
        displayName: undefined,
        avatar: undefined,
        password: ' Create!Passw0rd ',
        isActive: true,
        isEmailVerified: false,
        roleIds: [],
      },
    ]);
  });

  it('shows the role field and submits the picked roles only when roles may be assigned', async () => {
    expect(document.getElementById('user-roles')).toBeNull();

    host.canAssignRoles.set(true);
    await fixture.whenStable();
    expect(document.getElementById('user-roles')).not.toBeNull();

    await fillValidCreate();
    dialog().userForm.roleIds().value.set(['role-admin', 'role-auditor']);
    const active = document.getElementById('user-is-active')!;
    expect(active.getAttribute('aria-checked')).toBe('true');
    active.click();
    await fixture.whenStable();
    expect(active.getAttribute('aria-checked')).toBe('false');

    submitButton().click();

    expect(host.saved[0]).toEqual(
      expect.objectContaining({ roleIds: ['role-admin', 'role-auditor'], isActive: false }),
    );
  });

  it('refills from the user in edit mode, locks the username and hides create-only fields', async () => {
    host.canAssignRoles.set(true);
    await switchToEdit();

    expect(dialog().userForm.username().value()).toBe('alice');
    expect(dialog().userForm.username().disabled()).toBe(true);
    expect(dialog().userForm.email().value()).toBe('alice@example.test');
    // 编辑态的角色与启停各有独立入口和权限：这里再放一份就是第二个入口
    expect(document.getElementById('user-password')).toBeNull();
    expect(document.getElementById('user-roles')).toBeNull();
    expect(document.getElementById('user-is-active')).toBeNull();
    // 口令字段不渲染也不能参与校验，否则编辑永远保存不了
    expect(dialog().userForm().invalid()).toBe(false);
  });

  it('sends only the profile fields on edit', async () => {
    await switchToEdit();
    await fill({ email: 'alice@new.example.test', displayName: '  Alice Smith  ' });
    dialog().setEmailVerified(false);
    await fixture.whenStable();

    submitButton().click();

    expect(host.saved).toEqual([
      {
        email: 'alice@new.example.test',
        displayName: 'Alice Smith',
        avatar: undefined,
        isEmailVerified: false,
      },
    ]);
  });

  it('blocks a second submit while the save is in flight', async () => {
    await fillValidCreate();
    host.request = new Subject<unknown>();
    dialog().save();
    await fixture.whenStable();

    expect(submitButton().disabled).toBe(true);
    submitButton().click();
    expect(host.saved).toHaveLength(1);
  });

  it('shows the loading state instead of the form while the user loads', async () => {
    host.loading.set(true);
    await fixture.whenStable();

    expect(document.getElementById('user-username')).toBeNull();
    expect(document.querySelector('app-dialog-loading')).not.toBeNull();
  });

  // 对话框不销毁：上一次编辑的资料留到新建，会带着别人的邮箱建出一个新账号
  it('resets to a blank create form when reopened after editing', async () => {
    await switchToEdit();
    host.visible.set(false);
    await fixture.whenStable();

    host.user.set(null);
    host.visible.set(true);
    await fixture.whenStable();

    expect(dialog().userForm.username().value()).toBe('');
    expect(dialog().userForm.username().disabled()).toBe(false);
    expect(dialog().userForm.email().value()).toBe('');
    expect(dialog().userForm.roleIds().value()).toEqual([]);
  });

  it('rejects a non-image avatar with a message and keeps the current avatar', async () => {
    await switchToEdit();
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const files = new DataTransfer();
    files.items.add(new File(['plain'], 'notes.txt', { type: 'text/plain' }));
    picker.files = files.files;

    picker.dispatchEvent(new Event('change', { bubbles: true }));
    await fixture.whenStable();

    expect(toast.error).toHaveBeenCalledOnce();
    expect(dialog().avatarPreview()).toBe('');
    // 清空选择：同一个文件再选一次仍要触发 change
    expect(picker.value).toBe('');
  });
  // 角色候选首次加载：骨架占住选择框的位置，不在正文末尾放裸 spinner；失败在同一位置给原因和重试
  it('shows the role options loading and failure inside the role field', async () => {
    host.canAssignRoles.set(true);
    host.rolesLoading.set(true);
    await fixture.whenStable();
    const field = document.querySelector('label[for="user-roles"]')!.closest('[hlmField]')!;
    expect(field.querySelector('[data-testid="user-roles-loading"]')).not.toBeNull();
    expect(document.querySelector('[data-dialog-body] hlm-spinner')).toBeNull();

    host.rolesLoading.set(false);
    host.rolesError.set('Role options failed');
    await fixture.whenStable();
    expect(field.querySelector('[data-testid="user-roles-loading"]')).toBeNull();
    expect(field.querySelector('[role="alert"]')?.textContent).toContain('Role options failed');
    field.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    expect(host.rolesReloaded).toBe(1);
  });

  it('keeps edit intent after a detail failure and exposes retry instead of a create form', async () => {
    host.editing.set(true);
    host.loadError.set('Unable to load this user');
    await fixture.whenStable();
    expect(dialog().isEditMode()).toBe(true);
    expect(document.querySelector('hlm-dialog-content [role="alert"]')?.textContent).toContain(
      'Unable to load this user',
    );
    expect(document.getElementById('user-username')).toBeNull();
    (
      document.querySelector('hlm-dialog-content [role="alert"] button') as HTMLButtonElement
    ).click();
    expect(host.retried).toBe(1);
    dialog().save();
    expect(host.saved).toEqual([]);
  });

  it('keeps its loading height and moves title focus to the loaded input', async () => {
    host.visible.set(false);
    await fixture.whenStable();
    await expect.poll(() => document.querySelector('hlm-dialog-content')).toBeNull();
    host.loading.set(true);
    host.visible.set(true);
    await fixture.whenStable();
    const content = document.querySelector('hlm-dialog-content') as HTMLElement;
    const height = content.getBoundingClientRect().height;
    await expect.poll(() => document.activeElement).toBe(content.querySelector('[hlmDialogTitle]'));
    host.user.set(existing);
    host.loading.set(false);
    await fixture.whenStable();
    expect(Math.abs(content.getBoundingClientRect().height - height)).toBeLessThan(1);
    expect(document.activeElement?.tagName).toBe('INPUT');
    expect((document.activeElement as HTMLInputElement).disabled).toBe(false);
  });

  it('does not steal focus from a person who moved it during loading', async () => {
    host.visible.set(false);
    await fixture.whenStable();
    host.loading.set(true);
    host.visible.set(true);
    await fixture.whenStable();
    const close = document.querySelector('app-dialog-close button') as HTMLButtonElement;
    close.focus();
    host.user.set(existing);
    host.loading.set(false);
    await fixture.whenStable();
    expect(document.activeElement).toBe(close);
  });

  it('review R1 focuses user fields and submits normalized identity values', async () => {
    await renderSubmission(fixture, () => dialog().save());
    expect(document.activeElement?.id).toBe('user-username');
    dialog().userForm.username().value.set('  alice  ');
    dialog().userForm.email().value.set('  alice@example.com  ');
    dialog().userForm.displayName().value.set('  Alice  ');
    dialog().userForm.password().value.set(' Password123! strong ');
    host.request = throwError(() => rejectedField('Email'));
    await renderSubmission(fixture, () => dialog().save());
    expect(host.saved[0]).toMatchObject({
      username: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
    });
    expect(document.activeElement?.id).toBe('user-email');
  });
  it('review R1 ignores role option failure when editing hides the role field', async () => {
    host.user.set({
      id: 'existing',
      username: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice',
      isActive: true,
      isEmailVerified: true,
      isSuperAdmin: false,
      roles: [],
      creationTime: '2026-01-01',
    });
    host.rolesError.set('Role options failed');
    host.canAssignRoles.set(true);
    await fixture.whenStable();
    expect(dialog().showRoleField()).toBe(false);
    expect(
      document.querySelector<HTMLButtonElement>('hlm-dialog-footer button[type="submit"]')!
        .disabled,
    ).toBe(false);
    expect(document.body.textContent).not.toContain('Role options failed');
  });
});
