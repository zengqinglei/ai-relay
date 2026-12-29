using System.Text.Json;
using System.Text.RegularExpressions;
using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.OpenApplications.Errors;
using Leistd.ExceptionHandling;
using OpenIddict.Abstractions;

namespace AiRelay.Application.OpenApplications;

/// <summary>机器客户端（<c>applicationType=service</c>）可调用的服务 API 与交换授权。</summary>
/// <param name="Scopes">可调用的服务 API 名，每项落盘为一条 <c>scp:</c> 权限。</param>
/// <param name="ClientCredentials">允许直接调用（<c>gt:client_credentials</c>）。</param>
/// <param name="TokenExchange">允许令牌交换。</param>
/// <param name="ExchangeTargets">交换目标的服务 API 名，必须也在 <paramref name="Scopes"/> 里；每项落盘为一条 <c>aud:</c> 权限。</param>
public sealed record ServiceClientGrants(
    IReadOnlyList<string> Scopes,
    bool ClientCredentials,
    bool TokenExchange,
    IReadOnlyList<string> ExchangeTargets);

/// <summary>机器客户端的类别、合作方属性与权限落盘规则：界面按服务 API 勾选，这里换成 OpenIddict 权限串并回读。</summary>
/// <remarks>类别缺省按内部服务处理，旧客户端不用回填。</remarks>
public static class ServiceClientDirectory
{
    public const string KindProperty = "client_kind";
    public const string PartnerNameProperty = "partner_name";
    public const string PartnerContactProperty = "partner_contact";
    public const string PartnerNoteProperty = "partner_note";

    /// <summary>机器客户端的应用类型；OpenIddict 只为 web 与 native 提供常量。</summary>
    public const string ApplicationType = "service";

    public const string InternalKind = "internal";
    public const string PartnerKind = "partner";

    /// <summary>留给内部服务的 client_id 后缀：外部合作方与新建的交互应用不能用。</summary>
    public const string InternalSuffix = "-service";

    private const string ClientIdPattern = "^[a-z0-9][a-z0-9._-]{1,99}$";

    /// <summary>读类别；缺省或无法识别时为内部服务。</summary>
    public static string ReadKind(IReadOnlyDictionary<string, JsonElement> properties) =>
        properties.TryGetValue(KindProperty, out var value) && value.ValueKind == JsonValueKind.String && value.GetString() == PartnerKind
            ? PartnerKind
            : InternalKind;

