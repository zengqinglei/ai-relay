using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Users.Repositories;
using Leistd.Ddd.Infrastructure.Persistence.Repositories;
using Leistd.UnitOfWork;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.EntityFrameworkCore;

namespace AiRelay.Infrastructure.Persistence.Repositories;

/// <summary><see cref="IRoleRepository"/> 的 EF Core 实现。</summary>
public class EfCoreRoleRepository(
    IDbContextProvider<AiRelayDbContext> dbContextProvider,
    IUnitOfWorkManager uow)
    : EfCoreRepository<AiRelayDbContext, Role, Guid>(dbContextProvider, uow), IRoleRepository
{
    /// <inheritdoc />
    public async Task<List<Role>> GetDefaultRolesAsync(CancellationToken cancellationToken = default)
    {
        var roles = await GetDbSetAsync(cancellationToken);
        return await roles
            .Where(role => role.IsDefault)
            .OrderBy(role => role.Name)
            .ToListAsync(cancellationToken);
    }
}
