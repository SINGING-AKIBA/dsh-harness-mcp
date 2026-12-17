import z from '@deepseek-ai/schemastery'

/** Runtime configuration for the remote MCP endpoint and its OAuth server. */
export interface Config {
  /** Enable OAuth 2.1 and protect the MCP endpoint. Keep false for local health-only development. */
  oauthEnabled: boolean
  /** Public HTTPS origin used as OAuth issuer and MCP resource origin. */
  publicBaseUrl: string
  /** Access-token lifetime in seconds. */
  accessTokenTtlSeconds: number
  /** Sliding refresh-token lifetime in days. */
  refreshTokenTtlDays: number
  /** Explicit project roots used only when the Host has no Workspace Registry. */
  projectAllowlist: Array<{ id: string; title: string; path: string }>
  /** Non-owner project grants keyed by the stable profileId returned by get_profile. */
  projectAccess: Array<{ profileId: string; projectIds: string[] }>
}

export const Config: z<Config> = z.object({
  oauthEnabled: z.boolean().default(false),
  publicBaseUrl: z.string().default(''),
  accessTokenTtlSeconds: z.natural().min(60).max(86_400).default(3_600),
  refreshTokenTtlDays: z.natural().min(1).max(365).default(30),
  projectAllowlist: z.array(z.object({
    id: z.string().min(8).max(128),
    title: z.string().min(1).max(120),
    path: z.string().min(1).max(4096),
  })).default([]),
  projectAccess: z.array(z.object({
    profileId: z.string().min(1).max(64),
    projectIds: z.array(z.string().min(8).max(128)),
  })).default([]),
})
