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
}

export const Config: z<Config> = z.object({
  oauthEnabled: z.boolean().default(false),
  publicBaseUrl: z.string().default(''),
  accessTokenTtlSeconds: z.natural().min(60).max(86_400).default(3_600),
  refreshTokenTtlDays: z.natural().min(1).max(365).default(30),
})
