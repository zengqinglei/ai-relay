using AiRelay.Application.Settings.Dtos;
using AiRelay.Application.Settings.Preferences;
using AiRelay.Application.Settings.Validators;
using AiRelay.Domain.Users.Errors;
using AiRelay.Domain.Users.Repositories;
using Leistd.ExceptionHandling;
using Leistd.MultiTenancy.Context;
using Leistd.Ddd.Application.AppServices;
using Leistd.Security.Users;
using Leistd.UnitOfWork;

namespace AiRelay.Application.Settings.AppServices;

/// <inheritdoc cref="IAccountPreferenceAppService"/>
/// <param name="preferenceStore">偏好的读写（持有方读写设置，资源服务转交 Identity）。</param>
/// <param name="valueValidator">写入前判定取值。</param>
/// <param name="currentUser">当前用户；写入只针对本人。</param>
/// <param name="currentTenant">机器读取时切换到路径里的租户；设置存储与连接路由都按它取。</param>
/// <param name="unitOfWorkManager">目标租户的独立工作单元，不复用外层（宿主）已建立的上下文。</param>
/// <param name="userRepository">确认用户在目标租户里存在。</param>
public class AccountPreferenceAppService(
    IAccountPreferenceStore preferenceStore,
    AccountPreferenceValueValidator valueValidator,
    ICurrentUser currentUser,
    ICurrentTenant currentTenant,
    IUnitOfWorkManager unitOfWorkManager,
    IUserRepository userRepository) : BaseAppService, IAccountPreferenceAppService
{
    private const string Host = "host";

    /// <inheritdoc />
    public async Task<AccountPreferencesOutputDto> UpdateForCurrentUserAsync(
        UpdateAccountPreferenceInputDto input,
        CancellationToken cancellationToken = default)
    {
        var userId = currentUser.Id ?? throw new InvalidOperationException("Writing account preferences requires a signed-in user.");
        valueValidator.Validate(input);

        return await preferenceStore.SetForCurrentUserAsync(userId, input.Field, input.Value, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<AccountPreferencesOutputDto> GetForTenantUserAsync(
        string tenant,
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        Guid? tenantId;
        string? tenantName = null;
        if (string.Equals(tenant, Host, StringComparison.Ordinal))
        {
            tenantId = null;
        }
        else
        {
            throw NotFound(userId);
        }

        // 切换与工作单元建在这里而不是辅助方法里：AsyncLocal 在被 await 的方法里改，回不到调用方
        using (currentTenant.Change(tenantId, tenantName))
        using (unitOfWorkManager.Begin(requiresNew: true))
        {
            if (await userRepository.GetByIdAsync(userId, cancellationToken) is null)
            {
                throw NotFound(userId);
            }

            return await preferenceStore.GetForUserAsync(userId, cancellationToken)
                   ?? throw new InvalidOperationException("Account preferences of an existing user could not be read.");
        }
    }

    // 租户无效与用户不存在同一个答复：调用方只需知道"这里没有这个人"，不借此探测租户状态
    private static BusinessException NotFound(Guid userId)
        => new BusinessException(UserErrorCodes.NotFound, "The user was not found.").WithData("UserId", userId);
}
