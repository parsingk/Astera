import { describe, expect, it, vi } from 'vitest'
import { agentStartFailureText, prepareAgentFolder, type WorktreeCreated } from './agentWorktree'

const created: WorktreeCreated = {
  info: { path: '/wt/fix-x', name: 'fix-x' },
  warnings: [{ key: 'worktree.create.baseRecordFailed' }, { key: 'worktree.create.fetchFailed', params: { baseRef: 'develop' } }]
}

describe('prepareAgentFolder', () => {
  it('no worktree: the folder as it is, create not called', async () => {
    const create = vi.fn()
    const r = await prepareAgentFolder({ cwd: '/p', worktree: null, create, onWarning: vi.fn(), onCreated: vi.fn() })
    expect(r).toEqual({ kind: 'ready', cwd: '/p', worktreeName: null })
    expect(create).not.toHaveBeenCalled()
  })

  it('worktree: creates, passes warnings, notifies after create', async () => {
    const order: string[] = []
    const create = vi.fn(async () => {
      order.push('create')
      return created
    })
    const onWarning = vi.fn()
    const onCreated = vi.fn(() => order.push('created'))
    const r = await prepareAgentFolder({
      cwd: '/p',
      worktree: { repoRoot: '/repo', name: 'fix-x', baseRef: 'develop', opId: 'op1' },
      create,
      onWarning,
      onCreated
    })
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({ repoPath: '/repo', name: 'fix-x', baseRef: 'develop', opId: 'op1' })
    expect(r).toEqual({ kind: 'ready', cwd: '/wt/fix-x', worktreeName: 'fix-x' })
    expect(onWarning.mock.calls.map((c) => c[0])).toEqual(created.warnings)
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['create', 'created'])
  })

  it('a callback that throws after the creation does not turn the made worktree into a failure', async () => {
    const r = await prepareAgentFolder({
      cwd: '/p',
      worktree: { repoRoot: '/repo', name: 'fix-x', baseRef: '', opId: 'op1' },
      create: vi.fn(async () => created),
      onWarning: () => {
        throw new Error('toast broke')
      },
      onCreated: () => {
        throw new Error('notify broke')
      }
    })
    expect(r).toEqual({ kind: 'ready', cwd: '/wt/fix-x', worktreeName: 'fix-x' })
  })

  it('blank name and base ref become undefined', async () => {
    const create = vi.fn(async () => created)
    await prepareAgentFolder({
      cwd: '/p',
      worktree: { repoRoot: '/repo', name: '   ', baseRef: '' },
      create,
      onWarning: vi.fn(),
      onCreated: vi.fn()
    })
    expect(create).toHaveBeenCalledWith({ repoPath: '/repo', name: undefined, baseRef: undefined, opId: undefined })
  })

  it('cancelled: told apart from a failure, no onCreated', async () => {
    const onCreated = vi.fn()
    const r = await prepareAgentFolder({
      cwd: '/p',
      worktree: { repoRoot: '/repo', name: 'a', baseRef: 'b' },
      create: async () => {
        throw new Error(
          "Error invoking remote method 'worktrees.create': Error: WORKTREE_CANCELLED: worktree creation was cancelled"
        )
      },
      onWarning: vi.fn(),
      onCreated
    })
    expect(r).toEqual({ kind: 'cancelled' })
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('failed: Error message, or the string itself', async () => {
    const run = (err: unknown) =>
      prepareAgentFolder({
        cwd: '/p',
        worktree: { repoRoot: '/repo', name: 'a', baseRef: 'b' },
        create: () => Promise.reject(err),
        onWarning: vi.fn(),
        onCreated: vi.fn()
      })
    expect(await run(new Error('boom'))).toEqual({ kind: 'failed', raw: 'boom' })
    expect(await run('x')).toEqual({ kind: 'failed', raw: 'x' })
  })
})

describe('agentStartFailureText', () => {
  const t = (_k: 'session.spawn.failedWorktreeKept', p: { message: string; name: string }): string =>
    `${p.message} / kept ${p.name}`
  it('names the kept worktree', () => {
    expect(agentStartFailureText('bad', 'fix-x', t)).toBe('bad / kept fix-x')
  })
  it('without a worktree leaves the message alone', () => {
    expect(agentStartFailureText('bad', null, t)).toBe('bad')
  })
})
