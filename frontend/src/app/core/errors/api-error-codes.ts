/**
 * 前端需要按值分支的后端错误码，与后端常量（`AuthErrorCodes`、`SecurityErrorCodes`、
 * `PermissionErrorCodes`）逐字一致；只用于展示的码不收。
 */
export const API_ERROR_CODES = {
  /** 保存权限授予时版本已过期（他人抢先保存）：重新加载，不静默覆盖。 */
  permissionConcurrencyConflict: 'Permission:ConcurrencyConflict',

  /** 连续认证失败触发的临时锁定：与会话失效共用 401，但会话仍有效，拦截器须据此放行。 */
  userTemporarilyLockedOut: 'Auth:UserTemporarilyLockedOut',

  /** 组织要求两步验证而本人尚未启用：带去设置页。 */
  twoFactorSetupRequired: 'Auth:TwoFactorSetupRequired',

  /** 两步验证码不正确：停在当前页重试，不退出挑战流程。 */
  twoFactorCodeInvalid: 'Auth:TwoFactorCodeInvalid',

  /** 敏感操作要求近期多因素验证而会话不满足：弹出「确认是你本人」，用第二因子验证后重发原请求。 */
  recentVerificationRequired: 'Auth:RecentVerificationRequired',

  /** 没有第二因子的账号认证时刻已超出有效期：对话框里输入口令确认是本人后重发原请求。 */
  reauthenticationRequired: 'Auth:ReauthenticationRequired',

  /** 再认证时出示的当前口令不正确：留在输入口令的地方重输。 */
  currentPasswordIncorrect: 'Security:CurrentPasswordIncorrect',

  /** 认证时刻已超出有效期，而账号没有可在页面内出示的凭证（只有外部登录）：重新登录才能继续。 */
  signInAgainRequired: 'Auth:SignInAgainRequired',

  /** 这一次两步验证设置已失效（过期、别处重新开始或凭据变过）：清掉二维码与密钥，请本人重新开始。 */
  twoFactorSetupExpired: 'Auth:TwoFactorSetupExpired',

  /** 这次登录的第二步已失效（过期、次数用完）：回到密码那一步。 */
  twoFactorChallengeExpired: 'Auth:TwoFactorChallengeExpired',

  /** 账号被管理员锁定：登录无法继续。 */
  userLockedOut: 'Auth:UserLockedOut',

  /** 账号已停用：登录无法继续。 */
  userDisabled: 'Auth:UserDisabled',

  /** 这种第二步方式此刻不能用（组织关闭、邮箱改为未验证、这次登录只认独立因子）：就地说明，改用其他方式。 */
  twoFactorMethodUnavailable: 'Auth:TwoFactorMethodUnavailable',

  /** 通行密钥断言没通过（签名不对、不是本人的、计数器回退）：就地说明，可以再试一次。 */
  passkeyVerificationFailed: 'Auth:PasskeyVerificationFailed',

  /** 这次通行密钥仪式已失效（过期或被新的一次取代）：重新取选项再试，不算失败。 */
  passkeyCeremonyExpired: 'Auth:PasskeyCeremonyExpired',

  /** 部署没有配置通行密钥的依赖方：收起通行密钥的入口。 */
  passkeyUnavailable: 'Auth:PasskeyUnavailable',

  /** 第二步的邮箱验证码已失效（没发过、已过期、次数用完）：就地说明，重新获取，不算输错。 */
  emailCodeExpired: 'Auth:EmailCodeExpired',
} as const;
