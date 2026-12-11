import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-storage-domain'
import type { ConnectionTrustRequest, PeerScope } from '@deepseek-ai/dsh-client-connection'
import type { Principal } from '@deepseek-ai/dsh-typert-protocol'
import { OAuthDomain } from './domain.js'
import type { AuditService } from '../audit.js'
import type {
  OAuthClientRecord,
  OAuthCodeRecord,
  OAuthConsentRecord,
  OAuthDomainHandle,
  OAuthGrantRecord,
} from './domain.js'
import {
  constantTimeEqual,
  hashToken,
  isRecord,
  isValidCodeChallenge,
  isValidCodeVerifier,
  normalizePublicBaseUrl,
  parseBearerToken,
  parseScopes,
  pkceS256,
  principalFingerprint,
  principalProfileId,
  randomOpaqueToken,
  SUPPORTED_SCOPES,
  validateRedirectUri,
} from './utils.js'

export interface OAuthServiceConfig {
  publicBaseUrl: string
  accessTokenTtlSeconds: number
  refreshTokenTtlDays: number
}

export interface AuthorizationRequest {
  clientId: string
  redirectUri: string
  responseType: string
  state: string
  codeChallenge: string
  codeChallengeMethod: string
  resource: string
  scope: string
}

export interface AuthorizationConsent {
  consentId: string
  clientName: string
  /** Exact origin of the registered callback; allowed as the form's redirect target. */
  redirectOrigin: string
  scopes: string[]
}

export interface TokenResponse {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  scope: string
  refresh_token?: string
}

export class OAuthError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'OAuthError'
  }
}

/** OAuth authorization server state backed by the Harness Storage Domain. */
export class OAuthService {
  readonly publicBaseUrl: string
  readonly resourceUrl: string
  readonly scopesSupported = [...SUPPORTED_SCOPES]

  private readonly clients
  private readonly consents
  private readonly codes
  private readonly grants
  private readonly accessIndex = new Map<string, string>()
  private readonly refreshIndex = new Map<string, string>()
  private readonly peersByGrant = new Map<string, PeerScope>()
  private readonly grantsByPeer = new Map<PeerScope['id'], OAuthGrantRecord>()
  private codeExchangeTail: Promise<void> = Promise.resolve()

  private constructor(
    private readonly ctx: Context,
    private readonly domain: OAuthDomainHandle,
    private readonly config: OAuthServiceConfig,
    private readonly audit?: AuditService,
  ) {
    this.publicBaseUrl = normalizePublicBaseUrl(config.publicBaseUrl)
    this.resourceUrl = this.publicBaseUrl + '/mcp'
    this.clients = domain.table('clients')
    this.consents = domain.table('consents')
    this.codes = domain.table('codes')
    this.grants = domain.table('grants')
  }

  static async open(ctx: Context, config: OAuthServiceConfig, audit?: AuditService): Promise<OAuthService> {
    const domain = await ctx.storageDomain.open(OAuthDomain)
    const service = new OAuthService(ctx, domain, config, audit)
    await service.restoreGrants()
    return service
  }

  private async restoreGrants(): Promise<void> {
    const now = Date.now()
    for (const [grantId, grant] of this.grants.entries()) {
      if (grant.accessTokenExpiresAt > now
        || (grant.refreshTokenExpiresAt !== undefined && grant.refreshTokenExpiresAt > now)) {
        this.indexGrant(grant)
      } else {
        await this.grants.delete(grantId)
      }
    }
  }

  private ensurePeer(grant: OAuthGrantRecord): PeerScope {
    const existing = this.peersByGrant.get(grant.grantId)
    if (existing !== undefined && !existing.signal.aborted) {
      this.grantsByPeer.set(existing.id, grant)
      return existing
    }
    const peer = this.ctx.connection.createPeer({
      principal: grant.principal,
      interactions: 'none',
    })
    this.peersByGrant.set(grant.grantId, peer)
    this.grantsByPeer.set(peer.id, grant)
    return peer
  }

  private indexGrant(grant: OAuthGrantRecord): void {
    const now = Date.now()
    if (grant.accessTokenExpiresAt > now) {
      this.accessIndex.set(grant.accessTokenHash, grant.grantId)
      this.ensurePeer(grant)
    }
    if (grant.refreshTokenHash !== undefined
      && grant.refreshTokenExpiresAt !== undefined
      && grant.refreshTokenExpiresAt > now) {
      this.refreshIndex.set(grant.refreshTokenHash, grant.grantId)
    }
  }

