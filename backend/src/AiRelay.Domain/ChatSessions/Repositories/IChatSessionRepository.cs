using AiRelay.Domain.ChatSessions.Entities;
using Leistd.Ddd.Domain.Repositories;

namespace AiRelay.Domain.ChatSessions.Repositories;

public interface IChatSessionRepository : IRepository<ChatSession, Guid>
{
    Task<IQueryable<ChatSession>> GetWithHistoryAsync(CancellationToken cancellationToken);
}
