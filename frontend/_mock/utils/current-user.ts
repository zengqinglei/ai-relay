import { fromBase64Url, toBase64Url } from '../../src/app/core/webauthn/webauthn';
import { MockException } from '../core/models';
import { TENANT_SETTING_VALUES } from '../data/settings';
import { MOCK_PASSKEYS_AVAILABLE, MockPasskey, MockUser, USERS } from '../data/user';

// Mock 会话状态存在当前页面的 sessionStorage，刷新保持登录；用户数据同样存本页（见 data/user.ts），其余业务数据在页面内存里，重新加载即回到初始数据。
// 新页面的初始存储取决于浏览器：独立新开的页面为空（未登录），保留 opener 打开的页面会复制来源页的存储，
// 此后各页的会话互不影响（见 docs/standards/coding-frontend.md「Mock」）。每次都读存储、不在模块里缓存，存储是唯一来源。
const MOCK_SESSION_STORAGE_KEY = 'mock_session_user_id';
const MOCK_SESSION_TENANT_STORAGE_KEY = 'mock_session_tenant_key';
const MOCK_SESSION_SUBJECT_STORAGE_KEY = 'mock_session_subject_id';
/** 会话建立（登录）的时刻，对应真实会话的认证时间；确认身份按它判断"刚认证过"。 */
const MOCK_SESSION_AUTH_TIME_STORAGE_KEY = 'mock_session_auth_time';
/** 会话是否经过第二因子（对应真实会话 Cookie 的 `amr=mfa`）；近期验证只认它。 */
const MOCK_SESSION_MFA_STORAGE_KEY = 'mock_session_mfa';

/**
 * 建立（或结束）会话；认证时刻记为此刻。`multiFactor` 表示这次经过了第二因子（登录第二步、免口令通行密钥、
 * 二次验证），口令登录与记住设备免第二步得到的是单因素会话。
 */
export function setMockSessionUserId(id: string | null, multiFactor = false) {
  if (id) {
    sessionStorage.setItem(MOCK_SESSION_STORAGE_KEY, id);
    sessionStorage.setItem(MOCK_SESSION_AUTH_TIME_STORAGE_KEY, String(Date.now()));
    sessionStorage.setItem(MOCK_SESSION_MFA_STORAGE_KEY, String(multiFactor));
  } else {
    sessionStorage.removeItem(MOCK_SESSION_STORAGE_KEY);
    sessionStorage.removeItem(MOCK_SESSION_AUTH_TIME_STORAGE_KEY);
    sessionStorage.removeItem(MOCK_SESSION_MFA_STORAGE_KEY);
    sessionStorage.removeItem(MOCK_SESSION_TENANT_STORAGE_KEY);
    sessionStorage.removeItem(MOCK_SESSION_SUBJECT_STORAGE_KEY);
  }
}

/**
 * 主体标识：按用户隔离数据时用它，而不是 Mock persona 的 id（Resource 形态下两者不同）。没有显式主体
 * 的会话（本地密码、外部登录、模拟登录）以会话用户为主体，同样每次读存储：本页登录、退出或切换账号后立即生效。
 */
export function getMockSessionSubjectId(): string | null {
  return sessionStorage.getItem(MOCK_SESSION_SUBJECT_STORAGE_KEY) ?? getMockSessionUserId();
}

/**
 * 登录时把租户定案进会话：真实后端优先使用已认证主体的租户声明
 * （CurrentPrincipalTenantResolveContributor），租户提示头只在匿名阶段起作用。
 */
export function setMockSessionTenantKey(tenantKey: string | null) {
  if (tenantKey && tenantKey !== 'host') {
    throw new MockException(401, {
      code: 'Tenant:InvalidScope',
      message: 'A host session is required',
    });
  }
  if (tenantKey) {
    sessionStorage.setItem(MOCK_SESSION_TENANT_STORAGE_KEY, tenantKey);
  } else {
    sessionStorage.removeItem(MOCK_SESSION_TENANT_STORAGE_KEY);
  }
}

/** 当前会话的租户键；宿主上下文为 `host`。 */
export function getMockSessionTenantKey(): string {
  const tenantKey = sessionStorage.getItem(MOCK_SESSION_TENANT_STORAGE_KEY) ?? 'host';
  if (tenantKey !== 'host') {
    throw new MockException(401, {
      code: 'Tenant:InvalidScope',
      message: 'A host session is required',
    });
  }
  return tenantKey;
}

/** 当前会话用户（persona）的 id；未登录时为 null。 */
export function getMockSessionUserId(): string | null {
  return sessionStorage.getItem(MOCK_SESSION_STORAGE_KEY);
}

