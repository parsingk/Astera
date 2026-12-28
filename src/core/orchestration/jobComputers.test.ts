// Which computers a Job's Tasks run on, and a Task placed on one of them (several-remotes design §15, §16), through the commands.
import { beforeEach, describe, expect, it } from 'vitest'
import { handleCommand, type OrchServerDeps } from './command'
import type { Computer } from './computers'
import { emptyState, type OrchState } from './state'
import type { Job, Task } from './types'

const BOX = 'rt_box'
const MAC = 'rt_mac'
const offered = (runtimeId: string, name: string, more: Partial<Computer> = {}): Computer => ({
  runtimeId,
  name,
  os: 'linux',
  state: 'ready',
  project: { id: `prj_${name}`, name: 'app', path: '~/app' },
  accounts: [{ id: `acc_${name}`, label: `Work ${name}`, provider: 'claude', signedIn: true }],
  checks: [{ id: `chk_${name}`, name: 'test', type: 'npm' }],
  ...more
})

let state: OrchState
let there: Computer[]
let asked: string[]
let kept: boolean
let deps: OrchServerDeps
const PERSON = { sessionId: '' }
const AGENT = { sessionId: 'coord', role: 'cli' as const }
beforeEach(() => {
  state = emptyState()
  there = [offered(BOX, 'build-box'), offered(MAC, 'mac-mini', { os: 'darwin' })]
  asked = []
  kept = false
  deps = {
    getState: () => state,
    setState: async (n: OrchState) => void (state = n),
    now: () => '2026-12-28T00:00:00.000Z',
    listAccounts: async () => [{ id: 'acc1', label: 'one', provider: 'claude' }],
    listRunConfigs: async () => [{ id: 'chk_here', name: 'test', type: 'npm' }],
    computers: {
      paired: async () => there.map(({ runtimeId, name }) => ({ runtimeId, name })),
      read: async (root: string, runtimeId: string, projectId?: string) => {
        asked.push(`${root} ${runtimeId} ${projectId ?? ''}`)
        return there.find((c) => c.runtimeId === runtimeId) ?? null
      },
      keptByApp: () => kept
    }
  } as unknown as OrchServerDeps
})
const as = (caller: { sessionId: string; role?: 'cli' }, cmd: string, args: Record<string, unknown> = {}) => handleCommand(deps, caller, cmd, args)
const person = (cmd: string, args: Record<string, unknown> = {}) => as(PERSON, cmd, args)
const errorOf = (r: { body: unknown }): string => (r.body as { error: string }).error
const job = (): Job => state.jobs[0]
const made = async (computers?: string): Promise<string> => {
  const r = await person('jobs-create', { objective: 'o', cwd: 'C:/app', ...(computers !== undefined ? { computers } : {}) })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return (r.body as { id: string }).id
}
const taskOf = (r: { body: unknown }): Task => state.tasks.find((t) => t.id === (r.body as { id: string }).id)!

