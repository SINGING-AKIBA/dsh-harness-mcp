import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/server'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import { z } from 'zod'
import { ProjectAccessError, type ProjectService } from './control/projects.js'
import { TaskService, TaskServiceError } from './control/tasks.js'
import type { AuditDetails, AuditService } from './audit.js'
import { principalProfileId } from './oauth/utils.js'

const require = createRequire(import.meta.url)
const manifest = require('../package.json') as { version: string }

export const MCP_SERVER_NAME = 'dsh-harness-mcp'

export interface McpServerOptions {
  authEnabled: boolean
  getPeer: () => PeerScope | undefined
  hasScope: (peer: PeerScope, scope: string) => boolean
  getProfile: (peer: PeerScope) => { profileId: string; principalKind: string } | null
  projects?: ProjectService
  tasks?: TaskService
  audit?: AuditService
}

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

function actorProfileId(peer: PeerScope | undefined): string | undefined {
  return peer === undefined ? undefined : principalProfileId(peer.principal)
}

async function requireScope(
  options: McpServerOptions,
  peer: PeerScope | undefined,
  scope: string,
  operation: string,
): Promise<boolean> {
  if (peer !== undefined && options.hasScope(peer, scope)) return true
  await options.audit?.denied(actorProfileId(peer), {
    operation,
    resourceType: 'mcp_tool',
    resourceId: scope,
  }, 'insufficient_scope')
  return false
}

function auditRun<T>(
  options: McpServerOptions,
  peer: PeerScope | undefined,
  details: AuditDetails,
  operation: () => Promise<T>,
): Promise<T> {
  return options.audit === undefined
    ? operation()
    : options.audit.run(actorProfileId(peer), details, operation)
}

function insufficientScope() {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: 'insufficient_scope' }],
  }
}

