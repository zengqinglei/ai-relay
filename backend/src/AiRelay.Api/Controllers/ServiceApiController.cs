using AiRelay.Application.OpenApplications.AppServices;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using Leistd.OperationRecords.AspNetCore.Attributes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace AiRelay.Api.Controllers;

/// <summary>服务 API 管理：开放应用页的「服务 API」页签。不提供删除，只能停用；写操作的请求体可带确认身份凭证。</summary>
[Authorize(Policy = PermissionConstant.OpenApplications.ServiceAccess)]
[Route("api/v1/open-applications/service-apis")]
public sealed class ServiceApiController(IServiceApiAppService serviceApiAppService) : BaseController
{
    /// <summary>全部服务 API（含内置与停用的）。</summary>
    [HttpGet]
    public Task<IReadOnlyList<ServiceApiOutputDto>> GetListAsync(CancellationToken cancellationToken) =>
        serviceApiAppService.GetListAsync(cancellationToken);

    /// <summary>登记服务 API，立即可授予、不用重启。</summary>
    [HttpPost]
    // 创建类端点还没有目标标识，省略路由键，被拒记录的目标记为 "-"
    [OperationRecordAction(OperationRecordActions.ServiceApiCreated)]
    public Task<ServiceApiOutputDto> CreateAsync([FromBody] CreateServiceApiInputDto input, CancellationToken cancellationToken) =>
        serviceApiAppService.CreateAsync(input, cancellationToken);

    /// <summary>更新服务 API（名称与受众不可改，内置 API 只读）。</summary>
    [HttpPut("{name}")]
    [OperationRecordAction(OperationRecordActions.ServiceApiUpdated, "name")]
    public Task<ServiceApiOutputDto> UpdateAsync(string name, [FromBody] UpdateServiceApiInputDto input, CancellationToken cancellationToken) =>
        serviceApiAppService.UpdateAsync(name, input, cancellationToken);
}
