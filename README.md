# DeepSeek Harness Remote MCP

一个面向 DeepSeek Harness 的原生 Cordis 插件，在 Harness 已有 WebServer 上提供远程 MCP Streamable HTTP endpoint，让 ChatGPT 网页和其他 MCP 客户端能够安全地调用 Harness 能力。

项目总目标和验收标准见 [Epic #1](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/1)。

## 当前进度

- [x] 建立 GitHub Issues、任务契约、架构与安全边界。
- [x] 初始化 ESM / TypeScript / pnpm 工程及 DSH Bundle。
- [x] 实现 Cordis 插件、Harness WebServer 的 /mcp Streamable HTTP endpoint。
- [x] 实现 OAuth 2.1 Authorization Code + PKCE、DCR、resource metadata、refresh rotation 和 revocation。
- [x] 实现项目发现、授权和目录边界校验（[#5](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/5)）。
- [x] 实现 Harness Session 创建/恢复及 Agent 异步任务编排代码（[#6](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/6)）。
- [x] 实现任务元数据持久化、requestId 幂等和重启中断恢复（[#7](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/7)）。
- [x] 实现有界任务日志、受控产物读取和持久化审计（[#8](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/8)）。
- [x] 增加真实 Cordis Host / Agent / Session 集成测试，覆盖真实 MCP 任务执行、日志、requestId 幂等、跨主体隔离、并发取消和重启中断恢复。
- [ ] 完成生产 Harness Profile 部署验证、完整安全/产物测试，以及 ChatGPT 网页 OAuth 连接和真实项目任务产品验收（[#9](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/9)）。

当前开发 PR：[PR #10](https://github.com/SINGING-AKIBA/dsh-harness-mcp/pull/10)（Draft）。代码实现进度不代表产品验收完成。
## 架构原则

- 通过 Harness 公共 Cordis 服务扩展，不复制 Agent Runtime。
- 复用 Harness WebServer，注册精确 /mcp 路由，不另起 HTTP Listener。
- 使用官方 MCP SDK 和 Streamable HTTP，不实现自定义 JSON-RPC。
- OAuth 复用 Harness ConnectionAuthentication 和 Peer，不创建第二套用户系统。
- Harness Session Persistence 是会话历史唯一真相源。
- Workspace Registry 是项目和会话分组的唯一真相源。
- Task 元数据独立持久化；不复制完整 Session 日志。
- 每个请求在服务端验证身份、scope 和资源权限。
- 不绕过 Harness sandbox、permission preset 和 approval policy。
- 重启时不自动重放结果未知的任务。

## 开发

环境版本跟随当前 DeepSeek Harness：

- Node.js 24.22.3
- pnpm 11.7.0

    pnpm install
    pnpm check

## 安装

本项目以 DSH Bundle 发布。安装到已有 Web Profile 时，使用 DSH 插件管理命令；私有仓库安装需要当前机器已具备 GitHub 访问权限：

    dsh plugin --profile <profile> add git+https://github.com/SINGING-AKIBA/dsh-harness-mcp.git

Bundle 会将插件行插入目标 Profile。仓库为公开 GitHub 仓库，通常无需 GitHub 凭据。首次从 Git 安装时，DSH/pnpm 可能要求显式批准本包的 prepare/build 脚本；只允许该包并按 CLI 提示添加到 Profile 的 pnpm-workspace.yaml allowBuilds，不要全局放开所有构建脚本。插件依赖目标 Profile 已加载 Harness WebServer、Connection 和 Storage Domain。

OAuth 配置和部署步骤见 [配置与部署](./docs/configuration.md)。 ChatGPT 自定义 MCP 的套餐/工作区资格也在该文档中说明；当前 OpenAI 帮助文档列出 Business、Enterprise/Edu 网页版支持。

## ChatGPT 插件包

仓库内的 `chatgpt-plugin/` 是可导入的 ChatGPT/Codex 插件包（`.codex-plugin/plugin.json`、`.mcp.json`、`skills/dsh-agent/SKILL.md`）。构建和导入说明见 [ChatGPT 插件包](./docs/chatgpt-plugin.md)：

    pnpm chatgpt-plugin:validate
    pnpm chatgpt-plugin:local
    pnpm chatgpt-plugin:production -- --origin https://harness.example.com

构建生成 `dist/dsh-harness-chatgpt-plugin-local.zip` 和 `dist/dsh-harness-chatgpt-plugin-production.zip`。本地包只能连接同机 `127.0.0.1:3080` 的 DSH；公网使用前必须部署 HTTPS、配置 `publicBaseUrl` 和 Connection `trustedHosts`，并在实际 ChatGPT 客户端完成导入和任务验收。

配置 `oauthEnabled: true` 和本部署的 `publicBaseUrl` 后，也可以用 owner 登录 Harness Web UI，访问 `https://<publicBaseUrl>/harness-mcp/chatgpt-plugin.zip`，由 `harness-mcp` 插件按当前域名即时生成并下载自己的 ChatGPT 插件 ZIP；未登录返回 401，非 owner 返回 403。每个部署只需下载自己的 ZIP。

## 当前安全状态

OAuth 默认关闭。启用时必须配置 publicBaseUrl 和 Host Connection trustedHosts，并使用 HTTPS。当前已通过真实 Cordis Host / Agent / Session 集成测试，覆盖任务执行、日志、幂等、跨主体隔离、取消、重启恢复和产物路径边界；但生产 Harness Profile 登录、真实工具/审批策略及 ChatGPT 网页端到端验收尚未完成，因此目前仍不能作为已验收的生产远程控制服务。

## 上游参考

- [DeepSeek Harness](https://github.com/DeepSeek-AI/DeepSeek-Harness)
- [dsh-superagent-prototype](https://github.com/DeepSeek-AI/dsh-superagent-prototype)（仅研究参考，不作为生产实现）
