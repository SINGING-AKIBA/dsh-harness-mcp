# Configuration and deployment

English | [简体中文](./configuration.zh-CN.md)

## 1. Prerequisites

- The DeepSeek Harness version satisfies `engines.dsh` in `package.json`.
- A standard Web Profile is used.
- The Profile has loaded WebServer, client-connection, storage-json, and storage-domain.
- Harness has a browser identity authentication Provider configured so that requests from a signed-in browser resolve to a Harness Peer.
- If you need Session/Task tools, the Profile must also load Agent Registry, Agent Loop, Agent Default Model, Agent Preset Registry, Session Persistence, Persisted Session Data, Session Projection, System Prompt, Tools, Scope, and a FileSystem Provider.
- Agent Preset Registry depends on Cordis Loader / Include; also ensure the Host provides the other peer services declared by dsh-agent-preset-registry (such as dsh-settings, dsh-tools, dsh-scope, and dsh-session-projection).
- The Cordis version must satisfy the range declared in `package.json`: `>=4.2.0-alpha.3 <5.0.0`.
- To let an Agent produce deliverable artifacts that MCP can read, the Agent Preset should also enable the Harness `dsh-tool-present` tool. MCP only reads its `deliverables/presented` events and does not guess or scan project files.
- MCP is served over HTTPS; an existing reverse proxy may forward to the internal WebServer. The reverse proxy must also expose the Harness Web UI and API on the same origin to support browser login, OAuth consent, and owner plugin package downloads.

The plugin does not install a second Storage backend or create local user accounts.

## 2. Enable OAuth

Enable OAuth in the plugin configuration of the target Profile:

```yaml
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
```

`publicBaseUrl` must be an HTTPS origin reachable by ChatGPT, with no path, query, or fragment. Development environments may use `localhost`, `127.0.0.1`, or `::1` HTTP origins.

OAuth is disabled by default; do not enable it without a `publicBaseUrl`.

The primary project source is the Harness Workspace Registry; `projectAllowlist` is used only when the Host does not provide that service. A path in `projectAllowlist` must be an absolute, real, existing directory; symlink paths are rejected. Regardless of the project source, non-owner identities must explicitly be granted a `projectId` in `projectAccess` using the stable `profileId` returned by `get_profile`; owner identities can access every registered project.

## 3. Host Connection trust configuration

In the existing client-connection plugin configuration, add the public MCP host to `trustedHosts`. Do not add a second client-connection plugin to the Profile.

Example:

```yaml
trustedHosts:
  - harness.example.com
```

If the reverse proxy forwards Origin headers, also allow the expected client origins according to the deployment policy. Keep other unused hosts and origins out of the allowlist.

## 4. Browser authorization

The OAuth consent page reuses the current Harness login identity and does not require a separate MCP password:

1. Open the signed Harness Web entry in the same browser and sign in.
2. In ChatGPT on the web, open **Plugins** and choose **+ → Add custom MCP server**.
3. Enter a name, set Connection to `https://harness.example.com/mcp`, and set Authentication to OAuth.
4. Read and confirm the risk notice, choose **Create as a plugin**, and review the discovered tools and permissions.
5. ChatGPT discovers the Authorization Server and Protected Resource through OAuth metadata. When the browser opens the Harness consent page, review the client name and requested scopes, then authorize.
6. Start a new conversation, type `@` in the message box, and select the plugin to verify tool calls; ChatGPT may ask for confirmation on important write operations.

The Harness owner can also open `https://<publicBaseUrl>/harness-mcp/chatgpt-plugin.zip` in the same browser to download the ChatGPT/Codex plugin ZIP generated for the deployment domain; only the owner can use this endpoint. See [ChatGPT plugin package](./chatgpt-plugin.md) for the package contents and import instructions.

OpenAI's current help documentation lists custom MCP server connections as a ChatGPT Business, Enterprise, and Edu web feature. If a personal Plus account does not show the **Add custom MCP server** entry point, this is usually a plan or workspace permission limitation, not a failure of this MCP server. Follow the current account UI and workspace administrator policy.

The available tools and scopes are:

