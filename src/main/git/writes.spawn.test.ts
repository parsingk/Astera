// The flags every Git panel write passes to git (design §7): paths literal and after `--`, the long write deadline that
// never cuts a write short, and a commit message from a file, never `-m`. A recording `run` answers.
import { describe, it, expect } from 'vitest'
import { GIT_WRITE_TIMEOUT_MS, type GitResult } from '../../core/worktrees/git'
import { applyLines, commit, discard, stage, unstage } from './writes'

type Call = { args: string[]; opts?: { cwd?: string; timeoutMs?: number } }
const H = 'a'.repeat(40)
const DIFF = 'diff --git a/x.txt b/x.txt\nindex 1111111..2222222 100644\n--- a/x.txt\n+++ b/x.txt\n@@ -1,2 +1,3 @@\n a\n+b\n c\n'
const STATUS = `1 .M N... 100644 100644 100644 ${H} ${H} x.txt\0? u.txt\0`

function recorder(): { run: (args: string[], opts?: Call['opts']) => Promise<GitResult>; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    run: async (args, opts) => {
      calls.push({ args, opts })
      if (args.includes('status')) return { ok: true, stdout: STATUS, stderr: '' }
      if (args.includes('diff')) return { ok: true, stdout: DIFF, stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    },
  }
}

/** The calls that change something: everything but the reads a write makes first. */
const writesOf = (calls: Call[]): Call[] => calls.filter((c) => !['status', 'diff', 'rev-parse'].some((w) => c.args.includes(w)))

function expectWrite(c: Call, paths?: string[]): void {
  expect(c.args[0]).toBe('--literal-pathspecs')
  expect(c.opts?.timeoutMs).toBe(GIT_WRITE_TIMEOUT_MS)
  if (paths) expect(c.args.slice(c.args.indexOf('--'))).toEqual(['--', ...paths])
}

describe('the git the Git panel writes with', () => {
  it('stages and unstages paths after --', async () => {
    const r = recorder()
    await stage('C:/repo', ['-n.txt', 'b c.txt'], r.run)
    await unstage('C:/repo', ['-n.txt'], r.run)
    const [s, u] = writesOf(r.calls)
    expectWrite(s, ['-n.txt', 'b c.txt'])
    expect(s.args).toContain('add')
    expectWrite(u, ['-n.txt'])
    expect(u.args).toEqual(expect.arrayContaining(['restore', '--staged']))
  })

  it('discards a tracked path with restore --worktree after --', async () => {
    const r = recorder()
    await discard('C:/repo', ['x.txt', 'u.txt'], async () => {}, r.run)
    const [d] = writesOf(r.calls)
    expectWrite(d, ['x.txt'])
    expect(d.args).toEqual(expect.arrayContaining(['restore', '--worktree']))
    expect(writesOf(r.calls)).toHaveLength(1)
  })

  it('applies picked lines from a patch file', async () => {
    const r = recorder()
    expect(await applyLines('C:/repo', { path: 'x.txt', side: 'working', shown: DIFF, rows: [6], action: 'stage' }, r.run)).toEqual({ ok: true })
    const [a] = writesOf(r.calls)
    expectWrite(a)
    expect(a.args).toEqual(expect.arrayContaining(['apply', '--cached', '--whitespace=nowarn']))
    expect(a.args).not.toContain('-R')
  })

  it('commits from a message file, never -m', async () => {
    const r = recorder()
    await commit('C:/repo', { message: 'm', amend: true }, r.run)
    const [c] = writesOf(r.calls)
    expectWrite(c)
    expect(c.args).toEqual(expect.arrayContaining(['commit', '-F', '--amend']))
    expect(c.args).not.toContain('-m')
  })
})
