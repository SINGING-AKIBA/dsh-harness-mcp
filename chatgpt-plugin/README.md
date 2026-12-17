# DSH Harness ChatGPT Plugin

This package connects ChatGPT or Codex to a running DeepSeek Harness host through its remote MCP endpoint. The ZIP contains plugin metadata, MCP connection settings, and a workflow skill; it does not contain the DSH runtime.

## Download from the running Harness instance

When the DSH plugin runs with OAuth enabled, the Harness owner can download a freshly generated archive for the deployment's configured `publicBaseUrl`:

`https://<publicBaseUrl>/harness-mcp/chatgpt-plugin.zip`

Sign in to the Harness Web UI at that origin first. The endpoint is owner-only, uses GET/HEAD, and builds the MCP URL and OAuth endpoints from the live `publicBaseUrl`; no secret is included.

## Package layout

```text
.codex-plugin/plugin.json   Plugin manifest and display metadata
.mcp.json                   MCP server and OAuth connection settings
skills/dsh-agent/SKILL.md   Workflow instructions for the Harness Agent tools
README.md                   This file
```

The package uses the supported Codex compatibility layout (`.codex-plugin/plugin.json` plus `.mcp.json`). ChatGPT's plugin archive importer explicitly recognizes these paths, including `.mcp.json` and `skills/*/SKILL.md`. The manifest points to the skill directory and to the root MCP file:

```json
{
  "skills": "./skills/",
  "mcpServers": "./.mcp.json"
}
```

## Local and production configurations

The repository keeps two MCP configurations:

- `.mcp.json`: local development values for a DSH host running at `http://127.0.0.1:3080`.
- `.mcp.production.json`: HTTPS template values for a public deployment.

The local ZIP uses HTTP loopback endpoints and is only for a client running on the same machine as DSH. ChatGPT's hosted web client cannot reach `127.0.0.1`; use the production ZIP only after DSH is reachable over HTTPS and the placeholder origin is replaced.

For production, configure the DSH profile's `harness-mcp` entry with the same public origin:

```yaml
oauthEnabled: true
publicBaseUrl: https://your-domain.com
accessTokenTtlSeconds: 3600
refreshTokenTtlDays: 30
```

Also add the public host to the Host Connection `trustedHosts` outside this plugin package, and ensure the reverse proxy preserves `/mcp`, `/oauth/*`, and the `/.well-known/oauth-*` routes. The local package is not a valid public submission because it uses loopback HTTP endpoints.

## OAuth

The package uses OAuth with Dynamic Client Registration and PKCE:

- MCP server: `.../mcp`
- Authorization: `.../oauth/authorize`
- Token: `.../oauth/token`
- Registration: `.../oauth/register`
- Revocation: `.../oauth/revoke`

The manifest declares DCR using the current OpenAI auth extension shape: `auth.registrationUrl` with `client.mode: "dcr"`. No client secret, access token, or refresh token is included in the package.

The `baseScopes` list requests the full DSH tool set, including `offline_access`, so ChatGPT can use project, Session, task, and artifact tools after the user approves the Harness consent page.

## Tools and permissions

After authorization, the MCP server exposes:

`health`, `get_profile`, `list_projects`, `inspect_project`, `list_agent_presets`, `list_sessions`, `create_session`, `start_task`, `get_task_status`, `get_task_logs`, `list_task_artifacts`, `get_artifact`, `send_task_message`, `cancel_task`.

The OAuth grant uses the signed-in Harness owner identity. These tools can create real Sessions and run real Agent tasks, so only install the plugin in a ChatGPT workspace and against a Harness host you trust.

## Building the ZIP archives

From the repository root:

```powershell
pnpm chatgpt-plugin:validate
pnpm chatgpt-plugin:local
pnpm chatgpt-plugin:production
```

The production command accepts an HTTPS origin:

```powershell
node scripts/package-chatgpt-plugin.mjs production --origin https://harness.example.com
```

Outputs:

```text
dist/dsh-harness-chatgpt-plugin-local.zip
dist/dsh-harness-chatgpt-plugin-production.zip
```

Without `--origin`, the production ZIP contains `https://your-domain.com` placeholders and must not be used against a real deployment until those values are replaced.

## Import notes

1. Import the ZIP through the ChatGPT/Codex plugin import surface.
2. Open the plugin setup and complete OAuth in the browser using the Harness account that should own the Agent tasks.
3. Confirm the plugin exposes the DSH tools, then ask it to list projects as a smoke test.

The plugin has not been validated inside a real ChatGPT deployment in this repository environment. Local DSH OAuth and MCP checks are covered by the repository tests; a real ChatGPT import and task run still requires a reachable host and a final client-side check.

## References

- [Package your plugin](https://developers.openai.com/plugins/build/plugins)
- [Build skills](https://developers.openai.com/plugins/build/skills)
- [Plugin submission errors](https://developers.openai.com/plugins/deploy/submission-errors)
