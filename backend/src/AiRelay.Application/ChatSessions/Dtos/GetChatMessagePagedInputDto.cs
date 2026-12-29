using System.ComponentModel.DataAnnotations;
using Leistd.Data.Paging;

namespace AiRelay.Application.ChatSessions.Dtos;

/// <summary>
/// 聊天消息分页查询输入
/// </summary>
public record GetChatMessagePagedInputDto : PageRequest
{
    private const int DefaultChatMessageLimit = 30;

    public GetChatMessagePagedInputDto()
    {
        Limit = DefaultChatMessageLimit;
    }

    /// <summary>
    /// 向前分页游标消息 ID（为空时加载最新一页）
    /// </summary>
    [Display(Name = "Cursor message")]
    public Guid? CursorMessageId { get; init; }
}
