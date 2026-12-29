using AiRelay.Domain.Users.Constants;
using Leistd.Authorization.Constants;
using Leistd.Authorization.Definitions;
using Leistd.MultiTenancy.Tenancy;
using Npgsql;

namespace AiRelay.DbMigrator.Runners;

/// <summary>旧身份表保留在 public。只迁移身份与应用定义，会话在新宿主上重新建立。</summary>
internal static class LegacyIdentity
{
    internal static readonly string[] Tables =
        ["Users", "Roles", "UserRoles", "ExternalLoginConnections", "OpenIddictApplications", "OpenIddictScopes"];

    internal static async Task<Guid?> FindAdministratorAsync(NpgsqlConnection db, string username, bool early, CancellationToken ct)
    {
        if (!early)
        {
            await using var marked = new NpgsqlCommand("""
                SELECT "Id" FROM public."Users" WHERE "IsSuperAdmin" AND NOT "IsDeleted" ORDER BY "Id" LIMIT 1
                """, db);
            if (await marked.ExecuteScalarAsync(ct) is Guid existing)
            {
                Console.WriteLine($"Existing super administrator: {existing}.");
                return existing;
            }
        }
        await using var byName = new NpgsqlCommand("""
            SELECT "Id" FROM public."Users" WHERE "Username" = $1 AND NOT "IsDeleted"
            """, db);
        byName.Parameters.AddWithValue(username);
        if (await byName.ExecuteScalarAsync(ct) is not Guid matched)
            return null;
        Console.WriteLine($"Matched configured administrator: {matched}.");
        return matched;
    }

    internal static async Task<bool> CheckAsync(NpgsqlConnection db, CancellationToken ct, TextWriter? report = null)
    {
        await using var check = new NpgsqlCommand("""
            WITH identities AS (
                SELECT "Id", lower(btrim("Email")) AS email, "IsDeleted",
                       count(*) OVER addresses AS emails,
                       count(*) FILTER (WHERE NOT "IsDeleted") OVER addresses AS present,
                       count(*) OVER (PARTITION BY "Username") AS names
                  FROM public."Users" WINDOW addresses AS (PARTITION BY lower(btrim("Email")))
            )
            SELECT 'Duplicate username', "Id" FROM identities WHERE names > 1
            UNION ALL
            SELECT 'Email too long', "Id" FROM identities WHERE length(email) > 256
            UNION ALL
            SELECT 'Duplicate email among active users', "Id" FROM identities
             WHERE email <> '' AND NOT "IsDeleted" AND present > 1
            UNION ALL
            SELECT CASE WHEN "IsDeleted" THEN 'Duplicate email held by deleted user'
                        ELSE 'Email also held by deleted user' END, "Id" FROM identities
             WHERE email <> '' AND emails > 1 AND emails > present
            UNION ALL
            SELECT 'Invalid password format', "Id" FROM public."Users"
             WHERE nullif("PasswordHash", '') IS NOT NULL AND "PasswordHash" !~ '^[A-Za-z0-9+/]{64}$'
            UNION ALL
            SELECT 'Duplicate role', "Id" FROM (
                SELECT "Id", count(*) OVER (PARTITION BY "Name") AS names FROM public."Roles"
            ) r WHERE names > 1
            UNION ALL
            SELECT 'Invalid membership', m."Id" FROM (
                SELECT *, count(*) FILTER (WHERE NOT "IsDeleted") OVER (PARTITION BY "UserId", "RoleId") AS active
                  FROM public."UserRoles"
            ) m LEFT JOIN public."Users" u ON m."UserId" = u."Id"
                LEFT JOIN public."Roles" r ON m."RoleId" = r."Id"
             WHERE u."Id" IS NULL OR r."Id" IS NULL OR (NOT m."IsDeleted" AND active > 1)
            UNION ALL
            SELECT 'Invalid external binding', b."Id" FROM (
                SELECT *, count(*) FILTER (WHERE NOT "IsDeleted") OVER (PARTITION BY lower("Provider"), "ProviderUserId") AS bindings
                  FROM public."ExternalLoginConnections"
            ) b LEFT JOIN public."Users" u ON b."UserId" = u."Id"
             WHERE u."Id" IS NULL OR (NOT b."IsDeleted" AND bindings > 1)
            UNION ALL
            SELECT 'Missing administrator role', NULL::uuid
             WHERE NOT EXISTS (SELECT 1 FROM public."Roles" WHERE "Name" = $1 AND NOT "IsDeleted")
            """, db);
        check.Parameters.AddWithValue(AdminConstant.RoleName);
        await using var reader = await check.ExecuteReaderAsync(ct);
        var valid = true;
        while (await reader.ReadAsync(ct))
        {
            valid = false;
            (report ?? Console.Error).WriteLine($"{reader.GetString(0)} {reader.GetValue(1)}");
        }
        return valid;
    }

