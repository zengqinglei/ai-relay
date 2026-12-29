import { HttpHeaders } from '@angular/common/http';

import { toBase64Url } from '../../src/app/core/webauthn/webauthn';
import { MockException } from '../core/models';
import { TENANT_SETTING_VALUES } from '../data/settings';
import { DELETED_USERS, MockUser, USERS } from '../data/user';
import {
  ensureMockRecentVerification,
  expireMockSessionAuthentication,
  getMockSessionTenantKey,
  getMockSessionUserId,
  setMockSessionUserId,
} from '../utils/current-user';
import { AUTH_API } from './auth';

type MockHandler = (req: { body: unknown }) => unknown;

/** Mock 的受保护写端点与真后端同口径：无会话即 401，不回落到默认用户。 */
describe('mock auth subject', () => {
  const profile = AUTH_API['PUT /api/v1/auth/me'] as MockHandler;
  const changePassword = AUTH_API['POST /api/v1/auth/change-password'] as MockHandler;

  beforeEach(() => setMockSessionUserId(null));

  function expect401(run: () => unknown): void {
    const error = (() => {
      try {
        run();
        return null;
      } catch (e) {
        return e;
      }
    })();

    expect(error).toBeInstanceOf(MockException);
    expect((error as MockException).status).toBe(401);
  }

  it('returns 401 for an anonymous profile update and changes no user', () => {
    const before = USERS.map((u) => ({ ...u }));

    expect401(() => profile({ body: { username: 'hacked', email: 'hacked@test.dev' } }));

    expect(USERS.map((u) => ({ ...u }))).toEqual(before);
  });

  it('keeps the session in sessionStorage and reads it on every request', () => {
    // 会话写进当前页面的 sessionStorage
    setMockSessionUserId(USERS[0].id);
    expect(sessionStorage.getItem('mock_session_user_id')).toBe(USERS[0].id);

    // 存储是唯一来源：存储里没有会话，模块不能凭记下的旧标识继续放行
    sessionStorage.removeItem('mock_session_user_id');

    expect401(() => profile({ body: { username: 'hacked', email: 'hacked@test.dev' } }));
  });

  it('returns 401 for an anonymous password change and keeps the old password valid', () => {
    const passwords = USERS.map((u) => u.password);

    expect401(() =>
      changePassword({ body: { currentPassword: 'whatever', newPassword: 'Passw0rd!x' } }),
    );

    expect(USERS.map((u) => u.password)).toEqual(passwords);
  });

  it('also returns 401 when the session user ID matches no mock user', () => {
    setMockSessionUserId('00000000-0000-0000-0000-000000000000');

    expect401(() => profile({ body: { username: 'x', email: 'x@test.dev' } }));
  });
});

interface MockRequestLike {
  body?: unknown;
  params?: Record<string, string>;
  headers?: HttpHeaders;
}
type Handler = (req: MockRequestLike) => unknown;

function rejectionOf(run: () => unknown): MockException {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(MockException);
    return error as MockException;
  }
  throw new Error('expected the handler to reject');
}

/**
 * 注册的占用判定与后端同一口径：邮箱不区分大小写、按小写保存，已删除用户仍占着用户名和邮箱。
 */
describe('mock registration occupancy', () => {
  const register = AUTH_API['POST /api/v1/auth/register'] as Handler;
  const captcha = AUTH_API['GET /api/v1/auth/captcha'] as () => {
    captchaToken: string;
    captchaImageBase64: string;
  };
  let users: MockUser[];

  beforeEach(() => {
    users = [...USERS];
  });

  afterEach(() => {
    USERS.length = 0;
    USERS.push(...users);
    DELETED_USERS.length = 0;
  });

  /** 从验证码图片里读出文字，模拟用户照图输入。 */
  function solvedCaptcha(): { captchaToken: string; captchaCode: string } {
    const { captchaToken, captchaImageBase64 } = captcha();
    const svg = atob(captchaImageBase64.split(',')[1]);
    return { captchaToken, captchaCode: /<text[^>]*>([^<]+)<\/text>/.exec(svg)![1] };
  }

  function registration(username: string, email: string) {
    return { username, email, password: 'Spec@1234567890', ...solvedCaptcha() };
  }

  // 租户关闭了自助注册：注册被拒（带码的 403），与后端一致
  it('rejects registration when self sign-up is closed', () => {
    TENANT_SETTING_VALUES.set('host:Registration.Enabled', 'false');
    try {
      const error = rejectionOf(() =>
        register({
          headers: new HttpHeaders(),
          body: registration('spec-closed', 'closed@example.com'),
        }),
      );
      expect(error.status).toBe(403);
      expect(error.error.code).toBe('Auth:RegistrationDisabled');
    } finally {
      TENANT_SETTING_VALUES.delete('host:Registration.Enabled');
    }
  });

  it('stores emails in lower case and rejects one that differs only by case', () => {
    const created = register({
      headers: new HttpHeaders(),
      body: registration('spec-case', 'Spec.Case@Example.com'),
    }) as { username: string; email: string };

    // 与后端一致：返回新用户
    expect(created).toMatchObject({ username: 'spec-case', email: 'spec.case@example.com' });
    const error = rejectionOf(() =>
      register({ headers: new HttpHeaders(), body: registration('other', 'DEMO@Example.com') }),
    );
    expect(error.error.code).toBe('User:EmailTaken');
  });

  it('rejects the username and email of a deleted user with 409', () => {
    DELETED_USERS.push({
      ...USERS.find((u) => u.username === 'demo')!,
      id: 'user_deleted',
      username: 'gone',
      email: 'gone@example.com',
    });

    const username = rejectionOf(() =>
      register({ headers: new HttpHeaders(), body: registration('gone', 'fresh@example.com') }),
    );
    expect(username.status).toBe(409);
    expect(username.error.code).toBe('User:UsernameTaken');

    const email = rejectionOf(() =>
      register({ headers: new HttpHeaders(), body: registration('fresh', 'gone@example.com') }),
    );
    expect(email.status).toBe(409);
    expect(email.error.code).toBe('User:EmailTaken');
    expect(USERS).toEqual(users);
  });
});

/** 本人头像只收图片 data URL：外部地址等是 400 字段错误、不带业务码，头像不变。 */
describe('mock self avatar', () => {
  const setAvatar = AUTH_API['PUT /api/v1/auth/me/avatar'] as Handler;
  const admin = USERS.find((u) => u.username === 'admin')!;
  let original: string | undefined;

  beforeEach(() => {
    original = admin.avatar;
    setMockSessionUserId(admin.id);
  });

  afterEach(() => {
    admin.avatar = original;
    setMockSessionUserId(null);
  });

  it.each([
    ['an external URL', 'https://example.com/avatar.png'],
    ['a non-image data URL', 'data:text/plain;base64,aGVsbG8='],
    ['an unsupported image type', 'data:image/svg+xml;base64,PHN2Zy8+'],
  ])('rejects %s as a field error without a code', (_, avatar) => {
    const error = rejectionOf(() => setAvatar({ body: { avatar } }));

    expect(error.status).toBe(400);
    expect(error.error.code).toBeUndefined();
    expect(error.error.errors.map((item: { field: string }) => item.field)).toEqual(['avatar']);
    expect(admin.avatar).toBe(original);
  });

  it('accepts an image data URL and clears with an empty value', () => {
    setAvatar({ body: { avatar: 'data:image/png;base64,iVBORw0KGgo=' } });
    expect(admin.avatar).toBe('data:image/png;base64,iVBORw0KGgo=');

    setAvatar({ body: { avatar: '' } });
    expect(admin.avatar).toBeUndefined();
  });
});

