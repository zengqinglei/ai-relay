using AiRelay.Application.OperationRecords.Provider;
using Leistd.OperationRecords.AspNetCore.Attributes;
using AiRelay.Api.Auth.Authorization;
using AiRelay.Application.ApiKeys.AppServices;
using AiRelay.Application.ApiKeys.Dtos;
using Leistd.Data.Paging;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace AiRelay.Api.Controllers;

/// <summary>当前用户的订阅。用户范围由服务端登录身份确定。</summary>
[Authorize(Policy = ApiPolicies.CurrentUser)]
[Route("api/v1/workspace/api-keys")]
public sealed class WorkspaceApiKeyController(IApiKeyAppService keys, IApiKeyMetricAppService metrics) : BaseController
{
    [HttpGet]
    public Task<PagedResult<ApiKeyOutputDto>> GetPagedListAsync([FromQuery] GetApiKeyPagedInputDto input, CancellationToken cancellationToken)
        => keys.GetPagedListAsync(input, cancellationToken);

    [HttpGet("{id}")]
    public Task<ApiKeyOutputDto> GetAsync(Guid id, CancellationToken cancellationToken)
        => keys.GetAsync(id, cancellationToken);

    [HttpGet("default/default-models")]
    public Task<DefaultProviderModelsOutputDto> GetDefaultProviderModelsAsync(CancellationToken cancellationToken)
        => keys.GetDefaultProviderModelsAsync($"{Request.Scheme}://{Request.Host}{Request.PathBase}", cancellationToken);

    [HttpGet("metrics")]
    public Task<SubscriptionMetricsOutputDto> GetMetricsAsync(CancellationToken cancellationToken)
        => metrics.GetMetricsAsync(cancellationToken);

    [HttpPost]
    [OperationRecordAction(OperationRecordActions.ApiKeyCreated)]
    public Task<ApiKeyOutputDto> CreateAsync([FromBody] CreateApiKeyInputDto input, CancellationToken cancellationToken)
        => keys.CreateAsync(input, cancellationToken);

    [HttpPut("{id}")]
    [OperationRecordAction(OperationRecordActions.ApiKeyUpdated, "id")]
    public Task<ApiKeyOutputDto> UpdateAsync(Guid id, [FromBody] UpdateApiKeyInputDto input, CancellationToken cancellationToken)
        => keys.UpdateAsync(id, input, cancellationToken);

    [HttpDelete("{id}")]
    [OperationRecordAction(OperationRecordActions.ApiKeyDeleted, "id")]
    public Task DeleteAsync(Guid id, CancellationToken cancellationToken)
        => keys.DeleteAsync(id, cancellationToken);

    [HttpPatch("{id}/enable")]
    [OperationRecordAction(OperationRecordActions.ApiKeyEnabled, "id")]
    public Task EnableAsync(Guid id, [FromBody] EnableApiKeyInputDto input, CancellationToken cancellationToken)
        => keys.EnableAsync(id, input.ExpiresAt, cancellationToken);

    [HttpPatch("{id}/disable")]
    [OperationRecordAction(OperationRecordActions.ApiKeyDisabled, "id")]
    public Task DisableAsync(Guid id, CancellationToken cancellationToken)
        => keys.DisableAsync(id, cancellationToken);
}
