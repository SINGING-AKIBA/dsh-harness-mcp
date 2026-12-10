# 任务契约：DeepSeek Harness Remote MCP

## 1. 产品目标

交付一个可安装到 DeepSeek Harness 的原生 Cordis 插件，在 Harness Host 内提供远程 MCP Streamable HTTP 服务，使 ChatGPT 网页普通对话能够安全地读取 Harness 项目、创建会话、委派真实 Agent 任务，并观察任务执行过程。

Harness 是唯一执行运行时。MCP 层是受认证、授权和审计约束的远程控制面，不是第二套 Agent 框架。

## 2. 用户工作方式

### A. 直接工具控制

ChatGPT 通过 MCP 工具查询授权项目、会话、任务状态、日志和产物；必要时追加任务指令或取消任务。

### B. 委派 Harness Agent

ChatGPT 选择已授权项目和 Agent preset，创建或复用 Harness Session，提交自然语言任务。Harness Agent 使用宿主 Profile 已配置的模型、工具、sandbox、permission preset 和 approval policy 执行。

两种方式共用同一套项目、Session、Task、权限和审计模型。

## 3. 首期工具契约

| 工具 | 用途 | Scope |
|---|---|---|
| health | 检查 MCP endpoint 与插件可用性 | noauth |
| get_profile | 返回当前 OAuth 身份的稳定 profile 信息 | authenticated |
| list_projects | 列出当前身份可访问的项目 | projects:read |
| inspect_project | 读取一个项目的有限元数据 | projects:read |
| list_sessions | 列出授权项目中的会话 | sessions:read |
| create_session | 在授权项目中创建 Harness Session | sessions:write |
| start_task | 启动真实 Harness Agent 任务并立即返回 taskId | tasks:execute |
| get_task_status | 查询任务状态和关联 Session | tasks:read |
| get_task_logs | 按游标增量读取任务输出 | tasks:read |
| send_task_message | 向指定任务的 Agent 追加用户指令 | tasks:write |
| cancel_task | 取消指定任务 | tasks:cancel |
| get_artifact | 读取任务授权范围内的产物 | artifacts:read |

工具名称、输入字段和输出字段一旦发布，应遵循向后兼容策略。不得通过一个宽泛的 execute_command 工具暴露任意宿主命令。

## 4. 任务状态机

任务元数据至少包含：

- taskId、principalId、projectId、sessionId
- status、createdAt、updatedAt、startedAt、finishedAt
- terminalReason、lastObservedSeq

状态：

- queued
- running
- waiting_input
- completed
- failed
- cancelled
- interrupted
- unknown

start_task 必须先持久化任务身份和关联信息，再启动 Agent 工作；成功受理后立即返回 taskId，不等待整个任务完成。

同一 Session 的任务执行必须有明确的串行化规则，不能因并发 MCP 请求而重复启动同一任务。

## 5. 数据所有权

- 项目目录与 Session 分组：优先由 Harness ctx.workspaceRegistry 提供。
- Agent 创建、恢复、发送消息和取消：由 Harness ctx.agents 负责。
- Session 历史与事件：由 Harness Session Store / Session Persistence 负责，是唯一真相源。
- Task 元数据、OAuth 授权记录和审计索引：由 Harness Storage Domain 持久化。
- MCP 只投影这些数据，不复制完整 Session 日志，也不自建文件执行环境。

## 6. 认证与授权

ChatGPT 自定义 MCP 的受保护读写工具采用 OAuth 2.1 Authorization Code + PKCE（S256）。资源服务器每次调用都必须校验 token 的签发者、有效期、resource/audience 和 scope。

首期 OAuth 实现优先采用可验证的 DCR public-client 流程；未完整实现 CIMD / private_key_jwt 前，不得在 metadata 中宣称支持。

工具级 securitySchemes 是客户端发现元数据，不代替服务端授权。每次工具执行仍需由服务端将已验证身份映射为 principal，并检查资源权限。

身份提供方必须通过接口隔离。具体接入 CoreHub、外部 OIDC 或本地管理员身份源，须在 OAuth Issue 中核实现状后决定；不得凭空假定已有 OIDC 服务。

## 7. 安全边界

- 只能访问明确登记并授权的项目。
- 所有路径操作先规范化 realpath，并检查项目目录边界；符号链接不能逃逸授权根。
- MCP 参数不能指定任意服务器路径或提升 Agent 权限。
- Agent 使用宿主 Profile 的模型、工具、sandbox 和审批配置。
- 写操作、取消、授权拒绝和产物读取必须产生审计记录。
- 输出必须有大小、分页和超时限制。
- 凭据不能进入 Session prompt、MCP 输出或普通日志。

## 8. 重启与恢复

Harness 重启后，已持久化的 Session 由 Harness 自己恢复。MCP 插件根据 Task 元数据重新建立任务索引，并核对 Session 状态。

对于无法证明是否已经产生外部副作用的任务，必须标记为 interrupted 或 unknown，不能自动重放。只有明确、可验证的恢复操作才能继续任务。

## 9. 非目标

- 自研模型推理或 Agent Loop。
- 替换 Harness 的 Session、Workspace、Tool Registry、Sandbox 或 Approval。
- 通过 MCP 直接执行任意 shell 命令。
- 暴露宿主任意目录或任意用户的会话。
- 将研究原型直接改名后当作生产实现。
- 首期构建独立管理后台或 MCP Apps UI。
- 以 CI 通过、代码审查通过代替真实 ChatGPT 产品验收。

## 10. 验收标准

1. ChatGPT 能通过 HTTPS / 受支持的安全隧道连接 MCP，并完成 OAuth 授权。
2. ChatGPT 能发现工具，并只能调用其身份和 scope 获准的工具。
3. 能列出授权项目并创建真实 Harness Session。
4. 能启动真实 Harness Agent 任务；不是 mock 或模拟执行。
5. 能查询状态、增量日志、追加指令、取消任务和读取产物。
6. Harness 重启后能查询历史任务；未知执行结果不会被错误标为成功，也不会被自动重放。
7. 跨用户、跨项目、路径穿越、符号链接逃逸和 scope 不足均被拒绝。
8. 本地测试、MCP 协议 E2E、CI 和部署检查通过。
9. 最后必须由真实 ChatGPT 连接和真实 Harness 项目执行完成产品验收。

## 11. 当前实现状态

本仓库刚初始化。首个垂直切片只提供无敏感数据的 health 工具和 Streamable HTTP 路由。OAuth、项目、Session 和任务工具尚未交付；在 OAuth 完成前，不得将当前 endpoint 当作可安全远程控制的生产服务。
