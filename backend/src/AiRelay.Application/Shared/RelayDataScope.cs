using AiRelay.Domain.Shared.Errors;
using Leistd.ExceptionHandling;
using Leistd.Security.Users;

namespace AiRelay.Application.Shared;

/// <summary>仅有后端明确授权的平台端点可以跨用户查询。工作区内即使管理员也限本人。</summary>
public sealed class RelayDataScope(ICurrentUser currentUser, bool platform = false)
{
    public bool IsPlatform => platform;

    public Guid? OwnerId(bool? onlyCurrentUser = null) =>
        platform && onlyCurrentUser != true ? null :
        currentUser.Id ?? throw new BusinessException(RelayErrorCodes.Unauthenticated, "User identity required");
}
