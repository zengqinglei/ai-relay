using System.Text.RegularExpressions;
using AiRelay.Application.Auth.OAuth;
using AiRelay.Application.OpenApplications.Errors;
using Leistd.ExceptionHandling;

namespace AiRelay.Application.OpenApplications;

/// <summary>服务 API 的写入规则；交互应用与机器客户端授予服务 API 时共用停用的差量规则。</summary>
public static class ServiceApiRules
{
    // 都不含空白与引号（RFC 6749 scope-token）；名称是管理接口的路由段，不含斜杠；受众允许 URL 形式
    private const string NamePattern = "^[A-Za-z0-9][A-Za-z0-9._:-]{1,199}$";
    private const string AudiencePattern = "^[A-Za-z0-9][A-Za-z0-9._:/-]{1,199}$";

    /// <summary>新建时的名称与受众格式；标准 scope 名不能用作服务 API。</summary>
    public static void ValidateNew(string name, string audience)
    {
        if (!Regex.IsMatch(name, NamePattern, RegexOptions.CultureInvariant))
            throw new BusinessException(ServiceApiErrorCodes.NameInvalid, $"Invalid service API name: {name}").WithData("Name", name);
        if (OAuthScopes.StandardNames.Contains(name))
            throw new BusinessException(ServiceApiErrorCodes.NameTaken, $"Service API name already exists: {name}").WithData("Name", name);
        if (!Regex.IsMatch(audience, AudiencePattern, RegexOptions.CultureInvariant))
            throw new BusinessException(ServiceApiErrorCodes.AudienceInvalid, $"Invalid service API audience: {audience}").WithData("Audience", audience);
    }

    /// <summary>内置 API（本服务自己的资源）只读。</summary>
    public static void EnsureEditable(ServiceApi api)
    {
        if (api.BuiltIn)
            throw new BusinessException(ServiceApiErrorCodes.BuiltInReadOnly, $"The built-in service API is read-only: {api.Name}").WithData("Name", api.Name);
    }

    /// <summary>整体更新时，原本就有的停用项原样保留，新增的停用项拒绝。</summary>
    /// <param name="requested">本次要授予的服务 API 名。</param>
    /// <param name="previous">此前已授予的服务 API 名；新建时为空。</param>
    /// <param name="apis">服务 API 目录。</param>
    public static void EnsureNotNewlyDisabled(IEnumerable<string> requested, IEnumerable<string> previous, IReadOnlyList<ServiceApi> apis)
    {
        var granted = previous.ToHashSet(StringComparer.Ordinal);
        foreach (var name in requested.Where(name => !granted.Contains(name)))
        {
            if (apis.FirstOrDefault(api => api.Name == name) is { Disabled: true })
                throw new BusinessException(ServiceApiErrorCodes.Disabled, $"The service API is disabled: {name}").WithData("Name", name);
        }
    }
}
