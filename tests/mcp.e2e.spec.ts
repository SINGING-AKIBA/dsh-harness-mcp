import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import HarnessMcp from '../src/index.js'
import { createTestHost, type TestHost } from './support.js'

const { version: pluginVersion } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }

describe('remote MCP Streamable HTTP endpoint', () => {
  let host: TestHost
  let client: Client

  beforeAll(async () => {
    host = await createTestHost()
    await host.ctx.plugin(HarnessMcp)
    client = new Client(
      { name: 'dsh-harness-mcp-test', version: '0.0.0' },
      { capabilities: {} },
    )
    await client.connect(new StreamableHTTPClientTransport(new URL(host.origin + '/mcp')))
  })

  afterAll(async () => {
    await client.close()
    await host.dispose()
  })

  it('discovers the bootstrap tool over the real MCP protocol', async () => {
    const result = await client.listTools()
    expect(result.tools.map(tool => tool.name)).toEqual(['health'])
  })

  it('executes health over Streamable HTTP', async () => {
    const result = await client.callTool({ name: 'health', arguments: {} })
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toMatchObject({
      status: 'ok',
      service: 'dsh-harness-mcp',
      version: pluginVersion,
    })
  })
})
