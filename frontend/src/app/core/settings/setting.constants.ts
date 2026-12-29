/** 设置名常量，与后端 `SettingConstant` 逐字一致。 */
export const SETTINGS = {
  display: {
    language: 'Display.Language',
    timeZone: 'Display.TimeZone',
    theme: 'Display.Theme',
  },
  logging: {
    minimumLevel: 'Logging.MinimumLevel',
    requestLogging: 'Logging.RequestLogging',
  },
  telemetry: {
    exportEnabled: 'Telemetry.Export.Enabled',
    exportEndpoint: 'Telemetry.Export.Endpoint',
    exportHeaders: 'Telemetry.Export.Headers',
  },
  auditRetention: {
    enabled: 'Audit.RetentionEnabled',
    days: 'Audit.RetentionDays',
  },
  registration: {
    enabled: 'Registration.Enabled',
    externalEnabled: 'ExternalRegistration.Enabled',
    captchaExpiryMinutes: 'Registration.CaptchaExpiryMinutes',
    emailCodeExpiryMinutes: 'Registration.EmailCodeExpiryMinutes',
    emailCodeSendIntervalSeconds: 'Registration.EmailCodeSendIntervalSeconds',
  },
  security: {
    recentVerificationEnabled: 'Security.RecentVerification.Enabled',
    recentVerificationWindowMinutes: 'Security.RecentVerification.WindowMinutes',
    lockoutMaxFailedAttempts: 'Security.LockoutMaxFailedAttempts',
    lockoutDurationMinutes: 'Security.LockoutDurationMinutes',
    requireTwoFactor: 'Security.RequireTwoFactor',
    allowEmailTwoFactor: 'Security.AllowEmailTwoFactor',
    rememberDeviceDays: 'Security.RememberDeviceDays',
    allowKeepSignedIn: 'Security.AllowKeepSignedIn',
    sessionIdleTimeoutDays: 'Security.SessionIdleTimeoutDays',
  },
  email: {
    smtpHost: 'Email.SmtpHost',
    smtpPort: 'Email.SmtpPort',
    smtpEnableSsl: 'Email.SmtpEnableSsl',
    smtpUsername: 'Email.SmtpUsername',
    smtpPassword: 'Email.SmtpPassword',
    defaultFromAddress: 'Email.DefaultFromAddress',
    defaultFromName: 'Email.DefaultFromName',
  },
  externalLogin: {
    githubEnabled: 'ExternalLogin.Github.Enabled',
    googleEnabled: 'ExternalLogin.Google.Enabled',
  },
} as const;
