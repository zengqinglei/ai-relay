import { HttpHeaders } from '@angular/common/http';

import { TENANT_HEADER } from '../../src/app/core/tenancy/tenant-protocol';
import { MockException } from '../core/models';
import { TENANT_SETTING_VALUES, USER_SETTING_VALUES } from '../data/settings';
import { USERS } from '../data/user';
// prettier-ignore
import {
  expireMockSessionAuthentication,
  setMockSessionTenantKey,
  setMockSessionUserId,
} from '../utils/current-user';
import { AUTH_API } from './auth';
import { SETTING_API } from './setting';

type MockHandler = (req: { body: unknown; headers: HttpHeaders }) => unknown;

function request(body: unknown = null, headers: Record<string, string> = {}) {
  return { body, headers: new HttpHeaders(headers) };
}

/** 模拟登录：真实环境下用户与租户在登录那一刻一起定案。 */
function signIn(userId: string, tenantKey: string | null = null): void {
  setMockSessionUserId(userId);
  setMockSessionTenantKey(tenantKey);
}

interface SettingRow {
  name: string;
  displayName: string;
  group: string;
  groupDisplayName: string;
  userValue: string | null;
  tenantValue: string | null;
  allowsTenantScope: boolean;
  allowsHostScope: boolean;
  canManage: boolean;
}