/** Create one protocol server for the Streamable HTTP handler. */
export function createMcpServer(options: McpServerOptions): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: manifest.version },
    {
      capabilities: { tools: { listChanged: false } },
      instructions: [
        'DeepSeek Harness Remote MCP.',
        'This server exposes the Harness remote-control protocol.',
        'Available project tools expose only Harness-registered workspaces or an explicit server-side allowlist.',
        'Do not claim a project was inspected or a task was started unless the corresponding tool is listed.',
        'Session and task tools, when available, create and control real Harness Agents using the Host Agent Preset, sandbox, tools and approval policy.',
      ].join(' '),
    },
  )

  server.registerTool(
    'health',
    {
      title: 'Harness MCP health',
      description: 'Use this when checking that the remote Harness MCP endpoint is available. It performs no filesystem, project, Session, or task operation.',
      inputSchema: z.object({}),
      outputSchema: z.object({
        status: z.literal('ok'),
        service: z.string(),
        version: z.string(),
        checkedAt: z.string(),
      }),
      annotations: readOnlyAnnotations,
      _meta: {
        securitySchemes: options.authEnabled
          ? [{ type: 'oauth2', scopes: ['mcp:health'] }]
          : [{ type: 'noauth' }],
      },
    },
    async () => {
      const peer = options.getPeer()
      if (options.authEnabled && (peer === undefined || !(await requireScope(options, peer, 'mcp:health', 'mcp.health')))) return insufficientScope()
      const result = {
        status: 'ok' as const,
        service: MCP_SERVER_NAME,
        version: manifest.version,
        checkedAt: new Date().toISOString(),
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        structuredContent: result,
      }
    },
  )

  if (options.authEnabled) {
    server.registerTool(
      'get_profile',
      {
        title: 'Get authenticated Harness profile',
        description: 'Return a stable, non-secret identifier for the Harness identity authorizing this MCP request.',
        inputSchema: z.object({}),
        outputSchema: z.object({
          profileId: z.string(),
          principalKind: z.string(),
        }),
        annotations: readOnlyAnnotations,
        _meta: {
          securitySchemes: [{ type: 'oauth2', scopes: ['profile:read'] }],
        },
      },
      async () => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'profile:read', 'profile.read'))) return insufficientScope()
        const profile = options.getProfile(peer)
        if (profile === null) return insufficientScope()
        return {
          content: [{ type: 'text', text: JSON.stringify(profile) }],
          structuredContent: profile,
        }
      },
    )
  }


  if (options.authEnabled && options.projects !== undefined) {
    const projectSummarySchema = z.object({
      projectId: z.string(),
      title: z.string(),
      status: z.enum(['ok', 'missing-dir', 'invalid-path', 'inaccessible']),
      sessionCount: z.number().int().nonnegative(),
      createdAt: z.string().optional(),
      updatedAt: z.string().optional(),
      diagnostic: z.string().optional(),
    })

    server.registerTool(
      'list_projects',
      {
        title: 'List authorized Harness projects',
        description: 'List only projects registered by the Harness Workspace Registry or an explicit server-side allowlist and granted to the current identity. Host paths are never returned.',
        inputSchema: z.object({}),
        outputSchema: z.object({ projects: z.array(projectSummarySchema) }),
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['projects:read'] }] },
      },
      async () => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'projects:read', 'project.read'))) return insufficientScope()
        try {
          const result = { projects: await auditRun(options, peer, { operation: 'project.list', resourceType: 'project_collection' }, () => options.projects!.listProjects(peer)) }
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
          }
        } catch {
          return { isError: true, content: [{ type: 'text', text: 'project_registry_unavailable' }] }
        }
      },
    )

    server.registerTool(
      'inspect_project',
      {
        title: 'Inspect an authorized Harness project',
        description: 'Read limited metadata for one server-registered project by its opaque projectId. This tool does not accept paths and never returns a host path.',
        inputSchema: z.object({ projectId: z.string().min(8).max(128) }),
        outputSchema: z.object({ project: projectSummarySchema }),
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['projects:read'] }] },
      },
      async ({ projectId }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'projects:read', 'project.read'))) return insufficientScope()
        try {
          const result = { project: await auditRun(options, peer, { operation: 'project.inspect', resourceType: 'project', resourceId: projectId, projectId }, () => options.projects!.inspectProject(peer, projectId)) }
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
          }
        } catch (error) {
          const code = error instanceof ProjectAccessError ? error.code : 'project_inspection_failed'
          return { isError: true, content: [{ type: 'text', text: code }] }
        }
      },
    )
  }


  if (options.authEnabled && options.tasks !== undefined) {
    const sessionSchema = z.object({
      sessionId: z.string(),
      projectId: z.string(),
      agentPreset: z.string().optional(),
      createdAt: z.string(),
      agentStatus: z.enum(['idle', 'running', 'not_loaded']),
    })
    const taskSchema = z.object({
      taskId: z.string(),
      projectId: z.string(),
      sessionId: z.string(),
      agentPreset: z.string(),
      status: z.enum(['queued', 'running', 'waiting_input', 'completed', 'failed', 'cancelled', 'interrupted', 'unknown']),
      createdAt: z.string(),
      updatedAt: z.string(),
      startedAt: z.string().optional(),
      finishedAt: z.string().optional(),
      terminalReason: z.string().optional(),
    })
    const writeAnnotations = {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    } as const
    const cancelAnnotations = {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    } as const
    const taskError = (error: unknown) => {
      const candidate = typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined
      const errorName = error instanceof Error && /^[A-Za-z0-9._:-]{1,64}$/u.test(error.name)
        ? 'harness_' + error.name.toLowerCase()
        : 'harness_operation_failed'
      const code = error instanceof TaskServiceError
        ? error.code
        : typeof candidate === 'string' && /^[A-Za-z0-9._:-]{1,128}$/u.test(candidate)
          ? candidate
          : errorName
      return {
        isError: true,
        content: [{ type: 'text' as const, text: code }],
      }
    }

    server.registerTool(
      'list_agent_presets',
      {
        title: 'List Harness Agent presets',
        description: 'List Agent Presets already configured by the Harness Host. This does not change preset configuration.',
        inputSchema: z.object({}),
        outputSchema: z.object({
          presets: z.array(z.object({
            id: z.string(),
            name: z.string().optional(),
            description: z.string().optional(),
            broken: z.string().optional(),
          })),
        }),
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['sessions:read'] }] },
      },
      async () => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'sessions:read', 'session.read'))) return insufficientScope()
        try {
          const result = { presets: await auditRun(options, peer, { operation: 'agent_preset.list', resourceType: 'agent_preset_collection' }, () => options.tasks!.listAgentPresets()) }
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )

    server.registerTool(
      'list_sessions',
      {
        title: 'List project Harness sessions',
        description: 'List persisted Sessions belonging to an authorized project. Session history remains in Harness.',
        inputSchema: z.object({
          projectId: z.string().min(8).max(128),
          limit: z.number().int().min(1).max(50).default(20),
        }),
        outputSchema: z.object({ sessions: z.array(sessionSchema) }),
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['sessions:read'] }] },
      },
      async ({ projectId, limit }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'sessions:read', 'session.read'))) return insufficientScope()
        try {
          const result = { sessions: await auditRun(options, peer, { operation: 'session.list', resourceType: 'session_collection', projectId }, () => options.tasks!.listSessions(peer, projectId, limit)) }
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )

    server.registerTool(
      'create_session',
      {
        title: 'Create a Harness Agent session',
        description: 'Create a real Harness Session in an authorized project using an existing Host Agent Preset. Model, tools, sandbox and approvals remain controlled by Harness.',
        inputSchema: z.object({
          projectId: z.string().min(8).max(128),
          agentPreset: z.string().min(1).max(128).optional(),
        }),
        outputSchema: z.object({
          sessionId: z.string(),
          projectId: z.string(),
          agentPreset: z.string(),
          createdAt: z.string(),
        }),
        annotations: writeAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['sessions:write'] }] },
      },
      async ({ projectId, agentPreset }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'sessions:write', 'session.create'))) return insufficientScope()
        try {
          const result = await auditRun(options, peer, { operation: 'session.create', resourceType: 'session', projectId }, () => options.tasks!.createSession(peer, projectId, agentPreset))
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )

    server.registerTool(
      'start_task',
      {
        title: 'Start a Harness Agent task',
        description: 'Submit a task to a real Harness Agent in an existing authorized Session. The task record is durably written before Agent input is sent; the tool returns without waiting for completion.',
        inputSchema: z.object({
          projectId: z.string().min(8).max(128),
          sessionId: z.string().min(1).max(128),
          prompt: z.string().trim().min(1).max(32_000),
          requestId: z.string().uuid(),
        }),
        outputSchema: taskSchema,
        annotations: writeAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['tasks:execute'] }] },
      },
      async ({ projectId, sessionId, prompt, requestId }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'tasks:execute', 'task.start'))) return insufficientScope()
        try {
          const result = await auditRun(options, peer, { operation: 'task.start', resourceType: 'task', resourceId: sessionId, projectId, sessionId }, () => options.tasks!.startTask(peer, projectId, sessionId, prompt, requestId))
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )

    server.registerTool(
      'get_task_status',
      {
        title: 'Get Harness task status',
        description: 'Read the durable status and Session association for a task owned by the current identity.',
        inputSchema: z.object({ taskId: z.string().uuid() }),
        outputSchema: taskSchema,
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['tasks:read'] }] },
      },
      async ({ taskId }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'tasks:read', 'task.read'))) return insufficientScope()
        try {
          const result = await auditRun(options, peer, { operation: 'task.status', resourceType: 'task', resourceId: taskId, taskId }, () => options.tasks!.getTaskStatus(peer, taskId))
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )


    server.registerTool(
      'get_task_logs',
      {
        title: 'Read Harness task logs',
        description: 'Read a bounded, redacted projection of the task Session event log after the task start cursor. Tool arguments and raw tool outputs are not exposed.',
        inputSchema: z.object({
          taskId: z.string().uuid(),
          cursor: z.number().int().nonnegative().optional(),
          limit: z.number().int().min(1).max(50).default(30),
        }),
        outputSchema: z.object({
          taskId: z.string(),
          events: z.array(z.object({
            seq: z.number().int().nonnegative(),
            time: z.number(),
            type: z.string(),
            summary: z.string(),
            turn: z.number().int().optional(),
            step: z.number().int().optional(),
          })),
          nextCursor: z.number().int().nonnegative(),
          hasMore: z.boolean(),
          retentionGap: z.boolean(),
        }),
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['tasks:read'] }] },
      },
      async ({ taskId, cursor, limit }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'tasks:read', 'task.read'))) return insufficientScope()
        try {
          const result = await auditRun(options, peer, { operation: 'task.logs.read', resourceType: 'task', resourceId: taskId, taskId }, () => options.tasks!.getTaskLogs(peer, taskId, cursor, limit))
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )


    server.registerTool(
      'list_task_artifacts',
      {
        title: 'List Harness task artifacts',
        description: 'List files explicitly presented by the task Agent. Only files inside the authorized project root are indexed; host paths are never returned.',
        inputSchema: z.object({ taskId: z.string().uuid() }),
        outputSchema: z.object({
          artifacts: z.array(z.object({
            artifactId: z.string().uuid(),
            name: z.string(),
            description: z.string().optional(),
            bytes: z.number().int().nonnegative().optional(),
            sourceSeq: z.number().int().nonnegative(),
          })),
        }),
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['artifacts:read'] }] },
      },
      async ({ taskId }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'artifacts:read', 'artifact.read'))) return insufficientScope()
        try {
          const result = { artifacts: await auditRun(options, peer, { operation: 'task.artifacts.list', resourceType: 'task', resourceId: taskId, taskId }, () => options.tasks!.getTaskArtifacts(peer, taskId)) }
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )

    server.registerTool(
      'get_artifact',
      {
        title: 'Read a Harness task artifact',
        description: 'Read one explicitly presented task file, after revalidating its canonical target and version inside the authorized project. Text is credential-redacted and capped at 128 KiB; binary output is base64 and capped at 32 KiB.',
        inputSchema: z.object({ artifactId: z.string().uuid() }),
        outputSchema: z.object({
          artifactId: z.string().uuid(),
          name: z.string(),
          description: z.string().optional(),
          bytes: z.number().int().nonnegative(),
          sourceSeq: z.number().int().nonnegative(),
          mediaType: z.string(),
          contentType: z.enum(['text', 'base64']),
          contentText: z.string().optional(),
          contentBase64: z.string().optional(),
        }),
        annotations: readOnlyAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['artifacts:read'] }] },
      },
      async ({ artifactId }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'artifacts:read', 'artifact.read'))) return insufficientScope()
        try {
          const result = await auditRun(options, peer, { operation: 'artifact.read', resourceType: 'artifact', resourceId: artifactId }, () => options.tasks!.getArtifact(peer, artifactId))
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )

    server.registerTool(
      'send_task_message',
      {
        title: 'Send a follow-up to a Harness task',
        description: 'Append a user-role follow-up to the task Agent in its original Session. It cannot change project, Agent preset, model, tools or permission policy.',
        inputSchema: z.object({
          taskId: z.string().uuid(),
          message: z.string().trim().min(1).max(32_000),
        }),
        outputSchema: taskSchema,
        annotations: writeAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['tasks:write'] }] },
      },
      async ({ taskId, message }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'tasks:write', 'task.message'))) return insufficientScope()
        try {
          const result = await auditRun(options, peer, { operation: 'task.message', resourceType: 'task', resourceId: taskId, taskId }, () => options.tasks!.sendTaskMessage(peer, taskId, message))
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )

    server.registerTool(
      'cancel_task',
      {
        title: 'Cancel a Harness task',
        description: 'Request cancellation through the Harness Agent API and wait for the Agent to reach a quiescent state.',
        inputSchema: z.object({ taskId: z.string().uuid() }),
        outputSchema: taskSchema,
        annotations: cancelAnnotations,
        _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['tasks:cancel'] }] },
      },
      async ({ taskId }) => {
        const peer = options.getPeer()
        if (peer === undefined || !(await requireScope(options, peer, 'tasks:cancel', 'task.cancel'))) return insufficientScope()
        try {
          const result = await auditRun(options, peer, { operation: 'task.cancel', resourceType: 'task', resourceId: taskId, taskId }, () => options.tasks!.cancelTask(peer, taskId))
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch (error) {
          return taskError(error)
        }
      },
    )
  }

  return server
}
