import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startWorkerWithChain, startCoordinatorSession, preTrustWorkspace, writeCoordinatorBrief, accountCoordinatorStart } from './workerStart'
import { WorkerTails, TAIL_EMPTY } from './tail'
import { createJob, createTask, emptyState, startJobRun, type OrchState } from '../state'
import { makeDescriptors } from '../../providers/descriptor'
import type { Account } from '../../types'

const NOW = '2026-09-24T00:00:00.000Z'
const acct = (id: string, provider: 'claude' | 'codex' = 'claude'): Account =>
  ({ id, label: id, configDir: `D:/cfg/${id}`, color: '#888', createdAt: NOW, provider })
const stateWithTask = (accountIds?: string[]): { s: OrchState; taskId: string } => {
  const job = createJob(emptyState(), { objective: 'o', cwd: 'D:/p' }, NOW); if (!job.ok) throw new Error(job.error)
  const run = startJobRun(job.state, job.value.id, NOW); if (!run.ok) throw new Error(run.error)
  const t = createTask(run.state, { runId: run.value.id, title: 't', spec: 's', deps: [], ...(accountIds ? { accountIds } : {}) }, NOW)
  if (!t.ok) throw new Error(t.error)
  return { s: t.state, taskId: t.value.id }
}
const args = (taskId: string, accountId = 'a1') => ({
  dispatchId: 'dsp_1', taskId, title: 't', spec: 's', provider: 'claude' as const, accountId, runCwd: 'D:/p', worktree: 'current'
})

