using System.Security.Cryptography;
using System.Text.Json;
using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.Auth.Options;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OpenApplications.Errors;
using AiRelay.Application.OpenApplications.Mappings;
using AiRelay.Domain.Auth.Abstractions;
using Leistd.ExceptionHandling;
using Leistd.Timing;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using OpenIddict.Abstractions;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace AiRelay.Application.OpenApplications;

/// <summary>当前环境里与清单相关的状态：服务 API 目录（含按默认值读出的旧镜像行与内置 API）与全部客户端。</summary>
/// <param name="Apis">服务 API 目录，按名称排序；内置 API 总是在内（库里缺时按代码定义）。</param>
/// <param name="LegacyApis">还没有目录属性的旧镜像行的名称：清单里同名时显示为对齐，应用时补齐属性。</param>
/// <param name="Clients">全部 OpenIddict 客户端。</param>
/// <param name="BuiltInMissing">库里还没有内置 API 的行：<see cref="Apis"/> 仍按代码定义带上它供引用，预演把它列为待新建（由内置对齐创建）。</param>
public sealed record ServiceAccessSnapshot(
    IReadOnlyList<ServiceApi> Apis,
    IReadOnlySet<string> LegacyApis,
    IReadOnlyList<ServiceAccessClient> Clients,
    bool BuiltInMissing = false)
{
    /// <summary>OIDC 表还不存在的库：只有按代码定义、待新建的内置 API。</summary>
    public static ServiceAccessSnapshot Empty(string builtInResource) =>
        new([BuiltInScopeAligner.BuiltIn(builtInResource)], new HashSet<string>(StringComparer.Ordinal), [], BuiltInMissing: true);
}

/// <summary>一个已登记的客户端。</summary>
/// <param name="ClientId">Client ID。</param>
/// <param name="DisplayName">显示名。</param>
/// <param name="Machine">机器客户端（<c>applicationType=service</c>）；否则是交互应用。</param>
/// <param name="Kind">机器客户端的类别。</param>
/// <param name="Permissions">OpenIddict 权限串。</param>
public sealed record ServiceAccessClient(
    string ClientId,
    string? DisplayName,
    bool Machine,
    string Kind,
    IReadOnlyCollection<string> Permissions);

/// <summary>清单里一个内部服务客户端的规范化结果。</summary>
public sealed record ServiceAccessManifestClient(string ClientId, string? DisplayName, ServiceClientGrants Grants, string? Secret);

/// <summary>整份清单校验通过后的写入计划。</summary>
/// <param name="CreateApis">新建的服务 API。</param>
/// <param name="UpdateApis">要对齐的服务 API（含旧镜像行）。</param>
/// <param name="CreateClients">新建的客户端。</param>
/// <param name="UpdateClients">要对齐的客户端。</param>
/// <param name="Catalog">应用后的服务 API 目录，客户端的交换目标按它换成受众。</param>
/// <param name="Preview">对外展示的差异。</param>
public sealed record ServiceAccessPlan(
    IReadOnlyList<ServiceApi> CreateApis,
    IReadOnlyList<ServiceApi> UpdateApis,
    IReadOnlyList<ServiceAccessManifestClient> CreateClients,
    IReadOnlyList<ServiceAccessManifestClient> UpdateClients,
    IReadOnlyList<ServiceApi> Catalog,
    ServiceAccessPreviewOutputDto Preview);

/// <summary>新建客户端的一次性密钥。</summary>
public sealed record ServiceAccessApplyResult(ServiceAccessPreviewOutputDto Preview, IReadOnlyList<ServiceAccessSecretOutputDto> Secrets);

