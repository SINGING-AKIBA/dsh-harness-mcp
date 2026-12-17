import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { realpath, writeFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import AgentDefaultModel from '@deepseek-ai/dsh-agent-default-model'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as SessionPersistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import type {} from '@deepseek-ai/dsh-tool-present'
import type { Principal } from '@deepseek-ai/dsh-typert-protocol'
import HarnessMcp from '../src/index.js'
import { createTestHost, type TestHost } from './support.js'

function testHeader(request: { headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>> }, name: string): string | undefined {
  if (request.headers instanceof Headers) return request.headers.get(name) ?? undefined
  const key = Object.keys(request.headers).find(item => item.toLowerCase() === name.toLowerCase())
  if (key === undefined) return undefined
  const value = request.headers[key]
  return typeof value === 'string' ? value : value?.[0]
}

class FixedTextAdapter extends LlmAdapter {
  constructor(private readonly reply: string) {
    super()
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: this.reply }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: this.reply } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function postForm(origin: string, path: string, values: Record<string, string>): Promise<Response> {
  return fetch(origin + path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values),
    redirect: 'manual',
  })
}

const testRedirectUri = 'http://127.0.0.1:32123/oauth/callback'

type ConsentFixture = {
  clientId: string
  redirectUri: string
  verifier: string
  state: string
  response: Response
  html: string
  consentId: string
}

async function registerClient(origin: string, name: string): Promise<string> {
  const registration = await fetch(origin + '/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [testRedirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  })
  expect(registration.status).toBe(201)
  const body = await registration.json() as { client_id: string }
  return body.client_id
}

async function startConsent(origin: string, scope = 'mcp:health'): Promise<ConsentFixture> {
  const clientId = await registerClient(origin, 'consent fixture')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = 'state-' + randomUUID()
  const authorize = new URL(origin + '/oauth/authorize')
  authorize.searchParams.set('response_type', 'code')
  authorize.searchParams.set('client_id', clientId)
  authorize.searchParams.set('redirect_uri', testRedirectUri)
  authorize.searchParams.set('scope', scope)
  authorize.searchParams.set('state', state)
  authorize.searchParams.set('code_challenge', challenge)
  authorize.searchParams.set('code_challenge_method', 'S256')
  authorize.searchParams.set('resource', origin + '/mcp')
  const response = await fetch(authorize, { headers: { 'x-test-login': 'allow' } })
  const html = await response.text()
  const consentId = /name="consent_id" value="([^"]+)"/.exec(html)?.[1]
  expect(consentId).toBeTruthy()
  return { clientId, redirectUri: testRedirectUri, verifier, state, response, html, consentId: consentId! }
}

type ConsentPostOptions = {
  /** Override the request's Origin; the default is the Host origin. */
  origin?: string
  /** Identity headers; the default is the owner test login. */
  identityHeaders?: Record<string, string>
  secFetchSite?: string
}

