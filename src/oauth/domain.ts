import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { Principal } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'

const principalSchema = z.custom<Principal>((value) => {
  return typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && typeof (value as { kind?: unknown }).kind === 'string'
})

const clientSchema = z.object({
  clientId: z.string().min(1),
  clientName: z.string().min(1).max(120),
  redirectUris: z.array(z.string()).min(1).max(20),
  grantTypes: z.array(z.enum(['authorization_code', 'refresh_token'])),
  responseTypes: z.array(z.literal('code')),
  defaultScopes: z.array(z.string()),
  createdAt: z.number(),
})

const consentSchema = z.object({
  consentId: z.string().min(1),
  clientId: z.string().min(1),
  clientName: z.string().min(1),
  redirectUri: z.string().min(1),
  state: z.string().min(1),
  codeChallenge: z.string().min(1),
  resource: z.string().min(1),
  scopes: z.array(z.string()),
  principal: principalSchema,
  principalFingerprint: z.string().min(1),
  expiresAt: z.number(),
})

const codeSchema = z.object({
  clientId: z.string().min(1),
  redirectUri: z.string().min(1),
  codeChallenge: z.string().min(1),
  resource: z.string().min(1),
  scopes: z.array(z.string()),
  principal: principalSchema,
  expiresAt: z.number(),
})

const grantSchema = z.object({
  grantId: z.string().min(1),
  clientId: z.string().min(1),
  principal: principalSchema,
  resource: z.string().min(1),
  scopes: z.array(z.string()),
  accessTokenHash: z.string().min(1),
  accessTokenExpiresAt: z.number(),
  refreshTokenHash: z.string().optional(),
  refreshTokenExpiresAt: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
})

export type OAuthClientRecord = z.infer<typeof clientSchema>
export type OAuthConsentRecord = z.infer<typeof consentSchema>
export type OAuthCodeRecord = z.infer<typeof codeSchema>
export type OAuthGrantRecord = z.infer<typeof grantSchema>

export const OAuthDomain = defineDomain({
  name: 'dsh_harness_mcp_oauth',
  version: 1,
  tables: {
    clients: domainTable<string, OAuthClientRecord>(clientSchema),
    consents: domainTable<string, OAuthConsentRecord>(consentSchema),
    codes: domainTable<string, OAuthCodeRecord>(codeSchema),
    grants: domainTable<string, OAuthGrantRecord>(grantSchema),
  },
})

export type OAuthDomainHandle = Domain<typeof OAuthDomain>