| Tool | Scope |
|---|---|
| health | mcp:health |
| get_profile | profile:read |
| list_projects / inspect_project | projects:read |
| list_agent_presets / list_sessions | sessions:read |
| create_session | sessions:write |
| start_task | tasks:execute (a UUID requestId is required) |
| get_task_status / get_task_logs | tasks:read |
| list_task_artifacts / get_artifact | artifacts:read |
| send_task_message | tasks:write |
| cancel_task | tasks:cancel |

The plugin writes audit records to Harness Storage Domain, retaining the most recent 90 days and at most 100,000 records. It does not store task prompts, message bodies, file contents, or OAuth credentials.

## 5. ChatGPT connection eligibility

First confirm that the current ChatGPT account or workspace allows custom MCP connections. OpenAI help: [Connecting custom MCP servers in ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt). The document currently lists Business, Enterprise/Edu as supported plans; if a Plus personal account does not have the custom MCP entry point, resolve the account or workspace permission first.

OAuth discovery advertises `offline_access` and refresh-token support so an access token can be renewed after it expires.

## 6. OAuth endpoints

- MCP resource: `/mcp`
- Authorization Server Metadata: `/.well-known/oauth-authorization-server`
- Protected Resource Metadata: `/.well-known/oauth-protected-resource/mcp`
- Dynamic Client Registration: `/oauth/register`
- Authorization: `/oauth/authorize`
- Token: `/oauth/token`
- Revocation: `/oauth/revoke`

## 7. Security requirements

- The public origin must use TLS.
- Do not write access tokens, refresh tokens, or authorization codes to logs, tickets, or configuration files.
- Do not expose project, Session, task, or file tools before OAuth is complete.
- Allow only the Host Connection `trustedHosts` that are explicitly required.

## 8. Nginx reverse proxy example

The OAuth consent page and plugin package download both depend on a browser login session for Harness on the same origin, so the public origin must expose the Harness Web UI, API, `/mcp`, OAuth routes, and `/harness-mcp/`. The example below proxies the entire site to Harness and disables buffering for `/mcp` only. Replace `127.0.0.1:PORT` with the actual listen address of the existing Harness WebServer; TLS certificates are provided by the existing Nginx/certificate management process. The `map` and `server` configuration must be placed in Nginx's `http {}` context.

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

Confirm that Nginx does not cache, buffer, or rewrite `/mcp` Streamable HTTP responses; OAuth, metadata, and plugin package download paths must preserve the original URI. After deployment, check from the public network that `/mcp` returns the OAuth challenge, that both metadata paths respond, and that the owner download endpoint works.

## 9. Troubleshooting

- **ChatGPT connection returns 401**: Check `resource_metadata` in `WWW-Authenticate`, confirm that OAuth discovery is publicly reachable, and then complete browser authorization.
- **The consent page asks you to sign in to Harness**: Open the signed Harness Web entry in the same browser, sign in, and start ChatGPT authorization again.
- **OAuth succeeds but the connection fails when the token expires**: Check that metadata advertises `offline_access`, that the authorization request includes that scope, and that the token endpoint returns a refresh token.
- **Project/Session/Task tools are missing**: Check that the Profile loads the Agent, Session, Persisted Data, FileSystem, and Agent Preset Registry dependencies listed in this document; the plugin disables these tools when required services are missing.
- **Project list is empty**: Confirm that Workspace Registry contains projects; non-owner identities must also be granted the relevant `projectId` in `projectAccess` using the `profileId` returned by `get_profile`.
- **Artifact list is empty**: Confirm that the Agent Preset running the task enables `dsh-tool-present` and that the Agent actually published `deliverables/presented` events.
- **Task status is interrupted**: Harness could not prove whether the task completed when it restarted; the plugin does not replay it automatically. Inspect the corresponding Harness Session and then create a new task explicitly.
- **ChatGPT still uses an old schema after a tool definition changes**: Refresh the tool list and review permissions in ChatGPT's plugin management interface.
- **Plugin download returns 401, 403, or 503**: 401 means the browser has no Harness login session for that origin; sign in to the Web UI first. 403 means the current account is not the owner. 503 means OAuth is not enabled; check `oauthEnabled` and `publicBaseUrl`.
