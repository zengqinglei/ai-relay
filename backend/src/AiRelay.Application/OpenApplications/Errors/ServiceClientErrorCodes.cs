namespace AiRelay.Application.OpenApplications.Errors;

/// <summary>机器客户端业务错误码。</summary>
public static class ServiceClientErrorCodes
{
    public const string ClientIdInvalid = "ServiceClient:ClientIdInvalid";
    public const string ClientIdReserved = "ServiceClient:ClientIdReserved";
    public const string ClientIdTaken = "ServiceClient:ClientIdTaken";
    public const string ExchangeTargetInvalid = "ServiceClient:ExchangeTargetInvalid";
    public const string NotFound = "ServiceClient:NotFound";
    public const string OwnsServiceApi = "ServiceClient:OwnsServiceApi";
    public const string PartnerExchangeNotAllowed = "ServiceClient:PartnerExchangeNotAllowed";
    public const string PartnerScopeNotExternal = "ServiceClient:PartnerScopeNotExternal";
    public const string ScopeUnsupported = "ServiceClient:ScopeUnsupported";
}