describe('startWorkerWithChain', () => {
  // Property 4 of the convergence design, formerly a source-text guard over ipc.ts (R11).
  it('hands the coordinator the chain rollChainFor built from the Task\'s own accounts', async () => {
    const { s, taskId } = stateWithTask(['a1', 'a2'])
    const startWorker = vi.fn().mockResolvedValue({ sessionId: 'ses_1', cwd: 'D:/p', specPath: 'D:/s.md' })
    await startWorkerWithChain({
      getState: () => s, accounts: async () => [acct('a1'), acct('a2')], loginStatus: async () => true,
      coordinator: { startWorker }, tails: new WorkerTails(), log: () => {}
    }, args(taskId))
    expect(startWorker.mock.calls[0][0].rollAccountIds).toEqual(['a1', 'a2'])
    expect(startWorker.mock.calls[0][0].dispatchId).toBe('dsp_1')
  })

  it('asks no login status when the Task names no accounts, and the chain is the one account', async () => {
    const { s, taskId } = stateWithTask()
    const loginStatus = vi.fn()
    const startWorker = vi.fn().mockResolvedValue({ sessionId: 'ses_1', cwd: 'D:/p', specPath: 'D:/s.md' })
    await startWorkerWithChain({ getState: () => s, accounts: async () => [acct('a1')], loginStatus, coordinator: { startWorker }, tails: new WorkerTails(), log: () => {} }, args(taskId))
    expect(loginStatus).not.toHaveBeenCalled()
    expect(startWorker.mock.calls[0][0].rollAccountIds).toEqual(['a1'])
  })

  // GitHub lifecycle G3c1: a lifecycle repair rolls through the accounts of the Run's latest ordinary Task
  it('rolls through the accounts it is handed when the Task names none of its own', async () => {
    const { s, taskId } = stateWithTask()
    const startWorker = vi.fn().mockResolvedValue({ sessionId: 'ses_1', cwd: 'D:/p', specPath: 'D:/s.md' })
    await startWorkerWithChain({
      getState: () => s, accounts: async () => [acct('a1'), acct('a2')], loginStatus: async () => true,
      coordinator: { startWorker }, tails: new WorkerTails(), log: () => {}
    }, { ...args(taskId), rollFrom: ['a1', 'a2'] })
    expect(startWorker.mock.calls[0][0].rollAccountIds).toEqual(['a1', 'a2'])
  })

  // Agent Profiles design §6: the profile the caller read off the Dispatch goes to the coordinator unchanged, with the
  // borrowed accounts of a lifecycle repair as with a Task's own
  it('hands the coordinator the agent profile it is given, beside the chain', async () => {
    const { s, taskId } = stateWithTask()
    const startWorker = vi.fn().mockResolvedValue({ sessionId: 'ses_1', cwd: 'D:/p', specPath: 'D:/s.md' })
    await startWorkerWithChain({
      getState: () => s, accounts: async () => [acct('a1'), acct('a2')], loginStatus: async () => true,
      coordinator: { startWorker }, tails: new WorkerTails(), log: () => {}
    }, { ...args(taskId), rollFrom: ['a1', 'a2'], agentProfileId: 'ap_1' })
    expect(startWorker.mock.calls[0][0]).toMatchObject({ rollAccountIds: ['a1', 'a2'], agentProfileId: 'ap_1' })
  })

  // Final fix pass (C3): a worker of a Job or Task a sandboxed session made starts in the sandbox, and so does one a
  // sandboxed session asked for; any other worker is asked exactly as before
  it('asks for the sandbox for a worker of sandboxed work, or when its caller asked, and for no other', async () => {
    const run = async (s: OrchState, taskId: string, extra: Record<string, unknown> = {}) => {
      const startWorker = vi.fn().mockResolvedValue({ sessionId: 'ses_1', cwd: 'D:/p', specPath: 'D:/s.md' })
      await startWorkerWithChain({ getState: () => s, accounts: async () => [acct('a1')], loginStatus: async () => true, coordinator: { startWorker }, tails: new WorkerTails(), log: () => {} }, { ...args(taskId), ...extra })
      return startWorker.mock.calls[0][0] as Record<string, unknown>
    }
    const plain = stateWithTask()
    expect(await run(plain.s, plain.taskId)).not.toHaveProperty('sandbox')
    expect(await run(plain.s, plain.taskId, { sandbox: true })).toMatchObject({ sandbox: true })
    const boxedJob = { ...plain.s, jobs: plain.s.jobs.map((j) => ({ ...j, sandboxed: true as const })) }
    expect(await run(boxedJob, plain.taskId)).toMatchObject({ sandbox: true })
    const boxedTask = { ...plain.s, tasks: plain.s.tasks.map((t) => ({ ...t, sandboxed: true as const })) }
    expect(await run(boxedTask, plain.taskId)).toMatchObject({ sandbox: true })
  })

  it('falls back to the one account and says so when the login lookup throws', async () => {
    const { s, taskId } = stateWithTask(['a1', 'a2'])
    const logs: string[] = []
    const startWorker = vi.fn().mockResolvedValue({ sessionId: 'ses_1', cwd: 'D:/p', specPath: 'D:/s.md' })
    await startWorkerWithChain({ getState: () => s, accounts: async () => [acct('a1'), acct('a2')], loginStatus: async () => { throw new Error('keychain') }, coordinator: { startWorker }, tails: new WorkerTails(), log: (m) => logs.push(m) }, args(taskId))
    expect(startWorker.mock.calls[0][0].rollAccountIds).toEqual(['a1'])
    expect(logs.join('\n')).toMatch(/could not read login status/)
  })

  it('starts the tail for the dispatch on the session the coordinator returned', async () => {
    const { s, taskId } = stateWithTask()
    const tails = new WorkerTails()
    await startWorkerWithChain({ getState: () => s, accounts: async () => [acct('a1')], loginStatus: async () => true,
      coordinator: { startWorker: vi.fn().mockResolvedValue({ sessionId: 'ses_9', cwd: 'D:/p', specPath: 'D:/s.md' }) }, tails, log: () => {} }, args(taskId))
    expect(tails.read('dsp_1')).toBe(TAIL_EMPTY)
    tails.push('ses_9', 'hello\n')
    expect(tails.read('dsp_1')).toBe('hello')
  })
})

