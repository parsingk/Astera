// Which of the app's orchestration commands start or stop an Antigravity or OpenCode coordinator (release step 2, Task
// 3b): main's copy of the command layer has no agent terminals, so New Run with an agent coordinator answered 409 from
// the app, and a ▶, resume or stop of such a Job's Run never reached the Host's agent branch.
import { describe, it, expect } from 'vitest'
import { needsHostAgentCoordinator } from './hostAgentCoordinator'
import type { OrchState } from './state'
import type { Job, JobRun } from './types'

const NOW = '2026-12-11T00:00:00.000Z'
const job = (id: string, over: Partial<Job> = {}): Job => ({ id, objective: 'o', cwd: 'D:/p', createdAt: NOW, ...over })
const run = (id: string, jobId: string): JobRun => ({ id, jobId, ordinal: 1, createdAt: NOW })

const state = {
  jobs: [
    job('job_agent', { coordinatorAgentId: 'ext_ag' }),
    job('job_claude', { coordinatorAccountId: 'acc_c' }),
    job('job_none'),
    job('job_chat', { coordinatorAgentId: 'ext_acp', coordinatorAgentKind: 'chat' }),
    // A hand-edited file: an empty id names no coordinator (appCoordinatorOf)
    job('job_empty', { coordinatorAgentId: '' }),
    // Its coordinator is Claude, and its brief names the other computers, which only the Host can ask
    job('job_far', { coordinatorAccountId: 'acc_c', computers: { here: true, remotes: [{ runtimeId: 'rt_1', projectId: 'prj_1' }] } })
  ],
  runs: [run('run_agent', 'job_agent'), run('run_claude', 'job_claude'), run('run_none', 'job_none'), run('run_chat', 'job_chat'), run('run_empty', 'job_empty'), run('run_far', 'job_far')]
} as unknown as OrchState

const asks = (cmd: string, args: Record<string, unknown>): boolean => needsHostAgentCoordinator(state, cmd, args)

describe('needsHostAgentCoordinator', () => {
  it('run-create with a coordinator agent goes to the Host; with an account it stays', () => {
    expect(asks('run-create', { coordinatorAgent: 'ext_ag', workerAccount: 'acc_w' })).toBe(true)
    expect(asks('jobs-create', { coordinatorAgent: 'ext_ag' })).toBe(true)
    // They forward to jobs-create, which forwards to run-create
    expect(asks('jobs-create-from-source', { source: 'github', item: '12', coordinatorAgent: 'ext_ag' })).toBe(true)
    expect(asks('jobs-create-from-issue', { number: 12, coordinatorAgent: 'ext_ag' })).toBe(true)
    expect(asks('run-create', { coordinatorAccount: 'acc_c' })).toBe(false)
    expect(asks('jobs-create', { coordinatorAccount: 'acc_c' })).toBe(false)
    expect(asks('jobs-create-from-source', { source: 'github', item: '12', coordinatorAccount: 'acc_c' })).toBe(false)
    expect(asks('run-create', {})).toBe(false)
  })

  it('a Job that has other computers is started and stopped by the Host, whoever coordinates it', () => {
    expect(asks('run-start', { run: 'run_far' })).toBe(true)
    expect(asks('run-start', { run: 'job_far' })).toBe(true)
    expect(asks('run-spawn', { run: 'job_far' })).toBe(true)
    expect(asks('jobs-run', { id: 'job_far' })).toBe(true)
    expect(asks('runs-resume', { id: 'run_far' })).toBe(true)
    expect(asks('runs-stop', { id: 'run_far' })).toBe(true)
    expect(asks('run-coordinator-stop', { run: 'run_far' })).toBe(true)
  })

  it("a chat kind agent coordinator is the Host's to start, as a terminal one is", () => {
    expect(asks('run-create', { coordinatorAgent: 'ext_acp', coordinatorKind: 'chat' })).toBe(true)
    expect(asks('run-start', { run: 'run_chat' })).toBe(true)
    expect(asks('run-start', { run: 'job_chat' })).toBe(true)
    expect(asks('runs-resume', { id: 'run_chat' })).toBe(true)
    expect(asks('run-coordinator-stop', { run: 'run_chat' })).toBe(true)
  })

  it('run-start, runs-resume and run-spawn of a coordinator-agent Job go to the Host', () => {
    // run-start takes a Run id (its row's ▶) or a Job id ('실행')
    expect(asks('run-start', { run: 'run_agent' })).toBe(true)
    expect(asks('run-start', { run: 'job_agent' })).toBe(true)
    // runs-resume takes a Run id
    expect(asks('runs-resume', { id: 'run_agent' })).toBe(true)
    // run-spawn takes a Job id
    expect(asks('run-spawn', { run: 'job_agent' })).toBe(true)
    // jobs-run forwards to run-start or run-spawn
    expect(asks('jobs-run', { id: 'job_agent' })).toBe(true)
  })

  it('a stop of a coordinator-agent Run goes to the Host', () => {
    expect(asks('runs-stop', { id: 'run_agent' })).toBe(true)
    expect(asks('run-coordinator-stop', { run: 'run_agent' })).toBe(true)
    expect(asks('run-coordinator-stop', { run: 'run_agent', gone: 'agt_0123456789ab' })).toBe(true)
  })

  it('the same commands for a Claude coordinator Job stay in the app', () => {
    for (const [r, j] of [
      ['run_claude', 'job_claude'],
      ['run_none', 'job_none'],
      ['run_empty', 'job_empty']
    ]) {
      expect(asks('run-start', { run: r })).toBe(false)
      expect(asks('run-start', { run: j })).toBe(false)
      expect(asks('runs-resume', { id: r })).toBe(false)
      expect(asks('run-spawn', { run: j })).toBe(false)
      expect(asks('jobs-run', { id: j })).toBe(false)
      expect(asks('runs-stop', { id: r })).toBe(false)
      expect(asks('run-coordinator-stop', { run: r })).toBe(false)
    }
    // Commands that neither start nor stop a coordinator stay too, whatever they name
    expect(asks('run-pause', { run: 'job_agent' })).toBe(false)
    expect(asks('runs-get', { id: 'run_agent' })).toBe(false)
  })

  it('an unknown id stays in the app', () => {
    expect(asks('run-start', { run: 'run_gone' })).toBe(false)
    expect(asks('runs-resume', { id: 'run_gone' })).toBe(false)
    expect(asks('run-spawn', { run: 'job_gone' })).toBe(false)
    expect(asks('runs-stop', { id: 'run_gone' })).toBe(false)
    expect(asks('run-coordinator-stop', { run: 'run_gone' })).toBe(false)
    expect(asks('jobs-run', { id: 'job_gone' })).toBe(false)
    // Each takes the kind of id it takes: a Job id is not a Run to runs-stop, nor a Run id a Job to run-spawn
    expect(asks('runs-stop', { id: 'job_agent' })).toBe(false)
    expect(asks('runs-resume', { id: 'job_agent' })).toBe(false)
    expect(asks('run-coordinator-stop', { run: 'job_agent' })).toBe(false)
    expect(asks('run-spawn', { run: 'run_agent' })).toBe(false)
    expect(asks('jobs-run', { id: 'run_agent' })).toBe(false)
    // No id, or not a string
    expect(asks('run-start', {})).toBe(false)
    expect(asks('runs-stop', { id: 42 })).toBe(false)
  })
})
