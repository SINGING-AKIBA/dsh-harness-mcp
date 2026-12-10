import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

const require = createRequire(import.meta.url)
const manifest = require('../package.json') as { version: string }

export const MCP_SERVER_NAME = 'dsh-harness-mcp'

export const MCP_INSTRUCTIONS = [
  'DeepSeek Harness Remote MCP.',
  'This server exposes the Harness remote-control protocol.',
  'The bootstrap release exposes health only; it cannot inspect projects or start tasks yet.',
  'Do not claim a project was inspected or a task was started unless the corresponding tool is listed.',
  'Future write tools remain subject to OAuth scopes and the Harness sandbox and approval policy.',
].join(' ')

/** Create one protocol server for the Streamable HTTP handler. */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: manifest.version },
    {
      capabilities: { tools: { listChanged: false } },
      instructions: MCP_INSTRUCTIONS,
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
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        securitySchemes: [{ type: 'noauth' }],
      },
    },
    async () => {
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

  return server
}
