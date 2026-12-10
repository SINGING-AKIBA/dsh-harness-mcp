# 技术架构

## 1. 总体结构

    ChatGPT Web
        |
        | HTTPS + MCP Streamable HTTP
        | OAuth 2.1 access token
        v
    DeepSeek Harness WebServer
        |
        | exact route: /mcp
        v
    dsh-harness-mcp (Cordis plugin)
        |
        +-- MCP protocol adapter
        +-- OAuth resource-server middleware
        +-- Principal / Scope authorization
        +-- Project access adapter
        |       |
        |       +-- ctx.workspaceRegistry
        +-- Session / Agent orchestration
        |       |
        |       +-- ctx.agents
        |       +-- ctx.agentPresets
        |       +-- ctx.sessions
        +-- Task metadata / audit store
                |
                +-- ctx.storageDomain

MCP 层只负责协议、身份、权限、参数校验、任务编排和结果投影。模型推理、工具执行和文件权限始终由 Harness 本身负责。

## 2. Cordis 插件边界

插件以可安装 DSH Bundle 发布，Bundle 的 cordis.patch.yml 只插入一个插件行。首期依赖宿主 Web Profile 已加载的 webServer。

插件通过 ctx.webServer.register({ kind: 'exact', path: '/mcp', ... }) 注册路由，不创建第二个 HTTP Listener。路由使用 auth: 'anonymous' 是为了让 MCP 初始化、OAuth discovery 和规范的授权挑战能够到达插件；真正的受保护工具必须由 MCP OAuth middleware 验证身份和 scope。

当前 bootstrap 版本只公开无敏感信息的 health 工具。OAuth 完成前，不注册项目、Session 或写操作工具。

## 3. MCP 传输

- 使用官方 @modelcontextprotocol/server 与 @modelcontextprotocol/node SDK。
- 使用 Streamable HTTP，不自定义 JSON-RPC framing。
- MCP 请求生命周期与任务生命周期分离。客户端断开不能自动销毁已经受理的任务。
- 每个请求的 AbortSignal 必须传递到可取消的读操作；不可安全取消的持久任务应由 Task Owner 管理。
- 关闭插件时先撤销路由，再关闭 MCP handler 并释放资源。

## 4. 项目与会话

### 项目

首选 ctx.workspaceRegistry.list() / get() 作为项目数据来源。Workspace 的稳定 ID 是 MCP 对外项目引用，不把目录路径作为用户可自由指定的资源 ID。

每次访问前检查 principal 对 projectId 的授权。Workspace 路径仅在服务端使用；所有文件访问都必须在 canonical path 边界内。

### Session / Agent

- 新建：ctx.agents.create({ sessionId, meta: { cwd, agentPreset }, setup })。
- 恢复：ctx.agents.resume({ resumeSessionId })。
- 输入：agent.followup(createUserMessage(...))。
- 观察：agent.status、agent.session、agent.whenIdle()。
- 取消：agent.cancel(cause)；拥有 AgentHandle 的插件负责资源生命周期。

Agent preset 通过宿主 ctx.agentPresets 解析和挂载。不能由 MCP 调用参数任意改变模型、工具或权限模式。

## 5. 异步任务

每次 start_task 创建稳定 taskId，并与 principalId、projectId、sessionId 绑定。Task 元数据存入 Storage Domain；Session 内容继续由 Harness Session Persistence 存储。

同一 Session 首期最多允许一个活动任务。任务状态通过 Agent 状态和 Session 事件推进，不维护第二份完整输出日志。

状态机和恢复规则见任务契约。

## 6. 日志与产物

日志来自 Harness Session/Agent 的真实事件，按 Session 序号游标读取。MCP 返回分页结果，并提供下一游标与 retention gap 信息。

产物通过 Harness Attachment / Deliverables 或经授权的项目文件能力读取。MCP 只暴露服务端生成的 artifactId，不接受调用方提交任意文件路径。

## 7. 持久化与重启

- Session 历史：Harness Session Persistence。
- Workspace：Harness Workspace Registry。
- Task 元数据、OAuth grants、审计索引：Harness Storage Domain。
- 活跃 Agent：由 Agent Registry 与 AgentHandle 生命周期管理。

重启时不自动重放不确定任务。若无法证明任务未执行或未产生副作用，标记为 interrupted/unknown 并要求显式恢复。

## 8. 版本兼容

插件以 DSH Bundle 发布，并在 package manifest 声明 engines.dsh。首个实现针对当前上游 Harness 0.2.3-alpha.4 的公开 API 形态开发；发布前必须再次核对目标 DSH 版本及公开类型。

上游参考：

- https://github.com/DeepSeek-AI/DeepSeek-Harness
- https://github.com/DeepSeek-AI/DeepSeek-Harness/tree/master/packages/core/agent
- https://github.com/DeepSeek-AI/DeepSeek-Harness/tree/master/packages/workspace/workspace
- https://github.com/DeepSeek-AI/DeepSeek-Harness/tree/master/packages/host/webserver
