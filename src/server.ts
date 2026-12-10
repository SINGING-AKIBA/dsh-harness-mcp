import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/server'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import { z } from 'zod'

const require = createRequire(import.meta.url)
const manifest = require('../package.json') as { version: string }

export const MCP_SERVER_NAME = 'dsh-harness-mcp'

export interface McpServerOptions {
  authEnabled: boolean
  getPeer: () => PeerScope | undefined
  hasScope: (peer: PeerScope, scope: string) => boolean
  getProfile: (peer: PeerScope) => { profileId: string; principalKind: string } | null
}

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

function insufficientScope() {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: 'insufficient_scope' }],
  }
}

/** Create one protocol server for the Streamable HTTP handler. */
export function createMcpServer(options: McpServerOptions): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: manifest.version },
    {
      capabilities: { tools: { listChanged: false } },
      instructions: [
        'DeepSeek Harness Remote MCP.',
        'This server exposes the Harness remote-control protocol.',
        'The bootstrap release provides health and authenticated profile inspection only.',
        'Do not claim a project was inspected or a task was started unless the corresponding tool is listed.',
        'Future write tools remain subject to OAuth scopes and the Harness sandbox and approval policy.',
      ].join(' '),
    },
  )

  server.registerTool(
    'health',
    {
      title: 'Harness MCP health',
      description: 'Use this when checking that the remote Harness MCP endpoint is available. It performs no filesystem, project, Session, or task operation.',
      inputSchema: z.object({}),
      outputSchema: z.object({
        status: z.literal('ok'),
        service: z.string(),
        version: z.string(),
        checkedAt: z.string(),
      }),
      annotations: readOnlyAnnotations,
      _meta: {
        securitySchemes: options.authEnabled
          ? [{ type: 'oauth2', scopes: ['mcp:health'] }]
          : [{ type: 'noauth' }],
      },
    },
    async () => {
      const peer = options.getPeer()
      if (options.authEnabled && (peer === undefined || !options.hasScope(peer, 'mcp:health'))) {
        return insufficientScope()
      }
      const result = {
        status: 'ok' as const,
        service: MCP_SERVER_NAME,
        version: manifest.version,
        checkedAt: new Date().toISOString(),
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        structuredContent: result,
      }
    },
  )

  if (options.authEnabled) {
    server.registerTool(
      'get_profile',
      {
        title: 'Get authenticated Harness profile',
        description: 'Return a stable, non-secret identifier for the Harness identity authorizing this MCP request.',
        inputSchema: z.object({}),
        outputSchema: z.object({
          profileId: z.string(),
          principalKind: z.string(),
        }),
        annotations: readOnlyAnnotations,
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['profile:read'] }],
        },
      },
      async () => {
        const peer = options.getPeer()
        if (peer === undefined || !options.hasScope(peer, 'profile:read')) return insufficientScope()
        const profile = options.getProfile(peer)
        if (profile === null) return insufficientScope()
        return {
          content: [{ type: 'text', text: JSON.stringify(profile) }],
          structuredContent: profile,
        }
      },
    )
  }

  return server
}
