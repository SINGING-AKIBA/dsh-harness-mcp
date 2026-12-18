# ChatGPT plugin package

English | [简体中文](./chatgpt-plugin.zh-CN.md)

`chatgpt-plugin/` is the plugin archive source for exposing the local DeepSeek Harness MCP endpoint to ChatGPT/Codex. The archive contains only the manifest, MCP connection configuration, and instructions; it does not contain the DSH runtime, tokens, or client secrets.

## Layout

```text
chatgpt-plugin/
├── .codex-plugin/
│   └── plugin.json          # Plugin manifest and interface metadata
├── .mcp.json                # local: 127.0.0.1:3080
├── .mcp.production.json     # production: HTTPS placeholder configuration
├── skills/
│   └── dsh-agent/
│       └── SKILL.md         # Workflow for calling DSH MCP tools
└── README.md
```

The plugin package uses the Codex-compatible layout: `.codex-plugin/plugin.json` points `mcpServers` to `"./.mcp.json"` at the root and `skills` to `"./skills/"`; the ChatGPT/Codex plugin import surface recognizes this structure.

Manifest fields are validated against the OpenAI plugin documentation and submission error guidance, including:

- `author.name`, `interface.displayName`, `interface.shortDescription`, `interface.longDescription`, `interface.developerName`
- `interface.category` must be an allowed category
- `interface.websiteURL` must use HTTPS
- `interface.brandColor` is a six-digit hexadecimal color that meets contrast requirements against white
- `interface.defaultPrompt` has at most 3 entries, each on a single line and at most 128 characters
- `skills` and `mcpServers` paths must exist
- `skills/*/SKILL.md` must have a frontmatter `name` matching the directory name and a non-empty `description`

## MCP and OAuth

The server entry in `.mcp.json` uses `type: "http"` and declares the OpenAI MCP authentication extension:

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

`registrationUrl` is at the top level of `auth`, and `client` contains only `mode: "dcr"`, matching OpenAI's current DCR Auth field structure. `baseScopes` contains all scopes supported by DSH, including `offline_access`, so ChatGPT does not receive only `mcp:health` and fail to call project and task tools.

The local configuration uses loopback HTTP and is intended only for clients on the same machine as DSH; cloud or remote clients cannot reach `127.0.0.1`. The production configuration uses an HTTPS placeholder domain. Before use, replace it with the actual deployment origin and update the DSH Profile `publicBaseUrl` and Connection `trustedHosts`. Public use also requires an HTTPS reverse proxy.

## Download the auto-generated ZIP from DSH

When the DSH Profile configures:

```yaml
oauthEnabled: true
publicBaseUrl: https://your-domain
```

and DSH is restarted, the Harness owner can sign in to the Web UI on the same origin and download the ChatGPT plugin package generated for the current deployment domain:

```text
GET https://your-domain/harness-mcp/chatgpt-plugin.zip
```

The download endpoint is provided by the `harness-mcp` plugin itself; no packaging script is required. On each request it reads the plugin's current `publicBaseUrl` and generates a ZIP containing:

```text
.codex-plugin/plugin.json
.mcp.json
README.md
skills/dsh-agent/SKILL.md
```

In the generated `.mcp.json`, the MCP URL, OAuth authorization/token/registration URLs, and resource all point to the current `publicBaseUrl`. It contains no repository placeholder domain or credentials. Other users who deploy their own DSH and set their own `publicBaseUrl` download a ZIP for their own domain.

Permissions and response contract:

- Only an authenticated browser session for the Harness owner can download; unauthenticated requests return 401, and signed-in non-owners return 403
- Only GET and HEAD are accepted; other methods return 405
- When OAuth is disabled, an owner request returns 503 (`oauth_disabled`)
- If the template is damaged or generation fails, the endpoint returns 500 (`archive_generation_failed`) without exposing host paths
- Success responses use `application/zip`, `Content-Disposition: attachment; filename="dsh-harness-chatgpt-plugin.zip"`, and `Cache-Control: no-store`

To make this endpoint publicly reachable, the deployment's HTTPS mapping or reverse proxy must forward `/harness-mcp/` to DSH. After changing `publicBaseUrl` or updating the plugin, sign in again and download to get the latest ZIP.

## Build and validate

```powershell
pnpm chatgpt-plugin:validate
pnpm chatgpt-plugin:local
pnpm chatgpt-plugin:production
pnpm chatgpt-plugin:production -- --origin https://harness.example.com
```

Generated files:

```text
dist/dsh-harness-chatgpt-plugin-local.zip
dist/dsh-harness-chatgpt-plugin-production.zip
```

If `--origin` is omitted, the production ZIP keeps the `https://your-domain.com` placeholder and the script prints a warning; it cannot connect directly to a real service. With `--origin`, the script requires HTTPS, rejects credentials, paths, queries, and fragments, and rejects loopback origins.

The packaging script checks:

- Manifest, MCP configuration, OAuth fields, and skill frontmatter
- The OAuth URLs and the MCP URL share an origin, and `client.mode` is `dcr`
- Archive files are at the root, with no `..`, absolute paths, `node_modules`, or `.env*`
- The archive contains `.codex-plugin/plugin.json`, `.mcp.json`, `README.md`, and `skills/*/SKILL.md`
- The archive does not contain the `.mcp.production.json` template
- No OAuth or client configuration contains secret/token fields

`pnpm chatgpt-plugin:validate` validates the source files; `local` / `production` builds validate the actual ZIP contents again.

## Usage notes

- The local ZIP is only for clients on the same machine as DSH; the production ZIP requires a real HTTPS deployment with `publicBaseUrl`, Connection `trustedHosts`, and a publicly reachable reverse proxy
- After the domain or `publicBaseUrl` changes, download a new ZIP from DSH and import it into ChatGPT/Codex so the MCP and OAuth URLs use the new domain
- A manually built production ZIP without `--origin` uses a placeholder domain and cannot connect to a real service
- The ZIP contains only the manifest, MCP/OAuth configuration, skill, and README; it contains no tokens or client secrets
- If you submit to the OpenAI public plugin directory, add privacy policy, terms of service, and icon resources as required by the platform

## References

- [Package your plugin](https://developers.openai.com/plugins/build/plugins)
- [Build skills](https://developers.openai.com/plugins/build/skills)
- [Plugin submission errors](https://developers.openai.com/plugins/deploy/submission-errors)
- [Automatically provide submission and review information](https://developers.openai.com/plugins/deploy/submission)
