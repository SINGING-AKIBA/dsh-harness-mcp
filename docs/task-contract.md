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
| health | 检查 MCP endpoint 与插件可用性 | 未启用 OAuth 时 noauth；启用后 mcp:health |
| get_profile | 返回当前 OAuth 身份的稳定 profile 信息 | profile:read |
| list_projects | 列出当前身份可访问的项目 | projects:read |
| inspect_project | 读取一个项目的有限元数据 | projects:read |
| list_agent_presets | 列出宿主已配置的 Agent Preset | sessions:read |
| list_sessions | 列出当前身份创建并获准访问的项目会话 | sessions:read |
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

start_task 必须接收 UUID 格式的 requestId，并先持久化任务身份、requestId 和关联信息，再启动 Agent 工作；相同身份重复提交同一个 requestId 和相同请求内容时返回原 taskId，不重复执行；同一 requestId 对应不同内容时拒绝。成功受理后立即返回 taskId，不等待整个任务完成。

同一 Session 的任务执行必须有明确的串行化规则，不能因并发 MCP 请求而重复启动同一任务。每个 MCP 创建的 Session 还必须在 Storage Domain 中绑定 principalId 与 projectId；列表和控制操作同时校验 OAuth 主体、项目授权及 Session 所有权。未登记所有者的既有 Harness Session 默认不向 MCP 暴露，避免仅凭共享 Workspace 访问其他用户的会话。

## 5. 数据所有权

- 项目目录与 Session 分组：优先由 Harness ctx.workspaceRegistry 提供。
- Agent 创建、恢复、发送消息和取消：由 Harness ctx.agents 负责。
- Session 历史与事件：由 Harness Session Store / Session Persistence 负责，是唯一真相源。
- Task 元数据、OAuth 授权记录和审计索引：由 Harness Storage Domain 持久化。
- MCP 只投影这些数据，不复制完整 Session 日志，也不自建文件执行环境。

## 6. 认证与授权

ChatGPT 自定义 MCP 的受保护工具采用 OAuth 2.1 Authorization Code + PKCE（S256），并支持 Dynamic Client Registration（public client）、refresh-token rotation 和 token revocation。

### 身份来源

- 授权页复用 Harness 现有 ConnectionAuthentication，要求浏览器已经具有一个已认证的 Harness Peer。
- 用户同意后，将该 Peer 的 Principal 绑定到 OAuth grant；不创建第二套用户账号或密码系统。
- Bearer token Provider 通过 ctx.connection.authentication.register 注册，并且只对本插件的 /mcp 路径生效。
- Provider 使用 ctx.connection.createPeer({ principal }) 创建专用 Peer，interactions 设置为 none；每次 MCP 请求由 Harness WebServer authenticated admission 传递该 Peer。
- 后续如需接 CoreHub 或其他身份源，应通过 Harness AuthenticationProvider 将外部身份映射成 Principal，而不是绕开 Peer。

### OAuth 约束

- Authorization Code + PKCE，code_challenge_method=S256。
- 动态注册只接受 public client，token_endpoint_auth_method=none。
- redirect_uri 必须精确匹配已注册地址；生产使用 HTTPS，HTTP 仅允许 loopback。
- Authorization code 短时有效且只能兑换一次。
- access token 和 refresh token 只存储 SHA-256 hash，不存储明文。
- refresh token 每次刷新都轮换；支持按 client_id 撤销 grant。
- 校验 issuer、resource/audience、有效期、redirect_uri、PKCE 和 scope。
- /mcp 未认证时返回 RFC 9728 resource_metadata challenge。
- 工具级 securitySchemes 是客户端发现元数据，不代替服务端授权。每次工具执行仍需校验当前 Peer 和 scope。

当前代码已定义 mcp:health、profile:read、projects:read、sessions:read、sessions:write、tasks:read、tasks:execute、tasks:write、tasks:cancel、artifacts:read 和 offline_access。Session/Task 工具仅在宿主加载 Agent Registry、Agent Loop、Agent Preset Registry、Session Persistence、Session Data 和 FileSystem Provider 时注册。

## 7. 安全边界

- 只能访问明确登记并授权的项目。
- 所有路径操作先规范化 realpath，并检查项目目录边界；符号链接不能逃逸授权根。
- MCP 参数不能指定任意服务器路径或提升 Agent 权限。
- Agent 使用宿主 Profile 的模型、工具、sandbox 和审批配置。
- 写操作、取消、授权拒绝和产物读取必须产生审计记录。
- 输出必须有大小、分页和超时限制。
- 凭据不能进入 Session prompt、MCP 输出或普通日志。
- Host Connection trustedHosts 必须允许配置的公共 MCP 主机；公网入口必须使用 HTTPS。

## 8. 重启与恢复

Harness 重启后，已持久化的 Session 由 Harness 自己恢复。MCP 插件根据 Task 元数据重新建立任务索引，并核对 Session 状态。

OAuth clients、consents、authorization codes 和 grants 存储在 Storage Domain；明文 token 不落盘。已过期 grant 在恢复时清理。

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

当前代码包含 Cordis 插件、Streamable HTTP、OAuth 2.1 bootstrap、DCR、PKCE、refresh rotation、revocation、resource metadata、项目发现/授权，以及在宿主 Agent 服务可用时注册的 Session 创建、Agent 任务启动/查询/追加指令/取消工具。Session 访问按 principalId + projectId 持久化绑定；start_task 使用 requestId 幂等保护；未终结任务在进程重启后标记为 interrupted，不自动重放。有界增量日志、交付文件索引和受控文件读取已有实现。任务日志响应包含 nextCursor、hasMore 和 retentionGap；当前 Harness SessionData 后端不裁剪历史，retentionGap 为 false，历史读取失败时返回明确错误。MCP 写操作、取消、产物读取、OAuth client/grant 生命周期及 scope/资源授权拒绝写入独立 Storage Domain 审计表。审计仅保存操作者标识、操作名、资源 ID、结果/错误码和时间，不保存 prompt、消息正文、文件内容、宿主路径或凭据；保留最近 90 天且最多 100,000 条。本仓库已有真实 Cordis Host / Agent / Session 集成测试，使用确定性测试 LLM Adapter 验证 MCP 任务执行、日志、requestId 幂等、跨主体隔离、并发取消和重启中断恢复；这验证了 Harness 公共服务调用链，但不替代生产 Profile、真实模型/工具配置、产物文件与 ChatGPT 网页端到端验收。生产部署和 ChatGPT 产品验收仍未完成，不能将当前版本描述为完整远程控制产品。
