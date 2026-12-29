using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;

namespace AiRelay.IntegrationTests.Fixtures;

/// <summary>按实际输出适配读取证据：数据库经受保护端点，日志经宿主日志管道的收集提供程序。</summary>
internal static class OperationRecordQueries
{
    public static async Task<List<(string? FailureCode, string? AuthorizationBasis)>> GetFailuresAsync(
        WebApplicationFactory<Program> host, HttpClient client, string action, string targetId, Guid? tenantId = null)
    {
        using var body = JsonDocument.Parse(await client.GetStringAsync(
            $"/api/v1/operation-records?offset=0&limit=50&actions={action}&outcome=failed"));
        return body.RootElement.GetProperty("items").EnumerateArray()
            .Where(item => item.GetProperty("targetId").GetString() == targetId)
            .Select(item => (
                item.GetProperty("failureCode").GetString(),
                item.GetProperty("authorizationBasis").GetString()))
            .ToList();
    }

    /// <summary>失败记录的操作人标识；系统触发、没有主体的记录为 <see langword="null"/>。</summary>
    public static async Task<List<string?>> GetFailureActorsAsync(
        WebApplicationFactory<Program> host, HttpClient client, string action, string targetId, Guid? tenantId = null)
    {
        using var body = JsonDocument.Parse(await client.GetStringAsync(
            $"/api/v1/operation-records?offset=0&limit=50&actions={action}&outcome=failed"));
        return body.RootElement.GetProperty("items").EnumerateArray()
            .Where(item => item.GetProperty("targetId").GetString() == targetId)
            .Select(item => item.TryGetProperty("actorId", out var actor) ? actor.GetString() : null)
            .ToList();
    }

    public static async Task<int> CountSucceededAsync(
        WebApplicationFactory<Program> host, HttpClient client, string action, string targetId, Guid? tenantId = null,
        string? authorizationBasis = null, string? targetName = null, string? actorName = null)
    {
        using var body = JsonDocument.Parse(await client.GetStringAsync(
            $"/api/v1/operation-records?offset=0&limit=50&actions={action}&outcome=succeeded"));
        return body.RootElement.GetProperty("items").EnumerateArray()
            .Count(item => item.GetProperty("targetId").GetString() == targetId
                && (authorizationBasis is null || item.GetProperty("authorizationBasis").GetString() == authorizationBasis)
                && (targetName is null || item.GetProperty("targetName").GetString() == targetName)
                && (actorName is null
                    || (item.TryGetProperty("actorName", out var actor) && actor.GetString() == actorName)));
    }
}
