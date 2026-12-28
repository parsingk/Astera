// A computer used as a remote holds a Job's new work agent back while it is short of disk or memory, or already runs
// as many as it may (remote short resources design §5.2). Every command that starts one reads what the Host measured
// (`deps.gateFigures`) and answers 409 `RUNTIME_HOLDS_WORK` with the reason: a wait, never a failure.
import { describe, it, expect, vi } from 'vitest'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'
import { APP_CALLER, HOST_CALLER } from '../host/driver'
import { GIB } from '../remote/overview'
import { HOLDS_WORK, LIMIT_DEFAULTS, type GateFigures, type Hold } from '../remote/limits'
import { holdFigure, holdSentence } from '../remote/holdText'

const NOW = '2026-12-25T00:00:00.000Z'
const ROOMY: GateFigures = { limits: LIMIT_DEFAULTS, disk: { free: 100 * GIB }, memory: { total: 16 * GIB, available: 8 * GIB } }
const SHORT_DISK: GateFigures = { ...ROOMY, disk: { free: 3 * GIB } }
const SHORT_MEMORY: GateFigures = { ...ROOMY, memory: { total: 16 * GIB, available: 0.6 * GIB } }
const ONE_AT_A_TIME: GateFigures = { ...ROOMY, limits: { ...LIMIT_DEFAULTS, jobWorkers: 1 } }
const DISK: Hold = { why: 'disk', free: 3 * GIB, keep: 5 * GIB }
const MEMORY: Hold = { why: 'memory', total: 16 * GIB, available: 0.6 * GIB, keepPercent: 5 }
const LIMIT: Hold = { why: 'limit', limit: 6, open: 6 }

const makeDeps = (extra: Partial<OrchServerDeps> = {}) => {
  const box = { state: emptyState() }
  let n = 0
  const startWorker = vi.fn(async () => ({ sessionId: `sess_${++n}`, cwd: 'D:/p', specPath: `S${n}` }))
  const deps = {
    getState: () => box.state,
    setState: async (next: OrchState) => {
      box.state = next
    },
    startWorker,
    releaseWorker: async () => {},
    listAccounts: () => [{ id: 'acc_c', label: 'C', provider: 'claude' as const }],
    readWorker: async () => '',
    now: () => NOW,
    ...extra
  } as OrchServerDeps
  return { deps, startWorker, state: () => box.state }
}
const call = (deps: OrchServerDeps, cmd: string, args: Record<string, unknown> = {}, sessionId = 'coordinator') =>
  handleCommand(deps, { sessionId }, cmd, args)

const figures = (f: GateFigures | null) => vi.fn(async () => f)

/** A running Run with `n` ready Tasks. */
const seeded = async (extra: Partial<OrchServerDeps> = {}, n = 2, concurrency?: number) => {
  const made = makeDeps(extra)
  const run = await call(made.deps, 'run-create', { objective: 'o', cwd: 'D:/p', ...(concurrency === undefined ? {} : { concurrency }) })
  const runId = (run.body as { id: string }).id
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const t = await call(made.deps, 'task-create', { account: 'acc_c', runId, spec: `s${i}` })
    ids.push((t.body as { id: string }).id)
  }
  return { ...made, runId, ids }
}
const start = (deps: OrchServerDeps, task: string, more: Record<string, unknown> = {}) =>
  call(deps, 'worker-start', { task, agent: 'claude', account: 'acc_c', worktree: 'current', ...more })

