// Release step 2, Task 5: the session that drives a Run whose Job has an Antigravity or OpenCode coordinator starts
// Claude/Codex work only on the Job's worker account. A person, another session and a Claude/Codex coordinator are as before.
import { describe, it, expect } from 'vitest'
import { handleCommand, type OrchServerDeps } from './command'
import { emptyState, type OrchState } from './state'
import { createHostAgents } from '../../host/agents'
import type { Job } from './types'
import { outcomeOf } from './running'
import type { LaunchGate } from '../agents/launchGate'

/** The launch gate these tests start through: each registration confirmed, nothing to add to its environment. */
const OPEN_GATE: LaunchGate = { check: async () => ({ ok: true, env: {}, secretNames: [] }) }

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
    readWorker: async () => '',
    createSession: async () => ({ id: 'sess_new', kind: 'terminal', title: 't', accountId: 'acc_c', cwd: 'D:/p', alive: true, state: 'unknown' }),
    startReview: async () => undefined,
    listAccounts: (provider?: string, o?: { withDefault?: boolean }) =>
      [
        { id: 'acc_c', label: 'C', provider: 'claude' as const, default: o?.withDefault ? true : undefined },
        { id: 'acc_x', label: 'X', provider: 'codex' as const, default: o?.withDefault ? true : undefined },
        { id: 'acc_y', label: 'Y', provider: 'claude' as const }
      ].filter((a) => provider === undefined || a.provider === provider),
    now: () => NOW,
    agents: createHostAgents({
      checks: { read: async () => ({}), record: async () => {}, clear: async () => {} }, search: async () => null, stored: async () => ({}),
      registrations: async () => [EXT],
      platform: 'win32',
      env: () => ({}),
      spawn: () => {
        throw new Error('nothing may be started')
      },
      clientVersion: 'test',
      launch: OPEN_GATE,
      trusted: async (all) => new Set(all.map((r) => r.id))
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

describe('the same rule on the other commands an agent coordinator has', () => {
  const noRule = (r: { body: unknown }) => expect(JSON.stringify(r.body)).not.toContain('worker account')
  it('a reviewer account on task-create: only the worker account; an ext_ reviewer and a person are not refused by it', async () => {
    const { as, deps } = setup()
    expect(said(await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_c', reviewer: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect(tasksOf(deps)).toHaveLength(0)
    noRule(await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_c', reviewer: 'acc_c' }))
    noRule(await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_c', reviewer: EXT.id }))
    noRule(await as(person, 'task-create', { run: 'rD', spec: 's', account: 'acc_c', reviewer: 'acc_x' }))
  })

  it('a reviewer account on tasks-delegate: only the worker account; ext_ passes', async () => {
    const { as } = setup()
    expect(said(await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o', agent: EXT.id, reviewer: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    noRule(await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o', agent: EXT.id, reviewer: EXT.id }))
    noRule(await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o', agent: EXT.id, reviewer: 'acc_c' }))
    noRule(await as(person, 'tasks-delegate', { run: 'rD', objective: 'o', agent: EXT.id, reviewer: 'acc_x' }))
  })

  it('tasks-review naming an account reviewer: only the worker account', async () => {
    const { as } = setup()
    const t = (await as(person, 'task-create', { run: 'rD', spec: 'a', account: 'acc_x' })).body as { id: string }
    expect(said(await as(agent, 'tasks-review', { task: t.id, reviewer: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    noRule(await as(agent, 'tasks-review', { task: t.id, reviewer: EXT.id }))
    noRule(await as(agent, 'tasks-review', { task: t.id, reviewer: 'acc_c' }))
    noRule(await as(person, 'tasks-review', { task: t.id, reviewer: 'acc_x' }))
  })

  it('sessions-create --account: only the worker account', async () => {
    const { as } = setup()
    const args = { cwd: 'D:/p' }
    expect(said(await as(agent, 'sessions-create', { ...args, account: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    noRule(await as(agent, 'sessions-create', { ...args, account: 'acc_c' }))
    noRule(await as(person, 'sessions-create', { ...args, account: 'acc_x' }))
    expect(said(await setup({ coordinatorAgentId: 'ext_agy' }).as(agent, 'sessions-create', { ...args, account: 'acc_c' }))).toEqual([409, NO_WORKER])
  })

  it('run-create from it: --coordinator-account and --coordinator-provider only the worker account; an agent Job or none passes', async () => {
    const { as } = setup()
    const base = { objective: 'o', cwd: 'D:/p' }
    expect(said(await as(agent, 'run-create', { ...base, coordinatorAccount: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect(said(await as(agent, 'run-create', { ...base, coordinatorProvider: 'codex' }))).toEqual([409, WORKER_ONLY])
    expect((await as(agent, 'run-create', { ...base, coordinatorAccount: 'acc_c' })).status).toBe(200)
    expect((await as(agent, 'run-create', { ...base, coordinatorProvider: 'claude' })).status).toBe(200)
    expect((await as(agent, 'jobs-create', { ...base })).status).toBe(200)
    expect((await as(person, 'run-create', { ...base, coordinatorAccount: 'acc_x' })).status).toBe(200)
    expect(said(await setup({ coordinatorAgentId: 'ext_agy' }).as(agent, 'run-create', { ...base, coordinatorAccount: 'acc_c' }))).toEqual([409, NO_WORKER])
  })
})

describe('the guard holds after the Run completed (step 2 app check F1)', () => {
  const completed = () => {
    const made = setup()
    const s = made.deps.getState()
    ;(made.deps as unknown as { getState: () => OrchState }).getState = () => ({
      ...s,
      tasks: [
        {
          id: 't_done',
          runId: 'rD',
          title: 'done',
          spec: 's',
          deps: [],
          status: 'completed',
          accountIds: ['acc_c'],
          createdAt: NOW,
          updatedAt: NOW
        }
      ] as unknown as OrchState['tasks']
    })
    const box = { state: made.deps.getState() }
    ;(made.deps as unknown as { getState: () => OrchState }).getState = () => box.state
    ;(made.deps as unknown as { setState: (n: OrchState) => Promise<void> }).setState = async (n) => {
      box.state = n
    }
    return { ...made, box }
  }
  const newTasks = (box: { state: OrchState }) => box.state.tasks.filter((t) => t.id !== 't_done')

  it('task-create on another account is refused and the Run stays completed', async () => {
    const { as, box } = completed()
    expect(said(await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect(newTasks(box)).toHaveLength(0)
    expect(outcomeOf(box.state, 'rD')).toBe('completed')
  })

  it('task-create on the worker account is allowed', async () => {
    const { as, box } = completed()
    const r = await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_c' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(newTasks(box)[0].accountIds).toEqual(['acc_c'])
  })

  it('tasks-delegate with another account and sessions-create with another account are refused', async () => {
    const { as, box } = completed()
    expect(said(await as(agent, 'tasks-delegate', { run: 'rD', objective: 'o', agent: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect(said(await as(agent, 'sessions-create', { cwd: 'D:/p', account: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect(newTasks(box)).toHaveLength(0)
  })

  it('a person on the completed Run is not refused', async () => {
    const { as, box } = completed()
    const r = await as(person, 'task-create', { run: 'rD', spec: 's', account: 'acc_x' })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(newTasks(box)).toHaveLength(1)
  })

  it('a Run whose slot was emptied: the old caller is answered as any other session is, by no worker-account rule', async () => {
    const { as, box } = completed()
    box.state = { ...box.state, runs: box.state.runs.map((r) => ({ ...r, coordinatorSessionId: undefined })) }
    const old = await as(agent, 'task-create', { run: 'rD', spec: 's', account: 'acc_x' })
    expect(said(old)[1]).not.toBe(WORKER_ONLY)
    const other = await as({ sessionId: 'agt_other', role: 'cli' }, 'task-create', { run: 'rD', spec: 's2', account: 'acc_x' })
    expect(said(old)).toEqual(said(other))
  })
})

// Final review I1: the rule is the caller's, whatever Run or Job a command names
describe('an agent coordinator is held to its worker account whatever it names', () => {
  const withPerson = async () => {
    const made = setup()
    const s = made.deps.getState()
    await made.deps.setState({
      ...s,
      jobs: [...s.jobs, { id: 'jP', objective: 'person job', cwd: 'D:/p', createdAt: NOW }],
      runs: [...s.runs, { id: 'rP', jobId: 'jP', ordinal: 1, createdAt: NOW }]
    })
    return made
  }
  const start = (as: ReturnType<typeof setup>['as'], taskId: string, account: string) =>
    as(agent, 'worker-start', { taskId, agent: 'codex', account, worktree: 'current' })

  it("a Run it does not coordinate: task-create on another account is refused, the worker account allowed, and worker-start follows", async () => {
    const { as, deps } = await withPerson()
    expect(said(await as(agent, 'task-create', { run: 'rP', spec: 's', account: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect(tasksOf(deps)).toHaveLength(0)
    const ok = await as(agent, 'task-create', { run: 'rP', spec: 's', account: 'acc_c' })
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    expect(tasksOf(deps)[0].accountIds).toEqual(['acc_c'])
    // A Task a person put on acc_x in that other Run is not the caller's own Task to start there
    const theirs = (await as(person, 'task-create', { run: 'rP', spec: 'p', account: 'acc_x' })).body as { id: string }
    expect(said(await start(as, theirs.id, 'acc_x'))).toEqual([409, WORKER_ONLY])
    expect((await start(as, tasksOf(deps)[0].id, 'acc_c')).status).toBe(200)
  })

  it('a nested Run it made itself: task-create and worker-start on another account are refused', async () => {
    const { as, deps } = setup()
    const made = await as(agent, 'run-create', { objective: 'nested', cwd: 'D:/p' })
    expect(made.status, JSON.stringify(made.body)).toBe(200)
    const nested = deps.getState().runs.find((r) => r.id !== 'rD')!
    expect(said(await as(agent, 'task-create', { run: nested.id, spec: 's', account: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect(tasksOf(deps)).toHaveLength(0)
    const planted = (await as(person, 'task-create', { run: nested.id, spec: 'p', account: 'acc_x' })).body as { id: string }
    expect(said(await start(as, planted.id, 'acc_x'))).toEqual([409, WORKER_ONLY])
    const ok = await as(agent, 'task-create', { run: nested.id, spec: 's' })
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    expect(tasksOf(deps).find((t) => t.title !== undefined && t.accountIds?.[0] === 'acc_c')).toBeDefined()
  })

  it("a planned Task through the Job id: another account refused, none given uses the worker account", async () => {
    const { as, deps } = await withPerson()
    for (const job of ['jD', 'jP']) {
      expect(said(await as(agent, 'task-create', { run: job, spec: 's', account: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    }
    expect(tasksOf(deps)).toHaveLength(0)
    const ok = await as(agent, 'task-create', { run: 'jP', spec: 's' })
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    expect(tasksOf(deps)[0].accountIds).toEqual(['acc_c'])
  })

  it('run-create with an agent profile is refused; a default task-create then never uses a profile', async () => {
    const { as, deps } = setup()
    expect(said(await as(agent, 'run-create', { objective: 'o', cwd: 'D:/p', agentProfileId: 'P' }))).toEqual([409, WORKER_ONLY])
    expect(said(await as(agent, 'jobs-create', { objective: 'o', cwd: 'D:/p', agentProfile: 'P' }))).toEqual([409, WORKER_ONLY])
    expect(deps.getState().jobs).toHaveLength(1)
    expect(said(await as(agent, 'task-create', { run: 'rD', spec: 's', agentProfileId: 'P' }))).toEqual([409, WORKER_ONLY])
  })

  it('run-create with --coordinator-agent: only its own worker account', async () => {
    const { as, deps } = setup()
    const base = { objective: 'o', cwd: 'D:/p', coordinatorAgent: EXT.id }
    expect(said(await as(agent, 'run-create', { ...base, workerAccount: 'acc_x' }))).toEqual([409, WORKER_ONLY])
    expect(deps.getState().jobs).toHaveLength(1)
    // The worker account check comes first; then this Host cannot start a coordinator, which is the refusal pinned below
    const r = await as(agent, 'run-create', { ...base, workerAccount: 'acc_c' })
    expect(said(r)).toEqual([409, "an Antigravity, Copilot or OpenCode coordinator is started by the Astera Host"])
  })

  it('a person and a Claude coordinator are unaffected on the same paths', async () => {
    const { as, deps } = await withPerson()
    expect((await as(person, 'task-create', { run: 'rP', spec: 's', account: 'acc_x' })).status).toBe(200)
    expect((await as(person, 'task-create', { run: 'jP', spec: 's', account: 'acc_x' })).status).toBe(200)
    expect((await as(person, 'run-create', { objective: 'o', cwd: 'D:/p', coordinatorAccount: 'acc_x' })).status).toBe(200)
    expect(tasksOf(deps)).toHaveLength(2)
    const claude = setup({ coordinatorAccountId: 'acc_c' })
    expect((await claude.as(agent, 'task-create', { run: 'jD', spec: 's', account: 'acc_x' })).status).toBe(200)
    expect((await claude.as(agent, 'run-create', { objective: 'o', cwd: 'D:/p' })).status).toBe(200)
    expect((await claude.as(agent, 'task-create', { run: 'rD', spec: 's2', account: 'acc_x' })).status).toBe(200)
  })
})

// Step 3 task 1: what step 2's final review left
describe('roll accounts, refused worker-starts and Claude coordinators', () => {
  const noRule = (r: { body: unknown }) => expect(JSON.stringify(r.body)).not.toContain('worker account')
  const args = { cwd: 'D:/p' }
  const counted = () => {
    const made = setup()
    let created = 0
    const create = (made.deps as unknown as { createSession: (...a: unknown[]) => Promise<unknown> }).createSession
    ;(made.deps as unknown as { createSession: (...a: unknown[]) => Promise<unknown> }).createSession = async (...a) => {
      created++
      return create(...a)
    }
    return { ...made, created: () => created }
  }

  it('sessions-create: --roll-accounts beyond the worker account is refused', async () => {
    const { as, created } = counted()
    expect(said(await as(agent, 'sessions-create', { ...args, account: 'acc_c', rollAccounts: 'acc_y' }))).toEqual([409, WORKER_ONLY])
    expect(created()).toBe(0)
  })

  it('sessions-create: --roll-accounts of the worker account alone is not refused by the rule', async () => {
    const { as } = setup()
    noRule(await as(agent, 'sessions-create', { ...args, account: 'acc_c', rollAccounts: 'acc_c' }))
    // a duplicate is refused as a list error before the worker-account rule is reached
    const dup = await as(agent, 'sessions-create', { ...args, account: 'acc_c', rollAccounts: 'acc_c,acc_c' })
    expect(dup.status).toBe(400)
    expect(JSON.stringify(dup.body)).toContain('--roll-accounts lists acc_c twice')
  })

  it('sessions-create: a person and a Claude coordinator keep --roll-accounts', async () => {
    const { as } = setup()
    noRule(await as(person, 'sessions-create', { ...args, account: 'acc_c', rollAccounts: 'acc_y' }))
    const claude = setup({ coordinatorAccountId: 'acc_c' })
    noRule(await claude.as(agent, 'sessions-create', { ...args, account: 'acc_c', rollAccounts: 'acc_y' }))
  })

  it('sessions-create: an emptied slot leaves the former coordinator under no worker-account rule', async () => {
    const { as, deps } = setup()
    const s = deps.getState()
    await deps.setState({ ...s, runs: s.runs.map((r) => ({ ...r, coordinatorSessionId: undefined })) })
    const a = { ...args, account: 'acc_c', rollAccounts: 'acc_y' }
    const old = await as(agent, 'sessions-create', a)
    expect(said(old)[1]).not.toBe(WORKER_ONLY)
    expect(said(old)).toEqual(said(await as({ sessionId: 'agt_other', role: 'cli' }, 'sessions-create', a)))
  })

  it('a refused worker-start opens no dispatch', async () => {
    const { as, deps } = setup()
    const t = (await as(person, 'task-create', { run: 'rD', spec: 'a', account: 'acc_c' })).body as { id: string }
    const before = deps.getState().dispatches.length
    expect(said(await as(agent, 'worker-start', { taskId: t.id, agent: 'codex', account: 'acc_x', worktree: 'current' }))).toEqual([409, WORKER_ONLY])
    expect(deps.getState().dispatches).toHaveLength(before)
  })

  it("a Claude coordinator's worker-start in another Run gets the ordinary refusal", async () => {
    const { as, deps } = setup()
    const s = deps.getState()
    await deps.setState({
      ...s,
      jobs: [...s.jobs, { id: 'jP', objective: 'p', cwd: 'D:/p', createdAt: NOW, coordinatorAccountId: 'acc_c' }],
      runs: [...s.runs, { id: 'rP', jobId: 'jP', ordinal: 1, createdAt: NOW, coordinatorSessionId: 'sess_claude' }]
    })
    const task = async () => ((await as(person, 'task-create', { run: 'rD', spec: 'a', account: 'acc_c' })).body as { id: string }).id
    const a = { agent: 'codex', account: 'acc_x', worktree: 'current' }
    const claude = await as({ sessionId: 'sess_claude', role: 'cli' }, 'worker-start', { ...a, taskId: await task() })
    const other = await as({ sessionId: 'agt_other', role: 'cli' }, 'worker-start', { ...a, taskId: await task() })
    expect(said(claude)[1]).not.toBe(WORKER_ONLY)
    expect(said(claude)).toEqual(said(other))
  })
})
