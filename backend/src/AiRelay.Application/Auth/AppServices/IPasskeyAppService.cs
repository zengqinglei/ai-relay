using AiRelay.Application.Auth.Dtos;

namespace AiRelay.Application.Auth.AppServices;

/// <summary>本人的通行密钥：登记、重命名与删除。</summary>
public interface IPasskeyAppService
{
    /// <summary>本人的全部通行密钥。</summary>
    Task<IReadOnlyList<PasskeyOutputDto>> GetListAsync(CancellationToken cancellationToken = default);

    /// <summary>开始登记：近期验证通过后生成交给浏览器的创建选项。</summary>
    Task<PasskeyOptionsOutputDto> BeginRegistrationAsync(CancellationToken cancellationToken = default);

    /// <summary>完成登记：校验浏览器创建的凭据并保存；它是第一个独立因子时一并发放恢复码。</summary>
    Task<PasskeyRegistrationOutputDto> CompleteRegistrationAsync(CompletePasskeyRegistrationInputDto input, CancellationToken cancellationToken = default);

    /// <summary>重命名。</summary>
    Task<PasskeyOutputDto> RenameAsync(Guid id, RenamePasskeyInputDto input, CancellationToken cancellationToken = default);

    /// <summary>删除：要求近期多因素。</summary>
    Task RemoveAsync(Guid id, CancellationToken cancellationToken = default);
}