/**
 * 登录第二步：启用了两步验证的账号，第一步只拿到凭据、不下发会话；第二步的拒绝形态与后端一致——
 * 入参缺失 400 字段错误，凭据无效或用尽 401，验证码错误 400。
 */
describe('mock two-factor sign-in', () => {
  const sessionLogin = AUTH_API['POST /api/v1/auth/session-login'] as Handler;
  const completeTwoFactor = AUTH_API['POST /api/v1/auth/two-factor'] as Handler;
  const demo = USERS.find((u) => u.username === 'demo')!;
  const headers = new HttpHeaders();

  beforeEach(() => {
    setMockSessionUserId(null);
    demo.twoFactorEnabled = true;
    demo.recoveryCodes = ['mock-recovery-1'];
  });

  afterEach(() => {
    setMockSessionUserId(null);
    demo.twoFactorEnabled = false;
    demo.recoveryCodes = [];
  });

  // 待完成的登录由临时 Cookie 表明：Mock 存在 sessionStorage 里，不在响应体里
  function firstStep(): void {
    const result = sessionLogin({
      headers,
      body: { usernameOrEmail: 'demo', password: demo.password },
    }) as { requiresTwoFactor?: boolean; twoFactorToken?: string };
    expect(result.requiresTwoFactor).toBe(true);
    expect(result.twoFactorToken).toBeUndefined();
    expect(getMockSessionUserId()).toBeNull();
  }

  it('answers the password step with a pending sign-in instead of a session', () => {
    firstStep();

    const context = (AUTH_API['GET /api/v1/auth/two-factor'] as Handler)({ headers }) as {
      twoFactorMethods: string[];
      defaultTwoFactorMethod: string;
    };
    expect(context.twoFactorMethods).toEqual(['authenticator', 'recoveryCode']);
    expect(context.defaultTwoFactorMethod).toBe('authenticator');
  });

  // 放弃（换账号、返回登录页）作废待完成的登录，重复调用照样成功
  it('cancels the pending sign-in idempotently', () => {
    const cancel = AUTH_API['POST /api/v1/auth/two-factor/cancel'] as Handler;
    firstStep();

    cancel({ headers });
    cancel({ headers });

    expect(
      rejectionOf(() => completeTwoFactor({ headers, body: { code: '123456' } })).error.code,
    ).toBe('Auth:TwoFactorChallengeExpired');
  });

  it('rejects a missing code with 400 field errors and no business code', () => {
    const error = rejectionOf(() => completeTwoFactor({ headers, body: {} }));

    expect(error.status).toBe(400);
    expect(error.error.code).toBeUndefined();
    expect(error.error.errors.map((item: { field: string }) => item.field)).toEqual(['code']);
    expect(getMockSessionUserId()).toBeNull();
  });

  it('rejects a second step without a pending sign-in with 401', () => {
    const error = rejectionOf(() => completeTwoFactor({ headers, body: { code: '123456' } }));

    expect(error.status).toBe(401);
    expect(error.error.code).toBe('Auth:TwoFactorChallengeExpired');
  });

  it('rejects a wrong code with 400 and voids the challenge once the attempts run out', () => {
    firstStep();

    for (let attempt = 1; attempt < 5; attempt++) {
      const error = rejectionOf(() => completeTwoFactor({ headers, body: { code: '000000' } }));
      expect(error.status).toBe(400);
      expect(error.error.code).toBe('Auth:TwoFactorCodeInvalid');
    }

    expect(rejectionOf(() => completeTwoFactor({ headers, body: { code: '000000' } })).status).toBe(
      401,
    );
    // 用尽之后正确的码也不再被接受：只能回到第一步
    expect(rejectionOf(() => completeTwoFactor({ headers, body: { code: '123456' } })).status).toBe(
      401,
    );
    expect(getMockSessionUserId()).toBeNull();
  });

  it('signs in with the code and accepts each challenge only once', () => {
    firstStep();

    completeTwoFactor({ headers, body: { code: '123 456' } });

    expect(getMockSessionUserId()).toBe(demo.id);
    expect(getMockSessionTenantKey()).toBe('host');
    expect(rejectionOf(() => completeTwoFactor({ headers, body: { code: '123456' } })).status).toBe(
      401,
    );
  });

  it('consumes a recovery code so it cannot be used twice', () => {
    firstStep();
    completeTwoFactor({ headers, body: { recoveryCode: 'mock-recovery-1' } });

    expect(getMockSessionUserId()).toBe(demo.id);
    expect(demo.recoveryCodes).toEqual([]);

    setMockSessionUserId(null);
    firstStep();
    const error = rejectionOf(() =>
      completeTwoFactor({ headers, body: { recoveryCode: 'mock-recovery-1' } }),
    );
    expect(error.status).toBe(400);
    expect(getMockSessionUserId()).toBeNull();
  });
});

