# DeepSeek Harness Remote MCP

[English](./README.md) | 简体中文

一个 DeepSeek Harness 原生 Cordis 插件，通过 Harness WebServer 提供 MCP Streamable HTTP endpoint。ChatGPT、Codex 或其他 MCP 客户端可以使用 OAuth 2.1 连接 Harness，查看项目与 Session，创建 Session、启动 Agent 任务、读取任务日志和交付产物。

## 功能

- MCP Streamable HTTP endpoint：`/mcp`
- OAuth 2.1（Authorization Code + PKCE）、Dynamic Client Registration、resource metadata、refresh token rotation 和 revocation
- 项目发现、Session 创建与恢复、Agent 任务启动/查询/追加消息/取消、任务日志和交付产物读取
- 按身份和 scope 授权，资源访问和服务端写操作都会校验
- 按当前部署域名生成 ChatGPT/Codex 插件 ZIP，并只允许 Harness owner 下载
- 持久化审计记录

## 前置条件

- DeepSeek Harness 版本满足 `package.json` 的 `engines.dsh` 要求
- 标准 Web Profile 已加载 WebServer、client-connection、storage-json 和 storage-domain
- Harness 已配置可用的浏览器登录认证 Provider
- 使用 Session/Task 工具时，Profile 还需要加载对应的 Agent、Session、持久化、FileSystem 和 Agent Preset 服务；完整依赖见 [配置与部署](./docs/configuration.zh-CN.md)
- 公网使用时，MCP 和 Harness Web UI 需要通过同一个 HTTPS origin 访问
- Node.js 和 pnpm 满足 `package.json` 的 engines 和 packageManager 要求

## 安装

在现有 DSH Profile 中安装：

```powershell
dsh plugin --profile <profile> add git+https://github.com/SINGING-AKIBA/dsh-harness-mcp.git
```

首次从 Git 安装时，pnpm 可能需要显式允许本包的构建脚本；只允许 `@sanchuang-dev/dsh-harness-mcp`，不要全局放开所有构建脚本。

## 配置

至少需要启用 OAuth，并配置 ChatGPT 能访问的 HTTPS origin：

```yaml
- id: harness-mcp
  name: '@sanchuang-dev/dsh-harness-mcp'
  config:
    oauthEnabled: true
    publicBaseUrl: 'https://harness.example.com'
    accessTokenTtlSeconds: 3600
    refreshTokenTtlDays: 30
```

同时把公共主机名加入 Harness `client-connection` 的 `trustedHosts`：

```yaml
trustedHosts:
  - harness.example.com
```

`publicBaseUrl` 必须是不带路径、query 或 fragment 的 origin；公网使用必须为 HTTPS，开发环境可以使用 `127.0.0.1`、`localhost` 或 `::1` 的 HTTP。OAuth 默认关闭。`projectAllowlist`、`projectAccess`、反向代理和故障排查见 [配置与部署](./docs/configuration.zh-CN.md)。

## 连接 ChatGPT / Codex

1. 完成 OAuth 配置并重启 DSH。
2. 在同一浏览器中以 Harness owner 登录 `https://<publicBaseUrl>/`。
3. 下载当前部署域名专用的插件包：

   ```text
   https://<publicBaseUrl>/harness-mcp/chatgpt-plugin.zip
   ```

   该入口仅 Harness owner 可用；其他用户配置自己的 `publicBaseUrl` 并登录后，下载自己域名的 ZIP。
4. 在 ChatGPT/Codex 中导入 ZIP，或手动添加自定义 MCP 服务器：URL 填 `https://<publicBaseUrl>/mcp`，认证方式选 OAuth。
5. 完成 OAuth 授权后，新建对话并确认能看到 DSH 工具，例如请求列出 Harness 项目。

ZIP 包含插件清单、MCP/OAuth 配置、技能和 README，不包含 Token 或客户端密钥。手工构建说明和更多配置见 [ChatGPT 插件包](./docs/chatgpt-plugin.zh-CN.md)。

## 安全

- OAuth 默认关闭；启用前确保 HTTPS、`publicBaseUrl` 和 `trustedHosts` 配置正确
- 授权 scope 决定 ChatGPT/Codex 可以执行的操作；只连接可信的 ChatGPT/Codex 工作区
- 工具会以当前 Harness 身份创建 Session、运行 Agent 任务和读取产物，请确保工作区、Agent preset 与审批策略符合预期
- 不要把 access token、refresh token、授权码或客户端凭据写入日志、工单或仓库
- 插件 ZIP 下载仅 owner 可用，ZIP 本身不包含凭据

## 常见问题

- **连接返回 401**：确认公网能访问 OAuth metadata 和 `/mcp`，并在浏览器完成 Harness 登录与 OAuth 授权。
- **工具返回 insufficient_scope**：重新走一次 OAuth 授权并允许所请求的 scope；长期保留旧授权的客户端需要重新连接。
- **项目列表为空**：先在 Harness 中创建工作区；非 owner 还需要通过 `get_profile` 返回的 `profileId` 配置 `projectAccess`。
- **部分工具未出现**：确认 Profile 加载了 Agent、Session、持久化、FileSystem 等依赖，且 Agent Preset 启用了 `dsh-tool-present`。
- **更多部署和授权问题**：见 [配置与部署](./docs/configuration.zh-CN.md)。

## 文档

- [配置与部署](./docs/configuration.zh-CN.md)
- [ChatGPT 插件包](./docs/chatgpt-plugin.zh-CN.md)
- [仓库内插件包模板](./chatgpt-plugin/README.md)

## 上游参考

- [DeepSeek Harness](https://github.com/DeepSeek-AI/DeepSeek-Harness)
- [dsh-superagent-prototype](https://github.com/DeepSeek-AI/dsh-superagent-prototype)
