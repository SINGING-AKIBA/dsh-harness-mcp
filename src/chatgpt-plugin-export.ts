import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strToU8, zipSync } from 'fflate'
import { normalizePublicBaseUrl, SUPPORTED_SCOPES } from './oauth/utils.js'

const TEMPLATE_ROOT = fileURLToPath(new URL('../chatgpt-plugin/', import.meta.url))
const STATIC_TEMPLATE_FILES = [
  '.codex-plugin/plugin.json',
  'README.md',
  'skills/dsh-agent/SKILL.md',
] as const

interface McpAuthTemplate {
  authorizationUrl?: string
  tokenUrl?: string
  registrationUrl?: string
  resource?: string
  baseScopes?: string[]
}

interface McpServerTemplate {
  url?: string
  oauth_resource?: string
  extensions?: {
    'com.openai'?: {
      auth?: McpAuthTemplate
    }
  }
}

interface McpTemplate {
  mcpServers?: Record<string, McpServerTemplate | undefined>
}

async function readTemplateFile(relativePath: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(TEMPLATE_ROOT, ...relativePath.split('/'))))
}

/**
 * Build the ChatGPT plugin archive for one Harness deployment.
 * The archive uses the supplied public origin in every MCP and OAuth URL.
 * It contains only public manifest, MCP, skill, and README files.
 * @param publicBaseUrl - The deployment's public HTTPS origin, or loopback HTTP for development.
 * @returns The ZIP archive bytes.
 */
export async function buildChatGPTPluginArchive(publicBaseUrl: string): Promise<Uint8Array> {
  const origin = normalizePublicBaseUrl(publicBaseUrl)
  const templateText = await readFile(join(TEMPLATE_ROOT, '.mcp.production.json'), 'utf8')
  const template = JSON.parse(templateText) as McpTemplate
  const server = template.mcpServers?.['dsh-harness']
  const auth = server?.extensions?.['com.openai']?.auth
  if (server === undefined || auth === undefined) {
    throw new Error('harness-mcp: ChatGPT plugin MCP template is incomplete')
  }

  const mcpUrl = origin + '/mcp'
  server.url = mcpUrl
  server.oauth_resource = mcpUrl
  auth.authorizationUrl = origin + '/oauth/authorize'
  auth.tokenUrl = origin + '/oauth/token'
  auth.registrationUrl = origin + '/oauth/register'
  auth.resource = mcpUrl
  auth.baseScopes = [...SUPPORTED_SCOPES]

  const entries: Record<string, Uint8Array> = {
    '.mcp.json': strToU8(JSON.stringify(template, null, 2) + '\n'),
  }
  for (const file of STATIC_TEMPLATE_FILES) {
    entries[file] = await readTemplateFile(file)
  }
  return zipSync(entries, { level: 9 })
}