/// <summary>服务访问清单的导出、预演与应用：界面与 DbMigrator 共用。</summary>
/// <remarks>
/// <para>清单是声明的目标状态：缺的新建、不一致的对齐到清单值，当前环境多出来的项只列出、不删除。
/// 整份先按「当前目录 + 清单」合并后的结果校验，任何一项不通过就全部拒绝。</para>
/// <para>与界面逐项编辑的差别：允许授予已停用或不可作交换目标的 API（如实重建源环境的状态）；受众登记后不可修改；
/// <c>secret</c> 只在执行方的宿主是开发环境时接受，只用于新建的客户端。</para>
/// <para>写入在 <see cref="IOpenIddictStoreTransaction"/> 的一个事务里：先建新客户端的记录（不带授权），再写 API，
/// 最后把客户端的授权写成最终值；提交之后才交出密钥。</para>
/// </remarks>
public sealed class ServiceAccessManifestApplier(
    IOpenIddictScopeManager scopeManager,
    IOpenIddictApplicationManager applicationManager,
    IOpenIddictStoreTransaction transaction,
    IOptions<OAuthResourceOptions> oauthOptions,
    IHostEnvironment environment,
    IClock clock,
    ILogger<ServiceAccessManifestApplier> logger)
{
    private string BuiltInResource => oauthOptions.Value.Resource;

    /// <summary>当前环境的清单：非内置的服务 API 与内部服务客户端，按名称排序，不含密钥。</summary>
    public async Task<ServiceAccessManifestDto> ExportAsync(CancellationToken cancellationToken = default)
    {
        var snapshot = await LoadAsync(cancellationToken);
        return new ServiceAccessManifestDto
        {
            ServiceApis = snapshot.Apis.Where(api => !api.BuiltIn).Select(api => new ServiceAccessManifestApiDto
            {
                Name = api.Name,
                Audience = api.Audience,
                DisplayName = api.DisplayName,
                OwnerClientId = api.OwnerClientId,
                ExchangeTarget = api.ExchangeTarget,
                External = api.External,
                Disabled = api.Disabled
            }).ToList(),
            ServiceClients = snapshot.Clients.Where(IsInternal).OrderBy(client => client.ClientId, StringComparer.Ordinal).Select(client =>
            {
                var grants = ServiceClientDirectory.Read(client.Permissions, snapshot.Apis);
                return new ServiceAccessManifestClientDto
                {
                    ClientId = client.ClientId,
                    DisplayName = client.DisplayName,
                    Scopes = [.. grants.Scopes],
                    ClientCredentials = grants.ClientCredentials,
                    TokenExchange = grants.TokenExchange,
                    ExchangeTargets = [.. grants.ExchangeTargets]
                };
            }).ToList()
        };
    }

    /// <summary>校验整份清单并给出差异，不写库。</summary>
    public async Task<ServiceAccessPreviewOutputDto> PreviewAsync(ServiceAccessManifestDto manifest, CancellationToken cancellationToken = default) =>
        Plan(manifest, await LoadAsync(cancellationToken), BuiltInResource, environment.IsDevelopment()).Preview;

    /// <summary>OIDC 表还不存在时的预演：按空目录加内置定义计算。</summary>
    public ServiceAccessPreviewOutputDto PreviewEmpty(ServiceAccessManifestDto manifest) =>
        Plan(manifest, ServiceAccessSnapshot.Empty(BuiltInResource), BuiltInResource, environment.IsDevelopment()).Preview;

    /// <summary>在一个事务里校验并应用整份清单；返回落库的差异与新建客户端的一次性密钥。</summary>
    public async Task<ServiceAccessApplyResult> ApplyAsync(ServiceAccessManifestDto manifest, CancellationToken cancellationToken = default)
    {
        ServiceAccessPlan plan = null!;
        var secrets = new List<ServiceAccessSecretOutputDto>();
        await transaction.ExecuteAsync(async token =>
        {
            plan = Plan(manifest, await LoadAsync(token), BuiltInResource, environment.IsDevelopment());

            foreach (var client in plan.CreateClients)
            {
                var secret = client.Secret ?? Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
                var descriptor = new OpenIddictApplicationDescriptor
                {
                    ClientId = client.ClientId,
                    DisplayName = client.DisplayName,
                    ApplicationType = ServiceClientDirectory.ApplicationType,
                    ClientType = ClientTypes.Confidential,
                    ConsentType = ConsentTypes.Implicit,
                    ClientSecret = secret,
                    Permissions = { OpenIddictConstants.Permissions.Endpoints.Token }
                };
                descriptor.Properties[OpenApplicationMappings.CreationTimePropertyName] = JsonSerializer.SerializeToElement(clock.Now);
                descriptor.Properties[ServiceClientDirectory.KindProperty] = JsonSerializer.SerializeToElement(ServiceClientDirectory.InternalKind);
                descriptor.Settings[OpenApplicationSettings.SessionBound] = OpenApplicationSettings.Format(false);
                await applicationManager.CreateAsync(descriptor, token);
                secrets.Add(new ServiceAccessSecretOutputDto { ClientId = client.ClientId, ClientSecret = secret });
            }

            foreach (var api in plan.CreateApis)
            {
                var descriptor = new OpenIddictScopeDescriptor { Name = api.Name, DisplayName = api.DisplayName };
                descriptor.Resources.Add(api.Audience);
                ServiceApiCatalog.Write(descriptor, api.OwnerClientId, api.ExchangeTarget, api.External, api.Disabled);
                await scopeManager.CreateAsync(descriptor, token);
            }

            foreach (var api in plan.UpdateApis)
            {
                var scope = (await scopeManager.FindByNameAsync(api.Name, token))!;
                var descriptor = new OpenIddictScopeDescriptor();
                await scopeManager.PopulateAsync(descriptor, scope, token);
                descriptor.DisplayName = api.DisplayName;
                ServiceApiCatalog.Write(descriptor, api.OwnerClientId, api.ExchangeTarget, api.External, api.Disabled);
                await scopeManager.UpdateAsync(scope, descriptor, token);
            }

            foreach (var client in plan.CreateClients.Concat(plan.UpdateClients))
            {
                var application = (await applicationManager.FindByClientIdAsync(client.ClientId, token))!;
                var descriptor = new OpenIddictApplicationDescriptor();
                await applicationManager.PopulateAsync(descriptor, application, token);
                descriptor.DisplayName = client.DisplayName;
                ServiceClientDirectory.Write(descriptor.Permissions, client.Grants, plan.Catalog);
                await applicationManager.UpdateAsync(application, descriptor, token);
            }
        }, cancellationToken);

        logger.LogInformation(
            "Service access manifest applied: {CreatedCount} created, {AlignedCount} aligned",
            plan.Preview.Created.Count, plan.Preview.Aligned.Count);
        return new ServiceAccessApplyResult(plan.Preview, secrets);
    }

    /// <summary>读当前目录与客户端；旧镜像行按默认值读出，内置 API 按代码定义。</summary>
    public async Task<ServiceAccessSnapshot> LoadAsync(CancellationToken cancellationToken = default)
    {
        var apis = new List<ServiceApi> { BuiltInScopeAligner.BuiltIn(BuiltInResource) };
        var legacy = new HashSet<string>(StringComparer.Ordinal);
        var builtInMissing = true;
        await foreach (var scope in scopeManager.ListAsync(count: null, offset: null, cancellationToken))
        {
            var descriptor = new OpenIddictScopeDescriptor();
            await scopeManager.PopulateAsync(descriptor, scope, cancellationToken);
            if (descriptor.Name == BuiltInResource)
            {
                builtInMissing = false;
                continue;
            }
            if (ServiceApiCatalog.Read(descriptor, BuiltInResource) is { } api)
                apis.Add(api);
            else if (ServiceApiCatalog.ReadLegacy(descriptor) is { } legacyApi)
            {
                apis.Add(legacyApi);
                legacy.Add(legacyApi.Name);
            }
        }

        var clients = new List<ServiceAccessClient>();
        await foreach (var application in applicationManager.ListAsync(count: null, offset: null, cancellationToken))
        {
            var descriptor = new OpenIddictApplicationDescriptor();
            await applicationManager.PopulateAsync(descriptor, application, cancellationToken);
            clients.Add(new ServiceAccessClient(
                descriptor.ClientId ?? string.Empty,
                descriptor.DisplayName,
                descriptor.ApplicationType == ServiceClientDirectory.ApplicationType,
                ServiceClientDirectory.ReadKind(descriptor.Properties),
                [.. descriptor.Permissions]));
        }

        return new ServiceAccessSnapshot(apis.OrderBy(api => api.Name, StringComparer.Ordinal).ToList(), legacy, clients, builtInMissing);
    }

    /// <summary>整份校验并计算差异与写入计划；任何一项不通过抛出 <see cref="BusinessException"/>，错误码与界面编辑一致。</summary>
    /// <param name="manifest">清单。</param>
    /// <param name="snapshot">当前环境。</param>
    /// <param name="builtInResource">内置 API 的名称（<see cref="OAuthResourceOptions.Resource"/>）。</param>
    /// <param name="allowSecrets">执行方的宿主是开发环境：接受新建客户端的 <c>secret</c>。</param>
    public static ServiceAccessPlan Plan(ServiceAccessManifestDto manifest, ServiceAccessSnapshot snapshot, string builtInResource, bool allowSecrets)
    {
        if (manifest.Version != ServiceAccessManifestDto.CurrentVersion)
            throw new BusinessException(ServiceAccessErrorCodes.VersionUnsupported, $"Unsupported manifest version: {manifest.Version}")
                .WithData("Version", manifest.Version);

        var currentApis = snapshot.Apis.ToDictionary(api => api.Name, StringComparer.Ordinal);
        var clients = snapshot.Clients.ToDictionary(client => client.ClientId, StringComparer.Ordinal);

        // API：格式、内置与标准 scope、受众不可修改
        var apis = (manifest.ServiceApis ?? []).Select(api => new ServiceApi(
            Required(api.Name), Required(api.Audience), Trimmed(api.DisplayName), Required(api.OwnerClientId),
            api.ExchangeTarget, api.External, api.Disabled, BuiltIn: false)).ToList();
        if (apis.GroupBy(api => api.Name, StringComparer.Ordinal).FirstOrDefault(group => group.Count() > 1) is { } duplicateApi)
            throw new BusinessException(ServiceApiErrorCodes.NameTaken, $"Service API name already exists: {duplicateApi.Key}").WithData("Name", duplicateApi.Key);
        foreach (var api in apis)
        {
            if (api.Name == builtInResource)
                throw new BusinessException(ServiceApiErrorCodes.BuiltInReadOnly, $"The built-in service API is read-only: {api.Name}").WithData("Name", api.Name);
            ServiceApiRules.ValidateNew(api.Name, api.Audience);
            if (currentApis.TryGetValue(api.Name, out var current) && current.Audience != api.Audience)
                throw new BusinessException(ServiceAccessErrorCodes.AudienceImmutable, $"The audience of a service API cannot change: {api.Name}")
                    .WithData("Name", api.Name);
        }

        var catalog = currentApis.Values.Where(api => apis.All(declared => declared.Name != api.Name)).Concat(apis)
            .OrderBy(api => api.Name, StringComparer.Ordinal).ToList();
        if (catalog.GroupBy(api => api.Audience, StringComparer.Ordinal).FirstOrDefault(group => group.Count() > 1) is { } duplicateAudience)
            throw new BusinessException(ServiceApiErrorCodes.AudienceTaken, $"Service API audience already exists: {duplicateAudience.Key}")
                .WithData("Audience", duplicateAudience.Key);
        var catalogNames = catalog.Select(api => api.Name).ToHashSet(StringComparer.Ordinal);

        // 客户端：都是内部服务客户端；Client ID 不能被交互应用或合作方占用
        var declaredClients = (manifest.ServiceClients ?? []).Select(client => new ServiceAccessManifestClient(
            Required(client.ClientId), Trimmed(client.DisplayName),
            ServiceClientDirectory.Normalize(new ServiceClientGrants(
                client.Scopes ?? [], client.ClientCredentials, client.TokenExchange, client.ExchangeTargets ?? [])),
            client.Secret)).ToList();
        if (declaredClients.GroupBy(client => client.ClientId, StringComparer.Ordinal).FirstOrDefault(group => group.Count() > 1) is { } duplicateClient)
            throw ClientIdTaken(duplicateClient.Key);
        foreach (var client in declaredClients)
        {
            ServiceClientDirectory.ValidateClientId(client.ClientId, ServiceClientDirectory.InternalKind);
            if (clients.TryGetValue(client.ClientId, out var existing) && !IsInternal(existing))
                throw ClientIdTaken(client.ClientId);
            if (client.Secret != null && !allowSecrets)
                throw new BusinessException(ServiceAccessErrorCodes.SecretNotAllowed, $"Client secrets are only accepted in the development environment: {client.ClientId}")
                    .WithData("ClientId", client.ClientId);
            // 声明的目标状态：已停用或不可作交换目标的 API 也能授予，只要目录或清单里有它
            foreach (var scope in client.Grants.Scopes.Where(scope => !catalogNames.Contains(scope)))
                throw new BusinessException(ServiceClientErrorCodes.ScopeUnsupported, $"Not a service API: {scope}").WithData("Scope", scope);
            foreach (var target in client.Grants.ExchangeTargets.Where(target => !client.Grants.Scopes.Contains(target)))
                throw new BusinessException(ServiceClientErrorCodes.ExchangeTargetInvalid, $"Invalid exchange target: {target}").WithData("Target", target);
        }

        // 所属客户端：新建或改了归属时必须是内部服务客户端；收回对外开放时不能还有合作方持有
        var declaredClientIds = declaredClients.Select(client => client.ClientId).ToHashSet(StringComparer.Ordinal);
        foreach (var api in apis)
        {
            currentApis.TryGetValue(api.Name, out var current);
            if (current?.OwnerClientId != api.OwnerClientId && !declaredClientIds.Contains(api.OwnerClientId))
            {
                if (!clients.TryGetValue(api.OwnerClientId, out var owner) || !owner.Machine)
                    throw new BusinessException(ServiceApiErrorCodes.OwnerClientInvalid, $"Not a machine client: {api.OwnerClientId}")
                        .WithData("ClientId", api.OwnerClientId);
                if (owner.Kind == ServiceClientDirectory.PartnerKind)
                    throw new BusinessException(ServiceApiErrorCodes.OwnerIsPartner, $"A partner cannot own a service API: {api.OwnerClientId}")
                        .WithData("ClientId", api.OwnerClientId);
            }

            if (current is { External: true } && !api.External &&
                snapshot.Clients.Where(client => client.Machine && client.Kind == ServiceClientDirectory.PartnerKind &&
                        client.Permissions.Contains(OpenIddictConstants.Permissions.Prefixes.Scope + api.Name))
                    .Select(client => client.ClientId).ToList() is { Count: > 0 } partners)
                throw new BusinessException(ServiceApiErrorCodes.GrantedToPartner,
                        $"Partners still hold this service API; revoke their grants first: {string.Join(", ", partners)}")
                    .WithData("Clients", string.Join(", ", partners));
        }

        // 差异
        var created = new List<ServiceAccessChangeOutputDto>();
        var aligned = new List<ServiceAccessChangeOutputDto>();
        var createApis = new List<ServiceApi>();
        var updateApis = new List<ServiceApi>();
        // 内置行由内置对齐创建，不进写入计划，只在预演里如实列出
        if (snapshot.BuiltInMissing)
            created.Add(Change(ServiceAccessChangeOutputDto.ServiceApiKind, builtInResource, []));
        foreach (var api in apis.OrderBy(api => api.Name, StringComparer.Ordinal))
        {
            if (!currentApis.TryGetValue(api.Name, out var current))
            {
                createApis.Add(api);
                created.Add(Change(ServiceAccessChangeOutputDto.ServiceApiKind, api.Name, []));
                continue;
            }

            var changes = Diff(
                ("displayName", current.DisplayName, api.DisplayName),
                ("ownerClientId", current.OwnerClientId, api.OwnerClientId),
                ("exchangeTarget", Format(current.ExchangeTarget), Format(api.ExchangeTarget)),
                ("external", Format(current.External), Format(api.External)),
                ("disabled", Format(current.Disabled), Format(api.Disabled)));
            // 旧镜像行即使值相同也要补齐目录属性
            if (changes.Count > 0 || snapshot.LegacyApis.Contains(api.Name))
            {
                updateApis.Add(api);
                aligned.Add(Change(ServiceAccessChangeOutputDto.ServiceApiKind, api.Name, changes));
            }
        }

        var createClients = new List<ServiceAccessManifestClient>();
        var updateClients = new List<ServiceAccessManifestClient>();
        foreach (var client in declaredClients.OrderBy(client => client.ClientId, StringComparer.Ordinal))
        {
            if (!clients.TryGetValue(client.ClientId, out var existing))
            {
                createClients.Add(client);
                created.Add(Change(ServiceAccessChangeOutputDto.ServiceClientKind, client.ClientId, []));
                continue;
            }

            var current = ServiceClientDirectory.Read(existing.Permissions, snapshot.Apis);
            var changes = Diff(
                ("displayName", existing.DisplayName, client.DisplayName),
                ("scopes", Format(current.Scopes), Format(client.Grants.Scopes)),
                ("clientCredentials", Format(current.ClientCredentials), Format(client.Grants.ClientCredentials)),
                ("tokenExchange", Format(current.TokenExchange), Format(client.Grants.TokenExchange)),
                ("exchangeTargets", Format(current.ExchangeTargets), Format(client.Grants.ExchangeTargets)));
            if (changes.Count > 0)
            {
                updateClients.Add(client);
                aligned.Add(Change(ServiceAccessChangeOutputDto.ServiceClientKind, client.ClientId, changes));
            }
        }

        var extra = snapshot.Apis.Where(api => !api.BuiltIn && apis.All(declared => declared.Name != api.Name))
            .Select(api => Change(ServiceAccessChangeOutputDto.ServiceApiKind, api.Name, []))
            .Concat(snapshot.Clients.Where(client => IsInternal(client) && !declaredClientIds.Contains(client.ClientId))
                .OrderBy(client => client.ClientId, StringComparer.Ordinal)
                .Select(client => Change(ServiceAccessChangeOutputDto.ServiceClientKind, client.ClientId, [])))
            .ToList();

        return new ServiceAccessPlan(createApis, updateApis, createClients, updateClients, catalog,
            new ServiceAccessPreviewOutputDto { Created = created, Aligned = aligned, Extra = extra });
    }

    private static bool IsInternal(ServiceAccessClient client) => client.Machine && client.Kind == ServiceClientDirectory.InternalKind;

    // 文件里写成 null 的必填项按空串交给格式规则拒绝
    private static string Required(string? value) => value?.Trim() ?? string.Empty;

    private static string? Trimmed(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    private static string Format(bool value) => value ? "true" : "false";

    private static string Format(IEnumerable<string> values) => string.Join(", ", values.Order(StringComparer.Ordinal));

    private static List<ServiceAccessFieldChangeOutputDto> Diff(params (string Field, string? Current, string? Desired)[] fields) =>
        fields.Where(field => field.Current != field.Desired)
            .Select(field => new ServiceAccessFieldChangeOutputDto { Field = field.Field, Current = field.Current, Desired = field.Desired })
            .ToList();

    private static ServiceAccessChangeOutputDto Change(string kind, string name, List<ServiceAccessFieldChangeOutputDto> changes) =>
        new() { Kind = kind, Name = name, Changes = changes };

    private static BusinessException ClientIdTaken(string clientId) =>
        new BusinessException(ServiceClientErrorCodes.ClientIdTaken, $"Client ID already exists: {clientId}").WithData("ClientId", clientId);
}