    /// <summary>读一个字符串属性，未登记时为空。</summary>
    public static string? ReadString(IReadOnlyDictionary<string, JsonElement> properties, string key) =>
        properties.TryGetValue(key, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    /// <summary>新建时的 client_id 规则。</summary>
    public static void ValidateClientId(string clientId, string kind)
    {
        if (!Regex.IsMatch(clientId, ClientIdPattern, RegexOptions.CultureInvariant))
            throw new BusinessException(ServiceClientErrorCodes.ClientIdInvalid, $"Invalid client ID: {clientId}").WithData("ClientId", clientId);
        if (kind == PartnerKind && clientId.EndsWith(InternalSuffix, StringComparison.Ordinal))
            throw new BusinessException(ServiceClientErrorCodes.ClientIdReserved, $"The suffix {InternalSuffix} is reserved for internal services: {clientId}")
                .WithData("ClientId", clientId);
    }

    /// <summary>授权的组合规则。</summary>
    /// <param name="kind">客户端类别。</param>
    /// <param name="grants">本次要保存的授权，已经 <see cref="Normalize"/>。</param>
    /// <param name="previous">此前的授权；新建时为 <c>null</c>。原本就有的停用项与交换目标原样保留。</param>
    /// <param name="apis">服务 API 目录。</param>
    public static void Validate(string kind, ServiceClientGrants grants, ServiceClientGrants? previous, IReadOnlyList<ServiceApi> apis)
    {
        var byName = apis.ToDictionary(api => api.Name, StringComparer.Ordinal);
        foreach (var scope in grants.Scopes.Where(scope => !byName.ContainsKey(scope)))
            throw new BusinessException(ServiceClientErrorCodes.ScopeUnsupported, $"Not a service API: {scope}").WithData("Scope", scope);
        ServiceApiRules.EnsureNotNewlyDisabled(grants.Scopes, previous?.Scopes ?? [], apis);

        if (kind == PartnerKind)
        {
            foreach (var scope in grants.Scopes.Where(scope => !byName[scope].External))
                throw new BusinessException(ServiceClientErrorCodes.PartnerScopeNotExternal, $"Partners can only be granted external service APIs: {scope}")
                    .WithData("Scope", scope);
            if (grants.TokenExchange)
                throw new BusinessException(ServiceClientErrorCodes.PartnerExchangeNotAllowed, "Partners cannot use token exchange.");
        }

        var previousTargets = (previous?.ExchangeTargets ?? []).ToHashSet(StringComparer.Ordinal);
        foreach (var target in grants.ExchangeTargets.Where(target => !grants.Scopes.Contains(target)))
            throw new BusinessException(ServiceClientErrorCodes.ExchangeTargetInvalid, $"Invalid exchange target: {target}")
                .WithData("Target", target);
        // 停用先于目标资格判定：新增的停用目标统一答 ServiceApi:Disabled
        ServiceApiRules.EnsureNotNewlyDisabled(grants.ExchangeTargets, previousTargets, apis);
        foreach (var target in grants.ExchangeTargets.Where(target => !previousTargets.Contains(target) && !byName[target].ExchangeTarget))
            throw new BusinessException(ServiceClientErrorCodes.ExchangeTargetInvalid, $"Invalid exchange target: {target}")
                .WithData("Target", target);
    }

    /// <summary>去重；关闭交换时清空交换目标。</summary>
    public static ServiceClientGrants Normalize(ServiceClientGrants grants) => grants with
    {
        Scopes = grants.Scopes.Select(scope => scope.Trim()).Where(scope => scope.Length > 0).Distinct(StringComparer.Ordinal).ToList(),
        ExchangeTargets = grants.TokenExchange
            ? grants.ExchangeTargets.Select(target => target.Trim()).Where(target => target.Length > 0).Distinct(StringComparer.Ordinal).ToList()
            : []
    };

    /// <summary>从权限串回读授权：只认目录里的服务 API；交换目标是受众能对上 <c>aud:</c> 权限、也在可调用范围里的 API。</summary>
    public static ServiceClientGrants Read(IReadOnlyCollection<string> permissions, IReadOnlyList<ServiceApi> apis)
    {
        var scopes = apis
            .Where(api => permissions.Contains(OpenIddictConstants.Permissions.Prefixes.Scope + api.Name))
            .Select(api => api.Name)
            .ToList();
        var targets = apis
            .Where(api => scopes.Contains(api.Name) && permissions.Contains(OpenIddictConstants.Permissions.Prefixes.Audience + api.Audience))
            .Select(api => api.Name)
            .ToList();
        return new ServiceClientGrants(
            scopes,
            permissions.Contains(OpenIddictConstants.Permissions.GrantTypes.ClientCredentials),
            permissions.Contains(OpenIddictConstants.Permissions.GrantTypes.TokenExchange),
            targets);
    }

    /// <summary>整体重写权限：固定有 <c>ept:token</c>，其余按授权逐项落盘。</summary>
    public static void Write(HashSet<string> permissions, ServiceClientGrants grants, IReadOnlyList<ServiceApi> apis)
    {
        permissions.Clear();
        permissions.Add(OpenIddictConstants.Permissions.Endpoints.Token);
        foreach (var scope in grants.Scopes)
            permissions.Add(OpenIddictConstants.Permissions.Prefixes.Scope + scope);
        if (grants.ClientCredentials)
            permissions.Add(OpenIddictConstants.Permissions.GrantTypes.ClientCredentials);
        if (!grants.TokenExchange)
            return;

        permissions.Add(OpenIddictConstants.Permissions.GrantTypes.TokenExchange);
        foreach (var target in grants.ExchangeTargets)
            permissions.Add(OpenIddictConstants.Permissions.Prefixes.Audience + apis.First(api => api.Name == target).Audience);
    }
}
