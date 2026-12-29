import { environment } from '../../src/environments/environment';
import { SUPPORTED_LANGS } from '../../src/app/core/services/language-service';
import { THEME_MODES } from '../../src/app/core/services/theme-service';
import { StoredMap } from '../utils/stored-map';

/** 设置的 Mock 数据。覆盖值按主体键控，键形状对齐真实 Store 的 `ScopeKey`，用户级也带租户。 */
export interface MockSettingDefinition {
  name: string;
  /** 显示名，取后端 `Setting:{name}` 的英文词条；其他语言见下方对照表。 */
  displayName: string;
  /** 分组标识；设置页左侧按它分类。真实后端会把未分组的归入 `Other`。 */
  group: string;
  defaultValue: string | null;
  allowsTenantScope: boolean;
  allowsUserScope: boolean;
  /** 进程级设置：只有宿主那一份，租户与用户都不能覆盖。 */
  allowsHostScope?: boolean;
  /** 数值型设置的取值区间；界面据此渲染带上下界的数字输入框。 */
  minimum?: number;
  maximum?: number;
  /** 布尔型设置，渲染成开关（与后端设置定义的 `AsBoolean()` 对应）。 */
  isBoolean?: boolean;
  /** 机密设置：值不下发，只报告是否设过。 */
  isSecret?: boolean;
  /**
   * 机密设置下发尾号（与后端定义的 `WithSecretSuffix()` 一致）：机器生成的高熵密钥开启，人设口令不开启。
   * 可写层的值至少 12 个字符时下发最后 4 个字符。
   */
  secretSuffix?: boolean;
  /** 候选值（与后端定义的 `WithAllowedValues` 一致）：界面据此渲染下拉，写入不在其中的值被拒绝。 */
  allowedValues?: readonly string[];
  /** 只读设置（与后端定义的 `AsReadOnly()` 一致）：生效值恒为默认值，写入与清除都被拒绝。 */
  isReadOnly?: boolean;
}

/** 日志级别，与后端 `SettingConstant.Logging.Levels` 一致（.NET `LogLevel` 名称，不含 `None`）。 */
const LOG_LEVELS = ['Trace', 'Debug', 'Information', 'Warning', 'Error', 'Critical'] as const;

/** 外部登录提供方标识与设置名中段的对应，按标识排序（与真实后端状态端点的顺序一致）。 */
const EXTERNAL_LOGIN_PROVIDERS = [
  { provider: 'github', key: 'Github' },
  { provider: 'google', key: 'Google' },
] as const;

/**
 * Mock 的演示部署基线（对应真实部署的 `ExternalAuth` 配置节）：两个提供方都启用、凭据齐全，
 * 设置页、登录入口与状态部件三处一致。生产基线两个提供方都是关闭的。
 * 假密钥只在这里出现：与真实后端一样，部署提供的密钥不作为默认值下发，任何 Mock 端点都不返回它。
 */
const EXTERNAL_LOGIN_DEPLOYMENT: Readonly<Record<string, string>> = {
  'ExternalLogin.Github.Enabled': 'true',
  'ExternalLogin.Github.ClientId': 'mock-github-client-id',
  'ExternalLogin.Github.ClientSecret': 'mock-github-client-secret',
  'ExternalLogin.Google.Enabled': 'true',
  'ExternalLogin.Google.ClientId': 'mock-google-client-id.apps.googleusercontent.com',
  'ExternalLogin.Google.ClientSecret': 'mock-google-client-secret',
};

/** 外部登录的一项设置定义：宿主级，非机密项以部署基线为默认值。 */
function externalLoginSetting(
  name: string,
  displayName: string,
  kind: 'boolean' | 'text' | 'secret',
): MockSettingDefinition {
  return {
    name,
    displayName,
    group: 'ExternalLogin',
    defaultValue: kind === 'secret' ? null : (EXTERNAL_LOGIN_DEPLOYMENT[name] ?? null),
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    ...(kind === 'boolean' ? { isBoolean: true } : {}),
    ...(kind === 'secret' ? { isSecret: true, secretSuffix: true } : {}),
  };
}

