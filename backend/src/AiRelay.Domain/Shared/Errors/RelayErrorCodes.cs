namespace AiRelay.Domain.Shared.Errors;

/// <summary>代理用例的业务错误。外部协议的 HTTP 状态与厂商错误体在代理边界处理。</summary>
public static class RelayErrorCodes
{
    public const string InvalidRequest = "Relay:InvalidRequest";
    public const string Unauthenticated = "Relay:Unauthenticated";
    public const string Forbidden = "Relay:Forbidden";
    public const string NotFound = "Relay:NotFound";
    public const string ProviderOAuthConfiguration = "Relay:ProviderOAuthConfiguration";
    public const string Unavailable = "Relay:Unavailable";
}
