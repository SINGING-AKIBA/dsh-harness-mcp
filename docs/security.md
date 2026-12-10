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

ChatGPT 自定义 MCP 对受保护工具使用 OAuth 2.1。正式实现必须满足：

- MCP Protected Resource Metadata：/.well-known/oauth-protected-resource。
- Authorization Server Metadata：/.well-known/oauth-authorization-server。
- Authorization Code + PKCE，code_challenge_method=S256。
- 校验 redirect_uri、state、code_verifier、resource 参数。
- Access token 校验 issuer、audience/resource、exp/nbf 和 scope。
- 支持 refresh token 轮换与撤销；避免只签发短时 access token 而导致连接静默失效。
- 认证失败返回规范 WWW-Authenticate challenge，指向 protected-resource metadata。
- 以 tool-level _meta.securitySchemes 声明 noauth / oauth2，但服务端每次调用仍须实际授权。

首期可以先实现 DCR public client；在完整实现和验证前，不宣称支持 CIMD 或 private_key_jwt。不得将自定义 API Key 或静态 Bearer Token 当作 ChatGPT OAuth 的替代品。

身份源通过接口隔离。接入 CoreHub、外部 OIDC 或本地用户目录之前，必须确认其实际认证能力、用户唯一标识和生命周期。

## 3. Scope 与资源授权

建议 scopes：

- projects:read、projects:write
- sessions:read、sessions:write
- tasks:read、tasks:execute、tasks:write、tasks:cancel
- artifacts:read

授权分两层：

1. OAuth scope：主体是否具有调用此类工具的权限。
2. Resource policy：主体是否有权访问指定 projectId / sessionId / taskId / artifactId。

调用方不得通过参数指定 principalId、userId 或角色。服务端从已验证 token 中解析 principal。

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

- 每个任务有唯一 taskId，启动请求具备幂等键或明确的重复请求拒绝规则。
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

日志和 MCP 输出均有分页、字节数和超时上限。

## 8. 当前状态

当前首个代码切片只暴露无敏感数据的 health 工具。它不是生产安全认证方案。OAuth middleware 完成前，不得在公网开放任何项目、Session、任务或文件能力。

参考：

- https://developers.openai.com/plugins/build/auth
- https://developers.openai.com/plugins/build/mcp-server
