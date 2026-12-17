import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { extname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import type { FsInfo, FsTarget } from '@deepseek-ai/dsh-fs'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionHeader, TurnEndReason } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Domain, KvTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import type { AuthorizedProject, ProjectService } from './projects.js'
import { hashToken, principalProfileId } from '../oauth/utils.js'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-fs'

const taskStatusSchema = z.enum([
  'queued',
  'running',
  'waiting_input',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'unknown',
])

export type TaskStatus = z.infer<typeof taskStatusSchema>

const taskRecordSchema = z.object({
  taskId: z.string().uuid(),
  principalId: z.string().min(1).max(64),
  projectId: z.string().min(8).max(128),
  sessionId: z.string().min(1).max(128),
  agentPreset: z.string().min(1).max(128),
  status: taskStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  terminalReason: z.string().optional(),
  startSeq: z.number().int().nonnegative(),
  lastObservedSeq: z.number().int().nonnegative(),
  requestId: z.string().uuid().optional(),
  requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
})

export type TaskRecord = z.infer<typeof taskRecordSchema>

const sessionAccessSchema = z.object({
  sessionId: z.string().min(1).max(128),
  principalId: z.string().min(1).max(64),
  projectId: z.string().min(8).max(128),
  agentPreset: z.string().min(1).max(128),
  createdAt: z.string(),
})
type SessionAccessRecord = z.infer<typeof sessionAccessSchema>

const artifactRecordSchema = z.object({
  artifactId: z.string().uuid(),
  taskId: z.string().uuid(),
  principalId: z.string().min(1).max(64),
  projectId: z.string().min(8).max(128),
  sessionId: z.string().min(1).max(128),
  sourceSeq: z.number().int().nonnegative(),
  fileIndex: z.number().int().nonnegative(),
  path: z.string().min(1).max(4096),
  name: z.string().min(1).max(255),
  description: z.string().max(1000).optional(),
  bytes: z.number().int().nonnegative().optional(),
  version: z.string().min(1).max(256),
  createdAt: z.string(),
})
type ArtifactRecord = z.infer<typeof artifactRecordSchema>

const taskDomainSpec = defineDomain({
  name: 'harness_mcp_tasks',
  version: 1,
  tables: {
    tasks: domainTable<string, TaskRecord>(taskRecordSchema),
    sessions: domainTable<string, SessionAccessRecord>(sessionAccessSchema),
    artifacts: domainTable<string, ArtifactRecord>(artifactRecordSchema),
    artifact_index: domainTable<string, string>(z.string().uuid()),
  },
})

/** Exported for storage migration and restart-recovery integration tests. */
export const TaskDomain = taskDomainSpec

const ACTIVE_STATUSES = new Set<TaskStatus>(['queued', 'running', 'waiting_input'])

export class TaskServiceError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'TaskServiceError'
  }
}

export interface AgentPresetSummary {
  id: string
  name?: string
  description?: string
  broken?: string
}

export interface SessionSummary {
  sessionId: string
  projectId: string
  agentPreset?: string
  createdAt: string
  agentStatus: 'idle' | 'running' | 'not_loaded'
}

export interface SessionCreated {
  sessionId: string
  projectId: string
  agentPreset: string
  createdAt: string
}



export interface TaskArtifactSummary {
  artifactId: string
  name: string
  description?: string
  bytes?: number
  sourceSeq: number
}

export interface TaskArtifactContent extends TaskArtifactSummary {
  mediaType: string
  contentType: 'text' | 'base64'
  contentText?: string
  contentBase64?: string
}

const MAX_TEXT_ARTIFACT_BYTES = 128 * 1024
const MAX_BINARY_ARTIFACT_BYTES = 32 * 1024
const MAX_ARTIFACT_SCAN_EVENTS = 10_000
const MAX_ARTIFACTS_PER_TASK = 100
const ARTIFACT_SCAN_PAGE_SIZE = 200