async function postConsent(
  origin: string,
  consentId: string,
  decision: 'approve' | 'deny',
  options: ConsentPostOptions = {},
): Promise<Response> {
  return fetch(origin + '/oauth/authorize', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: options.origin ?? origin,
      'sec-fetch-site': options.secFetchSite ?? 'same-origin',
      ...(options.identityHeaders ?? { 'x-test-login': 'allow' }),
    },
    body: new URLSearchParams({ consent_id: consentId, decision }),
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
  let unregisterAdapter: (() => void) | undefined
  const redirectUri = 'http://127.0.0.1:32123/oauth/callback'

  beforeAll(async () => {
    host = await createTestHost()
    await mountAgentLoopTestDependencies(host.ctx)
    await host.ctx.plugin(SessionPersistenceJsonl, { root: join(host.storageRoot, 'sessions') })
    await host.ctx.plugin(Loader)
    await host.ctx.plugin(AgentPresetRegistry, { default: 'standard' })
    await host.ctx.plugin(AgentPreset, { id: 'standard', plugins: [] })
    await host.ctx.plugin(AgentDefaultModel, { provider: 'mock', model: 'mock' })
    unregisterAdapter = host.ctx.llm.registerAdapter(['mock'], new FixedTextAdapter('ChatGPT remote MCP task completed'))
    await host.ctx.plugin(AgentLoop, { agents: [] })
    await host.ctx.plugin(FsLocal)
    const browserPeer = host.ctx.connection.createPeer({ principal: { kind: 'owner' } })
    host.ctx.connection.authentication.register({
      authenticate: request => testHeader(request, 'x-test-login') === 'allow' ? browserPeer : undefined,
    })
    const otherPeer = host.ctx.connection.createPeer({
      principal: { kind: 'owner', testIdentity: 'other' } as Principal,
    })
    host.ctx.connection.authentication.register({
      authenticate: request => testHeader(request, 'x-test-other') === 'allow' ? otherPeer : undefined,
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
    unregisterAdapter?.()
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
    expect(challenge.headers.get('www-authenticate')).toContain(
      'scope="mcp:health profile:read projects:read sessions:read sessions:write tasks:read tasks:execute tasks:write tasks:cancel artifacts:read offline_access"',
    )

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
    authorizeUrl.searchParams.set('scope', 'mcp:health profile:read projects:read sessions:read sessions:write tasks:read tasks:execute tasks:write tasks:cancel artifacts:read offline_access')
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
      expect(tools.tools.map(tool => tool.name)).toEqual(['health', 'get_profile', 'list_projects', 'inspect_project', 'list_agent_presets', 'list_sessions', 'create_session', 'start_task', 'get_task_status', 'get_task_logs', 'list_task_artifacts', 'get_artifact', 'send_task_message', 'cancel_task'])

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

      const directPresets = await host.ctx.agentPresets.list()
      expect(directPresets).toMatchObject([{ id: 'standard' }])
      const presets = await mcpClient.callTool({ name: 'list_agent_presets', arguments: {} })
      expect(presets.isError, JSON.stringify(presets)).not.toBe(true)
      expect(presets.structuredContent).toMatchObject({ presets: [{ id: 'standard' }] })

      const createdSession = await mcpClient.callTool({
        name: 'create_session',
        arguments: { projectId: 'project-test-0001', agentPreset: 'standard' },
      })
      expect(createdSession.isError).not.toBe(true)
      const session = createdSession.structuredContent as { sessionId: string; projectId: string; agentPreset: string }
      expect(session).toMatchObject({ projectId: 'project-test-0001', agentPreset: 'standard' })

      const startedTask = await mcpClient.callTool({
        name: 'start_task',
        arguments: {
          projectId: 'project-test-0001',
          sessionId: session.sessionId,
          prompt: 'Complete a short integration task and return the configured reply.',
          requestId: randomUUID(),
        },
      })
      expect(startedTask.isError).not.toBe(true)
      const task = startedTask.structuredContent as { taskId: string; status: string }
      expect(task.taskId).toBeTruthy()

      const agent = host.ctx.agents.get(SessionId(session.sessionId))
      expect(agent).toBeDefined()
      await agent!.whenIdle()

      const taskStatus = await mcpClient.callTool({
        name: 'get_task_status',
        arguments: { taskId: task.taskId },
      })
      expect(taskStatus.isError).not.toBe(true)
      expect(taskStatus.structuredContent).toMatchObject({ taskId: task.taskId, status: 'completed' })

      const taskLogs = await mcpClient.callTool({
        name: 'get_task_logs',
        arguments: { taskId: task.taskId },
      })
      expect(taskLogs.isError).not.toBe(true)
      expect(taskLogs.structuredContent).toMatchObject({ taskId: task.taskId, retentionGap: false })
      expect(JSON.stringify(taskLogs.structuredContent)).toContain('ChatGPT remote MCP task completed')

      const artifactPath = join(host.storageRoot, 'mcp-result.txt')
      await writeFile(artifactPath, 'MCP result password=artifact-password-value')
      const appendSessionEvent = agent!.session.append.bind(agent!.session) as unknown as (type: string, data: unknown) => void
      appendSessionEvent('deliverables/presented', {
        turn: 1,
        callId: 'mcp-artifact-present-test',
        files: [{ path: await realpath(artifactPath), description: 'MCP generated result' }],
      })
      const listedArtifacts = await mcpClient.callTool({
        name: 'list_task_artifacts',
        arguments: { taskId: task.taskId },
      })
      expect(listedArtifacts.isError).not.toBe(true)
      const artifactList = listedArtifacts.structuredContent as { artifacts: Array<{ artifactId: string; name: string }> }
      expect(artifactList.artifacts).toMatchObject([{ name: 'mcp-result.txt' }])

      const artifact = await mcpClient.callTool({
        name: 'get_artifact',
        arguments: { artifactId: artifactList.artifacts[0]!.artifactId },
      })
      expect(artifact.isError).not.toBe(true)
      expect(JSON.stringify(artifact.structuredContent)).toContain('[REDACTED]')
      expect(JSON.stringify(artifact.structuredContent)).not.toContain('artifact-password-value')

    } finally {
      await mcpClient.close()
    }

    // When both browser authentication and a bearer token are present, the
    // request remains bound to the OAuth grant Peer rather than the cookie Peer.
    const mixedClient = await connectWithToken(host.origin, accessToken, true)
    try {
      expect((await mixedClient.listTools()).tools.map(tool => tool.name)).toEqual(['health', 'get_profile', 'list_projects', 'inspect_project', 'list_agent_presets', 'list_sessions', 'create_session', 'start_task', 'get_task_status', 'get_task_logs', 'list_task_artifacts', 'get_artifact', 'send_task_message', 'cancel_task'])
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

  it('serves a standard consent page with the same-origin referrer policy and strict CSP', async () => {
    const consent = await startConsent(host.origin)
    expect(consent.response.status).toBe(200)
    expect(consent.response.headers.get('content-type')).toContain('text/html')
    expect(consent.response.headers.get('referrer-policy')).toBe('same-origin')
    const csp = consent.response.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain(`form-action 'self' ${new URL(consent.redirectUri).origin}`)
    expect(csp).not.toContain('form-action *')
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).not.toContain('sandbox')
    expect(consent.html).toContain('<form method="post" action="/oauth/authorize">')
  })

  it('accepts a standard same-origin HTML form approval and keeps PKCE working', async () => {
    const consent = await startConsent(host.origin)
    const response = await postConsent(host.origin, consent.consentId, 'approve')
    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location') ?? '')
    expect(location.searchParams.get('state')).toBe(consent.state)
    expect(location.searchParams.get('iss')).toBe(host.origin)
    const code = location.searchParams.get('code')
    expect(code).toBeTruthy()

    const tokenResponse = await postForm(host.origin, '/oauth/token', {
      grant_type: 'authorization_code',
      client_id: consent.clientId,
      redirect_uri: consent.redirectUri,
      code: code ?? '',
      code_verifier: consent.verifier,
      resource: host.origin + '/mcp',
    })
    expect(tokenResponse.status).toBe(200)
    const token = await tokenResponse.json() as { token_type: string; access_token: string }
    expect(token.token_type).toBe('Bearer')
    expect(token.access_token).toBeTruthy()
  })

  it('accepts a standard same-origin HTML form denial', async () => {
    const consent = await startConsent(host.origin)
    const response = await postConsent(host.origin, consent.consentId, 'deny')
    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location') ?? '')
    expect(location.searchParams.get('error')).toBe('access_denied')
    expect(location.searchParams.get('state')).toBe(consent.state)
    expect(location.searchParams.get('code')).toBeNull()
  })

  it('rejects approval from a different Harness identity', async () => {
    const consent = await startConsent(host.origin)
    const response = await postConsent(host.origin, consent.consentId, 'approve', {
      identityHeaders: { 'x-test-other': 'allow' },
    })
    expect(response.status).toBe(400)
    const body = await response.json() as { error: string }
    expect(body.error).toBe('access_denied')
  })

  it('rejects Origin null at the Host/Origin fence', async () => {
    const consent = await startConsent(host.origin)
    const response = await postConsent(host.origin, consent.consentId, 'approve', { origin: 'null' })
    expect(response.status).toBe(403)
    expect(await response.text()).toBe('forbidden')
  })

  it('rejects a cross-site approval request', async () => {
    const consent = await startConsent(host.origin)
    const response = await postConsent(host.origin, consent.consentId, 'approve', {
      origin: 'https://evil.example',
      secFetchSite: 'cross-site',
    })
    expect(response.status).toBe(403)
  })

  it('does not allow the same consent to be reused', async () => {
    const consent = await startConsent(host.origin)
    const first = await postConsent(host.origin, consent.consentId, 'approve')
    expect(first.status).toBe(302)
    const second = await postConsent(host.origin, consent.consentId, 'approve')
    expect(second.status).toBe(400)
    const body = await second.json() as { error: string }
    expect(body.error).toBe('invalid_request')
  })

  it('requires the registered redirect URI for an authorization request', async () => {
    const clientId = await registerClient(host.origin, 'wrong redirect client')
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const authorize = new URL(host.origin + '/oauth/authorize')
    authorize.searchParams.set('response_type', 'code')
    authorize.searchParams.set('client_id', clientId)
    authorize.searchParams.set('redirect_uri', 'http://127.0.0.1:32123/not-registered')
    authorize.searchParams.set('scope', 'mcp:health')
    authorize.searchParams.set('state', 'state-' + randomUUID())
    authorize.searchParams.set('code_challenge', challenge)
    authorize.searchParams.set('code_challenge_method', 'S256')
    authorize.searchParams.set('resource', host.origin + '/mcp')

    const response = await fetch(authorize, { headers: { 'x-test-login': 'allow' } })
    expect(response.status).toBe(400)
    const body = await response.json() as { error: string }
    expect(body.error).toBe('invalid_request')
  })

  it('rejects a token exchange with the wrong PKCE verifier', async () => {
    const consent = await startConsent(host.origin)
    const approval = await postConsent(host.origin, consent.consentId, 'approve')
    expect(approval.status).toBe(302)
    const code = new URL(approval.headers.get('location') ?? '').searchParams.get('code')
    expect(code).toBeTruthy()

    const tokenResponse = await postForm(host.origin, '/oauth/token', {
      grant_type: 'authorization_code',
      client_id: consent.clientId,
      redirect_uri: consent.redirectUri,
      code: code ?? '',
      code_verifier: randomBytes(32).toString('base64url'),
      resource: host.origin + '/mcp',
    })
    expect(tokenResponse.status).toBe(400)
    const body = await tokenResponse.json() as { error: string }
    expect(body.error).toBe('invalid_grant')
  })

  it('rejects an expired consent', async () => {
    const consent = await startConsent(host.origin)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 11 * 60_000)
      const response = await postConsent(host.origin, consent.consentId, 'approve')
      expect(response.status).toBe(400)
      const body = await response.json() as { error: string; error_description?: string }
      expect(body.error).toBe('invalid_request')
      expect(body.error_description).toContain('expired')
    } finally {
      vi.useRealTimers()
    }
  })
})
