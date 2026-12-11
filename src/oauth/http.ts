import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { ConnectionTrustRequest } from '@deepseek-ai/dsh-client-connection'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { OAuthError, type AuthorizationConsent, type OAuthService } from './service.js'
import { escapeHtml } from './utils.js'

const BODY_LIMIT = 32 * 1024

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    pragma: 'no-cache',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(value))
}

function sendHtml(res: ServerResponse, status: number, html: string, formActionOrigin?: string): void {
  const formAction = formActionOrigin === undefined ? "'self'" : `'self' ${formActionOrigin}`
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    // The form itself posts to this origin, then the 302 navigates to the
    // registered client callback. CSP checks form-action across that redirect,
    // so allow exactly the validated callback origin (never a wildcard).
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'`,
    // Chromium sends a form POST's Origin as null when the document policy is
    // no-referrer; Harness's Host/Origin fence correctly rejects that. Keep
    // cross-origin referrers suppressed while preserving the real same-origin
    // Origin for the consent form.
    'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  })
  res.end(html)
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > BODY_LIMIT) throw new OAuthError('invalid_request', 413, 'request body exceeds the size limit')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const contentType = req.headers['content-type'] ?? ''
  if (!String(contentType).toLowerCase().startsWith('application/json')) {
    throw new OAuthError('invalid_request', 415, 'Content-Type must be application/json')
  }
  try {
    return JSON.parse(await readBody(req)) as unknown
  } catch (error) {
    if (error instanceof OAuthError) throw error
    throw new OAuthError('invalid_request', 400, 'request body must contain valid JSON')
  }
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const contentType = req.headers['content-type'] ?? ''
  if (!String(contentType).toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    throw new OAuthError('invalid_request', 415, 'Content-Type must be application/x-www-form-urlencoded')
  }
  return new URLSearchParams(await readBody(req))
}

function sendError(ctx: Context, res: ServerResponse, error: unknown): void {
  if (error instanceof OAuthError) {
    sendJson(res, error.status, {
      error: error.code,
      error_description: error.message,
    })
    return
  }
  ctx.logger.warn(new Error('harness-mcp: OAuth endpoint failed', { cause: error }))
  sendJson(res, 500, { error: 'server_error', error_description: 'OAuth request failed' })
}

function renderLoginRequiredPage(): string {
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in to Harness</title></head>',
    '<body><main><h1>Sign in to DeepSeek Harness</h1>',
    '<p>This authorization request needs an existing authenticated Harness identity.</p>',
    '<p>Open your Harness signed web entry URL in this browser, complete sign-in, then retry connecting the MCP client.</p>',
    '</main></body></html>',
  ].join('')
}

function renderConsentPage(consent: AuthorizationConsent): string {
  const scopeItems = consent.scopes.map(scope => '<li>' + escapeHtml(scope) + '</li>').join('')
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Authorize MCP client</title></head>',
    '<body><main><h1>Authorize MCP client</h1>',
    '<p><strong>' + escapeHtml(consent.clientName) + '</strong> requests access to this Harness host.</p>',
    '<p>Requested permissions:</p><ul>' + scopeItems + '</ul>',
    '<form method="post" action="/oauth/authorize">',
    '<input type="hidden" name="consent_id" value="' + escapeHtml(consent.consentId) + '">',
    '<button type="submit" name="decision" value="approve">Authorize</button>',
    '<button type="submit" name="decision" value="deny">Deny</button>',
    '</form></main></body></html>',
  ].join('')
}

function requestFacts(req: IncomingMessage): ConnectionTrustRequest {
  return {
    headers: req.headers,
    method: req.method,
    url: req.url,
    socket: req.socket,
  }
}

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.writeHead(405, { allow, 'cache-control': 'no-store' })
  res.end()
}