    internal static async Task CopyAsync(NpgsqlConnection db, Guid administrator, IPermissionDefinitionManager permissions, CancellationToken ct)
    {
        await using var copy = new NpgsqlCommand("""
            INSERT INTO airelay."Users" (
              "Id", "Username", "Email", "EmailConfirmed", "PasswordHash", "PhoneNumber", "Avatar", "DisplayName",
              "IsActive", "IsSuperAdmin", "SecurityStamp", "LastLogin_Ip", "LastLogin_Time", "Lockout_AccessFailedCount",
              "Lockout_End", "Lockout_IsLocked", "CreatorId", "CreationTime", "LastModifierId", "LastModificationTime",
              "IsDeleted", "DeleterId", "DeletionTime")
            SELECT "Id", "Username", lower(btrim("Email")), "EmailConfirmed", "PasswordHash", "PhoneNumber", "Avatar", "Nickname",
              "IsActive", "IsSuperAdmin", replace(gen_random_uuid()::text, '-', ''), "LastLoginIp", "LastLoginTime", "AccessFailedCount",
              "LockoutEnd", "IsLocked", "CreatorId", "CreationTime", "LastModifierId", "LastModificationTime",
              "IsDeleted", "DeleterId", "DeletionTime"
            FROM public."Users";

            INSERT INTO airelay."Roles" (
              "Id", "Name", "DisplayName", "Description", "IsStatic", "IsDefault", "Sort", "CreatorId", "CreationTime",
              "LastModifierId", "LastModificationTime", "IsDeleted", "DeleterId", "DeletionTime")
            SELECT "Id", "Name", "DisplayName", "Description", "IsStatic", "IsDefault", "Sort", "CreatorId", "CreationTime",
              "LastModifierId", "LastModificationTime", "IsDeleted", "DeleterId", "DeletionTime"
            FROM public."Roles";

            INSERT INTO airelay."UserRoles" (
              "Id", "UserId", "RoleId", "CreatorId", "CreationTime", "LastModifierId", "LastModificationTime",
              "IsDeleted", "DeleterId", "DeletionTime")
            SELECT "Id", "UserId", "RoleId", "CreatorId", "CreationTime", "LastModifierId", "LastModificationTime",
              "IsDeleted", "DeleterId", "DeletionTime"
            FROM public."UserRoles";

            INSERT INTO airelay."ExternalLoginConnections" (
              "Id", "UserId", "Provider", "ProviderUserId", "Profile_AccountLabel", "Profile_AvatarUrl", "Profile_Email",
              "Profile_SyncedAt", "CreatorId", "CreationTime", "LastModifierId", "LastModificationTime",
              "IsDeleted", "DeleterId", "DeletionTime")
            SELECT "Id", "UserId", lower("Provider"), "ProviderUserId", "ProviderUsername", "ProviderAvatarUrl", "ProviderEmail",
              coalesce("LastSyncTime", "CreationTime"), "CreatorId", "CreationTime", "LastModifierId", "LastModificationTime",
              "IsDeleted", "DeleterId", "DeletionTime"
            FROM public."ExternalLoginConnections";

            INSERT INTO airelay."OpenIddictApplications" (
              "Id", "ApplicationType", "ClientId", "ClientSecret", "ClientType", "ConcurrencyToken", "ConsentType", "DisplayName",
              "DisplayNames", "JsonWebKeySet", "Permissions", "PostLogoutRedirectUris", "Properties", "RedirectUris", "Requirements", "Settings")
            SELECT "Id", "ApplicationType", "ClientId", "ClientSecret", "ClientType", "ConcurrencyToken", "ConsentType", "DisplayName",
              "DisplayNames", "JsonWebKeySet", "Permissions", "PostLogoutRedirectUris", "Properties", "RedirectUris", "Requirements", "Settings"
            FROM public."OpenIddictApplications";

            INSERT INTO airelay."OpenIddictScopes" (
              "Id", "ConcurrencyToken", "Description", "Descriptions", "DisplayName", "DisplayNames", "Name", "Properties", "Resources")
            SELECT "Id", "ConcurrencyToken", "Description", "Descriptions", "DisplayName", "DisplayNames", "Name", "Properties", "Resources"
            FROM public."OpenIddictScopes";
            """, db);
        await copy.ExecuteNonQueryAsync(ct);
        Console.WriteLine("Upgrade phase administrator.");
        await using var promote = new NpgsqlCommand("""
            UPDATE airelay."Users" SET "IsSuperAdmin" = true WHERE "Id" = $1 AND NOT "IsSuperAdmin"
            """, db);
        promote.Parameters.AddWithValue(administrator);
        await promote.ExecuteNonQueryAsync(ct);

        // 保留原 Admin 成员，漏分配角色的超级管理员补齐。其余角色无平台授权。
        Console.WriteLine("Upgrade phase permission grants.");
        var names = permissions.GetAll().Select(p => p.Name)
            .Where(name => permissions.IsAvailableOn(name, MultiTenancySides.Host)).ToArray();
        await using var grant = new NpgsqlCommand("""
            WITH target_role AS (
                SELECT "Id" FROM airelay."Roles" WHERE "Name" = $1 AND NOT "IsDeleted"
            ), members AS (
                INSERT INTO airelay."UserRoles" ("Id", "UserId", "RoleId", "CreationTime", "IsDeleted")
                SELECT gen_random_uuid(), u."Id", r."Id", now(), false
                FROM airelay."Users" u CROSS JOIN target_role r
                WHERE u."IsSuperAdmin" AND NOT u."IsDeleted"
                  AND NOT EXISTS (SELECT 1 FROM airelay."UserRoles" m WHERE NOT m."IsDeleted"
                    AND m."UserId" = u."Id" AND m."RoleId" = r."Id")
            ), grant_version AS (
                INSERT INTO airelay."AuthorizationVersionRecord" ("Id", "ProviderName", "ProviderKey", "Version", "LastModificationTime")
                SELECT gen_random_uuid(), $2, "Id"::text, 1, now() FROM target_role
            )
            INSERT INTO airelay."PermissionGrantRecords" ("Id", "PermissionName", "ProviderName", "ProviderKey", "CreationTime")
            SELECT gen_random_uuid(), permission, $2, r."Id"::text, now()
            FROM target_role r CROSS JOIN unnest($3::text[]) AS permission
            """, db);
        grant.Parameters.AddWithValue(AdminConstant.RoleName);
        grant.Parameters.AddWithValue(PermissionGrantProviderNames.Role);
        grant.Parameters.AddWithValue(names);
        if (names.Length == 0 || await grant.ExecuteNonQueryAsync(ct) != names.Length)
            throw new InvalidOperationException("Could not initialize administrator permissions.");
    }
}
