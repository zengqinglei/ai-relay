namespace AiRelay.Domain.Users.Policies;

/// <summary>账号邮箱的唯一写法：去首尾空白、转小写。只差大小写的是同一个地址。</summary>
/// <remarks>
/// <see cref="Entities.User"/> 写入邮箱时统一归一，库里只有小写，唯一索引因此也不区分大小写；
/// 按邮箱查找账号前先把输入归一，查询仍是可走索引的等值比较。
/// </remarks>
public static class EmailPolicy
{
    /// <summary>归一成入库与比较用的写法。</summary>
    public static string Normalize(string email) => email.Trim().ToLowerInvariant();
}
