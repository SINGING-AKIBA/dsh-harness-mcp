import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import AgentDefaultModel from '@deepseek-ai/dsh-agent-default-model'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentPreset from '@deepseek-ai/dsh-agent-preset'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as SessionPersistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { ProjectService } from '../src/control/projects.js'
import { TaskService } from '../src/control/tasks.js'
import { AuditService } from '../src/audit.js'
import { createTestHost } from './support.js'

class FixedTextAdapter extends LlmAdapter {
  constructor(private readonly replies: string[]) {
    super()
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    options.signal?.throwIfAborted()
    const text = this.replies.shift() ?? 'No queued test reply.'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('real Harness Agent task orchestration', () => {
  it('creates a real Session, executes an Agent task, reads its event log, and deduplicates retries', async () => {
    const host = await createTestHost()
    const projectRoot = await mkdtemp(join(tmpdir(), 'dsh-mcp-agent-project-'))
    let tasks: TaskService | undefined
    let audit: AuditService | undefined
    let unregisterAdapter: (() => void) | undefined

    try {
      const ctx = host.ctx
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(SessionPersistenceJsonl, { root: join(host.storageRoot, 'sessions') })
      await ctx.plugin(Loader)
      await ctx.plugin(TypertRegistry)
      await ctx.plugin(RemoteAccessService)
      await ctx.plugin(TypertGatewayService)
      await ctx.plugin(AgentPresetRegistry, { default: 'standard' })
      await ctx.plugin(AgentPreset, { id: 'standard', plugins: [] })
      await ctx.plugin(AgentDefaultModel, { provider: 'mock', model: 'mock' })
      unregisterAdapter = ctx.llm.registerAdapter(['mock'], new FixedTextAdapter([
        'first task completed',
        'second task completed',
      ]))
      await ctx.plugin(AgentLoop, { agents: [] })

      const peer = {
        id: 'mcp-agent-integration-peer',
        principal: { kind: 'owner' },
      } as unknown as PeerScope
      const projectId = 'project-agent-test-0001'
      const projects = new ProjectService(ctx, {
        projectAllowlist: [{ id: projectId, title: 'Agent Integration Project', path: projectRoot }],
        projectAccess: [],
      })
      tasks = new TaskService(ctx, projects)
      await tasks.initialize()

      const presetRows = await tasks.listAgentPresets()
      expect(presetRows).toMatchObject([{ id: 'standard' }])
      audit = await AuditService.open(ctx)
      const auditedPresetRows = await audit.run('profile-agent-test', {
        operation: 'agent_preset.list',
        resourceType: 'agent_preset_collection',
      }, () => tasks!.listAgentPresets())
      expect(auditedPresetRows).toMatchObject([{ id: 'standard' }])

      const created = await tasks.createSession(peer, projectId, 'standard')
      expect(created).toMatchObject({ projectId, agentPreset: 'standard' })

      const agent = ctx.agents.get(SessionId(created.sessionId))
      expect(agent).toBeDefined()

      const requestId = randomUUID()
      const firstResults = await Promise.all([
        tasks.startTask(peer, projectId, created.sessionId, 'Run the first integration task.', requestId),
        tasks.startTask(peer, projectId, created.sessionId, 'Run the first integration task.', requestId),
      ])
      expect(firstResults[0]?.taskId).toBe(firstResults[1]?.taskId)

      await agent!.whenIdle()
      const firstTaskId = firstResults[0]!.taskId
      const firstStatus = await tasks.getTaskStatus(peer, firstTaskId)
      expect(firstStatus.status).toBe('completed')

      const firstLogs = await tasks.getTaskLogs(peer, firstTaskId)
      expect(firstLogs.events.some(event => event.summary.includes('first task completed'))).toBe(true)
      expect(firstLogs.retentionGap).toBe(false)

      await expect(tasks.startTask(
        peer,
        projectId,
        created.sessionId,
        'A different prompt must not reuse the same request id.',
        requestId,
      )).rejects.toMatchObject({ code: 'request_id_already_used_for_different_task' })

      const secondTask = await tasks.startTask(
        peer,
        projectId,
        created.sessionId,
        'Run the second integration task.',
        randomUUID(),
      )
      await agent!.whenIdle()
      const secondStatus = await tasks.getTaskStatus(peer, secondTask.taskId)
      expect(secondStatus.status).toBe('completed')

      const secondLogs = await tasks.getTaskLogs(peer, secondTask.taskId)
      expect(secondLogs.events.some(event => event.summary.includes('second task completed'))).toBe(true)
    } finally {
      unregisterAdapter?.()
      await audit?.dispose()
      await tasks?.dispose()
      await host.dispose()
      await rm(projectRoot, { recursive: true, force: true })
    }
  })
})
