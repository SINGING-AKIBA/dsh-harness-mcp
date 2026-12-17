# 安全设计

## 1. 威胁模型

MCP 服务可以读取项目数据、创建 Agent 任务并触发工具执行，因此必须视为高权限远程控制面。不能因为调用来自 ChatGPT 或自然语言模型就默认可信。

主要风险：

- 未认证请求读取项目、Session 或产物。
- 已认证用户访问其他用户或项目的数据。
- 模型受到 prompt injection 后调用越权工具。
- 路径穿越或符号链接将文件访问带出授权目录。
- 并发请求重复启动任务或在取消时产生状态竞态。
- 重启后错误重放已产生外部副作用的任务。
- Token、密码、授权码或环境变量进入日志和模型上下文。

## 2. OAuth 2.1

当前实现：

- Authorization Code + PKCE，code_challenge_method=S256。
- Dynamic Client Registration，仅接受 public client 和 token_endpoint_auth_method=none。
- redirect_uri 精确匹配注册值；生产只允许 HTTPS，HTTP 仅允许 loopback。
- Authorization code 5 分钟有效且只能兑换一次。
- Access token 默认 1 小时；refresh token 默认 30 天并在每次刷新时轮换。
- Access/refresh token 只保存 SHA-256 hash。
- 支持 token revocation，并校验 client_id。
- Resource Indicator 必须精确匹配本 MCP endpoint。
- 提供 Authorization Server Metadata 和 RFC 9728 Protected Resource Metadata。
- /mcp 未认证时返回带 resource_metadata 的 WWW-Authenticate challenge。
- Consent 页面使用 `Referrer-Policy: same-origin`。Chromium 在 `no-referrer`
  策略下会把同源表单 POST 的 `Origin` 序列化为 `null`，被 Harness 的
  Host/Origin 防护正确拒绝；`same-origin` 不向跨源目标发送 Referer，同时保留
  表单所需的真实同源 `Origin`。CSP 仍保持严格限制，不放宽授权页。
- Consent 页面的 CSP `form-action` 保留 `'self'`，并只追加当前客户端已精确
  校验的 callback origin，因为浏览器会跨 302 redirect 检查 form-action。不得
  使用 `*` 或全局 callback 白名单；其他 CSP 指令保持不变。

浏览器兼容性验证（2026-12-11）：

- Edge 158.0.4370.61 与 Chrome 161.0.8198.0 均通过真实登录身份和标准 Consent 按钮完成授权。
- 两个浏览器均成功完成 Authorization Code 回调、Token 兑换、MCP initialize 和真实 Agent 任务。
- 此记录是人工浏览器验收证据；自动化 OAuth 回归测试仍单独运行，不能互相替代。
- 浏览器版本和人工验收结果不构成对未声明浏览器或不受支持 Node.js 运行时的兼容性承诺。

身份边界：

- 授权页复用 Harness ConnectionAuthentication 中已经登录的 Peer，不创建本地密码或平行账号。
- OAuth grant 绑定该 Peer 的 Principal。
- Bearer Provider 只对 /mcp 路径生效，不能用于其他 Harness WebServer 路由。
- OAuth Peer 使用 interactions=none。
- 工具执行仍需校验当前 Peer 和具体 scope；工具元数据不构成授权边界。

当前 scope 包含 mcp:health、profile:read、projects:read、sessions:read、sessions:write、tasks:read、tasks:execute、tasks:write、tasks:cancel、artifacts:read 和 offline_access。每次工具调用仍需同时通过 scope 与项目/Session/Task 资源授权。

OAuth 默认关闭。开启时必须设置 publicBaseUrl 为 HTTPS origin，并在 Host Connection trustedHosts 中允许该公共主机。不得将默认关闭的 health-only 模式误认为完整远程控制服务。

## 3. Scope 与资源授权

计划 scopes：

- projects:read、projects:write
- sessions:read、sessions:write
- tasks:read、tasks:execute、tasks:write、tasks:cancel
- artifacts:read

