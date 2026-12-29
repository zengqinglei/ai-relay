using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace AiRelay.Infrastructure.Persistence.Migrations.Identity
{
    /// <inheritdoc />
    public partial class InitialIdentity : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.EnsureSchema(
                name: "airelay");

            migrationBuilder.CreateTable(
                name: "AuthorizationVersionRecord",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    ProviderName = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                    ProviderKey = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    Version = table.Column<long>(type: "bigint", nullable: false),
                    LastModificationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    LastModifierId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_AuthorizationVersionRecord", x => x.Id);
                });


            migrationBuilder.CreateTable(
                name: "OperationRecordArchives",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    ActorTenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    Action = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: false),
                    TargetId = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                    AuthorizationBasis = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                    Outcome = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                    CreationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    ArchivedTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    ActorId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    ActorName = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    ImpersonatorId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    ImpersonatorName = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    CorrelationId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    TargetName = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    Visibility = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false, defaultValue: "Host"),
                    FailureCode = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    FailureData = table.Column<string>(type: "text", nullable: true),
                    FailureDetail = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_OperationRecordArchives", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "OperationRecords",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    ActorTenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    Action = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: false),
                    TargetId = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                    AuthorizationBasis = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                    Outcome = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                    CreationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    ActorId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    ActorName = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    ImpersonatorId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    ImpersonatorName = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    CorrelationId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    TargetName = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    Visibility = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false, defaultValue: "Host"),
                    FailureCode = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: true),
                    FailureData = table.Column<string>(type: "text", nullable: true),
                    FailureDetail = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_OperationRecords", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "PermissionGrantRecords",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    PermissionName = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                    ProviderName = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                    ProviderKey = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    CreationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    CreatorId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PermissionGrantRecords", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "RecurringJobStates",
                schema: "airelay",
                columns: table => new
                {
                    Name = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    LastCompletedSlot = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_RecurringJobStates", x => x.Name);
                });

            migrationBuilder.CreateTable(
                name: "Roles",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    Name = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    DisplayName = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    Description = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: true),
                    IsStatic = table.Column<bool>(type: "boolean", nullable: false),
                    IsDefault = table.Column<bool>(type: "boolean", nullable: false),
                    Sort = table.Column<int>(type: "integer", nullable: false),
                    CreatorId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    CreationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    LastModifierId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    LastModificationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    IsDeleted = table.Column<bool>(type: "boolean", nullable: false),
                    DeleterId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    DeletionTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Roles", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "SettingRecord",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    UserId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    ScopeKey = table.Column<string>(type: "character varying(192)", maxLength: 192, nullable: false),
                    Name = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                    Value = table.Column<string>(type: "character varying(2000)", maxLength: 2000, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SettingRecord", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "Users",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    Username = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    Email = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                    EmailConfirmed = table.Column<bool>(type: "boolean", nullable: false),
                    PasswordHash = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: true),
                    PhoneNumber = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: true),
                    Avatar = table.Column<string>(type: "text", nullable: true),
                    DisplayName = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    IsActive = table.Column<bool>(type: "boolean", nullable: false),
                    IsSuperAdmin = table.Column<bool>(type: "boolean", nullable: false),
                    SecurityStamp = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                    LastLogin_Ip = table.Column<string>(type: "character varying(45)", maxLength: 45, nullable: true),
                    LastLogin_Time = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    Lockout_AccessFailedCount = table.Column<int>(type: "integer", nullable: false),
                    Lockout_End = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    Lockout_IsLocked = table.Column<bool>(type: "boolean", nullable: false),
                    TwoFactor_LastUsedStep = table.Column<long>(type: "bigint", nullable: true),
                    TwoFactor_RecoveryCodes = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true),
                    TwoFactor_Secret = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: true),
                    CreatorId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    CreationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    LastModifierId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    LastModificationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    IsDeleted = table.Column<bool>(type: "boolean", nullable: false),
                    DeleterId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    DeletionTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_Users", x => x.Id);
                    table.CheckConstraint("CK_User_SuperAdminIsHostOnly", "NOT (\"IsSuperAdmin\" AND \"TenantId\" IS NOT NULL)");
                });

            migrationBuilder.CreateTable(
                name: "ExternalLoginConnections",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Provider = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: false),
                    ProviderUserId = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                    Profile_AccountLabel = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: true),
                    Profile_AvatarUrl = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true),
                    Profile_Email = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: true),
                    Profile_SyncedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    CreatorId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    CreationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    LastModifierId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    LastModificationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    IsDeleted = table.Column<bool>(type: "boolean", nullable: false),
                    DeleterId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    DeletionTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ExternalLoginConnections", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ExternalLoginConnections_Users_UserId",
                        column: x => x.UserId,
                        principalSchema: "airelay",
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "UserRoles",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    RoleId = table.Column<Guid>(type: "uuid", nullable: false),
                    CreatorId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    CreationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    LastModifierId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    LastModificationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    IsDeleted = table.Column<bool>(type: "boolean", nullable: false),
                    DeleterId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    DeletionTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_UserRoles", x => x.Id);
                    table.ForeignKey(
                        name: "FK_UserRoles_Roles_RoleId",
                        column: x => x.RoleId,
                        principalSchema: "airelay",
                        principalTable: "Roles",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_UserRoles_Users_UserId",
                        column: x => x.UserId,
                        principalSchema: "airelay",
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "UserSessions",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: true),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    LastSeenTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    IpAddress = table.Column<string>(type: "character varying(45)", maxLength: 45, nullable: true),
                    UserAgent = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: true),
                    ImpersonatorName = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    CreatorId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    CreationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_UserSessions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_UserSessions_Users_UserId",
                        column: x => x.UserId,
                        principalSchema: "airelay",
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_AuthorizationVersionRecord_ProviderName_ProviderKey",
                schema: "airelay",
                table: "AuthorizationVersionRecord",
                columns: new[] { "ProviderName", "ProviderKey" },
                unique: true,
                filter: "\"TenantId\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_AuthorizationVersionRecord_TenantId_ProviderName_ProviderKey",
                schema: "airelay",
                table: "AuthorizationVersionRecord",
                columns: new[] { "TenantId", "ProviderName", "ProviderKey" },
                unique: true,
                filter: "\"TenantId\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_ExternalLoginConnections_Provider_ProviderUserId",
                schema: "airelay",
                table: "ExternalLoginConnections",
                columns: new[] { "Provider", "ProviderUserId" },
                unique: true,
                filter: "\"TenantId\" IS NULL AND NOT \"IsDeleted\"");

            migrationBuilder.CreateIndex(
                name: "IX_ExternalLoginConnections_TenantId_Provider_ProviderUserId",
                schema: "airelay",
                table: "ExternalLoginConnections",
                columns: new[] { "TenantId", "Provider", "ProviderUserId" },
                unique: true,
                filter: "\"TenantId\" IS NOT NULL AND NOT \"IsDeleted\"");

            migrationBuilder.CreateIndex(
                name: "IX_ExternalLoginConnections_UserId",
                schema: "airelay",
                table: "ExternalLoginConnections",
                column: "UserId");




            migrationBuilder.CreateIndex(
                name: "IX_OperationRecordArchives_TenantId_CreationTime",
                schema: "airelay",
                table: "OperationRecordArchives",
                columns: new[] { "TenantId", "CreationTime" },
                descending: new[] { false, true });

            migrationBuilder.CreateIndex(
                name: "IX_OperationRecords_CreationTime",
                schema: "airelay",
                table: "OperationRecords",
                column: "CreationTime");

            migrationBuilder.CreateIndex(
                name: "IX_OperationRecords_TenantId_CreationTime",
                schema: "airelay",
                table: "OperationRecords",
                columns: new[] { "TenantId", "CreationTime" },
                descending: new[] { false, true });

            migrationBuilder.CreateIndex(
                name: "IX_OperationRecords_TenantId_Visibility_CreationTime",
                schema: "airelay",
                table: "OperationRecords",
                columns: new[] { "TenantId", "Visibility", "CreationTime" },
                descending: new[] { false, false, true });

            migrationBuilder.CreateIndex(
                name: "IX_PermissionGrantRecords_PermissionName_ProviderName_Provider~",
                schema: "airelay",
                table: "PermissionGrantRecords",
                columns: new[] { "PermissionName", "ProviderName", "ProviderKey" },
                unique: true,
                filter: "\"TenantId\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_PermissionGrantRecords_TenantId_PermissionName_ProviderName~",
                schema: "airelay",
                table: "PermissionGrantRecords",
                columns: new[] { "TenantId", "PermissionName", "ProviderName", "ProviderKey" },
                unique: true,
                filter: "\"TenantId\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_PermissionGrantRecords_TenantId_ProviderName_ProviderKey",
                schema: "airelay",
                table: "PermissionGrantRecords",
                columns: new[] { "TenantId", "ProviderName", "ProviderKey" });

            migrationBuilder.CreateIndex(
                name: "IX_Roles_Name",
                schema: "airelay",
                table: "Roles",
                column: "Name",
                unique: true,
                filter: "\"TenantId\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_Roles_TenantId_Name",
                schema: "airelay",
                table: "Roles",
                columns: new[] { "TenantId", "Name" },
                unique: true,
                filter: "\"TenantId\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_SettingRecord_ScopeKey_Name",
                schema: "airelay",
                table: "SettingRecord",
                columns: new[] { "ScopeKey", "Name" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_UserRoles_RoleId",
                schema: "airelay",
                table: "UserRoles",
                column: "RoleId");

            migrationBuilder.CreateIndex(
                name: "IX_UserRoles_UserId_RoleId",
                schema: "airelay",
                table: "UserRoles",
                columns: new[] { "UserId", "RoleId" },
                unique: true,
                filter: "NOT \"IsDeleted\"");

            migrationBuilder.CreateIndex(
                name: "IX_Users_Email",
                schema: "airelay",
                table: "Users",
                column: "Email",
                unique: true,
                filter: "\"TenantId\" IS NULL AND \"Email\" <> ''");

            migrationBuilder.CreateIndex(
                name: "IX_Users_TenantId_Email",
                schema: "airelay",
                table: "Users",
                columns: new[] { "TenantId", "Email" },
                unique: true,
                filter: "\"TenantId\" IS NOT NULL AND \"Email\" <> ''");

            migrationBuilder.CreateIndex(
                name: "IX_Users_TenantId_Username",
                schema: "airelay",
                table: "Users",
                columns: new[] { "TenantId", "Username" },
                unique: true,
                filter: "\"TenantId\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_Users_Username",
                schema: "airelay",
                table: "Users",
                column: "Username",
                unique: true,
                filter: "\"TenantId\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_UserSessions_UserId",
                schema: "airelay",
                table: "UserSessions",
                column: "UserId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "AuthorizationVersionRecord",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "ExternalLoginConnections",
                schema: "airelay");


            migrationBuilder.DropTable(
                name: "OperationRecordArchives",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "OperationRecords",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "PermissionGrantRecords",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "RecurringJobStates",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "SettingRecord",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "UserRoles",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "UserSessions",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "Roles",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "Users",
                schema: "airelay");
        }
    }
}
