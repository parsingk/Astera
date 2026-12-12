import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startAgentCoordinator } from './agentCoordinator'
import { coordinatorLaunchPrompt } from '../core/orchestration/handover'
import type { HostSession } from '../core/orchestration/command'

// Release step 2, Task 3: an Antigravity or OpenCode coordinator is an agent terminal session the Host opens, its brief in
// the specs folder as an account coordinator's is, and the one-line launch prompt that points at it as its first prompt.
describe('startAgentCoordinator', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-agent-coord-'))
  })
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })
  const row: HostSession = { id: 'agt_0123456789ab', kind: 'terminal', title: 'Coordinator · run_abcdefgh', accountId: null, cwd: 'D:/p', alive: true, state: 'unknown' }
  const run = { runId: 'run_abcdefghijklmnop', cwd: 'D:/p', agentId: 'ext_0000a9a9', brief: 'BRIEF\nsecond line' }

  it('writes the brief and opens the agent with its one-line launch prompt', async () => {
    const create = vi.fn(async () => row)
    // The specs folder may not be there yet: the Host can be the first to write into it
    const specsDir = path.join(dir, 'orch', 'specs')
    expect(await startAgentCoordinator({ specsDir, terminals: { create } }, run)).toEqual({ sessionId: 'agt_0123456789ab' })
    const briefPath = path.join(specsDir, 'coordinator-run_abcdefghijklmnop.md')
    expect(await fs.readFile(briefPath, 'utf8')).toBe('BRIEF\nsecond line')
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith(
      {
        agentId: 'ext_0000a9a9',
        cwd: 'D:/p',
        title: 'Coordinator · run_abcdefgh',
        startedBy: 'agent',
        initialPrompt: coordinatorLaunchPrompt(briefPath.replace(/\\/g, '/')),
        // A coordinator's start: a hidden registration is refused as a deleted one is
        coordinator: true
      },
      { callerBoxed: false }
    )
    const prompt = (create.mock.calls[0] as unknown as [{ initialPrompt: string }])[0].initialPrompt
    expect(prompt).not.toMatch(/[\r\n\\]/)
  })

  it('startAgentCoordinator creates the terminal with limitResume', async () => {
    const create = vi.fn(async () => row)
    await startAgentCoordinator({ specsDir: dir, terminals: { create } }, { ...run, limitResume: { prompt: 'go on' } })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ coordinator: true, limitResume: { prompt: 'go on' } }), { callerBoxed: false })
  })

  // The manager refuses a limit resume for any agent but Antigravity (LIMIT_RESUME_UNSUPPORTED), as the real one does
  const managerCreate = (preset: string) =>
    vi.fn(async (o: { limitResume?: unknown }): Promise<HostSession> => {
      if (o.limitResume !== undefined && preset !== 'antigravity')
        throw Object.assign(new Error('cannot be asked to go on when its limit lifts'), { code: 'LIMIT_RESUME_UNSUPPORTED' })
      return row
    })

  it('a Job\'s choice is dropped, with one log line, when the agent is no longer Antigravity: the Run still starts', async () => {
    const create = managerCreate('opencode')
    const log = vi.fn()
    expect(await startAgentCoordinator({ specsDir: dir, terminals: { create }, log }, { ...run, limitResume: { prompt: 'go on' } })).toEqual({ sessionId: row.id })
    const last = create.mock.calls[create.mock.calls.length - 1][0]
    expect(last).not.toHaveProperty('limitResume')
    expect(last).toMatchObject({ coordinator: true, agentId: 'ext_0000a9a9' })
    expect(log).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith('agent coordinator ext_0000a9a9: limit resume dropped, the agent is no longer Antigravity')
  })

  it('an Antigravity coordinator still gets the choice, and nothing is logged', async () => {
    const create = managerCreate('antigravity')
    const log = vi.fn()
    await startAgentCoordinator({ specsDir: dir, terminals: { create }, log }, { ...run, limitResume: { prompt: 'go on' } })
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0][0]).toMatchObject({ limitResume: { prompt: 'go on' } })
    expect(log).not.toHaveBeenCalled()
  })

  it('another refusal with a choice still rejects', async () => {
    const refused = Object.assign(new Error('hidden'), { code: 'NOT_FOUND' })
    const create = vi.fn(async (): Promise<HostSession> => {
      throw refused
    })
    await expect(startAgentCoordinator({ specsDir: dir, terminals: { create } }, { ...run, limitResume: {} })).rejects.toBe(refused)
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('a create that fails rejects with its error', async () => {
    const refused = Object.assign(new Error('no agent is registered as ext_0000a9a9'), { code: 'NOT_FOUND' })
    const create = vi.fn(async (): Promise<HostSession> => {
      throw refused
    })
    await expect(startAgentCoordinator({ specsDir: dir, terminals: { create } }, run)).rejects.toBe(refused)
  })
})