export const SETTING_DEFINITIONS: MockSettingDefinition[] = [
  {
    name: 'Display.Language',
    displayName: 'Language',
    group: 'Display',
    // 组织给默认、个人可覆盖；默认值即部署基线，留空为"跟随系统"（客户端按设备语言渲染）
    defaultValue: null,
    allowsTenantScope: true,
    allowsUserScope: true,
    allowedValues: SUPPORTED_LANGS,
  },
  {
    name: 'Display.TimeZone',
    displayName: 'Time zone',
    group: 'Display',
    defaultValue: null,
    allowsTenantScope: true,
    allowsUserScope: true,
  },
  {
    // 只有个人层：外观跟账户走，没有组织默认
    name: 'Display.Theme',
    displayName: 'Appearance',
    group: 'Display',
    defaultValue: null,
    allowsTenantScope: false,
    allowsUserScope: true,
    allowedValues: THEME_MODES,
  },
  // 进程级：两个层级标记都是 false，只有 allowsHostScope。与真实后端一样，租户上下文下
  // 不下发这类设置，写入也被拒绝（见 api/setting.ts）。
  {
    name: 'Registration.Enabled',
    displayName: 'Allow self sign-up',
    group: 'Registration',
    defaultValue: 'true',
    allowsTenantScope: true,
    allowsUserScope: false,
    isBoolean: true,
  },
  {
    name: 'Registration.EnableEmailVerification',
    displayName: 'Require email verification',
    group: 'Registration',
    defaultValue: 'false',
    allowsTenantScope: true,
    allowsUserScope: false,
    isBoolean: true,
  },
  {
    name: 'Registration.CaptchaExpiryMinutes',
    displayName: 'Captcha lifetime',
    group: 'Registration',
    defaultValue: '5',
    allowsTenantScope: true,
    allowsUserScope: false,
    minimum: 1,
    maximum: 60,
  },
  {
    name: 'ExternalRegistration.Enabled',
    displayName: 'Create accounts on external sign-in',
    group: 'Registration',
    defaultValue: 'true',
    allowsTenantScope: true,
    allowsUserScope: false,
    isBoolean: true,
  },
  {
    name: 'Security.LockoutMaxFailedAttempts',
    displayName: 'Failed sign-ins before lockout',
    group: 'Security',
    defaultValue: '5',
    allowsTenantScope: true,
    allowsUserScope: false,
    minimum: 0,
    maximum: 100,
  },
  {
    name: 'Security.LockoutDurationMinutes',
    displayName: 'Lockout duration',
    group: 'Security',
    defaultValue: '15',
    allowsTenantScope: true,
    allowsUserScope: false,
    minimum: 1,
    maximum: 1440,
  },
  {
    name: 'Security.RequireTwoFactor',
    displayName: 'Require two-factor authentication for everyone',
    group: 'Security',
    defaultValue: 'false',
    allowsTenantScope: true,
    allowsUserScope: false,
    isBoolean: true,
  },
  {
    name: 'Security.AllowEmailTwoFactor',
    displayName: 'Allow email codes as a sign-in second step',
    group: 'Security',
    defaultValue: 'false',
    allowsTenantScope: true,
    allowsUserScope: false,
    isBoolean: true,
  },
  {
    name: 'Security.AllowKeepSignedIn',
    displayName: 'Allow longer sign-in sessions',
    group: 'Security',
    defaultValue: 'true',
    allowsTenantScope: true,
    allowsUserScope: false,
    isBoolean: true,
  },
  {
    name: 'Security.RememberDeviceDays',
    displayName: 'Days to remember two-factor authentication',
    group: 'Security',
    defaultValue: '30',
    allowsTenantScope: true,
    allowsUserScope: false,
    minimum: 0,
    maximum: 90,
  },
  {
    name: 'Security.SessionIdleTimeoutDays',
    displayName: 'Idle days for longer sign-in sessions',
    group: 'Security',
    defaultValue: '7',
    allowsTenantScope: true,
    allowsUserScope: false,
    minimum: 1,
    maximum: 7,
  },
  // 敏感操作二次验证：租户各自一份
  {
    name: 'Security.RecentVerification.Enabled',
    displayName: 'Step-up verification for sensitive actions',
    group: 'Security',
    defaultValue: 'true',
    allowsTenantScope: true,
    allowsUserScope: false,
    isBoolean: true,
  },
  {
    name: 'Security.RecentVerification.WindowMinutes',
    displayName: 'Verification valid for (minutes)',
    group: 'Security',
    defaultValue: '5',
    allowsTenantScope: true,
    allowsUserScope: false,
    minimum: 1,
    maximum: 60,
  },
  externalLoginSetting('ExternalLogin.Github.Enabled', 'Enable GitHub sign-in', 'boolean'),
  externalLoginSetting('ExternalLogin.Github.ClientId', 'GitHub client ID', 'text'),
  externalLoginSetting('ExternalLogin.Github.ClientSecret', 'GitHub client secret', 'secret'),
  externalLoginSetting('ExternalLogin.Google.Enabled', 'Enable Google sign-in', 'boolean'),
  externalLoginSetting('ExternalLogin.Google.ClientId', 'Google client ID', 'text'),
  externalLoginSetting('ExternalLogin.Google.ClientSecret', 'Google client secret', 'secret'),
  {
    name: 'Email.SmtpHost',
    displayName: 'SMTP host',
    group: 'Email',
    defaultValue: 'localhost',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
  },
  {
    name: 'Email.SmtpPort',
    displayName: 'SMTP port',
    group: 'Email',
    defaultValue: '1025',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    minimum: 1,
    maximum: 65535,
  },
  {
    name: 'Email.SmtpEnableSsl',
    displayName: 'Use TLS',
    group: 'Email',
    defaultValue: 'false',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    isBoolean: true,
  },
  {
    name: 'Email.SmtpUsername',
    displayName: 'SMTP username',
    group: 'Email',
    defaultValue: null,
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
  },
  {
    name: 'Email.SmtpPassword',
    displayName: 'SMTP password',
    group: 'Email',
    defaultValue: null,
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    isSecret: true,
  },
  {
    name: 'Email.DefaultFromAddress',
    displayName: 'Sender address',
    group: 'Email',
    defaultValue: 'noreply@example.com',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
  },
  {
    name: 'Email.DefaultFromName',
    displayName: 'Sender name',
    group: 'Email',
    defaultValue: 'AI Relay',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
  },
  {
    name: 'Logging.MinimumLevel',
    displayName: 'Minimum log level',
    group: 'Operations',
    defaultValue: 'Information',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    allowedValues: LOG_LEVELS,
  },
  {
    // 默认值即部署基线 RequestLogging:Enabled（代码默认开）
    name: 'Logging.RequestLogging',
    displayName: 'Log each completed request',
    group: 'Operations',
    defaultValue: 'true',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    isBoolean: true,
  },
  {
    // 兜底值是"部署配置了 OTLP 地址"：Mock 的演示部署没有配，默认关闭，地址也没有继承值
    name: 'Telemetry.Export.Enabled',
    displayName: 'Export telemetry over OTLP',
    group: 'Operations',
    defaultValue: 'false',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    isBoolean: true,
  },
  {
    name: 'Telemetry.Export.Endpoint',
    displayName: 'OTLP endpoint',
    group: 'Operations',
    defaultValue: null,
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
  },
  {
    // 机密设置：与 SMTP 口令一样只写不回显，只报告是否设过
    name: 'Telemetry.Export.Headers',
    displayName: 'OTLP headers',
    group: 'Operations',
    defaultValue: null,
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    isSecret: true,
  },
  {
    name: 'Audit.RetentionEnabled',
    displayName: 'Archive expired operation records',
    group: 'Retention',
    defaultValue: 'false',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    isBoolean: true,
  },
  {
    name: 'Audit.RetentionDays',
    displayName: 'Operation record retention',
    group: 'Retention',
    defaultValue: '365',
    allowsTenantScope: false,
    allowsUserScope: false,
    allowsHostScope: true,
    minimum: 30,
    maximum: 3650,
  },
  {
    name: 'Notifications.Security.Email',
    displayName: 'Security alerts by email',
    group: 'Notifications',
    defaultValue: 'true',
    allowsTenantScope: false,
    allowsUserScope: true,
    isBoolean: true,
  },
];

