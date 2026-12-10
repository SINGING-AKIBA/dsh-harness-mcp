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

oauth.e2e.spec.ts 使用测试用 AuthenticationProvider 模拟已登录 Harness Peer，验证 DCR、授权同意、PKCE、token exchange、Bearer Peer admission、scope 检查、refresh rotation、revocation 和 OAuth metadata。这个测试不代替真实 DSH 浏览器登录或 ChatGPT 产品连接验收。

## 分支和提交

- feat/issue-N-short-name：功能分支。
- fix/issue-N-short-name：缺陷修复。
- docs/issue-N-short-name：文档工作。
- Conventional Commits，例如 feat(mcp): add streamable HTTP endpoint。
- 每个 PR 关联对应 Issue。

## 重要限制

当前只提供 health 和 get_profile。项目授权、Session/Agent 执行、日志和产物尚未实现。不要把本地协议测试通过描述成 ChatGPT 生产远程控制已完成。
