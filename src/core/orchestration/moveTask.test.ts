// `tasks move` (several-remotes design §12): the state it leaves, and what it refuses. The command over it is in command.test.ts.
import { describe, expect, it } from 'vitest'
import type { Computer } from './computers'
import { moveTask, planMove, type MovePorts, type MoveTo } from './moveTask'
import { stampRemoteWork } from './remotePlacement'
import { mergedEnds, overtaken, startEnds } from './integrate'
import { slotsToFill } from './schedule'
import { emptyState, type OrchState } from './state'
import type { Dispatch, Job, JobRun, Task } from './types'

const AT = '2026-12-28T00:00:00.000Z'
const NOW = '2026-12-28T01:00:00.000Z'
const job = (over: Partial<Job> = {}): Job => ({
  id: 'job_1', projectId: 'prj_1', objective: 'o', cwd: '/p', createdAt: AT, autoDispatch: true, concurrency: 3,
  computers: { here: true, remotes: [{ runtimeId: 'rt_box', projectId: 'p1' }, { runtimeId: 'rt_mac', projectId: 'p2' }] }, ...over
})
const run = (over: Partial<JobRun> = {}): JobRun => ({ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: AT, worktree: '/wt', ...over })
const task = (over: Partial<Task> = {}): Task => ({
  id: 'tsk_1', runId: 'run_1', title: 'Fix it', spec: 's', deps: [], status: 'dispatched', consecutiveFailures: 0, createdAt: AT, updatedAt: AT,
  placement: { runtimeId: 'rt_box', accountIds: ['acc_box'], checkIds: ['c1'], review: true, by: 'agent' }, ...over
})
const lost = { key: `plc_${'a'.repeat(32)}`, runtimeId: 'rt_box', computer: 'build-box', base: 'b'.repeat(40), phase: 'placed' as const, lostAt: AT }
const dispatch = (over: Partial<Dispatch> = {}): Dispatch => ({
  id: 'dsp_1', taskId: 'tsk_1', provider: 'claude', accountId: '', sessionId: 'remote:1', cwd: '/wt', specPath: '', startedAt: AT, workerState: 'ready', retained: false, remote: lost, ...over
})
const state = (over: Partial<OrchState> = {}): OrchState => ({ ...emptyState(), jobs: [job()], runs: [run()], tasks: [task()], dispatches: [dispatch()], ...over })
const TO_MAC: MoveTo = { runtimeId: 'rt_mac', accountIds: ['acc_mac'], checkIds: ['c9'] }
const TO_HERE: MoveTo = { runtimeId: null, accountIds: ['acc1'], checkIds: ['here1'] }
const moved = (s: OrchState, to: MoveTo): OrchState => {
  const r = planMove(s, 'tsk_1', to, NOW)
  if (!r.ok) throw new Error(r.error)
  return r.next
}
const refusal = (s: OrchState, to: MoveTo = TO_MAC): string => {
  const r = planMove(s, 'tsk_1', to, NOW)
  return r.ok ? 'moved' : r.error
}