/**
 * 分组显示名，与后端 `SettingGroup:{group}` 的英文词条一致（真实后端按它返回，不是回显分组标识：
 * 例如 `Security` 显示为 "Sign-in & sessions"）。
 */
export const SETTING_GROUP_NAMES: Readonly<Record<string, string>> = {
  Display: 'Display',
  Operations: 'Operations',
  Retention: 'Data retention',
  Registration: 'Registration',
  Security: 'Sign-in & sessions',
  Email: 'Email',
  ExternalLogin: 'External sign-in',
};

/**
 * zh-CN 下的显示名，键与后端资源同名（`Setting:{name}` / `SettingGroup:{group}`），值与后端 zh-CN 词条一致。
 * 后端改词条时这里同步改；没列到的键回落英文，与真实后端缺词条时的表现相同。
 */
// prettier-ignore
export const SETTING_TEXTS_ZH_CN: Readonly<Record<string, string>> = {
  'Setting:Display.Language': '界面语言',
  'Setting:Display.TimeZone': '时区',
  'Setting:Display.Theme': '外观',
  'Setting:Logging.MinimumLevel': '最小日志级别',
  'Setting:Logging.RequestLogging': '记录请求完成日志',
  'Setting:Telemetry.Export.Enabled': '经 OTLP 导出遥测数据',
  'Setting:Telemetry.Export.Endpoint': 'OTLP 导出地址',
  'Setting:Telemetry.Export.Headers': 'OTLP 认证头',
  'Setting:Audit.RetentionEnabled': '到期操作记录搬入归档',
  'Setting:Audit.RetentionDays': '操作记录保留天数',
  'Setting:Registration.Enabled': '开放自助注册',
  'Setting:Registration.EnableEmailVerification': '要求邮箱验证',
  'Setting:Registration.CaptchaExpiryMinutes': '图形验证码有效期',
  'Setting:ExternalRegistration.Enabled': '外部登录自动创建账号',
  'Setting:Security.LockoutMaxFailedAttempts': '连续登录失败锁定次数',
  'Setting:Security.LockoutDurationMinutes': '锁定时长',
  'Setting:Security.RequireTwoFactor': '要求所有人启用两步验证',
  'Setting:Security.AllowEmailTwoFactor': '允许用邮箱验证码作为登录第二步',
  'Setting:Security.SessionIdleTimeoutDays': '保持登录档的空闲天数',
  'Setting:Security.AllowKeepSignedIn': '允许保持登录',
  'Setting:Security.RememberDeviceDays': '记住两步验证的天数',
  'Setting:Security.RecentVerification.Enabled': '敏感操作二次验证',
  'Setting:Security.RecentVerification.WindowMinutes': '验证有效期（分钟）',
  'Setting:Email.SmtpHost': 'SMTP 主机',
  'Setting:Email.SmtpPort': 'SMTP 端口',
  'Setting:Email.SmtpEnableSsl': '启用 TLS 加密',
  'Setting:Email.SmtpUsername': 'SMTP 用户名',
  'Setting:Email.SmtpPassword': 'SMTP 口令',
  'Setting:Email.DefaultFromAddress': '发件地址',
  'Setting:Email.DefaultFromName': '发件人名称',
  'Setting:ExternalLogin.Github.Enabled': '启用 GitHub 登录',
  'Setting:ExternalLogin.Github.ClientId': 'GitHub Client ID',
  'Setting:ExternalLogin.Github.ClientSecret': 'GitHub Client Secret',
  'Setting:ExternalLogin.Google.Enabled': '启用 Google 登录',
  'Setting:ExternalLogin.Google.ClientId': 'Google Client ID',
  'Setting:ExternalLogin.Google.ClientSecret': 'Google Client Secret',
  'Setting:Notifications.Security.Email': '安全提醒同时发邮件',
  'SettingGroup:Display': '显示',
  'SettingGroup:Operations': '运维',
  'SettingGroup:Retention': '数据保留',
  'SettingGroup:Registration': '注册',
  'SettingGroup:Security': '登录与会话',
  'SettingGroup:Email': '邮件发送',
  'SettingGroup:ExternalLogin': '外部登录',
};

