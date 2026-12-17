import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type { Config as PluginConfig } from '../config.js'
import { principalProfileId } from '../oauth/utils.js'

interface WorkspaceLike {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly sessionIds: readonly string[]
  getSessionHeaders(): readonly SessionHeader[]
  attachSession(sessionId: SessionId): Promise<void>
  detachSession(sessionId: SessionId): Promise<void>
}

interface WorkspaceRegistryLike {
  list(): WorkspaceLike[]
  get(id: string): WorkspaceLike | undefined
  readonly archivedSessionIds: readonly string[]
}

export type ProjectStatus = 'ok' | 'missing-dir' | 'invalid-path' | 'inaccessible'

export interface ProjectSummary {
  projectId: string
  title: string
  status: ProjectStatus
  sessionCount: number
  createdAt?: string
  updatedAt?: string
  diagnostic?: string
}

export interface AuthorizedProject {
  projectId: string
  title: string
  path: string
  sessionIds: readonly string[]
  workspace?: WorkspaceLike
  createdAt?: string
  updatedAt?: string
}

interface ProjectRecord {
  id: string
  title: string
  path: string
  workspace?: WorkspaceLike
  createdAt?: string
  updatedAt?: string
}

interface PathCheck {
  status: ProjectStatus
  diagnostic?: string
  canonicalPath?: string
}

/** A deliberately opaque project lookup failure; it never includes a host path. */
export class ProjectAccessError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'ProjectAccessError'
  }
}

function service<T>(ctx: Context, name: string): T | undefined {
  return (ctx as unknown as { get(name: string): T | undefined }).get(name)
}

function safeProjectId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/u.test(value) && !value.includes('..')
}

function sameCanonicalPath(left: string, right: string): boolean {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32'
    ? a.toLocaleLowerCase('en-US') === b.toLocaleLowerCase('en-US')
    : a === b
}

async function verifyProjectPath(path: string): Promise<PathCheck> {
  if (!isAbsolute(path)) return { status: 'invalid-path', diagnostic: 'path_not_absolute' }
  try {
    const canonicalPath = await realpath(path)
    if (!sameCanonicalPath(canonicalPath, path)) {
      return { status: 'invalid-path', diagnostic: 'canonical_path_changed' }
    }
    const info = await stat(canonicalPath)
    if (!info.isDirectory()) return { status: 'invalid-path', diagnostic: 'not_a_directory' }
    return { status: 'ok', canonicalPath }
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : ''
    if (code === 'ENOENT') return { status: 'missing-dir', diagnostic: 'directory_missing' }
    if (code === 'ENOTDIR') return { status: 'invalid-path', diagnostic: 'path_component_not_directory' }
    if (code === 'EACCES' || code === 'EPERM') return { status: 'inaccessible', diagnostic: 'permission_denied' }
    return { status: 'inaccessible', diagnostic: 'filesystem_check_failed' }
  }
}

/**
 * Projects are sourced from the Harness Workspace Registry whenever it is
 * mounted. The static allowlist is only a closed fallback for Hosts that do
 * not provide Workspace; it is never mixed with or used to override Registry
 * records.
 */
export class ProjectService {
  private readonly ctx: Context
  private readonly allowlist: PluginConfig['projectAllowlist']
  private readonly accessByProfile = new Map<string, Set<string>>()

  /** Resolve per call because the optional registry can mount after plugin startup. */
  private get registry(): WorkspaceRegistryLike | undefined {
    return service<WorkspaceRegistryLike>(this.ctx, 'workspaceRegistry')
  }

  constructor(ctx: Context, config: Pick<PluginConfig, 'projectAllowlist' | 'projectAccess'>) {
    this.ctx = ctx
    this.allowlist = config.projectAllowlist
    for (const entry of this.allowlist) {
      if (!safeProjectId(entry.id)) throw new Error('harness-mcp: projectAllowlist contains an invalid project id')
    }
    const seen = new Set<string>()
    for (const entry of this.allowlist) {
      if (seen.has(entry.id)) throw new Error('harness-mcp: projectAllowlist contains duplicate project ids')
      seen.add(entry.id)
    }
    for (const rule of config.projectAccess) {
      const ids = this.accessByProfile.get(rule.profileId) ?? new Set<string>()
      for (const id of rule.projectIds) ids.add(id)
      this.accessByProfile.set(rule.profileId, ids)
    }
  }

