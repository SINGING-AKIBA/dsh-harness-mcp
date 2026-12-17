# 技术架构

## 1. 总体结构

    ChatGPT Web
        |
        | HTTPS + MCP Streamable HTTP
        | OAuth 2.1 access token
        v
    DeepSeek Harness WebServer
        |
        | exact route: /mcp (authenticated when OAuth is enabled)
        v
    dsh-harness-mcp (Cordis plugin)
        |
        +-- MCP protocol adapter
        +-- OAuth metadata / DCR / authorization / token / revoke routes
        +-- OAuth resource-server token Provider
        +-- Harness ConnectionAuthentication / Peer
        +-- Scope authorization
        +-- Project access adapter
        |       |
        |       +-- ctx.workspaceRegistry
        +-- Session / Agent orchestration
        |       |
        |       +-- ctx.agents
        |       +-- ctx.agentPresets
        |       +-- ctx.sessions
        +-- Task metadata store
        +-- OAuth grants store
        +-- Audit event store
                |
                +-- ctx.storageDomain

MCP 层只负责协议、身份、权限、参数校验、任务编排和结果投影。模型推理、工具执行和文件权限始终由 Harness 本身负责。

## 2. Cordis 插件边界

插件以可安装 DSH Bundle 发布，Bundle 的 cordis.patch.yml 只插入一个插件行。首期依赖宿主 Web Profile 已加载的 webServer、client-connection 和 storage-domain。

插件通过 ctx.webServer.register({ kind: 'exact', path: '/mcp', ... }) 注册路由，不创建第二个 HTTP Listener。

插件 child Context 仅负责自身生命周期、事件和路由注册。调用 Harness 的 Typert-backed Agent / Preset 服务时使用 Cordis root Host Context（Context.root），确保公开服务的 invocation accessor 与宿主运行时保持一致。

OAuth 开启时：

- /mcp 使用 Harness authenticated admission。
- OAuth metadata、DCR、authorize、token 和 revoke 路由使用 anonymous WebServer admission；authorize handler 另外要求现有 Harness 登录 Peer。
- /mcp 未认证时由 webserver/request middleware 返回带 resource_metadata 的 WWW-Authenticate challenge。
- OAuth Bearer Provider 通过 ctx.connection.authentication.register 注册，并且只识别 /mcp 路径，不能用于认证其他 Harness API。
- Provider 从 OAuth grant 的 Principal 创建专用 Peer；MCP 工具通过 AsyncLocalStorage 读取当前 HTTP 请求的 Peer 并校验 scope。
- OAuth Peer 的 interactions 为 none，避免远程 MCP 客户端自动接管 Harness 交互请求。

OAuth 授权不创建第二套用户系统。浏览器授权页复用 Harness ConnectionAuthentication 的已登录 Peer；若浏览器未登录，用户需先通过 DSH 签名入口登录，再重试授权。

OAuth 默认关闭；开启前必须配置 HTTPS publicBaseUrl 和 Host Connection trustedHosts。Host 已加载 Agent Registry、Agent Loop、Agent Default Model、Agent Preset Registry、Session Persistence、Persisted Session Data 和 FileSystem Provider 时，额外注册 Session/Task 工具；缺少任一必需服务时保持这些工具不可见。Agent Preset Registry 还依赖 Cordis Loader / Include 及其声明的 Host peer services。

## 3. OAuth 与持久化

OAuth 使用 Authorization Code + PKCE S256 和 public-client Dynamic Client Registration。

- issuer：publicBaseUrl。
- resource：publicBaseUrl + /mcp。
- discovery：/.well-known/oauth-authorization-server。
- protected resource metadata：/.well-known/oauth-protected-resource/mcp（同时提供根路径形式）。
- DCR：/oauth/register。
- authorization：/oauth/authorize。
- token：/oauth/token。
- revocation：/oauth/revoke。

clients、consents、authorization codes 和 grants 存入 Harness Storage Domain。Access/refresh token 只以 SHA-256 hash 存储；refresh token 使用 rotation。Storage Domain 复用标准 Base Profile 的 JSON backend，不再启动第二套 storage backend。

当前实现 scope：