/** 邮箱验证码作为第二步：组织允许才可用；默认按首选与系统顺序给出，码只在用到时发、只认本次最近发出的一个。 */
describe('mock email two-factor', () => {
  const sessionLogin = AUTH_API['POST /api/v1/auth/session-login'] as Handler;
  const sendEmailCode = AUTH_API['POST /api/v1/auth/two-factor/email-code'] as Handler;
  const completeTwoFactor = AUTH_API['POST /api/v1/auth/two-factor'] as Handler;
  const demo = USERS.find((u) => u.username === 'demo')!;
  const headers = new HttpHeaders();

  beforeEach(() => {
    setMockSessionUserId(null);
    TENANT_SETTING_VALUES.set('host:Security.AllowEmailTwoFactor', 'true');
    demo.twoFactorEnabled = true;
    demo.recoveryCodes = ['mock-recovery-1'];
    demo.emailTwoFactorEnabled = true;
    demo.preferredTwoFactorMethod = undefined;
  });

  afterEach(() => {
    setMockSessionUserId(null);
    TENANT_SETTING_VALUES.delete('host:Security.AllowEmailTwoFactor');
    demo.twoFactorEnabled = false;
    demo.recoveryCodes = [];
    demo.emailTwoFactorEnabled = false;
    demo.preferredTwoFactorMethod = undefined;
    demo.passwordSetByEmailRecovery = false;
    TENANT_SETTING_VALUES.delete('host:Security.RequireTwoFactor');
  });

  function firstStep(): {
    twoFactorMethods?: string[];
    defaultTwoFactorMethod?: string;
    maskedEmail?: string;
  } {
    return sessionLogin({
      headers,
      body: { usernameOrEmail: 'demo', password: demo.password },
    }) as ReturnType<typeof firstStep>;
  }

  // 口令经邮件找回：第二步只认独立因子；用身份验证器完成一次后邮箱方式恢复
  it('offers only independent factors after an email recovery until one is used', () => {
    demo.passwordSetByEmailRecovery = true;
    const prompt = firstStep();
    expect(prompt.twoFactorMethods).toEqual(['authenticator', 'recoveryCode']);
    expect(rejectionOf(() => sendEmailCode({ headers, body: {} })).error.code).toBe(
      'Auth:TwoFactorMethodUnavailable',
    );

    completeTwoFactor({ headers, body: { code: '123456' } });
    expect(demo.passwordSetByEmailRecovery).toBe(false);
    expect(firstStep().twoFactorMethods).toContain('email');
  });

  // 只开了邮箱验证码、这次只认独立因子：一种方式都不剩，拒绝登录而不是退回单步
  it('refuses rather than signing in when no method is left for this sign-in', () => {
    demo.twoFactorEnabled = false;
    demo.recoveryCodes = [];
    demo.passwordSetByEmailRecovery = true;

    expect(
      rejectionOf(() =>
        sessionLogin({ headers, body: { usernameOrEmail: 'demo', password: demo.password } }),
      ).error.code,
    ).toBe('Auth:TwoFactorIndependentFactorRequired');
    expect(getMockSessionUserId()).toBeNull();
  });

  // 组织要求两步验证时，有身份验证器的人第二步不给邮箱验证码
  it('does not offer email codes under a requirement to holders of an authenticator', () => {
    TENANT_SETTING_VALUES.set('host:Security.RequireTwoFactor', 'true');

    expect(firstStep().twoFactorMethods).toEqual(['authenticator', 'recoveryCode']);
  });

  // 恰好一种：多给一种是校验错误，不按优先级挑
  it('rejects a second step that presents more than one kind of code', () => {
    firstStep();
    const rejected = rejectionOf(() =>
      completeTwoFactor({
        headers,
        body: { code: '123456', recoveryCode: 'mock-recovery-1' },
      }),
    );

    expect(rejected.status).toBe(400);
    expect(demo.recoveryCodes).toEqual(['mock-recovery-1']);
  });

  // 发送间隔内再发：沿用上一封，回报剩余间隔，重新进入第二步时原来的码照样能用
  it('reuses the previous sign-in code within the send interval', () => {
    // 发送间隔记在模块级状态里：时钟拨回过去，用例结束后间隔已过，不挡后面的用例
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 3_600_000);
    try {
      demo.preferredTwoFactorMethod = 'email';
      firstStep();
      sendEmailCode({ headers, body: {} });

      firstStep();
      const reused = sendEmailCode({ headers, body: {} }) as {
        retryAfterSeconds: number;
      };
      expect(reused.retryAfterSeconds).toBeGreaterThan(0);

      completeTwoFactor({ headers, body: { emailCode: '123456' } });
      expect(getMockSessionUserId()).toBe(demo.id);
    } finally {
      clock.mockRestore();
    }
  });

  // 与后端一致：成功用掉即释放发送间隔，间隔内新的一次登录可以立即发码
  it('releases the send interval once the sign-in code is used', () => {
    demo.preferredTwoFactorMethod = 'email';
    firstStep();
    sendEmailCode({ headers, body: {} });
    completeTwoFactor({ headers, body: { emailCode: '123456' } });
    setMockSessionUserId(null);

    firstStep();
    const next = sendEmailCode({ headers, body: {} }) as { retryAfterSeconds: number };
    expect(next.retryAfterSeconds).toBe(60);
    // 用掉它：发送间隔记在模块级状态里，不留给后面的用例
    completeTwoFactor({ headers, body: { emailCode: '123456' } });
  });

  // 外层剩余不足一个码的有效期时，只拒绝真正新发：t=5 首发、t=5.5 仍在发送间隔内，沿用原码、回报真实剩余，期限不变
  it('reuses the code within the send interval even when too little time is left for a new one', () => {
    const start = Date.now() - 7_200_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      demo.preferredTwoFactorMethod = 'email';
      firstStep();
      clock.mockReturnValue(start + 300_000);
      expect(
        (sendEmailCode({ headers, body: {} }) as { expiresInSeconds: number }).expiresInSeconds,
      ).toBe(300);

      clock.mockReturnValue(start + 330_000);
      const reused = sendEmailCode({ headers, body: {} }) as {
        expiresInSeconds: number;
        retryAfterSeconds: number;
      };
      expect(reused.expiresInSeconds).toBe(270);
      expect(reused.retryAfterSeconds).toBe(30);

      clock.mockReturnValue(start + 594_000);
      completeTwoFactor({ headers, body: { emailCode: '123456' } });
      expect(getMockSessionUserId()).toBe(demo.id);
    } finally {
      clock.mockRestore();
    }
  });

  // 刷新页面（Mock 模块重新初始化、内存里的邮件挑战都没了）之后：t=4 发出的码照样能完成，t=6 不再新发
  it('keeps the sent code usable after the page reloads late in the sign-in', async () => {
    const start = Date.now() - 7_200_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      demo.preferredTwoFactorMethod = 'email';
      firstStep();
      clock.mockReturnValue(start + 240_000);
      sendEmailCode({ headers, body: {} });

      clock.mockReturnValue(start + 360_000);
      vi.resetModules();
      const reloaded = await import('./auth');
      const reloadedUsers = (await import('../data/user')).USERS;
      // 用户与设置在真实页面里由 provideMock 从 sessionStorage 恢复；这里按同样的结果摆好
      Object.assign(
        reloadedUsers.find((u) => u.username === 'demo')!,
        demo,
      );
      (await import('../data/settings')).TENANT_SETTING_VALUES.set(
        'host:Security.AllowEmailTwoFactor',
        'true',
      );
      const send = reloaded.AUTH_API['POST /api/v1/auth/two-factor/email-code'] as Handler;
      const complete = reloaded.AUTH_API['POST /api/v1/auth/two-factor'] as Handler;

      expect(rejectionOf(() => send({ headers, body: {} })).error.code).toBe(
        'Auth:EmailCodeResendTooLate',
      );
      complete({ headers, body: { emailCode: '123456' } });
      expect(getMockSessionUserId()).toBe(demo.id);
    } finally {
      clock.mockRestore();
    }
  });

  // 换邮箱：邮箱验证码随之关闭，指向它的首选清除
  it('turns email codes off when the email address changes', () => {
    const profile = AUTH_API['PUT /api/v1/auth/me'] as Handler;
    const original = demo.email;
    demo.preferredTwoFactorMethod = 'email';
    setMockSessionUserId(demo.id, true);
    try {
      profile({
        headers,
        body: {
          username: demo.username,
          email: `moved.${original}`,
          currentPassword: demo.password,
        },
      });

      expect(demo.emailTwoFactorEnabled).toBe(false);
      expect(demo.preferredTwoFactorMethod).toBeUndefined();
    } finally {
      demo.email = original;
      demo.isEmailVerified = true;
    }
  });

  it('offers the methods in system order with the authenticator as default', () => {
    const prompt = firstStep();

    expect(prompt.twoFactorMethods).toEqual(['authenticator', 'email', 'recoveryCode']);
    expect(prompt.defaultTwoFactorMethod).toBe('authenticator');
    expect(prompt.maskedEmail).toContain('***@');
  });

  it('defaults to email when preferred and signs in with the sent code', () => {
    demo.preferredTwoFactorMethod = 'email';
    firstStep();
    expect(firstStep().defaultTwoFactorMethod).toBe('email');

    // 没发过码时邮箱验证码不算数：按"已失效"拒绝，不算输错
    expect(
      rejectionOf(() => completeTwoFactor({ headers, body: { emailCode: '123456' } })).error.code,
    ).toBe('Auth:EmailCodeExpired');

    sendEmailCode({ headers, body: {} });
    completeTwoFactor({ headers, body: { emailCode: '123456' } });
    expect(getMockSessionUserId()).toBe(demo.id);
  });

  // 与后端一致：只开了邮箱验证码的人交来的身份验证器验证码不认
  it('rejects an authenticator code from an account with only email codes', () => {
    demo.twoFactorEnabled = false;
    demo.recoveryCodes = [];
    const prompt = firstStep();
    expect(prompt.twoFactorMethods).toEqual(['email']);

    expect(
      rejectionOf(() => completeTwoFactor({ headers, body: { code: '123456' } })).error.code,
    ).toBe('Auth:TwoFactorCodeInvalid');
    expect(getMockSessionUserId()).toBeNull();
  });

  // 启用邮箱验证码的确认码过期后不再算数，与后端同样是 Auth:EmailCodeInvalid
  it('rejects an expired confirmation code when turning email codes on', () => {
    const beginSetup = AUTH_API['POST /api/v1/auth/me/two-factor/email/setup'] as Handler;
    const enable = AUTH_API['POST /api/v1/auth/me/two-factor/email/enable'] as Handler;
    demo.emailTwoFactorEnabled = false;
    setMockSessionUserId(demo.id, true);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const { challengeId, expiresInSeconds } = beginSetup({
        headers,
        body: { password: demo.password },
      }) as { challengeId: string; expiresInSeconds: number };

      clock.mockReturnValue(now + expiresInSeconds * 1000);
      expect(
        rejectionOf(() => enable({ headers, body: { challengeId, code: '123456' } })).error.code,
      ).toBe('Auth:EmailCodeInvalid');
      expect(demo.emailTwoFactorEnabled).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it('stops offering email once the organization disallows it', () => {
    TENANT_SETTING_VALUES.delete('host:Security.AllowEmailTwoFactor');
    const prompt = firstStep();

    expect(prompt.twoFactorMethods).toEqual(['authenticator', 'recoveryCode']);
    expect(rejectionOf(() => sendEmailCode({ headers, body: {} })).error.code).toBe(
      'Auth:TwoFactorMethodUnavailable',
    );
  });
});