授权分两层：

1. OAuth scope：主体是否具有调用此类工具的权限。
2. Resource policy：主体是否有权访问指定 projectId / sessionId / taskId / artifactId。

调用方不得通过参数指定 principalId、userId 或角色。服务端从已验证 Peer 的 Principal 中解析身份。MCP 创建的每个 Session 都以 Storage Domain 记录 principalId + projectId + sessionId；Session 列表和后续操作必须命中这条所有权映射。没有映射的既有 Session 默认不可见，不按 Workspace 共享成员身份自动开放。

## 4. 文件系统边界

- 仅使用服务端登记的 Workspace / allowlist 项目。
- 对路径执行 realpath，验证其位于授权项目根目录内。
- 拒绝 ..、绝对路径替换、Windows drive-relative path 和符号链接逃逸。
- 不允许 MCP 参数覆盖 Agent 的 cwd 或 permission mode。
- 不接受任意 shell 命令作为通用工具。
- 文件读取限制大小、MIME、超时和返回字节数。

## 5. Harness 执行策略

Agent 继承宿主 Profile 的 model、preset、tool registry、sandbox 和 approval policy。

MCP 的工具注解只帮助 ChatGPT 识别操作性质，不构成权限边界。高风险写操作仍须由 Harness 原生审批机制和服务端 policy 决定。

## 6. 任务安全与恢复

- 每个任务有唯一 taskId；start_task 必须提供 UUID requestId，服务端保存请求内容指纹。同一主体以相同 requestId 重试时返回原 task，不重复派发；相同 requestId 对应不同内容时拒绝。
- 同一 Session 的任务串行化。
- 取消请求与任务完成必须有单一终态决策。
- 重启后不自动重放无法证明未产生副作用的任务。
- 状态不确定时标记 interrupted/unknown，要求显式处理。

## 7. 审计与日志

记录操作者、操作、资源 ID、时间、结果和拒绝原因。禁止记录：

- access token / refresh token
- authorization code / PKCE verifier
- 密码、私钥、客户端断言
- 完整环境变量和其他凭据
- 未经必要性审查的文件内容

日志和 MCP 输出均有分页、字节数和超时上限。任务日志响应显式返回 retentionGap；当前 Harness SessionData 后端提供连续完整事件日志且未配置历史裁剪，因此当前实现返回 false，读取失败则返回明确错误。\n\n审计记录持久化于独立 Storage Domain，覆盖 MCP 写操作、取消、产物读取、OAuth client/grant 生命周期，以及 scope/资源授权拒绝。审计只记录 actor profile ID、操作名、资源 ID、结果/错误码与时间；不记录 prompt、消息正文、文件内容、宿主路径、access/refresh token 或授权码。记录保留最近 90 天且最多 100,000 条。

## 8. 当前状态

OAuth bootstrap 已有本地端到端测试，覆盖 DCR、PKCE、授权同意、MCP bearer admission、scope 检查、refresh rotation 和 revocation。项目工具及条件启用的 Session/Task 工具均在服务端执行资源授权，Session 所有权按 principal 持久化。任务日志仅输出有界事件摘要，省略原始工具参数与工具输出，并对文本凭据进行常见格式脱敏。产物仅来自 Agent 显式 `deliverables/presented` 事件；读取时重新验证项目目录包含关系、拒绝符号链接和非普通文件、检查文件版本，并限制为文本 128 KiB、二进制 32 KiB。持久化审计已接入 MCP 工具和 OAuth client/grant 操作；真实 Cordis Host / Agent / Session 集成测试已覆盖任务执行、日志、幂等、跨主体隔离、并发取消和重启恢复；但仍需验证生产 Profile 的工具审批策略、真实产物文件访问、更多跨项目/路径攻击用例，以及部署 Host 登录和 ChatGPT 网页端 OAuth 产品验收。

参考：

- https://developers.openai.com/plugins/build/auth
- https://developers.openai.com/plugins/build/mcp-server
