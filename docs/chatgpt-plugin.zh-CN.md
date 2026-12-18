# ChatGPT 插件包

[English](./chatgpt-plugin.md) | 简体中文

`chatgpt-plugin/` 是把本机 DeepSeek Harness MCP 端点交给 ChatGPT/Codex 使用的插件归档源。归档只包含清单、MCP 连接配置和使用说明，不包含 DSH Runtime、Token 或客户端密钥。

## 目录与格式

```text
chatgpt-plugin/
├── .codex-plugin/
│   └── plugin.json          # 插件清单、界面元数据
├── .mcp.json                # local：127.0.0.1:3080
├── .mcp.production.json     # production：HTTPS 占位配置
├── skills/
│   └── dsh-agent/
│       └── SKILL.md         # 调用 DSH MCP 工具的工作流
└── README.md
```

插件包采用 Codex 兼容布局：`.codex-plugin/plugin.json` 用 `mcpServers: "./.mcp.json"` 指向根目录 MCP 文件，用 `skills: "./skills/"` 指向技能目录；ChatGPT/Codex 的插件导入端可识别这种结构。

清单字段按 OpenAI 插件文档和提交错误说明校验，包括：

- `author.name`、`interface.displayName`、`interface.shortDescription`、`interface.longDescription`、`interface.developerName`
- `interface.category` 必须是允许的类别
- `interface.websiteURL` 必须是 HTTPS
- `interface.brandColor` 是六位十六进制色值且对白色满足对比度要求
- `interface.defaultPrompt` 最多 3 条、单行且每条不超过 128 字符
- `skills` 和 `mcpServers` 路径必须存在
- `skills/*/SKILL.md` 必须有匹配目录名的 frontmatter `name` 和非空 `description`

## MCP 与 OAuth

`.mcp.json` 的服务器条目使用 `type: "http"`，并声明 OpenAI MCP 认证扩展：

```json
{
  "extensions": {
    "com.openai": {
      "auth": {
        "type": "oauth",
        "authorizationUrl": "http://127.0.0.1:3080/oauth/authorize",
        "tokenUrl": "http://127.0.0.1:3080/oauth/token",
        "registrationUrl": "http://127.0.0.1:3080/oauth/register",
        "client": { "mode": "dcr" },
        "resource": "http://127.0.0.1:3080/mcp",
        "baseScopes": ["mcp:health", "profile:read", "projects:read", "sessions:read", "sessions:write", "tasks:read", "tasks:execute", "tasks:write", "tasks:cancel", "artifacts:read", "offline_access"]
      }
    }
  }
}
```

`registrationUrl` 位于 `auth` 顶层，`client` 只包含 `mode: "dcr"`，符合 OpenAI 当前的 DCR Auth 字段结构。`baseScopes` 包含 DSH 的全部受支持 scope，包括 `offline_access`，避免 ChatGPT 只拿到 `mcp:health` 而无法调用项目和任务工具。

local 配置使用 loopback HTTP，仅适用于与 DSH 同机的客户端；ChatGPT 云端或远程客户端无法访问 `127.0.0.1`。production 配置使用 HTTPS 占位域名，正式使用前必须替换成实际部署 origin，并同步配置 DSH Profile 的 `publicBaseUrl` 和 Connection `trustedHosts`。公网使用还应有 HTTPS 反向代理。

## 从 DSH 下载自动生成的 ZIP

当 DSH Profile 配置了：

```yaml
oauthEnabled: true
publicBaseUrl: https://你的域名
```

并重启 DSH 后，Harness owner 登录同域 Web UI，即可直接下载按当前部署域名生成的 ChatGPT 插件包：

```text
GET https://你的域名/harness-mcp/chatgpt-plugin.zip
```

下载入口由 `harness-mcp` 插件自身提供，不需要运行打包脚本。它在请求时读取当前插件的 `publicBaseUrl`，生成包含以下文件的 ZIP：

```text
.codex-plugin/plugin.json
.mcp.json
README.md
skills/dsh-agent/SKILL.md
```

生成的 `.mcp.json` 中，MCP URL、OAuth authorization/token/registration URL 和 resource 全部指向当前 `publicBaseUrl`，不包含仓库占位域名或任何凭据。其他用户部署自己的 DSH 并设置自己的 `publicBaseUrl` 后，下载到的就是自己域名的 ZIP。

权限和响应约定：

- 只允许 Harness owner 的已登录浏览器会话下载；未登录返回 401，已登录但不是 owner 返回 403
- 只接受 GET/HEAD；其他方法返回 405
- OAuth 未启用时 owner 请求返回 503（`oauth_disabled`）
- 模板损坏或生成失败时返回 500（`archive_generation_failed`），不返回宿主路径
- 成功响应为 `application/zip`、`Content-Disposition: attachment; filename="dsh-harness-chatgpt-plugin.zip"`、`Cache-Control: no-store`

公网访问该入口需要通过部署的 HTTPS 映射/反向代理把 `/harness-mcp/` 路径转发到 DSH。修改 `publicBaseUrl` 或更新插件后，重新登录并下载一次即可得到最新的 ZIP。

## 构建与校验

```powershell
pnpm chatgpt-plugin:validate
pnpm chatgpt-plugin:local
pnpm chatgpt-plugin:production
pnpm chatgpt-plugin:production -- --origin https://harness.example.com
```

生成文件：

```text
dist/dsh-harness-chatgpt-plugin-local.zip
dist/dsh-harness-chatgpt-plugin-production.zip
```

不传 `--origin` 时 production ZIP 保留 `https://your-domain.com` 占位符，脚本会打印警告；它不能直接连接真实服务。传 `--origin` 时脚本要求 HTTPS、不能包含凭据/路径/查询/片段，且不能是 loopback。

打包脚本会检查：

- 清单、MCP 配置、OAuth 字段和技能 frontmatter
- OAuth URL 与 MCP URL 的 origin 一致，且 `client.mode` 为 `dcr`
- 归档文件位于根目录、无 `..`、无绝对路径、无 `node_modules`、无 `.env*`
- 归档包含 `.codex-plugin/plugin.json`、`.mcp.json`、`README.md` 和 `skills/*/SKILL.md`
- 归档不包含 `.mcp.production.json` 模板
- 任何 OAuth 或 client 配置中不存在 secret/token 字段

`pnpm chatgpt-plugin:validate` 校验源文件；`local` / `production` 构建后再次校验实际 ZIP 内容。

## 使用注意

- local ZIP 仅适用于与 DSH 同机的客户端；production ZIP 需要真实 HTTPS 部署，并配置 `publicBaseUrl`、Connection `trustedHosts` 和公网可访问的反向代理
- 域名或 `publicBaseUrl` 变化后，从 DSH 重新下载 ZIP 并导入 ChatGPT/Codex，确保 MCP 和 OAuth URL 使用新域名
- 手动构建 production ZIP 时不传 `--origin` 会使用占位域名，不能连接真实服务
- ZIP 只包含清单、MCP/OAuth 配置、技能和 README，不包含 Token 或客户端密钥
- 如需提交到 OpenAI 公共插件目录，请按平台要求补充隐私政策、服务条款和图标等资源

## 参考

- [Package your plugin](https://developers.openai.com/plugins/build/plugins)
- [Build skills](https://developers.openai.com/plugins/build/skills)
- [Plugin submission errors](https://developers.openai.com/plugins/deploy/submission-errors)
- [Automatically provide submission and review information](https://developers.openai.com/plugins/deploy/submission)
