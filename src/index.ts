import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { toNodeHandler, type NodeIncomingMessageLike } from '@modelcontextprotocol/node'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { createMcpServer } from './server.js'

export const name = 'harness-mcp'
export const inject = ['webServer']

/**
 * Mount the remote MCP endpoint on the existing Harness WebServer.
 *
 * The route is anonymous at the WebServer layer so MCP initialization and
 * OAuth discovery/challenges can reach the plugin. Sensitive tools must add
 * their own OAuth resource-server checks before they are registered.
 */
export function apply(ctx: Context): void {
  const mcpHandler = createMcpHandler(() => createMcpServer())
  const handle = toNodeHandler(mcpHandler)

  const disposeRoute = ctx.webServer.register({
    kind: 'exact',
    path: '/mcp',
    auth: 'anonymous',
    handler: async (req, res) => {
      try {
        await handle(req as NodeIncomingMessageLike, res)
      } catch (error) {
        ctx.logger.warn(new Error('harness-mcp: MCP request failed', { cause: error }))
        if (res.headersSent) {
          res.destroy()
          return
        }
        res.writeHead(500, { 'cache-control': 'no-store' })
        res.end('MCP request failed')
      }
    },
  })

  ctx.effect(() => {
    return () => {
      disposeRoute()
      void mcpHandler.close().catch((error: unknown) => {
        ctx.logger.warn(new Error('harness-mcp: MCP handler cleanup failed', { cause: error }))
      })
    }
  }, 'harness-mcp: route')
}

const plugin = { name, inject, apply }
export default plugin
