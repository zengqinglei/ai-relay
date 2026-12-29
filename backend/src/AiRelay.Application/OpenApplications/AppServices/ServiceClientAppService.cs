using System.Security.Cryptography;
using System.Text.Json;
using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.Auth.Policies;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OpenApplications.Errors;
using AiRelay.Application.OpenApplications.Mappings;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using Leistd.Ddd.Application.AppServices;
using Leistd.ExceptionHandling;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using Leistd.Timing;
using Microsoft.Extensions.Logging;
using OpenIddict.Abstractions;
using static OpenIddict.Abstractions.OpenIddictConstants;

namespace AiRelay.Application.OpenApplications.AppServices;

/// <inheritdoc cref="IServiceClientAppService" />
/// <remarks>
/// 规则在入口校验一次（<see cref="ServiceClientDirectory"/>）；被拒先于近期验证。
/// 操作记录的目标是 OpenIddict 记录 ID，显示名取 Client ID。
/// </remarks>
internal sealed class ServiceClientAppService(
    IOpenIddictApplicationManager applicationManager,
    ServiceApiCatalog serviceApis,
    IReauthenticationGuard reauthenticationGuard,
    IOperationRecorder operationRecorder,
    IClock clock,
    ILogger<ServiceClientAppService> logger) : BaseAppService, IServiceClientAppService
{
    public async Task<IReadOnlyList<ServiceClientOutputDto>> GetListAsync(CancellationToken cancellationToken = default)
    {
        var apis = await serviceApis.ListAsync(cancellationToken);
        var clients = new List<ServiceClientOutputDto>();
        await foreach (var application in applicationManager.ListAsync(count: null, offset: null, cancellationToken))
        {
            if (await applicationManager.HasApplicationTypeAsync(application, ServiceClientDirectory.ApplicationType, cancellationToken))
                clients.Add(await MapAsync(application, apis, cancellationToken));
        }

        return clients.OrderBy(client => client.ClientId, StringComparer.Ordinal).ToList();
    }

    public async Task<ServiceClientOutputDto> GetAsync(string id, CancellationToken cancellationToken = default) =>
        await MapAsync(await FindRequiredAsync(id, cancellationToken), await serviceApis.ListAsync(cancellationToken), cancellationToken);

    public async Task<ServiceClientOutputDto> CreateAsync(CreateServiceClientInputDto input, CancellationToken cancellationToken = default)
    {
        var clientId = input.ClientId.Trim();
        ServiceClientDirectory.ValidateClientId(clientId, input.Kind);
        if (await applicationManager.FindByClientIdAsync(clientId, cancellationToken) != null)
            throw new BusinessException(ServiceClientErrorCodes.ClientIdTaken, $"Client ID already exists: {clientId}").WithData("ClientId", clientId);
        var apis = await serviceApis.ListAsync(cancellationToken);
        // 归属按 ID 记录，所属客户端可以尚未创建（如冷启动登记的内置 API）：合作方不能占用这样的 ID
        if (input.Kind == ServiceClientDirectory.PartnerKind && apis.Any(api => api.OwnerClientId == clientId))
            throw new BusinessException(ServiceApiErrorCodes.OwnerIsPartner, $"A partner cannot own a service API: {clientId}").WithData("ClientId", clientId);
        var grants = GrantsOf(input);
        ServiceClientDirectory.Validate(input.Kind, grants, previous: null, apis);

        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);

        var secret = GenerateClientSecret();
        var descriptor = new OpenIddictApplicationDescriptor
        {
            ClientId = clientId,
            ApplicationType = ServiceClientDirectory.ApplicationType,
            ClientType = ClientTypes.Confidential,
            ConsentType = ConsentTypes.Implicit,
            ClientSecret = secret
        };
        descriptor.Properties[OpenApplicationMappings.CreationTimePropertyName] = JsonSerializer.SerializeToElement(clock.Now);
        descriptor.Properties[ServiceClientDirectory.KindProperty] = JsonSerializer.SerializeToElement(input.Kind);
        descriptor.Settings[OpenApplicationSettings.SessionBound] = OpenApplicationSettings.Format(false);
        Apply(descriptor, input, input.Kind, grants, apis);

        var application = await applicationManager.CreateAsync(descriptor, cancellationToken);
        logger.LogInformation("Service client created (ClientId: {ClientId})", clientId);
        var output = await MapAsync(application, apis, cancellationToken);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.ServiceClientCreated,
            OperationTarget.For(output.Id, clientId),
            PermissionConstant.OpenApplications.ServiceAccess,
            cancellationToken);
        return output with { ClientSecret = secret };
    }

    public async Task<ServiceClientOutputDto> UpdateAsync(string id, UpdateServiceClientInputDto input, CancellationToken cancellationToken = default)
    {
        var application = await FindRequiredAsync(id, cancellationToken);
        var descriptor = new OpenIddictApplicationDescriptor();
        await applicationManager.PopulateAsync(descriptor, application, cancellationToken);
        var apis = await serviceApis.ListAsync(cancellationToken);
        var kind = ServiceClientDirectory.ReadKind(descriptor.Properties);
        var grants = GrantsOf(input);
        ServiceClientDirectory.Validate(kind, grants, ServiceClientDirectory.Read(descriptor.Permissions, apis), apis);

        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);

        Apply(descriptor, input, kind, grants, apis);
        await applicationManager.UpdateAsync(application, descriptor, cancellationToken);
        logger.LogInformation("Service client updated (ID: {Id})", id);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.ServiceClientUpdated,
            OperationTarget.For(id, descriptor.ClientId),
            PermissionConstant.OpenApplications.ServiceAccess,
            cancellationToken);
        return await MapAsync(application, apis, cancellationToken);
    }

    public async Task<ResetOpenApplicationSecretOutputDto> ResetSecretAsync(
        string id, CancellationToken cancellationToken = default)
    {
        var application = await FindRequiredAsync(id, cancellationToken);
        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);

        var secret = GenerateClientSecret();
        await applicationManager.UpdateAsync(application, secret, cancellationToken);
        logger.LogInformation("Service client secret reset (ID: {Id})", id);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.ServiceClientSecretReset,
            OperationTarget.For(id, await applicationManager.GetClientIdAsync(application, cancellationToken)),
            PermissionConstant.OpenApplications.ServiceAccess,
            cancellationToken);
        return new ResetOpenApplicationSecretOutputDto { ClientSecret = secret };
    }

    public async Task DeleteAsync(string id, CancellationToken cancellationToken = default)
    {
        var application = await applicationManager.FindByIdAsync(id, cancellationToken);
        if (application == null)
            return;
        if (!await applicationManager.HasApplicationTypeAsync(application, ServiceClientDirectory.ApplicationType, cancellationToken))
            throw NotFound(id);

        var clientId = await applicationManager.GetClientIdAsync(application, cancellationToken);
        var owned = (await serviceApis.ListAsync(cancellationToken)).Where(api => api.OwnerClientId == clientId).Select(api => api.Name).ToList();
        if (owned.Count > 0)
            throw new BusinessException(ServiceClientErrorCodes.OwnsServiceApi, $"The client still owns service APIs: {string.Join(", ", owned)}")
                .WithData("Apis", string.Join(", ", owned));

        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);

        await applicationManager.DeleteAsync(application, cancellationToken);
        logger.LogInformation("Service client deleted (ID: {Id})", id);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.ServiceClientDeleted,
            OperationTarget.For(id, clientId),
            PermissionConstant.OpenApplications.ServiceAccess,
            cancellationToken);
    }

    private static ServiceClientGrants GrantsOf(UpdateServiceClientInputDto input) => ServiceClientDirectory.Normalize(
        new ServiceClientGrants(input.Scopes, input.ClientCredentials, input.TokenExchange, input.ExchangeTargets));

    private static void Apply(
        OpenIddictApplicationDescriptor descriptor, UpdateServiceClientInputDto input, string kind,
        ServiceClientGrants grants, IReadOnlyList<ServiceApi> apis)
    {
        descriptor.DisplayName = string.IsNullOrWhiteSpace(input.DisplayName) ? null : input.DisplayName.Trim();
        ServiceClientDirectory.Write(descriptor.Permissions, grants, apis);
        if (kind != ServiceClientDirectory.PartnerKind)
            return;

        SetString(descriptor, ServiceClientDirectory.PartnerNameProperty, input.PartnerName);
        SetString(descriptor, ServiceClientDirectory.PartnerContactProperty, input.PartnerContact);
        SetString(descriptor, ServiceClientDirectory.PartnerNoteProperty, input.PartnerNote);
    }

    private static void SetString(OpenIddictApplicationDescriptor descriptor, string key, string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            descriptor.Properties.Remove(key);
        else
            descriptor.Properties[key] = JsonSerializer.SerializeToElement(value.Trim());
    }

    private async Task<object> FindRequiredAsync(string id, CancellationToken cancellationToken)
    {
        var application = await applicationManager.FindByIdAsync(id, cancellationToken);
        if (application == null || !await applicationManager.HasApplicationTypeAsync(application, ServiceClientDirectory.ApplicationType, cancellationToken))
            throw NotFound(id);
        return application;
    }

    private static BusinessException NotFound(string id) =>
        new BusinessException(ServiceClientErrorCodes.NotFound, $"Service client not found: {id}").WithData("Id", id);

    private async Task<ServiceClientOutputDto> MapAsync(object application, IReadOnlyList<ServiceApi> apis, CancellationToken cancellationToken)
    {
        var descriptor = new OpenIddictApplicationDescriptor();
        await applicationManager.PopulateAsync(descriptor, application, cancellationToken);
        var clientId = descriptor.ClientId ?? string.Empty;
        var grants = ServiceClientDirectory.Read(descriptor.Permissions, apis);
        var creationTime = OpenApplicationMappings.ReadCreationTime(descriptor.Properties);
        return new ServiceClientOutputDto
        {
            Id = await applicationManager.GetIdAsync(application, cancellationToken) ?? string.Empty,
            ClientId = clientId,
            DisplayName = descriptor.DisplayName,
            Kind = ServiceClientDirectory.ReadKind(descriptor.Properties),
            Scopes = [.. grants.Scopes],
            ClientCredentials = grants.ClientCredentials,
            TokenExchange = grants.TokenExchange,
            ExchangeTargets = [.. grants.ExchangeTargets],
            PartnerName = ServiceClientDirectory.ReadString(descriptor.Properties, ServiceClientDirectory.PartnerNameProperty),
            PartnerContact = ServiceClientDirectory.ReadString(descriptor.Properties, ServiceClientDirectory.PartnerContactProperty),
            PartnerNote = ServiceClientDirectory.ReadString(descriptor.Properties, ServiceClientDirectory.PartnerNoteProperty),
            OwnedApis = apis.Where(api => api.OwnerClientId == clientId).Select(api => api.Name).ToList(),
            CreationTime = creationTime == DateTimeOffset.MinValue ? null : creationTime
        };
    }

    private static string GenerateClientSecret() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
}
