import { describe, expect, it } from 'vitest'
import { AuditService } from '../src/audit.js'
import { createTestHost } from './support.js'

describe('durable MCP audit records', () => {
  it('persists outcomes and denial reasons without storing operation content', async () => {
    const host = await createTestHost()
    let audit: AuditService | undefined
    try {
      audit = await AuditService.open(host.ctx)
      const taskId = '123e4567-e89b-12d3-a456-426614174000'
      const details = {
        operation: 'task.start',
        resourceType: 'task',
        resourceId: taskId,
        projectId: 'project-test-0001',
        sessionId: 'session-test-0001',
        taskId,
      }

      await expect(audit.run('profile-test-0001', details, async () => 'accepted')).resolves.toBe('accepted')

      const denied = Object.assign(new Error('access token=must-not-be-stored'), { code: 'project_not_found' })
      await expect(audit.run('profile-test-0001', {
        operation: 'project.inspect',
        resourceType: 'project',
        resourceId: 'project-missing-0001',
        projectId: 'project-missing-0001',
      }, async () => { throw denied })).rejects.toBe(denied)

      await audit.denied(undefined, {
        operation: 'mcp.authenticate',
        resourceType: 'mcp_endpoint',
        resourceId: '/mcp',
      }, 'missing_or_invalid_bearer')

      const records = await audit.listRecent()
      expect(records).toHaveLength(3)
      expect(records.map(record => record.outcome)).toEqual(expect.arrayContaining(['succeeded', 'denied']))
      expect(records.find(record => record.reasonCode === 'project_not_found')?.outcome).toBe('denied')
      expect(JSON.stringify(records)).not.toContain('access token=must-not-be-stored')
      expect(JSON.stringify(records)).not.toContain('refresh_token')
    } finally {
      await audit?.dispose()
      await host.dispose()
    }
  })

  it('retains audit records across service reopen', async () => {
    const host = await createTestHost()
    let audit: AuditService | undefined
    try {
      audit = await AuditService.open(host.ctx)
      const taskId = '123e4567-e89b-12d3-a456-426614174000'
      await audit.denied('profile-test-0001', {
        operation: 'task.cancel',
        resourceType: 'task',
        resourceId: taskId,
        taskId,
      }, 'insufficient_scope')
      await audit.dispose()
      audit = await AuditService.open(host.ctx)
      expect(await audit.listRecent()).toHaveLength(1)
    } finally {
      await audit?.dispose()
      await host.dispose()
    }
  })
})
