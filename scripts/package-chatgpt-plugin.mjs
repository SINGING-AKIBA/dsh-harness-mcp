#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..')
const DEFAULT_PLUGIN_ROOT = join(REPO_ROOT, 'chatgpt-plugin')
const DEFAULT_DIST_DIR = join(REPO_ROOT, 'dist')
const LOCAL_ORIGIN = 'http://127.0.0.1:3080'
const PLACEHOLDER_ORIGIN = 'https://your-domain.com'
const OUTPUT_NAMES = {
  local: 'dsh-harness-chatgpt-plugin-local.zip',
  production: 'dsh-harness-chatgpt-plugin-production.zip',
}
const CATEGORIES = [
  'Productivity',
  'Creativity',
  'Developer Tools',
  'Business & Operations',
  'Data & Analytics',
  'Communication',
  'Education & Research',
  'Security',
  'Finance',
  'Healthcare',
  'Travel',
  'Entertainment',
  'Other',
]
const SCOPES = [
  'mcp:health',
  'profile:read',
  'projects:read',
  'sessions:read',
  'sessions:write',
  'tasks:read',
  'tasks:execute',
  'tasks:write',
  'tasks:cancel',
  'artifacts:read',
  'offline_access',
]
const FORBIDDEN_KEYS = new Set([
  'clientSecret',
  'client_secret',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'privateKey',
  'private_key',
  'password',
])
const REQUIRED_ARCHIVE_ENTRIES = [
  '.codex-plugin/plugin.json',
  '.mcp.json',
  'README.md',
]

function fail(message) {
  throw new Error(message)
}

function check(errors, condition, message) {
  if (!condition) errors.push(message)
}

