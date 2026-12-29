using AiRelay.Application.Auth.Options;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace AiRelay.Application.Auth.OAuth;

/// <summary>代码里固定的一个 scope。</summary>
/// <param name="Name">scope 名。</param>
/// <param name="DisplayName">展示名。</param>
/// <param name="Resources">授予该 scope 时访问令牌的受众（API 资源标识）。</param>
public sealed record OAuthScope(string Name, string DisplayName, IReadOnlyList<string> Resources);

/// <summary>固定的 scope 定义：标准 scope 与本服务自己的 API（内置服务 API）。</summary>
/// <remarks>
/// 服务端静态登记、启动对齐与配置校验用它，都是同步的。其余服务 API 登记在 scope 表里，
/// 运行期经 <see cref="ServiceApiCatalog"/> 查询。
/// </remarks>
public static class OAuthScopes
{
    public const string ServiceToService = "s2s";

    /// <summary>OIDC 标准 scope；它们不是服务 API。</summary>
    public static IReadOnlyList<OAuthScope> Standard { get; } =
    [
        new(Scopes.OpenId, "OpenID", []),
        new(Scopes.Profile, "Profile", []),
        new(Scopes.Email, "Email", []),
        new(Scopes.Roles, "Roles", []),
        new(Scopes.OfflineAccess, "Offline access", []),
    ];

    /// <summary>标准 scope 名。</summary>
    public static IReadOnlyList<string> StandardNames { get; } = [.. Standard.Select(scope => scope.Name)];

    /// <summary>标准 scope 加内置服务 API。</summary>
    public static IReadOnlyList<OAuthScope> Fixed(OAuthResourceOptions options)
    {
        var scopes = new List<OAuthScope>(Standard) { new(options.Resource, "API", [options.Resource]) };
        if (options.Resource != ServiceToService)
            scopes.Add(new(ServiceToService, "Service to service", [ServiceToService]));
        return scopes;
    }
}