describe('worker-start waits at the Runtime’s gate', () => {
  it('is told to wait for the disk or the memory, with the reason, and nothing is opened or started', async () => {
    for (const [short, hold] of [[SHORT_DISK, DISK], [SHORT_MEMORY, MEMORY]] as const) {
      const { deps, ids, startWorker, state } = await seeded({ gateFigures: figures(short) })
      const r = await start(deps, ids[0])
      expect(r.status).toBe(409)
      expect(r.body).toEqual({ error: holdSentence(hold), code: HOLDS_WORK, hold })
      expect(state().dispatches).toEqual([])
      expect(startWorker).not.toHaveBeenCalled()
      expect(state().tasks.find((t) => t.id === ids[0])).toMatchObject({ status: 'ready', consecutiveFailures: 0 })
    }
  })

  it('is told to wait when the Runtime already runs as many as it may, counting every Run', async () => {
    const { deps, ids, startWorker } = await seeded({ gateFigures: figures(ONE_AT_A_TIME) }, 1)
    const other = await call(deps, 'run-create', { objective: 'another', cwd: 'D:/q' })
    const t = await call(deps, 'task-create', { account: 'acc_c', runId: (other.body as { id: string }).id, spec: 's' })
    expect((await start(deps, ids[0])).status).toBe(200)
    const second = await start(deps, (t.body as { id: string }).id)
    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ code: HOLDS_WORK, hold: { why: 'limit', limit: 1, open: 1 } })
    expect(startWorker).toHaveBeenCalledTimes(1)
  })

  // The figures are read before the state, and the decision is made in the turn that opens the Dispatch
  it('two starts at once for the last place: one starts and one waits', async () => {
    const { deps, ids, state } = await seeded({ gateFigures: figures(ONE_AT_A_TIME) })
    const replies = await Promise.all(ids.map((id) => start(deps, id)))
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409])
    expect(state().dispatches).toHaveLength(1)
  })

  // "leaving Host" is the other 409 the loop reads, by `retry`: a held start must not look like one
  it('the refusal carries no retry mark', async () => {
    const { deps, ids } = await seeded({ gateFigures: figures(SHORT_DISK) })
    expect((await start(deps, ids[0])).body).not.toHaveProperty('retry')
  })

  it('starts when there is room, and reads the figures once per start', async () => {
    const gateFigures = figures(ROOMY)
    const { deps, ids, startWorker } = await seeded({ gateFigures })
    expect((await start(deps, ids[0])).status).toBe(200)
    expect(startWorker).toHaveBeenCalledTimes(1)
    expect(gateFigures).toHaveBeenCalledTimes(1)
  })

  it('a computer that is not a remote (no figures), and a caller with no gate, start as before', async () => {
    const nothing = await seeded({ gateFigures: figures(null) })
    expect((await start(nothing.deps, nothing.ids[0])).status).toBe(200)
    const none = await seeded()
    expect((await start(none.deps, none.ids[0])).status).toBe(200)
  })

  // Final review, Minor 5: the Host's reader never throws, and a read that did must not fail the start it was for
  it('a read of the figures that throws holds nothing back: the start goes on', async () => {
    const log = vi.fn()
    const { deps, ids, startWorker } = await seeded({ gateFigures: vi.fn(async () => Promise.reject(new Error('the sampler broke'))), log })
    expect((await start(deps, ids[0])).status).toBe(200)
    expect(startWorker).toHaveBeenCalledTimes(1)
    expect(log.mock.calls.flat().join(' ')).toMatch(/could not read what this Runtime holds work back for: Error: the sampler broke/)
  })

  it('only the commands that start a work agent read the figures', async () => {
    const gateFigures = figures(SHORT_DISK)
    const { deps, ids } = await seeded({ gateFigures })
    expect(gateFigures).not.toHaveBeenCalled()
    await call(deps, 'tasks-get', { id: ids[0] }, '')
    expect(gateFigures).not.toHaveBeenCalled()
  })

  it('a retry of an earlier attempt waits like a first start', async () => {
    let now: GateFigures = ROOMY
    const { deps, ids, state } = await seeded({ gateFigures: async () => now })
    expect((await start(deps, ids[0])).status).toBe(200)
    const first = state().dispatches[0]
    await call(deps, 'worker-stop', { dispatch: first.id })
    now = SHORT_DISK
    const again = await start(deps, ids[0], { retryOf: first.id })
    expect(again.status).toBe(409)
    expect(again.body).toMatchObject({ code: HOLDS_WORK })
  })

  it('a Run at its own limit is told that, the nearer reason', async () => {
    const { deps, ids } = await seeded({ gateFigures: figures(ONE_AT_A_TIME) }, 2, 1)
    expect((await start(deps, ids[0])).status).toBe(200)
    const r = await start(deps, ids[1])
    expect(r.status).toBe(409)
    expect(String((r.body as { error: string }).error)).toContain('concurrency limit')
    expect(r.body).not.toHaveProperty('code')
  })
})

