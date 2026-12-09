// The flags and environment the Git panel's stash writes pass to git (design §10): a message is one --message= argument
// after the options, no editor starts, and a stash is checked against the hash the panel showed before git touches it.
import { describe, it, expect } from 'vitest'
import type { GitResult } from '../../core/worktrees/git'
import { applyStash, dropStash, stashSave } from './stash'

type Opts = { cwd?: string; timeoutMs?: number; env?: Record<string, string> }
type Call = { args: string[]; opts?: Opts }
const HASH = 'a'.repeat(40)

function recorder(): { run: (args: string[], opts?: Opts) => Promise<GitResult>; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    run: async (args, opts) => {
      calls.push({ args, opts })
      if (args.includes('rev-parse')) return { ok: true, stdout: HASH + '\n', stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    },
  }
}

describe('the git the Git panel stashes with', () => {
  it('saves with --message= after its options, with no editor', async () => {
    const r = recorder()
    await stashSave('C:/repo', { message: '-x', keepIndex: true, untracked: true }, r.run)
    const push = r.calls.find((c) => c.args.includes('push'))!
    expect(push.args.slice(-5)).toEqual(['stash', 'push', '--keep-index', '--include-untracked', '--message=-x'])
    expect(push.opts?.env).toMatchObject({ GIT_EDITOR: ':' })
  })

  it('runs git stash without literal pathspecs, which its own commands need', async () => {
    for (const go of [
      (r: ReturnType<typeof recorder>) => stashSave('C:/repo', { message: '', keepIndex: false, untracked: true }, r.run),
      (r: ReturnType<typeof recorder>) => applyStash('C:/repo', { ref: 'stash@{0}', hash: HASH, drop: true }, r.run),
      (r: ReturnType<typeof recorder>) => dropStash('C:/repo', { ref: 'stash@{0}', hash: HASH }, r.run),
    ]) {
      const r = recorder()
      await go(r)
      const calls = r.calls.filter((c) => c.args.includes('stash'))
      expect(calls.length).toBeGreaterThan(0)
      for (const c of calls) expect(c.args).not.toContain('--literal-pathspecs')
    }
  })

  it('leaves the message out when it is empty', async () => {
    const r = recorder()
    await stashSave('C:/repo', { message: '', keepIndex: false, untracked: false }, r.run)
    const push = r.calls.find((c) => c.args.includes('push'))!
    expect(push.args.slice(-2)).toEqual(['stash', 'push'])
  })

  it('checks the ref against the hash before it applies or drops', async () => {
    for (const go of [
      (r: ReturnType<typeof recorder>) => applyStash('C:/repo', { ref: 'stash@{1}', hash: HASH, drop: false }, r.run),
      (r: ReturnType<typeof recorder>) => dropStash('C:/repo', { ref: 'stash@{1}', hash: HASH }, r.run),
    ]) {
      const r = recorder()
      await go(r)
      const check = r.calls.findIndex((c) => c.args.includes('rev-parse') && c.args.includes('stash@{1}'))
      const act = r.calls.findIndex((c) => c.args.includes('stash') && c.args.includes('stash@{1}'))
      expect(check).toBeGreaterThanOrEqual(0)
      expect(act).toBeGreaterThan(check)
    }
  })
})
