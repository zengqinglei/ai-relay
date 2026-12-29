# 代理后端决定记录

## 代理与存储

- 代理路径只接受 API Key 认证。来源保护仍覆盖会话管理接口。代理响应由厂商协议处理器写出，应用的状态页和静态资源压缩仅作用于各自的路径。
- 跨请求用量事件按先后顺序写入单读者队列，关闭时等待消费完成。进程崩溃时内存中尚未处理的事件可能丢失。
- 业务表保留原名称及字段类型，使用业务库的 airelay schema。实体审计、软删除和仓储使用 Leistd 的约定。计费累计使用 PostgreSQL 原子更新，避免覆盖并发修改。
- API Key 查找沿用原密钥与哈希。上游 OAuth 的 Google 客户端机密由部署注入 ProviderOAuth__GeminiSecret 和 ProviderOAuth__AntigravitySecret。上游 HTTPS 连接使用系统信任链，内部签发的证书须配置受信任的 CA。
