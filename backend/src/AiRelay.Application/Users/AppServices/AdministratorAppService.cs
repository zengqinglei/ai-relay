using AiRelay.Application.Users.Dtos;
using AiRelay.Domain.Users.DomainServices;
using AiRelay.Domain.Users.Repositories;
using AiRelay.Domain.Users.ValueObjects;
using Leistd.Ddd.Application.AppServices;
using Leistd.MultiTenancy.Context;
using Leistd.MultiTenancy.Exceptions;
using Leistd.Timing;
using Leistd.UnitOfWork;

namespace AiRelay.Application.Users.AppServices;

/// <inheritdoc cref="IAdministratorAppService"/>
internal sealed class AdministratorAppService(
    ICurrentTenant currentTenant,
    IUnitOfWorkManager unitOfWorkManager,
    IUserRepository userRepository,
    RoleDomainService roleDomainService,
    IClock clock) : BaseAppService, IAdministratorAppService
{
    public async Task<AdministratorStatusOutputDto> GetForTenantUserAsync(
        string tenant, Guid userId, CancellationToken cancellationToken = default)
    {
        Guid? tenantId;
        string? tenantName = null;
        if (string.Equals(tenant, "host", StringComparison.Ordinal))
        {
            tenantId = null;
        }
        else
        {
            throw new TenantNotFoundException(tenant);
        }

        // 在目标租户内新开工作单元，使用该租户的路由及数据过滤器。
        using var tenantScope = currentTenant.Change(tenantId, tenantName);
        using var unitOfWork = unitOfWorkManager.Begin(requiresNew: true);
        var user = await userRepository.GetWithRolesAsync(userId, cancellationToken);
        if (user is null || user.GetAccessStatus(clock.Now) != UserAccessStatus.Allowed)
        {
            return new AdministratorStatusOutputDto { IsAdministrator = false };
        }

        if (!tenantId.HasValue && user.IsSuperAdmin)
        {
            return new AdministratorStatusOutputDto { IsAdministrator = true };
        }

        var admin = await roleDomainService.FindBuiltInAdminAsync(cancellationToken);
        return new AdministratorStatusOutputDto { IsAdministrator = admin is not null && user.IsInRole(admin.Id) };
    }
}
