using AiRelay.Domain.Shared.Security.Aes.Constants;

namespace AiRelay.Domain.Shared.Security.Aes.Options;

/// <summary>
/// 加密配置选项
/// </summary>
public class EncryptionOptions
{
    /// <summary>
    /// 配置节名称
    /// </summary>
    public const string SectionName = "Encryption";

    /// <summary>
    /// 加密密钥（Base64 或 Hex 格式）
    /// 宿主和迁移程序均要求显式配置。
    /// </summary>
    public string? Key { get; set; }

    /// <summary>
    /// 轮换期间使用的原密钥，与 Key 格式相同。轮换完成后移除此项。
    /// </summary>
    public string? PreviousKey { get; set; }

    /// <summary>
    /// 仅在轮换旧版数据时显式允许使用内置回退密钥。
    /// </summary>
    public bool IncludeFallbackKey { get; set; }

    public bool RotationRequested => IncludeFallbackKey || !string.IsNullOrEmpty(PreviousKey);

    /// <summary>
    /// 检查当前密钥编码和长度。
    /// </summary>
    public bool IsKeyFormatValid()
    {
        try
        {
            _ = GetKeyBytes();
            return true;
        }
        catch (InvalidOperationException)
        {
            return false;
        }
    }

    /// <summary>
    /// 判断是否使用基础配置或内置回退值。比较解码后的字节，兼容两种编码。
    /// </summary>
    public bool UsesDefaultKey(string? baseKey)
    {
        if (string.IsNullOrEmpty(Key))
            return true;

        try
        {
            var current = GetKeyBytes();
            return current.AsSpan().SequenceEqual(GenerateDefaultKey()) ||
                   (!string.IsNullOrEmpty(baseKey) &&
                    current.AsSpan().SequenceEqual(new EncryptionOptions { Key = baseKey }.GetKeyBytes()));
        }
        catch (InvalidOperationException)
        {
            // 仅用于升级提示，格式校验仍由实际使用密钥的服务处理。
            return false;
        }
    }

    /// <summary>
    /// 获取加密密钥字节数组
    /// </summary>
    public byte[] GetKeyBytes()
    {
        if (string.IsNullOrWhiteSpace(Key))
            throw new InvalidOperationException("An explicit Encryption:Key or ENCRYPTION_KEY is required.");

        // 尝试 Base64 解码
        try
        {
            var keyBytes = Convert.FromBase64String(Key);
            if (keyBytes.Length == AesConstants.AesKeyLengthBytes)
                return keyBytes;
        }
        catch
        {
            // Base64 解码失败，尝试十六进制
        }

        // 尝试十六进制解码
        try
        {
            if (Key.Length == AesConstants.AesKeyLengthBytes * 2)
            {
                var keyBytes = Convert.FromHexString(Key);
                if (keyBytes.Length == AesConstants.AesKeyLengthBytes)
                    return keyBytes;
            }
        }
        catch
        {
            // 十六进制解码失败
        }

        throw new InvalidOperationException(
            "Encryption key must be either a Base64-encoded 32-byte key or a 64-character hexadecimal string.");
    }

    /// <summary>
    /// 仅供识别历史密钥来源与显式允许的轮换使用。
    /// </summary>
    public static EncryptionOptions LegacyFallback() => new() { Key = Convert.ToBase64String(GenerateDefaultKey()) };

    private static byte[] GenerateDefaultKey()
    {
        var deterministicKey = new byte[AesConstants.AesKeyLengthBytes];
        var rng = new Random(42); // 固定种子
        rng.NextBytes(deterministicKey);
        return deterministicKey;
    }
}
