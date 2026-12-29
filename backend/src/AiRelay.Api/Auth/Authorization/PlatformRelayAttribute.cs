namespace AiRelay.Api.Auth.Authorization;

/// <summary>经操作权限校验后允许平台范围查询，必须配合显式权限策略使用。</summary>
[AttributeUsage(AttributeTargets.Class)]
internal sealed class PlatformRelayAttribute : Attribute;
