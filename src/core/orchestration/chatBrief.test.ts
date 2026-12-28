import { describe, expect, it } from 'vitest'
import { chatCoordinatorBriefOf, coordinatorBriefInput } from './chatBrief'
import { emptyState, type OrchState } from './state'
import type { Job, JobRun, Task } from './types'

const NOW = '2026-12-14T00:00:00.000Z'
const ID = 'acp_aaaaaaaaaaaa'

const job = (over: Partial<Job> = {}): Job =>
  ({ id: 'job_1', objective: 'Fix login', cwd: '/p', createdAt: NOW, coordinatorAgentId: 'ext_a', coordinatorAgentKind: 'chat', workerAccountId: 'acc_w', concurrency: 2, ...over }) as Job
const run = (over: Partial<JobRun> = {}): JobRun => ({ id: 'run_1', jobId: 'job_1', ordinal: 1, createdAt: NOW, coordinatorSessionId: ID, ...over })
const task = (id: string): Task => ({ id, runId: 'run_1', jobId: 'job_1', title: id, spec: 's', deps: [], status: 'pending', accountIds: [], consecutiveFailures: 0, createdAt: NOW, updatedAt: NOW }) as Task
const stateOf = (o: { job?: Partial<Job>; run?: Partial<JobRun>; tasks?: Task[] } = {}): OrchState => ({
  ...emptyState(),
  jobs: [job(o.job)],
  runs: [run(o.run)],
  tasks: o.tasks ?? []
})

describe('coordinatorBriefInput', () => {
  it('reads the Run as it stands: Tasks counted, worker account, concurrency, no convergence or GitHub', () => {
    expect(coordinatorBriefInput(stateOf({ tasks: [task('t_1'), task('t_2')] }), job(), 'run_1', { kind: 'agent', id: 'ext_a' })).toEqual({
      runId: 'run_1',
      objective: 'Fix login',
      concurrency: 2,
      taskCount: 2,
      convergence: false,
      githubLifecycle: false,
      jobId: 'job_1',
      coordinator: 'agent',
      workerAccountId: 'acc_w'
    })
  })

  it('an account coordinator names its account instead, and the default concurrency applies', () => {
    const i = coordinatorBriefInput(stateOf(), job({ concurrency: undefined, convergence: {} }), 'run_1', { kind: 'account', id: 'acc_c' })
    expect(i).toMatchObject({ accountId: 'acc_c', taskCount: 0, concurrency: 3 })
    expect(i).not.toHaveProperty('coordinator')
  })
})

describe('chatCoordinatorBriefOf', () => {
  const briefOf = (state: Parameters<typeof chatCoordinatorBriefOf>[0], id: string) => chatCoordinatorBriefOf(state, id, async () => undefined)
  it('is the chat brief of the Run whose slot names the session, from its Tasks as they are now', async () => {
    const planning = (await briefOf(stateOf(), ID))!
    expect(planning).toContain('PLAN THIS JOB FIRST')
    expect(planning).toContain('run_1')
    expect(planning).toContain('Fix login')
    expect(planning).toContain('accountId=acc_w')
    expect(planning).toContain('list_run_configs jobId=job_1')
    const laidOut = (await briefOf(stateOf({ tasks: [task('t_1')] }), ID))!
    expect(laidOut).toContain('THE PLAN IS ALREADY MADE')
    expect(laidOut).not.toContain('PLAN THIS JOB FIRST')
  })

  it('names the Job’s other computers, asked at that moment', async () => {
    const t = await chatCoordinatorBriefOf(stateOf(), ID, async (job) => ({ here: true, remotes: [{ name: `box of ${job.id}`, state: 'offline', accounts: [], checks: [] }] }))
    expect(t).toContain('- box of job_1: does not answer now')
  })

  it('is null for a session no Run holds, a Job that is not a chat one, a finished Run, a Job that is gone and an account coordinator', async () => {
    expect(await briefOf(stateOf(), 'acp_bbbbbbbbbbbb')).toBeNull()
    expect(await briefOf(stateOf({ job: { coordinatorAgentKind: undefined } }), ID)).toBeNull()
    expect(await briefOf(stateOf({ run: { endedAt: '2026-12-14T01:00:00.000Z' } }), ID)).toBeNull()
    expect(await briefOf(stateOf({ run: { jobId: 'job_gone' } }), ID)).toBeNull()
    expect(await briefOf(stateOf({ job: { coordinatorAccountId: 'acc_c' } }), ID)).toBeNull()
  })
})
