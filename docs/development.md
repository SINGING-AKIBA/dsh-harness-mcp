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

## 本地 MCP 协议测试

当前首个垂直切片需要一个真实 Harness WebServer：

1. 创建 Cordis Context。
2. 加载 @deepseek-ai/dsh-host-webserver，监听 127.0.0.1 的随机端口。
3. 加载本插件。
4. 使用官方 @modelcontextprotocol/client 的 Streamable HTTP transport 连接 /mcp。
5. 执行 tools/list 和 health。

测试必须验证真实 MCP 协议往返，不以直接调用 handler 函数替代。

## 分支和提交

- feat/issue-N-short-name：功能分支。
- fix/issue-N-short-name：缺陷修复。
- docs/issue-N-short-name：文档工作。
- Conventional Commits，例如 feat(mcp): add streamable HTTP endpoint。
- 每个 PR 关联对应 Issue。

## 重要限制

当前 health-only bootstrap 不包含 OAuth，也不允许访问项目或执行 Agent 任务。不要把本地协议测试通过描述成 ChatGPT 生产接入已完成。
