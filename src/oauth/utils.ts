import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { ConnectionTrustRequest } from '@deepseek-ai/dsh-client-connection'
import type { Principal } from '@deepseek-ai/dsh-typert-protocol'

export const SUPPORTED_SCOPES = [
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
] as const

export type SupportedScope = typeof SUPPORTED_SCOPES[number]

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getHeader(
  headers: ConnectionTrustRequest['headers'],
  name: string,
): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue
    if (typeof value === 'string') return value
    return value?.[0]
  }
  return undefined
}

export function parseBearerToken(headers: ConnectionTrustRequest['headers']): string | undefined {
  const value = getHeader(headers, 'authorization')
  if (value === undefined) return undefined
  const match = /^Bearer\s+([A-Za-z0-9_-]{32,})$/i.exec(value.trim())
  return match?.[1]
}

export function randomOpaqueToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashToken(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function pkceS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url')
}

export function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (!isRecord(value)) return value
  const entries = Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => [key, canonicalize(item)] as const)
  return Object.fromEntries(entries)
}

export function principalFingerprint(principal: Principal): string {
  return hashToken(JSON.stringify(canonicalize(principal)))
}

/** Stable non-secret profile identifier shared by OAuth, project and task authorization. */
export function principalProfileId(principal: Principal): string {
  return 'dsh-' + principalFingerprint(principal).slice(0, 20)
}

export function normalizePublicBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('harness-mcp: publicBaseUrl must be an absolute HTTPS origin')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== ''
    || (url.pathname !== '' && url.pathname !== '/')
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
    throw new Error('harness-mcp: publicBaseUrl must be an HTTPS origin (HTTP is allowed only for loopback development)')
  }
  return url.origin
}

export function validateRedirectUri(value: string): void {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('redirect URI must be an absolute URL')
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  if (url.username !== '' || url.password !== '' || url.hash !== ''
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
    throw new Error('redirect URI must use HTTPS or loopback HTTP and must not contain credentials or a fragment')
  }
}

export function parseScopes(value: string): string[] {
  const scopes = [...new Set(value.split(/\s+/).map(scope => scope.trim()).filter(Boolean))]
  const supported = new Set<string>(SUPPORTED_SCOPES)
  const unsupported = scopes.find(scope => !supported.has(scope))
  if (unsupported !== undefined) {
    throw new Error('unsupported scope: ' + unsupported)
  }
  return scopes
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function isValidCodeVerifier(value: string): boolean {
  return value.length >= 43 && value.length <= 128 && /^[A-Za-z0-9._~-]+$/.test(value)
}

export function isValidCodeChallenge(value: string): boolean {
  return value.length === 43 && /^[A-Za-z0-9_-]+$/.test(value)
}
