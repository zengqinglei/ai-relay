using AiRelay.Application.OpenApplications.AppServices;
using AiRelay.Application.OpenApplications.Dtos;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Application.Permissions.Provider;
using Leistd.OperationRecords.AspNetCore.Attributes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace AiRelay.Api.Controllers;

/// <summary>机器客户端管理：开放应用页的「机器客户端」页签。写操作的请求体可带操作者本人的确认身份凭证。</summary>
[Authorize(Policy = PermissionConstant.OpenApplications.ServiceAccess)]
[Route("api/v1/open-applications/service-clients")]
public sealed class ServiceClientController(IServiceClientAppService serviceClientAppService) : BaseController
{
    /// <summary>全部机器客户端（前端过滤）。</summary>
    [HttpGet]
    public Task<IReadOnlyList<ServiceClientOutputDto>> GetListAsync(CancellationToken cancellationToken) =>
        serviceClientAppService.GetListAsync(cancellationToken);

    /// <summary>机器客户端详情；不是机器客户端时按不存在处理。</summary>
    [HttpGet("{id}")]
    public Task<ServiceClientOutputDto> GetAsync(string id, CancellationToken cancellationToken) =>
        serviceClientAppService.GetAsync(id, cancellationToken);

    /// <summary>新建机器客户端，返回一次性的 Client Secret。</summary>
    [HttpPost]
    // 创建类端点还没有目标标识，省略路由键，被拒记录的目标记为 "-"
    [OperationRecordAction(OperationRecordActions.ServiceClientCreated)]
    public Task<ServiceClientOutputDto> CreateAsync([FromBody] CreateServiceClientInputDto input, CancellationToken cancellationToken) =>
        serviceClientAppService.CreateAsync(input, cancellationToken);

    /// <summary>整体更新机器客户端（Client ID 与类别不可改）。</summary>
    [HttpPut("{id}")]
    [OperationRecordAction(OperationRecordActions.ServiceClientUpdated, "id")]
    public Task<ServiceClientOutputDto> UpdateAsync(string id, [FromBody] UpdateServiceClientInputDto input, CancellationToken cancellationToken) =>
        serviceClientAppService.UpdateAsync(id, input, cancellationToken);

    /// <summary>重置机器客户端密钥。</summary>
    [HttpPost("{id}/reset-secret")]
    [OperationRecordAction(OperationRecordActions.ServiceClientSecretReset, "id")]
    public Task<ResetOpenApplicationSecretOutputDto> ResetSecretAsync(
        string id, CancellationToken cancellationToken) =>
        serviceClientAppService.ResetSecretAsync(id, cancellationToken);

    /// <summary>删除机器客户端（幂等）；要求近期验证。</summary>
    [HttpDelete("{id}")]
    [OperationRecordAction(OperationRecordActions.ServiceClientDeleted, "id")]
    public Task DeleteAsync(string id, CancellationToken cancellationToken) =>
        serviceClientAppService.DeleteAsync(id, cancellationToken);
}
