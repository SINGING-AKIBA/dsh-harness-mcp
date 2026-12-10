# DeepSeek Harness Remote MCP

A native Cordis plugin and remote Streamable HTTP MCP endpoint for controlling DeepSeek Harness from ChatGPT and other MCP clients.

The product goal and acceptance contract are tracked in [Epic #1](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/1).

## Project status

The repository is being initialized. The current implementation plan is tracked by:

- [#2 Architecture, task contract, and package foundation](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/2)
- [#3 Cordis plugin and Streamable HTTP endpoint](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/3)
- [#4 OAuth 2.1 and authorization scopes](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/4)
- [#5 Project discovery and filesystem isolation](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/5)
- [#6 Harness Session and Agent orchestration](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/6)
- [#7 Durable task state and restart recovery](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/7)
- [#8 Logs, artifacts, and audit](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/8)
- [#9 CI, protocol E2E, deployment, and ChatGPT acceptance](https://github.com/SINGING-AKIBA/dsh-harness-mcp/issues/9)

## Design principles

- Extend Harness through public Cordis services and lifecycle APIs.
- Use the existing Harness WebServer; register an exact `/mcp` route.
- Use MCP Streamable HTTP, not a custom JSON-RPC protocol.
- Keep Harness Session persistence as the source of truth for conversation history.
- Persist task metadata separately and never blindly replay uncertain work after restart.
- Enforce OAuth scopes, project isolation, path boundaries, and Harness-native approvals on the server.
- Treat CI as engineering evidence, not as product acceptance.

## Upstream

- [DeepSeek Harness](https://github.com/DeepSeek-AI/DeepSeek-Harness)
- [dsh-superagent-prototype](https://github.com/DeepSeek-AI/dsh-superagent-prototype) (research reference only)