function readJson(file) {
  const text = readFileSync(file, 'utf8')
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(`${relative(REPO_ROOT, file)} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isHttpsUrl(value) {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:'
  } catch {
    return false
  }
}

function normalizeProductionOrigin(value) {
  const url = new URL(value)
  const pathname = url.pathname === '' ? '/' : url.pathname
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== ''
    || url.search !== '' || url.hash !== '' || pathname !== '/') {
    fail('--origin must be an HTTPS origin without credentials, path, query, or fragment')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
    fail('--origin must not be a loopback address for production')
  }
  return url.origin
}

function relativeLuminance(hex) {
  const channels = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
  const [r, g, b] = channels.map(value => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function parseFrontmatter(text) {
  const normalized = text.replaceAll('\r\n', '\n')
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized)
  if (match === null) return {}
  const fields = {}
  for (const line of match[1].split('\n')) {
    const field = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (field === null) continue
    fields[field[1]] = field[2].replace(/^(['"])(.*)\1$/, '$2').trim()
  }
  return fields
}

function validateSkillTree(root, errors) {
  const skillsDir = join(root, 'skills')
  if (!existsSync(skillsDir) || !statSync(skillsDir).isDirectory()) {
    errors.push('skills/ directory is missing')
    return 0
  }
  let count = 0
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const skillFile = join(skillsDir, entry.name, 'SKILL.md')
    if (!existsSync(skillFile)) {
      errors.push(`skills/${entry.name}/SKILL.md is missing`)
      continue
    }
    count += 1
    const fields = parseFrontmatter(readFileSync(skillFile, 'utf8'))
    check(errors, typeof fields.name === 'string' && fields.name.length > 0, `skills/${entry.name}/SKILL.md needs frontmatter name`)
    check(errors, fields.name === entry.name, `skills/${entry.name}/SKILL.md name must match its directory`)
    check(errors, typeof fields.description === 'string' && fields.description.length > 0, `skills/${entry.name}/SKILL.md needs frontmatter description`)
  }
  check(errors, count > 0, 'skills/ must contain at least one skill directory with SKILL.md')
  return count
}

function validateManifest(manifest, root, errors) {
  check(errors, isObject(manifest), 'plugin manifest must be a JSON object')
  if (!isObject(manifest)) return
  check(errors, typeof manifest.name === 'string' && /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(manifest.name) && manifest.name.length <= 64,
    'plugin manifest name must be a lowercase hyphenated name of at most 64 characters')
  check(errors, typeof manifest.version === 'string' && manifest.version.length > 0, 'plugin manifest version is required')
  check(errors, typeof manifest.description === 'string' && manifest.description.length > 0, 'plugin manifest description is required')
  check(errors, isObject(manifest.author) && typeof manifest.author.name === 'string' && manifest.author.name.length > 0, 'plugin manifest author.name is required')
  check(errors, manifest.skills === './skills/', 'plugin manifest skills must be "./skills/"')
  check(errors, manifest.mcpServers === './.mcp.json', 'plugin manifest mcpServers must be "./.mcp.json"')
  check(errors, existsSync(join(root, '.mcp.json')), '.mcp.json referenced by the manifest is missing')
  check(errors, existsSync(join(root, 'skills')) && statSync(join(root, 'skills')).isDirectory(), './skills/ referenced by the manifest is missing')
  validateSkillTree(root, errors)

  const iface = manifest.interface
  check(errors, isObject(iface), 'plugin manifest interface must be an object')
  if (!isObject(iface)) return
  check(errors, typeof iface.displayName === 'string' && iface.displayName.length > 0 && iface.displayName.length <= 30,
    'interface.displayName is required and must be at most 30 characters')
  check(errors, typeof iface.shortDescription === 'string' && iface.shortDescription.length > 0
    && iface.shortDescription.length <= 30 && !iface.shortDescription.includes('\n'),
  'interface.shortDescription is required, must fit on one line, and must be at most 30 characters')
  check(errors, typeof iface.longDescription === 'string' && iface.longDescription.length > 0 && iface.longDescription.length <= 4000,
    'interface.longDescription is required and must be at most 4,000 characters')
  check(errors, typeof iface.developerName === 'string' && iface.developerName.length > 0 && iface.developerName.length <= 80,
    'interface.developerName is required and must be at most 80 characters')
  if (iface.category !== undefined) {
    check(errors, CATEGORIES.includes(iface.category), `interface.category must be one of: ${CATEGORIES.join(', ')}`)
  }
  if (iface.capabilities !== undefined) {
    check(errors, Array.isArray(iface.capabilities) && iface.capabilities.length <= 20, 'interface.capabilities must be an array of at most 20 entries')
    if (Array.isArray(iface.capabilities)) {
      for (const capability of iface.capabilities) {
        check(errors, typeof capability === 'string' && capability.length > 0 && capability.length <= 120, 'each interface.capabilities entry must be a non-empty string of at most 120 characters')
      }
    }
  }
  if (iface.websiteURL !== undefined) check(errors, isHttpsUrl(iface.websiteURL), 'interface.websiteURL must be an HTTPS URL')
  for (const key of ['privacyPolicyURL', 'termsOfServiceURL', 'supportURL']) {
    if (iface[key] !== undefined) check(errors, isHttpsUrl(iface[key]), `interface.${key} must be an HTTPS URL`)
  }
  if (iface.brandColor !== undefined) {
    check(errors, typeof iface.brandColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(iface.brandColor), 'interface.brandColor must be a six-digit hex color')
    if (typeof iface.brandColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(iface.brandColor)) {
      const contrast = 1.05 / (relativeLuminance(iface.brandColor) + 0.05)
      check(errors, contrast >= 2, 'interface.brandColor must have at least 2:1 contrast against white')
    }
  }
  if (iface.defaultPrompt !== undefined) {
    const prompts = Array.isArray(iface.defaultPrompt) ? iface.defaultPrompt : [iface.defaultPrompt]
    check(errors, prompts.length <= 3, 'interface.defaultPrompt must contain at most three prompts')
    for (const prompt of prompts) {
      check(errors, typeof prompt === 'string' && prompt.length > 0 && prompt.length <= 128 && !prompt.includes('\n'),
        'each interface.defaultPrompt entry must be a single-line non-empty string of at most 128 characters')
    }
  }
}

function validateAuth(auth, origin, url, errors) {
  check(errors, isObject(auth), 'mcp auth configuration is missing')
  if (!isObject(auth)) return
  check(errors, auth.type === 'oauth', 'mcp auth.type must be "oauth"')
  check(errors, auth.authorizationUrl === `${origin}/oauth/authorize`, `mcp auth.authorizationUrl must be ${origin}/oauth/authorize`)
  check(errors, auth.tokenUrl === `${origin}/oauth/token`, `mcp auth.tokenUrl must be ${origin}/oauth/token`)
  check(errors, auth.registrationUrl === `${origin}/oauth/register`, `mcp auth.registrationUrl must be ${origin}/oauth/register`)
  check(errors, isObject(auth.client) && Object.keys(auth.client).length === 1 && auth.client.mode === 'dcr', 'mcp auth.client must contain only mode "dcr"')
  check(errors, auth.resource === url, 'mcp auth.resource must equal the MCP server URL')
  check(errors, Array.isArray(auth.baseScopes) && auth.baseScopes.length === SCOPES.length && SCOPES.every(scope => auth.baseScopes.includes(scope)),
    'mcp auth.baseScopes must include every supported DSH scope exactly once')
  const keys = new Set([...Object.keys(auth), ...(isObject(auth.client) ? Object.keys(auth.client) : [])])
  for (const key of keys) check(errors, !FORBIDDEN_KEYS.has(key), `mcp auth must not contain secret field ${key}`)
}

function validateMcpConfig(mcp, target, origin, errors) {
  check(errors, isObject(mcp) && isObject(mcp.mcpServers), 'mcp configuration must contain an mcpServers object')
  if (!isObject(mcp) || !isObject(mcp.mcpServers)) return
  check(errors, isObject(mcp.mcpServers['dsh-harness']), 'mcpServers must contain dsh-harness')
  const server = mcp.mcpServers['dsh-harness']
  if (!isObject(server)) return
  check(errors, server.type === 'http', 'dsh-harness server type must be "http"')
  const url = typeof server.url === 'string' ? server.url : ''
  check(errors, url === `${origin}/mcp`, `dsh-harness server url must be ${origin}/mcp`)
  check(errors, server.oauth_resource === url, 'dsh-harness oauth_resource must equal its url')
  const auth = server.extensions?.['com.openai']?.auth
  validateAuth(auth, origin, url, errors)
  check(errors, target === 'production' || origin === LOCAL_ORIGIN, 'local configuration must use the loopback DSH origin')
}

function validateSource(root = DEFAULT_PLUGIN_ROOT) {
  const errors = []
  const manifestPath = join(root, '.codex-plugin', 'plugin.json')
  const localPath = join(root, '.mcp.json')
  const productionPath = join(root, '.mcp.production.json')
  for (const [label, file] of [['.codex-plugin/plugin.json', manifestPath], ['.mcp.json', localPath], ['.mcp.production.json', productionPath], ['README.md', join(root, 'README.md')]]) {
    check(errors, existsSync(file), `${label} is missing`)
  }
  if (errors.length > 0) fail(errors.join('\n'))
  const manifest = readJson(manifestPath)
  const local = readJson(localPath)
  const production = readJson(productionPath)
  validateManifest(manifest, root, errors)
  validateMcpConfig(local, 'local', LOCAL_ORIGIN, errors)
  validateMcpConfig(production, 'production', PLACEHOLDER_ORIGIN, errors)

  const files = walk(root)
  for (const file of files) {
    const parts = file.split('/')
    check(errors, !parts.includes('node_modules') && !parts.includes('.git'), `${file} is a disallowed development path`)
    check(errors, !parts.some(part => part === '.env' || part.startsWith('.env.')), `${file} is a disallowed environment file`)
    check(errors, file.split('/').length <= 20, `${file} exceeds the maximum archive depth`)
  }
  if (errors.length > 0) fail(errors.join('\n'))
  return {
    manifest,
    local,
    production,
    files: files.filter(file => file !== '.mcp.production.json'),
  }
}

function walk(dir, base = dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      files.push(...walk(join(dir, entry.name), base))
      continue
    }
    files.push(relative(base, join(dir, entry.name)).split(sep).join('/'))
  }
  return files.sort()
}

function validateArchive(zipBytes, target, expectedOrigin, errors) {
  const entries = unzipSync(new Uint8Array(zipBytes))
  const names = Object.keys(entries).sort()
  check(errors, names.length <= 5000, 'archive contains more than 5,000 entries')
  let uncompressedBytes = 0
  for (const name of names) {
    const bytes = entries[name]
    uncompressedBytes += bytes.length
    check(errors, !name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..') && !name.split('/').includes(''), `unsafe archive entry: ${name}`)
    check(errors, name.split('/').length <= 20, `archive entry is too deep: ${name}`)
    check(errors, !name.split('/').includes('node_modules'), `archive contains node_modules: ${name}`)
    check(errors, !name.split('/').some(part => part === '.env' || part.startsWith('.env.')), `archive contains environment file: ${name}`)
  }
  check(errors, zipBytes.length <= 100 * 1024 * 1024, 'archive exceeds 100 MB compressed')
  check(errors, uncompressedBytes <= 512 * 1024 * 1024, 'archive exceeds 512 MiB uncompressed')
  for (const required of REQUIRED_ARCHIVE_ENTRIES) check(errors, required in entries, `archive is missing ${required}`)
  check(errors, names.some(name => /^skills\/[^/]+\/SKILL\.md$/.test(name)), 'archive is missing skills/*/SKILL.md')
  check(errors, !('.mcp.production.json' in entries), 'archive must not contain the production source template')
  if (errors.length > 0) return

  const manifest = JSON.parse(strFromU8(entries['.codex-plugin/plugin.json']))
  const mcp = JSON.parse(strFromU8(entries['.mcp.json']))
  validateManifest(manifest, DEFAULT_PLUGIN_ROOT, errors)
  validateMcpConfig(mcp, target, expectedOrigin, errors)
  check(errors, mcp.mcpServers['dsh-harness'].url === `${expectedOrigin}/mcp`, 'archive MCP URL does not match its target origin')
  void strFromU8(entries['skills/dsh-agent/SKILL.md'])
}

function buildPackage(target, options = {}) {
  const root = options.pluginRoot ?? DEFAULT_PLUGIN_ROOT
  const outDir = options.outDir ?? DEFAULT_DIST_DIR
  const source = validateSource(root)
  let origin
  let mcp
  let template = false
  if (target === 'local') {
    if (options.origin !== undefined) fail('--origin is only valid for the production target')
    origin = LOCAL_ORIGIN
    mcp = source.local
  } else if (target === 'production') {
    template = options.origin === undefined
    origin = options.origin === undefined ? PLACEHOLDER_ORIGIN : normalizeProductionOrigin(options.origin)
    mcp = source.production
    if (!template) {
      const productionText = JSON.stringify(mcp, null, 2).replaceAll(PLACEHOLDER_ORIGIN, origin)
      mcp = JSON.parse(productionText)
    }
  } else {
    fail(`unknown target ${target}`)
  }
  const errors = []
  validateMcpConfig(mcp, target, origin, errors)
  if (errors.length > 0) fail(errors.join('\n'))

  const entries = {}
  for (const file of source.files) {
    entries[file] = file === '.mcp.json' && target === 'production' ? strToU8(JSON.stringify(mcp, null, 2) + '\n') : new Uint8Array(readFileSync(join(root, ...file.split('/'))))
  }
  // Local archives must not carry the production-only source file.
  delete entries['.mcp.production.json']
  const zipBytes = zipSync(entries, { level: 9 })
  const archiveErrors = []
  validateArchive(zipBytes, target, origin, archiveErrors)
  if (archiveErrors.length > 0) fail(archiveErrors.join('\n'))

  mkdirSync(outDir, { recursive: true })
  const outFile = join(outDir, OUTPUT_NAMES[target])
  writeFileSync(outFile, zipBytes)
  return { target, outFile, origin, template }
}

function parseArgs(argv) {
  const args = [...argv]
  let command = 'all'
  if (args[0] !== undefined && !args[0].startsWith('--')) command = args.shift()
  const options = {}
  while (args.length > 0) {
    const arg = args.shift()
    if (arg === '--') {
      continue
    } else if (arg === '--help' || arg === '-h') {
      command = 'help'
    } else if (arg === '--origin') {
      if (args.length === 0) fail('--origin requires a value')
      options.origin = args.shift()
    } else if (arg.startsWith('--origin=')) {
      options.origin = arg.slice('--origin='.length)
    } else if (arg === '--out-dir') {
      if (args.length === 0) fail('--out-dir requires a value')
      options.outDir = resolve(args.shift())
    } else if (arg.startsWith('--out-dir=')) {
      options.outDir = resolve(arg.slice('--out-dir='.length))
    } else {
      fail(`unknown argument ${arg}`)
    }
  }
  return { command, options }
}

function printHelp() {
  console.log(`Usage:
  node scripts/package-chatgpt-plugin.mjs validate
  node scripts/package-chatgpt-plugin.mjs local [--out-dir <directory>]
  node scripts/package-chatgpt-plugin.mjs production [--origin <https-origin>] [--out-dir <directory>]
  node scripts/package-chatgpt-plugin.mjs all [--origin <https-origin>] [--out-dir <directory>]

Commands:
  validate    Validate chatgpt-plugin manifests, MCP OAuth settings, and skills.
  local       Build the loopback ZIP for same-machine DSH testing.
  production  Build the HTTPS production ZIP; without --origin it keeps the placeholder.
  all         Build both ZIP archives after source validation.

Outputs:
  dist/dsh-harness-chatgpt-plugin-local.zip
  dist/dsh-harness-chatgpt-plugin-production.zip`)
}

function main(argv = process.argv.slice(2)) {
  const { command, options } = parseArgs(argv)
  if (command === 'help') {
    printHelp()
    return
  }
  if (command === 'validate') {
    if (options.origin !== undefined || options.outDir !== undefined) fail('validate does not accept --origin or --out-dir')
    validateSource()
    console.log('Validated chatgpt-plugin source files.')
    return
  }
  if (!['local', 'production', 'all'].includes(command)) fail(`unknown command ${command}`)
  if (command === 'local') {
    const result = buildPackage('local', options)
    console.log(`Built ${relative(REPO_ROOT, result.outFile)} for ${result.origin}.`)
    return
  }
  if (command === 'production') {
    const result = buildPackage('production', options)
    console.log(`Built ${relative(REPO_ROOT, result.outFile)} for ${result.origin}.`)
    if (result.template) console.warn('WARNING: production archive contains the placeholder origin https://your-domain.com; replace it with --origin before deployment.')
    return
  }
  validateSource()
  const local = buildPackage('local', options)
  console.log(`Built ${relative(REPO_ROOT, local.outFile)} for ${local.origin}.`)
  const production = buildPackage('production', options)
  console.log(`Built ${relative(REPO_ROOT, production.outFile)} for ${production.origin}.`)
  if (production.template) console.warn('WARNING: production archive contains the placeholder origin https://your-domain.com; replace it with --origin before deployment.')
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main()
  } catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}

export { buildPackage, validateSource, LOCAL_ORIGIN, PLACEHOLDER_ORIGIN }
