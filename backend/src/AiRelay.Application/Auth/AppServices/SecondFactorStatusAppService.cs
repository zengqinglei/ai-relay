using AiRelay.Application.Auth.Dtos;
using AiRelay.Application.Auth.Policies;
using AiRelay.Application.Auth.TwoFactor;
using AiRelay.Domain.Users.Repositories;
using Leistd.Ddd.Application.AppServices;
using Leistd.MultiTenancy.Context;
using Leistd.UnitOfWork;

namespace AiRelay.Application.Auth.AppServices;

/// <inheritdoc cref="ISecondFactorStatusAppService"/>
internal sealed class SecondFactorStatusAppService(
    ICurrentTenant currentTenant,
    IUnitOfWorkManager unitOfWorkManager,
    IUserRepository userRepository,
    IRecentVerificationPolicyProvider recentVerificationPolicies,
    TwoFactorMethodResolver twoFactorMethods) : BaseAppService, ISecondFactorStatusAppService
{
    public async Task<bool> HasSecondFactorAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        if (await userRepository.GetByIdAsync(userId, cancellationToken) is not { } user)
        {
            return false;
        }

        var methods = await twoFactorMethods.ResolveForSignInAsync(user, false, cancellationToken);
        return methods.RequiresSecondStep || methods.Refusal is not null;
    }

    public async Task<StepUpStateOutputDto> GetStepUpStateAsync(
        Guid? userTenantId, Guid userId, Guid? policyTenantId, CancellationToken cancellationToken = default)
    {
        // 各在目标租户内新开工作单元：签发时的主体可能由工作区工厂重建，原租户作用域已经结束
        bool hasSecondFactor;
        using (currentTenant.Change(userTenantId))
        using (unitOfWorkManager.Begin(requiresNew: true))
        {
            hasSecondFactor = await HasSecondFactorAsync(userId, cancellationToken);
        }

        using (currentTenant.Change(policyTenantId))
        using (unitOfWorkManager.Begin(requiresNew: true))
        {
            var policy = await recentVerificationPolicies.GetAsync(cancellationToken);
            return new StepUpStateOutputDto
            {
                HasSecondFactor = hasSecondFactor,
                Enabled = policy.Enabled,
                MaxAge = policy.Window,
            };
        }
    }
}