describe('the computers of a Job', () => {
  it('are chosen by a person when it is made, each with the clone it has', async () => {
    await made(`here, build-box,${MAC},build-box`)
    expect(job().computers).toEqual({ here: true, remotes: [{ runtimeId: BOX, projectId: 'prj_build-box' }, { runtimeId: MAC, projectId: 'prj_mac-mini' }] })
    expect(asked).toEqual([`C:/app ${BOX} `, `C:/app ${MAC} `])
  })

  it('are left out of a Job for this computer alone', async () => {
    await made('here')
    expect(job()).not.toHaveProperty('computers')
    state = emptyState()
    await made()
    expect(job()).not.toHaveProperty('computers')
    expect(asked).toEqual([])
  })

  it('are not an agent’s to choose', async () => {
    const r = await as(AGENT, 'run-create', { objective: 'o', cwd: 'C:/app', computers: 'here,build-box' })
    expect(r.status).toBe(403)
    expect(errorOf(r)).toContain('a person')
    const id = await made('here,build-box')
    expect((await as(AGENT, 'jobs-computers', { job: id, set: 'here' })).status).toBe(403)
    expect((await as(AGENT, 'jobs-computers', { job: id })).status).toBe(200)
    // Nor through a pairing with this computer, where the names would be another's
    const paired = await handleCommand(deps, { sessionId: '', role: 'controller', principal: { kind: 'person', clientId: 'cl_1', name: 'laptop' } } as never, 'jobs-create', { objective: 'o', cwd: 'C:/app', computers: 'here,build-box' })
    expect(paired.status).toBe(409)
  })

  it.each<[string, () => void, number, string]>([
    ['nowhere', () => {}, 404, 'no paired computer is called nowhere'],
    ['', () => {}, 400, '--computers'],
    ['here,,build-box', () => {}, 400, '--computers'],
    ['build-box', () => void (there[1].name = 'build-box'), 409, `${BOX}, ${MAC}`],
    ['build-box', () => void (there[0].state = 'no-repo'), 409, 'no project of the same repository'],
    ['build-box', () => void (there[0].state = 'offline'), 409, 'does not answer'],
    ['build-box', () => void (kept = true), 409, 'update']
  ])('are refused with why: %s', async (computers, change, status, says) => {
    change()
    const r = await person('jobs-create', { objective: 'o', cwd: 'C:/app', computers })
    expect(r.status).toBe(status)
    expect(errorOf(r)).toContain(says)
    expect(state.jobs).toEqual([])
  })

  it('are refused for a folder with no commit, and by a process that is not the Host', async () => {
    deps.computers!.read = async () => Promise.reject(new Error('fatal: bad revision HEAD'))
    expect(await person('jobs-create', { objective: 'o', cwd: 'C:/app', computers: 'build-box' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('commit') } })
    delete deps.computers
    expect((await person('jobs-create', { objective: 'o', cwd: 'C:/app', computers: 'build-box' })).status).toBe(409)
  })

  it('are listed with what each offers, and those of the Job marked', async () => {
    const id = await made('here,build-box')
    asked = []
    expect(await person('jobs-computers', { job: id })).toMatchObject({ status: 200, body: { here: true, remotes: [{ runtimeId: BOX, name: 'build-box', state: 'ready', accounts: [{ id: 'acc_build-box' }], checks: [{ id: 'chk_build-box' }] }] } })
    // The clone the Job has chosen is the one it is asked about
    expect(asked).toEqual([`C:/app ${BOX} prj_build-box`])
    const all = (await person('computers-list', { job: id })).body as { here: boolean; remotes: (Computer & { chosen?: true })[] }
    expect(all.remotes.map((c) => [c.name, c.chosen])).toEqual([['build-box', true], ['mac-mini', undefined]])
    expect((await person('computers-list', { cwd: 'C:/app' })).body).toMatchObject({ here: true, remotes: [{ name: 'build-box' }, { name: 'mac-mini' }] })
    // A window shows the rows at once and asks for each by itself
    asked = []
    expect((await person('computers-list', { cwd: 'C:/app', names: true })).body).toEqual({ here: true, remotes: [{ runtimeId: BOX, name: 'build-box' }, { runtimeId: MAC, name: 'mac-mini' }] })
    expect(asked).toEqual([])
    expect((await person('computers-list', { cwd: 'C:/app', computer: MAC })).body).toMatchObject({ remotes: [{ name: 'mac-mini', os: 'darwin' }] })
    expect((await person('computers-list', { cwd: 'C:/app', computer: 'nowhere' })).status).toBe(404)
    expect((await person('computers-list')).status).toBe(400)
  })

  it('are changed later, one in use staying, one that is away as it was', async () => {
    const id = await made('here,build-box')
    await person('tasks-add', { job: id, spec: 'a', on: 'build-box', account: 'acc_build-box', title: 'Mend it' })
    const r = await person('jobs-computers', { job: id, set: 'here,mac-mini' })
    expect(r).toMatchObject({ status: 409, body: { tasks: [state.tasks[0].id] } })
    expect(errorOf(r)).toContain('Mend it')
    there[0].state = 'offline'
    expect((await person('jobs-computers', { job: id, set: 'build-box,mac-mini' })).status).toBe(200)
    expect(job().computers).toEqual({ here: false, remotes: [{ runtimeId: BOX, projectId: 'prj_build-box' }, { runtimeId: MAC, projectId: 'prj_mac-mini' }] })
    state = { ...state, tasks: [] }
    expect((await person('jobs-computers', { job: id, set: 'here' })).body).toEqual({ here: true, remotes: [] })
    expect(job()).not.toHaveProperty('computers')
    // This one is in use by every Task that is on no other
    await person('tasks-add', { job: id, spec: 'b', account: 'acc1' })
    expect((await person('jobs-computers', { job: id, set: 'build-box' })).status).toBe(409)
    expect((await person('jobs-computers', { job: 'job_no' })).status).toBe(404)
  })

  it('hold nothing back for a Task that is over', async () => {
    const id = await made('here,build-box')
    await person('tasks-add', { job: id, spec: 'a', on: 'build-box', account: 'acc_build-box' })
    await person('jobs-run', { id })
    state = { ...state, tasks: state.tasks.map((t) => ({ ...t, status: 'completed' as const })) }
    // The plan is copied into every later run
    expect((await person('jobs-computers', { job: id, set: 'here' })).status).toBe(409)
    state = { ...state, tasks: state.tasks.filter((t) => t.runId !== undefined) }
    expect((await person('jobs-computers', { job: id, set: 'here' })).status).toBe(200)
  })

  it('start nothing while an app that is older than this places the tasks', async () => {
    const id = await made('here,build-box')
    await person('tasks-add', { job: id, spec: 'a', account: 'acc1' })
    kept = true
    expect(await person('jobs-run', { id })).toMatchObject({ status: 409, body: { error: expect.stringContaining('update') } })
    expect(state.runs).toEqual([])
    kept = false
    expect((await person('jobs-run', { id })).status).toBe(200)
  })
})

