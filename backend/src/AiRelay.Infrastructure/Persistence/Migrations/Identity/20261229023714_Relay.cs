using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace AiRelay.Infrastructure.Persistence.Migrations.Identity
{
    /// <inheritdoc />
    public partial class Relay : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "AccountFingerprints",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    AccountTokenId = table.Column<Guid>(type: "uuid", nullable: false),
                    ClientId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    UserAgent = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: false),
                    StainlessLang = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: true),
                    StainlessPackageVersion = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: true),
                    StainlessOS = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: true),
                    StainlessArch = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: true),
                    StainlessRuntime = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: true),
                    StainlessRuntimeVersion = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: true),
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
                    table.PrimaryKey("PK_AccountFingerprints", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "AccountTokens",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Provider = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    AuthMethod = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    Name = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                    AccessToken = table.Column<string>(type: "character varying(4096)", maxLength: 4096, nullable: true),
                    RefreshToken = table.Column<string>(type: "character varying(2048)", maxLength: 2048, nullable: true),
                    ExpiresAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    BaseUrl = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: true),
                    Description = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true),
                    IsActive = table.Column<bool>(type: "boolean", nullable: false),
                    Status = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    RateLimitDurationSeconds = table.Column<int>(type: "integer", nullable: true),
                    StatusDescription = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: true),
                    LastStatusUpdateTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    LockedUntil = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    MaxConcurrency = table.Column<int>(type: "integer", nullable: false),
                    Priority = table.Column<int>(type: "integer", nullable: false, defaultValue: 1),
                    Weight = table.Column<int>(type: "integer", nullable: false, defaultValue: 50),
                    ExtraProperties = table.Column<string>(type: "character varying(4096)", maxLength: 4096, nullable: false),
                    ModelWhites = table.Column<string>(type: "character varying(4096)", maxLength: 4096, nullable: true),
                    ModelMapping = table.Column<string>(type: "character varying(4096)", maxLength: 4096, nullable: true),
                    RateLimitScope = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    LimitedModels = table.Column<string>(type: "character varying(4096)", maxLength: 4096, nullable: true),
                    AllowOfficialClientMimic = table.Column<bool>(type: "boolean", nullable: false),
                    IsCheckStreamHealth = table.Column<bool>(type: "boolean", nullable: false),
                    UsageToday = table.Column<long>(type: "bigint", nullable: false),
                    UsageTotal = table.Column<long>(type: "bigint", nullable: false),
                    CostToday = table.Column<decimal>(type: "numeric(18,8)", precision: 18, scale: 8, nullable: false),
                    CostTotal = table.Column<decimal>(type: "numeric(18,8)", precision: 18, scale: 8, nullable: false),
                    TokensToday = table.Column<long>(type: "bigint", nullable: false),
                    TokensTotal = table.Column<long>(type: "bigint", nullable: false),
                    SuccessToday = table.Column<long>(type: "bigint", nullable: false),
                    SuccessTotal = table.Column<long>(type: "bigint", nullable: false),
                    StatsDate = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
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
                    table.PrimaryKey("PK_AccountTokens", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "ApiKeys",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Name = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                    Description = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true),
                    EncryptedSecret = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: false),
                    SecretHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    IsActive = table.Column<bool>(type: "boolean", nullable: false),
                    ExpiresAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    LastUsedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    UsageToday = table.Column<long>(type: "bigint", nullable: false),
                    UsageTotal = table.Column<long>(type: "bigint", nullable: false),
                    CostToday = table.Column<decimal>(type: "numeric(18,8)", precision: 18, scale: 8, nullable: false),
                    CostTotal = table.Column<decimal>(type: "numeric(18,8)", precision: 18, scale: 8, nullable: false),
                    TokensToday = table.Column<long>(type: "bigint", nullable: false),
                    TokensTotal = table.Column<long>(type: "bigint", nullable: false),
                    SuccessToday = table.Column<long>(type: "bigint", nullable: false),
                    SuccessTotal = table.Column<long>(type: "bigint", nullable: false),
                    StatsDate = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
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
                    table.PrimaryKey("PK_ApiKeys", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "ChatSessions",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Title = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    ProviderGroupId = table.Column<Guid>(type: "uuid", nullable: true),
                    ModelId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    AccountId = table.Column<Guid>(type: "uuid", nullable: true),
                    LastMessageTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    LastMessagePreview = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: true),
                    MessageCount = table.Column<int>(type: "integer", nullable: false),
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
                    table.PrimaryKey("PK_ChatSessions", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "ProviderGroups",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Name = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                    Description = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true),
                    IsDefault = table.Column<bool>(type: "boolean", nullable: false, defaultValue: false),
                    EnableStickySession = table.Column<bool>(type: "boolean", nullable: false),
                    StickySessionExpirationHours = table.Column<int>(type: "integer", nullable: false),
                    RateMultiplier = table.Column<decimal>(type: "numeric(10,4)", precision: 10, scale: 4, nullable: false),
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
                    table.PrimaryKey("PK_ProviderGroups", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "UsageRecords",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Source = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    SessionId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    CorrelationId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    ApiKeyId = table.Column<Guid>(type: "uuid", nullable: true),
                    ApiKeyName = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: true),
                    IsStreaming = table.Column<bool>(type: "boolean", nullable: false),
                    DownRequestMethod = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    DownRequestUrl = table.Column<string>(type: "character varying(2048)", maxLength: 2048, nullable: false),
                    DownModelId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    DownClientIp = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    DownUserAgent = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true),
                    Status = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    StatusDescription = table.Column<string>(type: "character varying(2048)", maxLength: 2048, nullable: true),
                    DurationMs = table.Column<long>(type: "bigint", nullable: true),
                    InputTokens = table.Column<int>(type: "integer", nullable: true),
                    OutputTokens = table.Column<int>(type: "integer", nullable: true),
                    CacheReadTokens = table.Column<int>(type: "integer", nullable: true),
                    CacheCreationTokens = table.Column<int>(type: "integer", nullable: true),
                    BaseCost = table.Column<decimal>(type: "numeric(18,8)", precision: 18, scale: 8, nullable: true),
                    FinalCost = table.Column<decimal>(type: "numeric(18,8)", precision: 18, scale: 8, nullable: true),
                    AttemptCount = table.Column<int>(type: "integer", nullable: false),
                    DownStatusCode = table.Column<int>(type: "integer", nullable: true),
                    CreatorId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    CreationTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_UsageRecords", x => x.Id);
                    table.ForeignKey(
                        name: "FK_UsageRecords_ApiKeys_ApiKeyId",
                        column: x => x.ApiKeyId,
                        principalSchema: "airelay",
                        principalTable: "ApiKeys",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "ChatMessages",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    SessionId = table.Column<Guid>(type: "uuid", nullable: false),
                    Role = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    Content = table.Column<string>(type: "text", nullable: false),
                    ReasoningContent = table.Column<string>(type: "text", nullable: true),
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
                    table.PrimaryKey("PK_ChatMessages", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ChatMessages_ChatSessions_SessionId",
                        column: x => x.SessionId,
                        principalSchema: "airelay",
                        principalTable: "ChatSessions",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "ApiKeyProviderGroupBindings",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ApiKeyId = table.Column<Guid>(type: "uuid", nullable: false),
                    Priority = table.Column<int>(type: "integer", nullable: false),
                    ProviderGroupId = table.Column<Guid>(type: "uuid", nullable: false),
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
                    table.PrimaryKey("PK_ApiKeyProviderGroupBindings", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ApiKeyProviderGroupBindings_ApiKeys_ApiKeyId",
                        column: x => x.ApiKeyId,
                        principalSchema: "airelay",
                        principalTable: "ApiKeys",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ApiKeyProviderGroupBindings_ProviderGroups_ProviderGroupId",
                        column: x => x.ProviderGroupId,
                        principalSchema: "airelay",
                        principalTable: "ProviderGroups",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "ProviderGroupAccountRelations",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ProviderGroupId = table.Column<Guid>(type: "uuid", nullable: false),
                    AccountTokenId = table.Column<Guid>(type: "uuid", nullable: false),
                    IsActive = table.Column<bool>(type: "boolean", nullable: false),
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
                    table.PrimaryKey("PK_ProviderGroupAccountRelations", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ProviderGroupAccountRelations_AccountTokens_AccountTokenId",
                        column: x => x.AccountTokenId,
                        principalSchema: "airelay",
                        principalTable: "AccountTokens",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ProviderGroupAccountRelations_ProviderGroups_ProviderGroupId",
                        column: x => x.ProviderGroupId,
                        principalSchema: "airelay",
                        principalTable: "ProviderGroups",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "ProviderGroupAssignedUsers",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ProviderGroupId = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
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
                    table.PrimaryKey("PK_ProviderGroupAssignedUsers", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ProviderGroupAssignedUsers_ProviderGroups_ProviderGroupId",
                        column: x => x.ProviderGroupId,
                        principalSchema: "airelay",
                        principalTable: "ProviderGroups",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "UsageRecordAttempts",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    UsageRecordId = table.Column<Guid>(type: "uuid", nullable: false),
                    AttemptNumber = table.Column<int>(type: "integer", nullable: false),
                    AccountTokenId = table.Column<Guid>(type: "uuid", nullable: false),
                    AccountTokenName = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: false),
                    ProviderGroupId = table.Column<Guid>(type: "uuid", nullable: true),
                    ProviderGroupName = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: true),
                    GroupRateMultiplier = table.Column<decimal>(type: "numeric(10,4)", precision: 10, scale: 4, nullable: true),
                    UpModelId = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    UpUserAgent = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true),
                    UpRequestUrl = table.Column<string>(type: "character varying(2048)", maxLength: 2048, nullable: true),
                    UpStatusCode = table.Column<int>(type: "integer", nullable: true),
                    DurationMs = table.Column<long>(type: "bigint", nullable: false),
                    Status = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    Provider = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    AuthMethod = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    StatusDescription = table.Column<string>(type: "character varying(2048)", maxLength: 2048, nullable: true),
                    StartTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    EndTime = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_UsageRecordAttempts", x => x.Id);
                    table.ForeignKey(
                        name: "FK_UsageRecordAttempts_UsageRecords_UsageRecordId",
                        column: x => x.UsageRecordId,
                        principalSchema: "airelay",
                        principalTable: "UsageRecords",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "UsageRecordDetails",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    UsageRecordId = table.Column<Guid>(type: "uuid", nullable: false),
                    DownRequestHeaders = table.Column<string>(type: "text", nullable: true),
                    DownRequestBody = table.Column<string>(type: "text", nullable: true),
                    DownResponseBody = table.Column<string>(type: "text", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_UsageRecordDetails", x => x.Id);
                    table.ForeignKey(
                        name: "FK_UsageRecordDetails_UsageRecords_UsageRecordId",
                        column: x => x.UsageRecordId,
                        principalSchema: "airelay",
                        principalTable: "UsageRecords",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "ChatAttachments",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    MessageId = table.Column<Guid>(type: "uuid", nullable: false),
                    MimeType = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    Data = table.Column<string>(type: "text", nullable: true),
                    Url = table.Column<string>(type: "character varying(2048)", maxLength: 2048, nullable: true),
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
                    table.PrimaryKey("PK_ChatAttachments", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ChatAttachments_ChatMessages_MessageId",
                        column: x => x.MessageId,
                        principalSchema: "airelay",
                        principalTable: "ChatMessages",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "UsageRecordAttemptDetails",
                schema: "airelay",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    UsageRecordAttemptId = table.Column<Guid>(type: "uuid", nullable: false),
                    UpRequestHeaders = table.Column<string>(type: "text", nullable: true),
                    UpRequestBody = table.Column<string>(type: "text", nullable: true),
                    UpResponseBody = table.Column<string>(type: "text", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_UsageRecordAttemptDetails", x => x.Id);
                    table.ForeignKey(
                        name: "FK_UsageRecordAttemptDetails_UsageRecordAttempts_UsageRecordAt~",
                        column: x => x.UsageRecordAttemptId,
                        principalSchema: "airelay",
                        principalTable: "UsageRecordAttempts",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_AccountFingerprints_AccountTokenId",
                schema: "airelay",
                table: "AccountFingerprints",
                column: "AccountTokenId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_AccountTokens_Provider_IsActive_Status",
                schema: "airelay",
                table: "AccountTokens",
                columns: new[] { "Provider", "IsActive", "Status" });

            migrationBuilder.CreateIndex(
                name: "IX_ApiKeyProviderGroupBindings_ApiKeyId_ProviderGroupId_Deleti~",
                schema: "airelay",
                table: "ApiKeyProviderGroupBindings",
                columns: new[] { "ApiKeyId", "ProviderGroupId", "DeletionTime" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ApiKeyProviderGroupBindings_ProviderGroupId",
                schema: "airelay",
                table: "ApiKeyProviderGroupBindings",
                column: "ProviderGroupId");

            migrationBuilder.CreateIndex(
                name: "IX_ApiKeys_SecretHash",
                schema: "airelay",
                table: "ApiKeys",
                column: "SecretHash",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ApiKeys_UserId_CreationTime",
                schema: "airelay",
                table: "ApiKeys",
                columns: new[] { "UserId", "CreationTime" });

            migrationBuilder.CreateIndex(
                name: "IX_ApiKeys_UserId_Name",
                schema: "airelay",
                table: "ApiKeys",
                columns: new[] { "UserId", "Name" });

            migrationBuilder.CreateIndex(
                name: "IX_ChatAttachments_MessageId",
                schema: "airelay",
                table: "ChatAttachments",
                column: "MessageId");

            migrationBuilder.CreateIndex(
                name: "IX_ChatMessages_SessionId_CreationTime",
                schema: "airelay",
                table: "ChatMessages",
                columns: new[] { "SessionId", "CreationTime" });

            migrationBuilder.CreateIndex(
                name: "IX_ChatSessions_UserId_CreationTime",
                schema: "airelay",
                table: "ChatSessions",
                columns: new[] { "UserId", "CreationTime" });

            migrationBuilder.CreateIndex(
                name: "IX_ChatSessions_UserId_LastMessageTime",
                schema: "airelay",
                table: "ChatSessions",
                columns: new[] { "UserId", "LastMessageTime" });

            migrationBuilder.CreateIndex(
                name: "IX_ProviderGroupAccountRelations_AccountTokenId",
                schema: "airelay",
                table: "ProviderGroupAccountRelations",
                column: "AccountTokenId");

            migrationBuilder.CreateIndex(
                name: "IX_ProviderGroupAccountRelations_ProviderGroupId_AccountTokenI~",
                schema: "airelay",
                table: "ProviderGroupAccountRelations",
                columns: new[] { "ProviderGroupId", "AccountTokenId", "DeletionTime" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ProviderGroupAssignedUsers_ProviderGroupId_UserId",
                schema: "airelay",
                table: "ProviderGroupAssignedUsers",
                columns: new[] { "ProviderGroupId", "UserId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ProviderGroups_Name_DeletionTime",
                schema: "airelay",
                table: "ProviderGroups",
                columns: new[] { "Name", "DeletionTime" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecordAttemptDetails_UsageRecordAttemptId",
                schema: "airelay",
                table: "UsageRecordAttemptDetails",
                column: "UsageRecordAttemptId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecordAttempts_AccountTokenId_Status",
                schema: "airelay",
                table: "UsageRecordAttempts",
                columns: new[] { "AccountTokenId", "Status" });

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecordAttempts_ProviderGroupId_UsageRecordId",
                schema: "airelay",
                table: "UsageRecordAttempts",
                columns: new[] { "ProviderGroupId", "UsageRecordId" });

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecordAttempts_UsageRecordId_AttemptNumber",
                schema: "airelay",
                table: "UsageRecordAttempts",
                columns: new[] { "UsageRecordId", "AttemptNumber" });

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecordDetails_UsageRecordId",
                schema: "airelay",
                table: "UsageRecordDetails",
                column: "UsageRecordId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecords_ApiKeyId_CreationTime",
                schema: "airelay",
                table: "UsageRecords",
                columns: new[] { "ApiKeyId", "CreationTime" });

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecords_ApiKeyId_Status_CreationTime",
                schema: "airelay",
                table: "UsageRecords",
                columns: new[] { "ApiKeyId", "Status", "CreationTime" });

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecords_SessionId_CreationTime",
                schema: "airelay",
                table: "UsageRecords",
                columns: new[] { "SessionId", "CreationTime" });

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecords_UserId_CreationTime",
                schema: "airelay",
                table: "UsageRecords",
                columns: new[] { "UserId", "CreationTime" });

            migrationBuilder.CreateIndex(
                name: "IX_UsageRecords_UserId_Source_CreationTime",
                schema: "airelay",
                table: "UsageRecords",
                columns: new[] { "UserId", "Source", "CreationTime" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "AccountFingerprints",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "ApiKeyProviderGroupBindings",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "ChatAttachments",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "ProviderGroupAccountRelations",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "ProviderGroupAssignedUsers",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "UsageRecordAttemptDetails",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "UsageRecordDetails",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "ChatMessages",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "AccountTokens",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "ProviderGroups",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "UsageRecordAttempts",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "ChatSessions",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "UsageRecords",
                schema: "airelay");

            migrationBuilder.DropTable(
                name: "ApiKeys",
                schema: "airelay");
        }
    }
}
