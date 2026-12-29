using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;

namespace AiRelay.Infrastructure.Persistence;

/// <summary>迁移、轮换与 EF 读写必须使用同一用途。空值由 EF 直接保留。</summary>
public sealed class AccountTokenProtection(IDataProtectionProvider? provider)
{
    private readonly IDataProtector? _protector = provider?.CreateProtector("AiRelay.AccountTokens.v1");

    private IDataProtector Protector => _protector ??
        throw new InvalidOperationException("Account credentials require the application key ring.");

    public string Protect(string value) => Protector.Protect(value);

    public string Unprotect(string value) => Protector.Unprotect(value);

    internal ValueConverter<string?, string> Converter() => new(value => Protect(value!), value => Unprotect(value));
}

// EF 的模型持有转换器。不同宿主和设计时上下文不可共享同一个密钥环。
internal sealed class AccountModelCacheKeyFactory : IModelCacheKeyFactory
{
    public object Create(DbContext context, bool designTime) =>
        (context.GetType(), designTime, (context as AiRelayDbContext)?.KeyRing);
}
