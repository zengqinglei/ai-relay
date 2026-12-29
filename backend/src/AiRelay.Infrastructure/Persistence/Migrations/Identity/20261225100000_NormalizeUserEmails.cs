using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace AiRelay.Infrastructure.Persistence.Migrations.Identity
{
    /// <summary>已有账号邮箱统一去掉首尾空格并转成小写，与此后写入、查找的口径一致：只差这些的是同一个地址。</summary>
    /// <remarks>
    /// <para>同一租户（或宿主）里已有只差大小写或首尾空格的账号时停止，并按租户列出这些用户的标识（不写邮箱，迁移输出会进日志）：
    /// 留哪个账号要由人判断。含已删除的用户，它们仍占着地址。改掉或清掉多余账号的邮箱后重新执行即可。</para>
    /// <para>降级不恢复原来的写法。</para>
    /// </remarks>
    public partial class NormalizeUserEmails : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DO $normalize$
                DECLARE duplicates text;
                BEGIN
                    SELECT string_agg(format('%s: %s', scope, ids), '; ')
                    INTO duplicates
                    FROM (
                        SELECT COALESCE('tenant ' || "TenantId"::text, 'host') AS scope, string_agg("Id"::text, ', ' ORDER BY "Id") AS ids
                        FROM "airelay"."Users"
                        WHERE btrim("Email") <> ''
                        GROUP BY "TenantId", lower(btrim("Email"))
                        HAVING count(*) > 1
                    ) AS conflicts;

                    IF duplicates IS NOT NULL THEN
                        RAISE EXCEPTION 'Users whose emails differ only in letter case or surrounding spaces must be resolved before this migration: %', duplicates;
                    END IF;

                    UPDATE "airelay"."Users"
                    SET "Email" = lower(btrim("Email"))
                    WHERE "Email" <> lower(btrim("Email"));
                END
                $normalize$;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
        }
    }
}
