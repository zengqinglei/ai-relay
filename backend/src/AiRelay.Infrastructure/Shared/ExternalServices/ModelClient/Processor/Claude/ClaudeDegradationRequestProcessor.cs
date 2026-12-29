using Microsoft.Extensions.Logging;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Context;
using AiRelay.Domain.Shared.ExternalServices.ModelClient.Processor;
using AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Cleaning;

namespace AiRelay.Infrastructure.Shared.ExternalServices.ModelClient.Processor.Claude;

/// <summary>
/// Claude 降级处理器
/// Level 1: 移除 thinking 块配置并转换 thinking 块
/// Level 2+: 在 Level 1 基础上，转换 tool_use/tool_result 块
/// </summary>
public class ClaudeDegradationRequestProcessor(
    int degradationLevel,
    ClaudeThinkingCleaner claudeThinkingCleaner,
    ILogger logger) : IRequestProcessor
{

    public Task ProcessAsync(DownRequestContext down, UpRequestContext up, CancellationToken ct)
    {
        if (up.BodyJson == null || degradationLevel == 0)
        {
            return Task.CompletedTask;
        }

        if (degradationLevel == 1)
        {
            if (claudeThinkingCleaner.FilterThinkingBlocks(up.BodyJson))
                logger.LogWarning("Fallback level 1, converting thinking blocks");
        }
        else if (degradationLevel >= 2)
        {
            if (claudeThinkingCleaner.FilterSignatureSensitiveBlocks(up.BodyJson))
                logger.LogWarning("Fallback level 2, converting thinking and tool blocks");
        }

        return Task.CompletedTask;
    }
}
