# DeepSeek Harness Remote MCP

English | [简体中文](./README.zh-CN.md)

A native Cordis plugin for DeepSeek Harness that exposes an MCP Streamable HTTP endpoint on the Harness WebServer. ChatGPT, Codex, or other MCP clients can use OAuth 2.1 to connect to Harness, inspect projects and Sessions, create Sessions, start Agent tasks, read task logs, and retrieve deliverable artifacts.

## Features

- MCP Streamable HTTP endpoint: `/mcp`
- OAuth 2.1 (Authorization Code + PKCE), Dynamic Client Registration, resource metadata, refresh token rotation, and revocation
- Project discovery; Session creation and resumption; Agent task start, status, follow-up messages, and cancellation; task logs; deliverable artifact retrieval
- Identity- and scope-based authorization; resource access and server-side writes are checked
- ChatGPT/Codex plugin ZIP generation for the configured deployment origin, downloadable only by the Harness owner
- Persistent audit records

## Requirements

- A DeepSeek Harness version that satisfies `engines.dsh` in `package.json`
- A standard Web Profile with WebServer, client-connection, storage-json, and storage-domain loaded
- A browser authentication Provider configured in Harness
- For Session/Task tools, the Profile must also load the corresponding Agent, Session, persistence, FileSystem, and Agent Preset services; see [Configuration and deployment](./docs/configuration.md) for the full dependency list
- For public use, MCP and the Harness Web UI must be reachable through the same HTTPS origin
- Node.js and pnpm versions that satisfy `engines` and `packageManager` in `package.json`

## Installation

Install into an existing DSH Profile:

```powershell
dsh plugin --profile <profile> add git+https://github.com/SINGING-AKIBA/dsh-harness-mcp.git
```

When installing from Git for the first time, pnpm may ask you to explicitly allow this package's build scripts. Allow only `@sanchuang-dev/dsh-harness-mcp`; do not allow all build scripts globally.

## Configuration

Enable OAuth and set an HTTPS origin that ChatGPT can reach:

```yaml
- id: harness-mcp
  name: '@sanchuang-dev/dsh-harness-mcp'
  config:
    oauthEnabled: true
    publicBaseUrl: 'https://harness.example.com'
    accessTokenTtlSeconds: 3600
    refreshTokenTtlDays: 30
```

Also add the public hostname to `trustedHosts` in Harness `client-connection`:

```yaml
trustedHosts:
  - harness.example.com
```

`publicBaseUrl` must be an origin without a path, query, or fragment. Public deployments must use HTTPS; development environments may use HTTP on `127.0.0.1`, `localhost`, or `::1`. OAuth is disabled by default. See [Configuration and deployment](./docs/configuration.md) for `projectAllowlist`, `projectAccess`, reverse proxy setup, and troubleshooting.

## Connect ChatGPT / Codex

1. Configure OAuth and restart DSH.
2. In the same browser, sign in to `https://<publicBaseUrl>/` as the Harness owner.
3. Download the plugin package for this deployment:

   ```text
   https://<publicBaseUrl>/harness-mcp/chatgpt-plugin.zip
   ```

   Only the Harness owner can use this endpoint. Other users configure their own `publicBaseUrl`, sign in, and download a ZIP for their own domain.
4. Import the ZIP into ChatGPT/Codex, or add a custom MCP server manually with URL `https://<publicBaseUrl>/mcp` and OAuth authentication.
5. Complete OAuth authorization, start a new conversation, and confirm that the DSH tools are available, for example by asking it to list Harness projects.

The ZIP contains the plugin manifest, MCP/OAuth configuration, skill, and README. It does not contain tokens or client secrets. See [ChatGPT plugin package](./docs/chatgpt-plugin.md) for manual build instructions and additional configuration.

## Security

- OAuth is disabled by default; before enabling it, verify HTTPS, `publicBaseUrl`, and `trustedHosts`
- The granted scopes determine what ChatGPT/Codex can do; connect only trusted ChatGPT/Codex workspaces
- Tools act as the current Harness identity to create Sessions, run Agent tasks, and read artifacts; ensure workspaces, Agent presets, and approval policies match your expectations
- Never log access tokens, refresh tokens, authorization codes, or client credentials in logs, tickets, or repositories
- Only the owner can download the plugin ZIP, and the ZIP itself contains no credentials

## Troubleshooting

- **Connection returns 401**: Confirm that the OAuth metadata and `/mcp` are publicly reachable, and complete the Harness login and OAuth authorization in the browser.
- **Tools return insufficient_scope**: Run OAuth authorization again and grant the requested scopes; clients retaining an old grant must reconnect.
- **Project list is empty**: Create a workspace in Harness first; non-owner identities also need `projectAccess` configured with the `profileId` returned by `get_profile`.
- **Some tools are missing**: Confirm that the Profile loads the Agent, Session, persistence, FileSystem, and related dependencies, and that the Agent Preset enables `dsh-tool-present`.
- **More deployment and authorization issues**: See [Configuration and deployment](./docs/configuration.md).

## Documentation

- [Configuration and deployment](./docs/configuration.md)
- [ChatGPT plugin package](./docs/chatgpt-plugin.md)
- [Repository plugin package template](./chatgpt-plugin/README.md)

## Upstream references

- [DeepSeek Harness](https://github.com/DeepSeek-AI/DeepSeek-Harness)
- [dsh-superagent-prototype](https://github.com/DeepSeek-AI/dsh-superagent-prototype)