/**
 * 用户级覆盖：`${tenantKey}:${subjectId}:${settingName}` → 值，宿主用 `host`。键用主体标识
 * （Resource 形态下是令牌的 `sub`），不是 Mock persona，否则同租户的两个真实用户会串数据。
 * 与租户级覆盖一样存在 sessionStorage：后端把设置存进数据库，刷新后账户语言、时区不能丢。
 */
export const USER_SETTING_VALUES = new StoredMap('mock_user_settings');

/** 租户级覆盖：`${tenantKey}:${settingName}` → 值；宿主用 `host`。 */
export const TENANT_SETTING_VALUES = new StoredMap('mock_tenant_settings');

/** 一个外部登录提供方的有效配置。 */
export interface MockExternalLoginConfig {
  provider: string;
  enabled: boolean;
  clientId: string | null;
  clientSecret: string | null;
}

/**
 * 外部登录的有效配置：部署基线叠加宿主设置覆盖（宿主那一行，不是任何租户的覆盖），与真实后端的配置源顺序一致。
 * 提供方目录、绑定列表与状态端点都从这里判断，三处不会说法不一。
 */
export function externalLoginConfigs(): MockExternalLoginConfig[] {
  return EXTERNAL_LOGIN_PROVIDERS.map(({ provider, key }) => {
    // 清除覆盖（写 null）即删掉宿主那一行，读取回落到部署基线
    const value = (field: string): string | null => {
      const name = `ExternalLogin.${key}.${field}`;
      return TENANT_SETTING_VALUES.get(`host:${name}`) ?? EXTERNAL_LOGIN_DEPLOYMENT[name] ?? null;
    };
    return {
      provider,
      enabled: value('Enabled') === 'true',
      clientId: value('ClientId'),
      clientSecret: value('ClientSecret'),
    };
  });
}

/**
 * 凭据是否算"有"：与后端的 `string.IsNullOrWhiteSpace` 一致，只有空白也算没有。
 * 只用于判定，不改写存储的值。
 */
export function hasExternalLoginCredential(value: string | null): boolean {
  return value !== null && value.trim().length > 0;
}

/** 可用 = 已启用且两项凭据都有，真实后端据此登记认证方案。 */
export function isExternalLoginAvailable(config: MockExternalLoginConfig): boolean {
  return (
    config.enabled &&
    hasExternalLoginCredential(config.clientId) &&
    hasExternalLoginCredential(config.clientSecret)
  );
}

/** 当前可用的提供方标识，按标识排序：登录入口与绑定列表读这一份。 */
export function availableExternalProviders(): string[] {
  if (environment.preview) return [];
  return externalLoginConfigs()
    .filter(isExternalLoginAvailable)
    .map((config) => config.provider);
}
