using AiRelay.Application.ProviderAccounts.Dtos;
using AiRelay.Domain.ProviderAccounts.ValueObjects;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using Leistd.Ddd.Application.Contracts.AppServices;
using Leistd.Data.Paging;

namespace AiRelay.Application.ProviderAccounts.AppServices;

public interface IAccountTokenAppService : IAppService
{
    IAsyncEnumerable<StreamEvent> DebugModelAsync(
        Guid id,
        ChatMessageInputDto input,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 获取指定平台的可用模型列表
    /// </summary>
    /// <param name="provider">提供商</param>
    /// <param name="accountId">可选：账户ID（提供时尝试上游拉取）</param>
    Task<IReadOnlyList<ModelOptionOutputDto>> GetAvailableModelsAsync(
        Provider provider,
        Guid? accountId = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 获取账户分页列表
    /// </summary>
    Task<PagedResult<AccountTokenOutputDto>> GetPagedListAsync(
        GetAccountTokenPagedInputDto input,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 获取账户详情
    /// </summary>
    Task<AccountTokenOutputDto> GetAsync(
        Guid id,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 获取 OAuth 授权链接
    /// </summary>
    Task<OAuthUrlOutputDto> GetOAuthUrlAsync(
        GetAuthUrlInputDto input,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 创建账户
    /// </summary>
    Task<AccountTokenOutputDto> CreateAsync(
        CreateAccountTokenInputDto input,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 更新账户
    /// </summary>
    Task<AccountTokenOutputDto> UpdateAsync(
        Guid id,
        UpdateAccountTokenInputDto input,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// 删除账户
    /// </summary>
    Task DeleteAsync(
        Guid id,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Enabling account
    /// </summary>
    Task EnableAsync(
        Guid id,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Disabling account
    /// </summary>
    Task DisableAsync(
        Guid id,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Resetting account（限流/异常）
    /// </summary>
    Task ResetStatusAsync(
        Guid id,
        CancellationToken cancellationToken = default);
}
