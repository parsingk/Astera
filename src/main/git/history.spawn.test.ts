// The flags the Git panel's search and file history pass to git (design §10), with a recording `run`.
import { describe, it, expect } from 'vitest'
import type { GitResult } from '../../core/worktrees/git'
import { readBlame, readFileHistory, searchCommits } from './history'

type Opts = { cwd?: string; timeoutMs?: number }
type Call = { args: string[]; opts?: Opts }

function recorder(): { run: (args: string[], opts?: Opts) => Promise<GitResult>; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    run: async (args, opts) => {
      calls.push({ args, opts })
      return { ok: true, stdout: '', stderr: '' }
    },
  }
}

describe('the git the Git panel searches with', () => {
  it('reads content only when asked, with a longer deadline', async () => {
    const r = recorder()
    await searchCommits('C:/repo', { text: 'abc', content: false, scope: 'all' }, r.run)
    expect(r.calls.some((c) => c.args.includes('-Sabc'))).toBe(false)
    const c = recorder()
    await searchCommits('C:/repo', { text: 'abc', content: true, scope: 'all' }, c.run)
    const content = c.calls.find((x) => x.args.includes('-Sabc'))!
    expect(content.opts?.timeoutMs).toBeGreaterThanOrEqual(120_000)
  })

  it('tries a hex text as a commit, after --end-of-options', async () => {
    const r = recorder()
    await searchCommits('C:/repo', { text: 'abcd12', content: false, scope: 'all' }, r.run)
    const parse = r.calls.find((c) => c.args[0] === 'rev-parse')!
    expect(parse.args).toEqual(['rev-parse', '--verify', '--quiet', '--end-of-options', 'abcd12^{commit}'])
    const w = recorder()
    await searchCommits('C:/repo', { text: 'not hex', content: false, scope: 'all' }, w.run)
    expect(w.calls.some((c) => c.args[0] === 'rev-parse')).toBe(false)
  })

  it('reads a file history with literal pathspecs and the path after --', async () => {
    const r = recorder()
    await readFileHistory('C:/repo', { path: '-x.ts', scope: 'current' }, r.run)
    const call = r.calls[0]
    expect(call.args).toContain('--literal-pathspecs')
    expect(call.args.slice(-2)).toEqual(['--', '-x.ts'])
  })

  it('blames with a long deadline, the revision checked and the path after --', async () => {
    const r = recorder()
    await readBlame('C:/repo', { rev: 'abcd1234', path: '-n1' }, r.run)
    const blame = r.calls.find((c) => c.args.includes('blame'))!
    expect(blame.args.slice(-3)).toEqual(['abcd1234', '--', '-n1'])
    expect(blame.opts?.timeoutMs).toBeGreaterThanOrEqual(120_000)
  })
})
