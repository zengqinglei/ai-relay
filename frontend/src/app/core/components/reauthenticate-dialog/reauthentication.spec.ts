import { HttpErrorResponse } from '@angular/common/http';
import { Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { defer, of, throwError } from 'rxjs';

import { ApplicationHttpError } from '../../errors/application-http-error';
import { AuthService } from '../../services/auth-service';
import { fakeAssertion, REQUEST_OPTIONS, webAuthnError } from '../../webauthn/webauthn.testing';
import {
  reauthenticationAuthStub,
  reauthenticationRequired,
} from './reauthenticate-dialog.testing';
import { injectReauthentication, Reauthentication } from './reauthentication';

/**
 * 调用方的确认身份约定：服务端要求时才打开对话框，按要求给出方式；验证经二次验证（或口令确认）入口通过后
 * 原样重发原请求；验证没通过时原因留在对话框里；与确认身份无关的失败交还调用方。
 */
describe('injectReauthentication', () => {
  let reauth: Reauthentication;
  let auth: ReturnType<typeof reauthenticationAuthStub>;

  function failure(code: string, status = 400, detail = code): ApplicationHttpError {
    return ApplicationHttpError.from(new HttpErrorResponse({ status, error: { code, detail } }));
  }

  beforeEach(() => {
    auth = reauthenticationAuthStub(['passkey', 'authenticator', 'recoveryCode']);
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: Router, useValue: { url: '/workspace/settings/profile' } },
      ],
    });
    reauth = runInInjectionContext(TestBed.inject(Injector), () => injectReauthentication());
  });

  it('offers the second-factor methods from the step-up endpoint, default first', () => {
    auth.getStepUp.mockReturnValue(
      of({
        twoFactorMethods: ['passkey', 'authenticator', 'recoveryCode'],
        defaultTwoFactorMethod: 'authenticator',
        maskedEmail: null,
      }),
    );

    expect(reauth.handleError(reauthenticationRequired(), vi.fn())).toBe(true);

    expect(reauth.visible()).toBe(true);
    expect(reauth.loading()).toBe(false);
    expect(reauth.methods()).toEqual(['authenticator', 'passkey', 'recoveryCode']);
    expect(auth.getStepUp).toHaveBeenCalledOnce();
  });

  it('verifies through step-up and then replays the original request', () => {
    const retry = vi.fn();
    reauth.handleError(reauthenticationRequired(), retry);

    reauth.confirm({ code: '123456' });

    expect(auth.completeStepUp).toHaveBeenCalledExactlyOnceWith({ code: '123456' });
    expect(retry).toHaveBeenCalledOnce();
    expect(reauth.saving()).toBe(true);
  });

  // 没有第二因子的账号：只给口令，经口令确认入口刷新认证时刻，不走二次验证
  it('offers only the password to an account without a second factor', () => {
    const retry = vi.fn();
    reauth.handleError(reauthenticationRequired('Auth:ReauthenticationRequired'), retry);

    expect(reauth.methods()).toEqual(['password']);
    expect(auth.getStepUp).not.toHaveBeenCalled();

    reauth.confirm({ password: 'secret' });

    expect(auth.verifyPassword).toHaveBeenCalledExactlyOnceWith('secret');
    expect(auth.completeStepUp).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('offers only signing in again when the account has nothing to present', () => {
    reauth.handleError(reauthenticationRequired('Auth:SignInAgainRequired'), vi.fn());

    expect(reauth.methods()).toEqual([]);
    reauth.signInAgain();

    expect(auth.signInAgain).toHaveBeenCalledExactlyOnceWith('/workspace/settings/profile');
  });

  it('keeps a rejected code inside the dialog without replaying', () => {
    const retry = vi.fn();
    auth.completeStepUp.mockReturnValue(
      throwError(() => failure('Auth:TwoFactorCodeInvalid', 400, 'Wait for the next code.')),
    );
    reauth.handleError(reauthenticationRequired(), retry);

    reauth.confirm({ code: '000000' });

    expect(retry).not.toHaveBeenCalled();
    expect(reauth.visible()).toBe(true);
    expect(reauth.saving()).toBe(false);
    expect(reauth.error()).toBe('Wait for the next code.');
    expect(reauth.codeRejected()).toBe(true);
  });

  // 锁定不是"再输一次"：原样显示服务端给出的原因，不提示等新码
  it('shows a lockout reason inside the dialog', () => {
    auth.verifyPassword.mockReturnValue(
      throwError(() =>
        failure('Auth:UserTemporarilyLockedOut', 401, 'Too many attempts. Try again later.'),
      ),
    );
    reauth.handleError(reauthenticationRequired('Auth:ReauthenticationRequired'), vi.fn());

    reauth.confirm({ password: 'wrong' });

    expect(reauth.error()).toBe('Too many attempts. Try again later.');
    expect(reauth.codeRejected()).toBe(false);
  });

  // 方式此刻不能用（别处停用了因子）：就地说明并重新取可用方式
  it('reloads the methods when the chosen one is no longer available', () => {
    auth.completeStepUp.mockReturnValue(
      throwError(() => failure('Auth:TwoFactorMethodUnavailable', 400, 'Not available.')),
    );
    reauth.handleError(reauthenticationRequired(), vi.fn());

    reauth.confirm({ recoveryCode: 'abcd-efgh' });

    expect(auth.getStepUp).toHaveBeenCalledTimes(2);
    expect(reauth.error()).toBe('Not available.');
  });

  it('shows why the methods could not be read and leaves only signing in again', () => {
    auth.getStepUp.mockReturnValue(
      throwError(() => failure('Auth:UserTemporarilyLockedOut', 401, 'Locked.')),
    );

    reauth.handleError(reauthenticationRequired(), vi.fn());

    expect(reauth.methods()).toEqual([]);
    expect(reauth.error()).toBe('Locked.');
  });

  it('verifies with a passkey through the step-up ceremony', async () => {
    const retry = vi.fn();
    auth.beginStepUpPasskey.mockReturnValue(of({ options: REQUEST_OPTIONS }));
    vi.spyOn(navigator.credentials, 'get').mockResolvedValue(fakeAssertion());
    reauth.handleError(reauthenticationRequired(), retry);

    reauth.confirmWithPasskey();

    await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
    expect(auth.completeStepUp).toHaveBeenCalledExactlyOnceWith({
      passkey: expect.objectContaining({ id: expect.any(String) }),
    });
  });

  it('classifies a cancelled passkey prompt without a server error', async () => {
    const retry = vi.fn();
    auth.beginStepUpPasskey.mockReturnValue(of({ options: REQUEST_OPTIONS }));
    vi.spyOn(navigator.credentials, 'get').mockRejectedValue(webAuthnError('NotAllowedError'));
    reauth.handleError(reauthenticationRequired(), retry);

    reauth.confirmWithPasskey();

    await vi.waitFor(() => expect(reauth.passkeyFailure()).toBe('cancelled'));
    expect(reauth.saving()).toBe(false);
    expect(reauth.error()).toBeNull();
    expect(retry).not.toHaveBeenCalled();
  });

  it('hands unrelated failures back to the caller and closes the dialog', () => {
    reauth.handleError(reauthenticationRequired(), vi.fn());

    expect(reauth.handleError(failure('User:EmailTaken'), vi.fn())).toBe(false);
    expect(reauth.visible()).toBe(false);
  });

  describe('execute', () => {
    it('replays the request after verification and closes on success', () => {
      let calls = 0;
      const request = defer(() =>
        ++calls === 1 ? throwError(() => reauthenticationRequired()) : of('saved'),
      );
      const next = vi.fn();
      const complete = vi.fn();

      reauth.execute(() => request).subscribe({ next, complete });
      expect(reauth.visible()).toBe(true);

      reauth.confirm({ code: '123456' });

      expect(calls).toBe(2);
      expect(next).toHaveBeenCalledExactlyOnceWith('saved');
      expect(complete).toHaveBeenCalledOnce();
      expect(reauth.visible()).toBe(false);
    });

    // 取消即放弃：原操作不再发出，订阅方收到完成而不是值或错误
    it('completes without a value and sends nothing more when cancelled', () => {
      let calls = 0;
      const request = defer(() => {
        calls++;
        return throwError(() => reauthenticationRequired());
      });
      const next = vi.fn();
      const error = vi.fn();
      const complete = vi.fn();

      reauth.execute(() => request).subscribe({ next, error, complete });
      reauth.setVisible(false);

      expect(complete).toHaveBeenCalledOnce();
      expect(next).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(calls).toBe(1);
      expect(auth.completeStepUp).not.toHaveBeenCalled();
    });

    it('passes unrelated errors through', () => {
      const error = vi.fn();

      reauth.execute(() => throwError(() => failure('User:EmailTaken'))).subscribe({ error });

      expect(error).toHaveBeenCalledOnce();
      expect(reauth.visible()).toBe(false);
    });
  });
});
