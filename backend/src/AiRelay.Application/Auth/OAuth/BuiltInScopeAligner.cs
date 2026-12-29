using AiRelay.Application.Auth.Options;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using OpenIddict.Abstractions;

namespace AiRelay.Application.Auth.OAuth;

/// <summary>把 scope 表里的固定定义对齐到代码值，并补齐旧版本镜像出的行。</summary>
/// <remarks>
/// <para>不删任何行，其余服务 API 以库为准（开放应用页或服务访问清单维护）。
/// 旧行按 <see cref="ServiceApiCatalog.ReadLegacy"/> 的默认值补齐；已带目录属性的行与标准 scope 不动。</para>
/// <para>API 启动走 <see cref="AlignAsync"/>；DbMigrator 应用清单前只走 <see cref="AlignFixedScopesAsync"/>：
/// 旧行留给清单事务接管，清单被拒绝时不留下任何改写。</para>
/// </remarks>
public sealed class BuiltInScopeAligner(
    IOpenIddictScopeManager scopeManager,
    IOptions<OAuthResourceOptions> oauthOptions,
    ILogger<BuiltInScopeAligner> logger)
{
    /// <summary>内置服务 API（本服务自己的资源）的目录值。</summary>
    public static ServiceApi BuiltIn(string resource) =>
        new(resource, resource, "API", resource, ExchangeTarget: true, External: false, Disabled: false, BuiltIn: true);

    /// <summary>对齐固定 scope（含内置 API），再按默认值补齐旧镜像行。</summary>
    public async Task AlignAsync(CancellationToken cancellationToken = default)
    {
        await AlignFixedScopesAsync(cancellationToken);
        var resource = oauthOptions.Value.Resource;

        // 先读完再写：边枚举边更新会在同一连接上并发两条命令
        var legacy = new List<(object Scope, OpenIddictScopeDescriptor Descriptor, ServiceApi Api)>();
        await foreach (var scope in scopeManager.ListAsync(count: null, offset: null, cancellationToken))
        {
            var descriptor = new OpenIddictScopeDescriptor();
            await scopeManager.PopulateAsync(descriptor, scope, cancellationToken);
            if (descriptor.Name != resource && ServiceApiCatalog.ReadLegacy(descriptor) is { } api)
                legacy.Add((scope, descriptor, api));
        }

        foreach (var (scope, descriptor, api) in legacy)
        {
            ServiceApiCatalog.Write(descriptor, api.OwnerClientId, api.ExchangeTarget, api.External, api.Disabled);
            await scopeManager.UpdateAsync(scope, descriptor, cancellationToken);
            logger.LogInformation("Upgraded legacy service API scope {Scope}", api.Name);
        }
    }

    /// <summary>只对齐固定 scope（含内置 API），不动其他行。</summary>
    public async Task AlignFixedScopesAsync(CancellationToken cancellationToken = default)
    {
        var resource = oauthOptions.Value.Resource;
        foreach (var scope in OAuthScopes.Fixed(oauthOptions.Value))
            await EnsureFixedScopeAsync(scope, scope.Name == resource || scope.Name == OAuthScopes.ServiceToService, cancellationToken);
    }

    private async Task EnsureFixedScopeAsync(OAuthScope scope, bool builtInApi, CancellationToken cancellationToken)
    {
        var existing = await scopeManager.FindByNameAsync(scope.Name, cancellationToken);
        var descriptor = new OpenIddictScopeDescriptor();
        if (existing != null)
            await scopeManager.PopulateAsync(descriptor, existing, cancellationToken);

        var expected = builtInApi ? BuiltIn(scope.Name) with { DisplayName = scope.DisplayName } : null;
        if (existing != null && descriptor.DisplayName == scope.DisplayName && descriptor.Resources.SetEquals(scope.Resources) &&
            ServiceApiCatalog.Read(descriptor, scope.Name) == expected)
            return;

        descriptor.Name = scope.Name;
        descriptor.DisplayName = scope.DisplayName;
        descriptor.Resources.Clear();
        descriptor.Resources.UnionWith(scope.Resources);
        if (builtInApi)
            ServiceApiCatalog.Write(descriptor, scope.Name, exchangeTarget: true, external: false, disabled: false);

        if (existing == null)
            await scopeManager.CreateAsync(descriptor, cancellationToken);
        else
            await scopeManager.UpdateAsync(existing, descriptor, cancellationToken);
    }
}
