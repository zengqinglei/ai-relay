import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { provideTranslocoScope } from '@jsverse/transloco';
import { toast } from '@spartan-ng/brain/sonner';
import { of, Subject, throwError } from 'rxjs';

import { ApplicationHttpError } from '../../../../core/errors/application-http-error';
import { provideTranslocoTesting } from '../../../../core/i18n/transloco.testing';
import { FullPageNavigationService } from '../../../../core/routing/full-page-navigation-service';
import { AuthService } from '../../../../core/services/auth-service';
import { LanguageService } from '../../../../core/services/language-service';
import { TwoFactorLoginOutputDto } from '../../../../shared/dtos/account-security.dto';
import { AccountService } from '../../services/account-service';
import { StepUp } from './step-up';

import type { MockedObject } from 'vitest';

/** 授权端点送来的原目标：缓存请求的引用原样带回。 */
const AUTHORIZE = '/connect/authorize?client_id=resource&request_uri=urn%3Aabc';

const CONTEXT: TwoFactorLoginOutputDto = {
  twoFactorMethods: ['authenticator', 'recoveryCode'],
  defaultTwoFactorMethod: 'authenticator',
  maskedEmail: null,
};

function rejection(code: string, status = 400): ApplicationHttpError {
  return ApplicationHttpError.from(
    new HttpErrorResponse({ status, error: { status, code, title: code, detail: code } }),
  );
}

/** 等一串微任务（请求回来之后的收尾）落定。 */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}

describe('StepUp', () => {
  let fixture: ComponentFixture<StepUp>;
  let signInAgain: ReturnType<typeof vi.fn>;
  let leave: ReturnType<typeof vi.fn>;
  let account: Pick<MockedObject<AuthService>, 'getStepUp' | 'completeStepUp'> &
    Pick<MockedObject<AccountService>, 'completeTwoFactorLogin'>;

  async function setUp(context = of(CONTEXT) as ReturnType<AuthService['getStepUp']>) {
    signInAgain = vi.fn();
    const getStepUp = vi.fn(() => context);
    const completeStepUp = vi.fn(() => of(undefined));
    await TestBed.configureTestingModule({
      imports: [StepUp],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en']),
        provideTranslocoScope('account'),
        { provide: AuthService, useValue: { signInAgain, getStepUp, completeStepUp } },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap({ returnUrl: AUTHORIZE }) } },
        },
      ],
    }).compileComponents();

    account = {
      getStepUp,
      completeStepUp,
      completeTwoFactorLogin: vi.spyOn(TestBed.inject(AccountService), 'completeTwoFactorLogin'),
    } as never;
    leave = vi
      .spyOn(TestBed.inject(FullPageNavigationService), 'replace')
      .mockImplementation(() => undefined) as never;

    await TestBed.inject(LanguageService).initialized;
    await TestBed.inject(LanguageService).loadScopes(['account']);
    fixture = TestBed.createComponent(StepUp);
    fixture.detectChanges();
    await settle();
    fixture.detectChanges();
  }

  function host(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function challenge(): Element | null {
    return host().querySelector('[data-testid="two-factor-challenge"]');
  }

  async function submitCode(): Promise<void> {
    const input = host().querySelector<HTMLInputElement>(
      '[data-testid="two-factor-code-input"] input',
    )!;
    input.value = '123456';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    host().querySelector('form')!.dispatchEvent(new Event('submit'));
    for (let turn = 0; turn < 5; turn++) {
      await settle();
    }
    fixture.detectChanges();
  }

  afterEach(() => vi.restoreAllMocks());

  it('reads the methods of the signed-in user and shows the default one', async () => {
    await setUp();

    expect(account.getStepUp).toHaveBeenCalledOnce();
    expect(challenge()?.getAttribute('data-method')).toBe('authenticator');
    // 二次验证不提供"记住此设备"：它只用于跳过登录第二步
    expect(host().querySelector('#two-factor-remember-device')).toBeNull();
  });

  it('shows a placeholder while the methods are being read', async () => {
    await setUp(new Subject<never>());

    expect(challenge()).toBeNull();
    expect(host().querySelector('[data-testid="step-up-loading"]')).not.toBeNull();
  });

  // 验证走二次验证的入口，不碰登录第二步；通过后整页回到同一个授权请求
  it('verifies through the step-up endpoint and returns to the authorization request', async () => {
    await setUp();

    await submitCode();

    expect(account.completeStepUp).toHaveBeenCalledExactlyOnceWith({ code: '123456' });
    expect(account.completeTwoFactorLogin).not.toHaveBeenCalled();
    expect(leave).toHaveBeenCalledExactlyOnceWith(AUTHORIZE);
  });

  // 开着第二步却此刻用不了：服务端按登录的原因拒绝，就地说明，重试后照常继续
  it('explains a refusal in place and reads again on retry', async () => {
    await setUp(throwError(() => rejection('Auth:EmailVerificationUnavailable')));

    expect(host().querySelector('[data-testid="step-up-error"]')).not.toBeNull();
    expect(leave).not.toHaveBeenCalled();

    account.getStepUp.mockReturnValue(of(CONTEXT));
    (host().querySelector('[data-testid="step-up-retry"]') as HTMLElement).click();
    await settle();
    fixture.detectChanges();

    expect(challenge()).not.toBeNull();
  });

  // 这次挑战到期或次数用完：说明原因后重新开始一次，不退出会话
  it('starts over when the challenge has run out', async () => {
    await setUp();
    vi.spyOn(toast, 'error').mockImplementation(() => '');
    account.completeStepUp.mockReturnValue(
      throwError(() => rejection('Auth:TwoFactorChallengeExpired', 401)),
    );

    await submitCode();

    expect(account.getStepUp).toHaveBeenCalledTimes(2);
    expect(signInAgain).not.toHaveBeenCalled();
    expect(challenge()).not.toBeNull();
  });

  // 返回：退出当前会话回登录页，登录后仍回到同一个授权请求
  it('signs out and keeps the authorization request when going back', async () => {
    await setUp();

    (host().querySelector('[data-testid="two-factor-back"]') as HTMLElement).click();
    await settle();

    expect(signInAgain).toHaveBeenCalledExactlyOnceWith(AUTHORIZE);
  });

  it('signs out with the reason when the account can no longer sign in', async () => {
    await setUp();
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    account.completeStepUp.mockReturnValue(throwError(() => rejection('Auth:UserDisabled')));

    await submitCode();

    expect(error).toHaveBeenCalledOnce();
    expect(signInAgain).toHaveBeenCalledExactlyOnceWith(AUTHORIZE);
  });
});