describe('the coordinator of such a Job', () => {
  it('is told in its brief which computers there are, one that cannot be read as one that does not answer', async () => {
    const briefs: string[] = []
    Object.assign(deps, { startCoordinator: async (a: { brief: string }) => (briefs.push(a.brief), { sessionId: 'coord' }) })
    const id = ((await person('jobs-create', { objective: 'o', cwd: 'C:/app', computers: 'here,build-box,mac-mini', coordinatorAccount: 'acc1' })).body as { id: string }).id
    const { read } = deps.computers!
    deps.computers!.read = async (root, runtimeId, projectId) => (runtimeId === MAC ? Promise.reject(new Error('gone')) : read(root, runtimeId, projectId))
    expect((await person('jobs-run', { id })).status).toBe(200)
    expect(briefs[0]).toContain('- build-box (linux): accounts acc_build-box (Work build-box, claude)')
    expect(briefs[0]).toContain('- mac-mini: does not answer now')
    const plain = ((await person('jobs-create', { objective: 'o', cwd: 'C:/app', coordinatorAccount: 'acc1' })).body as { id: string }).id
    await person('jobs-run', { id: plain })
    expect(briefs[1]).not.toContain('COMPUTERS')
  })
})

describe('a Task placed on a computer of its Job', () => {
  it('has that computer’s accounts and checks, and the names they have there', async () => {
    const id = await made('here,build-box')
    const r = await person('tasks-add', { job: id, spec: 'a', on: 'build-box', account: 'acc_build-box', validate: 'test', review: true })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(taskOf(r)).toMatchObject({
      placement: { runtimeId: BOX, provider: 'claude', accountIds: ['acc_build-box'], checkIds: ['chk_build-box'], review: true, names: { 'acc_build-box': 'Work build-box' }, by: 'person' }
    })
    for (const k of ['accountIds', 'validateConfigIds', 'reviewRequested']) expect(taskOf(r)).not.toHaveProperty(k)
  })

  it('is on this one unless it says otherwise, and has to say so when this one was left out', async () => {
    const both = await made('here,build-box')
    for (const more of [{}, { on: 'here' }]) {
      const r = await person('tasks-add', { job: both, spec: 'a', account: 'acc1', validate: 'chk_here', ...more })
      expect(taskOf(r)).toMatchObject({ accountIds: ['acc1'], validateConfigIds: ['chk_here'] })
      expect(taskOf(r)).not.toHaveProperty('placement')
    }
    state = emptyState()
    const away = await made('build-box')
    const r = await person('tasks-add', { job: away, spec: 'a', account: 'acc1' })
    expect(r.status).toBe(400)
    expect(errorOf(r)).toContain('--on is required')
    expect(errorOf(r)).toContain('build-box')
    expect((await person('tasks-add', { job: away, spec: 'a', account: 'acc1', on: 'here' })).status).toBe(409)
  })

  it.each<[string, Record<string, unknown>, number, string]>([
    ['another computer', { on: 'mac-mini', account: 'acc_mac-mini' }, 409, 'here, build-box'],
    ['no computer', { on: 'nowhere', account: 'acc1' }, 404, 'no paired computer'],
    ['no value', { on: true, account: 'acc1' }, 400, '--on'],
    ['no account', { on: 'build-box' }, 400, '--account is required'],
    ['an account of this one', { on: 'build-box', account: 'acc1' }, 404, 'acc_build-box'],
    ['a check of this one', { on: 'build-box', account: 'acc_build-box', validate: 'chk_here' }, 409, 'chk_build-box (test)'],
    ['an external agent', { on: 'build-box', externalAgent: 'ext_0a1b2c3d' }, 400, '--external-agent'],
    ['a profile', { on: 'build-box', account: 'acc_build-box', agentProfileId: 'p' }, 400, '--agent-profile'],
    ['a model profile', { on: 'build-box', account: 'acc_build-box', modelProfile: 'p' }, 400, '--model-profile'],
    ['a reviewer', { on: 'build-box', account: 'acc_build-box', reviewer: 'acc1' }, 400, '--reviewer'],
    ['another model', { on: 'build-box', account: 'acc_build-box', requireDifferentModel: true }, 400, '--require-different-model']
  ])('is refused for %s', async (_what, args, status, says) => {
    const id = await made('here,build-box')
    const r = await person('tasks-add', { job: id, spec: 'a', ...args })
    expect(r.status, JSON.stringify(r.body)).toBe(status)
    expect(errorOf(r)).toContain(says)
    expect(state.tasks).toEqual([])
  })

  it('is refused in a Job that no person gave other computers, and in one that runs in a sandbox', async () => {
    const id = await made()
    const r = await person('tasks-add', { job: id, spec: 'a', on: 'build-box', account: 'acc_build-box' })
    expect(r.status).toBe(409)
    expect(errorOf(r)).toContain('astera jobs computers')
    await person('jobs-computers', { job: id, set: 'here,build-box' })
    state = { ...state, jobs: state.jobs.map((j) => ({ ...j, sandboxed: true })) }
    expect(await person('tasks-add', { job: id, spec: 'a', on: 'build-box', account: 'acc_build-box' })).toMatchObject({ status: 409, body: { error: expect.stringContaining('sandbox') } })
  })

  it('is placed by the coordinator of its Run, and by no other agent', async () => {
    const id = await made('here,build-box')
    await person('tasks-add', { job: id, spec: 'a', account: 'acc1' })
    const run = ((await person('jobs-run', { id })).body as { id: string }).id
    const place = { run, spec: 'b', on: 'build-box', account: 'acc_build-box' }
    expect((await as(AGENT, 'task-create', place)).status).toBe(403)
    state = { ...state, runs: state.runs.map((r) => ({ ...r, coordinatorSessionId: 'coord' })) }
    const r = await as(AGENT, 'task-create', place)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(taskOf(r).placement).toMatchObject({ runtimeId: BOX, by: 'agent' })
  })

  it('is refused when the computer was taken off the Job while it was asked', async () => {
    const id = await made('here,build-box')
    const { read } = deps.computers!
    deps.computers!.read = async (...a) => {
      state = { ...state, jobs: state.jobs.map(({ computers: _gone, ...j }) => j) }
      return read(...a)
    }
    expect((await person('tasks-add', { job: id, spec: 'a', on: 'build-box', account: 'acc_build-box' })).status).toBe(409)
    expect(state.tasks).toEqual([])
  })

  it('is none that Astera hands to an agent of this one, when this one was left out', async () => {
    const id = await made('build-box')
    await person('tasks-add', { job: id, spec: 'a', on: 'build-box', account: 'acc_build-box' })
    const run = ((await person('jobs-run', { id })).body as { id: string }).id
    const r = await person('tasks-delegate', { run, objective: 'x', agent: 'acc1' })
    expect(r.status).toBe(409)
    expect(errorOf(r)).toContain('build-box')
  })
})
