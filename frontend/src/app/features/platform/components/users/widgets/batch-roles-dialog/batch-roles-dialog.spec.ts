import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';

import { ConfirmService } from '../../../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import {
  renderSubmission,
  rejectedField,
} from '../../../../../../core/validation/form-submission.testing';
import { BatchRolesDialog } from './batch-roles-dialog';

/** 批量角色的业务前提与异步边界，零选择有可见说明、选项失败有重试。 */
describe('BatchRolesDialog', () => {
  let fixture: ComponentFixture<BatchRolesDialog>;
  const save = vi.fn(() => of(undefined));
  const confirm = { open: vi.fn().mockResolvedValue(false) };

  beforeEach(async () => {
    save.mockClear();
    confirm.open.mockClear();
    TestBed.configureTestingModule({
      imports: [BatchRolesDialog],
      // prettier-ignore
      providers: [
        { provide: ConfirmService, useValue: confirm },
        ...provideTranslocoTesting(['en']),
      ],
    });
    fixture = TestBed.createComponent(BatchRolesDialog);
    fixture.componentRef.setInput('saveAction', save);
    fixture.componentRef.setInput('availableRoles', [
      { id: 'role-1', name: 'editor', displayName: 'Editor' },
    ]);
    fixture.componentRef.setInput('userCount', 2);
    fixture.componentInstance.open.set(true);
    await fixture.whenStable();
  });

  afterEach(() => fixture.destroy());

  // 高度在打开时确定：加载中只有行骨架，不叠加空态、选择提示与裸 spinner；加载完成（含为空）弹窗高度不变
  it('keeps the dialog height from loading to an empty or filled role list', async () => {
    const roles = [{ id: 'role-1', name: 'editor', displayName: 'Editor' }];
    fixture.componentRef.setInput('availableRoles', []);
    fixture.componentRef.setInput('rolesLoading', true);
    await fixture.whenStable();
    const content = document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!;
    const shown = () =>
      ['app-list-loading', 'app-list-empty', 'p[role="status"]', 'fieldset'].map(
        (selector) => !!content.querySelector(selector),
      );
    expect(shown()).toEqual([true, false, false, false]);
    expect(content.querySelector('[data-dialog-body] hlm-spinner')).toBeNull();
    const height = content.offsetHeight;

    fixture.componentRef.setInput('rolesLoading', false);
    await fixture.whenStable();
    expect(shown()).toEqual([false, true, false, false]);
    expect(content.offsetHeight).toBe(height);

    fixture.componentRef.setInput('availableRoles', roles);
    await fixture.whenStable();
    expect(shown()).toEqual([false, false, true, true]);
    expect(content.offsetHeight).toBe(height);
  });

  // 外层弹窗定高会掩盖差异，直接量占位区：骨架、暂无与失败（原因折两行）同高，失败也不出正文滚动
  it('keeps the placeholder height across loading, empty and failure', async () => {
    fixture.componentRef.setInput('availableRoles', []);
    const placeholder = () =>
      document.querySelector<HTMLElement>('[data-testid="roles-placeholder"]')!;
    const body = () => document.querySelector<HTMLElement>('[data-dialog-body]')!;
    const heights: number[] = [];
    for (const [loading, error] of [
      [true, null],
      [false, null],
      [false, 'The role options could not be loaded because the identity service timed out.'],
    ] as const) {
      fixture.componentRef.setInput('rolesLoading', loading);
      fixture.componentRef.setInput('rolesError', error);
      await fixture.whenStable();
      heights.push(placeholder().getBoundingClientRect().height);
      expect(body().scrollHeight).toBeLessThanOrEqual(body().clientHeight);
    }
    expect(heights).toEqual([240, 240, 240]);
    const empty = placeholder().querySelector('app-list-empty')!;
    expect(empty.scrollHeight).toBeLessThanOrEqual(empty.clientHeight);
  });

  it('review R1 explains the zero-selection prerequisite and does not save', async () => {
    const button = document.querySelector<HTMLButtonElement>(
      'hlm-dialog-footer button[type="submit"]',
    )!;
    expect(button.disabled).toBe(true);
    expect(document.querySelector('[role="status"]')?.textContent?.trim()).toBeTruthy();
    await fixture.componentInstance.onSave();
    expect(save).not.toHaveBeenCalled();
  });

  it('announces field errors only with the visible submitted error and clears on reset', async () => {
    const fieldset = document.querySelector<HTMLElement>('fieldset')!;
    const state = () =>
      ['aria-invalid', 'aria-describedby', 'tabindex'].map((name) => fieldset.getAttribute(name));
    expect(state()).toEqual([null, null, null]);
    fixture.componentInstance.toggle('role-1');
    fixture.componentRef.setInput('saveAction', () => throwError(() => rejectedField('roleIds')));
    await renderSubmission(fixture, () => fixture.componentInstance.onSave());
    expect(state()).toEqual(['true', 'batch-role-errors', '0']);
    expect(document.activeElement).toBe(fieldset);
    expect(document.getElementById('batch-role-errors')?.textContent).toContain(
      'Server rejected this field',
    );
    fixture.componentInstance.toggle('role-1');
    await fixture.whenStable();
    expect(state()).toEqual([null, null, null]);
    fixture.componentInstance.selectionForm().reset();
    await fixture.whenStable();
    expect(state()).toEqual([null, null, null]);
  });

  it('moves the focus from the title to the first role once the roles arrive', async () => {
    fixture.componentInstance.open.set(false);
    fixture.componentRef.setInput('rolesLoading', true);
    await fixture.whenStable();
    fixture.componentInstance.open.set(true);
    await fixture.whenStable();
    await expect
      .poll(() => document.activeElement)
      .toBe(document.querySelector('[data-slot="dialog-title"]'));

    fixture.componentRef.setInput('rolesLoading', false);
    await fixture.whenStable();
    await expect.poll(() => document.activeElement?.id).toBe('batch-role-role-1');
  });

  // 上限与后端入参一致。提交与复选框都不禁用：超限当场说明，减到上限以内即可提交
  it('explains an over-limit selection in place and blocks it on submit', async () => {
    const roles = Array.from({ length: 21 }, (_, index) => ({
      id: `role-${index}`,
      name: `role${index}`,
      displayName: `Role ${index}`,
    }));
    fixture.componentRef.setInput('availableRoles', roles);
    await fixture.whenStable();
    const submit = document.querySelector<HTMLButtonElement>(
      'hlm-dialog-footer button[type="submit"]',
    )!;
    const error = () => document.getElementById('batch-role-errors');
    const check = async (id: string) => {
      document.getElementById(`batch-role-${id}`)!.click();
      await fixture.whenStable();
    };

    for (const role of roles.slice(0, 20)) await check(role.id);
    expect(fixture.componentInstance.selectedIds()).toHaveLength(20);
    expect(error()).toBeNull();

    await check('role-20');
    // 列表比正文长，说明固定在滚动区外，勾到哪里都看得见
    expect(error()!.textContent?.trim()).toBeTruthy();
    const { top, bottom } = error()!.getBoundingClientRect();
    expect(top).toBeGreaterThanOrEqual(
      document.querySelector('[data-dialog-body]')!.getBoundingClientRect().bottom,
    );
    expect(bottom).toBeLessThanOrEqual(submit.getBoundingClientRect().top);
    const boxes = [...document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')];
    expect(boxes.some((box) => box.disabled)).toBe(false);
    expect(submit.disabled).toBe(false);

    submit.click();
    await fixture.whenStable();
    const fieldset = document.querySelector('fieldset')!;
    await expect.poll(() => document.activeElement).toBe(fieldset);
    expect(fieldset.getAttribute('aria-describedby')).toBe('batch-role-errors');
    expect(save).not.toHaveBeenCalled();

    await check('role-20');
    expect(error()).toBeNull();
    submit.click();
    await fixture.whenStable();
    expect(save).toHaveBeenCalledOnce();
  });

  it('review R1 shows option failure with a retry action and blocks submission', async () => {
    const reload = vi.fn();
    fixture.componentInstance.reloadRoles.subscribe(reload);
    fixture.componentRef.setInput('rolesError', 'Role options failed');
    await fixture.whenStable();
    const retry = document.querySelector<HTMLButtonElement>('[data-testid="list-retry"]')!;
    // 在表单里：重试不能顺带提交
    expect(retry.type).toBe('button');
    retry.click();
    expect(reload).toHaveBeenCalledOnce();
    expect(document.querySelector('app-list-empty [role="alert"]')?.textContent).toContain(
      'Role options failed',
    );
    fixture.componentInstance.toggle('role-1');
    await fixture.componentInstance.onSave();
    expect(save).not.toHaveBeenCalled();
  });

  it('review R1 owns the selected data through one pending request and confirms discarding it', async () => {
    const pending = new Subject<unknown>();
    fixture.componentRef.setInput(
      'saveAction',
      vi.fn(() => pending),
    );
    fixture.componentInstance.toggle('role-1');
    await fixture.whenStable();
    const submitted = fixture.componentInstance.onSave();
    expect(fixture.componentInstance.selectionForm().submitting()).toBe(true);
    pending.next(undefined);
    pending.complete();
    await submitted;
    await fixture.whenStable();
    document.querySelector<HTMLButtonElement>('app-dialog-close button')!.click();
    await fixture.whenStable();
    expect(confirm.open).toHaveBeenCalledOnce();
    expect(fixture.componentInstance.open()).toBe(true);
  });
});
