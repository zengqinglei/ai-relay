using AiRelay.Domain.ApiKeys.Entities;
using AiRelay.Domain.ProviderAccounts.Entities;
using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.UsageRecords.Entities;
using AiRelay.Domain.ChatSessions.Entities;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Auth.Entities;
using Leistd.Authorization.EntityFrameworkCore;
using Leistd.OperationRecords.EntityFrameworkCore;
using Leistd.OperationRecords.EntityFrameworkCore.Entities;
using Leistd.Settings.EntityFrameworkCore;
using Leistd.Ddd.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.Extensions.DependencyInjection;
using AiRelay.Domain.Shared.Security.Aes.Options;
using Microsoft.Extensions.Options;
using AiRelay.Infrastructure.Persistence.EntityConfigurations;
using Leistd.BackgroundJobs.EntityFrameworkCore;
using Leistd.BackgroundJobs.EntityFrameworkCore.Entities;
using Leistd.Authorization.EntityFrameworkCore.Entities;


namespace AiRelay.Infrastructure.Persistence;

public class AiRelayDbContext(
    DbContextOptions<AiRelayDbContext> options,
    IServiceProvider? serviceProvider) : BaseDbContext(options, serviceProvider)
{
    internal EncryptionOptions? Encryption { get; } = serviceProvider?.GetService<IOptions<EncryptionOptions>>()?.Value;

    protected override void OnConfiguring(DbContextOptionsBuilder optionsBuilder)
    {
        base.OnConfiguring(optionsBuilder);
        optionsBuilder.ReplaceService<IModelCacheKeyFactory, AccountModelCacheKeyFactory>();
    }

    public DbSet<AccountToken> AccountTokens => Set<AccountToken>();
    public DbSet<AccountFingerprint> AccountFingerprints => Set<AccountFingerprint>();
    public DbSet<UsageRecord> UsageRecords => Set<UsageRecord>();
    public DbSet<UsageRecordDetail> UsageRecordDetails => Set<UsageRecordDetail>();
    public DbSet<UsageRecordAttempt> UsageRecordAttempts => Set<UsageRecordAttempt>();
    public DbSet<UsageRecordAttemptDetail> UsageRecordAttemptDetails => Set<UsageRecordAttemptDetail>();
    public DbSet<ApiKey> ApiKeys => Set<ApiKey>();
    public DbSet<ChatSession> ChatSessions => Set<ChatSession>();
    public DbSet<ChatMessage> ChatMessages => Set<ChatMessage>();
    public DbSet<ChatAttachment> ChatAttachments => Set<ChatAttachment>();
    public DbSet<ProviderGroup> ProviderGroups => Set<ProviderGroup>();
    public DbSet<ProviderGroupAssignedUser> ProviderGroupAssignedUsers => Set<ProviderGroupAssignedUser>();
    public DbSet<ProviderGroupAccountRelation> ProviderGroupAccountRelations => Set<ProviderGroupAccountRelation>();
    public DbSet<ApiKeyProviderGroupBinding> ApiKeyProviderGroupBindings => Set<ApiKeyProviderGroupBinding>();

    // Users（始终存在）
    public DbSet<User> Users { get; set; } = null!;
    // Identity 角色模型
    public DbSet<Role> Roles { get; set; } = null!;
    // 角色成员关系是 User 聚合的子实体：声明 DbSet 只为表名走命名约定，它不是聚合根，不会得到仓储
    public DbSet<UserRole> UserRoles { get; set; } = null!;
    public DbSet<UserSession> UserSessions { get; set; } = null!;
    public DbSet<UserPasskey> UserPasskeys { get; set; } = null!;
    public DbSet<ExternalLoginConnection> ExternalLoginConnections { get; set; } = null!;
    public DbSet<PermissionGrantRecord> PermissionGrantRecords { get; set; } = null!;
    // 声明 DbSet 只为表名走命名约定（未声明时 EF 取实体类名），查询一律经 IOperationRecordReader
    public DbSet<OperationRecord> OperationRecords { get; set; } = null!;

    // 到期归档表（操作记录组件的保留期任务写入）。它不实现 IMultiTenant，因此不受租户全局过滤器约束——
    // 归档作业逐库执行，套上过滤器会让它只搬走宿主那部分且不报错。
    public DbSet<OperationRecordArchive> OperationRecordArchives { get; set; } = null!;

    // 集群周期任务的完成水位：多副本同一时段只跑一次
    public DbSet<RecurringJobState> RecurringJobStates { get; set; } = null!;

    protected override void ConfigureModelConventions(ModelConfigurationBuilder configurationBuilder)
    {
        configurationBuilder.Properties<Enum>().HaveConversion<string>().HaveMaxLength(64);
    }

    /// <remarks>
    /// 改写 <c>ConfigureModel</c> 而非 <c>OnModelCreating</c>：基类已封闭后者，
    /// 以保证软删除与租户全局过滤器在本方法之后套用，覆盖这里经
    /// <c>Configure*</c> 才进入模型的实体（它们没有 DbSet 声明）。
    /// </remarks>
    protected override void ConfigureModel(ModelBuilder modelBuilder)
    {
        modelBuilder.HasDefaultSchema(DatabaseSchema.Name);

        // 基础实体配置（始终包含）
        modelBuilder.ConfigureBaseEntities();
        modelBuilder.ConfigureApiKeys();
        modelBuilder.ConfigureProviders();
        var credentials = new AccountTokenProtection(Encryption);
        modelBuilder.Entity<AccountToken>().Property(x => x.AccessToken).HasConversion(credentials.Converter("AccessToken"));
        modelBuilder.Entity<AccountToken>().Property(x => x.RefreshToken).HasConversion(credentials.Converter("RefreshToken"));
        modelBuilder.ConfigureUsageRecords();
        modelBuilder.ConfigureChatSessions();
        // 认证相关实体配置
        modelBuilder.ConfigureIdentity();
        // 权限授予实体配置
        modelBuilder.ConfigurePermissionAuthorization();
        // 设置值实体配置
        modelBuilder.ConfigureSettings();
        // 操作记录与归档表
        modelBuilder.ConfigureOperationRecords();
        // 周期任务完成水位
        modelBuilder.ConfigureBackgroundJobs();
    }
}
