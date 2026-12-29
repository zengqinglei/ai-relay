using AiRelay.Application.OperationRecords.Provider;
using Leistd.OperationRecords.AspNetCore.Attributes;
using AiRelay.Api.Auth.Authorization;
using AiRelay.Application.Permissions.Provider;
using AiRelay.Application.ProviderGroups.AppServices;
using AiRelay.Application.ProviderGroups.Dtos;
using Leistd.Data.Paging;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace AiRelay.Api.Controllers;

/// <summary>
/// 提供商分组管理控制器
/// </summary>
[Authorize]
[Route("api/v1/provider-groups")]
public sealed class ProviderGroupController(IProviderGroupAppService providerGroupAppService) : BaseController
{
    /// <summary>
    /// 获取分组列表
    /// </summary>
    [HttpGet]
    [Authorize(Policy = PermissionConstant.ProviderGroups.Default)]
    public async Task<PagedResult<ProviderGroupOutputDto>> GetPagedListAsync(
        [FromQuery] GetProviderGroupPagedInputDto input,
        CancellationToken cancellationToken)
    {
        return await providerGroupAppService.GetPagedListAsync(input, cancellationToken);
    }

    [HttpGet("visible")]
    [Authorize(Policy = ApiPolicies.CurrentUser)]
    public async Task<List<ProviderGroupOutputDto>> GetVisibleListAsync(CancellationToken cancellationToken)
    {
        return await providerGroupAppService.GetVisibleListAsync(cancellationToken);
    }

    /// <summary>
    /// 获取分组详情
    /// </summary>
    [HttpGet("{id}")]
    [Authorize(Policy = PermissionConstant.ProviderGroups.Default)]
    public async Task<ProviderGroupOutputDto> GetAsync(
        Guid id,
        CancellationToken cancellationToken)
    {
        return await providerGroupAppService.GetAsync(id, cancellationToken);
    }

    /// <summary>
    /// 创建分组
    /// </summary>
    [HttpPost]
    [Authorize(Policy = PermissionConstant.ProviderGroups.Create)]
    [OperationRecordAction(OperationRecordActions.ProviderGroupCreated)]
    public async Task<ProviderGroupOutputDto> CreateAsync(
        [FromBody] CreateProviderGroupInputDto input,
        CancellationToken cancellationToken)
    {
        return await providerGroupAppService.CreateAsync(input, cancellationToken);
    }

    /// <summary>
    /// 更新分组
    /// </summary>
    [HttpPut("{id}")]
    [Authorize(Policy = PermissionConstant.ProviderGroups.Update)]
    [OperationRecordAction(OperationRecordActions.ProviderGroupUpdated, "id")]
    public async Task<ProviderGroupOutputDto> UpdateAsync(
        Guid id,
        [FromBody] UpdateProviderGroupInputDto input,
        CancellationToken cancellationToken)
    {
        return await providerGroupAppService.UpdateAsync(id, input, cancellationToken);
    }

    /// <summary>
    /// 删除分组
    /// </summary>
    [HttpDelete("{id}")]
    [Authorize(Policy = PermissionConstant.ProviderGroups.Delete)]
    [OperationRecordAction(OperationRecordActions.ProviderGroupDeleted, "id")]
    public async Task DeleteAsync(
        Guid id,
        CancellationToken cancellationToken)
    {
        await providerGroupAppService.DeleteAsync(id, cancellationToken);
    }
}
