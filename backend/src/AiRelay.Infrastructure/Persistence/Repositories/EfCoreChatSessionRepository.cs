using AiRelay.Domain.ChatSessions.Entities;
using AiRelay.Domain.ChatSessions.Repositories;
using Leistd.Ddd.Infrastructure.Persistence.Repositories;
using Leistd.UnitOfWork;
using Leistd.UnitOfWork.EntityFrameworkCore.Database;
using Microsoft.EntityFrameworkCore;

namespace AiRelay.Infrastructure.Persistence.Repositories;

public class EfCoreChatSessionRepository(
    IDbContextProvider<AiRelayDbContext> contexts,
    IUnitOfWorkManager uow)
    : EfCoreRepository<AiRelayDbContext, ChatSession, Guid>(contexts, uow), IChatSessionRepository
{
    public async Task<IQueryable<ChatSession>> GetWithHistoryAsync(CancellationToken cancellationToken) =>
        (await GetQueryableAsync(cancellationToken))
            .Include(x => x.Messages.OrderBy(m => m.CreationTime).ThenBy(m => m.Id))
                .ThenInclude(x => x.Attachments)
            .AsSplitQuery();
}