- mcp:health
- profile:read
- projects:read
- sessions:read / sessions:write
- tasks:read / tasks:execute / tasks:write / tasks:cancel
- artifacts:read
- offline_access

项目、Session、任务和产物 scope 随对应工具实现逐步增加。

## 4. MCP 传输

- 使用官方 @modelcontextprotocol/server 与 @modelcontextprotocol/node SDK。
- 使用 Streamable HTTP，不自定义 JSON-RPC framing。
- MCP 请求生命周期与任务生命周期分离。客户端断开不能自动销毁已经受理的任务。
- 每个请求的 Peer 由 Harness WebServer authenticated admission 提供，并通过请求级 AsyncLocalStorage 传递给工具处理器。
- 关闭插件时先撤销路由，再关闭 MCP handler 和 OAuth 存储资源。

## 5. 项目与会话

### 项目

首选 ctx.workspaceRegistry.list() / get() 作为项目数据来源。Workspace 的稳定 ID 是 MCP 对外项目引用，不把目录路径作为用户可自由指定的资源 ID。

每次访问前检查 principal 对 projectId 的授权。Workspace 路径仅在服务端使用；所有文件访问都必须在 canonical path 边界内。

### Session / Agent

- 新建：ctx.agents.create({ sessionId, meta: { cwd, agentPreset }, setup })，并通过 Workspace.attachSession 归属项目。
- 恢复：ctx.agents.resume({ resumeSessionId, setup })，使用 Session header 中记录的原 Agent Preset。
- 输入：agent.followup(createUserMessage(...))。
- 观察：agent.status、agent.session、agent.whenIdle()。
- 取消：agent.cancel(cause)；拥有 AgentHandle 的插件负责资源生命周期。

Agent preset 通过宿主 ctx.agentPresets 解析和挂载。不能由 MCP 调用参数任意改变模型、工具或权限模式。

## 6. 异步任务

每次 start_task 创建稳定 taskId，并与 principalId、projectId、sessionId、requestId 绑定。Task 元数据、MCP Session 所有权映射、交付产物索引和幂等请求记录存入 Storage Domain；审计事件存入独立 Storage Domain；Session 内容继续由 Harness Session Persistence 存储。日志通过 Session Data 按游标读取并投影为脱敏事件摘要；交付文件只从 `deliverables/presented` 事件索引，读取前通过 `ctx.fs.resolve/contains/lstat/stat` 重新验证项目根目录和文件版本。重复 requestId 不会重复执行。插件卸载或进程重启时，未终结任务标记为 interrupted，不自动重放。

同一 Session 首期最多允许一个活动任务。任务状态通过 Agent 状态和 Session 事件推进，不维护第二份完整输出日志。

状态机和恢复规则见任务契约。

## 7. 日志与产物

日志来自 Harness Session/Agent 的真实事件，按 Session 序号游标读取。MCP 返回分页结果，并提供下一游标与 retention gap 信息。

产物通过 Harness Attachment / Deliverables 或经授权的项目文件能力读取。MCP 只暴露服务端生成的 artifactId，不接受调用方提交任意文件路径。

## 8. 持久化与重启

- Session 历史：Harness Session Persistence。
- Workspace：Harness Workspace Registry。
- Task 元数据、OAuth grants、审计索引：Harness Storage Domain。
- 活跃 Agent：由 Agent Registry 与 AgentHandle 生命周期管理。

重启时不自动重放不确定任务。若无法证明任务未执行或未产生副作用，标记为 interrupted/unknown 并要求显式恢复。

## 9. 版本兼容

插件以 DSH Bundle 发布，并在 package manifest 声明 engines.dsh。首个实现针对当前上游 Harness 0.2.3-alpha.4 的公开 API 形态开发；发布前必须再次核对目标 DSH 版本及公开类型。

上游参考：

- https://github.com/DeepSeek-AI/DeepSeek-Harness
- https://github.com/DeepSeek-AI/DeepSeek-Harness/tree/master/packages/core/agent
- https://github.com/DeepSeek-AI/DeepSeek-Harness/tree/master/packages/workspace/workspace
- https://github.com/DeepSeek-AI/DeepSeek-Harness/tree/master/packages/host/webserver
