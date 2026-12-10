# 配置与部署

## 1. 前置条件

- DeepSeek Harness 版本满足 package.json 的 engines.dsh。
- 使用标准 Web Profile。
- Profile 已加载 WebServer、client-connection、storage-json 和 storage-domain。
- Harness 已配置一种浏览器身份认证 Provider，使登录后的浏览器请求能够解析为 Harness Peer。
- 如需 Session/Task 工具，Profile 还必须加载 Agent Registry、Agent Loop、Agent Default Model、Agent Preset Registry、Session Persistence、Persisted Session Data、Session Projection、System Prompt、Tools、Scope 和 FileSystem Provider。
- Agent Preset Registry 依赖 Cordis Loader / Include；同时确保 Host 提供 dsh-agent-preset-registry 声明的其他 peer services（如 dsh-settings、dsh-tools、dsh-scope、dsh-session-projection）。
- Cordis 版本必须满足 package.json 声明的 >=4.2.0-alpha.3 <5.0.0。
- 如需让 Agent 生成可读取的交付产物，Agent Preset 还应启用 Harness `dsh-tool-present` 工具；MCP 只读取其 `deliverables/presented` 事件，不会自行猜测或扫描项目文件。
- MCP 对外使用 HTTPS；内部 WebServer 可以由现有反向代理转发。

插件不安装第二套 Storage backend，也不创建本地用户账号。

## 2. 启用 OAuth

在目标 Profile 的插件配置中启用 OAuth：

    - id: harness-mcp
      name: '@sanchuang-dev/dsh-harness-mcp'
      config:
        oauthEnabled: true
        publicBaseUrl: 'https://harness.example.com'
        accessTokenTtlSeconds: 3600
        refreshTokenTtlDays: 30
        # Only used when the Host does not provide WorkspaceRegistry.
        projectAllowlist: []
        # Non-owner grants. profileId is returned by get_profile.
        projectAccess:
          - profileId: 'dsh-REPLACE_WITH_PROFILE_ID'
            projectIds:
              - 'REPLACE_WITH_WORKSPACE_ID'

publicBaseUrl 必须是对 ChatGPT 可访问的 HTTPS origin，不带路径、query 或 fragment。开发环境可以使用 localhost / 127.0.0.1 / ::1 的 HTTP origin。

OAuth 默认关闭；没有 publicBaseUrl 时不要启用。\n\n项目来源优先使用 Harness Workspace Registry；只有 Host 未提供该服务时才使用 projectAllowlist。projectAllowlist 的 path 必须是绝对、真实存在的目录，符号链接路径会被拒绝。无论项目来源如何，非 owner 身份都必须在 projectAccess 中按 get_profile 返回的稳定 profileId 显式授权 projectId；owner 身份可访问全部已登记项目。

## 3. Host Connection 信任配置

在现有 client-connection 插件配置中，将公共 MCP 主机加入 trustedHosts。不要在 Profile 中重复添加第二个 client-connection 插件。

示意：

    trustedHosts:
      - harness.example.com

如果反向代理会转发 Origin，还应根据实际部署策略允许预期的客户端来源。保持其他未使用的主机和来源不在 allowlist 中。

## 4. 浏览器授权

OAuth 授权页复用 Harness 当前登录身份，不会另外要求一套 MCP 密码：

1. 在同一个浏览器中打开 Harness 的签名 Web 入口并完成登录。
2. 在 ChatGPT 网页打开 **Plugins**，选择 **+ → Add custom MCP server**。
3. 填写名称，Connection 填写 `https://harness.example.com/mcp`，Authentication 选择 OAuth。
4. 阅读风险提示并确认，选择 **Create as a plugin**，检查扫描出的工具和权限。
5. ChatGPT 通过 OAuth metadata 发现 Authorization Server 和 Protected Resource；浏览器打开 Harness 授权页后，检查客户端名称和请求 scope 并确认授权。
6. 新建对话，在输入框输入 `@` 并选择该插件，验证工具调用；重要写操作可能会由 ChatGPT 请求确认。

OpenAI 当前帮助文档将自定义 MCP 服务器连接列为 ChatGPT Business、Enterprise 和 Edu 网页版功能；Plus 个人账户若没有 **Add custom MCP server** 入口，通常是套餐/工作区权限限制，而不是本 MCP 服务端故障。以当前账户 UI 和工作区管理员策略为准。

当前可用工具及 scope：

| 工具 | Scope |
|---|---|
| health | mcp:health |
| get_profile | profile:read |
| list_projects / inspect_project | projects:read |
| list_agent_presets / list_sessions | sessions:read |
| create_session | sessions:write |
| start_task | tasks:execute（必须提供 UUID requestId） |
| get_task_status / get_task_logs | tasks:read |
| list_task_artifacts / get_artifact | artifacts:read |
| send_task_message | tasks:write |
| cancel_task | tasks:cancel |

审计记录由插件写入 Harness Storage Domain，保留最近 90 天且最多 100,000 条；不会保存任务 prompt、消息正文、文件内容或 OAuth 凭据。

## 5. ChatGPT 端连接资格

请先确认当前 ChatGPT 账户/工作区允许创建自定义 MCP 连接。OpenAI 帮助文档：[Connecting custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)。该文档当前列出的可用套餐为 Business、Enterprise/Edu；Plus 个人账户若没有自定义 MCP 入口，需先解决账户或工作区权限。

OAuth discovery 会公布 `offline_access` 和 refresh-token 支持，避免 access token 到期后无法续期。

## 6. OAuth 端点

- MCP resource：/mcp
- Authorization Server Metadata：/.well-known/oauth-authorization-server
- Protected Resource Metadata：/.well-known/oauth-protected-resource/mcp
- Dynamic Client Registration：/oauth/register
- Authorization：/oauth/authorize
- Token：/oauth/token
- Revocation：/oauth/revoke

## 7. 安全要求

- 公网必须使用 TLS。
- 不要把 access token、refresh token 或授权码写入日志、工单或配置文件。
- 不要在 OAuth 完成前开放项目、Session、任务或文件工具。
- 仅开放明确需要的 Host Connection trustedHosts。
- 当前 OAuth E2E 使用测试身份 Provider；部署后还必须用真实 Harness 登录和 ChatGPT 完成产品验收。
