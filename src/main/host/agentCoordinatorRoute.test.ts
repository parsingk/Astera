// The app's way to the Host for a Job's Antigravity or OpenCode coordinator (release step 2, Task 3b): one route, with
// its deadline and its words when the Host is not running, for the window's commands and for the app's dispatch loop,
// whose scheduled fire of such a Job reaches the Host as the window's ▶ does.
import { describe, it, expect } from 'vitest'
import { AGENT_COORDINATOR_NOT_RUNNING, createAgentCoordinatorRoute, loopHandle } from './agentCoordinatorRoute'
import { AGENT_COORDINATOR_ROUTE_MS } from '../../core/orchestration/hostAgentCoordinator'
import { NO_HOST_CONNECTION } from './worktreeRoute'
import type { OrchState } from '../../core/orchestration/state'
import type { Job, JobRun } from '../../core/orchestration/types'

const NOW = '2026-12-11T00:00:00.000Z'
const job = (id: string, over: Partial<Job> = {}): Job => ({ id, objective: 'o', cwd: 'D:/p', createdAt: NOW, ...over })
const run = (id: string, jobId: string): JobRun => ({ id, jobId, ordinal: 1, createdAt: NOW })
const stateWith = (jobs: Job[], runs: JobRun[]): OrchState => ({ jobs, runs }) as unknown as OrchState

const AGENT_JOB = job('job_agent', { coordinatorAgentId: 'ext_ag', schedule: { kind: 'interval', minutes: 1 } })
const CLAUDE_JOB = job('job_claude', { coordinatorAccountId: 'acc_c', schedule: { kind: 'interval', minutes: 1 } })

/** The loop's door over a state, with the two sides it may take recorded. */
function door(initial: OrchState) {
  let state = initial
  const host: string[] = []
  const local: string[] = []
  const handle = loopHandle({
    state: () => state,
    host: async (cmd) => {
      host.push(cmd)
      return { status: 200, body: { side: 'host' } }
    },
    local: async (cmd) => {
      local.push(cmd)
      return { status: 200, body: { side: 'local' } }
    }
  })
  return { handle, host, local, set: (s: OrchState) => (state = s) }
}

describe('loopHandle', () => {
  it('a scheduled fire of a Job with an agent coordinator goes to the Host', async () => {
    const d = door(stateWith([AGENT_JOB, CLAUDE_JOB], []))
    expect(await d.handle('run-spawn', { run: 'job_agent', unlessRunning: true })).toEqual({ status: 200, body: { side: 'host' } })
    expect(d.host).toEqual(['run-spawn'])
    expect(d.local).toEqual([])
  })

  it('a fire of a Claude coordinator Job, and every other command the loop sends, stays in this process', async () => {
    const d = door(stateWith([AGENT_JOB, CLAUDE_JOB], [run('run_agent', 'job_agent'), run('run_claude', 'job_claude')]))
    expect(await d.handle('run-spawn', { run: 'job_claude', unlessRunning: true })).toEqual({ status: 200, body: { side: 'local' } })
    await d.handle('worker-start', { task: 'tsk_1' })
    await d.handle('gate-create', { task: 'tsk_1', question: 'q' })
    await d.handle('run-coordinator-stop', { run: 'run_claude' })
    await d.handle('run-start-marks-clear', {})
    // An id this state does not hold: the app's own refusal answers
    await d.handle('run-spawn', { run: 'job_gone', unlessRunning: true })
    expect(d.host).toEqual([])
    expect(d.local).toEqual(['run-spawn', 'worker-start', 'gate-create', 'run-coordinator-stop', 'run-start-marks-clear', 'run-spawn'])
  })

  it('reads the state at each command, not once', async () => {
    const d = door(stateWith([job('job_x', { coordinatorAccountId: 'acc_c' })], []))
    await d.handle('run-spawn', { run: 'job_x', unlessRunning: true })
    d.set(stateWith([job('job_x', { coordinatorAgentId: 'ext_ag' })], []))
    await d.handle('run-spawn', { run: 'job_x', unlessRunning: true })
    expect(d.local).toEqual(['run-spawn'])
    expect(d.host).toEqual(['run-spawn'])
  })
})

describe('createAgentCoordinatorRoute', () => {
  it('sends the command as the app, with the 2-minute deadline', async () => {
    const sent: unknown[] = []
    const route = createAgentCoordinatorRoute({
      call: async (m) => {
        sent.push(m)
        return { status: 200, body: { id: 'run_2' } }
      }
    })
    expect(await route('run-spawn', { run: 'job_agent', unlessRunning: true })).toEqual({ status: 200, body: { id: 'run_2' } })
    expect(sent).toEqual([{ cmd: 'run-spawn', args: { run: 'job_agent', unlessRunning: true }, sessionId: '', timeoutMs: AGENT_COORDINATOR_ROUTE_MS }])
    expect(AGENT_COORDINATOR_ROUTE_MS).toBe(2 * 60_000)
  })

  it('a Host that is not running answers once, with why it is needed, and nothing is sent again', async () => {
    let calls = 0
    const route = createAgentCoordinatorRoute({
      call: async () => {
        calls++
        throw new Error(NO_HOST_CONNECTION)
      }
    })
    expect(await route('run-spawn', { run: 'job_agent', unlessRunning: true })).toEqual({
      status: 409,
      body: { code: 'HOST_NOT_RUNNING', error: AGENT_COORDINATOR_NOT_RUNNING }
    })
    expect(calls).toBe(1)
    expect(AGENT_COORDINATOR_NOT_RUNNING).toBe('The Astera Host is not running, and it starts Antigravity, Copilot and OpenCode coordinators. Start it and try again.')
  })
})
