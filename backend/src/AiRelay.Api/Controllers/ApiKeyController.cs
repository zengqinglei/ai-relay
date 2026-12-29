using AiRelay.Application.OperationRecords.Provider;
using Leistd.OperationRecords.AspNetCore.Attributes;
using AiRelay.Api.Auth.Authorization;
using AiRelay.Application.Permissions.Provider;
using AiRelay.Application.ApiKeys.AppServices;
using AiRelay.Application.ApiKeys.Dtos;
using Leistd.Data.Paging;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace AiRelay.Api.Controllers;

/// <summary>
/// API Key 管理控制器
/// </summary>
[Authorize]
[PlatformRelay]
[Route("api/v1/api-keys")]
public sealed class ApiKeyController(IApiKeyAppService apiKeyAppService) : BaseController
{
    /// <summary>
    /// 获取 API Key 列表
    /// </summary>
    [HttpGet]
    [Authorize(Policy = PermissionConstant.ApiKeys.Default)]
    public async Task<PagedResult<ApiKeyOutputDto>> GetPagedListAsync(
        [FromQuery] GetApiKeyPagedInputDto input,
        CancellationToken cancellationToken)
    {
        return await apiKeyAppService.GetPagedListAsync(input, cancellationToken);
    }

    /// <summary>
    /// 获取 API Key 详情
    /// </summary>
    [HttpGet("{id}")]
    [Authorize(Policy = PermissionConstant.ApiKeys.Default)]
    public async Task<ApiKeyOutputDto> GetAsync(Guid id, CancellationToken cancellationToken)
    {
        return await apiKeyAppService.GetAsync(id, cancellationToken);
    }

    /// <summary>
    /// 获取当前用户默认 API Key 的默认模型配置
    /// </summary>
    [HttpGet("default/default-models")]
    [Authorize(Policy = PermissionConstant.ApiKeys.Default)]
    public async Task<DefaultProviderModelsOutputDto> GetDefaultProviderModelsAsync(CancellationToken cancellationToken)
    {
        var baseUrl = $"{Request.Scheme}://{Request.Host}{Request.PathBase}";
        return await apiKeyAppService.GetDefaultProviderModelsAsync(baseUrl, cancellationToken);
    }

    /// <summary>
    /// 创建 API Key
    /// </summary>
    [HttpPost]
    [Authorize(Policy = PermissionConstant.ApiKeys.Create)]
    [OperationRecordAction(OperationRecordActions.ApiKeyCreated)]
    public async Task<ApiKeyOutputDto> CreateAsync(
        [FromBody] CreateApiKeyInputDto input,
        CancellationToken cancellationToken)
    {
        return await apiKeyAppService.CreateAsync(input, cancellationToken);
    }

    /// <summary>
    /// 更新 API Key
    /// </summary>
    [HttpPut("{id}")]
    [Authorize(Policy = PermissionConstant.ApiKeys.Update)]
    [OperationRecordAction(OperationRecordActions.ApiKeyUpdated, "id")]
    public async Task<ApiKeyOutputDto> UpdateAsync(
        Guid id,
        [FromBody] UpdateApiKeyInputDto input,
        CancellationToken cancellationToken)
    {
        return await apiKeyAppService.UpdateAsync(id, input, cancellationToken);
    }

    /// <summary>
    /// 删除 API Key
    /// </summary>
    [HttpDelete("{id}")]
    [Authorize(Policy = PermissionConstant.ApiKeys.Delete)]
    [OperationRecordAction(OperationRecordActions.ApiKeyDeleted, "id")]
    public async Task DeleteAsync(Guid id, CancellationToken cancellationToken)
    {
        await apiKeyAppService.DeleteAsync(id, cancellationToken);
    }

    /// <summary>
    /// 启用 API Key
    /// </summary>
    [HttpPatch("{id}/enable")]
    [Authorize(Policy = PermissionConstant.ApiKeys.Update)]
    [OperationRecordAction(OperationRecordActions.ApiKeyEnabled, "id")]
    public async Task EnableAsync(
        Guid id,
        [FromBody] EnableApiKeyInputDto input,
        CancellationToken cancellationToken)
    {
        await apiKeyAppService.EnableAsync(id, input.ExpiresAt, cancellationToken);
    }

    /// <summary>
    /// 禁用 API Key
    /// </summary>
    [HttpPatch("{id}/disable")]
    [Authorize(Policy = PermissionConstant.ApiKeys.Update)]
    [OperationRecordAction(OperationRecordActions.ApiKeyDisabled, "id")]
    public async Task DisableAsync(Guid id, CancellationToken cancellationToken)
    {
        await apiKeyAppService.DisableAsync(id, cancellationToken);
    }
}