  private removeGrantIndexes(grant: OAuthGrantRecord): void {
    this.accessIndex.delete(grant.accessTokenHash)
    if (grant.refreshTokenHash !== undefined) this.refreshIndex.delete(grant.refreshTokenHash)
  }

  private async withCodeExchangeLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.codeExchangeTail
    let release!: () => void
    this.codeExchangeTail = new Promise<void>((resolve) => { release = resolve })
    await previous
    try {
      return await operation()
    } finally {
      release()
    }
  }

  registerClient(input: unknown): Promise<Record<string, unknown>> {
    const operation = () => this.registerClientInner(input)
    return this.audit === undefined
      ? operation()
      : this.audit.run(undefined, { operation: 'oauth.client.register', resourceType: 'oauth_client' }, operation)
  }

  private async registerClientInner(input: unknown): Promise<Record<string, unknown>> {
    if (!isRecord(input)) throw new OAuthError('invalid_client_metadata', 400, 'request body must be an object')
    const rawRedirectUris = input.redirect_uris
    if (!Array.isArray(rawRedirectUris) || rawRedirectUris.length < 1 || rawRedirectUris.length > 20
      || rawRedirectUris.some(uri => typeof uri !== 'string')) {
      throw new OAuthError('invalid_redirect_uri', 400, 'redirect_uris must contain between 1 and 20 absolute URLs')
    }
    const redirectUris = rawRedirectUris as string[]
    try {
      for (const uri of redirectUris) validateRedirectUri(uri)
    } catch (error) {
      throw new OAuthError('invalid_redirect_uri', 400, error instanceof Error ? error.message : String(error))
    }

    const requestedGrantTypes = input.grant_types === undefined
      ? ['authorization_code', 'refresh_token']
      : input.grant_types
    const requestedResponseTypes = input.response_types === undefined
      ? ['code']
      : input.response_types
    if (!Array.isArray(requestedGrantTypes)
      || !requestedGrantTypes.includes('authorization_code')
      || requestedGrantTypes.some(value => value !== 'authorization_code' && value !== 'refresh_token')) {
      throw new OAuthError('invalid_client_metadata', 400, 'only authorization_code and refresh_token grant types are supported')
    }
    if (!Array.isArray(requestedResponseTypes)
      || !requestedResponseTypes.includes('code')
      || requestedResponseTypes.some(value => value !== 'code')) {
      throw new OAuthError('invalid_client_metadata', 400, 'only the code response type is supported')
    }
    if (input.token_endpoint_auth_method !== undefined && input.token_endpoint_auth_method !== 'none') {
      throw new OAuthError('invalid_client_metadata', 400, 'only public clients using token_endpoint_auth_method=none are supported')
    }

    let defaultScopes: string[] = []
    if (input.scope !== undefined) {
      if (typeof input.scope !== 'string') throw new OAuthError('invalid_scope', 400, 'scope must be a string')
      try {
        defaultScopes = parseScopes(input.scope)
      } catch (error) {
        throw new OAuthError('invalid_scope', 400, error instanceof Error ? error.message : String(error))
      }
    }

    const grantTypes = requestedGrantTypes as Array<'authorization_code' | 'refresh_token'>
    const responseTypes = requestedResponseTypes as Array<'code'>
    const clientName = typeof input.client_name === 'string' && input.client_name.trim() !== ''
      ? input.client_name.trim().slice(0, 120)
      : 'MCP client'
    const clientId = randomUUID()
    const record: OAuthClientRecord = {
      clientId,
      clientName,
      redirectUris,
      grantTypes,
      responseTypes,
      defaultScopes,
      createdAt: Date.now(),
    }
    await this.clients.put(clientId, record)
    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(record.createdAt / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: 'none',
      scope: defaultScopes.join(' '),
    }
  }

  beginAuthorization(input: AuthorizationRequest, principal: Principal): Promise<AuthorizationConsent> {
    const operation = () => this.beginAuthorizationInner(input, principal)
    return this.audit === undefined
      ? operation()
      : this.audit.run(principalProfileId(principal), {
        operation: 'oauth.authorization.request',
        resourceType: 'oauth_consent',
        resourceId: input.clientId,
      }, operation)
  }

  private async beginAuthorizationInner(input: AuthorizationRequest, principal: Principal): Promise<AuthorizationConsent> {
    const client = this.clients.get(input.clientId)
    if (client === undefined) throw new OAuthError('invalid_client', 400, 'unknown client_id')
    if (!client.redirectUris.includes(input.redirectUri)) {
      throw new OAuthError('invalid_request', 400, 'redirect_uri does not exactly match a registered URI')
    }
    if (input.responseType !== 'code') throw new OAuthError('unsupported_response_type', 400, 'response_type must be code')
    if (input.codeChallengeMethod !== 'S256' || !isValidCodeChallenge(input.codeChallenge)) {
      throw new OAuthError('invalid_request', 400, 'PKCE S256 code_challenge is required')
    }
    if (input.state.length < 1 || input.state.length > 512) {
      throw new OAuthError('invalid_request', 400, 'state is required and must be at most 512 characters')
    }
    if (input.resource !== this.resourceUrl) {
      throw new OAuthError('invalid_target', 400, 'resource must exactly match this MCP server')
    }

    const requestedScope = input.scope || client.defaultScopes.join(' ') || 'mcp:health'
    let scopes: string[]
    try {
      scopes = parseScopes(requestedScope)
    } catch (error) {
      throw new OAuthError('invalid_scope', 400, error instanceof Error ? error.message : String(error))
    }
    if (scopes.length === 0) scopes = ['mcp:health']
    if (scopes.includes('offline_access') && !client.grantTypes.includes('refresh_token')) {
      throw new OAuthError('invalid_scope', 400, 'client did not register the refresh_token grant type')
    }

    const consentId = randomUUID()
    const consent: OAuthConsentRecord = {
      consentId,
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri: input.redirectUri,
      state: input.state,
      codeChallenge: input.codeChallenge,
      resource: this.resourceUrl,
      scopes,
      principal,
      principalFingerprint: principalFingerprint(principal),
      expiresAt: Date.now() + 10 * 60_000,
    }
    await this.consents.put(consentId, consent)
    return {
      consentId,
      clientName: client.clientName,
      redirectOrigin: new URL(consent.redirectUri).origin,
      scopes,
    }
  }

  approveAuthorization(consentId: string, principal: Principal, approved: boolean): Promise<string> {
    const operation = () => this.approveAuthorizationInner(consentId, principal, approved)
    return this.audit === undefined
      ? operation()
      : this.audit.run(principalProfileId(principal), {
        operation: approved ? 'oauth.consent.approve' : 'oauth.consent.deny',
        resourceType: 'oauth_consent',
        resourceId: consentId,
      }, operation)
  }

  private async approveAuthorizationInner(consentId: string, principal: Principal, approved: boolean): Promise<string> {
    const consent = this.consents.get(consentId)
    if (consent === undefined || consent.expiresAt <= Date.now()) {
      if (consent !== undefined) await this.consents.delete(consentId)
      throw new OAuthError('invalid_request', 400, 'authorization request expired or was not found')
    }
    if (principalFingerprint(principal) !== consent.principalFingerprint) {
      throw new OAuthError('access_denied', 400, 'authorization must be completed by the same Harness identity')
    }
    await this.consents.delete(consentId)

    const redirect = new URL(consent.redirectUri)
    if (!approved) {
      redirect.searchParams.set('error', 'access_denied')
      redirect.searchParams.set('state', consent.state)
      redirect.searchParams.set('iss', this.publicBaseUrl)
      return redirect.toString()
    }

    const code = randomOpaqueToken()
    const codeRecord: OAuthCodeRecord = {
      clientId: consent.clientId,
      redirectUri: consent.redirectUri,
      codeChallenge: consent.codeChallenge,
      resource: consent.resource,
      scopes: consent.scopes,
      principal: consent.principal,
      expiresAt: Date.now() + 5 * 60_000,
    }
    await this.codes.put(hashToken(code), codeRecord)
    redirect.searchParams.set('code', code)
    redirect.searchParams.set('state', consent.state)
    redirect.searchParams.set('iss', this.publicBaseUrl)
    return redirect.toString()
  }

  exchangeCode(input: {
    code: string
    clientId: string
    redirectUri: string
    codeVerifier: string
    resource: string
  }): Promise<TokenResponse> {
    const codeRecord = this.codes.get(hashToken(input.code))
    const actorProfileId = codeRecord === undefined ? undefined : principalProfileId(codeRecord.principal)
    const operation = () => this.withCodeExchangeLock(async () => {
      const codeHash = hashToken(input.code)
      const record = this.codes.get(codeHash)
      if (record === undefined || record.expiresAt <= Date.now()
        || record.clientId !== input.clientId
        || record.redirectUri !== input.redirectUri
        || record.resource !== this.resourceUrl
        || input.resource !== this.resourceUrl
        || !isValidCodeVerifier(input.codeVerifier)
        || !constantTimeEqual(pkceS256(input.codeVerifier), record.codeChallenge)) {
        throw new OAuthError('invalid_grant', 400, 'authorization code is invalid, expired, or does not match PKCE')
      }
      const client = this.clients.get(input.clientId)
      if (client === undefined || !client.grantTypes.includes('authorization_code')) {
        throw new OAuthError('invalid_client', 400, 'client is not registered for authorization_code')
      }

      // Consume before issuing a token: a crash can require re-authorization,
      // but can never make one authorization code reusable.
      await this.codes.delete(codeHash)
      return this.issueGrant(record, input.clientId)
    })
    return this.audit === undefined
      ? operation()
      : this.audit.run(actorProfileId, {
        operation: 'oauth.token.exchange',
        resourceType: 'oauth_client',
        resourceId: input.clientId,
      }, operation)
  }

  refresh(input: { refreshToken: string; clientId: string; resource: string }): Promise<TokenResponse> {
    const grantId = this.refreshIndex.get(hashToken(input.refreshToken))
    const grant = grantId === undefined ? undefined : this.grants.get(grantId)
    const actorProfileId = grant === undefined ? undefined : principalProfileId(grant.principal)
    const operation = () => this.refreshInner(input)
    return this.audit === undefined
      ? operation()
      : this.audit.run(actorProfileId, {
        operation: 'oauth.token.refresh',
        resourceType: 'oauth_client',
        resourceId: input.clientId,
      }, operation)
  }

  private async refreshInner(input: { refreshToken: string; clientId: string; resource: string }): Promise<TokenResponse> {
    const oldHash = hashToken(input.refreshToken)
    const grantId = this.refreshIndex.get(oldHash)
    if (grantId === undefined || input.resource !== this.resourceUrl) {
      throw new OAuthError('invalid_grant', 400, 'refresh token is invalid or expired')
    }
    const current = this.grants.get(grantId)
    if (current === undefined || current.clientId !== input.clientId
      || current.refreshTokenHash !== oldHash
      || current.refreshTokenExpiresAt === undefined
      || current.refreshTokenExpiresAt <= Date.now()
      || current.resource !== this.resourceUrl
      || this.clients.get(input.clientId)?.grantTypes.includes('refresh_token') !== true
      || !current.scopes.includes('offline_access')) {
      throw new OAuthError('invalid_grant', 400, 'refresh token is invalid or expired')
    }

    const accessToken = randomOpaqueToken()
    const refreshToken = randomOpaqueToken()
    const now = Date.now()
    const updated = await this.grants.update(grantId, (latest) => {
      if (latest.refreshTokenHash !== oldHash
        || latest.refreshTokenExpiresAt === undefined
        || latest.refreshTokenExpiresAt <= now) {
        throw new OAuthError('invalid_grant', 400, 'refresh token has already been rotated')
      }
      return {
        ...latest,
        accessTokenHash: hashToken(accessToken),
        accessTokenExpiresAt: now + this.config.accessTokenTtlSeconds * 1000,
        refreshTokenHash: hashToken(refreshToken),
        refreshTokenExpiresAt: now + this.config.refreshTokenTtlDays * 86_400_000,
        updatedAt: now,
      }
    })
    this.removeGrantIndexes(current)
    this.indexGrant(updated)
    return this.tokenResponse(updated, accessToken, refreshToken)
  }

  private async issueGrant(code: OAuthCodeRecord, clientId: string): Promise<TokenResponse> {
    const client = this.clients.get(clientId)
    if (client === undefined) throw new OAuthError('invalid_client', 400, 'unknown client_id')
    const now = Date.now()
    const accessToken = randomOpaqueToken()
    const refreshToken = client.grantTypes.includes('refresh_token') && code.scopes.includes('offline_access')
      ? randomOpaqueToken()
      : undefined
    const grant: OAuthGrantRecord = {
      grantId: randomUUID(),
      clientId,
      principal: code.principal,
      resource: this.resourceUrl,
      scopes: code.scopes,
      accessTokenHash: hashToken(accessToken),
      accessTokenExpiresAt: now + this.config.accessTokenTtlSeconds * 1000,
      ...(refreshToken === undefined ? {} : {
        refreshTokenHash: hashToken(refreshToken),
        refreshTokenExpiresAt: now + this.config.refreshTokenTtlDays * 86_400_000,
      }),
      createdAt: now,
      updatedAt: now,
    }
    await this.grants.put(grant.grantId, grant)
    this.indexGrant(grant)
    return this.tokenResponse(grant, accessToken, refreshToken)
  }

  private tokenResponse(grant: OAuthGrantRecord, accessToken: string, refreshToken?: string): TokenResponse {
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.max(0, Math.floor((grant.accessTokenExpiresAt - Date.now()) / 1000)),
      scope: grant.scopes.join(' '),
      ...(refreshToken === undefined ? {} : { refresh_token: refreshToken }),
    }
  }

  revoke(token: string, clientId: string): Promise<void> {
    const tokenHash = hashToken(token)
    const grantId = this.accessIndex.get(tokenHash) ?? this.refreshIndex.get(tokenHash)
    const grant = grantId === undefined ? undefined : this.grants.get(grantId)
    const actorProfileId = grant === undefined ? undefined : principalProfileId(grant.principal)
    const operation = () => this.revokeInner(token, clientId)
    return this.audit === undefined
      ? operation()
      : this.audit.run(actorProfileId, {
        operation: 'oauth.token.revoke',
        resourceType: 'oauth_client',
        resourceId: clientId,
      }, operation)
  }

  private async revokeInner(token: string, clientId: string): Promise<void> {
    const hash = hashToken(token)
    const grantId = this.accessIndex.get(hash) ?? this.refreshIndex.get(hash)
    if (grantId === undefined) return
    const grant = this.grants.get(grantId)
    if (grant === undefined || clientId === '' || grant.clientId !== clientId) return
    await this.grants.delete(grantId)
    this.removeGrantIndexes(grant)
    const peer = this.peersByGrant.get(grantId)
    this.peersByGrant.delete(grantId)
    if (peer !== undefined) {
      this.grantsByPeer.delete(peer.id)
      await peer.dispose()
    }
  }

  async recordAuthorizationDenied(): Promise<void> {
    await this.audit?.denied(undefined, {
      operation: 'oauth.authorization.authenticate',
      resourceType: 'oauth_authorization',
    }, 'harness_login_required')
  }

  authenticate(request: ConnectionTrustRequest): PeerScope | undefined {
    if (request.url === undefined) return undefined
    let pathname: string
    try {
      pathname = new URL(request.url, this.publicBaseUrl).pathname
    } catch {
      return undefined
    }
    if (pathname !== '/mcp') return undefined
    const token = parseBearerToken(request.headers)
    if (token === undefined) return undefined
    const hash = hashToken(token)
    const grantId = this.accessIndex.get(hash)
    if (grantId === undefined) return undefined
    const grant = this.grants.get(grantId)
    if (grant === undefined || grant.accessTokenExpiresAt <= Date.now()
      || grant.resource !== this.resourceUrl) {
      return undefined
    }
    return this.ensurePeer(grant)
  }

  hasScope(peer: PeerScope, scope: string): boolean {
    const grant = this.grantsByPeer.get(peer.id)
    return grant !== undefined && grant.scopes.includes(scope)
  }

  getProfile(peer: PeerScope): { profileId: string; principalKind: string } {
    return {
      profileId: 'dsh-' + principalFingerprint(peer.principal).slice(0, 20),
      principalKind: peer.principal.kind,
    }
  }

  async dispose(): Promise<void> {
    const peers = [...this.peersByGrant.values()]
    this.peersByGrant.clear()
    this.grantsByPeer.clear()
    this.accessIndex.clear()
    this.refreshIndex.clear()
    await Promise.all(peers.map(peer => peer.dispose()))
    await this.domain.close()
  }
}
