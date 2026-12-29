using AiRelay.Application.OpenApplications.Errors;
using Leistd.ExceptionHandling;
using System.Security.Cryptography;
using AiRelay.Application.OpenApplications.Validators;
using System.Text.Json;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using AiRelay.Application.Shared.Paging;
using AiRelay.Application.Auth.OAuth;
using Leistd.Ddd.Application.AppServices;
using Microsoft.Extensions.Logging;
using AiRelay.Application.OpenApplications.Mappings;
using Leistd.ObjectMapping.Abstractions;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using OpenIddict.Abstractions;
using Leistd.Timing;
using Leistd.Data.Paging;

namespace AiRelay.Application.OpenApplications.AppServices;

public class OpenApplicationAppService(
    IOpenIddictApplicationManager applicationManager,
    OpenApplicationHomeUrlValidator homeUrlValidator,
    ServiceApiCatalog serviceApis,
    IObjectMapper objectMapper,
    IOperationRecorder operationRecorder,
    IClock clock,
    ILogger<OpenApplicationAppService> logger) : BaseAppService, IOpenApplicationAppService
{
    private const string PkceRequirement = "ft:pkce";

    /// <summary>机器授权：只能经机器客户端接口授予，应用接口一律拒绝。</summary>
    private static readonly string[] MachineGrantPermissions =
    [
        OpenIddictConstants.Permissions.GrantTypes.ClientCredentials,
        OpenIddictConstants.Permissions.GrantTypes.TokenExchange
    ];

    public async Task<PagedResult<OpenApplicationOutputDto>> GetPagedListAsync(
        GetOpenApplicationPagedInputDto input,
        CancellationToken cancellationToken = default)
    {
        var intermediateItems = new List<OpenApplicationQueryItem>();
        await foreach (var app in applicationManager.ListAsync(count: null, offset: null, cancellationToken))
        {
            // 机器客户端另有页签管理：在计数与分页之前排除
            if (await applicationManager.HasApplicationTypeAsync(app, ServiceClientDirectory.ApplicationType, cancellationToken))
                continue;
            intermediateItems.Add(new OpenApplicationQueryItem
            {
                Application = app,
                ClientId = await applicationManager.GetClientIdAsync(app, cancellationToken) ?? string.Empty,
                DisplayName = await applicationManager.GetDisplayNameAsync(app, cancellationToken),
                ApplicationType = await applicationManager.GetApplicationTypeAsync(app, cancellationToken),
                ClientType = await applicationManager.GetClientTypeAsync(app, cancellationToken),
                CreationTime = OpenApplicationMappings.ReadCreationTime(
                    await applicationManager.GetPropertiesAsync(app, cancellationToken))
            });
        }

        var query = intermediateItems.AsEnumerable();
        if (!string.IsNullOrWhiteSpace(input.Keyword))
        {
            var keyword = input.Keyword.Trim();
            query = query.Where(item =>
                item.ClientId.Contains(keyword, StringComparison.OrdinalIgnoreCase) ||
                (item.DisplayName?.Contains(keyword, StringComparison.OrdinalIgnoreCase) ?? false));
        }

        if (!string.IsNullOrWhiteSpace(input.ApplicationType))
        {
            query = query.Where(item => item.ApplicationType == input.ApplicationType);
        }

        if (!string.IsNullOrWhiteSpace(input.ClientType))
        {
            query = query.Where(item => item.ClientType == input.ClientType);
        }

        var filteredItems = query.AsQueryable().OrderBySorting(input.Sorting)
            .ThenBy(item => item.ClientId, StringComparer.Ordinal).ToList();
        var totalCount = filteredItems.Count;
        var pagedItems = filteredItems
            .Skip(input.Offset)
            .Take(input.Limit)
            .ToList();

        var outputItems = new List<OpenApplicationOutputDto>();
        foreach (var item in pagedItems)
        {
            outputItems.Add(await MapToOutputAsync(item.Application, cancellationToken));
        }

        return new PagedResult<OpenApplicationOutputDto>(totalCount, outputItems);
    }

    public async Task<OpenApplicationOutputDto> GetAsync(string id, CancellationToken cancellationToken = default)
    {
        var application = await FindRequiredAsync(id, cancellationToken);
        return await MapToOutputAsync(application, cancellationToken);
    }

    public async Task<OpenApplicationOutputDto> CreateAsync(
        CreateOpenApplicationInputDto input,
        CancellationToken cancellationToken = default)
    {
        var clientId = input.ClientId.Trim();
        if (await applicationManager.FindByClientIdAsync(clientId, cancellationToken) != null)
        {
            throw new BusinessException(OpenAppErrorCodes.ClientIdTaken, $"Client ID already exists: {clientId}")
                .WithData("ClientId", clientId);
        }

        // 后缀留给内部服务客户端；已有的交互应用不追溯
        if (clientId.EndsWith(ServiceClientDirectory.InternalSuffix, StringComparison.Ordinal))
        {
            throw new BusinessException(OpenAppErrorCodes.ClientIdReserved,
                    $"The suffix {ServiceClientDirectory.InternalSuffix} is reserved for internal services: {clientId}")
                .WithData("ClientId", clientId);
        }

        await ValidateApplicationAsync(input.ApplicationType, input.ClientType, input.Requirements, input.Permissions, [], cancellationToken);
        homeUrlValidator.Validate(input.HomeUrl, input.ShowInSwitcher, input.ApplicationType);

        // Confidential 客户端：自动生成 Secret
        string? generatedSecret = null;
        if (input.ClientType == OpenIddictConstants.ClientTypes.Confidential)
        {
            generatedSecret = GenerateClientSecret();
        }

        var descriptor = new OpenIddictApplicationDescriptor
        {
            ClientId = clientId,
            DisplayName = string.IsNullOrWhiteSpace(input.DisplayName) ? null : input.DisplayName.Trim(),
            ApplicationType = input.ApplicationType,
            ClientType = input.ClientType,
            ConsentType = OpenIddictConstants.ConsentTypes.Implicit,
            ClientSecret = generatedSecret
        };

        ApplyCollections(
            descriptor,
            input.RedirectUris,
            input.PostLogoutRedirectUris,
            input.Permissions,
            input.Requirements);
        descriptor.Properties[OpenApplicationMappings.CreationTimePropertyName] = JsonSerializer.SerializeToElement(clock.Now);
        descriptor.Settings[OpenApplicationSettings.SessionBound] = OpenApplicationSettings.Format(input.SessionBound!.Value);
        descriptor.Properties[OpenApplicationSettings.HomeUri] = JsonSerializer.SerializeToElement(input.HomeUrl);
        descriptor.Properties[OpenApplicationSettings.ShowInSwitcher] = JsonSerializer.SerializeToElement(input.ShowInSwitcher);

        try
        {
            var application = await applicationManager.CreateAsync(descriptor, cancellationToken);
            logger.LogInformation("Open application created (ClientId: {ClientId})", clientId);

            var output = await MapToOutputAsync(application, cancellationToken);
            await operationRecorder.RecordSucceededAsync(
                OperationRecordActions.OpenApplicationCreated,
                OperationTarget.For(output.Id, output.DisplayName ?? output.ClientId),
                PermissionConstant.OpenApplications.Create,
                cancellationToken);

            // 创建时返回生成的 Secret（仅此一次）
            if (generatedSecret != null)
            {
                return output with { ClientSecret = generatedSecret };
            }

            return output;
        }
        catch (OpenIddictExceptions.ValidationException ex)
        {
            logger.LogWarning(ex, "OpenIddict validation failed (ClientId: {ClientId})", clientId);
            throw new BusinessException(OpenAppErrorCodes.CreateFailed, "The open application could not be created.", ex);
        }
    }

    public async Task<OpenApplicationOutputDto> UpdateAsync(
        string id,
        UpdateOpenApplicationInputDto input,
        CancellationToken cancellationToken = default)
    {
        var application = await FindRequiredAsync(id, cancellationToken);
        var descriptor = new OpenIddictApplicationDescriptor();
        await applicationManager.PopulateAsync(descriptor, application, cancellationToken);
        await ValidateApplicationAsync(input.ApplicationType, input.ClientType, input.Requirements, input.Permissions,
            descriptor.Permissions, cancellationToken);
        homeUrlValidator.Validate(input.HomeUrl, input.ShowInSwitcher, input.ApplicationType);

        descriptor.DisplayName = string.IsNullOrWhiteSpace(input.DisplayName) ? null : input.DisplayName.Trim();
        descriptor.ApplicationType = input.ApplicationType;
        var generatedSecret = descriptor.ClientType == OpenIddictConstants.ClientTypes.Public
            && input.ClientType == OpenIddictConstants.ClientTypes.Confidential
                ? GenerateClientSecret()
                : null;
        if (generatedSecret is not null)
        {
            descriptor.ClientSecret = generatedSecret;
        }
        descriptor.ClientType = input.ClientType;
        descriptor.ConsentType = OpenIddictConstants.ConsentTypes.Implicit;
        if (input.ClientType == OpenIddictConstants.ClientTypes.Public)
        {
            descriptor.ClientSecret = null;
        }

        ApplyCollections(
            descriptor,
            input.RedirectUris,
            input.PostLogoutRedirectUris,
            input.Permissions,
            input.Requirements);
        // 只改模板自有的键，其余 Settings 原样保留
        descriptor.Settings[OpenApplicationSettings.SessionBound] = OpenApplicationSettings.Format(input.SessionBound!.Value);
        descriptor.Properties[OpenApplicationSettings.HomeUri] = JsonSerializer.SerializeToElement(input.HomeUrl);
        descriptor.Properties[OpenApplicationSettings.ShowInSwitcher] = JsonSerializer.SerializeToElement(input.ShowInSwitcher);

        try
        {
            await applicationManager.UpdateAsync(application, descriptor, cancellationToken);
        }
        catch (OpenIddictExceptions.ValidationException ex)
        {
            logger.LogWarning(ex, "OpenIddict validation failed (ID: {Id})", id);
            throw new BusinessException(OpenAppErrorCodes.UpdateFailed, "The open application could not be updated.", ex);
        }
        logger.LogInformation("Open application updated (ID: {Id})", id);
        // 管理器已把描述符写回手里的实例，用它构造输出，不再按 Id 回查
        var output = await MapToOutputAsync(application, cancellationToken);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.OpenApplicationUpdated,
            OperationTarget.For(id, output.DisplayName ?? output.ClientId),
            PermissionConstant.OpenApplications.Update,
            cancellationToken);
        return generatedSecret is null ? output : output with { ClientSecret = generatedSecret };
    }

    /// <remarks>删除幂等：不存在时直接成功，不写操作记录——什么也没删。</remarks>
    public async Task DeleteAsync(string id, CancellationToken cancellationToken = default)
    {
        var application = await applicationManager.FindByIdAsync(id, cancellationToken);
        if (application == null)
            return;
        await EnsureNotServiceClientAsync(application, cancellationToken);

        // 名字在删除前取：删完再查什么都查不到，而审计要回答的正是"当时删掉的是哪一个"
        var name = await GetTargetNameAsync(application, cancellationToken);
        await applicationManager.DeleteAsync(application, cancellationToken);
        logger.LogInformation("Open application deleted (ID: {Id})", id);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.OpenApplicationDeleted,
            OperationTarget.For(id, name),
            PermissionConstant.OpenApplications.Delete,
            cancellationToken);
    }

    public async Task<ResetOpenApplicationSecretOutputDto> ResetSecretAsync(string id, CancellationToken cancellationToken = default)
    {
        var application = await FindRequiredAsync(id, cancellationToken);
        var clientType = await applicationManager.GetClientTypeAsync(application, cancellationToken);
        if (clientType != OpenIddictConstants.ClientTypes.Confidential)
        {
            throw new BusinessException(OpenAppErrorCodes.SecretResetConfidentialOnly, "Only confidential clients can reset their secret.");
        }

        var clientSecret = GenerateClientSecret();
        await applicationManager.UpdateAsync(application, clientSecret, cancellationToken);
        logger.LogInformation("Open application secret reset (ID: {Id})", id);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.OpenApplicationSecretReset,
            OperationTarget.For(id, await GetTargetNameAsync(application, cancellationToken)),
            PermissionConstant.OpenApplications.ResetSecret,
            cancellationToken);
        return new ResetOpenApplicationSecretOutputDto { ClientSecret = clientSecret };
    }

    private async Task<object> FindRequiredAsync(string id, CancellationToken cancellationToken)
    {
        var application = await applicationManager.FindByIdAsync(id, cancellationToken);
        if (application == null)
        {
            throw new BusinessException(OpenAppErrorCodes.NotFound, $"Open application not found: {id}")
                .WithData("Id", id);
        }

        await EnsureNotServiceClientAsync(application, cancellationToken);
        return application;
    }

    /// <summary>机器客户端由机器客户端接口管理，应用接口按 ID 加载后一律拒绝。</summary>
    private async Task EnsureNotServiceClientAsync(object application, CancellationToken cancellationToken)
    {
        if (await applicationManager.HasApplicationTypeAsync(application, ServiceClientDirectory.ApplicationType, cancellationToken))
        {
            throw new BusinessException(OpenAppErrorCodes.ServiceClientManagedSeparately,
                "Machine clients are managed through the machine client endpoints.");
        }
    }

    /// <summary>操作记录的目标名：显示名，退到 Client ID；四个写操作同一套取值规则。</summary>
    private async Task<string?> GetTargetNameAsync(object application, CancellationToken cancellationToken) =>
        await applicationManager.GetDisplayNameAsync(application, cancellationToken)
        ?? await applicationManager.GetClientIdAsync(application, cancellationToken);

    /// <remarks><c>PopulateAsync</c> 一次填满除 <c>Id</c> 以外的全部字段，<c>Id</c> 经映射上下文传入。</remarks>
    private async Task<OpenApplicationOutputDto> MapToOutputAsync(object application, CancellationToken cancellationToken)
    {
        var descriptor = new OpenIddictApplicationDescriptor();
        await applicationManager.PopulateAsync(descriptor, application, cancellationToken);
        var id = await applicationManager.GetIdAsync(application, cancellationToken);

        return objectMapper.Map<OpenIddictApplicationDescriptor, OpenApplicationOutputDto>(
            descriptor,
            new Dictionary<string, object> { [OpenApplicationMappings.IdKey] = id ?? string.Empty });
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<OpenApplicationScopeOutputDto>> GetScopesAsync(CancellationToken cancellationToken = default) =>
    [
        .. OAuthScopes.Standard.Select(scope => new OpenApplicationScopeOutputDto { Name = scope.Name, DisplayName = scope.DisplayName }),
        .. (await serviceApis.ListAsync(cancellationToken)).Where(api => !api.Disabled)
            .Select(api => new OpenApplicationScopeOutputDto { Name = api.Name, DisplayName = api.DisplayName ?? api.Name, Audience = api.Audience })
    ];

    /// <remarks>
    /// 取值范围与回调地址格式由入参 DTO 校验；这里只判允许的类型、跨字段组合与依赖服务 API 目录的规则。
    /// 机器类型与机器授权（client_credentials、令牌交换、<c>aud:</c>）只能经机器客户端接口登记。
    /// Secret 由后端自动生成，不从前端传入，无需校验。
    /// </remarks>
    /// <param name="previousPermissions">此前已有的权限；新建时为空。原本就授予的停用服务 API 原样保留。</param>
    private async Task ValidateApplicationAsync(
        string applicationType,
        string clientType,
        IReadOnlyCollection<string> requirements,
        IReadOnlyCollection<string> permissions,
        IReadOnlyCollection<string> previousPermissions,
        CancellationToken cancellationToken)
    {
        if (applicationType == ServiceClientDirectory.ApplicationType)
        {
            throw new BusinessException(OpenAppErrorCodes.ApplicationTypeUnsupported,
                "Machine clients are managed through the machine client endpoints.");
        }

        if (permissions.FirstOrDefault(permission => MachineGrantPermissions.Contains(permission) ||
                permission.StartsWith(OpenIddictConstants.Permissions.Prefixes.Audience, StringComparison.Ordinal)) is { } machinePermission)
        {
            throw new BusinessException(OpenAppErrorCodes.MachinePermissionRejected, $"Machine permission is not allowed: {machinePermission}")
                .WithData("Permission", machinePermission);
        }

        if ((applicationType == OpenIddictConstants.ApplicationTypes.Native || clientType == OpenIddictConstants.ClientTypes.Public) &&
            !requirements.Contains(PkceRequirement))
        {
            throw new BusinessException(OpenAppErrorCodes.PkceRequired, "PKCE must be enabled for native/public clients.");
        }

        var apis = await serviceApis.ListAsync(cancellationToken);
        var scopes = ScopeNames(permissions);
        foreach (var scopeName in scopes)
        {
            if (OAuthScopes.StandardNames.Contains(scopeName) || apis.Any(api => api.Name == scopeName))
                continue;

            throw new BusinessException(OpenAppErrorCodes.ScopeUnsupported, $"Unsupported scope permission: {scopeName}")
                .WithData("Scope", OpenIddictConstants.Permissions.Prefixes.Scope + scopeName);
        }

        ServiceApiRules.EnsureNotNewlyDisabled(scopes, ScopeNames(previousPermissions), apis);
    }

    private static List<string> ScopeNames(IEnumerable<string> permissions) =>
        permissions
            .Where(permission => permission.StartsWith(OpenIddictConstants.Permissions.Prefixes.Scope, StringComparison.Ordinal))
            .Select(permission => permission[OpenIddictConstants.Permissions.Prefixes.Scope.Length..])
            .ToList();

    private static void ApplyCollections(
        OpenIddictApplicationDescriptor descriptor,
        IEnumerable<string> redirectUris,
        IEnumerable<string> postLogoutRedirectUris,
        IEnumerable<string> permissions,
        IEnumerable<string> requirements)
    {
        descriptor.RedirectUris.Clear();
        foreach (var uri in redirectUris.Select(x => x.Trim()).Where(x => !string.IsNullOrWhiteSpace(x)).Distinct())
        {
            descriptor.RedirectUris.Add(new Uri(uri, UriKind.Absolute));
        }

        descriptor.PostLogoutRedirectUris.Clear();
        foreach (var uri in postLogoutRedirectUris.Select(x => x.Trim()).Where(x => !string.IsNullOrWhiteSpace(x)).Distinct())
        {
            descriptor.PostLogoutRedirectUris.Add(new Uri(uri, UriKind.Absolute));
        }

        descriptor.Permissions.Clear();
        foreach (var permission in permissions.Select(x => x.Trim()).Where(x => !string.IsNullOrWhiteSpace(x)).Distinct())
        {
            descriptor.Permissions.Add(permission);
        }

        descriptor.Requirements.Clear();
        foreach (var requirement in requirements.Select(x => x.Trim()).Where(x => !string.IsNullOrWhiteSpace(x)).Distinct())
        {
            descriptor.Requirements.Add(requirement);
        }
    }

    private static string GenerateClientSecret()
    {
        return Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
    }

}