/**
 * 敏感操作二次验证与后端同一组可观察规则：请求体不带证明，只看会话。有第二因子时要求有效期内的多因素会话
 * （否则 403 `Auth:RecentVerificationRequired`，二次验证后重发即通过）；没有第二因子时只看认证时刻，
 * 超出时有口令的 `Auth:ReauthenticationRequired`（口令确认后通过），没有口令的 `Auth:SignInAgainRequired`。
 */
describe('mock recent verification', () => {
  const profile = AUTH_API['PUT /api/v1/auth/me'] as Handler;
  const beginSetup = AUTH_API['POST /api/v1/auth/me/two-factor/setup'] as Handler;
  const disable = AUTH_API['POST /api/v1/auth/me/two-factor/disable'] as Handler;
  const stepUpMethods = AUTH_API['GET /api/v1/auth/step-up'] as Handler;
  const stepUp = AUTH_API['POST /api/v1/auth/step-up'] as Handler;
  const verifyPassword = AUTH_API['POST /api/v1/auth/me/reauthentication/password'] as Handler;
  const demo = USERS.find((u) => u.username === 'demo')!;
  const admin = USERS.find((u) => u.username === 'admin')!;
  const snapshot = { ...demo };
  const adminEmail = admin.email;

  beforeEach(() => {
    setMockSessionUserId(demo.id, true);
    demo.twoFactorEnabled = true;
    demo.recoveryCodes = ['mock-recovery-1'];
  });

  afterEach(() => {
    setMockSessionUserId(null);
    TENANT_SETTING_VALUES.delete('host:Security.RecentVerification.Enabled');
    TENANT_SETTING_VALUES.delete('host:Security.RecentVerification.WindowMinutes');
    Object.assign(demo, snapshot, { recoveryCodes: [...(snapshot.recoveryCodes ?? [])] });
    admin.email = adminEmail;
  });

  function emailChange(user: MockUser = demo) {
    return { body: { username: user.username, email: `${user.username}@new.example.com` } };
  }

  it('lets a recent multi-factor session change the email', () => {
    profile(emailChange());

    expect(demo.email).toBe('demo@new.example.com');
  });

  // 记住设备免第二步得到的单因素会话：有第二因子就要求二次验证，验证后同一会话直接通过
  it('asks a single-factor session to step up, then lets the replay through', () => {
    setMockSessionUserId(demo.id);

    const required = rejectionOf(() => profile(emailChange()));
    expect(required.status).toBe(403);
    expect(required.error.code).toBe('Auth:RecentVerificationRequired');
    expect(demo.email).toBe(snapshot.email);

    expect(stepUpMethods({ headers: new HttpHeaders() })).toMatchObject({
      twoFactorMethods: ['authenticator', 'recoveryCode'],
    });
    expect(
      rejectionOf(() => stepUp({ headers: new HttpHeaders(), body: { code: '000000' } })).error
        .code,
    ).toBe('Auth:TwoFactorCodeInvalid');
    stepUp({ headers: new HttpHeaders(), body: { code: '123456' } });

    profile(emailChange());
    expect(demo.email).toBe('demo@new.example.com');
  });

  it('asks a multi-factor session again once the window has passed', () => {
    expireMockSessionAuthentication();

    expect(rejectionOf(() => profile(emailChange())).error.code).toBe(
      'Auth:RecentVerificationRequired',
    );
  });

  // 有效期取设置：改成 1 分钟后下一次判定就按 1 分钟
  it('follows the configured window without a restart', () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      setMockSessionUserId(demo.id, true);
      clock.mockReturnValue(now + 2 * 60_000);
      expect(beginSetup({})).toHaveProperty('setupId');

      TENANT_SETTING_VALUES.set('host:Security.RecentVerification.WindowMinutes', '1');
      expect(rejectionOf(() => beginSetup({})).error.code).toBe('Auth:RecentVerificationRequired');
    } finally {
      clock.mockRestore();
    }
  });

  // 开关只管"管理他人"：本人账户安全始终要求
  it('keeps asking for own account security when the switch is off', () => {
    TENANT_SETTING_VALUES.set('host:Security.RecentVerification.Enabled', 'false');
    setMockSessionUserId(demo.id);

    expect(() => ensureMockRecentVerification(demo)).not.toThrow();
    expect(rejectionOf(() => ensureMockRecentVerification(demo, true)).error.code).toBe(
      'Auth:RecentVerificationRequired',
    );
  });

  // 没有第二因子：有效期内放行；超出时只给口令，口令确认刷新认证时刻（仍是单因素）
  it('asks an account without a second factor for its password once the window has passed', () => {
    setMockSessionUserId(admin.id);
    profile(emailChange(admin));
    expect(admin.email).toBe('admin@new.example.com');

    admin.email = adminEmail;
    expireMockSessionAuthentication();
    expect(rejectionOf(() => profile(emailChange(admin))).error.code).toBe(
      'Auth:ReauthenticationRequired',
    );
    expect(rejectionOf(() => verifyPassword({ body: { password: 'wrong' } })).error.code).toBe(
      'Security:CurrentPasswordIncorrect',
    );
    verifyPassword({ body: { password: admin.password } });

    profile(emailChange(admin));
    expect(admin.email).toBe('admin@new.example.com');
  });

  it('asks an account without a password or a second factor to sign in again', () => {
    const passwordless = {
      ...admin,
      id: 'mock-passwordless',
      password: undefined,
      twoFactorEnabled: false,
      passkeys: [],
      emailTwoFactorEnabled: false,
    } as MockUser;
    USERS.push(passwordless);
    onTestFinished(() => {
      USERS.splice(USERS.indexOf(passwordless), 1);
    });
    setMockSessionUserId(passwordless.id);
    expireMockSessionAuthentication();

    expect(rejectionOf(() => ensureMockRecentVerification(passwordless, true)).error.code).toBe(
      'Auth:SignInAgainRequired',
    );
  });

  // 换绑与停用要求近期多因素，不再在请求体里出示验证码
  it('replaces and turns off the authenticator on a recent multi-factor session only', () => {
    expect(beginSetup({})).toHaveProperty('setupId');

    setMockSessionUserId(demo.id);
    expect(rejectionOf(() => disable({})).error.code).toBe('Auth:RecentVerificationRequired');
    expect(demo.twoFactorEnabled).toBe(true);

    setMockSessionUserId(demo.id, true);
    disable({});
    expect(demo.twoFactorEnabled).toBe(false);
  });

  // 登记第一个因子：认证时刻在有效期内即可，不要求多因素；超出时要求重新登录
  it('lets a recent session enroll the first factor and asks a stale one to sign in again', () => {
    setMockSessionUserId(admin.id);
    expect(beginSetup({})).toHaveProperty('setupId');

    expireMockSessionAuthentication();
    expect(rejectionOf(() => beginSetup({})).error.code).toBe('Auth:SignInAgainRequired');
  });
});

