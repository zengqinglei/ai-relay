namespace AiRelay.Application.OpenApplications.Errors;

/// <summary>服务访问清单的业务错误码；清单里各项的规则沿用服务 API 与机器客户端的错误码。</summary>
public static class ServiceAccessErrorCodes
{
    public const string AudienceImmutable = "ServiceAccess:AudienceImmutable";
    public const string SecretNotAllowed = "ServiceAccess:SecretNotAllowed";
    public const string VersionUnsupported = "ServiceAccess:VersionUnsupported";
}
