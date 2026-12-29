namespace AiRelay.Application.OpenApplications.Errors;

/// <summary>OpenApp 业务错误码。</summary>
public static class OpenAppErrorCodes
{
    public const string ApplicationTypeUnsupported = "OpenApp:ApplicationTypeUnsupported";
    public const string ClientIdReserved = "OpenApp:ClientIdReserved";
    public const string ClientIdTaken = "OpenApp:ClientIdTaken";
    public const string UpdateFailed = "OpenApp:UpdateFailed";
    public const string CreateFailed = "OpenApp:CreateFailed";
    public const string MachinePermissionRejected = "OpenApp:MachinePermissionRejected";
    public const string NotFound = "OpenApp:NotFound";
    public const string PkceRequired = "OpenApp:PkceRequired";
    public const string ScopeUnsupported = "OpenApp:ScopeUnsupported";
    public const string SecretResetConfidentialOnly = "OpenApp:SecretResetConfidentialOnly";
    public const string ServiceClientManagedSeparately = "OpenApp:ServiceClientManagedSeparately";
}
