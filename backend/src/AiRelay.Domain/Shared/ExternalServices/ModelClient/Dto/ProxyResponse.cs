namespace AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;

/// <summary>
/// 两阶段发送模式的响应结果
/// Phase 1（SendAsync）完成时即可得到：IsSuccess / StatusCode / Headers / ErrorBody
/// Phase 2（Events 枚举）：按需消费响应体，状态机闭包负责释放 HttpResponseMessage
/// </summary>
public sealed record ProxyResponse(
    // 是否成功（由上游 HttpResponseMessage.IsSuccessStatusCode 决定）
    bool IsSuccess,

    // 上游 HTTP 状态码
    int StatusCode,

    // 上游响应头（含 Content-Type、Content-Length 等）
    Dictionary<string, IEnumerable<string>> Headers,

    // 请求失败时的响应体（非流式读取），成功时为 null。
    // 调用方可直接用于重试判断，无需消费 Events。
    string? ErrorBody,

    // 成功时的响应事件流（Phase 2）；失败时为 null。
    // 枚举完成或取消时，HttpResponseMessage 由迭代器状态机自动 Dispose。
    IAsyncEnumerable<StreamEvent>? Events,

    // 完整 JSON 的终态需要在读取正文后确认。
    bool IsJson = false
);