describe('tasks dispatch waits at the Runtime’s gate', () => {
  it('answers the wait itself and does not ask the driver to place the Task', async () => {
    const dispatchTask = vi.fn(async () => ({ status: 200, body: {} }))
    const { deps, ids } = await seeded({ gateFigures: figures(SHORT_MEMORY), dispatchTask })
    const r = await call(deps, 'tasks-dispatch', { id: ids[0] }, '')
    expect(r.status).toBe(409)
    expect(r.body).toEqual({ error: holdSentence(MEMORY), code: HOLDS_WORK, hold: MEMORY })
    expect(dispatchTask).not.toHaveBeenCalled()
  })
  it('places it when there is room', async () => {
    const dispatchTask = vi.fn(async () => ({ status: 200, body: { dispatchId: 'dsp_1' } }))
    const { deps, ids } = await seeded({ gateFigures: figures(ROOMY), dispatchTask })
    expect((await call(deps, 'tasks-dispatch', { id: ids[0] }, '')).status).toBe(200)
    expect(dispatchTask).toHaveBeenCalledWith(ids[0])
  })
})

describe('external-work-start waits at the Runtime’s gate', () => {
  const setup = async (extra: Partial<OrchServerDeps>) => {
    const started: string[] = []
    const made = makeDeps({ startExternalWork: (a: { dispatchId: string }) => void started.push(a.dispatchId), ...extra })
    const run = await call(made.deps, 'run-create', { objective: 'o', cwd: 'D:/p' }, APP_CALLER)
    const t = await call(made.deps, 'task-create', { runId: (run.body as { id: string }).id, spec: 'do it', externalAgent: 'ext_0a1b2c3d' }, APP_CALLER)
    return { ...made, started, taskId: (t.body as { id: string }).id }
  }
  it('is told to wait, and no Dispatch is opened for the external agent', async () => {
    const { deps, taskId, started, state } = await setup({ gateFigures: figures(SHORT_DISK) })
    const r = await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)
    expect(r.status).toBe(409)
    expect(r.body).toEqual({ error: holdSentence(DISK), code: HOLDS_WORK, hold: DISK })
    expect(state().dispatches).toEqual([])
    expect(started).toEqual([])
  })
  it('starts when there is room', async () => {
    const { deps, taskId, started } = await setup({ gateFigures: figures(ROOMY) })
    expect((await call(deps, 'external-work-start', { task: taskId }, HOST_CALLER)).status).toBe(200)
    expect(started).toHaveLength(1)
  })
})

describe('what a held start is told', () => {
  it('names the figure a person would look for', () => {
    expect(holdFigure(DISK)).toBe('3 GB free')
    expect(holdFigure(MEMORY)).toBe('15.4 of 16 GB in use')
    expect(holdFigure(LIMIT)).toBe('6 of 6')
    expect(holdSentence(DISK)).toContain('3 GB free')
    expect(holdSentence(DISK)).toContain('5 GB')
    expect(holdSentence(MEMORY)).toContain('15.4 of 16 GB')
    expect(holdSentence(LIMIT)).toContain('6 of 6')
  })
  it('says it is a wait and when to ask again', () => {
    for (const h of [DISK, MEMORY, LIMIT]) {
      expect(holdSentence(h)).toMatch(/ask again/i)
      expect(holdSentence(h)).toContain('nothing failed')
    }
  })
})

describe('a start while the Runtime is about to change version (remote update design §5.4)', () => {
  const UPDATE: Hold = { why: 'update', version: '1.6.0' }

  it('waits like any held start, and is told that asking again does not help', async () => {
    const { deps, ids, startWorker, state } = await seeded({ gateFigures: figures({ ...ROOMY, update: '1.6.0' }) })
    const r = await start(deps, ids[0])
    expect(r).toEqual({ status: 409, body: { error: holdSentence(UPDATE), code: HOLDS_WORK, hold: UPDATE } })
    expect(startWorker).not.toHaveBeenCalled()
    expect(state().tasks.find((t) => t.id === ids[0])).toMatchObject({ status: 'ready', consecutiveFailures: 0 })
    expect(holdFigure(UPDATE)).toBe('1.6.0')
    expect(holdSentence(UPDATE)).toMatch(/about to change to 1\.6\.0/)
    expect(holdSentence(UPDATE)).toMatch(/nothing failed/)
    expect(holdSentence(UPDATE)).toMatch(/end your turn/i)
  })
})
