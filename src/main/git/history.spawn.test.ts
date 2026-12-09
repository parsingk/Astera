// The flags the Git panel's search and file history pass to git (design §10), with a recording `run`.
import { describe, it, expect } from 'vitest'
import type { GitResult } from '../../core/worktrees/git'
import { readBlame, readFileHistory, searchCommits } from './history'

type Opts = { cwd?: string; timeoutMs?: number; signal?: AbortSignal }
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
    expect(parse.args).toEqual(['rev-parse', '--disambiguate=abcd12'])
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

  it('lists every commit an ambiguous hash prefix names, each checked against the scope', async () => {
    const h1 = 'beef' + '1'.repeat(36)
    const h2 = 'beef' + '2'.repeat(36)
    const calls: Call[] = []
    const run = async (args: string[], o?: Opts): Promise<GitResult> => {
      calls.push({ args, opts: o })
      if (args[0] === 'rev-parse') return { ok: true, stdout: `${h1}\n${h2}\n`, stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    }
    await searchCommits('C:/repo', { text: 'BEEF', content: false, scope: 'current' }, run)
    const checked = calls.filter((c) => c.args[0] === 'merge-base').map((c) => c.args[2])
    expect(checked.sort()).toEqual([h1, h2])
    const log = calls.find((c) => c.args.includes('--no-walk'))!
    expect(log.args.slice(-3)).toEqual([h1, h2, '--'])
  })

  it('keeps the message and author matches when the content search fails, and says so', async () => {
    const run = async (args: string[]): Promise<GitResult> =>
      args.includes('-Sabc') ? { ok: false, stdout: '', stderr: 'timed out' } : { ok: true, stdout: '', stderr: '' }
    expect(await searchCommits('C:/repo', { text: 'abc', content: true, scope: 'all' }, run)).toEqual({ rows: [], capped: false, contentFailed: true })
    const msgFails = async (args: string[]): Promise<GitResult> =>
      args.some((a) => a.startsWith('--grep=')) ? { ok: false, stdout: '', stderr: '' } : { ok: true, stdout: '', stderr: '' }
    expect(await searchCommits('C:/repo', { text: 'abc', content: true, scope: 'all' }, msgFails)).toBeNull()
  })

  it('stops a running content search in the same repository when a new one starts', async () => {
    const signals: AbortSignal[] = []
    let hang = true
    const run = (args: string[], o?: Opts): Promise<GitResult> => {
      if (!args.some((a) => a.startsWith('-S'))) return Promise.resolve({ ok: true, stdout: '', stderr: '' })
      signals.push(o!.signal!)
      if (!hang) return Promise.resolve({ ok: true, stdout: '', stderr: '' })
      hang = false
      return new Promise((resolve) => o!.signal!.addEventListener('abort', () => resolve({ ok: false, stdout: '', stderr: '' })))
    }
    const first = searchCommits('C:/repo', { text: 'abc', content: true, scope: 'all' }, run)
    await searchCommits('C:/other', { text: 'abc', content: true, scope: 'all' }, run)
    expect(signals[0].aborted).toBe(false)
    await searchCommits('C:/repo', { text: 'abd', content: true, scope: 'all' }, run)
    expect(signals[0].aborted).toBe(true)
    expect((await first)?.contentFailed).toBe(true)
  })
})
