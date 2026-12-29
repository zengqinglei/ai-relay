using AiRelay.Application.Settings.Errors;
using AiRelay.Application.Settings.Provider;
using Leistd.ExceptionHandling;
using Leistd.Settings.Validation;

namespace AiRelay.Application.Settings.Validators;

/// <summary>遥测导出设置的写法：基地址必须是绝对 http/https 地址，认证头按 <c>OTEL_EXPORTER_OTLP_HEADERS</c> 的格式。</summary>
/// <remarks>
/// 只在写入入口校验一次，发送层只解析不再校验。两项都不回显原值：认证头是机密，被拒的地址也可能夹带凭据
/// （<c>user:pass@</c>、查询串里的密钥），回显会把它们带进响应与日志。凭据只放认证头。
/// </remarks>
internal sealed class TelemetryExportSettingValidator : ISettingValueValidator
{
    public Task ValidateAsync(SettingValueValidationContext context, CancellationToken cancellationToken = default)
    {
        switch (context.Definition.Name)
        {
            case SettingConstant.Telemetry.ExportEndpoint when !HttpBaseAddress.IsValid(context.Value):
                throw new BusinessException(AppSettingErrorCodes.TelemetryEndpointInvalid,
                    "The endpoint must be an absolute http or https address without credentials, query or fragment.");

            case SettingConstant.Telemetry.ExportHeaders when !IsHeaderList(context.Value):
                throw new BusinessException(AppSettingErrorCodes.TelemetryHeadersInvalid,
                    "The headers must be comma-separated name=value pairs.");
        }

        return Task.CompletedTask;
    }

    private static bool IsHeaderList(string? value)
        => !string.IsNullOrWhiteSpace(value)
            && value.Split(',').All(pair =>
            {
                var separator = pair.IndexOf('=');
                return separator > 0 && IsToken(pair[..separator].Trim());
            });

    // HTTP 字段名（RFC 9110 token）
    private static bool IsToken(string name)
        => name.Length > 0 && name.All(c => char.IsAsciiLetterOrDigit(c) || "!#$%&'*+-.^_`|~".Contains(c));
}