function artifactMediaType(name: string): string {
  const extension = extname(name).toLowerCase()
  const types: Record<string, string> = {
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.json': 'application/json',
    '.csv': 'text/csv',
    '.html': 'text/html',
    '.xml': 'application/xml',
    '.yaml': 'application/yaml',
    '.yml': 'application/yaml',
    '.ts': 'text/typescript',
    '.tsx': 'text/typescript',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.css': 'text/css',
    '.sql': 'application/sql',
    '.log': 'text/plain',
    '.py': 'text/x-python',
    '.sh': 'text/x-shellscript',
    '.go': 'text/x-go',
    '.rs': 'text/x-rust',
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.zip': 'application/zip',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  }
  return types[extension] ?? 'application/octet-stream'
}

export interface TaskLogEvent {
  seq: number
  time: number
  type: string
  summary: string
  turn?: number
  step?: number
}

export interface TaskLogPage {
  taskId: string
  events: TaskLogEvent[]
  nextCursor: number
  hasMore: boolean
  retentionGap: boolean
}

function redactLogText(value: string): string {
  return value
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/giu, '[REDACTED PRIVATE KEY]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/gu, '[REDACTED TOKEN]')
    .replace(/(authorization\s*:\s*bearer\s+)[A-Za-z0-9._~-]+/giu, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret)\s*[:=]\s*)["']?[^\s,"']+/giu, '$1[REDACTED]')
}

function textFromBlocks(blocks: readonly { type: string; text?: string }[]): string {
  return blocks.filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text ?? '')
    .join('\n')
}

export function projectTaskLogEvent(event: import('@deepseek-ai/dsh-session').SessionEvent): TaskLogEvent {
  let message = 'Session event: ' + event.type
  let turn: number | undefined
  let step: number | undefined

  switch (event.type) {
    case 'user/message':
      message = 'User: ' + redactLogText(textFromBlocks(event.data.content))
      break
    case 'assistant/message':
      turn = event.data.turn
      step = event.data.step
      message = 'Assistant: ' + redactLogText(textFromBlocks(event.data.message.content))
      break
    case 'tool/call':
      turn = event.data.turn
      step = event.data.step
      message = 'Tool call: ' + event.data.name
      break
    case 'tool/result':
      turn = event.data.turn
      step = event.data.step
      message = event.data.message.isError
        ? 'Tool result failed' + (event.data.error?.code === undefined ? '' : ': ' + event.data.error.code)
        : 'Tool result succeeded'
      break
    case 'turn/start':
      turn = event.data.turn
      message = 'Turn started'
      break
    case 'turn/end':
      turn = event.data.turn
      message = 'Turn ended: ' + event.data.reason.kind
      break
    case 'step/start':
      turn = event.data.turn
      step = event.data.step
      message = 'Step started'
      break
    case 'step/end':
      turn = event.data.turn
      step = event.data.step
      message = 'Step ended'
      break
    default:
      break
  }

  return {
    seq: Number(event.seq),
    time: event.time,
    type: event.type,
    summary: message.slice(0, 4_000),
    ...(turn === undefined ? {} : { turn }),
    ...(step === undefined ? {} : { step }),
  }
}

export interface TaskSummary {
  taskId: string
  projectId: string
  sessionId: string
  agentPreset: string
  status: TaskStatus
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  terminalReason?: string
}

function isActive(status: TaskStatus): boolean {
  return ACTIVE_STATUSES.has(status)
}

function summary(record: TaskRecord): TaskSummary {
  return {
    taskId: record.taskId,
    projectId: record.projectId,
    sessionId: record.sessionId,
    agentPreset: record.agentPreset,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }),
    ...(record.finishedAt === undefined ? {} : { finishedAt: record.finishedAt }),
    ...(record.terminalReason === undefined ? {} : { terminalReason: record.terminalReason }),
  }
}

export function taskOutcomeFromTurnEnd(reason: TurnEndReason): {
  status: TaskStatus
  terminalReason: string
} {
  switch (reason.kind) {
    case 'completed':
    case 'max-tokens':
      return { status: 'completed', terminalReason: reason.kind }
    case 'blocked':
      return { status: 'waiting_input', terminalReason: reason.kind }
    case 'aborted':
      return {
        status: reason.reason.kind === 'user' ? 'cancelled' : 'interrupted',
        terminalReason: reason.reason.kind,
      }
    case 'error':
      return { status: 'failed', terminalReason: reason.error.code }
    case 'interrupted':
    case 'forked':
      return { status: 'interrupted', terminalReason: reason.kind }
    default:
      return { status: 'unknown', terminalReason: 'unrecognized_turn_end' }
  }
}

/** Remote orchestration over Harness' public Agent, Session, Workspace and Storage Domain APIs. */
export class TaskService {
  private domain?: Domain<typeof taskDomainSpec>
  private taskTable?: KvTable<string, TaskRecord>
  private sessionTable?: KvTable<string, SessionAccessRecord>
  private artifactTable?: KvTable<string, ArtifactRecord>
  private artifact_indexTable?: KvTable<string, string>
  private readonly handles = new Map<string, AgentHandle>()
  private readonly watchGeneration = new Map<string, number>()
  private readonly sessionQueues = new Map<string, Promise<void>>()
  private disposed = false