/** 返回当前会话用户；未登录时返回 null（不抛异常，供权限接口自行决定 401/403）。 */
export function getCurrentUser(): MockUser | null {
  // 以存储为准：本页登录、退出或切换账号后，这里读到的就是新会话
  const userId = getMockSessionUserId();
  if (userId) getMockSessionTenantKey();
  const home = userId ? (USERS.find((item) => item.id === userId) ?? null) : null;
  return home;
}
/** 为 Mock 会话记录主体与展示 persona，二者可以不同。 */
export function setMockSessionIdentity(
  subjectId: string,
  personaUserId: string,
  tenantId: string | null,
): void {
  // 先校验作用域，再写入已认证主体与 persona。
  setMockSessionTenantKey(tenantId);
  setMockSessionUserId(personaUserId);
  sessionStorage.setItem(MOCK_SESSION_SUBJECT_STORAGE_KEY, subjectId);
}

/** 会话认证时间往前推，让下一次敏感操作要求确认身份（演示与测试用）；未登录时什么也不做。 */
export function expireMockSessionAuthentication(): void {
  if (getMockSessionUserId()) {
    sessionStorage.setItem(MOCK_SESSION_AUTH_TIME_STORAGE_KEY, '0');
  }
}

/** 当前会话就地刷新认证时刻；`multiFactor` 时升为多因素（二次验证），否则保持单因素（口令确认）。 */
export function refreshMockSessionAuthentication(multiFactor: boolean): void {
  sessionStorage.setItem(MOCK_SESSION_AUTH_TIME_STORAGE_KEY, String(Date.now()));
  sessionStorage.setItem(MOCK_SESSION_MFA_STORAGE_KEY, String(multiFactor));
}

/** 仪式的有效期，与后端一致：5 分钟。 */
const MOCK_PASSKEY_CEREMONY_MS = 5 * 60_000;

interface MockPasskeyCeremony {
  challenge: string;
  expiresAt: number;
}

/**
 * 进行中的通行密钥仪式（挑战），按"用途:本人"或免口令登录的仪式凭据存放；取出即作废，只认一次。
 * 与其他业务数据一样只在本页内存里。
 */
const passkeyCeremonies = new Map<string, MockPasskeyCeremony>();

/** 生成一个新挑战并记下；同一键再取一次即替换，之前给的不再被认。 */
export function beginMockPasskeyCeremony(key: string): string {
  const challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  passkeyCeremonies.set(key, { challenge, expiresAt: Date.now() + MOCK_PASSKEY_CEREMONY_MS });
  return challenge;
}

/** 取出仪式的挑战并作废；没有或已过期时为 null。 */
export function takeMockPasskeyCeremony(key: string): string | null {
  const ceremony = passkeyCeremonies.get(key);
  passkeyCeremonies.delete(key);
  return ceremony && ceremony.expiresAt > Date.now() ? ceremony.challenge : null;
}

/** 断言选项（`PublicKeyCredentialRequestOptions` 的 JSON 形式）；不给 `rpId` 即取当前页面的域名。 */
export function mockPasskeyRequestOptions(
  challenge: string,
  allowed: readonly MockPasskey[] = [],
): Record<string, unknown> {
  return {
    challenge,
    timeout: MOCK_PASSKEY_CEREMONY_MS,
    userVerification: 'required',
    allowCredentials: allowed.map((passkey) => ({ type: 'public-key', id: passkey.credentialId })),
  };
}

/** 浏览器交回的凭据里 Mock 要看的部分：凭据 Id 与客户端数据（类型、挑战）。 */
export interface MockWebAuthnClientData {
  credentialId: string;
  type: string;
  challenge: string;
}

/** 解出凭据 Id 与 `clientDataJSON`；形状不对时为 null。Mock 不校验签名与证明。 */
export function readMockWebAuthnCredential(credential: unknown): MockWebAuthnClientData | null {
  const value = credential as
    { id?: unknown; response?: { clientDataJSON?: unknown } } | null | undefined;
  if (typeof value?.id !== 'string' || typeof value.response?.clientDataJSON !== 'string') {
    return null;
  }
  try {
    const clientData = JSON.parse(
      new TextDecoder().decode(fromBase64Url(value.response.clientDataJSON)),
    ) as { type?: unknown; challenge?: unknown };
    return typeof clientData.type === 'string' && typeof clientData.challenge === 'string'
      ? { credentialId: value.id, type: clientData.type, challenge: clientData.challenge }
      : null;
  } catch {
    return null;
  }
}

/**
 * 核对断言：客户端数据是这一次挑战的 `webauthn.get`，凭据 Id 已登记，且（给了 `owner` 时）属于这个人。
 * 认出来时记下最近使用并返回凭据与主人，认不出为 null。
 */
