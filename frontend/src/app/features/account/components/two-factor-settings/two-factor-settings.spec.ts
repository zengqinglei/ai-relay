import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { toast } from '@spartan-ng/brain/sonner';
import { of, throwError } from 'rxjs';

import {
  confirmWithCode,
  reauthenticateCancelButton,
  reauthenticateClosed,
  reauthenticateForm,
  reauthenticationAuthStub,
  reauthenticationRequired,
  switchReauthenticationMethod,
} from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AuthService } from '../../../../core/services/auth-service';
import { TwoFactorStatusOutputDto } from '../../../../shared/dtos/account-security.dto';
import { AccountService } from '../../services/account-service';
import { TwoFactorSettings } from './two-factor-settings';

import type { MockedObject } from 'vitest';

describe('TwoFactorSettings', () => {
  let fixture: ComponentFixture<TwoFactorSettings>;
  // prettier-ignore
  let account: Pick<
    MockedObject<AccountService>,
    | 'getTwoFactorStatus'
    | 'beginTwoFactorSetup'
    | 'disableTwoFactor'
    | 'regenerateRecoveryCodes'
    | 'setPreferredTwoFactorMethod'
  >;
  let auth: ReturnType<typeof reauthenticationAuthStub>;
  let confirm: { open: ReturnType<typeof vi.fn> };
  const currentUser = signal<unknown>({ hasPassword: true, isTwoFactorEnabled: true });

  const ENABLED: TwoFactorStatusOutputDto = {
    enabled: true,
    passkeys: [],
    passkeysAvailable: true,
    recoveryCodesLeft: 8,
    requiredByPolicy: false,
  };

  async function render(status: TwoFactorStatusOutputDto): Promise<HTMLElement> {
    account.getTwoFactorStatus.mockReturnValue(of(status));
    fixture = TestBed.createComponent(TwoFactorSettings);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function click(host: HTMLElement, testId: string): void {
    host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
  }

  beforeEach(() => {
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    auth = reauthenticationAuthStub(['authenticator', 'recoveryCode']);
    confirm = { open: vi.fn().mockResolvedValue(true) };
    account = {
      getTwoFactorStatus: vi.fn().mockName('AccountService.getTwoFactorStatus'),
      beginTwoFactorSetup: vi.fn().mockName('AccountService.beginTwoFactorSetup'),
      disableTwoFactor: vi.fn().mockName('AccountService.disableTwoFactor'),
      regenerateRecoveryCodes: vi.fn().mockName('AccountService.regenerateRecoveryCodes'),
      setPreferredTwoFactorMethod: vi.fn().mockName('AccountService.setPreferredTwoFactorMethod'),
    };
    TestBed.configureTestingModule({
      imports: [TwoFactorSettings],
      providers: [
        { provide: AccountService, useValue: account },
        { provide: ConfirmService, useValue: confirm },
        {
          provide: AuthService,
          useValue: { ...auth, currentUser, loadUser: () => of(undefined) },
        },
        ...provideTranslocoTesting(['en']),
      ],
    });
  });

  it('clears the two-factor snapshot when refreshing fails and retries in place without a toast', async () => {
    const host = await render({
      enabled: false,
      passkeys: [],
      passkeysAvailable: true,
      recoveryCodesLeft: 0,
      requiredByPolicy: false,
    });
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    account.getTwoFactorStatus.mockReturnValue(throwError(() => new Error('offline')));
    fixture.componentInstance.reload();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="two-factor-turn-on"]')).toBeNull();
    expect(fixture.componentInstance['loadFailed']()).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  });

  // 恢复码只显示这一次：随后的状态重取失败不能把它清掉
  it('keeps freshly regenerated recovery codes on screen when the follow-up refresh fails', async () => {
    account.regenerateRecoveryCodes.mockReturnValue(of({ recoveryCodes: ['code-1', 'code-2'] }));
    const host = await render(ENABLED);
    account.getTwoFactorStatus.mockReturnValue(throwError(() => new Error('offline')));

    click(host, 'two-factor-regenerate');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance['loadFailed']()).toBe(true);
    expect(host.querySelector('app-recovery-codes')).not.toBeNull();
  });

  it('offers enable but not disable when not enabled', async () => {
    const host = await render({
      enabled: false,
      passkeys: [],
      passkeysAvailable: true,
      recoveryCodesLeft: 0,
      requiredByPolicy: false,
    });

    expect(host.querySelector('[data-testid="two-factor-turn-on"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="two-factor-turn-off"]')).toBeNull();
  });

  it('offers no disable entry when the organization requires two-factor', async () => {
    const host = await render({
      enabled: true,
      passkeys: [],
      passkeysAvailable: true,
      recoveryCodesLeft: 8,
      requiredByPolicy: true,
    });

    expect(host.querySelector('[data-testid="two-factor-on"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="two-factor-turn-off"]')).toBeNull();
    expect(host.querySelector('[data-testid="recovery-codes-left"]')).not.toBeNull();
  });

  // 还有通行密钥时身份验证器不是最后一个独立因子：组织要求两步验证也能停用
  it('offers disable under the requirement when a passkey remains', async () => {
    const host = await render({
      enabled: true,
      passkeys: [
        {
          id: 'passkey-1',
          name: 'Laptop',
          creationTime: '2026-10-01T00:00:00Z',
          isBackupEligible: true,
          isBackedUp: true,
        },
      ],
      passkeysAvailable: true,
      recoveryCodesLeft: 8,
      requiredByPolicy: true,
      defaultMethod: 'passkey',
    });

    expect(host.querySelector('[data-testid="two-factor-turn-off"]')).not.toBeNull();
    // 通行密钥与身份验证器都能用：可以把身份验证器设为默认
    expect(host.querySelector('[data-testid="two-factor-set-default"]')).not.toBeNull();
  });

  // 验证器丢了：换绑不经过"停用"，组织强制两步验证时同样可用；会话不满足近期多因素时在确认身份里用恢复码
  it('replaces a lost authenticator by verifying with a recovery code even when two-factor is required', async () => {
    account.beginTwoFactorSetup
      .mockReturnValueOnce(throwError(() => reauthenticationRequired()))
      .mockReturnValueOnce(
        of({
          setupId: 'setup-1',
          secret: 'JBSWY3DPEHPK3PXP',
          otpAuthUri: 'otpauth://totp/App:alice',
        }),
      );
    const host = await render({ ...ENABLED, requiredByPolicy: true });

    click(host, 'two-factor-replace');
    await fixture.whenStable();
    expect(reauthenticateForm()).not.toBeNull();
    await switchReauthenticationMethod(fixture, 'recoveryCode');
    const input = document.getElementById('reauthenticate-recovery-code') as HTMLInputElement;
    input.value = ' AAAA-BBBB ';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    reauthenticateForm()!
      .querySelector<HTMLButtonElement>('[data-testid="reauthenticate-submit"]')!
      .click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(auth.completeStepUp).toHaveBeenCalledExactlyOnceWith({ recoveryCode: 'AAAA-BBBB' });
    expect(account.beginTwoFactorSetup).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="two-factor-secret"]')).not.toBeNull();
  });

  // 恢复码不多：提醒里带"重新生成"，操作行里不再重复同名按钮；够用时只在操作行里
  it('warns when few recovery codes are left and offers regenerating only there', async () => {
    let host = await render({
      enabled: true,
      passkeys: [],
      passkeysAvailable: true,
      recoveryCodesLeft: 3,
      requiredByPolicy: false,
    });

    expect(host.querySelector('[data-testid="recovery-codes-low"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="recovery-codes-low-regenerate"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="two-factor-regenerate"]')).toBeNull();

    fixture.destroy();
    host = await render({
      enabled: true,
      passkeys: [],
      passkeysAvailable: true,
      recoveryCodesLeft: 4,
      requiredByPolicy: false,
    });

    expect(host.querySelector('[data-testid="recovery-codes-low"]')).toBeNull();
    expect(host.querySelector('[data-testid="two-factor-regenerate"]')).not.toBeNull();
  });

  // 两种方式都能用时才有"默认"：身份验证器是默认时标出来；不是时给"设为默认"，点了即保存并通知面板
  it('marks the authenticator as default or offers making it the default when both methods work', async () => {
    const both: TwoFactorStatusOutputDto = {
      enabled: true,
      passkeys: [],
      passkeysAvailable: true,
      recoveryCodesLeft: 8,
      requiredByPolicy: false,
      emailEnabled: true,
      defaultMethod: 'authenticator',
    };
    let host = await render({ ...both, emailEnabled: false });
    expect(host.querySelector('[data-testid="two-factor-default"]')).toBeNull();
    expect(host.querySelector('[data-testid="two-factor-set-default"]')).toBeNull();

    host = await render(both);
    expect(host.querySelector('[data-testid="two-factor-default"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="two-factor-set-default"]')).toBeNull();

    host = await render({ ...both, defaultMethod: 'email' });
    let defaultChanged = 0;
    fixture.componentInstance.defaultChanged.subscribe(() => defaultChanged++);
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    account.setPreferredTwoFactorMethod.mockReturnValue(of(undefined));
    host.querySelector<HTMLButtonElement>('[data-testid="two-factor-set-default"]')!.click();
    await fixture.whenStable();

    expect(account.setPreferredTwoFactorMethod).toHaveBeenCalledExactlyOnceWith('authenticator');
    expect(defaultChanged).toBe(1);
  });

  // 停用：先确认后果，会话不满足近期多因素时确认身份后重发；请求体不带口令或验证码
  it('turns it off after confirming the consequence and identity', async () => {
    account.disableTwoFactor
      .mockReturnValueOnce(throwError(() => reauthenticationRequired()))
      .mockReturnValueOnce(of(undefined));
    let sessionsChanged = 0;
    const host = await render(ENABLED);
    fixture.componentInstance.sessionsChanged.subscribe(() => sessionsChanged++);
    account.getTwoFactorStatus.mockReturnValue(of({ ...ENABLED, enabled: false }));

    click(host, 'two-factor-turn-off');
    await fixture.whenStable();
    expect(confirm.open).toHaveBeenCalledOnce();
    expect(account.disableTwoFactor).toHaveBeenCalledExactlyOnceWith();

    await confirmWithCode(fixture, '123456');

    expect(account.disableTwoFactor).toHaveBeenCalledTimes(2);
    expect(sessionsChanged).toBe(1);
    expect(toast.success).toHaveBeenCalledOnce();
    expect(await reauthenticateClosed(fixture)).toBe(true);
  });

  it('does not turn it off when either confirmation is cancelled', async () => {
    account.disableTwoFactor.mockReturnValue(throwError(() => reauthenticationRequired()));
    const host = await render(ENABLED);

    confirm.open.mockResolvedValueOnce(false);
    click(host, 'two-factor-turn-off');
    await fixture.whenStable();
    expect(account.disableTwoFactor).not.toHaveBeenCalled();

    click(host, 'two-factor-turn-off');
    await fixture.whenStable();
    reauthenticateCancelButton()!.click();
    expect(await reauthenticateClosed(fixture)).toBe(true);
    fixture.detectChanges();

    expect(account.disableTwoFactor).toHaveBeenCalledOnce();
    expect(toast.success).not.toHaveBeenCalled();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="two-factor-turn-off"]')!.disabled,
    ).toBe(false);
  });

  // 重新生成恢复码：确认后果后直接重发（会话已满足），显示新的一组
  it('regenerates the recovery codes and shows them', async () => {
    account.regenerateRecoveryCodes.mockReturnValue(of({ recoveryCodes: ['code-1', 'code-2'] }));
    const host = await render(ENABLED);

    click(host, 'two-factor-regenerate');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(confirm.open).toHaveBeenCalledOnce();
    expect(account.regenerateRecoveryCodes).toHaveBeenCalledExactlyOnceWith();
    expect(reauthenticateForm()).toBeNull();
    expect(host.querySelector('app-recovery-codes')).not.toBeNull();
  });
});