  constructor(
    private readonly ctx: Context,
    private readonly projects: ProjectService,
  ) {}

  private get table(): KvTable<string, TaskRecord> {
    if (this.taskTable === undefined) throw new Error('task storage is not initialized')
    return this.taskTable
  }

  private get sessions(): KvTable<string, SessionAccessRecord> {
    if (this.sessionTable === undefined) throw new Error('session access storage is not initialized')
    return this.sessionTable
  }

  private get artifacts(): KvTable<string, ArtifactRecord> {
    if (this.artifactTable === undefined) throw new Error('artifact storage is not initialized')
    return this.artifactTable
  }

  private get artifact_index(): KvTable<string, string> {
    if (this.artifact_indexTable === undefined) throw new Error('artifact index storage is not initialized')
    return this.artifact_indexTable
  }

  /** Open durable task metadata and fail closed on tasks that crossed a process boundary unsettled. */
  async initialize(): Promise<void> {
    this.domain = await this.ctx.storageDomain.open(taskDomainSpec)
    this.taskTable = this.domain.table('tasks')
    this.sessionTable = this.domain.table('sessions')
    this.artifactTable = this.domain.table('artifacts')
    this.artifact_indexTable = this.domain.table('artifact_index')
    for (const [taskId, record] of [...this.table.entries()]) {
      if (!isActive(record.status)) continue
      const now = new Date().toISOString()
      await this.table.put(taskId, {
        ...record,
        status: 'interrupted',
        updatedAt: now,
        finishedAt: now,
        terminalReason: 'host_restarted_with_unsettled_task',
      })
    }
  }

  async listAgentPresets(): Promise<AgentPresetSummary[]> {
    return (await this.ctx.agentPresets.list()).map(preset => ({
      id: preset.id,
      ...(preset.name === undefined ? {} : { name: preset.name }),
      ...(preset.description === undefined ? {} : { description: preset.description }),
      ...(preset.broken === undefined ? {} : { broken: preset.broken }),
    }))
  }

  private async resolvePreset(id?: string): Promise<{ id: string }> {
    try {
      const preset = await this.ctx.agentPresets.resolve(id)
      if (preset.broken !== undefined) throw new TaskServiceError('agent_preset_unavailable')
      return { id: preset.id }
    } catch (error) {
      if (error instanceof TaskServiceError) throw error
      throw new TaskServiceError('agent_preset_not_found_or_unavailable')
    }
  }

  private async projectHeaders(peer: PeerScope, project: AuthorizedProject): Promise<SessionHeader[]> {
    const principalId = principalProfileId(peer.principal)
    const ownedSessionIds = new Set([...this.sessions.entries()]
      .filter(([, access]) => access.principalId === principalId && access.projectId === project.projectId)
      .map(([sessionId]) => sessionId))

    if (project.workspace !== undefined) {
      const members = new Set(project.sessionIds)
      return project.workspace.getSessionHeaders().filter(header =>
        members.has(String(header.id)) && ownedSessionIds.has(String(header.id)))
    }
    const snapshots = await this.ctx.sessionPersistence.list()
    return snapshots
      .map(snapshot => snapshot.header)
      .filter(header => header.cwd === project.path && ownedSessionIds.has(String(header.id)))
      .sort((left, right) => right.createdAt - left.createdAt)
  }

  private async findProjectSession(
    peer: PeerScope,
    projectId: string,
    sessionId: string,
  ): Promise<{ project: AuthorizedProject; header: SessionHeader }> {
    let project: AuthorizedProject
    try {
      project = await this.projects.requireProject(peer, projectId)
    } catch {
      throw new TaskServiceError('project_not_found_or_not_authorized')
    }
    const header = (await this.projectHeaders(peer, project)).find(item => String(item.id) === sessionId)
    if (header === undefined) throw new TaskServiceError('session_not_found_in_project')
    if (header.cwd !== project.path) throw new TaskServiceError('session_project_mismatch')
    return { project, header }
  }

  async listSessions(peer: PeerScope, projectId: string, limit = 20): Promise<SessionSummary[]> {
    const project = await this.projects.requireProject(peer, projectId)
    const headers = await this.projectHeaders(peer, project)
    return headers.slice(0, limit).map(header => {
      const agent = this.ctx.agents.get(header.id)
      return {
        sessionId: String(header.id),
        projectId,
        ...(header.agentPreset === undefined ? {} : { agentPreset: header.agentPreset }),
        createdAt: new Date(header.createdAt).toISOString(),
        agentStatus: agent?.status ?? 'not_loaded',
      }
    })
  }

