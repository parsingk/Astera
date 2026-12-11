// Release step 2, Task 5: the session that drives a Run whose Job has an Antigravity or OpenCode coordinator starts
// Claude/Codex work only on the Job's worker account. A person, another session and a Claude/Codex coordinator are as before.
import { describe, it, expect } from 'vitest'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'
import { createHostAgents } from '../../host/agents'
import type { Job } from './types'

const NOW = '2026-12-11T00:00:00.000Z'
const COORD = 'agt_c0'
const EXT = { id: 'ext_0a1b2c3d', name: 'My agent', command: '/opt/x', args: ['--acp'] }
const person = { sessionId: '', role: 'cli' as const }
const agent = { sessionId: COORD, role: 'cli' as const }

const stateWith = (job: Partial<Job>): OrchState => ({
  ...emptyState(),
  jobs: [{ id: 'jD', objective: 'o', cwd: 'D:/p', createdAt: NOW, ...job }],
  runs: [{ id: 'rD', jobId: 'jD', ordinal: 1, createdAt: NOW, coordinatorSessionId: COORD }]
})

const setup = (job: Partial<Job> = { coordinatorAgentId: 'ext_agy', workerAccountId: 'acc_c' }) => {
  const box = { state: stateWith(job) }
  const deps = {
    getState: () => box.state,
    setState: async (next: OrchState) => {
      box.state = next
    },
    startWorker: async () => ({ sessionId: 's', cwd: 'D:/p', specPath: 'S' }),
    releaseWorker: async () => {},
    listAccounts: () => [
      { id: 'acc_c', label: 'C', provider: 'claude' as const },
      { id: 'acc_x', label: 'X', provider: 'codex' as const },
      { id: 'acc_y', label: 'Y', provider: 'claude' as const }
    ],
    readWorker: async () => '',
    now: () => NOW,
    agents: createHostAgents({
      registrations: async () => [EXT],
      platform: 'win32',
      env: () => ({}),
      spawn: () => {
        throw new Error('nothing may be started')
      },
      clientVersion: 'test'
    })
  } as unknown as OrchServerDeps
  const as = (caller: { sessionId: string; role?: 'cli' }, cmd: string, args: Record<string, unknown>) => handleCommand(deps, caller, cmd, args)
  return { deps, as }
}
const said = (r: { status: number; body: unknown }) => [r.status, (r.body as { error?: string }).error]
const WORKER_ONLY =
  "this Run's coordinator may start Claude or Codex work only on its worker account acc_c; hand other work to a registered agent with tasks delegate"
const NO_WORKER = "this Run's coordinator has no worker account: hand the Task to a registered agent with tasks delegate"
const tasksOf = (deps: OrchServerDeps) => deps.getState().tasks

describe('an agent coordinator starts Claude/Codex work only on its worker account', () => {
  it('task-create on the worker account is allowed', async () => {
    const { as, deps } = setup()
    const r = await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_c' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(tasksOf(deps)[0].accountIds).toEqual(['acc_c'])
  })

  it('task-create with no account uses the worker account', async () => {
    const { as, deps } = setup()
    const r = await as(agent, 'task-create', { run: 'rD', spec: 's' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(tasksOf(deps)[0].accountIds).toEqual(['acc_c'])
  })

  it('task-create on another account is refused', async () => {
    const { as, deps } = setup()
    expect(said(await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect(tasksOf(deps)).toHaveLength(0)
  })

  it('task-create with --accounts naming another account is refused', async () => {
    const { as, deps } = setup()
    expect(said(await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_c,acc_y' }))).toEqual([409, WORKER_ONLY])
    expect(tasksOf(deps)).toHaveLength(0)
  })

  it('task-create with --profile is refused', async () => {
    const { as, deps } = setup()
    expect(said(await as(agent, 'task-create', { run: 'rD', spec: 's', agentProfileId: 'prof_1' }))).toEqual([409, WORKER_ONLY])
    expect(tasksOf(deps)).toHaveLength(0)
  })

  it('tasks-delegate to a registered agent is allowed; to another account is refused', async () => {
    const { as, deps } = setup()
    const ok = await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o', agent: EXT.id })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    expect(said(await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o2', agent: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect((await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o3', agent: 'acc_c' })).status).toBe(201)
    expect(tasksOf(deps)).toHaveLength(2)
  })

  it("worker-start on the worker account or on the Task's own account is allowed; on another is refused", async () => {
    const { as, deps } = setup()
    const mine = (await as(person, 'task-create', { run: 'rD', spec: 'a', account: 'acc_x' })).body as { id: string }
    const other = (await as(person, 'task-create', { run: 'rD', spec: 'b', account: 'acc_c' })).body as { id: string }
    const start = (taskId: string, account: string) => as(agent, 'worker-start', { taskId, agent: 'claude', account, worktree: 'current' })
    expect(said(await start(other.id, 'acc_x'))).toEqual([409, WORKER_ONLY])
    expect((await start(other.id, 'acc_c')).status).toBe(200)
    // The Task's own account, which the person set
    expect((await start(mine.id, 'acc_x')).status).toBe(200)
    expect(tasksOf(deps)).toHaveLength(2)
  })

  it("a person's task-create on another account is not refused by this rule", async () => {
    const { as } = setup()
    expect((await as(person, 'task-create', { run: 'rD', spec: 's', account: 'acc_x' })).status).toBe(200)
    expect((await as({ sessionId: 'sess_other', role: 'cli' }, 'task-create', { run: 'rD', spec: 's2', account: 'acc_x' })).status).toBe(200)
  })

  it('with no worker account, task-create with no account is refused with the delegate text', async () => {
    const { as, deps } = setup({ coordinatorAgentId: 'ext_agy' })
    expect(said(await as(agent, 'task-create', { run: 'rD', spec: 's' }))).toEqual([409, NO_WORKER])
    expect(said(await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_c' }))).toEqual([409, NO_WORKER])
    expect((await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o', agent: EXT.id })).status).toBe(201)
    expect(tasksOf(deps)).toHaveLength(1)
  })

  it("a Claude coordinator's task-create on any account behaves as before", async () => {
    const { as } = setup({ coordinatorAccountId: 'acc_c' })
    expect((await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_x' })).status).toBe(200)
    expect(said(await as(agent, 'task-create', { run: 'rD', spec: 's2' }))).toEqual([400, '--account is required'])
  })
})
