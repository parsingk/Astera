// The flags and environment the Git panel's merge, rebase, cherry-pick, revert and reset pass to git (design §9): none
// starts an editor, and a reset's hash is never read as a path. A recording `run` answers.
import { describe, it, expect } from 'vitest'
import type { GitResult } from '../../core/worktrees/git'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { tempDir } from '../../core/worktrees/testRepo'
import { cherryPick, continueOperation, merge, rebase, reset, revert, skipOperation } from './operations'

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
      expect(writeOf(r.calls, word).opts?.env).toMatchObject({ GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':', GIT_TERMINAL_PROMPT: '0' })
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

  /** A git dir with the files of one stopped operation, which rev-parse --git-path points at. */
  async function stopped(kind: 'merge' | 'rebase'): Promise<{ run: (args: string[], opts?: Opts) => Promise<GitResult>; calls: Call[] }> {
    const dir = await tempDir('astera-gp-op-spawn-')
    if (kind === 'merge') await fs.writeFile(path.join(dir, 'MERGE_HEAD'), HASH)
    else await fs.mkdir(path.join(dir, 'rebase-merge'))
    const calls: Call[] = []
    return {
      calls,
      run: async (args, opts) => {
        calls.push({ args, opts })
        if (args.includes('--git-path')) return { ok: true, stdout: ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].map((f) => path.join(dir, f)).join(String.fromCharCode(10)), stderr: '' }
        return { ok: true, stdout: '', stderr: '' }
      },
    }
  }

  it('continues and skips with no editor, and finishes a merge with commit --no-edit --cleanup=strip', async () => {
    const m = await stopped('merge')
    expect(await continueOperation('C:/repo', 'merge', m.run)).toEqual({ ok: true })
    expect(writeOf(m.calls, 'commit').args.slice(-3)).toEqual(['commit', '--no-edit', '--cleanup=strip'])
    const r = await stopped('rebase')
    expect(await continueOperation('C:/repo', 'rebase', r.run)).toEqual({ ok: true })
    const cont = writeOf(r.calls, '--continue')
    expect(cont.args.slice(-2)).toEqual(['rebase', '--continue'])
    expect(cont.opts?.env).toMatchObject({ GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':' })
    const s = await stopped('rebase')
    expect(await skipOperation('C:/repo', { kind: 'rebase', step: null, commit: null }, s.run)).toEqual({ ok: true })
    expect(writeOf(s.calls, '--skip').opts?.env).toMatchObject({ GIT_EDITOR: ':' })
  })
})
