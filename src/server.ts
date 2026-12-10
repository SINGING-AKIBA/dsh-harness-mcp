import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/server'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import { z } from 'zod'
import { ProjectAccessError, type ProjectService } from './control/projects.js'

const require = createRequire(import.meta.url)
const manifest = require('../package.json') as { version: string }

export const MCP_SERVER_NAME = 'dsh-harness-mcp'

export interface McpServerOptions {
  authEnabled: boolean
  getPeer: () => PeerScope | undefined
  hasScope: (peer: PeerScope, scope: string) => boolean
  getProfile: (peer: PeerScope) => { profileId: string; principalKind: string } | null
  projects?: ProjectService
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
        'Available project tools expose only Harness-registered workspaces or an explicit server-side allowlist.',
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


  if (options.authEnabled && options.projects !== undefined) {
    const projectSummarySchema = z.object({
      projectId: z.string(),
      title: z.string(),
      status: z.enum(['ok', 'missing-dir', 'invalid-path', 'inaccessible']),
      sessionCount: z.number().int().nonnegative(),
      createdAt: z.string().optional(),
      updatedAt: z.string().optional(),
      diagnostic: z.string().optional(),
    })

    server.registerTool(
      'list_projects',
      {
        title: 'List authorized Harness projects',
        description: 'List only projects registered by the Harness Workspace Registry or an explicit server-side allowlist and granted to the current identity. Host paths are never returned.',
        inputSchema: z.object({}),
        outputSchema: z.object({ projects: z.array(projectSummarySchema) }),
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['projects:read'] }] },
      },
      async () => {
        const peer = options.getPeer()
        if (peer === undefined || !options.hasScope(peer, 'projects:read')) return insufficientScope()
        try {
          const result = { projects: await options.projects!.listProjects(peer) }
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
          }
        } catch {
          return { isError: true, content: [{ type: 'text', text: 'project_registry_unavailable' }] }
        }
      },
    )

    server.registerTool(
      'inspect_project',
      {
        title: 'Inspect an authorized Harness project',
        description: 'Read limited metadata for one server-registered project by its opaque projectId. This tool does not accept paths and never returns a host path.',
        inputSchema: z.object({ projectId: z.string().min(8).max(128) }),
        outputSchema: z.object({ project: projectSummarySchema }),
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['projects:read'] }] },
      },
      async ({ projectId }) => {
        const peer = options.getPeer()
        if (peer === undefined || !options.hasScope(peer, 'projects:read')) return insufficientScope()
        try {
          const result = { project: await options.projects!.inspectProject(peer, projectId) }
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
          }
        } catch (error) {
          const code = error instanceof ProjectAccessError ? error.code : 'project_inspection_failed'
          return { isError: true, content: [{ type: 'text', text: code }] }
        }
      },
    )
  }

  return server
}
