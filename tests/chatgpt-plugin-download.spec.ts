import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import type { Principal } from '@deepseek-ai/dsh-typert-protocol'
import HarnessMcp from '../src/index.js'
import { SUPPORTED_SCOPES } from '../src/oauth/utils.js'
import { createTestHost, type TestHost } from './support.js'

interface PluginManifest {
  name?: string
  skills?: string
  mcpServers?: string
}

interface PluginMcpConfig {
  mcpServers?: {
    'dsh-harness'?: {
      type?: string
      url?: string
      oauth_resource?: string
      extensions?: {
        'com.openai'?: {
          auth?: {
            authorizationUrl?: string
            tokenUrl?: string
            registrationUrl?: string
            resource?: string
            baseScopes?: string[]
          }
        }
      }
    }
  }
}

type HeaderSource = {
  headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>
}

function testHeader(request: HeaderSource, name: string): string | undefined {
  if (request.headers instanceof Headers) return request.headers.get(name) ?? undefined
  const key = Object.keys(request.headers).find(item => item.toLowerCase() === name.toLowerCase())
  if (key === undefined) return undefined
  const value = request.headers[key]
  return typeof value === 'string' ? value : value?.[0]
}

describe('ChatGPT plugin archive download', () => {
  const path = '/harness-mcp/chatgpt-plugin.zip'
  const publicOrigin = 'https://harness.example.com'
  let host: TestHost

  beforeAll(async () => {
    host = await createTestHost()
    const owner = host.ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const member = host.ctx.connection.createPeer({
      principal: { kind: 'member', subject: 'member-1' } as unknown as Principal,
    })
    host.ctx.connection.authentication.register({
      authenticate: request => {
        const identity = testHeader(request, 'x-test-identity')
        return identity === 'owner' ? owner : identity === 'member' ? member : undefined
      },
    })
    await host.ctx.plugin(HarnessMcp, {
      oauthEnabled: true,
      publicBaseUrl: publicOrigin,
      accessTokenTtlSeconds: 3600,
      refreshTokenTtlDays: 30,
      projectAllowlist: [],
      projectAccess: [],
    })
  })

  afterAll(async () => {
    await host.dispose()
  })

  it('builds a ZIP for the configured publicBaseUrl and allows only the owner to download it', async () => {
    const response = await fetch(host.origin + path, {
      headers: { 'x-test-identity': 'owner' },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/zip')
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="dsh-harness-chatgpt-plugin.zip"',
    )
    expect(response.headers.get('cache-control')).toBe('no-store')

    const entries = unzipSync(new Uint8Array(await response.arrayBuffer()))
    expect(Object.keys(entries).sort()).toEqual([
      '.codex-plugin/plugin.json',
      '.mcp.json',
      'README.md',
      'skills/dsh-agent/SKILL.md',
    ])
    expect(entries['.mcp.production.json']).toBeUndefined()

    const manifest = JSON.parse(strFromU8(entries['.codex-plugin/plugin.json']!)) as PluginManifest
    expect(manifest.name).toBe('dsh-harness')
    expect(manifest.skills).toBe('./skills/')
    expect(manifest.mcpServers).toBe('./.mcp.json')

    const mcpText = strFromU8(entries['.mcp.json']!)
    expect(mcpText).not.toContain('your-domain.com')
    const mcp = JSON.parse(mcpText) as PluginMcpConfig
    const server = mcp.mcpServers?.['dsh-harness']
    expect(server?.type).toBe('http')
    expect(server?.url).toBe(publicOrigin + '/mcp')
    expect(server?.oauth_resource).toBe(publicOrigin + '/mcp')
    expect(server?.extensions?.['com.openai']?.auth).toMatchObject({
      authorizationUrl: publicOrigin + '/oauth/authorize',
      tokenUrl: publicOrigin + '/oauth/token',
      registrationUrl: publicOrigin + '/oauth/register',
      resource: publicOrigin + '/mcp',
      baseScopes: [...SUPPORTED_SCOPES],
    })
    expect(strFromU8(entries['README.md']!)).toContain('DSH Harness')
    expect(strFromU8(entries['skills/dsh-agent/SKILL.md']!)).toContain('name: dsh-agent')
  })

  it('rejects unauthenticated and non-owner requests', async () => {
    const anonymous = await fetch(host.origin + path)
    expect(anonymous.status).toBe(401)

    const member = await fetch(host.origin + path, {
      headers: { 'x-test-identity': 'member' },
    })
    expect(member.status).toBe(403)
  })

  it('only serves the download with GET or HEAD', async () => {
    const post = await fetch(host.origin + path, {
      method: 'POST',
      headers: { 'x-test-identity': 'owner' },
    })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toContain('GET')
  })

  it('returns 503 to the owner when OAuth is disabled', async () => {
    const other = await createTestHost()
    try {
      const owner = other.ctx.connection.createPeer({ principal: { kind: 'owner' } })
      other.ctx.connection.authentication.register({
        authenticate: request => testHeader(request, 'x-test-identity') === 'owner' ? owner : undefined,
      })
      await other.ctx.plugin(HarnessMcp, {
        oauthEnabled: false,
        publicBaseUrl: '',
        accessTokenTtlSeconds: 3600,
        refreshTokenTtlDays: 30,
        projectAllowlist: [],
        projectAccess: [],
      })
      const response = await fetch(other.origin + path, {
        headers: { 'x-test-identity': 'owner' },
      })
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'oauth_disabled' })
    } finally {
      await other.dispose()
    }
  })
})
