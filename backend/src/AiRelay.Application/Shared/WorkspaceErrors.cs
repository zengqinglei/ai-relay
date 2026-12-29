using AiRelay.Domain.Shared.Errors;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Dto;
using AiRelay.Domain.Shared.Utilities;
using Microsoft.Extensions.Localization;

namespace AiRelay.Application.Shared;

/// <summary>工作区只公开上游明确返回的请求错误消息。异常、连接及调度信息只用于服务端诊断。</summary>
public sealed class WorkspaceErrors(IStringLocalizer localizer)
{
    public StreamEvent Create(int? upstreamStatus = null, string? upstreamBody = null, string? contentType = null)
    {
        var invalid = upstreamStatus is 400 or 413 or 422;
        var code = invalid ? RelayErrorCodes.InvalidRequest : RelayErrorCodes.Unavailable;
        var message = invalid ? PublicMessage(upstreamBody, contentType) : null;
        return new StreamEvent
        {
            Type = StreamEventType.Error,
            Code = code,
            Content = message ?? localizer[code].Value,
            IsComplete = true
        };
    }

    private static string? PublicMessage(string? body, string? contentType)
    {
        var mediaType = contentType?.Split(';')[0].Trim();
        if (mediaType != null && !mediaType.Equals("application/json", StringComparison.OrdinalIgnoreCase) &&
            !mediaType.EndsWith("+json", StringComparison.OrdinalIgnoreCase))
            return null;

        var message = ErrorMessageExtractor.TryExtractMessage(body);
        if (string.IsNullOrWhiteSpace(message) || message == body || message.Any(char.IsControl) ||
            message.Contains('<') || message.Contains('>') || message.Contains('\uFFFD') ||
            message.Contains("://", StringComparison.Ordinal) ||
            message.Contains("Bearer ", StringComparison.OrdinalIgnoreCase))
            return null;

        if (message.Length <= 500) return message;
        return message[..(char.IsHighSurrogate(message[499]) ? 499 : 500)];
    }
}
