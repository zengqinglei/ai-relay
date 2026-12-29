using AiRelay.Domain.ProviderGroups.Entities;
using AiRelay.Domain.ProviderGroups.Repositories;
using Leistd.Ddd.Infrastructure.Persistence.Repositories;
using Leistd.UnitOfWork;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.EntityFrameworkCore;

namespace AiRelay.Infrastructure.Persistence.Repositories;

public class ProviderGroupRepository(
    IDbContextProvider<AiRelayDbContext> dbContextProvider,
    IUnitOfWorkManager uow)
    : EfCoreRepository<AiRelayDbContext, ProviderGroup, Guid>(dbContextProvider, uow), IProviderGroupRepository
{
    public override async Task<ProviderGroup> UpdateAsync(ProviderGroup entity, CancellationToken cancellationToken = default)
    {
        var db = await GetDbContextAsync(cancellationToken);
        // ReplaceAssignedUsers 重建了集合。先按用户匹配原行，再让 EF 检测导航变化。
        var detectChanges = db.ChangeTracker.AutoDetectChangesEnabled;
        db.ChangeTracker.AutoDetectChangesEnabled = false;
        try
        {
            if (db.Entry(entity).State != EntityState.Detached && entity.AssignedUsers.Count > 0)
                await ReconcileAssignmentsAsync(db, entity, cancellationToken);
        }
        finally
        {
            db.ChangeTracker.AutoDetectChangesEnabled = detectChanges;
        }

        return await base.UpdateAsync(entity, cancellationToken);
    }

    private static async Task ReconcileAssignmentsAsync(
        AiRelayDbContext db, ProviderGroup group, CancellationToken cancellationToken)
    {
        var requested = group.AssignedUsers.ToArray();
        var userIds = requested.Select(item => item.UserId).ToArray();
        // 唯一索引包括软删除行。重新分配时复用原记录，避免同一用户删旧加新。
        var existing = await db.ProviderGroupAssignedUsers.IgnoreQueryFilters()
            .Where(item => item.ProviderGroupId == group.Id && userIds.Contains(item.UserId))
            .ToDictionaryAsync(item => item.UserId, cancellationToken);

        group.AssignedUsers.Clear();
        foreach (var item in requested)
        {
            if (!existing.TryGetValue(item.UserId, out var assignment))
            {
                group.AssignedUsers.Add(item);
                db.Entry(item).State = EntityState.Added;
                continue;
            }

            group.AssignedUsers.Add(assignment);
            if (!assignment.IsDeleted) continue;
            var entry = db.Entry(assignment);
            entry.Property(x => x.IsDeleted).CurrentValue = false;
            entry.Property(x => x.DeleterId).CurrentValue = null;
            entry.Property(x => x.DeletionTime).CurrentValue = null;
        }
    }

    public async Task<IQueryable<ProviderGroup>> GetWithAssignmentsAsync(CancellationToken cancellationToken)
        => (await GetQueryableAsync(cancellationToken)).Include(group => group.AssignedUsers);

    public async Task<ProviderGroup?> GetWithDetailsAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var dbSet = await GetDbSetAsync(cancellationToken);
        return await dbSet
            .Include(x => x.Relations)
            .Include(x => x.ApiKeyBindings)
            .Include(x => x.AssignedUsers)
            .AsSplitQuery()
            .SingleOrDefaultAsync(x => x.Id == id, cancellationToken);
    }

    public async Task<List<ProviderGroup>> GetVisibleGroupsAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var dbSet = await GetDbSetAsync(cancellationToken);
        return await dbSet
            .Include(x => x.AssignedUsers)
            .Where(x => !x.AssignedUsers.Any() || x.AssignedUsers.Any(y => y.UserId == userId))
            .OrderByDescending(x => x.IsDefault)
            .ThenBy(x => x.Name)
            .ToListAsync(cancellationToken);
    }

    public async Task<ProviderGroup?> GetVisibleByIdAsync(Guid id, Guid userId, CancellationToken cancellationToken = default)
    {
        var dbSet = await GetDbSetAsync(cancellationToken);
        return await dbSet
            .Include(x => x.AssignedUsers)
            .SingleOrDefaultAsync(
                x => x.Id == id && (!x.AssignedUsers.Any() || x.AssignedUsers.Any(y => y.UserId == userId)),
                cancellationToken);
    }
}
