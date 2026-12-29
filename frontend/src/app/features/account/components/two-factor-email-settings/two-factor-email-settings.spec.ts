import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { toast } from '@spartan-ng/brain/sonner';
import { EMPTY, of, throwError } from 'rxjs';

import {
  confirmWithCode,
  reauthenticateCancelButton,
  reauthenticateClosed,
  reauthenticateForm,
  reauthenticationAuthStub,
  reauthenticationRequired,
} from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AuthService } from '../../../../core/services/auth-service';
import {
  renderSubmission,
  rejectedField,
} from '../../../../core/validation/form-submission.testing';
import { TwoFactorStatusOutputDto } from '../../../../shared/dtos/account-security.dto';
import { AccountService } from '../../services/account-service';
import { TwoFactorEmailSettings } from './two-factor-email-settings';

import type { MockedObject } from 'vitest';

/** 邮箱验证码一节：用不了时只给原因；开启要确认码；两种方式都能用时才可选先用哪一种。 */
describe('TwoFactorEmailSettings', () => {
  let fixture: ComponentFixture<TwoFactorEmailSettings>;
  let account: Pick<
    MockedObject<AccountService>,
    | 'getTwoFactorStatus'
    | 'beginEmailTwoFactorSetup'
    | 'enableEmailTwoFactor'
    | 'disableEmailTwoFactor'
    | 'setPreferredTwoFactorMethod'
  >;
  let confirm: { open: ReturnType<typeof vi.fn> };

  const OFF: TwoFactorStatusOutputDto = {
    enabled: true,
    passkeys: [],
    passkeysAvailable: true,
    recoveryCodesLeft: 8,
    requiredByPolicy: false,
    defaultMethod: 'authenticator',
    emailEnabled: false,
    maskedEmail: 'ali***@example.com',
  };

  async function render(status: TwoFactorStatusOutputDto): Promise<HTMLElement> {
    account.getTwoFactorStatus.mockReturnValue(of(status));
    fixture = TestBed.createComponent(TwoFactorEmailSettings);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  function byTestId(id: string): HTMLElement | null {
    return (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
      `[data-testid="${id}"]`,
    );
  }

  beforeEach(() => {
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    account = {
      getTwoFactorStatus: vi.fn().mockName('AccountService.getTwoFactorStatus'),
      beginEmailTwoFactorSetup: vi.fn().mockName('AccountService.beginEmailTwoFactorSetup'),
      enableEmailTwoFactor: vi.fn().mockName('AccountService.enableEmailTwoFactor'),
      disableEmailTwoFactor: vi.fn().mockName('AccountService.disableEmailTwoFactor'),
      setPreferredTwoFactorMethod: vi.fn().mockName('AccountService.setPreferredTwoFactorMethod'),
    };
    confirm = { open: vi.fn().mockResolvedValue(true) };
    TestBed.configureTestingModule({
      imports: [TwoFactorEmailSettings],
      providers: [
        { provide: AccountService, useValue: account },
        { provide: ConfirmService, useValue: confirm },
        {
          provide: AuthService,
          useValue: {
            ...reauthenticationAuthStub(),
            currentUser: signal({ hasPassword: true, isTwoFactorEnabled: true }),
            loadUser: () => of(undefined),
          },
        },
        { provide: Router, useValue: { navigateByUrl: vi.fn(), events: EMPTY } },
        ...provideTranslocoTesting(['en']),
      ],
    });
  });

  it('gives the reason and no turn-on entry when the organization does not allow email codes', async () => {
    await render({ ...OFF, emailUnavailableReason: 'notAllowed' });

    expect(byTestId('two-factor-email-turn-on')).toBeNull();
    expect(byTestId('two-factor-email-unavailable')?.textContent).toContain(
      'account.twoFactorEmail.unavailable.notAllowed',
    );
  });

  // 开启：先发确认码，输入后才开启；开启会退出其他设备，面板据此刷新设备列表
  it('turns email codes on only after the mailed confirmation code', async () => {
    let sessionsChanged = 0;
    account.beginEmailTwoFactorSetup.mockReturnValue(
      of({ challengeId: 'setup-1', expiresInSeconds: 300, retryAfterSeconds: 60 }),
    );
    account.enableEmailTwoFactor.mockReturnValue(of(undefined));
    await render(OFF);
    fixture.componentInstance.sessionsChanged.subscribe(() => sessionsChanged++);

    byTestId('two-factor-email-turn-on')!.click();
    fixture.detectChanges();
    expect(byTestId('two-factor-email-confirm-form')).not.toBeNull();
    expect(account.enableEmailTwoFactor).not.toHaveBeenCalled();

    account.getTwoFactorStatus.mockReturnValue(of({ ...OFF, emailEnabled: true }));
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '#two-factor-email-code',
    )!;
    input.value = '123456';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(account.enableEmailTwoFactor).toHaveBeenCalledExactlyOnceWith({
      challengeId: 'setup-1',
      code: '123456',
    });
    expect(sessionsChanged).toBe(1);
    expect(byTestId('two-factor-email-on')).not.toBeNull();
    expect(byTestId('two-factor-email-confirm-form')).toBeNull();
  });

  // 收信期间跨过了有效期：确认这一步要求确认身份，验证后重发同一份确认码
  it('confirms identity when turning email codes on requires it and sends the same code again', async () => {
    account.beginEmailTwoFactorSetup.mockReturnValue(
      of({ challengeId: 'setup-1', expiresInSeconds: 300, retryAfterSeconds: 60 }),
    );
    account.enableEmailTwoFactor
      .mockReturnValueOnce(throwError(() => reauthenticationRequired()))
      .mockReturnValue(of(undefined));
    await render(OFF);

    byTestId('two-factor-email-turn-on')!.click();
    fixture.detectChanges();
    account.getTwoFactorStatus.mockReturnValue(of({ ...OFF, emailEnabled: true }));
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '#two-factor-email-code',
    )!;
    input.value = '123456';
    input.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(reauthenticateForm()).not.toBeNull());
    await confirmWithCode(fixture, '654321');
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
    fixture.detectChanges();

    expect(account.enableEmailTwoFactor).toHaveBeenCalledTimes(2);
    expect(account.enableEmailTwoFactor).toHaveBeenLastCalledWith({
      challengeId: 'setup-1',
      code: '123456',
    });
    expect(byTestId('two-factor-email-on')).not.toBeNull();
    expect(await reauthenticateClosed(fixture)).toBe(true);
  });

  // 两种都能用时才标"默认"：默认是身份验证器时这一节给"设为默认"，点了即保存并通知面板刷新另一节
  it('marks the default only when both methods work and lets email become the default', async () => {
    let defaultChanged = 0;
    account.setPreferredTwoFactorMethod.mockReturnValue(of(undefined));
    await render({ ...OFF, emailUnavailableReason: 'notAllowed', emailEnabled: true });
    expect(byTestId('two-factor-email-set-default')).toBeNull();
    expect(byTestId('two-factor-email-default')).toBeNull();

    await render({ ...OFF, emailEnabled: true });
    fixture.componentInstance.defaultChanged.subscribe(() => defaultChanged++);
    expect(byTestId('two-factor-email-default')).toBeNull();
    account.getTwoFactorStatus.mockReturnValue(
      of({ ...OFF, emailEnabled: true, preferredMethod: 'email', defaultMethod: 'email' }),
    );

    byTestId('two-factor-email-set-default')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(account.setPreferredTwoFactorMethod).toHaveBeenCalledExactlyOnceWith('email');
    expect(defaultChanged).toBe(1);
    expect(byTestId('two-factor-email-default')).not.toBeNull();
    expect(byTestId('two-factor-email-set-default')).toBeNull();
  });

  it('asks before turning email codes off', async () => {
    account.disableEmailTwoFactor.mockReturnValue(of(undefined));
    await render({ ...OFF, emailEnabled: true });

    byTestId('two-factor-email-turn-off')!.click();
    await fixture.whenStable();

    expect(confirm.open).toHaveBeenCalledTimes(1);
    expect(account.disableEmailTwoFactor).toHaveBeenCalledTimes(1);
  });
  // 关闭要求近期多因素：会话不满足时确认身份，验证后重发；取消则不关闭，按钮恢复可用
  it('turns email codes off after confirming identity and keeps them on when cancelled', async () => {
    account.disableEmailTwoFactor
      .mockReturnValueOnce(throwError(() => reauthenticationRequired()))
      .mockReturnValueOnce(throwError(() => reauthenticationRequired()))
      .mockReturnValueOnce(of(undefined));
    await render({ ...OFF, emailEnabled: true });

    byTestId('two-factor-email-turn-off')!.click();
    await fixture.whenStable();
    expect(reauthenticateForm()).not.toBeNull();
    reauthenticateCancelButton()!.click();
    expect(await reauthenticateClosed(fixture)).toBe(true);
    fixture.detectChanges();
    expect(account.disableEmailTwoFactor).toHaveBeenCalledOnce();
    expect((byTestId('two-factor-email-turn-off') as HTMLButtonElement).disabled).toBe(false);

    byTestId('two-factor-email-turn-off')!.click();
    await fixture.whenStable();
    await confirmWithCode(fixture, '123456');

    expect(account.disableEmailTwoFactor).toHaveBeenCalledTimes(3);
    expect(toast.success).toHaveBeenCalledOnce();
    expect(await reauthenticateClosed(fixture)).toBe(true);
  });

  it('disables the trigger during confirmation and restores it on cancellation', async () => {
    let answer!: (value: boolean) => void;
    const confirmation = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const host = await render({ ...OFF, emailEnabled: true });
    const button = host.querySelector<HTMLButtonElement>(
      '[data-testid="two-factor-email-turn-off"]',
    )!;
    button.click();
    button.click();
    fixture.detectChanges();
    try {
      expect(confirmation).toHaveBeenCalledOnce();
      expect(button.disabled).toBe(true);
      expect(button.querySelector('hlm-spinner')).not.toBeNull();
    } finally {
      answer(false);
      await fixture.whenStable();
    }
    await Promise.resolve();
    fixture.detectChanges();
    expect(button.disabled).toBe(false);
  });

  it('review R1 focuses local and server confirmation fields without string ids', async () => {
    await render(OFF);
    account.beginEmailTwoFactorSetup.mockReturnValue(
      of({ challengeId: 'challenge', retryAfterSeconds: 1, expiresInSeconds: 60 }),
    );
    const panel = fixture.componentInstance;
    panel['begin']();
    await fixture.whenStable();
    await renderSubmission(fixture, () => panel['confirm']());
    expect(document.activeElement?.id).toBe('two-factor-email-code');
    panel.verificationForm.code().value.set('123456');
    account.enableEmailTwoFactor.mockReturnValue(throwError(() => rejectedField('Code')));
    await renderSubmission(fixture, () => panel['confirm']());
    expect(document.activeElement?.id).toBe('two-factor-email-code');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain(
      'Server rejected this field',
    );
  });
});
