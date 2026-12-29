using System.Linq.Expressions;
using AiRelay.Application.Settings.Timing;
using AiRelay.Application.Statistics.Dtos;
using AiRelay.Application.OperationRecords.Provider;
using AiRelay.Domain.Users.Constants;
using AiRelay.Domain.Users.Entities;
using AiRelay.Domain.Users.Repositories;
using Leistd.Auditing.Abstractions;
using Leistd.Data.Filters;
using Leistd.Data.Querying;
using Leistd.Ddd.Application.AppServices;
using Leistd.OperationRecords.Models;
using Leistd.OperationRecords.Stores;
using Leistd.Timing;

namespace AiRelay.Application.Statistics.AppServices;

/// <summary>平台统计应用服务。</summary>
/// <remarks>
/// <para>只读汇总，各项各查一次，不开工作单元：数字之间不要求同一快照。</para>
/// <para>区间按请求的时区解释（<see cref="StatisticsPeriod"/>）：时钟只读一次，区间含今天时截到此刻，上一区间按日历前移同样的天数。</para>
/// <para>数据归哪个组件就经哪个组件的契约取：登录记录（含已归档的）经操作记录的读取契约，租户状态经租户管理用例。</para>
/// </remarks>
public class PlatformStatisticsAppService(
    IUserRepository userRepository,
    IRoleRepository roleRepository,
    IOperationRecordReader operationRecordReader,
    IUserTimeZoneProvider userTimeZoneProvider,
    IDataFilter dataFilter,
    IClock clock,
    IQueryableAsyncExecuter asyncExecuter) : BaseAppService, IPlatformStatisticsAppService
{
    /// <inheritdoc />
    public async Task<PlatformStatisticsOutputDto> GetAsync(
        GetPlatformStatisticsInputDto input,
        CancellationToken cancellationToken = default)
    {
        var now = clock.Now;
        var period = StatisticsPeriod.Resolve(input, userTimeZoneProvider, now);

        var users = await userRepository.GetQueryableAsync(cancellationToken);

        // 过去某一时刻的用户数与区间内的注册数要算上之后被删除的用户：关掉软删除过滤、按创建与删除时间回推。
        // 租户过滤保持开启；过滤器在执行时读取开关，查询须在作用域内执行
        StatisticValueOutputDto totalUsers, newUsers;
        using (dataFilter.Disable<ISoftDelete>())
        {
            var everCreated = await userRepository.GetQueryableAsync(cancellationToken);
            var created = await CountByBucketsAsync(everCreated, user => user.CreationTime, period.Edges, cancellationToken);
            var deleted = await CountByBucketsAsync(
                everCreated.Where(user => user.IsDeleted && user.DeletionTime != null),
                user => user.DeletionTime!.Value,
                period.Edges,
                cancellationToken);

            // 各桶末的存量由起点的存量逐桶加上注册、减去删除推出来，最后一项就是期末存量
            var stock = await CountExistingAsync(everCreated, period.Start, cancellationToken);
            var stockSeries = new int[created.Count];
            for (var i = 0; i < stockSeries.Length; i++)
            {
                stock += created[i] - deleted[i];
                stockSeries[i] = stock;
            }

            totalUsers = new StatisticValueOutputDto
            {
                Value = stock,
                Previous = await CountExistingAsync(everCreated, period.PreviousEnd, cancellationToken),
                Series = stockSeries
            };
            newUsers = new StatisticValueOutputDto
            {
                Value = created.Sum(),
                Previous = await CountCreatedAsync(everCreated, period.PreviousStart, period.PreviousEnd, cancellationToken),
                Series = created
            };
        }

        // 统计只出聚合数、不下发单条记录，可见性不收窄：登录成功记录对租户读者只显示本人的，按它数活跃用户只会数出自己
        var succeeded = await CountLoginsAsync(OperationRecordActions.AuthLoginSucceeded, period, distinctTargets: false, cancellationToken);
        var failedAlerts = await CountLoginsAsync(OperationRecordActions.AuthLoginFailed, period, distinctTargets: false, cancellationToken);
        // 登录成功记录的目标就是登录的用户
        var activeUsers = await CountLoginsAsync(OperationRecordActions.AuthLoginSucceeded, period, distinctTargets: true, cancellationToken);

        return new PlatformStatisticsOutputDto
        {
            Range = period.ToRange(),
            Buckets = period.Buckets,
            TotalUsers = totalUsers,
            NewUsers = newUsers,
            ActiveUsers = activeUsers,
            SucceededLogins = succeeded,
            FailedLoginAlerts = failedAlerts,
            Attention = await GetAttentionAsync(users, now, cancellationToken)
        };
    }

    // 某一时刻存在的用户：创建于其前、且当时尚未删除（之后才删除的照样计入）
    private Task<int> CountExistingAsync(IQueryable<User> everCreated, DateTime moment, CancellationToken cancellationToken)
        => asyncExecuter.CountAsync(
            everCreated.Where(user => user.CreationTime < moment && (!user.IsDeleted || user.DeletionTime >= moment)),
            cancellationToken);

    private Task<int> CountCreatedAsync(
        IQueryable<User> everCreated,
        DateTime start,
        DateTime end,
        CancellationToken cancellationToken)
        => asyncExecuter.CountAsync(
            everCreated.Where(user => user.CreationTime >= start && user.CreationTime < end),
            cancellationToken);

    // 分组与计数在数据库里完成；零长度区间没有桶，直接返回空序列
    private async Task<IReadOnlyList<int>> CountByBucketsAsync(
        IQueryable<User> query,
        Expression<Func<User, DateTime>> time,
        DateTime[] edges,
        CancellationToken cancellationToken)
    {
        if (edges.Length < 2)
        {
            return [];
        }

        var rows = await asyncExecuter.ToListAsync(
            query.GroupByTimeBucket(time, edges).Select(group => new { Bucket = group.Key, Count = group.Count() }),
            cancellationToken);
        var counts = new int[edges.Length - 1];
        foreach (var row in rows)
        {
            counts[row.Bucket] = row.Count;
        }

        return counts;
    }

    // 本期值与序列来自同一组桶；上期只要总数，用首尾两个边界。零长度区间不查
    private async Task<StatisticValueOutputDto> CountLoginsAsync(
        string action,
        StatisticsPeriod period,
        bool distinctTargets,
        CancellationToken cancellationToken)
    {
        var scope = OperationRecordVisibilityScope.Unrestricted;
        var series = period.Edges.Length < 2
            ? []
            : await operationRecordReader.CountByBucketsAsync(scope, period.Edges, [action], distinctTargets, cancellationToken);
        // 去重的桶数相加不等于区间人数，区间值单独数
        var value = !distinctTargets || period.Edges.Length < 2
            ? series.Sum()
            : (await operationRecordReader.CountByBucketsAsync(
                scope, [period.Start, period.End], [action], distinctTargets: true, cancellationToken))[0];
        var previous = period.PreviousEnd > period.PreviousStart
            ? (await operationRecordReader.CountByBucketsAsync(
                scope, [period.PreviousStart, period.PreviousEnd], [action], distinctTargets, cancellationToken))[0]
            : 0;

        return new StatisticValueOutputDto { Value = value, Previous = previous, Series = series };
    }

    private async Task<PlatformAttentionOutputDto> GetAttentionAsync(
        IQueryable<User> users,
        DateTime now,
        CancellationToken cancellationToken)
    {
        // 管理员按内置管理员角色的成员关系判定；成员关系与角色各自带租户与软删除过滤
        var adminRoleIds = (await roleRepository.GetQueryableAsync(cancellationToken))
            .Where(role => role.Name == AdminConstant.RoleName)
            .Select(role => role.Id);

        return new PlatformAttentionOutputDto
        {
            LockedUsers = await asyncExecuter.CountAsync(users.Where(User.LockedOutAt(now)), cancellationToken),
            AdminsWithoutTwoFactor = await asyncExecuter.CountAsync(
                users.Where(user => user.TwoFactor == null && user.PasskeyCount == 0
                    && user.Roles.Any(membership => adminRoleIds.Contains(membership.RoleId))),
                cancellationToken),
            UnconfirmedEmailUsers = await asyncExecuter.CountAsync(
                users.Where(user => !user.EmailConfirmed), cancellationToken),
        };
    }
}