  async createSession(peer: PeerScope, projectId: string, requestedPreset?: string): Promise<SessionCreated> {
    let project: AuthorizedProject
    try {
      project = await this.projects.requireProject(peer, projectId)
    } catch {
      throw new TaskServiceError('project_not_found_or_not_authorized')
    }
    const preset = await this.resolvePreset(requestedPreset)
    const sessionId = SessionId(randomUUID())
    const agentOptions = { ...this.ctx.agentDefaultModel.currentSelection() }
    let handle: AgentHandle
    try {
      handle = await this.ctx.agents.create({
        sessionId,
        meta: { cwd: project.path, agentPreset: preset.id },
        agentOptions,
        setup: async (agentCtx, agent) => {
          installModelSelection(agentCtx)
          await this.ctx.agentPresets.mount(agentCtx, preset.id)
          if (project.workspace !== undefined) await project.workspace.attachSession(agent.id)
        },
      })
    } catch {
      throw new TaskServiceError('harness_agent_creation_failed')
    }
    const createdAt = new Date(handle.agent.session.header.createdAt).toISOString()
    const sessionKey = String(handle.agent.id)
    try {
      await this.sessions.put(sessionKey, {
        sessionId: sessionKey,
        principalId: principalProfileId(peer.principal),
        projectId,
        agentPreset: preset.id,
        createdAt,
      })
    } catch {
      if (project.workspace !== undefined) {
        try { await project.workspace.detachSession(handle.agent.id) } catch { /* preserve the original persistence failure */ }
      }
      try { await handle.dispose() } catch { /* the session is not exposed without its access record */ }
      throw new TaskServiceError('session_access_persistence_failed')
    }
    this.handles.set(sessionKey, handle)
    return { sessionId: sessionKey, projectId, agentPreset: preset.id, createdAt }
  }

  private async ensureAgent(project: AuthorizedProject, header: SessionHeader): Promise<Agent> {
    const id = SessionId(String(header.id))
    const existing = this.ctx.agents.get(id)
    if (existing !== undefined) {
      if (existing.session.header.cwd !== project.path) throw new TaskServiceError('session_project_mismatch')
      if (existing.session.header.agentPreset === undefined) throw new TaskServiceError('session_missing_agent_preset')
      if (existing.status !== 'idle') throw new TaskServiceError('session_agent_busy')
      return existing
    }
    if (header.agentPreset === undefined) throw new TaskServiceError('session_missing_agent_preset')
    const preset = await this.resolvePreset(header.agentPreset)
    const agentOptions = { ...this.ctx.agentDefaultModel.currentSelection() }
    try {
      const handle = await this.ctx.agents.resume({
        resumeSessionId: id,
        agentOptions,
        setup: async agentCtx => {
          installModelSelection(agentCtx)
          await this.ctx.agentPresets.mount(agentCtx, preset.id)
        },
      })
      this.handles.set(String(handle.agent.id), handle)
      return handle.agent
    } catch {
      throw new TaskServiceError('harness_agent_resume_failed')
    }
  }

