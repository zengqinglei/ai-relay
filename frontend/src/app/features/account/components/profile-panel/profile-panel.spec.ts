import { Location } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { toast } from '@spartan-ng/brain/sonner';
import { of, throwError } from 'rxjs';

import {
  confirmWithCode,
  confirmWithPassword,
  reauthenticateCancelButton,
  reauthenticateClosed,
  reauthenticateCodeReuseHint,
  reauthenticateErrorText,
  reauthenticateForm,
  reauthenticateMethod,
  reauthenticationAuthStub,
} from '../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { ApplicationHttpError } from '../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { provideAppRouter } from '../../../../core/routing/router-config';
import { unsavedChangesGuard } from '../../../../core/routing/unsaved-changes-service';
import { AuthService } from '../../../../core/services/auth-service';
import { NavigationProgressService } from '../../../../core/services/navigation-progress-service';
import { SecurityConfigService } from '../../../../core/services/security-config-service';
import {
  renderSubmission,
  rejectedField,
} from '../../../../core/validation/form-submission.testing';
import { AccountService } from '../../services/account-service';
import { ProfilePanel } from './profile-panel';

import type { Mock } from 'vitest';

/** 个人资料面板：资料类写请求成功后由本页把服务端返回的资料写回当前用户，失败时不写回。 */
describe('ProfilePanel', () => {
  const initialUser = {
    id: 'user-1',
    username: 'alice',
    email: 'alice@example.com',
    displayName: 'Alice',
    avatar: '/api/v1/users/user-1/avatar?v=1',
    isEmailVerified: false,
    roles: [],
    isSuperAdmin: false,
    hasPassword: true,
    isTwoFactorEnabled: true,
  };

  let fixture: ComponentFixture<ProfilePanel>;
  let currentUser: WritableSignal<unknown>;
  let setCurrentUser: Mock;
  let loadUser: Mock;
  let auth: ReturnType<typeof reauthenticationAuthStub>;
  let account: {
    updateCurrentUser: Mock;
    setAvatar: Mock;
    sendCurrentEmailCode: Mock;
    confirmCurrentEmail: Mock;
  };

  beforeEach(async () => {
    currentUser = signal<unknown>(initialUser);
    setCurrentUser = vi.fn((user: unknown) => currentUser.set(user));
    loadUser = vi.fn(() => of(currentUser()));
    auth = reauthenticationAuthStub();
    account = {
      updateCurrentUser: vi.fn(),
      setAvatar: vi.fn(),
      sendCurrentEmailCode: vi.fn(() =>
        of({ challengeId: 'challenge-1', expiresInSeconds: 300, retryAfterSeconds: 60 }),
      ),
      confirmCurrentEmail: vi.fn(),
    };
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    vi.spyOn(toast, 'error').mockImplementation(() => '');

    TestBed.configureTestingModule({
      imports: [ProfilePanel],
      providers: [
        provideAppRouter([
          { path: 'home', children: [] },
          {
            path: 'settings',
            children: [
              { path: 'profile', component: ProfilePanel, canDeactivate: [unsavedChangesGuard] },
              { path: 'security', children: [] },
            ],
          },
        ]),
        ...provideTranslocoTesting(['en']),
        {
          provide: AuthService,
          useValue: { ...auth, currentUser, setCurrentUser, loadUser },
        },
        { provide: AccountService, useValue: account },
        {
          provide: SecurityConfigService,
          useValue: {
            config: signal({
              registrationEnabled: true,
              enableEmailVerification: true,
              emailVerificationAvailable: true,
            }),
            refresh: vi.fn(),
          },
        },
      ],
    });
    fixture = TestBed.createComponent(ProfilePanel);
    await fixture.whenStable();
  });

  function failure() {
    return throwError(
      () => new HttpErrorResponse({ status: 400, statusText: 'Bad Request', error: {} }),
    );
  }

  function blockedUnload(): boolean {
    return !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  }

  it('guards only changed profile values and drops the draft on confirmed panel exit', async () => {
    const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'open').mockResolvedValue(false);
    const harness = await RouterTestingHarness.create();
    const router = TestBed.inject(Router);
    const profile = '/settings/profile';
    const security = '/settings/security';
    const panel = await harness.navigateByUrl(profile, ProfilePanel);
    expect(blockedUnload()).toBe(false);
    expect(await router.navigateByUrl(security)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    const next = await harness.navigateByUrl(profile, ProfilePanel);
    expect(next).not.toBe(panel);
    next.profileForm.displayName().value.set('Draft');
    await harness.fixture.whenStable();
    expect(blockedUnload()).toBe(true);
    expect(await router.navigateByUrl(security)).toBe(false);
    expect(router.url).toBe(profile);
    expect(
      harness.routeNativeElement!.querySelector<HTMLInputElement>('#profile-display-name')!.value,
    ).toBe('Draft');
    next.profileForm.displayName().value.set('Alice');
    await harness.fixture.whenStable();
    expect(blockedUnload()).toBe(false);
    next.profileForm.displayName().value.set('Draft');
    confirm.mockResolvedValue(true);
    expect(await router.navigateByUrl(security)).toBe(true);
    await harness.fixture.whenStable();
    expect(blockedUnload()).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(2);
    const reopened = await harness.navigateByUrl(profile, ProfilePanel);
    expect(reopened.profileForm.displayName().value()).toBe('Alice');
  });

  it('hides the navigation progress while waiting for the leave confirmation', async () => {
    let decide!: (leave: boolean) => void;
    vi.spyOn(TestBed.inject(ConfirmService), 'open').mockReturnValue(
      new Promise((resolve) => (decide = resolve)),
    );
    const progress = TestBed.inject(NavigationProgressService);
    const pause = vi.spyOn(progress, 'pauseNavigation');
    const harness = await RouterTestingHarness.create();
    const panel = await harness.navigateByUrl('/settings/profile', ProfilePanel);
    panel.profileForm.displayName().value.set('Draft');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => void vi.useRealTimers());
    const leaving = TestBed.inject(Router).navigateByUrl('/settings/security');
    await vi.waitFor(() => expect(pause).toHaveBeenCalledOnce());
    vi.advanceTimersByTime(1000);
    expect(progress.visible()).toBe(false);

    decide(false);
    expect(await leaving).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(progress.visible()).toBe(false);
  });

  it('restores the history position after refusing Back and reaches the same entry on a second Back', async () => {
    const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'open').mockResolvedValue(false);
    const router = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    const home = '/home?page=2#list';
    const profile = '/settings/profile';
    location.replaceState(home);
    const harness = await RouterTestingHarness.create();
    router.initialNavigation();
    await vi.waitFor(() => expect(router.url).toBe(home));
    const panel = await harness.navigateByUrl(profile, ProfilePanel);
    panel.profileForm.displayName().value.set('Draft');
    location.back();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(location.path(true)).toBe(profile));
    expect(router.url).toBe(profile);
    expect(panel.profileForm.displayName().value()).toBe('Draft');
    confirm.mockResolvedValue(true);
    location.back();
    await vi.waitFor(() => expect(router.url).toBe(home));
    expect(location.path(true)).toBe(home);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('writes the saved profile back to the current user and refills the form from it', async () => {
    const saved = { ...initialUser, displayName: 'Alice Smith' };
    account.updateCurrentUser.mockReturnValue(of(saved));
    const panel = fixture.componentInstance;
    panel.profileForm.displayName().value.set('  Alice Smith  ');

    panel.onSubmit();
    await fixture.whenStable();

    expect(account.updateCurrentUser).toHaveBeenCalledExactlyOnceWith({
      username: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice Smith',
      phoneNumber: undefined,
    });
    expect(setCurrentUser).toHaveBeenCalledExactlyOnceWith(saved);
    expect(panel.profileForm.displayName().value()).toBe('Alice Smith');
    expect(panel.saving()).toBe(false);
    expect(blockedUnload()).toBe(false);
  });

  function rejection(code: string, detail = code) {
    return throwError(() =>
      ApplicationHttpError.from(new HttpErrorResponse({ status: 400, error: { code, detail } })),
    );
  }

  // 换邮箱而会话不满足近期验证：服务端要求时才弹出确认身份，第二因子验证通过后原样重发同一次保存，请求体不带凭证
  it('asks to confirm identity only when required and replays the save after verifying', async () => {
    const saved = { ...initialUser, email: 'alice@new.example.com' };
    account.updateCurrentUser
      .mockReturnValueOnce(rejection('Auth:RecentVerificationRequired'))
      .mockReturnValueOnce(of(saved));
    const panel = fixture.componentInstance;
    panel.profileForm.email().value.set('alice@new.example.com');

    expect(await reauthenticateClosed(fixture)).toBe(true);
    panel.onSubmit();
    await fixture.whenStable();

    expect(reauthenticateForm()).not.toBeNull();
    expect(reauthenticateMethod()).toBe('authenticator');
    expect(setCurrentUser).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();

    await confirmWithCode(fixture, '123456');

    expect(auth.completeStepUp).toHaveBeenCalledExactlyOnceWith({ code: '123456' });
    expect(account.updateCurrentUser).toHaveBeenCalledTimes(2);
    expect(account.updateCurrentUser.mock.calls[1][0]).toEqual(
      account.updateCurrentUser.mock.calls[0][0],
    );
    expect(account.updateCurrentUser.mock.calls[1][0]).toEqual({
      username: 'alice',
      email: 'alice@new.example.com',
      displayName: 'Alice',
      phoneNumber: undefined,
    });
    expect(setCurrentUser).toHaveBeenCalledExactlyOnceWith(saved);
    expect(await reauthenticateClosed(fixture)).toBe(true);
  });

  // 没有第二因子的账号超出有效期：对话框只给口令，口令确认后重发
  it('confirms with the password when the account has no second factor', async () => {
    const saved = { ...initialUser, email: 'alice@new.example.com' };
    account.updateCurrentUser
      .mockReturnValueOnce(rejection('Auth:ReauthenticationRequired'))
      .mockReturnValueOnce(of(saved));
    const panel = fixture.componentInstance;
    panel.profileForm.email().value.set('alice@new.example.com');
    panel.onSubmit();
    await fixture.whenStable();

    expect(reauthenticateMethod()).toBe('password');
    await confirmWithPassword(fixture, 'current-password');

    expect(auth.verifyPassword).toHaveBeenCalledExactlyOnceWith('current-password');
    expect(account.updateCurrentUser).toHaveBeenCalledTimes(2);
    expect(setCurrentUser).toHaveBeenCalledExactlyOnceWith(saved);
  });

  // 等确认期间资料被别处改动、表单随之重填：重发仍是第一次提交的资料，不改发重填后的值
  it('replays the submitted profile even when the form was refilled meanwhile', async () => {
    account.updateCurrentUser
      .mockReturnValueOnce(rejection('Auth:RecentVerificationRequired'))
      .mockReturnValueOnce(of({ ...initialUser, email: 'alice@new.example.com' }));
    const panel = fixture.componentInstance;
    panel.profileForm.email().value.set('alice@new.example.com');
    panel.onSubmit();
    await fixture.whenStable();

    currentUser.set({ ...initialUser, displayName: 'Changed elsewhere' });
    await fixture.whenStable();
    expect(panel.profileForm.email().value()).toBe('alice@example.com');

    await confirmWithCode(fixture, '123456');

    expect(account.updateCurrentUser.mock.calls[1][0]).toMatchObject({
      email: 'alice@new.example.com',
      displayName: 'Alice',
    });
  });

  // 刚在登录时用过的码不能马上再用：错误留在对话框里并提示等待新码，原请求不重发
  it('keeps a rejected code inside the dialog without replaying the save', async () => {
    account.updateCurrentUser.mockReturnValueOnce(rejection('Auth:RecentVerificationRequired'));
    auth.completeStepUp.mockReturnValueOnce(
      rejection('Auth:TwoFactorCodeInvalid', 'The verification code is incorrect.') as never,
    );
    const panel = fixture.componentInstance;
    panel.profileForm.email().value.set('alice@new.example.com');
    panel.onSubmit();
    await fixture.whenStable();

    await confirmWithCode(fixture, '123456');

    expect(reauthenticateErrorText()).toBe('The verification code is incorrect.');
    expect(reauthenticateCodeReuseHint()).not.toBe('');
    expect(account.updateCurrentUser).toHaveBeenCalledOnce();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('does not save when the confirmation is cancelled', async () => {
    account.updateCurrentUser.mockReturnValueOnce(rejection('Auth:RecentVerificationRequired'));
    const panel = fixture.componentInstance;
    panel.profileForm.email().value.set('alice@new.example.com');
    panel.onSubmit();
    await fixture.whenStable();

    reauthenticateCancelButton()!.click();
    expect(await reauthenticateClosed(fixture)).toBe(true);

    expect(account.updateCurrentUser).toHaveBeenCalledOnce();
    expect(setCurrentUser).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(panel.profileForm.email().value()).toBe('alice@new.example.com');
  });

  it('leaves the current user untouched when saving the profile fails', async () => {
    account.updateCurrentUser.mockReturnValue(failure());
    const panel = fixture.componentInstance;
    panel.profileForm.displayName().value.set('Alice Smith');

    panel.onSubmit();
    await fixture.whenStable();

    expect(setCurrentUser).not.toHaveBeenCalled();
    expect(currentUser()).toBe(initialUser);
    expect(toast.error).toHaveBeenCalledOnce();
    expect(panel.saving()).toBe(false);
  });

  it('writes the profile with the cleared avatar back to the current user', async () => {
    const saved = { ...initialUser, avatar: undefined };
    account.setAvatar.mockReturnValue(of(saved));

    fixture.componentInstance.removeAvatar();
    await fixture.whenStable();

    expect(account.setAvatar).toHaveBeenCalledExactlyOnceWith({ avatar: null });
    expect(setCurrentUser).toHaveBeenCalledExactlyOnceWith(saved);
    expect(fixture.componentInstance.avatarBusy()).toBe(false);
  });

  it('leaves the current user untouched when changing the avatar fails', async () => {
    account.setAvatar.mockReturnValue(failure());

    fixture.componentInstance.removeAvatar();
    await fixture.whenStable();

    expect(setCurrentUser).not.toHaveBeenCalled();
    expect(currentUser()).toBe(initialUser);
    expect(fixture.componentInstance.avatarBusy()).toBe(false);
  });

  it('writes the verified profile back to the current user and closes the challenge', async () => {
    const saved = { ...initialUser, isEmailVerified: true };
    account.confirmCurrentEmail.mockReturnValue(of(saved));
    const panel = fixture.componentInstance;
    panel.emailChallenge.set({ challengeId: 'challenge-1', email: initialUser.email });
    panel.emailCode.set(' 123456 ');

    // 邮箱挑战先渲染出独立的验证码区域，提交入口才能取得真实范围。
    await fixture.whenStable();
    await panel.confirmEmailCode();
    await fixture.whenStable();

    expect(account.confirmCurrentEmail).toHaveBeenCalledExactlyOnceWith({
      challengeId: 'challenge-1',
      code: '123456',
    });
    expect(setCurrentUser).toHaveBeenCalledExactlyOnceWith(saved);
    expect(panel.emailChallenge()).toBeNull();
  });

  // OTP 六格需要固定宽度：验证码与确认按钮分行，窄列内仍完整可见，操作对齐邮箱右侧。
  it('keeps the OTP slots and confirm button inside the email column', async () => {
    fixture.componentInstance.emailChallenge.set({
      challengeId: 'challenge-1',
      email: initialUser.email,
    });
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
    const email = rect('#profile-email');
    const send = rect('[data-testid="email-send-code"]');
    const code = rect('app-otp-code-input brn-input-otp');
    const verify = rect('[data-testid="email-confirm-code"]');

    expect(send.top).toBe(email.top);
    expect(send.height).toBe(email.height);
    expect(code.top).toBeGreaterThan(email.bottom);
    expect(code.left).toBe(email.left);
    expect(code.right).toBeLessThanOrEqual(send.right);
    expect(verify.top).toBeGreaterThanOrEqual(code.bottom);
    expect(verify.right).toBe(send.right);
  });

  // 服务端按地址限频：换了已保存的地址，旧地址的倒计时不再适用，新地址能立即发送
  it('lets a newly saved address be sent a code right away', async () => {
    const panel = fixture.componentInstance;
    panel.sendEmailCode();
    await fixture.whenStable();
    expect(panel.resendSeconds()).toBe(60);

    currentUser.set({ ...initialUser, email: 'alice.new@example.com' });
    await fixture.whenStable();

    expect(panel.resendSeconds()).toBe(0);
    expect(panel.emailChallenge()).toBeNull();
    const send = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[data-testid="email-send-code"]',
    )!;
    expect(send.disabled).toBe(false);
  });

  it('keeps the countdown when the saved address stays the same', async () => {
    const panel = fixture.componentInstance;
    panel.sendEmailCode();
    await fixture.whenStable();

    currentUser.set({ ...initialUser, displayName: 'Alice Smith' });
    await fixture.whenStable();

    expect(panel.resendSeconds()).toBe(60);
    expect(panel.emailChallenge()).not.toBeNull();
  });

  it('keeps the challenge and the current user when confirming the email fails', async () => {
    account.confirmCurrentEmail.mockReturnValue(failure());
    const panel = fixture.componentInstance;
    panel.emailChallenge.set({ challengeId: 'challenge-1', email: initialUser.email });
    panel.emailCode.set('123456');

    // 邮箱挑战先渲染出独立的验证码区域，提交入口才能取得真实范围。
    await fixture.whenStable();
    await panel.confirmEmailCode();
    await fixture.whenStable();

    expect(setCurrentUser).not.toHaveBeenCalled();
    expect(panel.emailChallenge()).toEqual({
      challengeId: 'challenge-1',
      email: initialUser.email,
    });
    expect(panel.confirmingCode()).toBe(false);
  });

  it('review R1 focuses local and server profile fields after normalization', async () => {
    const panel = fixture.componentInstance;
    panel.profileForm.username().value.set('   ');
    await renderSubmission(fixture, () => panel.onSubmit());
    expect(document.activeElement?.id).toBe('profile-username');
    panel.profileForm.username().value.set('  alice  ');
    panel.profileForm.email().value.set('  alice@example.com  ');
    panel.profileForm.displayName().value.set('  Alice Smith  ');
    panel.profileForm.phoneNumber().value.set('  +1234  ');
    account.updateCurrentUser.mockReturnValue(throwError(() => rejectedField('Email')));
    await renderSubmission(fixture, () => panel.onSubmit());
    expect(account.updateCurrentUser.mock.calls[0][0]).toMatchObject({
      username: 'alice',
      email: 'alice@example.com',
      displayName: 'Alice Smith',
      phoneNumber: '+1234',
    });
    expect(document.activeElement?.id).toBe('profile-email');
  });
  it('review R1 isolates email-code errors from invalid profile fields', async () => {
    const panel = fixture.componentInstance;
    panel.emailChallenge.set({ challengeId: 'challenge-1', email: initialUser.email });
    panel.profileForm.username().value.set('');
    await renderSubmission(fixture, () => panel.onSubmit());
    await renderSubmission(fixture, () => panel.confirmEmailCode());
    expect(document.activeElement?.id).toBe('profile-email-code');
    panel.emailCode.set('123456');
    account.confirmCurrentEmail.mockReturnValue(throwError(() => rejectedField('Code')));
    await renderSubmission(fixture, () => panel.confirmEmailCode());
    expect(document.activeElement?.id).toBe('profile-email-code');
  });
});
