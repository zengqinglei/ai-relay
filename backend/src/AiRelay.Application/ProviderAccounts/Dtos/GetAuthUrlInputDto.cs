using AiRelay.Domain.ProviderAccounts.ValueObjects;

namespace AiRelay.Application.ProviderAccounts.Dtos;

public class GetAuthUrlInputDto
{
    public Provider Provider { get; set; }

    /// <summary>新建时留空，重新授权时必须指定原账号。</summary>
    public Guid? AccountId { get; set; }
}
