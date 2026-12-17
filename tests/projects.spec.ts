import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { PeerScope } from '@deepseek-ai/dsh-client-connection'
import { ProjectService } from '../src/control/projects.js'
import { principalFingerprint } from '../src/oauth/utils.js'

const roots: string[] = []

async function tempDir(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'dsh-mcp-project-'))
  roots.push(path)
  return path
}

function contextWithoutWorkspace(): Context {
  return { get: () => undefined } as unknown as Context
}

function peer(principal: Record<string, unknown>): PeerScope {
  return { principal } as unknown as PeerScope
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('project authorization and path isolation', () => {
  it('uses only the explicit fallback allowlist and never accepts a path as projectId', async () => {
    const root = await tempDir()
    const service = new ProjectService(contextWithoutWorkspace(), {
      projectAllowlist: [{ id: 'project-test-0001', title: 'Test Project', path: root }],
      projectAccess: [],
    })
    const owner = peer({ kind: 'owner' })

    expect(await service.listProjects(owner)).toMatchObject([
      { projectId: 'project-test-0001', title: 'Test Project', status: 'ok' },
    ])
    await expect(service.inspectProject(owner, '../etc/passwd')).rejects.toMatchObject({
      code: 'project_not_found',
    })
    await expect(service.inspectProject(owner, 'C:relative')).rejects.toMatchObject({
      code: 'project_not_found',
    })
  })

  it('hides projects from non-owner principals unless an explicit profile grant exists', async () => {
    const root = await tempDir()
    const principal = { kind: 'member', subject: 'member-1' }
    const profileId = 'dsh-' + principalFingerprint(principal as never).slice(0, 20)
    const member = peer(principal)
    const denied = new ProjectService(contextWithoutWorkspace(), {
      projectAllowlist: [{ id: 'project-test-0001', title: 'Test Project', path: root }],
      projectAccess: [],
    })
    expect(await denied.listProjects(member)).toEqual([])

    const allowed = new ProjectService(contextWithoutWorkspace(), {
      projectAllowlist: [{ id: 'project-test-0001', title: 'Test Project', path: root }],
      projectAccess: [{ profileId, projectIds: ['project-test-0001'] }],
    })
    expect(await allowed.listProjects(member)).toMatchObject([
      { projectId: 'project-test-0001', status: 'ok' },
    ])
  })

  it('rejects a registered root whose canonical target changes to a symlink', async () => {
    if (process.platform === 'win32') return
    const root = await tempDir()
    const outside = await tempDir()
    const service = new ProjectService(contextWithoutWorkspace(), {
      projectAllowlist: [{ id: 'project-test-0001', title: 'Test Project', path: root }],
      projectAccess: [],
    })
    await rm(root, { recursive: true, force: true })
    await symlink(outside, root, 'dir')

    const projects = await service.listProjects(peer({ kind: 'owner' }))
    expect(projects).toMatchObject([
      { projectId: 'project-test-0001', status: 'invalid-path', diagnostic: 'canonical_path_changed' },
    ])
    expect(await realpath(root)).toBe(outside)
  })

  it('does not fall back to configured paths when Workspace Registry exists', async () => {
    const root = await tempDir()
    const registered = {
      id: 'workspace-0001',
      path: root,
      title: 'Registered',
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
      sessionIds: [],
      getSessionHeaders: () => [],
      attachSession: async () => {},
      detachSession: async () => {},
    }
    const ctx = {
      get: (name: string) => name === 'workspaceRegistry'
        ? { list: () => [registered], get: (id: string) => id === registered.id ? registered : undefined, archivedSessionIds: [] }
        : undefined,
    } as unknown as Context
    const service = new ProjectService(ctx, {
      projectAllowlist: [{ id: 'project-fallback-0001', title: 'Fallback', path: root }],
      projectAccess: [],
    })
    expect(await service.listProjects(peer({ kind: 'owner' }))).toMatchObject([
      { projectId: 'workspace-0001', title: 'Registered' },
    ])
  })

  it('uses a Workspace Registry that becomes available after startup', async () => {
    const root = await tempDir()
    const registered = {
      id: 'workspace-0001',
      path: root,
      title: 'Registered',
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
      sessionIds: [],
      getSessionHeaders: () => [],
      attachSession: async () => {},
      detachSession: async () => {},
    }
    let registry: {
      list: () => Array<typeof registered>
      get: (id: string) => typeof registered | undefined
      archivedSessionIds: string[]
    } | undefined
    const ctx = {
      get: (name: string) => name === 'workspaceRegistry' ? registry : undefined,
    } as unknown as Context
    const service = new ProjectService(ctx, { projectAllowlist: [], projectAccess: [] })

    expect(await service.listProjects(peer({ kind: 'owner' }))).toEqual([])
    registry = {
      list: () => [registered],
      get: (id: string) => id === registered.id ? registered : undefined,
      archivedSessionIds: [],
    }
    expect(await service.listProjects(peer({ kind: 'owner' }))).toMatchObject([
      { projectId: 'workspace-0001', title: 'Registered' },
    ])
  })
})
