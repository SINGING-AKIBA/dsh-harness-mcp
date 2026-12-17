import { AsyncLocalStorage } from 'node:async_hooks'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-typert-protocol'
import { toNodeHandler, type NodeIncomingMessageLike } from '@modelcontextprotocol/node'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { Config, type Config as PluginConfig } from './config.js'
import { createOAuthRoutes } from './oauth/http.js'
import { OAuthService } from './oauth/service.js'
import { normalizePublicBaseUrl, SUPPORTED_SCOPES } from './oauth/utils.js'
import { buildChatGPTPluginArchive } from './chatgpt-plugin-export.js'
import { createMcpServer } from './server.js'
import { ProjectService } from './control/projects.js'
import { AuditService } from './audit.js'
import { TaskService } from './control/tasks.js'

export { Config }
export const name = 'harness-mcp'
export const inject = ['webServer', 'connection', 'connection.authentication', 'storageDomain']
// Advertise the full tool scope set so clients that select OAuth scopes from
// the unauthenticated challenge request the complete plugin permission set.
const SCOPE_CHALLENGE = SUPPORTED_SCOPES.join(' ')
const CHATGPT_PLUGIN_ARCHIVE_PATH = '/harness-mcp/chatgpt-plugin.zip'

function errorResponse(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/**
 * Mount the remote MCP endpoint on the existing Harness WebServer.
 *
 * When OAuth is enabled, the OAuth token provider creates Harness Peers from
 * the Principal captured during the authenticated authorization flow. The
 * route itself still uses Harness authenticated admission.
 */
export async function apply(ctx: Context, config: PluginConfig): Promise<void> {
  // Typert-backed Harness services must be invoked from the root Host context,
  // not the Cordis child context owned by this plugin.
  const hostCtx = ctx[Context.root]
  const requestPeer = new AsyncLocalStorage<PeerScope | undefined>()
  let oauthService: OAuthService | undefined
  let auditService: AuditService | undefined
  const projectService = config.oauthEnabled ? new ProjectService(hostCtx, config) : undefined
  let taskService: TaskService | undefined
  if (config.oauthEnabled) {
    auditService = await AuditService.open(hostCtx)
    const ownedAuditService = auditService
    ctx.effect(() => () => ownedAuditService.dispose(), 'harness-mcp: audit storage')

    const publicBaseUrl = normalizePublicBaseUrl(config.publicBaseUrl)
    oauthService = await OAuthService.open(hostCtx, {
      publicBaseUrl,
      accessTokenTtlSeconds: config.accessTokenTtlSeconds,
      refreshTokenTtlDays: config.refreshTokenTtlDays,
    }, auditService)

    // Registration is scoped to this plugin and is automatically withdrawn on unload.
    ctx.connection.authentication.register({
      authenticate: request => oauthService?.authenticate(request),
    })

    ctx.effect(() => {
      return async () => {
        await oauthService?.dispose()
      }
    }, 'harness-mcp: OAuth storage')

    const resourceMetadataUrl = publicBaseUrl + '/.well-known/oauth-protected-resource/mcp'
    ctx.on('webserver/request', async (request, response, next) => {
      let pathname: string
      try {
        pathname = new URL(request.url ?? '/', publicBaseUrl).pathname
      } catch {
        response.writeHead(400, { 'cache-control': 'no-store' })
        response.end('Bad Request')
        return
      }
      if (pathname !== '/mcp') {
        await next()
        return
      }

      // /mcp is an OAuth resource, not a browser-cookie endpoint. Require a
      // valid bearer grant even when another Harness provider could admit the
      // same request through an authenticated browser cookie.
      const bearerPeer = oauthService?.authenticate({
        headers: request.headers,
        method: request.method,
        url: request.url,
        socket: request.socket,
      })
      if (bearerPeer === undefined) {
        await auditService?.denied(undefined, {
          operation: 'mcp.authenticate',
          resourceType: 'mcp_endpoint',
          resourceId: '/mcp',
        }, 'missing_or_invalid_bearer')
        response.writeHead(401, {
          'www-authenticate': 'Bearer resource_metadata="' + resourceMetadataUrl + '", scope="' + SCOPE_CHALLENGE + '"',
          'cache-control': 'no-store',
        })
        response.end('Unauthorized')
        return
      }
      await requestPeer.run(bearerPeer, next)
    })

    for (const route of createOAuthRoutes(hostCtx, oauthService)) {
      ctx.effect(() => ctx.webServer.register(route), 'harness-mcp: ' + route.path)
    }

    // Publish Agent tools only when the Host has mounted the native runtime.
    const getService = (name: string): unknown =>
      (hostCtx as unknown as { get(name: string): unknown }).get(name)
    if (projectService !== undefined
      && getService('agents') !== undefined
      && getService('agentLoop') !== undefined
      && getService('agentPresets') !== undefined
      && getService('agentDefaultModel') !== undefined
      && getService('sessionPersistence') !== undefined
      && getService('sessionData') !== undefined
      && getService('fs') !== undefined) {
      taskService = new TaskService(hostCtx, projectService)
      try {
        await taskService.initialize()
      } catch (error) {
        await taskService.dispose()
        throw error
      }
      const ownedTaskService = taskService
      ctx.effect(() => () => ownedTaskService.dispose(), 'harness-mcp: task storage')
    }
  }

  const mcpHandler = createMcpHandler(() => createMcpServer({
    authEnabled: config.oauthEnabled,
    getPeer: () => requestPeer.getStore(),
    hasScope: (peer, scope) => oauthService?.hasScope(peer, scope) ?? false,
    getProfile: peer => oauthService?.getProfile(peer) ?? null,
    ...(projectService === undefined ? {} : { projects: projectService }),
    ...(taskService === undefined ? {} : { tasks: taskService }),
    ...(auditService === undefined ? {} : { audit: auditService }),
  }))
  const handle = toNodeHandler(mcpHandler)

  ctx.effect(() => {
    const disposeRoute = hostCtx.webServer.register({
      kind: 'exact',
      path: '/mcp',
      auth: config.oauthEnabled ? 'required' : 'anonymous',
      handler: async (req, res, peer) => {
        const admittedPeer = config.oauthEnabled ? requestPeer.getStore() : peer
        if (config.oauthEnabled && admittedPeer === undefined) {
          const metadataUrl = normalizePublicBaseUrl(config.publicBaseUrl) + '/.well-known/oauth-protected-resource/mcp'
          res.writeHead(401, {
            'www-authenticate': 'Bearer resource_metadata="' + metadataUrl + '", scope="' + SCOPE_CHALLENGE + '"',
            'cache-control': 'no-store',
          })
          res.end('Unauthorized')
          return
        }
        try {
          await requestPeer.run(admittedPeer, () => handle(req as NodeIncomingMessageLike, res))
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
    return async () => {
      disposeRoute()
      await mcpHandler.close()
    }
  }, 'harness-mcp: route')

  ctx.effect(() => hostCtx.webServer.register({
    kind: 'exact',
    path: CHATGPT_PLUGIN_ARCHIVE_PATH,
    auth: 'required',
    resource: async (_request, peer) => {
      if (peer?.principal.kind !== 'owner') return errorResponse(403, 'owner_required')
      if (!config.oauthEnabled) return errorResponse(503, 'oauth_disabled')
      try {
        const archive = await buildChatGPTPluginArchive(config.publicBaseUrl)
        return new Response(Buffer.from(archive), {
          status: 200,
          headers: {
            'content-type': 'application/zip',
            'content-disposition': 'attachment; filename="dsh-harness-chatgpt-plugin.zip"',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        })
      } catch (error) {
        ctx.logger.warn(new Error('harness-mcp: ChatGPT plugin archive generation failed', { cause: error }))
        return errorResponse(500, 'archive_generation_failed')
      }
    },
  }), 'harness-mcp: ChatGPT plugin archive download')
}

const plugin = { name, inject, Config, apply }
export default plugin