  private async withSessionLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionQueues.get(sessionId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => { release = resolve })
    this.sessionQueues.set(sessionId, current)
    await previous
    try {
      return await operation()
    } finally {
      release()
      if (this.sessionQueues.get(sessionId) === current) this.sessionQueues.delete(sessionId)
    }
  }

  private async updateTask(taskId: string, patch: Partial<TaskRecord>): Promise<TaskRecord> {
    return await this.table.update(taskId, current => ({
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    }))
  }

  private watch(taskId: string, agent: Agent): void {
    const generation = (this.watchGeneration.get(taskId) ?? 0) + 1
    this.watchGeneration.set(taskId, generation)
    void agent.whenIdle().then(async () => {
      if (this.disposed || this.watchGeneration.get(taskId) !== generation) return
      await this.observeIdleTask(taskId, agent)
    }).catch(async () => {
      if (this.disposed || this.watchGeneration.get(taskId) !== generation) return
      try {
        const record = this.table.get(taskId)
        if (record !== undefined && isActive(record.status)) {
          await this.updateTask(taskId, {
            status: 'failed',
            finishedAt: new Date().toISOString(),
            terminalReason: 'agent_execution_failed',
          })
        }
      } catch (error) {
        this.ctx.logger.warn(new Error('harness-mcp: could not persist Agent failure', { cause: error }))
      }
    })
  }

  private async observeIdleTask(taskId: string, agent: Agent): Promise<void> {
    const record = this.table.get(taskId)
    if (record === undefined || !isActive(record.status)) return
    const currentSeq = Number(agent.session.seq)
    const fromSeq = Math.max(record.lastObservedSeq, currentSeq - 256)
    const events = await agent.session.readEvents(SessionLogOffset(fromSeq))
    const ending = [...events].reverse().find(event => event.type === 'turn/end')
    if (ending === undefined || ending.type !== 'turn/end') {
      await this.updateTask(taskId, {
        status: 'unknown',
        finishedAt: new Date().toISOString(),
        lastObservedSeq: currentSeq,
        terminalReason: 'agent_idle_without_turn_end',
      })
      return
    }
    const outcome = taskOutcomeFromTurnEnd(ending.data.reason)
    await this.table.update(taskId, current => {
      if (!isActive(current.status)) return current
      return {
        ...current,
        status: outcome.status,
        updatedAt: new Date().toISOString(),
        lastObservedSeq: currentSeq,
        terminalReason: outcome.terminalReason,
        ...(outcome.status === 'waiting_input' ? {} : { finishedAt: new Date().toISOString() }),
      }
    })
  }

  private async ownedTask(peer: PeerScope, taskId: string): Promise<TaskRecord> {
    const record = this.table.get(taskId)
    if (record === undefined || record.principalId !== principalProfileId(peer.principal)) {
      throw new TaskServiceError('task_not_found')
    }
    await this.findProjectSession(peer, record.projectId, record.sessionId)
    return record
  }

  async startTask(peer: PeerScope, projectId: string, sessionId: string, prompt: string, requestId: string): Promise<TaskSummary> {
    const { project, header } = await this.findProjectSession(peer, projectId, sessionId)
    return await this.withSessionLock(sessionId, async () => {
      const principalId = principalProfileId(peer.principal)
      const requestFingerprint = hashToken(JSON.stringify({ projectId, sessionId, prompt }))
      const previousRequest = [...this.table.entries()].find(([, record]) =>
        record.principalId === principalId && record.requestId === requestId)
      if (previousRequest !== undefined) {
        if (previousRequest[1].requestFingerprint !== requestFingerprint) {
          throw new TaskServiceError('request_id_already_used_for_different_task')
        }
        return summary(previousRequest[1])
      }

      const sessionTasks = [...this.table.entries()].filter(([, record]) => record.sessionId === sessionId)
      if (sessionTasks.some(([, record]) => isActive(record.status))) {
        throw new TaskServiceError('session_already_has_active_task')
      }
      if (sessionTasks.some(([, record]) => record.status === 'interrupted' || record.status === 'unknown')) {
        throw new TaskServiceError('session_has_unresolved_task_create_new_session')
      }
      const agent = await this.ensureAgent(project, header)
      const taskId = randomUUID()
      const now = new Date().toISOString()
      const record: TaskRecord = {
        taskId,
        principalId,
        projectId,
        sessionId,
        agentPreset: header.agentPreset ?? '',
        status: 'queued',
        createdAt: now,
        updatedAt: now,
        startSeq: Number(agent.session.seq),
        lastObservedSeq: Number(agent.session.seq),
        requestId,
        requestFingerprint,
      }
      await this.table.put(taskId, record)
      try {
        agent.followup(createUserMessage({
          content: [{ type: 'text', text: prompt }],
          source: { kind: 'user' },
        }))
      } catch {
        const failed = await this.updateTask(taskId, {
          status: 'failed',
          finishedAt: new Date().toISOString(),
          terminalReason: 'agent_rejected_task_input',
        })
        return summary(failed)
      }
      let running: TaskRecord
      try {
        running = await this.updateTask(taskId, {
          status: 'running',
          startedAt: new Date().toISOString(),
        })
      } catch {
        // The Agent may already be executing. Never tell the caller it is safe to retry.
        throw new TaskServiceError('task_accepted_but_status_persistence_failed_check_task_history')
      }
      this.watch(taskId, agent)
      return summary(running)
    })
  }

  async getTaskStatus(peer: PeerScope, taskId: string): Promise<TaskSummary> {
    const record = await this.ownedTask(peer, taskId)
    const agent = this.ctx.agents.get(SessionId(record.sessionId))
    if (record.status === 'running' && agent?.status === 'idle') await this.observeIdleTask(taskId, agent)
    const latest = this.table.get(taskId)
    if (latest === undefined) throw new TaskServiceError('task_not_found')
    return summary(latest)
  }



  private async resolveArtifactTarget(
    project: AuthorizedProject,
    path: string,
  ): Promise<{ target: FsTarget; info: FsInfo } | undefined> {
    try {
      const root = await this.ctx.fs.resolve(project.path)
      const entry = await this.ctx.fs.lstat(path, { cwd: project.path })
      if (entry === undefined || entry.type !== 'file') return undefined
      const target = await this.ctx.fs.resolve(path, { cwd: project.path })
      if (!this.ctx.fs.contains(root, target)) return undefined
      const info = await this.ctx.fs.stat(target)
      if (info === undefined || info.type !== 'file') return undefined
      return { target, info }
    } catch {
      return undefined
    }
  }

  private async collectTaskArtifacts(
    peer: PeerScope,
    task: TaskRecord,
    project: AuthorizedProject,
    data: {
      seq: number
      readEvents: (from: number, to: number) => Promise<readonly import('@deepseek-ai/dsh-session').SessionEvent[]>
    },
  ): Promise<TaskArtifactSummary[]> {
    const found: TaskArtifactSummary[] = []
    const end = data.seq
    let from = task.startSeq
    let scanned = 0

    while (from < end) {
      const to = Math.min(from + ARTIFACT_SCAN_PAGE_SIZE, end)
      const events = await data.readEvents(from, to)
      scanned += events.length
      if (scanned > MAX_ARTIFACT_SCAN_EVENTS) {
        throw new TaskServiceError('artifact_scan_limit_exceeded')
      }

      for (const event of events) {
        if (String(event.type) !== 'deliverables/presented') continue
        const payload = event.data as unknown as { files?: unknown[] }
        if (!Array.isArray(payload.files)) continue
        for (let fileIndex = 0; fileIndex < payload.files.length; fileIndex++) {
          const file = payload.files[fileIndex]
          if (typeof file !== 'object' || file === null || !('path' in file)) continue
          const path = (file as { path?: unknown }).path
          if (typeof path !== 'string' || path.trim().length === 0) continue
          const target = await this.resolveArtifactTarget(project, path)
          if (target === undefined) continue

          const sourceKey = task.sessionId + ':' + Number(event.seq) + ':' + fileIndex
          let artifactId = this.artifact_index.get(sourceKey)
          if (artifactId === undefined || this.artifacts.get(artifactId) === undefined) {
            artifactId = randomUUID()
            const name = path.split(/[\\/]/u).pop() || 'artifact'
            const description = (file as { description?: unknown }).description
            const record: ArtifactRecord = {
              artifactId,
              taskId: task.taskId,
              principalId: principalProfileId(peer.principal),
              projectId: task.projectId,
              sessionId: task.sessionId,
              sourceSeq: Number(event.seq),
              fileIndex,
              path,
              name: name.slice(0, 255),
              ...(typeof description === 'string' ? { description: description.slice(0, 1000) } : {}),
              ...(target.info.size === undefined ? {} : { bytes: target.info.size }),
              version: String(target.info.version),
              createdAt: new Date().toISOString(),
            }
            await this.artifacts.put(artifactId, record)
            await this.artifact_index.put(sourceKey, artifactId)
          }
          const stored = this.artifacts.get(artifactId)
          if (stored !== undefined) {
            if (found.length >= MAX_ARTIFACTS_PER_TASK) {
              throw new TaskServiceError('artifact_count_limit_exceeded')
            }
            found.push({
              artifactId: stored.artifactId,
              name: stored.name,
              ...(stored.description === undefined ? {} : { description: stored.description }),
              ...(stored.bytes === undefined ? {} : { bytes: stored.bytes }),
              sourceSeq: stored.sourceSeq,
            })
          }
        }
      }
      from = to
    }

    return found.sort((left, right) => left.sourceSeq - right.sourceSeq)
  }

  async getTaskArtifacts(peer: PeerScope, taskId: string): Promise<TaskArtifactSummary[]> {
    const task = await this.ownedTask(peer, taskId)
    let project: AuthorizedProject
    try {
      project = await this.projects.requireProject(peer, task.projectId)
    } catch {
      throw new TaskServiceError('project_not_found_or_not_authorized')
    }
    return await this.withTaskSession(task, project, async session =>
      await this.collectTaskArtifacts(peer, task, project, session))
  }

  async getArtifact(peer: PeerScope, artifactId: string): Promise<TaskArtifactContent> {
    const record = this.artifacts.get(artifactId)
    if (record === undefined || record.principalId !== principalProfileId(peer.principal)) {
      throw new TaskServiceError('artifact_not_found')
    }
    const task = await this.ownedTask(peer, record.taskId)
    if (task.sessionId !== record.sessionId || task.projectId !== record.projectId) {
      throw new TaskServiceError('artifact_not_found')
    }
    let project: AuthorizedProject
    try {
      project = await this.projects.requireProject(peer, record.projectId)
    } catch {
      throw new TaskServiceError('project_not_found_or_not_authorized')
    }
    const resolved = await this.resolveArtifactTarget(project, record.path)
    if (resolved === undefined) throw new TaskServiceError('artifact_file_missing_or_outside_project')
    if (String(resolved.info.version) !== record.version) {
      throw new TaskServiceError('artifact_changed_since_presentation')
    }
    const mediaType = artifactMediaType(record.name)
    const textLike = mediaType.startsWith('text/')
      || ['application/json', 'application/xml', 'application/yaml', 'application/sql'].includes(mediaType)
    const maxBytes = textLike ? MAX_TEXT_ARTIFACT_BYTES : MAX_BINARY_ARTIFACT_BYTES
    if (resolved.info.size !== undefined && resolved.info.size > maxBytes) {
      throw new TaskServiceError(textLike ? 'artifact_text_too_large' : 'artifact_binary_too_large')
    }

    let bytes: Uint8Array
    try {
      bytes = await this.ctx.fs.readBytes(resolved.target, undefined, maxBytes)
      const afterRead = await this.ctx.fs.stat(resolved.target)
      if (afterRead === undefined || String(afterRead.version) !== String(resolved.info.version)) {
        throw new TaskServiceError('artifact_changed_during_read')
      }
    } catch (error) {
      if (error instanceof TaskServiceError) throw error
      throw new TaskServiceError('artifact_read_failed_or_too_large')
    }
    const base = {
      artifactId: record.artifactId,
      name: record.name,
      ...(record.description === undefined ? {} : { description: record.description }),
      bytes: bytes.byteLength,
      sourceSeq: record.sourceSeq,
      mediaType,
    }
    try {
      const contentText = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      return { ...base, contentType: 'text', contentText: redactLogText(contentText) }
    } catch {
      return { ...base, contentType: 'base64', contentBase64: Buffer.from(bytes).toString('base64') }
    }
  }

  private async withTaskSession<T>(
    record: TaskRecord,
    project: AuthorizedProject,
    operation: (session: {
      header: SessionHeader
      seq: number
      readEvents: (from: number, to: number) => Promise<readonly import('@deepseek-ai/dsh-session').SessionEvent[]>
    }) => Promise<T>,
  ): Promise<T> {
    const id = SessionId(record.sessionId)
    const live = this.ctx.agents.get(id)
    if (live !== undefined) {
      const session = live.session
      if (session.header.cwd !== project.path || session.header.agentPreset !== record.agentPreset) {
        throw new TaskServiceError('session_project_mismatch')
      }
      return await operation({
        header: session.header,
        seq: Number(session.seq),
        readEvents: async (from, to) => await session.readEvents(SessionLogOffset(from), SessionLogOffset(to)),
      })
    }

    let data
    try {
      data = await this.ctx.sessionData.open(id, { mode: 'read' })
    } catch {
      throw new TaskServiceError('session_history_unavailable')
    }
    if (data.header.cwd !== project.path || data.header.agentPreset !== record.agentPreset) {
      throw new TaskServiceError('session_project_mismatch')
    }
    return await operation({
      header: data.header,
      seq: Number(data.seq),
      readEvents: async (from, to) => await data.readEvents(SessionLogOffset(from), SessionLogOffset(to)),
    })
  }

  /** Read a bounded, redacted projection of the task's Session events. */
  async getTaskLogs(
    peer: PeerScope,
    taskId: string,
    cursor?: number,
    limit = 30,
  ): Promise<TaskLogPage> {
    const record = await this.ownedTask(peer, taskId)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
      throw new TaskServiceError('invalid_task_log_limit')
    }
    let project: AuthorizedProject
    try {
      project = await this.projects.requireProject(peer, record.projectId)
    } catch {
      throw new TaskServiceError('project_not_found_or_not_authorized')
    }

    return await this.withTaskSession(record, project, async session => {
      const end = session.seq
      const from = cursor ?? record.startSeq
      if (!Number.isSafeInteger(from) || from < record.startSeq || from > end) {
        throw new TaskServiceError('invalid_task_log_cursor')
      }
      const to = Math.min(from + limit, end)
      const events = await session.readEvents(from, to)
      let remainingChars = 16_000
      const projected = events.map(event => {
        const item = projectTaskLogEvent(event)
        const clipped = item.summary.slice(0, Math.max(0, remainingChars))
        remainingChars -= clipped.length
        return { ...item, summary: clipped }
      })
      // Harness SessionData exposes a complete contiguous event log; this backend does not trim history.
      return { taskId, events: projected, nextCursor: to, hasMore: to < end, retentionGap: false }
    })
  }

  async sendTaskMessage(peer: PeerScope, taskId: string, message: string): Promise<TaskSummary> {
    const record = await this.ownedTask(peer, taskId)
    return await this.withSessionLock(record.sessionId, async () => {
      const current = await this.ownedTask(peer, taskId)
      if (!isActive(current.status)) throw new TaskServiceError('task_is_not_accepting_messages')
      const agent = this.ctx.agents.get(SessionId(current.sessionId))
      if (agent === undefined) {
        await this.updateTask(taskId, {
          status: 'interrupted',
          finishedAt: new Date().toISOString(),
          terminalReason: 'live_agent_not_available',
        })
        throw new TaskServiceError('task_interrupted_agent_not_available')
      }
      try {
        agent.followup(createUserMessage({
          content: [{ type: 'text', text: message }],
          source: { kind: 'user' },
        }))
      } catch {
        throw new TaskServiceError('agent_rejected_followup')
      }
      const updated = await this.updateTask(taskId, { status: 'running', terminalReason: 'message_received' })
      this.watch(taskId, agent)
      return summary(updated)
    })
  }

  async cancelTask(peer: PeerScope, taskId: string): Promise<TaskSummary> {
    const record = await this.ownedTask(peer, taskId)
    return await this.withSessionLock(record.sessionId, async () => {
      const current = await this.ownedTask(peer, taskId)
      if (!isActive(current.status)) return summary(current)
      const agent = this.ctx.agents.get(SessionId(current.sessionId))
      if (agent === undefined) {
        const interrupted = await this.updateTask(taskId, {
          status: 'interrupted',
          finishedAt: new Date().toISOString(),
          terminalReason: 'live_agent_not_available',
        })
        return summary(interrupted)
      }
      try {
        agent.cancel({ kind: 'user' })
        await agent.whenIdle()
        await this.observeIdleTask(taskId, agent)
      } catch {
        // Cancellation is only a request until the Agent confirms quiescence.
        const latest = this.table.get(taskId)
        if (latest === undefined) throw new TaskServiceError('task_not_found')
        return summary(latest)
      }
      let latest = this.table.get(taskId)
      if (latest !== undefined && isActive(latest.status)) {
        if (latest.status === 'waiting_input' && agent.status === 'idle') {
          latest = await this.updateTask(taskId, {
            status: 'cancelled',
            finishedAt: new Date().toISOString(),
            terminalReason: 'cancelled_while_waiting_for_input',
          })
        } else {
          latest = await this.updateTask(taskId, {
            status: 'unknown',
            finishedAt: new Date().toISOString(),
            terminalReason: 'cancel_requested_without_terminal_event',
          })
        }
      }
      if (latest === undefined) throw new TaskServiceError('task_not_found')
      return summary(latest)
    })
  }

  /** Mark unsettled tasks before releasing plugin-owned Agent handles and storage. */
  async dispose(): Promise<void> {
    this.disposed = true
    if (this.taskTable !== undefined) {
      for (const [taskId, record] of [...this.table.entries()]) {
        if (!isActive(record.status)) continue
        try {
          await this.updateTask(taskId, {
            status: 'interrupted',
            finishedAt: new Date().toISOString(),
            terminalReason: 'mcp_plugin_unloaded',
          })
        } catch (error) {
          this.ctx.logger.warn(new Error('harness-mcp: could not persist task interruption', { cause: error }))
        }
      }
    }
    const handles = [...this.handles.values()]
    this.handles.clear()
    const results = await Promise.allSettled(handles.map(handle => handle.dispose()))
    for (const result of results) {
      if (result.status === 'rejected') {
        this.ctx.logger.warn(new Error('harness-mcp: AgentHandle disposal failed', { cause: result.reason }))
      }
    }
    await this.domain?.close()
  }
}