/** Mock 契约：除路由外还断言身份、权限、错误状态与主体隔离，与真实 API 的差异会在联调时才暴露。 */
describe('settings mock', () => {
  const api = SETTING_API as unknown as Record<string, MockHandler>;
  const get = 'GET /api/v1/settings';
  const putUser = 'PUT /api/v1/settings/current-user';
  const putTenant = 'PUT /api/v1/settings/current-tenant';
  const testTelemetry = 'POST /api/v1/settings/telemetry/test';
  function codeOf(run: () => unknown): string | undefined {
    try {
      run();
    } catch (error: unknown) {
      if (error instanceof MockException) return (error.error as { code?: string }).code;
      throw error;
    }
    return undefined;
  }
  function statusOf(run: () => unknown): number {
    try {
      run();
    } catch (error: unknown) {
      if (error instanceof MockException) return error.status;
      throw error;
    }
    return 200;
  }

  beforeEach(() => {
    USER_SETTING_VALUES.clear();
    TENANT_SETTING_VALUES.clear();
    setMockSessionUserId(null);
    setMockSessionTenantKey(null);
  });

  afterEach(() => {
    setMockSessionUserId(null);
    setMockSessionTenantKey(null);
  });

  it('registers the settings endpoints', () => {
    const expected = [get, putTenant, putUser, testTelemetry];
    // 测试邮件端点仅随有效邮件能力生成
    expected.push('POST /api/v1/settings/email/test');
    expected.push('GET /api/v1/settings/external-login/status');
    expect(Object.keys(SETTING_API).sort()).toEqual(expected.sort());
  });

  // Controller 整体 [Authorize]：匿名一律 401，不是空列表。
  it('requires authentication', () => {
    expect(statusOf(() => api[get](request()))).toBe(401);
    expect(statusOf(() => api[putUser](request({ name: 'Display.TimeZone', value: 'UTC' })))).toBe(
      401,
    );
  });

  // 敏感操作二次验证两项的写入始终要求近期验证：有第二因子而会话是单因素时要求多因素验证，
  // 没有第二因子时只看认证时刻，超时要口令确认
  it('asks for recent verification before changing the step-up verification settings', () => {
    const admin = USERS.find((user) => user.id === 'user_admin')!;
    const twoFactorEnabled = admin.twoFactorEnabled;
    const write = (value: string) => () =>
      api[putTenant](request({ name: 'Security.RecentVerification.WindowMinutes', value }));
    try {
      signIn('user_admin');
      admin.twoFactorEnabled = false;
      expect(statusOf(write('10'))).toBe(200);

      expireMockSessionAuthentication();
      expect(codeOf(write('10'))).toBe('Auth:ReauthenticationRequired');

      // 记住设备免第二步：认证时刻是此刻，但会话是单因素
      admin.twoFactorEnabled = true;
      signIn('user_admin');
      expect(codeOf(write('10'))).toBe('Auth:RecentVerificationRequired');
      expect(TENANT_SETTING_VALUES.get('host:Security.RecentVerification.WindowMinutes')).toBe(
        '10',
      );
    } finally {
      admin.twoFactorEnabled = twoFactorEnabled;
    }
  });

  // 改自己的偏好只要登录，改系统默认值要 App.Settings——两个端点存在的理由就是这层差异。
  it('separates personal preferences from system defaults by permission', () => {
    signIn('user_demo');
    expect(statusOf(() => api[putUser](request({ name: 'Display.TimeZone', value: 'UTC' })))).toBe(
      200,
    );
    expect(
      statusOf(() => api[putTenant](request({ name: 'Display.TimeZone', value: 'UTC' }))),
    ).toBe(403);

    signIn('user_admin');
    expect(
      statusOf(() => api[putTenant](request({ name: 'Display.TimeZone', value: 'UTC' }))),
    ).toBe(200);
  });

  // 用户级覆盖按主体键控：共用一份全局值会让切换用户后看到上一个人的偏好。
  it('keeps user overrides separate per user', () => {
    signIn('user_admin');
    api[putUser](request({ name: 'Display.TimeZone', value: 'UTC' }));

    signIn('user_demo');
    const demoRows = api[get](request()) as SettingRow[];
    expect(demoRows.find((s) => s.name === 'Display.TimeZone')?.userValue).toBeNull();

    signIn('user_admin');
    const adminRows = api[get](request()) as SettingRow[];
    expect(adminRows.find((s) => s.name === 'Display.TimeZone')?.userValue).toBe('UTC');
  });

  it('applies layered writes and null clears an override', () => {
    signIn('user_admin');
    api[putUser](request({ name: 'Display.TimeZone', value: 'UTC' }));
    api[putTenant](request({ name: 'Display.TimeZone', value: 'America/New_York' }));

    let row = (api[get](request()) as SettingRow[]).find((s) => s.name === 'Display.TimeZone');
    expect(row?.userValue).toBe('UTC');
    expect(row?.tenantValue).toBe('America/New_York');

    api[putUser](request({ name: 'Display.TimeZone', value: null }));
    row = (api[get](request()) as SettingRow[]).find((s) => s.name === 'Display.TimeZone');
    expect(row?.userValue).toBeNull();
    expect(row?.tenantValue).toBe('America/New_York');
  });

  // 与后端一致：要运维分组的子权限；没有导出地址按 422 给原因码，有地址即通过，不留任何记录
  it('tests the telemetry export with a definite result', () => {
    signIn('user_demo');
    expect(statusOf(() => api[testTelemetry](request()))).toBe(403);

    signIn('user_admin');
    let rejection: MockException | undefined;
    try {
      api[testTelemetry](request());
    } catch (error: unknown) {
      if (!(error instanceof MockException)) throw error;
      rejection = error;
    }
    expect(rejection?.status).toBe(422);
    expect(rejection?.error.code).toBe('AppSetting:TelemetryExportNotConfigured');

    api[putTenant](request({ name: 'Telemetry.Export.Endpoint', value: 'http://collector:4318' }));
    // 与 API 一致：200 空正文。处理器无返回值，拦截器按 200 回空正文
    expect(api[testTelemetry](request())).toBeUndefined();
    expect(TENANT_SETTING_VALUES.size).toBe(1);
  });

  // 请求日志与遥测导出开关是布尔；认证头是机密设置，写入后只报告"已设置"，值不下发
  it('serves request logging and telemetry export as host settings with write-only headers', () => {
    signIn('user_admin');
    expect(
      statusOf(() =>
        api[putTenant](request({ name: 'Telemetry.Export.Headers', value: 'x-api-key=secret-a' })),
      ),
    ).toBe(200);

    const rows = api[get](request()) as (SettingRow & {
      isBoolean: boolean;
      isSecret: boolean;
      hasSecretValue: boolean;
      defaultValue: string | null;
    })[];
    const find = (name: string) => rows.find((s) => s.name === name);
    expect(rows.some((s) => s.name === 'Logging.RequestLevel')).toBe(false);
    for (const name of ['Logging.RequestLogging', 'Telemetry.Export.Enabled']) {
      expect(find(name)).toMatchObject({
        group: 'Operations',
        isBoolean: true,
        allowsHostScope: true,
      });
    }
    expect(find('Telemetry.Export.Endpoint')).toMatchObject({ isBoolean: false, isSecret: false });
    expect(find('Telemetry.Export.Headers')).toMatchObject({
      isSecret: true,
      hasSecretValue: true,
      tenantValue: null,
    });
    expect(JSON.stringify(rows)).not.toContain('secret-a');
  });

  // 与后端的遥测导出校验同一组正反例：拒绝时不落库，被拒的值（可能夹带凭据）不出现在错误里
  it.each([
    ['Telemetry.Export.Endpoint', 'collector:4318', 'AppSetting:TelemetryEndpointInvalid'],
    ['Telemetry.Export.Endpoint', 'ftp://collector', 'AppSetting:TelemetryEndpointInvalid'],
    [
      'Telemetry.Export.Endpoint',
      'http://collector:4318/?key=secret',
      'AppSetting:TelemetryEndpointInvalid',
    ],
    [
      'Telemetry.Export.Endpoint',
      'http://user:secret@collector:4318',
      'AppSetting:TelemetryEndpointInvalid',
    ],
    ['Telemetry.Export.Headers', 'x-api-key', 'AppSetting:TelemetryHeadersInvalid'],
    ['Telemetry.Export.Headers', '=secret', 'AppSetting:TelemetryHeadersInvalid'],
    ['Telemetry.Export.Headers', 'bad name=secret', 'AppSetting:TelemetryHeadersInvalid'],
    ['Telemetry.Export.Headers', 'x-a=1,,x-b=2', 'AppSetting:TelemetryHeadersInvalid'],
  ])('rejects %s = %s', (name, value, code) => {
    signIn('user_admin');
    let rejection: MockException | undefined;
    try {
      api[putTenant](request({ name, value }));
    } catch (error: unknown) {
      if (!(error instanceof MockException)) throw error;
      rejection = error;
    }

    expect(rejection?.status).toBe(400);
    expect(rejection?.error.code).toBe(code);
    expect(JSON.stringify(rejection?.error)).not.toContain('secret');
    expect(TENANT_SETTING_VALUES.size).toBe(0);
  });

  it.each([
    ['Telemetry.Export.Endpoint', 'http://collector:4318'],
    ['Telemetry.Export.Endpoint', 'https://otlp.example.com/tenant-a/otlp/'],
    ['Telemetry.Export.Headers', 'x-api-key=A, x-tenant=one%20two'],
    ['Telemetry.Export.Endpoint', null],
    ['Telemetry.Export.Headers', null],
  ])('accepts %s = %s', (name, value) => {
    signIn('user_admin');

    expect(statusOf(() => api[putTenant](request({ name, value })))).toBe(200);
  });

  it('rejects a non-host mock session before changing settings', () => {
    signIn('user_admin');
    expect(statusOf(() => setMockSessionTenantKey('tenant_acme'))).toBe(401);
    api[putUser](request({ name: 'Display.TimeZone', value: 'UTC' }));
    expect(USER_SETTING_VALUES.get('host:user_admin:Display.TimeZone')).toBe('UTC');
    expect(USER_SETTING_VALUES.get('tenant_acme:user_admin:Display.TimeZone')).toBeUndefined();
  });

  it('ignores anonymous tenant hints when establishing a host session', () => {
    const auth = AUTH_API as unknown as Record<string, MockHandler>;
    auth['POST /api/v1/auth/session-login'](
      request(
        { usernameOrEmail: 'admin', password: 'Admin@123456' },
        { [TENANT_HEADER]: 'tenant_acme' },
      ),
    );
    api[putUser](request({ name: 'Display.TimeZone', value: 'UTC' }));
    expect(USER_SETTING_VALUES.get('host:user_admin:Display.TimeZone')).toBe('UTC');
    expect(USER_SETTING_VALUES.get('tenant_acme:user_admin:Display.TimeZone')).toBeUndefined();
  });

  it('rejects a stored tenant session before returning the local user or changing settings', () => {
    signIn('user_admin');
    sessionStorage.setItem('mock_session_tenant_key', 'tenant_acme');
    const auth = AUTH_API as unknown as Record<string, MockHandler>;
    expect(statusOf(() => auth['GET /api/v1/auth/me'](request()))).toBe(401);
    expect(statusOf(() => api[putUser](request({ name: 'Display.TimeZone', value: 'UTC' })))).toBe(
      401,
    );
    expect(USER_SETTING_VALUES.size).toBe(0);
  });
  it('writes personal settings for the account the stored session names', () => {
    signIn('user_admin');
    // 会话只在存储里换成了 demo：设置按存储里的会话记，不按模块记下的旧主体
    sessionStorage.setItem('mock_session_user_id', 'user_demo');

    api[putUser](request({ name: 'Display.TimeZone', value: 'UTC' }));

    expect(USER_SETTING_VALUES.get('host:user_demo:Display.TimeZone')).toBe('UTC');
    expect(USER_SETTING_VALUES.has('host:user_admin:Display.TimeZone')).toBe(false);
  });

  it('rejects the values and names the backend rejects', () => {
    signIn('user_admin');

    // 未定义的设置名 → 404；先查定义再校验值，顺序与后端一致
    expect(statusOf(() => api[putUser](request({ name: 'Nope.Missing', value: 'x' })))).toBe(404);
    // 空串不是清除协议——清除只有 null
    expect(statusOf(() => api[putUser](request({ name: 'Display.TimeZone', value: '' })))).toBe(
      400,
    );
    // Windows 时区 ID：后端认、浏览器不认，两端必须统一只收 IANA
    expect(
      statusOf(() =>
        api[putUser](request({ name: 'Display.TimeZone', value: 'China Standard Time' })),
      ),
    ).toBe(400);
    // 定义不允许的层写不进去：进程级设置没有个人层
    expect(
      statusOf(() => api[putUser](request({ name: 'Logging.MinimumLevel', value: 'Debug' }))),
    ).toBe(400);
  });

  // 系统设置按分组授权：运维角色（演示账号 zihang）只管运维与数据保留，别的分组读不到管理值、写入被拒
  it('lets a partial settings role manage only its own groups', () => {
    signIn('user_zihang');
    const managed = (api[get](request()) as SettingRow[])
      .filter((row) => row.canManage)
      .map((row) => row.group);

    // prettier-ignore
    expect([...new Set(managed)]).toEqual([
      'Operations',
      'Retention',
    ]);
    expect(
      statusOf(() => api[putTenant](request({ name: 'Logging.MinimumLevel', value: 'Debug' }))),
    ).toBe(200);
    // 组织默认的语言与时区要显示分组的子权限；个人覆盖不受限
    expect(
      statusOf(() => api[putTenant](request({ name: 'Display.TimeZone', value: 'Asia/Tokyo' }))),
    ).toBe(403);
    expect(
      statusOf(() => api[putUser](request({ name: 'Display.TimeZone', value: 'Asia/Tokyo' }))),
    ).toBe(200);
    expect(
      statusOf(() => api[putTenant](request({ name: 'Security.RequireTwoFactor', value: 'true' }))),
    ).toBe(403);
  });

  // 显示名按后端 `Setting:{name}` / `SettingGroup:{group}` 词条返回，不回显分组标识。
  function minimumLevel(headers: Record<string, string> = {}): SettingRow {
    signIn('user_admin');
    const row = (api[get](request(null, headers)) as SettingRow[]).find(
      (s) => s.name === 'Logging.MinimumLevel',
    );
    if (!row) throw new Error('Logging.MinimumLevel is not in the list');
    return row;
  }

  // 候选值与后端一致地下发并校验：界面的下拉只认它，不在其中的值写不进去；不限取值的设置不带这个字段
  it('delivers and enforces the allowed values of a setting', () => {
    signIn('user_admin');
    const rows = api[get](request()) as (SettingRow & { allowedValues?: string[] })[];
    const find = (name: string) => rows.find((row) => row.name === name);

    expect(find('Logging.MinimumLevel')?.allowedValues).toEqual([
      'Trace',
      'Debug',
      'Information',
      'Warning',
      'Error',
      'Critical',
    ]);
    expect(find('Display.TimeZone')).not.toHaveProperty('allowedValues');
    expect(
      statusOf(() => api[putTenant](request({ name: 'Logging.MinimumLevel', value: 'Verbose' }))),
    ).toBe(400);
    expect(
      statusOf(() => api[putTenant](request({ name: 'Logging.MinimumLevel', value: 'Warning' }))),
    ).toBe(200);
  });

  it('returns English display names from the backend resources', () => {
    const row = minimumLevel({ 'Accept-Language': 'en' });

    expect(row.displayName).toBe('Minimum log level');
    expect(row.groupDisplayName).toBe('Operations');
  });

  // 系统设置的面板顺序取分组首次出现的先后：与后端定义同序，按管理员的使用频率排，运维与数据保留在最后
  it('lists the system groups in the backend order', () => {
    signIn('user_admin');
    const groups = (api[get](request()) as SettingRow[])
      .filter((s) => s.allowsTenantScope || s.allowsHostScope)
      .map((s) => s.group);

    // prettier-ignore
    expect([...new Set(groups)]).toEqual([
      'Display',
      'Registration',
      'Security',
      'ExternalLogin',
      'Email',
      'Operations',
      'Retention',
    ]);
  });

  it('follows the request language for setting and group names', () => {
    const row = minimumLevel({ 'Accept-Language': 'zh-CN' });

    expect(row.displayName).toBe('最小日志级别');
    expect(row.groupDisplayName).toBe('运维');
    // 分组标识本身不随语言变：前端按它分面板、进 URL。
    expect(row.group).toBe('Operations');
  });

  it('falls back to English when the request language is not supported', () => {
    expect(minimumLevel({ 'Accept-Language': 'ja' }).groupDisplayName).toBe('Operations');
    expect(minimumLevel().groupDisplayName).toBe('Operations');
  });
});

