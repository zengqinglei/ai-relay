using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.Auth.Policies;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OpenApplications.Errors;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using Leistd.Ddd.Application.AppServices;
using Leistd.ExceptionHandling;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Recording;
using Microsoft.Extensions.Logging;
using OpenIddict.Abstractions;

namespace AiRelay.Application.OpenApplications.AppServices;

/// <inheritdoc cref="IServiceApiAppService" />
/// <remarks>
/// 服务 API 就是 scope 表里带目录属性的一行（<see cref="ServiceApiCatalog"/>），改动立即生效、不用重启。
/// 被拒先于近期验证；操作记录的目标是 API 名。
/// </remarks>
internal sealed class ServiceApiAppService(
    IOpenIddictScopeManager scopeManager,
    IOpenIddictApplicationManager applicationManager,
    ServiceApiCatalog serviceApis,
    IReauthenticationGuard reauthenticationGuard,
    IOperationRecorder operationRecorder,
    ILogger<ServiceApiAppService> logger) : BaseAppService, IServiceApiAppService
{
    public async Task<IReadOnlyList<ServiceApiOutputDto>> GetListAsync(CancellationToken cancellationToken = default) =>
        (await serviceApis.ListAsync(cancellationToken)).Select(Map).ToList();

    public async Task<ServiceApiOutputDto> CreateAsync(CreateServiceApiInputDto input, CancellationToken cancellationToken = default)
    {
        var name = input.Name.Trim();
        var audience = input.Audience.Trim();
        ServiceApiRules.ValidateNew(name, audience);
        if (await scopeManager.FindByNameAsync(name, cancellationToken) != null)
            throw new BusinessException(ServiceApiErrorCodes.NameTaken, $"Service API name already exists: {name}").WithData("Name", name);
        await foreach (var _ in scopeManager.FindByResourceAsync(audience, cancellationToken))
            throw new BusinessException(ServiceApiErrorCodes.AudienceTaken, $"Service API audience already exists: {audience}").WithData("Audience", audience);
        var owner = input.OwnerClientId.Trim();
        await EnsureOwnerAsync(owner, cancellationToken);

        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);

        var descriptor = new OpenIddictScopeDescriptor { Name = name, DisplayName = DisplayNameOf(input.DisplayName) };
        descriptor.Resources.Add(audience);
        ServiceApiCatalog.Write(descriptor, owner, input.ExchangeTarget, input.External, disabled: false);
        await scopeManager.CreateAsync(descriptor, cancellationToken);
        logger.LogInformation("Service API created (Name: {Name})", name);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.ServiceApiCreated,
            OperationTarget.For(name, name),
            PermissionConstant.OpenApplications.ServiceAccess,
            cancellationToken);
        return Map((await serviceApis.FindAsync(name, cancellationToken))!);
    }

    public async Task<ServiceApiOutputDto> UpdateAsync(string name, UpdateServiceApiInputDto input, CancellationToken cancellationToken = default)
    {
        var scope = await scopeManager.FindByNameAsync(name, cancellationToken);
        var descriptor = new OpenIddictScopeDescriptor();
        if (scope != null)
            await scopeManager.PopulateAsync(descriptor, scope, cancellationToken);
        var current = await serviceApis.FindAsync(name, cancellationToken)
            ?? throw new BusinessException(ServiceApiErrorCodes.NotFound, $"Service API not found: {name}").WithData("Name", name);
        ServiceApiRules.EnsureEditable(current);
        var owner = input.OwnerClientId.Trim();
        if (owner != current.OwnerClientId)
            await EnsureOwnerAsync(owner, cancellationToken);
        if (current.External && !input.External && await FindPartnerGranteesAsync(name, cancellationToken) is { Count: > 0 } partners)
            throw new BusinessException(ServiceApiErrorCodes.GrantedToPartner,
                    $"Partners still hold this service API; revoke their grants first: {string.Join(", ", partners)}")
                .WithData("Clients", string.Join(", ", partners));

        await reauthenticationGuard.EnsureRecentAsync(cancellationToken);

        descriptor.DisplayName = DisplayNameOf(input.DisplayName);
        ServiceApiCatalog.Write(descriptor, owner, input.ExchangeTarget, input.External, input.Disabled);
        await scopeManager.UpdateAsync(scope!, descriptor, cancellationToken);
        logger.LogInformation("Service API updated (Name: {Name})", name);
        await operationRecorder.RecordSucceededAsync(
            OperationRecordActions.ServiceApiUpdated,
            OperationTarget.For(name, name),
            PermissionConstant.OpenApplications.ServiceAccess,
            cancellationToken);
        return Map((await serviceApis.FindAsync(name, cancellationToken))!);
    }

    /// <summary>所属客户端必须是已登记的内部服务客户端。</summary>
    private async Task EnsureOwnerAsync(string clientId, CancellationToken cancellationToken)
    {
        var application = await applicationManager.FindByClientIdAsync(clientId, cancellationToken);
        if (application == null ||
            !await applicationManager.HasApplicationTypeAsync(application, ServiceClientDirectory.ApplicationType, cancellationToken))
            throw new BusinessException(ServiceApiErrorCodes.OwnerClientInvalid, $"Not a machine client: {clientId}").WithData("ClientId", clientId);
        if (ServiceClientDirectory.ReadKind(await applicationManager.GetPropertiesAsync(application, cancellationToken)) == ServiceClientDirectory.PartnerKind)
            throw new BusinessException(ServiceApiErrorCodes.OwnerIsPartner, $"A partner cannot own a service API: {clientId}").WithData("ClientId", clientId);
    }

    private async Task<List<string>> FindPartnerGranteesAsync(string name, CancellationToken cancellationToken)
    {
        var partners = new List<string>();
        await foreach (var application in applicationManager.ListAsync(count: null, offset: null, cancellationToken))
        {
            if (await applicationManager.HasApplicationTypeAsync(application, ServiceClientDirectory.ApplicationType, cancellationToken) &&
                ServiceClientDirectory.ReadKind(await applicationManager.GetPropertiesAsync(application, cancellationToken)) == ServiceClientDirectory.PartnerKind &&
                await applicationManager.HasPermissionAsync(application, OpenIddictConstants.Permissions.Prefixes.Scope + name, cancellationToken))
                partners.Add(await applicationManager.GetClientIdAsync(application, cancellationToken) ?? string.Empty);
        }

        return partners;
    }

    private static string? DisplayNameOf(string? displayName) => string.IsNullOrWhiteSpace(displayName) ? null : displayName.Trim();

    private static ServiceApiOutputDto Map(ServiceApi api) => new()
    {
        Name = api.Name,
        Audience = api.Audience,
        DisplayName = api.DisplayName,
        OwnerClientId = api.OwnerClientId,
        ExchangeTarget = api.ExchangeTarget,
        External = api.External,
        Disabled = api.Disabled,
        BuiltIn = api.BuiltIn
    };
}
