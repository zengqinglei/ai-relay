import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { toast } from '@spartan-ng/brain/sonner';
import { Observable, of, Subject, throwError } from 'rxjs';

import {
  confirmWithCode,
  confirmWithPassword,
  reauthenticateCancelButton,
  reauthenticateClosed,
  reauthenticateErrorText,
  reauthenticateForm,
  reauthenticationAuthStub,
} from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { ApplicationHttpError } from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthService } from '../../../../core/services/auth-service';
import { ExternalLoginsOutputDto } from '../../dtos/account.dto';
import { AccountService } from '../../services/account-service';
import { ExternalLogins } from './external-logins';

import type { MockedObject } from 'vitest';

describe('ExternalLogins', () => {
  let fixture: ComponentFixture<ExternalLogins>;
  let account: Pick<
    MockedObject<AccountService>,
    'getExternalLogins' | 'unlinkExternalLogin' | 'getExternalLinkUrl'
  >;

  const currentUser = signal({ hasPassword: true, isTwoFactorEnabled: true });
  let auth: ReturnType<typeof reauthenticationAuthStub>;

  const github = {
    provider: 'github',
    link: { id: 'l1', providerAccountLabel: 'octocat', creationTime: '2026-06-01T00:00:00Z' },
  };

  async function render(
    data: ExternalLoginsOutputDto | Observable<ExternalLoginsOutputDto>,
  ): Promise<HTMLElement> {
    account.getExternalLogins.mockReturnValue(data instanceof Observable ? data : of(data));
    fixture = TestBed.createComponent(ExternalLogins);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(() => {
    auth = reauthenticationAuthStub();
    account = {
      getExternalLogins: vi.fn().mockName('AccountService.getExternalLogins'),
      unlinkExternalLogin: vi.fn().mockName('AccountService.unlinkExternalLogin'),
      getExternalLinkUrl: vi.fn().mockName('AccountService.getExternalLinkUrl'),
    };
    TestBed.configureTestingModule({
      imports: [ExternalLogins],
      providers: [
        { provide: AccountService, useValue: account },
        { provide: ConfirmService, useValue: { open: () => Promise.resolve(true) } },
        {
          provide: AuthService,
          useValue: { ...auth, currentUser, loadUser: () => of(undefined) },
        },
        {
          provide: AccountPreferencesService,
          useValue: { timeZone: signal<string | undefined>('UTC'), displayLocale: signal('en') },
        },
        ...provideTranslocoTesting(['en']),
      ],
    });
  });

  it('clears a loaded directory on refresh failure and retries in place without a toast', async () => {
    const host = await render({ hasPassword: true, providers: [github] });
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    account.getExternalLogins.mockReturnValue(throwError(() => new Error('offline')));
    fixture.componentInstance.reload();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="external-login-row"]')).toBeNull();
    expect(host.querySelector('[data-testid="external-logins-retry"]')).not.toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it('offers link for unlinked providers and unlink for linked ones', async () => {
    const host = await render({
      hasPassword: true,
      providers: [github, { provider: 'google', link: null }],
    });

    const rows = host.querySelectorAll('[data-testid="external-login-row"]');
    expect(rows[0].querySelector('[data-testid="external-login-unlink"]')).not.toBeNull();
    expect(rows[1].querySelector('[data-testid="external-login-link"]')).not.toBeNull();
  });

  it('offers no unlink for the last linked provider when there is no password', async () => {
    const host = await render({
      hasPassword: false,
      providers: [github, { provider: 'google', link: null }],
    });

    expect(host.querySelector('[data-testid="external-login-unlink"]')).toBeNull();
  });

  // 部署没有可用的外部登录：标题、说明与外框都不出现，否则账户与安全里留着一块无事可做的空壳
  it('renders nothing once an empty provider directory has loaded', async () => {
    const host = await render({ hasPassword: true, providers: [] });

    expect(host.querySelector('[data-testid="security-external-logins"]')).toBeNull();
    expect(host.textContent?.trim()).toBe('');
  });

  // 还没拿到目录时不能当成"没有"：加载中照常显示区块
  it('keeps the section while the directory is loading', async () => {
    const host = await render(new Subject<ExternalLoginsOutputDto>());

    expect(host.querySelector('[data-testid="security-external-logins"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="initial-loading"] hlm-skeleton')).not.toBeNull();
  });

  // 失败不是"没有"：区块留着、说出失败并能重试，重试拿到目录后恢复正常显示
  it('shows a retryable failure and recovers the section on retry', async () => {
    const host = await render(throwError(() => new Error('offline')));

    expect(host.querySelector('[data-testid="security-external-logins"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="external-login-row"]')).toBeNull();
    const retry = host.querySelector<HTMLButtonElement>('[data-testid="external-logins-retry"]');
    expect(retry).not.toBeNull();

    account.getExternalLogins.mockReturnValue(
      of({ hasPassword: true, providers: [{ provider: 'google', link: null }] }),
    );
    retry!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(account.getExternalLogins).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="external-logins-retry"]')).toBeNull();
    expect(host.querySelectorAll('[data-testid="external-login-row"]')).toHaveLength(1);
  });

  // 解绑会少一种登录方式：服务端要求确认身份时才弹出对话框，验证没通过时留在对话框里，通过后原样重发
  it('confirms identity only when required and replays the unlink after verifying', async () => {
    account.unlinkExternalLogin
      .mockReturnValueOnce(throwError(() => rejection('Auth:RecentVerificationRequired')))
      .mockReturnValueOnce(of(undefined));
    auth.completeStepUp.mockReturnValueOnce(
      throwError(() =>
        rejection('Auth:TwoFactorCodeInvalid', 'The verification code is incorrect.'),
      ) as never,
    );
    const host = await render({
      hasPassword: true,
      providers: [github, { provider: 'google', link: null }],
    });

    host.querySelector<HTMLButtonElement>('[data-testid="external-login-unlink"]')!.click();
    await fixture.whenStable();

    expect(account.unlinkExternalLogin).toHaveBeenCalledExactlyOnceWith('l1');
    expect(reauthenticateForm()).not.toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="external-login-unlink"]')!.disabled,
    ).toBe(true);

    await confirmWithCode(fixture, '000000');

    expect(reauthenticateErrorText()).toBe('The verification code is incorrect.');
    expect(account.unlinkExternalLogin).toHaveBeenCalledOnce();

    await confirmWithCode(fixture, '123456');

    expect(account.unlinkExternalLogin).toHaveBeenCalledTimes(2);
    expect(account.unlinkExternalLogin).toHaveBeenLastCalledWith('l1');
    expect(account.getExternalLogins).toHaveBeenCalledTimes(2);
    expect(await reauthenticateClosed(fixture)).toBe(true);
  });

  // 关掉对话框即放弃解绑：不再重试，列表不变
  it('drops the unlink when the identity prompt is dismissed', async () => {
    account.unlinkExternalLogin.mockReturnValueOnce(
      throwError(() => rejection('Auth:ReauthenticationRequired')),
    );
    const host = await render({ hasPassword: true, providers: [github] });

    host.querySelector<HTMLButtonElement>('[data-testid="external-login-unlink"]')!.click();
    await fixture.whenStable();
    reauthenticateCancelButton()!.click();
    await fixture.whenStable();

    expect(await reauthenticateClosed(fixture)).toBe(true);
    expect(account.unlinkExternalLogin).toHaveBeenCalledOnce();
    expect(account.getExternalLogins).toHaveBeenCalledOnce();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="external-login-unlink"]')!.disabled,
    ).toBe(false);
  });

  function rejection(code: string, detail = code): ApplicationHttpError {
    return ApplicationHttpError.from(
      new HttpErrorResponse({ status: 400, error: { code, detail } }),
    );
  }
  it('disables the trigger during confirmation and restores it on cancellation', async () => {
    let answer!: (value: boolean) => void;
    const confirmation = vi
      .spyOn(TestBed.inject(ConfirmService), 'open')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const host = await render({ hasPassword: true, providers: [github] });
    const button = host.querySelector<HTMLButtonElement>('[data-testid="external-login-unlink"]')!;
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

  it('holds the unlink lock until the replayed request completes', async () => {
    const response = new Subject<void>();
    account.unlinkExternalLogin
      .mockReturnValueOnce(throwError(() => rejection('Auth:ReauthenticationRequired')))
      .mockReturnValueOnce(response);
    const host = await render({ hasPassword: true, providers: [github] });
    const button = host.querySelector<HTMLButtonElement>('[data-testid="external-login-unlink"]')!;
    button.click();
    await fixture.whenStable();
    expect(button.disabled).toBe(true);
    await confirmWithPassword(fixture, 'test-proof');
    expect(account.unlinkExternalLogin).toHaveBeenCalledTimes(2);
    expect(button.disabled).toBe(true);
    response.next();
    response.complete();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();
    expect(button.disabled).toBe(false);
  });
});
