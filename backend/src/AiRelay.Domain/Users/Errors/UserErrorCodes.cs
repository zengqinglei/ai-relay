namespace AiRelay.Domain.Users.Errors;

/// <summary>User 业务错误码。</summary>
public static class UserErrorCodes
{
    public const string AvatarInvalid = "User:AvatarInvalid";
    public const string AvatarTooLarge = "User:AvatarTooLarge";
    public const string EmailTaken = "User:EmailTaken";
    public const string ManageRolesRequired = "User:ManageRolesRequired";
    public const string NotFound = "User:NotFound";
    public const string RolesNotFound = "User:RolesNotFound";
    /// <summary>不能删除自己：默认 400，不登记映射。</summary>
    public const string SelfDeleteForbidden = "User:SelfDeleteForbidden";
    /// <summary>不能停用自己：默认 400，不登记映射。</summary>
    public const string SelfDisableForbidden = "User:SelfDisableForbidden";
    /// <summary>不能经用户管理重置自己的两步验证（会绕过自助停用的再认证与组织的强制策略）：默认 400，不登记映射。</summary>
    public const string SelfTwoFactorResetForbidden = "User:SelfTwoFactorResetForbidden";
    public const string SortingCredentialsForbidden = "User:SortingCredentialsForbidden";
    public const string SuperAdminDeleteForbidden = "User:SuperAdminDeleteForbidden";
    public const string SuperAdminDisableForbidden = "User:SuperAdminDisableForbidden";
    public const string SuperAdminDisableSelfForbidden = "User:SuperAdminDisableSelfForbidden";
    public const string SuperAdminOperationForbidden = "User:SuperAdminOperationForbidden";
    public const string SuperAdminResetPasswordForbidden = "User:SuperAdminResetPasswordForbidden";
    public const string SuperAdminUpdateForbidden = "User:SuperAdminUpdateForbidden";
    public const string UsernameTaken = "User:UsernameTaken";
}
