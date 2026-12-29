using AiRelay.Application.OpenApplications.Dtos;
using Leistd.Ddd.Application.Contracts.AppServices;
using Leistd.Data.Paging;

namespace AiRelay.Application.OpenApplications.AppServices;

public interface IOpenApplicationAppService : IAppService
{
    Task<PagedResult<OpenApplicationOutputDto>> GetPagedListAsync(
        GetOpenApplicationPagedInputDto input,
        CancellationToken cancellationToken = default);

    Task<OpenApplicationOutputDto> GetAsync(string id, CancellationToken cancellationToken = default);

    Task<OpenApplicationOutputDto> CreateAsync(
        CreateOpenApplicationInputDto input,
        CancellationToken cancellationToken = default);

    Task<OpenApplicationOutputDto> UpdateAsync(
        string id,
        UpdateOpenApplicationInputDto input,
        CancellationToken cancellationToken = default);

    Task DeleteAsync(string id, CancellationToken cancellationToken = default);

    Task<ResetOpenApplicationSecretOutputDto> ResetSecretAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>可授予交互应用的 scope：标准 scope 加未停用的服务 API。</summary>
    Task<IReadOnlyList<OpenApplicationScopeOutputDto>> GetScopesAsync(CancellationToken cancellationToken = default);
}
