using AiRelay.Application.Auth.Dtos;
using Leistd.Ddd.Application.Contracts.AppServices;

namespace AiRelay.Application.Auth.AppServices;

/// <summary>用户此刻有没有第二因子：授权端点据此决定去二次验证还是去登记，签发访问令牌时据此写入无因子豁免的声明。</summary>
/// <remarks>
/// 口径与登录第二步相同（同一个方式解析器）：没有可用方式、且没有拒绝原因时才算"无因子"。
/// 开着第二步、此刻却一种都用不了（例如只开了邮箱验证码而发码不可用）有拒绝原因，算"有因子"：不豁免、不进登记，按登录的拒绝处理。
/// </remarks>
public interface ISecondFactorStatusAppService : IAppService
{
    /// <summary>当前租户内的用户是否有第二因子；用户不存在时为 false。</summary>
    Task<bool> HasSecondFactorAsync(Guid userId, CancellationToken cancellationToken = default);

    /// <summary>签发访问令牌时写入的二次验证状态：本人的第二因子与策略租户的「敏感操作二次验证」设置。</summary>
    /// <param name="userTenantId">用户所在租户，宿主为 null。</param>
    /// <param name="userId">用户 Id。</param>
    /// <param name="policyTenantId">令牌所属租户（工作区令牌为工作区租户），宿主为 null。</param>
    /// <param name="cancellationToken">取消令牌。</param>
    Task<StepUpStateOutputDto> GetStepUpStateAsync(
        Guid? userTenantId, Guid userId, Guid? policyTenantId, CancellationToken cancellationToken = default);
}
