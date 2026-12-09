// The flags and environment the Git panel's merge, rebase, cherry-pick, revert and reset pass to git (design §9): none
// starts an editor, and a reset's hash is never read as a path. A recording `run` answers.
import { describe, it, expect } from 'vitest'
import type { GitResult } from '../../core/worktrees/git'
import { cherryPick, merge, rebase, reset, revert } from './operations'

type Opts = { cwd?: string; timeoutMs?: number; env?: Record<string, string> }
type Call = { args: string[]; opts?: Opts }
const HASH = 'a'.repeat(40)

function recorder(): { run: (args: string[], opts?: Opts) => Promise<GitResult>; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    run: async (args, opts) => {
      calls.push({ args, opts })
      if (args.includes('--symbolic-full-name')) return { ok: true, stdout: 'refs/heads/feature\n', stderr: '' }
      if (args.includes('--parents')) return { ok: true, stdout: `${HASH} ${'b'.repeat(40)}\n`, stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    },
  }
}

const writeOf = (calls: Call[], word: string): Call => calls.find((c) => c.args.includes(word))!

describe('the git the Git panel merges, rebases and resets with', () => {
  it('starts no editor for a rebase, a cherry-pick or a revert', async () => {
    for (const [word, go] of [
      ['rebase', (r: ReturnType<typeof recorder>) => rebase('C:/repo', { branch: 'main' }, r.run)],
      ['cherry-pick', (r: ReturnType<typeof recorder>) => cherryPick('C:/repo', HASH, r.run)],
      ['revert', (r: ReturnType<typeof recorder>) => revert('C:/repo', HASH, r.run)],
    ] as const) {
      const r = recorder()
      await go(r)
      expect(writeOf(r.calls, word).opts?.env).toMatchObject({ GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':' })
    }
    const m = recorder()
    await merge('C:/repo', { target: { branch: 'feature' }, noFf: true }, m.run)
    expect(writeOf(m.calls, 'merge').args).toEqual(expect.arrayContaining(['merge', '--no-edit', '--no-ff', 'feature']))
    const v = recorder()
    await revert('C:/repo', HASH, v.run)
    expect(writeOf(v.calls, 'revert').args).toContain('--no-edit')
  })

  it('puts -- after the hash of a reset', async () => {
    const r = recorder()
    await reset('C:/repo', { hash: HASH, mode: 'hard' }, r.run)
    expect(writeOf(r.calls, 'reset').args.slice(-4)).toEqual(['reset', '--hard', HASH, '--'])
  })
})
