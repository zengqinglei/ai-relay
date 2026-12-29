using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Leistd.Redaction;

namespace AiRelay.Domain.UsageRecords;

/// <summary>只处理落库和展示用副本。协议层仍按厂商要求发送原始载荷。</summary>
public static partial class UsageRedaction
{
    private static readonly HashSet<string> PrivateNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "x-goog-api-key",
        "api-key", "api_key", "apiKey", "accessToken", "access_token", "refreshToken", "refresh_token",
        "clientSecret", "client_secret", "password", "credential", "secret", "token", "key"
    };

    public static bool IsSensitive(string name) => PrivateNames.Contains(name.Trim());

    public static string? Headers(string? text)
    {
        if (string.IsNullOrEmpty(text))
            return text;

        var safe = new List<string>();
        foreach (var line in text.Split('\n'))
        {
            var separator = line.IndexOf(':');
            if (separator > 0 && !char.IsWhiteSpace(line[0]) && !IsSensitive(line[..separator]))
                safe.Add(MaskText(line.TrimEnd('\r')));
        }
        return string.Join('\n', safe);
    }

    public static string? Body(string? body)
    {
        if (string.IsNullOrWhiteSpace(body))
            return body;
        try
        {
            var node = JsonNode.Parse(body);
            if (node is JsonObject or JsonArray)
            {
                Sanitize(node);
                return node.ToJsonString();
            }
        }
        catch (Exception error) when (error is JsonException or ArgumentException or InvalidOperationException)
        {
            // SSE 与截断预览按文本脱敏，避免解析错误影响用量入账。
        }
        return MaskText(body);
    }

    private static void Sanitize(JsonNode node)
    {
        if (node is JsonObject obj)
        {
            foreach (var (name, child) in obj.ToArray())
            {
                if (IsSensitive(name))
                    obj[name] = "***";
                else if (child is JsonValue value && value.TryGetValue<string>(out var text))
                    obj[name] = MaskText(text);
                else if (child != null)
                    Sanitize(child);
            }
        }
        else if (node is JsonArray array)
        {
            for (var index = 0; index < array.Count; index++)
            {
                if (array[index] is JsonValue value && value.TryGetValue<string>(out var text))
                    array[index] = MaskText(text);
                else if (array[index] is { } child)
                    Sanitize(child);
            }
        }
    }

    private static string MaskText(string value)
    {
        try
        {
            return Credential().Replace(value, match => TextRedactor.RedactPartially(match.Value, 0, 0));
        }
        catch (RegexMatchTimeoutException)
        {
            return "***";
        }
    }

    [GeneratedRegex("""(?:\b(?:bearer|basic)\s+[^\s"',;]+|\bsk-[A-Za-z0-9_-]+|(?:x-goog-api-key|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|credential|authorization|secret|token|key)["']?\s*[:=]\s*["']?[^"'\r\n,;&}]+)""",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, 100)]
    private static partial Regex Credential();
}