export function verifyMockPasskeyAssertion(
  credential: unknown,
  challenge: string,
  owner?: MockUser,
): { user: MockUser; passkey: MockPasskey } | null {
  const data = readMockWebAuthnCredential(credential);
  if (!data || data.type !== 'webauthn.get' || data.challenge !== challenge) {
    return null;
  }
  for (const user of owner ? [owner] : USERS) {
    const passkey = user.passkeys?.find((item) => item.credentialId === data.credentialId);
    if (passkey) {
      passkey.lastUsedTime = new Date().toISOString();
      return { user, passkey };
    }
  }
  return null;
}

export function passkeyCeremonyExpired(): MockException {
  return new MockException(400, {
    code: 'Auth:PasskeyCeremonyExpired',
    message: 'This passkey request has expired. Try again.',
  });
}

export function passkeyVerificationFailed(): MockException {
  return new MockException(400, {
    code: 'Auth:PasskeyVerificationFailed',
    message: "The passkey couldn't be verified. Try again.",
  });
}

/** 会话的认证时刻在当前租户的敏感操作二次验证有效期内（默认 5 分钟，越界回到默认）。 */
function mockSessionAuthenticatedRecently(): boolean {
  const minutes = Number(
    TENANT_SETTING_VALUES.get(
      `${getMockSessionTenantKey()}:Security.RecentVerification.WindowMinutes`,
    ) ?? 5,
  );
  const windowMs =
    (Number.isInteger(minutes) && minutes >= 1 && minutes <= 60 ? minutes : 5) * 60_000;
  const authenticatedAt = Number(sessionStorage.getItem(MOCK_SESSION_AUTH_TIME_STORAGE_KEY) ?? 0);
  return Date.now() - authenticatedAt < windowMs;
}

/**
 * 登记第一个因子（复刻后端 `EnsureRecentSignInAsync`）：认证时刻在有效期内即可，不要求多因素（此时还没有因子）；
 * 超出时 `Auth:SignInAgainRequired`，重新登录后回到设置页。已有因子时调用方改用 {@link ensureMockRecentVerification}。
 */
export function ensureMockRecentSignIn(): void {
  if (!mockSessionAuthenticatedRecently()) {
    throw new MockException(400, {
      code: 'Auth:SignInAgainRequired',
      message: 'Sign in again to continue.',
    });
  }
}

/** 本人有第二因子（身份验证器、通行密钥或邮箱验证码）：近期验证要求多因素会话。 */
function hasSecondFactor(user: MockUser): boolean {
  return (
    user.twoFactorEnabled === true ||
    (MOCK_PASSKEYS_AVAILABLE && (user.passkeys?.length ?? 0) > 0) ||
    user.emailTwoFactorEnabled === true
  );
}

/**
 * 复刻后端敏感操作二次验证的可观察规则（见 `ReauthenticationGuard`）。设置取当前租户的
 * `Security.RecentVerification.*`（默认开、5 分钟）：
 * - `always` 为假（管理他人）且开关关闭：放行；
 * - 会话是多因素、认证时刻在有效期内：放行；本人没有第二因子、组织也没强制两步验证时只看认证时刻；
 * - 否则有第二因子时 403 `Auth:RecentVerificationRequired`；组织强制而本人还没因子时 403
 *   `Auth:TwoFactorSetupRequired`；有本地口令时 `Auth:ReauthenticationRequired`（对话框只给口令），
 *   都没有时 `Auth:SignInAgainRequired`。
 *
 * 判定看的是会话本人（工作区里按宿主账号，不按成员投影）；请求体不带任何证明。
 */
export function ensureMockRecentVerification(user: MockUser, always = false): void {
  const tenantKey = getMockSessionTenantKey();
  const setting = (name: string) =>
    TENANT_SETTING_VALUES.get(`${tenantKey}:Security.RecentVerification.${name}`);
  if (!always && setting('Enabled') === 'false') {
    return;
  }
  const self = USERS.find((item) => item.id === getMockSessionSubjectId()) ?? user;
  const recent = mockSessionAuthenticatedRecently();
  const multiFactor = sessionStorage.getItem(MOCK_SESSION_MFA_STORAGE_KEY) === 'true';
  const factor = hasSecondFactor(self);
  const required = TENANT_SETTING_VALUES.get(`${tenantKey}:Security.RequireTwoFactor`) === 'true';

  if (recent && (multiFactor || (!factor && !required))) {
    return;
  }
  if (factor) {
    throw new MockException(403, {
      code: 'Auth:RecentVerificationRequired',
      message: 'Verify it is you to continue.',
    });
  }
  if (required) {
    throw new MockException(403, {
      code: 'Auth:TwoFactorSetupRequired',
      message: 'Set up two-factor authentication to continue.',
    });
  }
  throw self.password
    ? new MockException(400, {
        code: 'Auth:ReauthenticationRequired',
        message: 'Confirm your password to continue.',
      })
    : new MockException(400, {
        code: 'Auth:SignInAgainRequired',
        message: 'Sign in again to continue.',
      });
}
