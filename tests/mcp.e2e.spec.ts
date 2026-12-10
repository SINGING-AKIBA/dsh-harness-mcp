import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import HarnessMcp from '../src/index.js'

describe('remote MCP Streamable HTTP endpoint', () => {
  const ctx = new Context()
  const client = new Client(
    { name: 'dsh-harness-mcp-test', version: '0.0.0' },
    { capabilities: {} },
  )

  beforeAll(async () => {
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    await ctx.plugin(HarnessMcp)
    const transport = new StreamableHTTPClientTransport(new URL(ctx.webServer.getOrigin() + '/mcp'))
    await client.connect(transport)
  })

  afterAll(async () => {
    await client.close()
    await ctx.fiber.dispose()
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
      version: '0.1.0',
    })
  })
})
