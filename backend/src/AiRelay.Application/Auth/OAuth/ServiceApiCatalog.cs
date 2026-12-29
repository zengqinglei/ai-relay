using System.Text.Json;
using AiRelay.Application.Auth.Options;
using Microsoft.Extensions.Options;
using OpenIddict.Abstractions;

namespace AiRelay.Application.Auth.OAuth;

/// <summary>一个服务 API：scope 表里登记过目录属性的一行。</summary>
/// <param name="Name">scope 名。</param>
/// <param name="Audience">授予它时访问令牌的受众。</param>
/// <param name="DisplayName">显示名。</param>
/// <param name="OwnerClientId">所属客户端：交换以它为受众的用户令牌时，只有这个客户端算资源所有者。</param>
/// <param name="ExchangeTarget">可作令牌交换的目标。</param>
/// <param name="External">对外开放：外部合作方只能被授予这类 API。</param>
/// <param name="Disabled">停用：不再签发以它为受众的新令牌。</param>
/// <param name="BuiltIn">本服务自己的 API（<see cref="OAuthResourceOptions.Resource"/>），只读。</param>
public sealed record ServiceApi(
    string Name,
    string Audience,
    string? DisplayName,
    string OwnerClientId,
    bool ExchangeTarget,
    bool External,
    bool Disabled,
    bool BuiltIn);

/// <summary>服务 API 目录：签发、交换归属与管理界面都从 scope 表读，不缓存（行数很少）。</summary>
/// <remarks>
/// 一行 scope 有没有 <see cref="OwnerClientIdProperty"/> 等属性键，区分它是已登记的服务 API 还是旧版本按配置镜像出的行
/// （<see cref="ReadLegacy"/>）；旧行由 <see cref="BuiltInScopeAligner"/> 补齐。标准 scope 没有这些键，不算服务 API。
/// </remarks>
public sealed class ServiceApiCatalog(IOpenIddictScopeManager scopeManager, IOptions<OAuthResourceOptions> oauthOptions)
{
    public const string OwnerClientIdProperty = "owner_client_id";
    public const string ExchangeTargetProperty = "exchange_target";
    public const string ExternalProperty = "external";
    public const string DisabledProperty = "disabled";

    /// <summary>全部服务 API（含内置与已停用的），按名称排序。</summary>
    public async Task<IReadOnlyList<ServiceApi>> ListAsync(CancellationToken cancellationToken = default)
    {
        var apis = new List<ServiceApi>();
        await foreach (var scope in scopeManager.ListAsync(count: null, offset: null, cancellationToken))
        {
            var descriptor = new OpenIddictScopeDescriptor();
            await scopeManager.PopulateAsync(descriptor, scope, cancellationToken);
            if (Read(descriptor, oauthOptions.Value.Resource) is { } api)
                apis.Add(api);
        }

        return apis.OrderBy(api => api.Name, StringComparer.Ordinal).ToList();
    }

    /// <summary>按名称查服务 API；不存在或不是服务 API 时为 <c>null</c>。</summary>
    public async Task<ServiceApi?> FindAsync(string name, CancellationToken cancellationToken = default)
    {
        if (await scopeManager.FindByNameAsync(name, cancellationToken) is not { } scope)
            return null;
        var descriptor = new OpenIddictScopeDescriptor();
        await scopeManager.PopulateAsync(descriptor, scope, cancellationToken);
        return Read(descriptor, oauthOptions.Value.Resource);
    }

    /// <summary>授予这些 scope 时访问令牌的受众。</summary>
    public async Task<IReadOnlyList<string>> ResourcesOfAsync(IEnumerable<string> scopes, CancellationToken cancellationToken = default)
    {
        var resources = new List<string>();
        await foreach (var resource in scopeManager.ListResourcesAsync([.. scopes.Distinct(StringComparer.Ordinal)], cancellationToken))
            resources.Add(resource);
        return resources.Distinct(StringComparer.Ordinal).ToList();
    }

