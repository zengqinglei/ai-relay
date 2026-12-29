namespace AiRelay.Infrastructure.Auth.Passkeys;

/// <summary>当前请求的来源（<c>scheme://host[:port]</c>），由 HTTP 宿主提供。</summary>
/// <remarks>取请求自身的协议与主机（经受信代理的转发头还原），不读 <c>Origin</c> 请求头：普通同源 GET 不带它。</remarks>
public interface IPasskeyRequestOrigin
{
    /// <summary>当前请求的来源；不在请求里时为 <c>null</c>。</summary>
    string? Current { get; }
}
