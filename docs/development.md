# 开发指南

## 环境

- Node.js：与当前 DeepSeek Harness 支持版本一致（首期 CI 使用 Node 24.22.3）。
- pnpm：11.7.0。
- TypeScript：严格模式。
- 模块：ESM / NodeNext。

## 命令

    pnpm install
    pnpm typecheck
    pnpm test
    pnpm build
    pnpm check

从 Git URL 安装时，包的 prepare 会生成 lib/。Bundle 通过 package.json 的 dsh.bundle.patch 声明。

## 本地测试组成

tests/support.ts 以真实公开插件组合测试宿主：

1. Storage + JSON backend + Storage Domain。
2. Harness Connection / ConnectionAuthentication。
3. Harness WebServer。
4. 本插件。

mcp.e2e.spec.ts 使用官方 MCP Client 和 Streamable HTTP transport 验证 initialize、tools/list、tools/call。

oauth.e2e.spec.ts 使用测试用 AuthenticationProvider 模拟已登录 Harness Peer，验证 DCR、授权同意、PKCE、token exchange、Bearer Peer admission、scope 检查、refresh rotation、revocation 和 OAuth metadata。audit.spec.ts 验证审计记录的持久化、结果分类和敏感内容排除。agent.integration.spec.ts 使用真实 Cordis Host、Agent Loop、Agent Preset Registry、Session Persistence 和公共 Agent/Session API，覆盖任务执行、日志、幂等、跨主体隔离、并发取消、重启恢复、交付文件读取、符号链接/目录逃逸拒绝和文件版本变化拒绝；oauth.e2e.spec.ts 通过真实 Streamable HTTP MCP Client + OAuth 调用真实 Harness Agent 任务，并验证 MCP 产物列表与读取工具。测试模型使用确定性 Adapter，不访问外部模型服务。这些测试仍不代替生产 DSH Profile、真实工具/审批配置、浏览器登录或 ChatGPT 网页产品验收。

## 分支和提交

- feat/issue-N-short-name：功能分支。
- fix/issue-N-short-name：缺陷修复。
- docs/issue-N-short-name：文档工作。
- Conventional Commits，例如 feat(mcp): add streamable HTTP endpoint。
- 每个 PR 关联对应 Issue。

## 重要限制

项目、Session、Agent 任务、日志、产物和审计已有实现代码。完整真实 Agent Host 集成测试、跨用户/项目安全测试、并发与恢复验证及 ChatGPT 网页产品验收仍未完成。不要把本地协议测试或 CI 通过描述成 ChatGPT 生产远程控制已完成。