/**
 * 外部登录的启停与凭据是宿主级设置：提供方目录、绑定列表与状态端点读同一份有效配置
 * （Mock 部署基线叠加宿主覆盖），在设置页改完三处一起变。
 */
describe('external login settings mock', () => {
  const api = SETTING_API as unknown as Record<string, MockHandler>;
  const auth = AUTH_API as unknown as Record<string, () => unknown>;
  const putTenant = 'PUT /api/v1/settings/current-tenant';

  interface ProviderStatus {
    provider: string;
    enabled: boolean;
    hasClientId: boolean;
    hasClientSecret: boolean;
    active: boolean;
    callbackUrl: string;
  }

  const status = () =>
    (
      api['GET /api/v1/settings/external-login/status'](request()) as {
        providers: ProviderStatus[];
      }
    ).providers;
  const providers = () =>
    (auth['GET /api/v1/auth/external/providers']() as { providers: string[] }).providers;
  const linked = () =>
    (
      auth['GET /api/v1/auth/external/links']() as { providers: { provider: string }[] }
    ).providers.map((item) => item.provider);
  const set = (name: string, value: string | null) => api[putTenant](request({ name, value }));

  function rejectionOf(run: () => unknown): MockException {
    try {
      run();
    } catch (error: unknown) {
      if (error instanceof MockException) return error;
      throw error;
    }
    throw new Error('Expected the handler to reject.');
  }

  beforeEach(() => {
    USER_SETTING_VALUES.clear();
    TENANT_SETTING_VALUES.clear();
    setMockSessionUserId('user_admin');
    setMockSessionTenantKey(null);
  });

  afterEach(() => {
    TENANT_SETTING_VALUES.clear();
    setMockSessionUserId(null);
    setMockSessionTenantKey(null);
  });

  // 演示基线两个都启用、凭据齐全：设置页、登录入口与状态三处说法一致
  it('offers both providers from the demo deployment baseline', () => {
    expect(providers()).toEqual(['github', 'google']);
    expect(linked()).toEqual(['github', 'google']);
    expect(status()).toEqual([
      expect.objectContaining({ provider: 'github', enabled: true, active: true }),
      expect.objectContaining({ provider: 'google', enabled: true, active: true }),
    ]);
    expect(status()[0].callbackUrl).toMatch(/\/api\/v1\/auth\/external\/github\/signin$/);
  });

  it('removes a provider everywhere when it is turned off, and restores it on reset', () => {
    set('ExternalLogin.Github.Enabled', 'false');

    expect(providers()).toEqual(['google']);
    expect(linked()).toEqual(['google']);
    expect(status()[0]).toMatchObject({ provider: 'github', enabled: false, active: false });

    set('ExternalLogin.Github.Enabled', null);

    expect(providers()).toEqual(['github', 'google']);
    expect(status()[0]).toMatchObject({ enabled: true, active: true });
  });

  // 清除覆盖回落到部署基线，而不是变成"没有密钥"
  it('falls back to the deployment secret when the override is cleared', () => {
    set('ExternalLogin.Google.ClientSecret', 'rotated-secret');
    set('ExternalLogin.Google.ClientSecret', null);

    expect(status()[1]).toMatchObject({ provider: 'google', hasClientSecret: true, active: true });
    expect(providers()).toEqual(['github', 'google']);
  });

  // 机密只写不回显：状态只给布尔值，设置列表也不下发部署或覆盖的密钥
  it('never returns secret values', () => {
    set('ExternalLogin.Github.ClientSecret', 'override-secret');

    const responses = JSON.stringify([status(), api['GET /api/v1/settings'](request())]);
    expect(responses).not.toContain('override-secret');
    expect(responses).not.toContain('mock-github-client-secret');
    expect(responses).not.toContain('mock-google-client-secret');
  });

  // 与后端 WithSecretSuffix 一致：外部登录密钥只下发至少 12 个字符的覆盖值的尾 4 位；短值、清除后与未声明尾号的机密不带
  it('gives the last four characters of a long client secret and nothing else', () => {
    const suffixOf = (name: string) =>
      (api['GET /api/v1/settings'](request()) as (SettingRow & { secretSuffix?: string })[]).find(
        (row) => row.name === name,
      )?.secretSuffix;

    set('ExternalLogin.Github.ClientSecret', 'gh-secret-value-4f2a');
    expect(suffixOf('ExternalLogin.Github.ClientSecret')).toBe('4f2a');

    set('ExternalLogin.Github.ClientSecret', 'short-4f2a');
    expect(suffixOf('ExternalLogin.Github.ClientSecret')).toBeUndefined();

    set('ExternalLogin.Github.ClientSecret', null);
    expect(suffixOf('ExternalLogin.Github.ClientSecret')).toBeUndefined();
    // 部署提供的密钥不是覆盖值，同样不带
    expect(suffixOf('ExternalLogin.Google.ClientSecret')).toBeUndefined();
  });

  // 部署提供的密钥不算设置的覆盖值：设置行显示"未设置"，状态端点照样报告已配置
  it('reports a deployment secret as configured although the setting has no value', () => {
    const rows = api['GET /api/v1/settings'](request()) as (SettingRow & {
      hasSecretValue: boolean;
    })[];

    expect(
      rows.find((row) => row.name === 'ExternalLogin.Github.ClientSecret')?.hasSecretValue,
    ).toBe(false);
    expect(status()[0].hasClientSecret).toBe(true);
  });

  // 与后端的 IsNullOrWhiteSpace 一致：只有空白的凭据算没配，三处一起判为不可用
  it.each([
    ['ExternalLogin.Github.ClientId', { hasClientId: false, hasClientSecret: true }],
    ['ExternalLogin.Github.ClientSecret', { hasClientId: true, hasClientSecret: false }],
  ])('treats a whitespace-only %s as missing', (name, expected) => {
    set(name, '   ');

    expect(status()[0]).toMatchObject({ provider: 'github', ...expected, active: false });
    expect(providers()).toEqual(['google']);
    expect(linked()).toEqual(['google']);
  });

  // 布尔设置与设置组件一样只认小写的 true / false，拒绝时不落库
  it.each(['True', 'FALSE', '1', 'invalid'])('rejects %s for a boolean setting', (value) => {
    const rejection = rejectionOf(() => set('ExternalLogin.Github.Enabled', value));

    expect(rejection.status).toBe(400);
    expect(rejection.error.code).toBe('Setting:BooleanRequired');
    expect(TENANT_SETTING_VALUES.size).toBe(0);
  });

  it('requires authentication and the settings permission for the status', () => {
    setMockSessionUserId(null);
    expect(rejectionOf(status).status).toBe(401);

    setMockSessionUserId('user_demo');
    expect(rejectionOf(status).status).toBe(403);
  });
});
