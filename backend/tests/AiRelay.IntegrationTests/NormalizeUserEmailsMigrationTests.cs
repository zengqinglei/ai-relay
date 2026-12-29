using AiRelay.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;

namespace AiRelay.IntegrationTests;

/// <summary>邮箱去首尾空格、转小写的数据迁移：在真实 PostgreSQL 上从上一条迁移升级。</summary>
public sealed class NormalizeUserEmailsMigrationTests : IDisposable
{
    private readonly string connectionString = PostgreSqlTestDatabase.CreateEmptyDatabase();

    public void Dispose() => PostgreSqlTestDatabase.DropDatabase(connectionString);

    /// <summary>不同租户的同一地址、没有邮箱的用户都不算重复。</summary>
    [Fact]
    public async Task Existing_emails_become_lower_case()
    {
        await using var context = await MigrateToPreviousAsync();
        var host = await InsertAsync(null, " Alice@X.test ");
        var tenant = await InsertAsync(Guid.CreateVersion7(), "ALICE@x.test");
        var blank = await InsertAsync(null, "");
        await InsertAsync(null, "");

        await context.Database.MigrateAsync();

        Assert.Equal("alice@x.test", await EmailAsync(host));
        Assert.Equal("alice@x.test", await EmailAsync(tenant));
        Assert.Equal("", await EmailAsync(blank));
    }

    /// <summary>已有只差大小写或首尾空格的账号时停止并列出用户标识，什么都不改；人工改掉一个后可以重新执行。</summary>
    [Fact]
    public async Task Case_only_duplicates_stop_the_migration_and_are_listed()
    {
        await using var context = await MigrateToPreviousAsync();
        var first = await InsertAsync(null, "Bob@x.test");
        var second = await InsertAsync(null, "bob@x.test ");
        var other = await InsertAsync(null, "Carol@x.test");

        var error = await Assert.ThrowsAsync<PostgresException>(() => context.Database.MigrateAsync());

        Assert.Contains(first.ToString(), error.MessageText, StringComparison.Ordinal);
        Assert.Contains(second.ToString(), error.MessageText, StringComparison.Ordinal);
        Assert.DoesNotContain(other.ToString(), error.MessageText, StringComparison.Ordinal);
        Assert.DoesNotContain("@", error.MessageText, StringComparison.Ordinal);
        Assert.Equal("Carol@x.test", await EmailAsync(other));

        await ExecuteAsync("UPDATE {0} SET \"Email\" = 'bob.old@x.test' WHERE \"Id\" = @id", ("id", first));
        await context.Database.MigrateAsync();
        Assert.Equal("carol@x.test", await EmailAsync(other));
    }

    private async Task<AiRelayDbContext> MigrateToPreviousAsync()
    {
        var context = PostgreSqlTestDatabase.CreateBusinessContext(connectionString);
        // 取迁移集里的实际顺序，不写死前一条的名字（随生成形态不同）
        var all = context.Database.GetMigrations().ToList();
        var index = all.FindIndex(id => id.EndsWith("_NormalizeUserEmails", StringComparison.Ordinal));
        Assert.True(index > 0, "NormalizeUserEmails must follow an earlier migration");
        await context.GetService<IMigrator>().MigrateAsync(all[index - 1]);
        return context;
    }

    // 只填必填列：各生成形态的用户表列不同，其余必填列按类型补零值
    private async Task<Guid> InsertAsync(Guid? tenantId, string email)
    {
        var id = Guid.CreateVersion7();
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        var defaults = new List<(string Column, string Value)>();
        await using (var columns = new NpgsqlCommand(
            "SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = @schema AND table_name = 'Users' AND is_nullable = 'NO' AND column_default IS NULL AND column_name NOT IN ('Id', 'Username', 'Email')",
            connection))
        {
            columns.Parameters.AddWithValue("schema", DatabaseSchema.Name);
            await using var reader = await columns.ExecuteReaderAsync();
            while (await reader.ReadAsync())
            {
                defaults.Add((reader.GetString(0), reader.GetString(1) switch
                {
                    "boolean" => "false",
                    "integer" or "bigint" => "0",
                    "timestamp with time zone" => "now()",
                    _ => "''"
                }));
            }
        }

        var names = string.Concat(defaults.Select(item => $", \"{item.Column}\""));
        var values = string.Concat(defaults.Select(item => $", {item.Value}"));
        await ExecuteAsync(
            $"INSERT INTO {{0}} (\"Id\", \"TenantId\", \"Username\", \"Email\"{names}) VALUES (@id, @tenant, @username, @email{values})",
            ("id", id), ("tenant", (object?)tenantId ?? DBNull.Value), ("username", id.ToString()), ("email", email));
        return id;
    }

    private async Task<string?> EmailAsync(Guid id)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(
            $"SELECT \"Email\" FROM \"{DatabaseSchema.Name}\".\"Users\" WHERE \"Id\" = @id", connection);
        command.Parameters.AddWithValue("id", id);
        return await command.ExecuteScalarAsync() as string;
    }

    private async Task ExecuteAsync(string sql, params (string Name, object Value)[] parameters)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(
            sql.Replace("{0}", $"\"{DatabaseSchema.Name}\".\"Users\"", StringComparison.Ordinal), connection);
        foreach (var (name, value) in parameters)
            command.Parameters.AddWithValue(name, value);
        await command.ExecuteNonQueryAsync();
    }
}
