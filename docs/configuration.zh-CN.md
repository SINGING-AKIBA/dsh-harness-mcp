# 配置与部署

[English](./configuration.md) | 简体中文

## 1. 前置条件

- DeepSeek Harness 版本满足 package.json 的 engines.dsh。
- 使用标准 Web Profile。
- Profile 已加载 WebServer、client-connection、storage-json 和 storage-domain。
- Harness 已配置一种浏览器身份认证 Provider，使登录后的浏览器请求能够解析为 Harness Peer。
- 如需 Session/Task 工具，Profile 还必须加载 Agent Registry、Agent Loop、Agent Default Model、Agent Preset Registry、Session Persistence、Persisted Session Data、Session Projection、System Prompt、Tools、Scope 和 FileSystem Provider。
- Agent Preset Registry 依赖 Cordis Loader / Include；同时确保 Host 提供 dsh-agent-preset-registry 声明的其他 peer services（如 dsh-settings、dsh-tools、dsh-scope、dsh-session-projection）。
- Cordis 版本必须满足 package.json 声明的 >=4.2.0-alpha.3 <5.0.0。
- 如需让 Agent 生成可读取的交付产物，Agent Preset 还应启用 Harness `dsh-tool-present` 工具；MCP 只读取其 `deliverables/presented` 事件，不会自行猜测或扫描项目文件。
- MCP 对外使用 HTTPS；内部 WebServer 可以由现有反向代理转发。反向代理还需在同一 origin 暴露 Harness Web UI 和 API，以支持浏览器登录、OAuth 授权和 owner 插件包下载。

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

OAuth 默认关闭；没有 publicBaseUrl 时不要启用。

项目来源优先使用 Harness Workspace Registry；只有 Host 未提供该服务时才使用 projectAllowlist。projectAllowlist 的 path 必须是绝对、真实存在的目录，符号链接路径会被拒绝。无论项目来源如何，非 owner 身份都必须在 projectAccess 中按 get_profile 返回的稳定 profileId 显式授权 projectId；owner 身份可访问全部已登记项目。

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

Harness owner 还可以在同一浏览器中打开 `https://<publicBaseUrl>/harness-mcp/chatgpt-plugin.zip`，下载当前部署域名生成的 ChatGPT/Codex 插件 ZIP；该入口只允许 owner 使用。插件包内容与导入说明见 [ChatGPT 插件包](./chatgpt-plugin.zh-CN.md)。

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


## 8. Nginx 反向代理示例

OAuth 授权页和插件包下载都依赖同域的 Harness 浏览器登录会话，因此公网 origin 需要能访问 Harness Web UI、API、`/mcp`、OAuth 路由和 `/harness-mcp/`。下面的示例将整站代理到 Harness，并为 `/mcp` 单独关闭缓冲。将 `127.0.0.1:PORT` 替换为现有 Harness WebServer 实际监听地址；TLS 证书由现有 Nginx/证书管理流程提供。`map` 和 `server` 配置需要放在 Nginx 的 `http {}` 上下文。

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name harness.example.com;

    # ssl_certificate /path/to/fullchain.pem;
    # ssl_certificate_key /path/to/privkey.pem;

    location = /mcp {
        proxy_pass http://127.0.0.1:PORT;
        proxy_http_version 1.1;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Real-IP $remote_addr;
    }

    location / {
        proxy_pass http://127.0.0.1:PORT;
        proxy_http_version 1.1;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

确认 Nginx 没有缓存、缓冲或改写 `/mcp` 的 Streamable HTTP 响应；OAuth、metadata 和插件包下载路径必须保留原始 URI。部署后从公网检查 `/mcp` 返回的 OAuth challenge、两个 metadata 路径，以及 owner 下载入口。

## 9. 故障排查

- **ChatGPT 连接时返回 401**：先检查 `WWW-Authenticate` 中的 `resource_metadata`，确认 OAuth discovery 可从公网访问，再完成浏览器授权。
- **授权页提示需要登录 Harness**：先在同一浏览器打开 Harness 签名 Web 入口登录，再重新发起 ChatGPT 授权。
- **OAuth 授权成功但 token 到期后失联**：检查 metadata 是否公布 `offline_access`，授权请求是否包含该 scope，以及 token endpoint 是否返回 refresh token。
- **工具列表缺少项目/Session/Task 工具**：检查 Profile 是否加载了本文件列出的 Agent、Session、Persisted Data、FileSystem 和 Agent Preset Registry 依赖；插件会在必要服务缺失时关闭这些工具。
- **项目列表为空**：确认 Workspace Registry 是否有项目；非 owner 还需在 `projectAccess` 中用 `get_profile` 返回的 profileId 授权相应 projectId。
- **产物列表为空**：确认执行任务的 Agent Preset 启用了 `dsh-tool-present`，且 Agent 实际发布了 `deliverables/presented` 事件。
- **任务状态为 interrupted**：表示 Harness 重启时无法证明任务是否完成；插件不会自动重放。检查对应 Harness Session 后，再由用户显式创建新任务。
- **工具定义变更后 ChatGPT 仍使用旧 schema**：在 ChatGPT 的插件管理界面刷新工具列表并重新检查权限。
- **插件下载入口返回 401、403 或 503**：401 表示浏览器还没有同域 Harness 登录会话，先登录 Web UI；403 表示当前账号不是 owner；503 表示 OAuth 未启用，需检查 `oauthEnabled` 和 `publicBaseUrl`。
