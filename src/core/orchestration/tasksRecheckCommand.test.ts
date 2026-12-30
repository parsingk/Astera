import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'

// `tasks-recheck` (mobile results, design 4): a person running a finished Task's checks again
const NOW = '2026-12-30T05:41:00.000Z'
let dir: string
beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'astera-tasks-recheck-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const seeded = (o: { status?: string; cwd?: string } = {}): OrchState =>
  ({
    ...emptyState(),
    jobs: [{ id: 'j1', objective: 'o', cwd: dir, createdAt: NOW }],
    runs: [{ id: 'r1', jobId: 'j1', ordinal: 1, createdAt: NOW }],
    tasks: [{ id: 't1', runId: 'r1', jobId: 'j1', title: 'Auth', spec: 's', deps: [], status: o.status ?? 'completed', consecutiveFailures: 0, validateConfigIds: ['seed:npm:test'], createdAt: NOW, updatedAt: NOW }],
    dispatches: [{ id: 'd1', taskId: 't1', provider: 'claude', accountId: 'a', sessionId: 's1', cwd: o.cwd ?? dir, specPath: '', startedAt: NOW, outcome: 'succeeded', endedAt: NOW }]
  }) as unknown as OrchState

function depsOver(state: OrchState, recheck?: OrchServerDeps['recheck']) {
  const setState = vi.fn(async () => {})
  return { setState, deps: { getState: () => state, setState, now: () => NOW, ...(recheck ? { recheck } : {}) } as unknown as OrchServerDeps }
}
const APP = { sessionId: '', role: 'app' as const }
const CLI = { sessionId: '', role: 'cli' as const }

describe('tasks-recheck', () => {
  it('hands the Task to the checks of the Host, and commits nothing of its own', async () => {
    const recheck = vi.fn(async () => ({ ok: true as const }))
    const h = depsOver(seeded(), recheck)
    for (const caller of [APP, CLI]) expect(await handleCommand(h.deps, caller, 'tasks-recheck', { task: 't1' })).toEqual({ status: 200, body: { taskId: 't1', checks: 1 } })
    expect(recheck).toHaveBeenCalledWith({ taskId: 't1' })
    expect(h.setState).not.toHaveBeenCalled()
  })

  it('is for a person', async () => {
    const recheck = vi.fn(async () => ({ ok: true as const }))
    for (const caller of [{ sessionId: 'sess-x', role: 'cli' as const }, { sessionId: '', role: 'mcp' as const }, { sessionId: '', role: 'plugin' as const }]) {
      const r = await handleCommand(depsOver(seeded(), recheck).deps, caller, 'tasks-recheck', { task: 't1' })
      expect(r, caller.role).toMatchObject({ status: 403, body: { error: expect.stringContaining('tasks recheck is for a person') } })
    }
    expect(recheck).not.toHaveBeenCalled()
  })

  it('refuses with the reason, and asks nothing', async () => {
    const recheck = vi.fn(async () => ({ ok: true as const }))
    const said = async (s: OrchState, args: Record<string, unknown> = { task: 't1' }) => handleCommand(depsOver(s, recheck).deps, CLI, 'tasks-recheck', args)
    expect(await said(seeded({ status: 'blocked' }))).toMatchObject({ status: 409, body: { reason: 'not-over', error: expect.any(String) } })
    expect(await said(seeded({ cwd: path.join(dir, 'reaped') }))).toMatchObject({ status: 409, body: { reason: 'folder-gone' } })
    expect(await said(seeded(), { task: 'nope' })).toMatchObject({ status: 404 })
    expect(await said(seeded(), {})).toMatchObject({ status: 400 })
    expect(recheck).not.toHaveBeenCalled()
  })

  it('refuses with the reason the Host finds as it begins, too', async () => {
    const taken = depsOver(seeded(), async () => ({ ok: false, error: 'other work began there', why: 'busy' }))
    expect(await handleCommand(taken.deps, CLI, 'tasks-recheck', { task: 't1' })).toMatchObject({ status: 409, body: { reason: 'busy', error: expect.stringContaining('other work began there') } })
  })

  it('a Host that does not drive says so, and nothing is committed', async () => {
    const none = depsOver(seeded())
    expect(await handleCommand(none.deps, CLI, 'tasks-recheck', { task: 't1' })).toMatchObject({ status: 409 })
    const away = depsOver(seeded(), async () => ({ ok: false, error: 'APP_REQUIRED: recheck needs the Astera app running' }))
    expect(await handleCommand(away.deps, CLI, 'tasks-recheck', { task: 't1' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('APP_REQUIRED') } })
    for (const h of [none, away]) expect(h.setState).not.toHaveBeenCalled()
  })
})