describe('mock external link completion', () => {
  const complete = AUTH_API['POST /api/v1/auth/external/:provider/link/complete'] as Handler;
  const links = AUTH_API['GET /api/v1/auth/external/links'] as () => {
    providers: { provider: string; link: { id: string } | null }[];
  };
  const unlink = AUTH_API['DELETE /api/v1/auth/external/links/:id'] as Handler;

  afterEach(() => setMockSessionUserId(null));

  it('requires a session', () => {
    setMockSessionUserId(null);

    expect(rejectionOf(() => complete({ params: { provider: 'google' } })).status).toBe(401);
  });

  it('rejects an unconfigured provider as an invalid intent and a second link with 409', () => {
    setMockSessionUserId('user_admin');

    const unknown = rejectionOf(() => complete({ params: { provider: 'gitlab' } }));
    expect(unknown.status).toBe(400);
    expect(unknown.error.code).toBe('ExternalAuth:InvalidState');

    const duplicate = rejectionOf(() => complete({ params: { provider: 'github' } }));
    expect(duplicate.status).toBe(409);
    expect(duplicate.error.code).toBe('ExternalAuth:ProviderAlreadyLinked');
  });

  it('links the provider so the bindings list shows it', () => {
    setMockSessionUserId('user_admin');

    complete({ params: { provider: 'google' } });

    const google = links().providers.find((item) => item.provider === 'google');
    expect(google?.link).not.toBeNull();
    unlink({ params: { id: google!.link!.id } });
  });

  it('asks a stale session to confirm before linking and links after the password check', () => {
    const admin = USERS.find((u) => u.id === 'user_admin')!;
    const verifyPassword = AUTH_API['POST /api/v1/auth/me/reauthentication/password'] as Handler;
    setMockSessionUserId(admin.id);
    expireMockSessionAuthentication();

    expect(rejectionOf(() => complete({ params: { provider: 'google' } })).error.code).toBe(
      'Auth:ReauthenticationRequired',
    );
    verifyPassword({ body: { password: admin.password } });
    complete({ params: { provider: 'google' } });

    const google = links().providers.find((item) => item.provider === 'google');
    expect(google?.link).not.toBeNull();
    // 解绑同样要求近期验证，确认之前绑定不变
    expireMockSessionAuthentication();
    expect(rejectionOf(() => unlink({ params: { id: google!.link!.id } })).error.code).toBe(
      'Auth:ReauthenticationRequired',
    );
    verifyPassword({ body: { password: admin.password } });
    unlink({ params: { id: google!.link!.id } });
    expect(links().providers.find((item) => item.provider === 'google')?.link).toBeNull();
  });
});

/** 只经外部登录建立的账号（octo）：没有口令、已开两步验证。 */
describe('mock passwordless account', () => {
  const setPassword = AUTH_API['POST /api/v1/auth/me/password'] as Handler;
  const unlink = AUTH_API['DELETE /api/v1/auth/external/links/:id'] as Handler;
  const disable = AUTH_API['POST /api/v1/auth/me/two-factor/disable'] as Handler;
  const callback = AUTH_API['POST /api/v1/auth/external/:provider/complete'] as Handler;
  const me = AUTH_API['GET /api/v1/auth/me'] as Handler;
  const octo = USERS.find((u) => u.id === 'user_octo')!;
  const password = 'First!Passw0rd';

  beforeEach(() => setMockSessionUserId(octo.id, true));

  afterEach(() => {
    setMockSessionUserId(null);
    octo.password = undefined;
    octo.twoFactorEnabled = true;
  });

  it('signs in from Google into the second step and reports no password', () => {
    setMockSessionUserId(null);

    const result = callback({ params: { provider: 'google' }, headers: new HttpHeaders() }) as {
      requiresTwoFactor?: boolean;
    };
    expect(result.requiresTwoFactor).toBe(true);
    expect(getMockSessionUserId()).toBeNull();

    setMockSessionUserId(octo.id);
    expect(me({})).toMatchObject({ hasPassword: false, isTwoFactorEnabled: true });
  });

  // 刚完成外部登录（含第二步）的会话可以直接设置；超出有效期时要求二次验证（账号没有口令可出示）
  it('sets a first password on a recent session and asks a stale one to step up', () => {
    expireMockSessionAuthentication();
    const body = { newPassword: password, confirmPassword: password };

    expect(rejectionOf(() => setPassword({ body })).error.code).toBe(
      'Auth:RecentVerificationRequired',
    );
    setMockSessionUserId(octo.id, true);
    setPassword({ body });
    expect(octo.password).toBe(password);

    const again = rejectionOf(() => setPassword({ body }));
    expect(again.status).toBe(409);
    expect(again.error.code).toBe('Security:PasswordAlreadySet');
  });

  it('keeps the only sign-in method and confirms identity before unlinking', () => {
    const only = rejectionOf(() => unlink({ params: { id: 'mock-link-github' } }));
    expect(only.status).toBe(409);
    expect(only.error.code).toBe('ExternalAuth:LastSignInMethod');

    // 不存在或不属于本人的绑定幂等成功
    expect(unlink({ params: { id: 'missing' } })).toBeUndefined();
  });

  it('turns off two-factor on a recent multi-factor session without a password', () => {
    disable({});
    expect(octo.twoFactorEnabled).toBe(false);
  });
});

/** 组织"要求两步验证"与后端同口径：当前用户的受限标记每次按设置与本人状态得出，开关一改下一次读取即反映。 */
describe('mock two-factor requirement', () => {
  const me = AUTH_API['GET /api/v1/auth/me'] as Handler;
  const alice = USERS.find((u) => !u.isSuperAdmin && u.password && u.twoFactorEnabled !== true)!;
  const key = 'host:Security.RequireTwoFactor';

  beforeEach(() => setMockSessionUserId(alice.id));

  afterEach(() => {
    TENANT_SETTING_VALUES.delete(key);
    alice.twoFactorEnabled = undefined;
    setMockSessionUserId(null);
  });

  it('follows the setting and the user state on every read', () => {
    expect(me({})).toMatchObject({ twoFactorSetupRequired: false });

    TENANT_SETTING_VALUES.set(key, 'true');
    expect(me({})).toMatchObject({ twoFactorSetupRequired: true });

    alice.twoFactorEnabled = true;
    expect(me({})).toMatchObject({ twoFactorSetupRequired: false });

    alice.twoFactorEnabled = undefined;
    TENANT_SETTING_VALUES.delete(key);
    expect(me({})).toMatchObject({ twoFactorSetupRequired: false });
  });
});