describe('startCoordinatorSession', () => {
  let dir: string
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-coord-')) })
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })
  it('writes the brief, pre-trusts, and spawns with a one-account chain and the Run title', async () => {
    const spawn = vi.fn().mockResolvedValue({ id: 'ses_c' })
    const preTrust = vi.fn().mockResolvedValue(undefined)
    const r = await startCoordinatorSession({ specsDir: dir, preTrust, bypassPermissions: async () => true, spawn, log: () => {} },
      { runId: 'run_abcdefghijklmnop', cwd: 'D:/p', accountId: 'a1', brief: 'BRIEF' })
    expect(r).toEqual({ sessionId: 'ses_c' })
    expect(await fs.readFile(path.join(dir, 'coordinator-run_abcdefghijklmnop.md'), 'utf8')).toBe('BRIEF')
    expect(preTrust).toHaveBeenCalledWith('a1', 'D:/p')
    expect(spawn.mock.calls[0][0]).toMatchObject({ accountId: 'a1', cwd: 'D:/p', bypassPermissions: true, rollAccountIds: ['a1'], title: 'Coordinator · run_abcdefgh' })
    expect(spawn.mock.calls[0][0]).not.toHaveProperty('sandbox')
  })

  // Final fix pass (C3): the coordinator of a Job a sandboxed session made starts in the sandbox
  it('starts the coordinator of a sandboxed Job in the sandbox', async () => {
    const spawn = vi.fn().mockResolvedValue({ id: 'ses_c' })
    await startCoordinatorSession({ specsDir: dir, preTrust: async () => {}, bypassPermissions: async () => true, spawn, log: () => {} },
      { runId: 'run_abcdefghijklmnop', cwd: 'D:/p', accountId: 'a1', brief: 'BRIEF', sandbox: true })
    expect(spawn.mock.calls[0][0]).toMatchObject({ accountId: 'a1', sandbox: true })
  })
})

// Release step 2, Task 3: the brief write, shared by an account coordinator's start and an agent coordinator's
describe('writeCoordinatorBrief', () => {
  let dir: string
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-brief-')) })
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })
  it('writes the brief under the Run\'s brief name and answers its path with forward slashes', async () => {
    const p = await writeCoordinatorBrief(dir, 'run_1', 'BRIEF')
    expect(p).toBe(path.join(dir, 'coordinator-run_1.md').replace(/\\/g, '/'))
    expect(p).not.toContain('\\')
    expect(await fs.readFile(path.join(dir, 'coordinator-run_1.md'), 'utf8')).toBe('BRIEF')
  })
})

// Release step 2, Task 3: the app's own driving path has no agent terminals; only the Host opens one (plan ruling)
describe('accountCoordinatorStart', () => {
  it('the app refuses to start an agent coordinator', () => {
    expect(() => accountCoordinatorStart({ runId: 'r', cwd: 'D:/p', agentId: 'ext_0000a9a9', brief: 'b' })).toThrow(
      'an Antigravity, Copilot or OpenCode coordinator is started by the Astera Host'
    )
    const account = { runId: 'r', cwd: 'D:/p', accountId: 'a1', brief: 'b', sandbox: true as const }
    expect(accountCoordinatorStart(account)).toBe(account)
  })
})

describe('preTrustWorkspace', () => {
  let dir: string
  beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-trust-')) })
  afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })
  it('marks a claude project trusted in the account\'s own .claude.json when the account is not ambient', async () => {
    const account: Account = { id: 'a1', label: 'a', configDir: path.join(dir, 'cfg'), color: '#888', createdAt: NOW, provider: 'claude' }
    await fs.mkdir(account.configDir, { recursive: true })
    await preTrustWorkspace({ account, cwd: path.join(dir, 'work'), homeDir: path.join(dir, 'home'), descriptors: makeDescriptors(process.platform), log: () => {} })
    expect(await fs.readFile(path.join(account.configDir, '.claude.json'), 'utf8')).toMatch(/hasTrustDialogAccepted/)
  })
  it('does nothing for an unknown account', async () => {
    await expect(preTrustWorkspace({ account: undefined, cwd: dir, homeDir: dir, descriptors: makeDescriptors(process.platform), log: () => {} })).resolves.toBeUndefined()
  })
})
