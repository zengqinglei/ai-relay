using System.Security.Cryptography;
using System.Text;
using AiRelay.Domain.Shared.Security.Aes.Options;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;

namespace AiRelay.Infrastructure.Persistence;

/// <summary>迁移、轮换与 EF 共用。按用途派生独立密钥，并认证字段名以隔离访问和刷新凭据。</summary>
public sealed class AccountTokenProtection(EncryptionOptions? options)
{
    private const string Prefix = "v1.";
    private const int NonceSize = 12;
    private const int TagSize = 16;
    private readonly Lazy<byte[]> _key = new(() => HKDF.DeriveKey(
        HashAlgorithmName.SHA256, (options ?? throw new InvalidOperationException("An encryption key is required.")).GetKeyBytes(),
        32, info: "AiRelay.AccountTokens.v1"u8.ToArray()));

    public string Protect(string value, string field)
    {
        var plain = Encoding.UTF8.GetBytes(value);
        try
        {
            var output = new byte[NonceSize + TagSize + plain.Length];
            var nonce = output.AsSpan(0, NonceSize);
            RandomNumberGenerator.Fill(nonce);
            using var aes = new AesGcm(_key.Value, TagSize);
            aes.Encrypt(nonce, plain, output.AsSpan(NonceSize + TagSize), output.AsSpan(NonceSize, TagSize),
                Encoding.UTF8.GetBytes(field));
            return Prefix + Convert.ToBase64String(output);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    public string Unprotect(string value, string field)
    {
        if (!value.StartsWith(Prefix, StringComparison.Ordinal))
            throw new CryptographicException("Unknown account credential version.");
        var envelope = Convert.FromBase64String(value[Prefix.Length..]);
        if (envelope.Length < NonceSize + TagSize)
            throw new CryptographicException("Invalid account credential.");
        var plain = new byte[envelope.Length - NonceSize - TagSize];
        try
        {
            using var aes = new AesGcm(_key.Value, TagSize);
            aes.Decrypt(envelope.AsSpan(0, NonceSize), envelope.AsSpan(NonceSize + TagSize),
                envelope.AsSpan(NonceSize, TagSize), plain, Encoding.UTF8.GetBytes(field));
            return Encoding.UTF8.GetString(plain);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    internal ValueConverter<string?, string> Converter(string field) =>
        new(value => Protect(value!, field), value => Unprotect(value, field));
}

// 模型包含加密转换器，按宿主单例配置实例分开缓存。设计时上下文没有实例。
internal sealed class AccountModelCacheKeyFactory : IModelCacheKeyFactory
{
    public object Create(DbContext context, bool designTime) =>
        (context.GetType(), designTime, (context as AiRelayDbContext)?.Encryption);
}
