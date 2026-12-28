import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git, listGitWorktrees } from './git'
import { makeRepo } from './testRepo'

// git stops a worktree listing at another worktree's admin file still empty (an add in another process is writing it,
// turns.ts); a moment later the file is whole. The listing reads again then, and only then.
const RACE = 'fatal: failed to read .git/worktrees/dup/commondir: No error'
const LISTED = 'worktree /r\nHEAD abc\nbranch refs/heads/main\n'

function runner(answers: { ok: boolean; stdout?: string; stderr?: string }[]): { run: typeof git; calls: () => number; opts: () => unknown[] } {
  let n = 0
  const seen: unknown[] = []
  const run = (async (_args: string[], opts?: unknown) => {
    seen.push(opts)
    const a = answers[Math.min(n, answers.length - 1)]
    n++
    return { ok: a.ok, stdout: a.stdout ?? '', stderr: a.stderr ?? '' }
  }) as unknown as typeof git
  return { run, calls: () => n, opts: () => seen }
}

describe('listGitWorktrees, another worktree half written', () => {
  it('reads again while git says it could not read a worktree admin file, and returns the listing', async () => {
    const r = runner([{ ok: false, stderr: RACE }, { ok: false, stderr: RACE }, { ok: true, stdout: LISTED }])
    expect(await listGitWorktrees('/r', r.run)).toEqual([{ path: '/r', branch: 'main', head: 'abc' }])
    expect(r.calls()).toBe(3)
  })

  it('does not read again for any other failure', async () => {
    const r = runner([{ ok: false, stderr: 'fatal: not a git repository' }])
    await expect(listGitWorktrees('/r', r.run)).rejects.toThrow(/GIT_REMOVE_FAILED/)
    expect(r.calls()).toBe(1)
  })

  it('gives up after a few reads when the file stays empty, and says why', async () => {
    const r = runner([{ ok: false, stderr: RACE }])
    await expect(listGitWorktrees('/r', r.run)).rejects.toThrow(/commondir/)
    expect(r.calls()).toBeGreaterThan(1)
    expect(r.calls()).toBeLessThanOrEqual(4)
  })

  // The race is told by git's English words. A git that speaks the person's language (a Mac in Korean answered
  // "…/commondir을(를) 읽는데 실패했습니다", the Mac check of 2026-11-30) never read again, so every listing is asked
  // for in English
  it('asks git for each listing in English, the words the race is told by', async () => {
    const r = runner([{ ok: false, stderr: RACE }, { ok: true, stdout: LISTED }])
    await listGitWorktrees('/r', r.run)
    expect(r.opts()).toEqual([
      { cwd: '/r', env: { LC_ALL: 'C' } },
      { cwd: '/r', env: { LC_ALL: 'C' } }
    ])
  })

  it('gives git the environment it is asked to, over its own', async () => {
    const r = await git(['var', 'GIT_AUTHOR_IDENT'], { env: { GIT_AUTHOR_NAME: 'r3-env-check', GIT_AUTHOR_EMAIL: 'r3@example.invalid' } })
    expect(r.ok).toBe(true)
    expect(r.stdout).toMatch(/^r3-env-check <r3@example\.invalid>/)
  })

  it("with real git, an empty admin file of another worktree fails the listing in git's words", async () => {
    const repo = await makeRepo('astera-wt-listrace-')
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'dup', path.join(repo, '..', path.basename(repo) + '-dup'), 'main'], { cwd: repo, windowsHide: true })
    await fs.writeFile(path.join(repo, '.git', 'worktrees', path.basename(repo) + '-dup', 'commondir'), '')
    await expect(listGitWorktrees(repo)).rejects.toThrow(/failed to read .*worktrees/)
  })
})
