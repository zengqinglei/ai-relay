namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>清单已应用：已落库的差异，以及新建客户端的一次性密钥（只在这次响应里出现）。</summary>
public record ImportServiceAccessOutputDto
{
    public ServiceAccessPreviewOutputDto Preview { get; init; } = new();

    public List<ServiceAccessSecretOutputDto> Secrets { get; init; } = [];
}

/// <summary>新建客户端的一次性密钥。</summary>
public record ServiceAccessSecretOutputDto
{
    public string ClientId { get; init; } = string.Empty;

    public string ClientSecret { get; init; } = string.Empty;
}