/** 找回密码：响应不承认邮箱是否对应账号；挑战绑定用户与安全版本，一次改密后其余挑战作废。 */
describe('mock password reset', () => {
  const send = AUTH_API['POST /api/v1/auth/password-reset/send-code'] as Handler;
  const reset = AUTH_API['POST /api/v1/auth/password-reset'] as Handler;
  const captcha = AUTH_API['GET /api/v1/auth/captcha'] as () => {
    captchaToken: string;
    captchaImageBase64: string;
  };
  let users: MockUser[];
  let demo: MockUser;
  // 发送间隔与日额度按地址记在模块里：每个用例从一个相隔两天的时刻开始，互不占用配额
  let day = 0;

  beforeEach(() => {
    users = USERS.map((user) => ({ ...user }));
    demo = USERS.find((u) => u.username === 'demo')!;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2030, 0, 1) + ++day * 2 * 86_400_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    USERS.length = 0;
    USERS.push(...users);
  });

  /** 发码：从验证码图片里读出文字，模拟用户照图输入。 */
  function sendCode(email: string): { challengeId: string } {
    const { captchaToken, captchaImageBase64 } = captcha();
    const svg = atob(captchaImageBase64.split(',')[1]);
    const captchaCode = /<text[^>]*>([^<]+)<\/text>/.exec(svg)![1];
    return send({ headers: new HttpHeaders(), body: { email, captchaToken, captchaCode } }) as {
      challengeId: string;
    };
  }

  function resetWith(challengeId: string, email: string, newPassword = 'Recovered@123456') {
    return reset({
      headers: new HttpHeaders(),
      body: { email, challengeId, code: '123456', newPassword },
    });
  }

  it('answers an unknown email exactly like a known one, but its code never works', () => {
    const unknown = sendCode('nobody@example.com');

    expect(Object.keys(unknown).sort()).toEqual(
      ['challengeId', 'expiresInSeconds', 'retryAfterSeconds'].sort(),
    );
    expect(rejectionOf(() => resetWith(unknown.challengeId, 'nobody@example.com')).error.code).toBe(
      'Auth:EmailCodeInvalid',
    );
  });

  it('resets the password of a verified account with the emailed code', () => {
    const { challengeId } = sendCode(demo.email);

    resetWith(challengeId, demo.email);

    expect(demo.password).toBe('Recovered@123456');
  });

  it('releases a temporary lockout once the password is recovered', () => {
    demo.lockoutEnd = new Date(Date.now() + 30 * 60_000).toISOString();
    const { challengeId } = sendCode(demo.email);

    resetWith(challengeId, demo.email);

    expect(demo.lockoutEnd).toBeUndefined();
  });

  // 与后端轮换 SecurityStamp 一致：哪怕设回同一个口令，另一份挑战也随之作废
  it('voids the other outstanding challenge once one of them succeeds', () => {
    demo.password = 'Same@1234567890';
    const first = sendCode(demo.email);
    vi.setSystemTime(Date.now() + 61_000); // 过了发送间隔
    const second = sendCode(demo.email);

    resetWith(first.challengeId, demo.email, 'Same@1234567890');

    expect(
      rejectionOf(() => resetWith(second.challengeId, demo.email, 'Another@123456')).error.code,
    ).toBe('Auth:EmailCodeInvalid');
  });

  it('does not send a usable code to an unverified or administrator-locked account', () => {
    demo.isEmailVerified = false;
    const unverified = sendCode(demo.email);
    expect(rejectionOf(() => resetWith(unverified.challengeId, demo.email)).error.code).toBe(
      'Auth:EmailCodeInvalid',
    );

    demo.isEmailVerified = true;
    demo.lockoutEnd = null;
    vi.setSystemTime(Date.now() + 61_000);
    const locked = sendCode(demo.email);
    expect(rejectionOf(() => resetWith(locked.challengeId, demo.email)).error.code).toBe(
      'Auth:EmailCodeInvalid',
    );
  });

  it('stops sending after ten codes in the same day for one address', () => {
    for (let i = 0; i < 10; i++) {
      sendCode('nobody@example.com');
      vi.setSystemTime(Date.now() + 61_000);
    }

    expect(rejectionOf(() => sendCode('nobody@example.com')).status).toBe(429);
  });
});
/**
 * 通行密钥：Mock 只记浏览器交回的凭据 Id，不校验签名；挑战只认最近一次、只用一次，
 * 凭据只认已登记且（第二步、确认身份时）属于本人的。
 */
