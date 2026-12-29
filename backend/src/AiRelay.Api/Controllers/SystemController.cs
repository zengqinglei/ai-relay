using AiRelay.Api.Auth.Authorization;
using AiRelay.Application.Systems.AppServices;
using AiRelay.Application.Systems.Dtos;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace AiRelay.Api.Controllers;

/// <summary>系统入口对登录用户开放；Identity 给资源服务回源的机器读取在 <c>InternalSystemController</c>。</summary>
[Route("api/v1/systems")]
[Authorize(Policy = ApiPolicies.CurrentUser)]
public sealed class SystemController(ISystemAppService systems
    ) : BaseController
{
    [HttpGet]
    public async Task<IReadOnlyList<SystemOutputDto>> GetListAsync(CancellationToken cancellationToken)
    {
        var result = await systems.GetListAsync(cancellationToken);
        return result.Select(system => system.IsCurrent && string.IsNullOrEmpty(system.HomeUrl)
            ? system with { HomeUrl = $"{Request.Scheme}://{Request.Host}{Request.PathBase}/" } : system).ToArray();
    }
}
