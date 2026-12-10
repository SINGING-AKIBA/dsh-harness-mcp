import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as ConnectionPlugin from '@deepseek-ai/dsh-client-connection'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'

export interface TestHost {
  ctx: Context
  origin: string
  storageRoot: string
  dispose: () => Promise<void>
}

/** Compose the same public Host services required by the installed plugin. */
export async function createTestHost(): Promise<TestHost> {
  const storageRoot = await mkdtemp(join(tmpdir(), 'dsh-harness-mcp-'))
  const ctx = new Context()

  try {
    await ctx.plugin(Storage)
    await ctx.plugin(StorageJson, { root: storageRoot })
    await ctx.plugin(StorageDomain, { backend: 'json' })
    await ctx.plugin(ConnectionPlugin)
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })

    return {
      ctx,
      origin: ctx.webServer.getOrigin(),
      storageRoot,
      dispose: async () => {
        await ctx.fiber.dispose()
        await rm(storageRoot, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await ctx.fiber.dispose()
    await rm(storageRoot, { recursive: true, force: true })
    throw error
  }
}