describe('mock passkeys', () => {
  const securityConfig = AUTH_API['GET /api/v1/auth/security-config'] as Handler;
  const status = AUTH_API['GET /api/v1/auth/me/two-factor'] as Handler;
  const me = AUTH_API['GET /api/v1/auth/me'] as Handler;
  const beginRegistration = AUTH_API['POST /api/v1/auth/me/two-factor/passkeys/options'] as Handler;
  const completeRegistration = AUTH_API['POST /api/v1/auth/me/two-factor/passkeys'] as Handler;
  const rename = AUTH_API['PUT /api/v1/auth/me/two-factor/passkeys/:id/name'] as Handler;
  const remove = AUTH_API['POST /api/v1/auth/me/two-factor/passkeys/:id/remove'] as Handler;
  const stepUpMethods = AUTH_API['GET /api/v1/auth/step-up'] as Handler;
  const stepUpOptions = AUTH_API['POST /api/v1/auth/step-up/passkey-options'] as Handler;
  const stepUp = AUTH_API['POST /api/v1/auth/step-up'] as Handler;
  const regenerate = AUTH_API['POST /api/v1/auth/me/two-factor/recovery-codes'] as Handler;
  const signInOptions = AUTH_API['POST /api/v1/auth/passkey-login/options'] as Handler;
  const signIn = AUTH_API['POST /api/v1/auth/passkey-login'] as Handler;
  const sessionLogin = AUTH_API['POST /api/v1/auth/session-login'] as Handler;
  const twoFactorOptions = AUTH_API['POST /api/v1/auth/two-factor/passkey-options'] as Handler;
  const completeTwoFactor = AUTH_API['POST /api/v1/auth/two-factor'] as Handler;
  const profile = AUTH_API['PUT /api/v1/auth/me'] as Handler;
  const headers = new HttpHeaders();
  const zihang = USERS.find((u) => u.username === 'zihang')!;
  const jiayi = USERS.find((u) => u.username === 'jiayi.lin')!;
  let snapshot: MockUser[];

  beforeEach(() => {
    snapshot = structuredClone(USERS);
    // 已有身份验证器：登记、删除通行密钥都要求近期多因素
    setMockSessionUserId(zihang.id, true);
  });

  // 原地复原：其他用例组持有的是这些用户对象本身
  afterEach(() => {
    setMockSessionUserId(null);
    USERS.forEach((item, index) => {
      for (const key of Object.keys(item)) {
        delete (item as unknown as Record<string, unknown>)[key];
      }
      Object.assign(item, snapshot[index]);
    });
    TENANT_SETTING_VALUES.delete('host:Security.RequireTwoFactor');
  });

  function user(id: string): MockUser {
    return USERS.find((u) => u.id === id)!;
  }

  function encode(value: string | number[]): string {
    const bytes =
      typeof value === 'string' ? new TextEncoder().encode(value) : Uint8Array.from(value);
    return toBase64Url(bytes);
  }

  function clientData(type: string, challenge: string): string {
    return encode(JSON.stringify({ type, challenge, origin: 'http://localhost:4200' }));
  }

  /** 浏览器 `create()` 交回的凭据：证明对象里只放 Mock 要读的 `authData`（标志位在第 33 字节）。 */
  function attestation(id: string, challenge: string, flags = 0x05 | 0x08 | 0x10) {
    const authData = Array.from({ length: 37 }, (_, i) => (i === 32 ? flags : 0));
    const key = (text: string) => [0x60 + text.length, ...new TextEncoder().encode(text)];
    const attestationObject = [
      0xa3,
      ...key('fmt'),
      ...key('none'),
      ...key('attStmt'),
      0xa0,
      ...key('authData'),
      0x58,
      authData.length,
      ...authData,
    ];
    return {
      id,
      rawId: id,
      type: 'public-key',
      response: {
        clientDataJSON: clientData('webauthn.create', challenge),
        attestationObject: encode(attestationObject),
        transports: ['internal'],
      },
      clientExtensionResults: {},
    };
  }

  function assertion(id: string, challenge: string) {
    return {
      id,
      rawId: id,
      type: 'public-key',
      response: {
        clientDataJSON: clientData('webauthn.get', challenge),
        authenticatorData: encode('auth-data'),
        signature: encode('signature'),
        userHandle: null,
      },
      clientExtensionResults: {},
    };
  }

  function challengeOf(result: unknown): string {
    return (result as { options: { challenge: string } }).options.challenge;
  }

  function register(id: string, name = 'macOS · Chrome') {
    const challenge = challengeOf(beginRegistration({ body: {} }));
    return completeRegistration({ body: { credential: attestation(id, challenge), name } }) as {
      passkey: { id: string; isBackupEligible: boolean; isBackedUp: boolean };
      recoveryCodes: string[];
    };
  }

  it('tells the sign-in page that passkeys are available', () => {
    expect(securityConfig({ headers })).toMatchObject({ passkeysAvailable: true });
  });

  it('registers the first passkey with recovery codes and reports it everywhere', () => {
    const options = beginRegistration({ body: {} }) as {
      options: { excludeCredentials: unknown[]; authenticatorSelection: unknown };
    };
    expect(options.options.excludeCredentials).toEqual([]);
    expect(options.options.authenticatorSelection).toMatchObject({ userVerification: 'required' });

    const result = completeRegistration({
      body: { credential: attestation('cred-a', challengeOf(options)), name: ' My laptop ' },
    }) as ReturnType<typeof register>;

    expect(result.recoveryCodes).toHaveLength(10);
    expect(result.passkey).toMatchObject({ isBackupEligible: true, isBackedUp: true });
    expect(status({})).toMatchObject({
      enabled: false,
      passkeysAvailable: true,
      recoveryCodesLeft: 10,
      defaultMethod: 'passkey',
      passkeys: [expect.objectContaining({ name: 'My laptop', lastUsedTime: null })],
    });
    expect(me({})).toMatchObject({ hasPasskeys: true, isTwoFactorEnabled: false });

    // 第二把不再发恢复码，排除列表里有第一把
    const again = beginRegistration({ body: {} }) as { options: { excludeCredentials: unknown[] } };
    expect(again.options.excludeCredentials).toEqual([{ type: 'public-key', id: 'cred-a' }]);
    const second = completeRegistration({
      body: { credential: attestation('cred-b', challengeOf(again), 0x05), name: 'Key' },
    }) as ReturnType<typeof register>;
    expect(second.recoveryCodes).toEqual([]);
    expect(second.passkey).toMatchObject({ isBackupEligible: false, isBackedUp: false });
  });

  it('accepts each registration challenge once and rejects a credential already registered', () => {
    register('cred-a');

    const challenge = challengeOf(beginRegistration({ body: {} }));
    expect(
      rejectionOf(() =>
        completeRegistration({ body: { credential: attestation('cred-a', challenge), name: 'x' } }),
      ).error.code,
    ).toBe('Auth:PasskeyAlreadyRegistered');
    // 挑战已经用掉：同一份选项不能再完成一次
    expect(
      rejectionOf(() =>
        completeRegistration({ body: { credential: attestation('cred-c', challenge), name: 'x' } }),
      ).error.code,
    ).toBe('Auth:PasskeyCeremonyExpired');

    // 取了新的选项，交回的却是旧挑战
    beginRegistration({ body: {} });
    expect(
      rejectionOf(() =>
        completeRegistration({ body: { credential: attestation('cred-c', 'stale'), name: 'x' } }),
      ).error.code,
    ).toBe('Auth:PasskeyVerificationFailed');
  });

  // 登记第一个因子只看认证时刻：超出有效期时要求重新登录，重新登录后即可登记
  it('asks a stale session to sign in again before registering the first passkey', () => {
    expireMockSessionAuthentication();

    expect(rejectionOf(() => beginRegistration({ body: {} })).error.code).toBe(
      'Auth:SignInAgainRequired',
    );
    setMockSessionUserId(zihang.id);
    expect(challengeOf(beginRegistration({ body: {} }))).toBeTruthy();
  });

  it('signs in without a password from a registered passkey, once per ceremony', () => {
    register('cred-a');
    setMockSessionUserId(null);

    const options = signInOptions({ headers }) as {
      options: { challenge: string };
      ceremony: string;
    };
    const attempt = (id: string) =>
      rejectionOf(() =>
        signIn({
          headers,
          body: {
            ceremony: options.ceremony,
            credential: assertion(id, options.options.challenge),
          },
        }),
      ).error.code;
    expect(attempt('nobody')).toBe('Auth:PasskeyVerificationFailed');
    // 仪式只认一次：用过（哪怕失败）之后同一份选项不能再完成
    expect(attempt('cred-a')).toBe('Auth:PasskeyCeremonyExpired');

    const fresh = signInOptions({ headers }) as {
      options: { challenge: string };
      ceremony: string;
    };
    signIn({
      headers,
      body: { ceremony: fresh.ceremony, credential: assertion('cred-a', fresh.options.challenge) },
    });

    expect(getMockSessionUserId()).toBe(zihang.id);
    expect(user(zihang.id).passkeys![0]!.lastUsedTime).toBeTruthy();
  });

  it('rejects an unknown credential and a disabled account at passwordless sign-in', () => {
    register('cred-a');
    setMockSessionUserId(null);

    let options = signInOptions({ headers }) as {
      options: { challenge: string };
      ceremony: string;
    };
    expect(
      rejectionOf(() =>
        signIn({
          headers,
          body: {
            ceremony: options.ceremony,
            credential: assertion('unknown', options.options.challenge),
          },
        }),
      ).error.code,
    ).toBe('Auth:PasskeyVerificationFailed');

    user(zihang.id).isActive = false;
    options = signInOptions({ headers }) as { options: { challenge: string }; ceremony: string };
    const error = rejectionOf(() =>
      signIn({
        headers,
        body: {
          ceremony: options.ceremony,
          credential: assertion('cred-a', options.options.challenge),
        },
      }),
    );
    expect(error.status).toBe(401);
    expect(error.error.code).toBe('Auth:UserDisabled');
    expect(getMockSessionUserId()).toBeNull();
  });

  it('offers the passkey first at the second step and accepts only this user’s passkey', () => {
    register('cred-a');
    user(zihang.id).twoFactorEnabled = true;
    setMockSessionUserId(jiayi.id);
    register('cred-jiayi');
    setMockSessionUserId(null);

    const first = sessionLogin({
      headers,
      body: { usernameOrEmail: 'zihang', password: zihang.password },
    }) as { twoFactorMethods: string[]; defaultTwoFactorMethod: string };
    expect(first.twoFactorMethods).toEqual(['passkey', 'authenticator', 'recoveryCode']);
    expect(first.defaultTwoFactorMethod).toBe('passkey');

    // 还没取过选项：不算猜错
    expect(
      rejectionOf(() => completeTwoFactor({ headers, body: { passkey: assertion('cred-a', 'x') } }))
        .error.code,
    ).toBe('Auth:PasskeyCeremonyExpired');

    const challenge = challengeOf(twoFactorOptions({ headers, body: {} }));
    expect(
      rejectionOf(() =>
        completeTwoFactor({
          headers,
          body: { passkey: assertion('cred-jiayi', challenge) },
        }),
      ).error.code,
    ).toBe('Auth:PasskeyVerificationFailed');

    completeTwoFactor({ headers, body: { passkey: assertion('cred-a', challenge) } });
    expect(getMockSessionUserId()).toBe(zihang.id);
  });

  it('rejects a second step that presents a passkey together with a code', () => {
    register('cred-a');
    setMockSessionUserId(null);
    sessionLogin({ headers, body: { usernameOrEmail: 'zihang', password: zihang.password } });

    const error = rejectionOf(() =>
      completeTwoFactor({
        headers,
        body: { code: '123456', passkey: assertion('cred-a', 'x') },
      }),
    );
    expect(error.status).toBe(400);
    expect(error.error.code).toBeUndefined();
  });

  // 已有通行密钥的单因素会话：敏感操作要求二次验证，用通行密钥验证后同一会话直接通过
  it('steps up with a passkey for any operation that needs it', () => {
    register('cred-a');
    setMockSessionUserId(zihang.id);
    const change = () =>
      profile({ body: { username: zihang.username, email: 'zihang@new.example.com' } });

    expect(rejectionOf(change).error.code).toBe('Auth:RecentVerificationRequired');
    expect(stepUpMethods({ headers })).toMatchObject({ defaultTwoFactorMethod: 'passkey' });
    const challenge = challengeOf(stepUpOptions({ headers }));
    expect(
      rejectionOf(() => stepUp({ headers, body: { passkey: assertion('cred-other', challenge) } }))
        .error.code,
    ).toBe('Auth:PasskeyVerificationFailed');

    stepUp({
      headers,
      body: { passkey: assertion('cred-a', challengeOf(stepUpOptions({ headers }))) },
    });
    change();
    expect(user(zihang.id).email).toBe('zihang@new.example.com');
  });

  it('renames a passkey and validates the name', () => {
    const { passkey } = register('cred-a');

    expect(rename({ params: { id: passkey.id }, body: { name: 'Work laptop' } })).toMatchObject({
      name: 'Work laptop',
    });
    expect(
      rejectionOf(() => rename({ params: { id: passkey.id }, body: { name: ' ' } })).status,
    ).toBe(400);
    expect(
      rejectionOf(() => rename({ params: { id: 'missing' }, body: { name: 'x' } })).error.code,
    ).toBe('Auth:PasskeyNotFound');
  });

  it('voids the recovery codes and the preference with the last independent factor', () => {
    const { passkey } = register('cred-a');
    AUTH_API['PUT /api/v1/auth/me/two-factor/preferred-method']({
      body: { method: 'passkey' },
    } as never);
    setMockSessionUserId(zihang.id, true);

    remove({ params: { id: passkey.id } });

    expect(status({})).toMatchObject({ passkeys: [], recoveryCodesLeft: 0, defaultMethod: null });
    expect(user(zihang.id).preferredTwoFactorMethod).toBeUndefined();
  });

  // 受限会话（组织要求两步验证、本人还没有独立因子）登记一把通行密钥即解除限制，并拿到恢复码
  it('lifts a restricted session once the first passkey is registered', () => {
    TENANT_SETTING_VALUES.set('host:Security.RequireTwoFactor', 'true');
    expect(me({})).toMatchObject({ twoFactorSetupRequired: true });

    const { recoveryCodes } = register('cred-a');

    expect(recoveryCodes).toHaveLength(10);
    expect(me({})).toMatchObject({ twoFactorSetupRequired: false, hasPasskeys: true });
  });

  it('keeps the last passkey where the organization requires two-factor authentication', () => {
    const { passkey } = register('cred-a');
    TENANT_SETTING_VALUES.set('host:Security.RequireTwoFactor', 'true');
    setMockSessionUserId(zihang.id, true);

    const error = rejectionOf(() => remove({ params: { id: passkey.id } }));

    expect(error.status).toBe(403);
    expect(error.error.code).toBe('Auth:TwoFactorRequiredByPolicy');
    expect(me({})).toMatchObject({ hasPasskeys: true, twoFactorSetupRequired: false });
  });

  // 只有通行密钥的账号重新生成恢复码：要求近期多因素，不在请求体里出示证明
  it('regenerates recovery codes for an account without an authenticator after a step-up', () => {
    register('cred-a');
    user(zihang.id).recoveryCodes = ['one-left'];
    // 单因素会话（如记住设备免第二步）：先要求二次验证
    setMockSessionUserId(zihang.id);

    expect(rejectionOf(() => regenerate({})).error.code).toBe('Auth:RecentVerificationRequired');
    stepUpMethods({ headers });
    stepUp({
      headers,
      body: { passkey: assertion('cred-a', challengeOf(stepUpOptions({ headers }))) },
    });
    const result = regenerate({}) as { recoveryCodes: string[] };

    expect(result.recoveryCodes).toHaveLength(10);
  });
});

