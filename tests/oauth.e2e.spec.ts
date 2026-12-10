import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import HarnessMcp from '../src/index.js'
import { createTestHost, type TestHost } from './support.js'

function testHeader(request: { headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>> }, name: string): string | undefined {
  if (request.headers instanceof Headers) return request.headers.get(name) ?? undefined
  const key = Object.keys(request.headers).find(item => item.toLowerCase() === name.toLowerCase())
  if (key === undefined) return undefined
  const value = request.headers[key]
  return typeof value === 'string' ? value : value?.[0]
}

async function postForm(origin: string, path: string, values: Record<string, string>): Promise<Response> {
  return fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values),
    redirect: 'manual',
  })
}

async function connectWithToken(origin: string, accessToken: string, browserLogin = false): Promise<Client> {
  const client = new Client(
    { name: 'dsh-harness-mcp-oauth-test', version: '0.0.0' },
    { capabilities: {} },
  )
  const transport = new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers)
      headers.set('authorization', 'Bearer ' + accessToken)
      if (browserLogin) headers.set('x-test-login', 'allow')
      return fetch(input, { ...init, headers })
    },
  })
  await client.connect(transport)
  return client
}

describe('OAuth 2.1 authorization code + PKCE', () => {
  let host: TestHost
  let accessToken = ''
  let refreshToken = ''
  let clientId = ''
  const redirectUri = 'http://127.0.0.1:32123/oauth/callback'

  beforeAll(async () => {
    host = await createTestHost()
    const browserPeer = host.ctx.connection.createPeer({ principal: { kind: 'owner' } })
    host.ctx.connection.authentication.register({
      authenticate: request => testHeader(request, 'x-test-login') === 'allow' ? browserPeer : undefined,
    })
    await host.ctx.plugin(HarnessMcp, {
      oauthEnabled: true,
      publicBaseUrl: host.origin,
      accessTokenTtlSeconds: 3600,
      refreshTokenTtlDays: 30,
      projectAllowlist: [{ id: 'project-test-0001', title: 'Test Project', path: host.storageRoot }],
      projectAccess: [],
    })
  })

  afterAll(async () => {
    await host.dispose()
  })

  it('publishes OAuth metadata and challenges unauthenticated MCP requests', async () => {
    const authMetadataResponse = await fetch(host.origin + '/.well-known/oauth-authorization-server')
    expect(authMetadataResponse.status).toBe(200)
    const authMetadata = await authMetadataResponse.json() as Record<string, unknown>
    expect(authMetadata).toMatchObject({
      issuer: host.origin,
      authorization_endpoint: host.origin + '/oauth/authorize',
      token_endpoint: host.origin + '/oauth/token',
      registration_endpoint: host.origin + '/oauth/register',
      code_challenge_methods_supported: ['S256'],
    })

    const resourceMetadataResponse = await fetch(host.origin + '/.well-known/oauth-protected-resource/mcp')
    expect(resourceMetadataResponse.status).toBe(200)
    expect(await resourceMetadataResponse.json()).toMatchObject({
      resource: host.origin + '/mcp',
      authorization_servers: [host.origin],
    })

    const challenge = await fetch(host.origin + '/mcp', { headers: { accept: 'text/event-stream' } })
    expect(challenge.status).toBe(401)
    expect(challenge.headers.get('www-authenticate')).toContain('resource_metadata=')

    // A valid Harness browser cookie must not substitute for the MCP OAuth grant.
    const browserOnly = await fetch(host.origin + '/mcp', {
      headers: { accept: 'text/event-stream', 'x-test-login': 'allow' },
    })
    expect(browserOnly.status).toBe(401)
  })

  it('registers a public client, completes PKCE, and calls real MCP tools', async () => {
    const registration = await fetch(host.origin + '/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'MCP OAuth E2E',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    })
    expect(registration.status).toBe(201)
    const client = await registration.json() as { client_id: string }
    clientId = client.client_id

    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const authorizeUrl = new URL(host.origin + '/oauth/authorize')
    authorizeUrl.searchParams.set('response_type', 'code')
    authorizeUrl.searchParams.set('client_id', clientId)
    authorizeUrl.searchParams.set('redirect_uri', redirectUri)
    authorizeUrl.searchParams.set('scope', 'mcp:health profile:read projects:read offline_access')
    authorizeUrl.searchParams.set('state', 'state-for-test')
    authorizeUrl.searchParams.set('code_challenge', challenge)
    authorizeUrl.searchParams.set('code_challenge_method', 'S256')
    authorizeUrl.searchParams.set('resource', host.origin + '/mcp')

    const loginRequired = await fetch(authorizeUrl)
    expect(loginRequired.status).toBe(401)

    const consentResponse = await fetch(authorizeUrl, { headers: { 'x-test-login': 'allow' } })
    expect(consentResponse.status).toBe(200)
    const html = await consentResponse.text()
    const consentId = /name="consent_id" value="([^"]+)"/.exec(html)?.[1]
    expect(consentId).toBeTruthy()

    const approval = await fetch(host.origin + '/oauth/authorize', {
      method: 'POST',
      headers: {
        'x-test-login': 'allow',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ consent_id: consentId ?? '', decision: 'approve' }),
      redirect: 'manual',
    })
    expect(approval.status).toBe(302)
    const callback = new URL(approval.headers.get('location') ?? '')
    expect(callback.searchParams.get('state')).toBe('state-for-test')
    const code = callback.searchParams.get('code')
    expect(code).toBeTruthy()

    const tokenResponse = await postForm(host.origin, '/oauth/token', {
      grant_type: 'authorization_code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code: code ?? '',
      code_verifier: verifier,
      resource: host.origin + '/mcp',
    })
    expect(tokenResponse.status).toBe(200)
    const tokenBody = await tokenResponse.json() as { access_token: string; refresh_token: string; token_type: string }
    accessToken = tokenBody.access_token
    refreshToken = tokenBody.refresh_token
    expect(tokenBody.token_type).toBe('Bearer')
    expect(accessToken).toBeTruthy()
    expect(refreshToken).toBeTruthy()

    const mcpClient = await connectWithToken(host.origin, accessToken)
    try {
      const tools = await mcpClient.listTools()
      expect(tools.tools.map(tool => tool.name)).toEqual(['health', 'get_profile', 'list_projects', 'inspect_project'])

      const profile = await mcpClient.callTool({ name: 'get_profile', arguments: {} })
      expect(profile.isError).not.toBe(true)
      expect(profile.structuredContent).toMatchObject({ principalKind: 'owner' })

      const health = await mcpClient.callTool({ name: 'health', arguments: {} })
      expect(health.isError).not.toBe(true)
      expect(health.structuredContent).toMatchObject({ status: 'ok', service: 'dsh-harness-mcp' })

      const projects = await mcpClient.callTool({ name: 'list_projects', arguments: {} })
      expect(projects.isError).not.toBe(true)
      expect(projects.structuredContent).toMatchObject({
        projects: [{ projectId: 'project-test-0001', title: 'Test Project', status: 'ok', sessionCount: 0 }],
      })
      expect(JSON.stringify(projects.structuredContent)).not.toContain(host.storageRoot)

      const project = await mcpClient.callTool({
        name: 'inspect_project',
        arguments: { projectId: 'project-test-0001' },
      })
      expect(project.isError).not.toBe(true)
      expect(project.structuredContent).toMatchObject({
        project: { projectId: 'project-test-0001', title: 'Test Project', status: 'ok' },
      })

      const pathAsId = await mcpClient.callTool({
        name: 'inspect_project',
        arguments: { projectId: '../etc/passwd' },
      })
      expect(pathAsId.isError).toBe(true)
      expect(pathAsId.content).toContainEqual(expect.objectContaining({ text: 'project_not_found' }))
    } finally {
      await mcpClient.close()
    }

    // When both browser authentication and a bearer token are present, the
    // request remains bound to the OAuth grant Peer rather than the cookie Peer.
    const mixedClient = await connectWithToken(host.origin, accessToken, true)
    try {
      expect((await mixedClient.listTools()).tools.map(tool => tool.name)).toEqual(['health', 'get_profile', 'list_projects', 'inspect_project'])
    } finally {
      await mixedClient.close()
    }
  })

  it('rotates refresh tokens and revokes the grant', async () => {
    const refreshedResponse = await postForm(host.origin, '/oauth/token', {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refreshToken,
      resource: host.origin + '/mcp',
    })
    expect(refreshedResponse.status).toBe(200)
    const refreshed = await refreshedResponse.json() as { access_token: string; refresh_token: string }
    expect(refreshed.access_token).not.toBe(accessToken)
    expect(refreshed.refresh_token).not.toBe(refreshToken)

    const replayResponse = await postForm(host.origin, '/oauth/token', {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refreshToken,
      resource: host.origin + '/mcp',
    })
    expect(replayResponse.status).toBe(400)

    const revoked = await postForm(host.origin, '/oauth/revoke', {
      client_id: clientId,
      token: refreshed.access_token,
    })
    expect(revoked.status).toBe(200)

    const rejected = await fetch(host.origin + '/mcp', {
      headers: { authorization: 'Bearer ' + refreshed.access_token, accept: 'text/event-stream' },
    })
    expect(rejected.status).toBe(401)
    expect(rejected.headers.get('www-authenticate')).toContain('resource_metadata=')
  })
})