/** Build the OAuth 2.1 authorization-server and protected-resource routes. */
export function createOAuthRoutes(ctx: Context, service: OAuthService) {
  const origin = service.publicBaseUrl
  const resource = service.resourceUrl
  const authorizationServerMetadata = {
    issuer: origin,
    authorization_endpoint: origin + '/oauth/authorize',
    token_endpoint: origin + '/oauth/token',
    registration_endpoint: origin + '/oauth/register',
    revocation_endpoint: origin + '/oauth/revoke',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: service.scopesSupported,
    authorization_response_iss_parameter_supported: true,
  }
  const protectedResourceMetadata = {
    resource,
    authorization_servers: [origin],
    scopes_supported: service.scopesSupported,
    bearer_methods_supported: ['header'],
  }

  return [
    {
      kind: 'exact' as const,
      path: '/.well-known/oauth-authorization-server',
      auth: 'anonymous' as const,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        sendJson(res, 200, authorizationServerMetadata)
      },
    },
    {
      kind: 'exact' as const,
      path: '/.well-known/oauth-protected-resource',
      auth: 'anonymous' as const,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        sendJson(res, 200, protectedResourceMetadata)
      },
    },
    {
      kind: 'exact' as const,
      path: '/.well-known/oauth-protected-resource/mcp',
      auth: 'anonymous' as const,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'GET') return methodNotAllowed(res, 'GET')
        sendJson(res, 200, protectedResourceMetadata)
      },
    },
    {
      kind: 'exact' as const,
      path: '/oauth/register',
      auth: 'anonymous' as const,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        try {
          const result = await service.registerClient(await readJson(req))
          sendJson(res, 201, result)
        } catch (error) {
          sendError(ctx, res, error)
        }
      },
    },
    {
      kind: 'exact' as const,
      path: '/oauth/authorize',
      auth: 'anonymous' as const,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'GET' && req.method !== 'POST') return methodNotAllowed(res, 'GET, POST')
        const admission = ctx.connection.authentication.authenticate(requestFacts(req))
        if (!('peer' in admission)) {
          await service.recordAuthorizationDenied()
          sendHtml(res, 401, renderLoginRequiredPage())
          return
        }
        const peer = admission.peer
        try {
          if (req.method === 'GET') {
            const params = new URL(req.url ?? '/', origin).searchParams
            const consent = await service.beginAuthorization({
              clientId: params.get('client_id') ?? '',
              redirectUri: params.get('redirect_uri') ?? '',
              responseType: params.get('response_type') ?? '',
              state: params.get('state') ?? '',
              codeChallenge: params.get('code_challenge') ?? '',
              codeChallengeMethod: params.get('code_challenge_method') ?? '',
              resource: params.get('resource') ?? '',
              scope: params.get('scope') ?? '',
            }, peer.principal)
            sendHtml(res, 200, renderConsentPage(consent), consent.redirectOrigin)
            return
          }

          const form = await readForm(req)
          const redirectUrl = await service.approveAuthorization(
            form.get('consent_id') ?? '',
            peer.principal,
            form.get('decision') === 'approve',
          )
          res.writeHead(302, { location: redirectUrl, 'cache-control': 'no-store' })
          res.end()
        } catch (error) {
          sendError(ctx, res, error)
        }
      },
    },
    {
      kind: 'exact' as const,
      path: '/oauth/token',
      auth: 'anonymous' as const,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        try {
          const form = await readForm(req)
          const grantType = form.get('grant_type')
          if (grantType === 'authorization_code') {
            const result = await service.exchangeCode({
              code: form.get('code') ?? '',
              clientId: form.get('client_id') ?? '',
              redirectUri: form.get('redirect_uri') ?? '',
              codeVerifier: form.get('code_verifier') ?? '',
              resource: form.get('resource') ?? '',
            })
            sendJson(res, 200, result)
            return
          }
          if (grantType === 'refresh_token') {
            const result = await service.refresh({
              refreshToken: form.get('refresh_token') ?? '',
              clientId: form.get('client_id') ?? '',
              resource: form.get('resource') ?? '',
            })
            sendJson(res, 200, result)
            return
          }
          throw new OAuthError('unsupported_grant_type', 400, 'only authorization_code and refresh_token are supported')
        } catch (error) {
          sendError(ctx, res, error)
        }
      },
    },
    {
      kind: 'exact' as const,
      path: '/oauth/revoke',
      auth: 'anonymous' as const,
      handler: async (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') return methodNotAllowed(res, 'POST')
        try {
          const form = await readForm(req)
          await service.revoke(form.get('token') ?? '', form.get('client_id') ?? '')
          sendJson(res, 200, {})
        } catch (error) {
          sendError(ctx, res, error)
        }
      },
    },
  ]
}
