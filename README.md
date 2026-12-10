# DeepSeek Harness Remote MCP

一个面向 DeepSeek Harness 的原生 Cordis 插件，在 Harness 已有 WebServer 上提供远程 MCP Streamable HTTP endpoint，让 ChatGPT 网页和其他 MCP 客户端能够安全地调用 Harness 能力。

项目总目标和验收标准见 [Epic #1](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/1)。

## 当前进度

- [x] 建立 GitHub Issues 与阶段任务。
- [x] 定义任务契约、架构和安全边界。
- [x] 初始化 ESM / TypeScript / pnpm 工程。
- [x] 实现 Cordis 插件和 /mcp Streamable HTTP 路由。
- [x] 实现 bootstrap health 工具及真实 MCP 协议 E2E。
- [x] 实现 OAuth 2.1 Authorization Code + PKCE、DCR、resource metadata、refresh rotation 和 revocation。
- [x] 复用 Harness ConnectionAuthentication / Peer 作为 OAuth 身份边界。
- [x] 增加 OAuth 流程与 Bearer MCP 调用 E2E。
- [ ] 项目授权和目录隔离（[#5](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/5)）。
- [ ] Harness Session / Agent 任务编排（[#6](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/6)）。
- [ ] 持久化任务状态和重启恢复（[#7](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/7)）。
- [ ] 日志、产物和审计（[#8](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/8)）。
- [ ] 完整部署和 ChatGPT 产品验收（[#9](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/9)）。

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

    dsh plugin --profile web add git+https://github.com/SINGING-AKIBA/dsh-harness-mcp.git

Bundle 会将插件行插入目标 Profile。插件依赖目标 Profile 已加载 Harness WebServer、Connection 和 Storage Domain。

OAuth 配置和部署步骤见 [配置与部署](./docs/configuration.md)。

## 当前安全状态

OAuth 默认关闭。启用时必须配置 publicBaseUrl 和 Host Connection trustedHosts，并使用 HTTPS。当前仅开放 health 和 get_profile；项目、Session、Agent 任务、日志和文件工具尚未交付，因此还不是完整远程控制产品。

## 上游参考

- [DeepSeek Harness](https://github.com/DeepSeek-AI/DeepSeek-Harness)
- [dsh-superagent-prototype](https://github.com/DeepSeek-AI/dsh-superagent-prototype)（仅研究参考，不作为生产实现）
