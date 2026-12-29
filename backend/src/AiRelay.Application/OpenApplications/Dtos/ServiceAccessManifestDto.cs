using System.Text.Json.Serialization;

namespace AiRelay.Application.OpenApplications.Dtos;

/// <summary>服务访问清单：声明服务 API 与内部服务客户端的目标状态。不含内置 API、合作方客户端与密钥。</summary>
/// <remarks>字段与界面 DTO 同名；导出按名称排序，便于在代码库里比对。</remarks>
public record ServiceAccessManifestDto
{
    /// <summary>当前唯一的格式版本。</summary>
    public const int CurrentVersion = 1;

    /// <summary>格式版本。</summary>
    public int Version { get; init; } = CurrentVersion;

    /// <summary>服务 API，按 <see cref="ServiceAccessManifestApiDto.Name"/> 定位。</summary>
    public List<ServiceAccessManifestApiDto> ServiceApis { get; init; } = [];

    /// <summary>内部服务客户端，按 <see cref="ServiceAccessManifestClientDto.ClientId"/> 定位。</summary>
    public List<ServiceAccessManifestClientDto> ServiceClients { get; init; } = [];
}

/// <summary>清单里的一个服务 API；受众登记后不可修改。</summary>
public record ServiceAccessManifestApiDto
{
    public string Name { get; init; } = string.Empty;

    public string Audience { get; init; } = string.Empty;

    public string? DisplayName { get; init; }

    /// <summary>所属客户端：必须是内部服务客户端（已登记或在同一份清单里）。</summary>
    public string OwnerClientId { get; init; } = string.Empty;

    public bool ExchangeTarget { get; init; }

    public bool External { get; init; }

    public bool Disabled { get; init; }
}

/// <summary>清单里的一个内部服务客户端。</summary>
public record ServiceAccessManifestClientDto
{
    public string ClientId { get; init; } = string.Empty;

    public string? DisplayName { get; init; }

    /// <summary>可调用的服务 API 名。</summary>
    public List<string> Scopes { get; init; } = [];

    /// <summary>允许直接调用（client_credentials）。</summary>
    public bool ClientCredentials { get; init; }

    /// <summary>允许令牌交换；关闭时交换目标一并清空。</summary>
    public bool TokenExchange { get; init; }

    /// <summary>交换目标的服务 API 名，必须也在 <see cref="Scopes"/> 里。</summary>
    public List<string> ExchangeTargets { get; init; } = [];

    /// <summary>只在开发环境、只对新建的客户端生效的固定密钥，方便本机与 compose 联调；其他环境拒绝整份清单。导出不含。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Secret { get; init; }
}
