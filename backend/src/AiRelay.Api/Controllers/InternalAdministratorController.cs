using AiRelay.Api.Auth.Authorization;
using AiRelay.Application.Users.AppServices;
using AiRelay.Application.Users.Dtos;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace AiRelay.Api.Controllers;

/// <summary>资源服务首次建立本地成员时，以机器身份查询指定用户的内置管理员资格。</summary>
[Route("internal/v1/administrators")]
public sealed class InternalAdministratorController(IAdministratorAppService administratorAppService) : BaseController
{
    /// <summary>读取指定作用域内的内置管理员资格。租户不存在或已停用时返回 404。</summary>
    /// <param name="tenant"><c>host</c> 或租户 Id。</param>
    /// <param name="userId">用户 Id。</param>
    /// <param name="cancellationToken">取消令牌。</param>
    [Authorize(Policy = ApiPolicies.IdentityMachine)]
    [HttpGet("{tenant}/{userId:guid}")]
    public async Task<AdministratorStatusOutputDto> GetAsync(string tenant, Guid userId, CancellationToken cancellationToken)
    {
        return await administratorAppService.GetForTenantUserAsync(tenant, userId, cancellationToken);
    }
}
