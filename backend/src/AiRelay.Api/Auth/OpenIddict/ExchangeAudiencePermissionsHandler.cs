using OpenIddict.Abstractions;
using OpenIddict.Server;

namespace AiRelay.Api.Auth.OpenIddict;

/// <summary>常规令牌交换的受众权限交给令牌端点判定，其余请求交给官方处理器。</summary>
/// <remarks>
/// 官方处理器对未授予的受众答 <c>invalid_request</c>；RFC 8693 §2.2.2 建议受众不可接受时答 <c>invalid_target</c>。
/// 常规交换由令牌端点按客户端的 <c>aud:</c> 权限与服务 API 目录一次判定并答 <c>invalid_target</c>；
/// 其他授权类型照常委托官方处理器。
/// </remarks>
internal sealed class ExchangeAudiencePermissionsHandler(IOpenIddictApplicationManager applicationManager)
    : IOpenIddictServerHandler<OpenIddictServerEvents.ValidateTokenRequestContext>
{
    private readonly OpenIddictServerHandlers.Exchange.ValidateAudiencePermissions _official = new(applicationManager);

    public ValueTask HandleAsync(OpenIddictServerEvents.ValidateTokenRequestContext context)
    {
        if (context.Request.IsTokenExchangeGrantType())
            return ValueTask.CompletedTask;
        return _official.HandleAsync(context);
    }
}