describe('moving a task to another computer', () => {
  it('starts it over there: the lost attempt is over and owed a stop, and nothing any attempt made is built on', () => {
    const before = state({ dispatches: [dispatch({ id: 'dsp_0', outcome: 'failed', remote: { ...lost, key: `plc_${'0'.repeat(32)}`, branch: 'first' } }), dispatch()] })
    const s = moved(before, TO_MAC)
    expect(s.tasks[0]).toMatchObject({ status: 'ready', consecutiveFailures: 0, updatedAt: NOW, placement: { runtimeId: 'rt_mac', accountIds: ['acc_mac'], checkIds: ['c9'], review: true, by: 'person' } })
    expect(s.dispatches).toMatchObject([{ superseded: true, outcome: 'failed' }, { superseded: true, endedAt: NOW, workerState: 'outcome_unknown', closedBy: 'abandon' }])
    expect(s.dispatches.every((d) => overtaken(s, d))).toBe(true)
    expect(startEnds(s, 'tsk_1')).toEqual([])
    expect(stampRemoteWork(before, s, NOW).owedStops).toEqual([{ runtimeId: 'rt_box', key: lost.key, at: NOW }])
    expect(slotsToFill(s)).toMatchObject([{ taskId: 'tsk_1', placement: { runtimeId: 'rt_mac' } }])
  })

  // What a revision before this one finished is part of the Run: only what the attempts at this one did is left behind
  it('keeps what an earlier revision completed, which it starts from and the merge takes', () => {
    const done = dispatch({ id: 'dsp_0', outcome: 'succeeded', endedAt: AT, remote: { ...lost, key: `plc_${'0'.repeat(32)}`, branch: 'fix-it', result: { head: 'c'.repeat(40) } as never } })
    const again = task({ revision: 2, revisionRequests: [{ revision: 2, instruction: 'rename it', at: AT }] as never })
    const s = moved(state({ tasks: [again], dispatches: [done, dispatch({ revision: 2 })] }), TO_MAC)
    expect(s.dispatches.map((d) => d.superseded)).toEqual([undefined, true])
    expect(startEnds(s, 'tsk_1')).toEqual([{ branch: 'fix-it', commit: 'c'.repeat(40) }])
    expect(mergedEnds(s, 'run_1')).toContainEqual({ branch: 'fix-it', commit: 'c'.repeat(40) })
  })

  it('comes back to this computer with accounts and checks of this one, and is Astera’s to start whoever drives the Run', () => {
    const { placement, ...rest } = moved(state(), TO_HERE).tasks[0]
    expect(placement).toBeUndefined()
    expect(rest).toMatchObject({ status: 'ready', accountIds: ['acc1'], validateConfigIds: ['here1'], reviewRequested: true })
    expect(rest).not.toHaveProperty('hostPlaced')
    const driven = state({ jobs: [job({ autoDispatch: undefined })], runs: [run({ coordinatorSessionId: 'coord' })] })
    const s = moved(driven, TO_HERE)
    expect(s.tasks[0].hostPlaced).toBe(true)
    expect(slotsToFill(s)).toMatchObject([{ taskId: 'tsk_1', accountIds: ['acc1'] }])
  })

  it('goes from this computer to another, with nothing of this one left on it', () => {
    const here = task({ placement: undefined, accountIds: ['acc1'], agentProfileId: 'ap_1', validateConfigId: 'v', validateConfigIds: ['v'], reviewRequested: true, reviewer: { accountIds: ['acc1'] }, status: 'failed', consecutiveFailures: 2,
      checks: [{ configId: 'v', name: 'v', status: 'failed' }], hostPlaced: true })
    const s = moved(state({ tasks: [here], dispatches: [dispatch({ remote: undefined, accountId: 'acc1', cwd: '/wt-child', outcome: 'failed', endedAt: AT })] }), TO_MAC)
    const { placement, ...rest } = s.tasks[0]
    expect(placement).toEqual({ runtimeId: 'rt_mac', accountIds: ['acc_mac'], checkIds: ['c9'], review: true, by: 'person' })
    for (const k of ['accountIds', 'agentProfileId', 'validateConfigId', 'validateConfigIds', 'reviewRequested', 'reviewer', 'checks', 'hostPlaced']) expect(rest).not.toHaveProperty(k)
    expect(s.dispatches[0].superseded).toBe(true)
  })

  it('waits for what it depends on, and a question that was open about it is closed', () => {
    const gate = { id: 'g1', runId: 'run_1', taskId: 'tsk_1', question: 'again?', status: 'open' as const, createdAt: AT }
    const s = moved(state({ tasks: [task({ deps: ['tsk_0'], status: 'blocked' }), task({ id: 'tsk_0', status: 'failed' })], dispatches: [dispatch({ endedAt: AT })], gates: [gate] }), TO_MAC)
    expect(s.tasks[0].status).toBe('pending')
    expect(s.gates[0]).toMatchObject({ status: 'resolved', resolvedAt: NOW })
  })

  it.each<[string, Partial<OrchState>, MoveTo, string]>([
    ['its computer answers', { dispatches: [dispatch({ remote: { ...lost, lostAt: undefined } })] }, TO_MAC, 'build-box still works on it'],
    ['a worker here has it', { dispatches: [dispatch({ remote: undefined })] }, TO_MAC, 'attempt dsp_1 is still open'],
    ['it is there already', {}, { ...TO_MAC, runtimeId: 'rt_box' }, 'already'],
    ['the Job has no such computer', {}, { ...TO_MAC, runtimeId: 'rt_other' }, 'not one of the computers of job job_1'],
    ['the Job keeps this computer out', { jobs: [job({ computers: { here: false, remotes: [{ runtimeId: 'rt_box', projectId: 'p1' }] } })] }, TO_HERE, 'not one of the computers of job job_1'],
    ['it is done', { tasks: [task({ status: 'completed' })], dispatches: [] }, TO_MAC, 'completed'],
    ['it is being checked', { tasks: [task({ status: 'validating' })], dispatches: [] }, TO_MAC, 'validating'],
    ['it must run in a sandbox', { jobs: [job({ sandboxed: true })] }, TO_MAC, 'sandbox'],
    ['it is a plan', { tasks: [task({ runId: undefined, jobId: 'job_1' })], dispatches: [] }, TO_MAC, 'no Run'],
    ['it names no account', {}, { ...TO_MAC, accountIds: [] }, 'account']
  ])('is refused when %s', (_what, over, to, why) => {
    expect(refusal(state(over), to)).toContain(why)
  })
})

