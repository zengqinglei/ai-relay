using System.Globalization;
using System.Resources;

namespace AiRelay.Domain.Shared;

/// <summary>固定协议消息、厂商模型名及已持久化的会话占位符。不得随请求语言切换。</summary>
public static class RelayText
{
    private static readonly ResourceManager Resources = new(typeof(RelayText));

    public static string Get(string name, params object?[] args)
    {
        var template = Resources.GetString(name, CultureInfo.InvariantCulture)
            ?? throw new MissingManifestResourceException(name);
        return string.Format(CultureInfo.InvariantCulture, template, args);
    }
}