    /// <summary>所属客户端是 <paramref name="clientId"/> 的服务 API 的受众；停用的也算。</summary>
    public async Task<IReadOnlyList<string>> OwnedByAsync(string clientId, CancellationToken cancellationToken = default) =>
        (await ListAsync(cancellationToken)).Where(api => api.OwnerClientId == clientId).Select(api => api.Audience).ToList();

    /// <summary>这些 scope 里有没有已停用的服务 API。</summary>
    public async Task<bool> AnyDisabledAsync(IEnumerable<string> scopes, CancellationToken cancellationToken = default)
    {
        var names = scopes.ToHashSet(StringComparer.Ordinal);
        return (await ListAsync(cancellationToken)).Any(api => api.Disabled && names.Contains(api.Name));
    }

    /// <summary>这些受众里有没有已停用的服务 API。</summary>
    public async Task<bool> AnyAudienceDisabledAsync(IEnumerable<string> audiences, CancellationToken cancellationToken = default)
    {
        var set = audiences.ToHashSet(StringComparer.Ordinal);
        return (await ListAsync(cancellationToken)).Any(api => api.Disabled && set.Contains(api.Audience));
    }

    /// <summary>读出 scope 行的服务 API 属性；没有目录属性键时为 <c>null</c>。</summary>
    public static ServiceApi? Read(OpenIddictScopeDescriptor descriptor, string builtInResource)
    {
        if (descriptor.Name is not { } name ||
            !descriptor.Properties.TryGetValue(OwnerClientIdProperty, out var owner) || owner.ValueKind != JsonValueKind.String)
            return null;
        return new ServiceApi(
            name,
            descriptor.Resources.FirstOrDefault() ?? string.Empty,
            descriptor.DisplayName,
            owner.GetString()!,
            IsTrue(descriptor, ExchangeTargetProperty),
            IsTrue(descriptor, ExternalProperty),
            IsTrue(descriptor, DisabledProperty),
            name == builtInResource || name == OAuthScopes.ServiceToService);
    }

    /// <summary>旧版本按 <c>OAuth:ApiResources</c> 镜像出的行（非标准 scope、有受众、没有目录属性键），按旧配置的默认值读出；其余为 <c>null</c>。</summary>
    /// <remarks>
    /// 旧配置的行名是 <c>Scope ?? Name</c>、受众是 <c>Name</c>，不填 <c>OwnerClientId</c> 时所属客户端取 <c>Name</c>：
    /// 所以默认所属客户端是这一行保存的受众，不是行名；可作交换目标。API 启动与 DbMigrator 共用这一判定。
    /// </remarks>
    public static ServiceApi? ReadLegacy(OpenIddictScopeDescriptor descriptor)
    {
        if (descriptor.Name is not { } name || OAuthScopes.StandardNames.Contains(name) ||
            descriptor.Properties.ContainsKey(OwnerClientIdProperty) || descriptor.Resources.FirstOrDefault() is not { } audience)
            return null;
        return new ServiceApi(name, audience, descriptor.DisplayName, audience, ExchangeTarget: true, External: false, Disabled: false, BuiltIn: false);
    }

    /// <summary>写入目录属性键，其余属性原样保留。</summary>
    public static void Write(OpenIddictScopeDescriptor descriptor, string ownerClientId, bool exchangeTarget, bool external, bool disabled)
    {
        descriptor.Properties[OwnerClientIdProperty] = JsonSerializer.SerializeToElement(ownerClientId);
        descriptor.Properties[ExchangeTargetProperty] = JsonSerializer.SerializeToElement(exchangeTarget);
        descriptor.Properties[ExternalProperty] = JsonSerializer.SerializeToElement(external);
        descriptor.Properties[DisabledProperty] = JsonSerializer.SerializeToElement(disabled);
    }

    private static bool IsTrue(OpenIddictScopeDescriptor descriptor, string key) =>
        descriptor.Properties.TryGetValue(key, out var value) && value.ValueKind == JsonValueKind.True;
}
