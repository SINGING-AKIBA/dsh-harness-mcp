import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

const auditRecordSchema = z.object({
  auditId: z.string().uuid(),
  actorProfileId: z.string().min(1).max(64).optional(),
  operation: z.string().min(1).max(80),
  resourceType: z.string().min(1).max(40),
  resourceId: z.string().max(128).optional(),
  projectId: z.string().max(128).optional(),
  sessionId: z.string().max(128).optional(),
  taskId: z.string().uuid().optional(),
  outcome: z.enum(['started', 'succeeded', 'failed', 'denied']),
  reasonCode: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/u).optional(),
  createdAt: z.string(),
  completedAt: z.string().optional(),
})

export type AuditRecord = z.infer<typeof auditRecordSchema>

export interface AuditDetails {
  operation: string
  resourceType: string
  resourceId?: string
  projectId?: string
  sessionId?: string
  taskId?: string
}

const auditDomainSpec = defineDomain({
  name: 'harness_mcp_audit',
  version: 1,
  tables: {
    events: domainTable<string, AuditRecord>(auditRecordSchema),
  },
})

export const AuditDomain = auditDomainSpec

const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const MAX_AUDIT_RECORDS = 100_000
const AUTHORIZATION_FAILURES = new Set([
  'access_denied',
  'artifact_file_missing_or_outside_project',
  'artifact_not_found',
  'insufficient_scope',
  'invalid_client',
  'invalid_grant',
  'invalid_request',
  'invalid_scope',
  'invalid_target',
  'project_not_found',
  'project_not_found_or_not_authorized',
  'session_not_found_in_project',
  'session_project_mismatch',
  'task_not_found',
])

function safeReasonCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && /^[A-Za-z0-9._:-]{1,128}$/u.test(code)) return code
  }
  return 'operation_failed'
}

/**
 * Durable, content-free audit records for remote MCP operations.
 * Prompts, messages, paths, file contents, tokens and authorization codes are
 * deliberately excluded from the audit schema.
 */
export class AuditService {
  private readonly events: KvTable<string, AuditRecord>
  private writesSincePrune = 0

  private constructor(
    private readonly ctx: Context,
    private readonly domain: Domain<typeof auditDomainSpec>,
  ) {
    this.events = domain.table('events')
  }

  static async open(ctx: Context): Promise<AuditService> {
    const domain = await ctx.storageDomain.open(auditDomainSpec)
    const service = new AuditService(ctx, domain)
    await service.prune()
    return service
  }

  private async prune(): Promise<void> {
    const entries = [...this.events.entries()]
      .sort((left, right) => Date.parse(left[1].createdAt) - Date.parse(right[1].createdAt))
    const cutoff = Date.now() - AUDIT_RETENTION_MS
    const overflow = Math.max(0, entries.length - MAX_AUDIT_RECORDS)
    for (let index = 0; index < entries.length; index++) {
      const [auditId, record] = entries[index]!
      if (index < overflow || Date.parse(record.createdAt) < cutoff) {
        await this.events.delete(auditId)
      }
    }
  }

  private async create(
    actorProfileId: string | undefined,
    details: AuditDetails,
    outcome: AuditRecord['outcome'],
    reasonCode?: string,
  ): Promise<string> {
    const auditId = randomUUID()
    const now = new Date().toISOString()
    const record: AuditRecord = {
      auditId,
      ...(actorProfileId === undefined ? {} : { actorProfileId }),
      ...details,
      outcome,
      ...(reasonCode === undefined ? {} : { reasonCode }),
      createdAt: now,
      ...(outcome === 'started' ? {} : { completedAt: now }),
    }
    await this.events.put(auditId, record)
    this.writesSincePrune += 1
    if (this.writesSincePrune >= 1_000) {
      this.writesSincePrune = 0
      try {
        await this.prune()
      } catch (error) {
        this.ctx.logger.warn(new Error('harness-mcp: audit retention pruning failed', { cause: error }))
      }
    }
    return auditId
  }

  private async complete(
    auditId: string,
    outcome: 'succeeded' | 'failed' | 'denied',
    reasonCode?: string,
  ): Promise<void> {
    try {
      await this.events.update(auditId, current => ({
        ...current,
        outcome,
        ...(reasonCode === undefined ? {} : { reasonCode }),
        completedAt: new Date().toISOString(),
      }))
    } catch (error) {
      // The durable "started" record remains evidence that the operation was attempted.
      this.ctx.logger.warn(new Error('harness-mcp: could not finalize audit record', { cause: error }))
    }
  }

  async run<T>(
    actorProfileId: string | undefined,
    details: AuditDetails,
    operation: () => Promise<T>,
  ): Promise<T> {
    const auditId = await this.create(actorProfileId, details, 'started')
    try {
      const result = await operation()
      await this.complete(auditId, 'succeeded')
      return result
    } catch (error) {
      const reasonCode = safeReasonCode(error)
      const outcome = AUTHORIZATION_FAILURES.has(reasonCode) ? 'denied' : 'failed'
      await this.complete(auditId, outcome, reasonCode)
      throw error
    }
  }

  async denied(
    actorProfileId: string | undefined,
    details: AuditDetails,
    reasonCode: string,
  ): Promise<void> {
    const safeCode = /^[A-Za-z0-9._:-]{1,128}$/u.test(reasonCode) ? reasonCode : 'authorization_denied'
    await this.create(actorProfileId, details, 'denied', safeCode)
  }

  /** Internal bounded reader, also used by persistence tests. Not exposed as an MCP tool. */
  async listRecent(limit = 100): Promise<AuditRecord[]> {
    const boundedLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 500)) : 100
    return [...this.events.entries()]
      .map(([, record]) => record)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, boundedLimit)
  }

  async dispose(): Promise<void> {
    await this.domain.close()
  }
}