  private profileId(peer: PeerScope): string {
    return principalProfileId(peer.principal)
  }

  private canAccess(peer: PeerScope, projectId: string): boolean {
    if (peer.principal.kind === 'owner') return true
    return this.accessByProfile.get(this.profileId(peer))?.has(projectId) === true
  }

  private records(): ProjectRecord[] {
    if (this.registry !== undefined) {
      return this.registry.list().map(workspace => ({
        id: workspace.id,
        title: workspace.title,
        path: workspace.path,
        workspace,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      }))
    }
    return this.allowlist.map(project => ({
      id: project.id,
      title: project.title,
      path: project.path,
    }))
  }

  private findRecord(projectId: string): ProjectRecord | undefined {
    if (!safeProjectId(projectId)) return undefined
    if (this.registry !== undefined) {
      const workspace = this.registry.get(projectId)
      if (workspace === undefined) return undefined
      return {
        id: workspace.id,
        title: workspace.title,
        path: workspace.path,
        workspace,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      }
    }
    const project = this.allowlist.find(item => item.id === projectId)
    return project === undefined ? undefined : { id: project.id, title: project.title, path: project.path }
  }

  private sessionCount(record: ProjectRecord): number {
    if (record.workspace === undefined) return 0
    const archived = new Set(this.registry?.archivedSessionIds ?? [])
    return record.workspace.sessionIds.filter(id => !archived.has(id)).length
  }

  private async summary(record: ProjectRecord): Promise<ProjectSummary> {
    const check = await verifyProjectPath(record.path)
    return {
      projectId: record.id,
      title: record.title,
      status: check.status,
      sessionCount: this.sessionCount(record),
      ...(record.createdAt === undefined ? {} : { createdAt: record.createdAt }),
      ...(record.updatedAt === undefined ? {} : { updatedAt: record.updatedAt }),
      ...(check.diagnostic === undefined ? {} : { diagnostic: check.diagnostic }),
    }
  }

  async listProjects(peer: PeerScope): Promise<ProjectSummary[]> {
    const records = this.records().filter(record => this.canAccess(peer, record.id))
    return await Promise.all(records.map(record => this.summary(record)))
  }

  async inspectProject(peer: PeerScope, projectId: string): Promise<ProjectSummary> {
    const record = this.findRecord(projectId)
    if (record === undefined || !this.canAccess(peer, record.id)) {
      throw new ProjectAccessError('project_not_found')
    }
    return await this.summary(record)
  }

  /** Resolve a project for an operation; callers receive only its canonical authorized root. */
  async requireProject(peer: PeerScope, projectId: string): Promise<AuthorizedProject> {
    const record = this.findRecord(projectId)
    if (record === undefined || !this.canAccess(peer, record.id)) {
      throw new ProjectAccessError('project_not_found')
    }
    const check = await verifyProjectPath(record.path)
    if (check.status !== 'ok' || check.canonicalPath === undefined) {
      throw new ProjectAccessError('project_' + check.status.replaceAll('-', '_'))
    }
    const archived = new Set(this.registry?.archivedSessionIds ?? [])
    return {
      projectId: record.id,
      title: record.title,
      path: check.canonicalPath,
      sessionIds: record.workspace?.sessionIds.filter(id => !archived.has(id)) ?? [],
      ...(record.workspace === undefined ? {} : { workspace: record.workspace }),
      ...(record.createdAt === undefined ? {} : { createdAt: record.createdAt }),
      ...(record.updatedAt === undefined ? {} : { updatedAt: record.updatedAt }),
    }
  }
}
