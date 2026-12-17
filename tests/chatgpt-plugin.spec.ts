import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const scriptPath = join(repoRoot, 'scripts', 'package-chatgpt-plugin.mjs')

function build(target: 'local' | 'production', extra: string[] = []): ReturnType<typeof unzipSync> {
  const outDir = mkdtempSync(join(tmpdir(), 'dsh-chatgpt-plugin-'))
  try {
    execFileSync(process.execPath, [scriptPath, target, '--out-dir', outDir, ...extra], { encoding: 'utf8', stdio: 'pipe' })
    const zipPath = join(outDir, `dsh-harness-chatgpt-plugin-${target}.zip`)
    return unzipSync(new Uint8Array(readFileSync(zipPath)))
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}

describe('ChatGPT plugin archive', () => {
  it('contains the manifest, MCP config, and skill paths accepted by the ChatGPT importer', () => {
    for (const target of ['local', 'production'] as const) {
      const entries = build(target)
      expect(Object.keys(entries).sort()).toEqual([
        '.codex-plugin/plugin.json',
        '.mcp.json',
        'README.md',
        'skills/dsh-agent/SKILL.md',
      ])
      const manifest = JSON.parse(strFromU8(entries['.codex-plugin/plugin.json']!)) as Record<string, unknown>
      expect(manifest.name).toBe('dsh-harness')
      expect(manifest.skills).toBe('./skills/')
      expect(manifest.mcpServers).toBe('./.mcp.json')
      const mcp = JSON.parse(strFromU8(entries['.mcp.json']!)) as {
        mcpServers: { 'dsh-harness': { url: string; extensions: { 'com.openai': { auth: { client: { mode: string }; registrationUrl: string } } } } }
      }
      const server = mcp.mcpServers['dsh-harness']
      expect(server.extensions['com.openai'].auth.client.mode).toBe('dcr')
      expect(server.extensions['com.openai'].auth.registrationUrl).toMatch(/\/oauth\/register$/)
      expect(server.url.startsWith(target === 'local' ? 'http://127.0.0.1:3080' : 'https://your-domain.com')).toBe(true)
      expect(entries['.mcp.production.json']).toBeUndefined()
    }
  })

  it('builds a production archive with a supplied HTTPS origin and rejects loopback origins', () => {
    const entries = build('production', ['--origin', 'https://harness.example.com'])
    const mcp = JSON.parse(strFromU8(entries['.mcp.json']!)) as {
      mcpServers: { 'dsh-harness': { url: string; extensions: { 'com.openai': { auth: { authorizationUrl: string; registrationUrl: string } } } } }
    }
    const server = mcp.mcpServers['dsh-harness']
    expect(server.url).toBe('https://harness.example.com/mcp')
    expect(server.extensions['com.openai'].auth.authorizationUrl).toBe('https://harness.example.com/oauth/authorize')
    expect(server.extensions['com.openai'].auth.registrationUrl).toBe('https://harness.example.com/oauth/register')

    expect(() => build('production', ['--origin', 'https://127.0.0.1:3080'])).toThrow()
  })

  it('ships a skill with frontmatter matching its directory', () => {
    const skill = readFileSync(join(repoRoot, 'chatgpt-plugin', 'skills', 'dsh-agent', 'SKILL.md'), 'utf8')
    expect(skill).toMatch(/^---\r?\nname: dsh-agent\r?\ndescription: .+\r?\n---/)
  })
})
