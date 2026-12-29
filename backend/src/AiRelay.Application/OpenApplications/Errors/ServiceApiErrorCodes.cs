namespace AiRelay.Application.OpenApplications.Errors;

/// <summary>服务 API 业务错误码。</summary>
public static class ServiceApiErrorCodes
{
    public const string AudienceInvalid = "ServiceApi:AudienceInvalid";
    public const string AudienceTaken = "ServiceApi:AudienceTaken";
    public const string BuiltInReadOnly = "ServiceApi:BuiltInReadOnly";
    public const string Disabled = "ServiceApi:Disabled";
    public const string GrantedToPartner = "ServiceApi:GrantedToPartner";
    public const string NameInvalid = "ServiceApi:NameInvalid";
    public const string NameTaken = "ServiceApi:NameTaken";
    public const string NotFound = "ServiceApi:NotFound";
    public const string OwnerClientInvalid = "ServiceApi:OwnerClientInvalid";
    public const string OwnerIsPartner = "ServiceApi:OwnerIsPartner";
}