/** 二次验证（OIDC 二次验证页与确认身份对话框共用）：要求已登录，方式与校验沿用登录第二步；通过后会话仍是本人。 */
describe('mock step-up', () => {
  const methods = AUTH_API['GET /api/v1/auth/step-up'] as Handler;
  const stepUp = AUTH_API['POST /api/v1/auth/step-up'] as Handler;
  const demo = USERS.find((u) => u.username === 'demo')!;
  const headers = new HttpHeaders();

  beforeEach(() => {
    demo.twoFactorEnabled = true;
    setMockSessionUserId(demo.id);
  });

  afterEach(() => {
    setMockSessionUserId(null);
    demo.twoFactorEnabled = false;
  });

  it('requires a session', () => {
    setMockSessionUserId(null);

    expect(rejectionOf(() => methods({ headers })).status).toBe(401);
  });

  it('verifies a second factor and keeps the same user signed in', () => {
    const context = methods({ headers }) as {
      defaultTwoFactorMethod: string;
      rememberDeviceDays: number;
    };
    expect(context.defaultTwoFactorMethod).toBe('authenticator');
    expect(context.rememberDeviceDays).toBe(0);

    expect(rejectionOf(() => stepUp({ headers, body: { code: '000000' } })).error.code).toBe(
      'Auth:TwoFactorCodeInvalid',
    );
    stepUp({ headers, body: { code: '123456' } });

    expect(getMockSessionUserId()).toBe(demo.id);
  });
});