describe('the command that moves a task', () => {
  const MAC: Computer = { runtimeId: 'rt_mac', name: 'mac', state: 'ready', accounts: [{ id: 'acc_mac', label: 'mac work', provider: 'codex', signedIn: true }], checks: [{ id: 'm1', name: 'npm test', type: 'npm' }] }
  const io = (s: OrchState, over: { mac?: Computer | null; asked?: () => void } = {}) => {
    const box = { s, asked: [] as unknown[] }
    const ports: MovePorts = {
      state: () => box.s,
      now: NOW,
      computers: {
        paired: async () => [{ runtimeId: 'rt_box', name: 'build-box' }, { runtimeId: 'rt_mac', name: 'mac' }],
        read: async (...a) => {
          box.asked.push(a)
          over.asked?.()
          return over.mac === undefined ? MAC : over.mac
        },
        media: async () => ({ status: 501, body: null }),
        keptByApp: () => false
      },
      here: {
        accounts: async (raw) => (raw === 'acc1' ? { ok: true, ids: ['acc1'] } : { ok: false, reply: { status: 404, body: { error: `unknown account: ${raw}` } } }),
        checks: async () => [{ id: 'here1', name: 'npm test' }, { id: 'here2', name: 'e2e' }],
        refusal: async (_job, ids) => (ids.includes('nope') ? { status: 404, body: { error: 'unknown run configuration: nope' } } : null)
      },
      commit: async (n) => void (box.s = n)
    }
    return { box, ports }
  }
  const placed = (names: Record<string, string> = { c1: 'npm test' }): OrchState => state({ tasks: [task({ placement: { runtimeId: 'rt_box', accountIds: ['acc_box'], checkIds: ['c1'], names, by: 'agent' } })] })
  const args = { task: 'tsk_1', on: 'mac', account: 'acc_mac' }

  it('keeps its checks by the name they have there, and asks the computer of the Job’s own project', async () => {
    const { box, ports } = io(placed())
    expect(await moveTask(ports, args)).toMatchObject({ status: 200, body: { computer: 'mac', task: { id: 'tsk_1', status: 'ready' } } })
    expect(box.asked).toEqual([['/p', 'rt_mac', 'p2']])
    expect(box.s.tasks[0].placement).toEqual({ runtimeId: 'rt_mac', provider: 'codex', accountIds: ['acc_mac'], checkIds: ['m1'], names: { rt_mac: 'mac', acc_mac: 'mac work', m1: 'npm test' }, by: 'person' })
  })

  it('is refused by the name of a check that is not there, until the person says which to use', async () => {
    const { box, ports } = io(placed({ c1: 'cargo test' }))
    expect(await moveTask(ports, args)).toMatchObject({ status: 409, body: { error: expect.stringContaining('mac has no run configuration cargo test'), missing: ['cargo test'] } })
    expect(box.s.tasks[0].placement?.runtimeId).toBe('rt_box')
    expect((await moveTask(ports, { ...args, validate: 'none' })).status).toBe(200)
    expect(box.s.tasks[0].placement).not.toHaveProperty('checkIds')
  })

  it('brings a task to this computer, its checks found by name here too', async () => {
    const { box, ports } = io(placed())
    expect(await moveTask(ports, { ...args, on: 'here', account: 'nobody' })).toMatchObject({ status: 404 })
    expect(await moveTask(ports, { ...args, on: 'here', account: 'acc1', validate: 'nope' })).toMatchObject({ status: 404 })
    expect(await moveTask(ports, { ...args, on: 'here', account: 'acc1' })).toMatchObject({ status: 200, body: { computer: 'this computer' } })
    expect(box.asked).toEqual([])
    expect(box.s.tasks[0]).toMatchObject({ accountIds: ['acc1'], validateConfigIds: ['here1'] })
  })

  it('takes a task from here with its checks by name', async () => {
    const { box, ports } = io(state({ tasks: [task({ placement: undefined, accountIds: ['acc1'], validateConfigIds: ['here1'], status: 'ready' })], dispatches: [] }))
    expect((await moveTask(ports, args)).status).toBe(200)
    expect(box.s.tasks[0].placement?.checkIds).toEqual(['m1'])
  })

  it('asks no computer when it is refused anyway, and none that is not ready gets the task', async () => {
    const answering = io(state({ dispatches: [dispatch({ remote: { ...lost, lostAt: undefined } })] }))
    expect(await moveTask(answering.ports, args)).toMatchObject({ status: 409, body: { error: expect.stringContaining('stop attempt dsp_1 first') } })
    expect(answering.box.asked).toEqual([])
    expect(await moveTask(io(placed(), { mac: { ...MAC, state: 'offline' } }).ports, args)).toMatchObject({ status: 409, body: { error: 'mac does not answer now', state: 'offline' } })
    expect(await moveTask(io(placed(), { mac: null }).ports, args)).toMatchObject({ status: 409 })
    for (const [k, v] of [['task', 'tsk_9'], ['on', 'pc']]) expect(await moveTask(io(placed()).ports, { ...args, [k]: v })).toMatchObject({ status: 404 })
    for (const k of ['task', 'on', 'account']) expect(await moveTask(io(placed()).ports, { ...args, [k]: undefined })).toMatchObject({ status: 400 })
  })

  it('is refused when the lost computer came back while the other was asked', async () => {
    const it = io(placed(), { asked: () => (it.box.s = { ...it.box.s, dispatches: [dispatch({ remote: { ...lost, lostAt: undefined } })] }) })
    expect(await moveTask(it.ports, args)).toMatchObject({ status: 409 })
    expect(it.box.s.tasks[0].placement?.runtimeId).toBe('rt_box')
  })
})
