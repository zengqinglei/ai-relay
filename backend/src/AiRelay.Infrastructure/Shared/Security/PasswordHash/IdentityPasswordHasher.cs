using AiRelay.Domain.Shared.Security.PasswordHash;
using Microsoft.AspNetCore.Identity;
using System.Security.Cryptography;

namespace AiRelay.Infrastructure.Shared.Security.PasswordHash;

/// <summary>使用 Identity 原生格式生成和验证密码哈希。</summary>
public sealed class IdentityPasswordHasher(IPasswordHasher<object> hasher) : IPasswordHasher
{
    private static readonly object HashingContext = new();

    public string HashPassword(string password) => hasher.HashPassword(HashingContext, password);

    public PasswordVerificationStatus VerifyPassword(string hashedPassword, string providedPassword)
    {
        try
        {
            // 旧格式恰好为 16 字节随机盐和 32 字节摘要。只用于验证，成功后交给登录流程重写。
            Span<byte> legacy = stackalloc byte[48];
            if (hashedPassword.Length == 64 &&
                Convert.TryFromBase64String(hashedPassword, legacy, out var size) && size == legacy.Length)
            {
                Span<byte> derived = stackalloc byte[32];
                Rfc2898DeriveBytes.Pbkdf2(providedPassword.AsSpan(), legacy[..16], derived, 10_000, HashAlgorithmName.SHA256);
                var matches = CryptographicOperations.FixedTimeEquals(derived, legacy[16..]);
                CryptographicOperations.ZeroMemory(derived);
                CryptographicOperations.ZeroMemory(legacy);
                return matches ? PasswordVerificationStatus.RehashNeeded : PasswordVerificationStatus.Failed;
            }

            return hasher.VerifyHashedPassword(HashingContext, hashedPassword, providedPassword) switch
            {
                PasswordVerificationResult.Success => PasswordVerificationStatus.Succeeded,
                PasswordVerificationResult.SuccessRehashNeeded => PasswordVerificationStatus.RehashNeeded,
                _ => PasswordVerificationStatus.Failed
            };
        }
        catch (FormatException)
        {
            return PasswordVerificationStatus.Failed;
        }
    }
}
