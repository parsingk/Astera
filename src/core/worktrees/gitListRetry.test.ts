import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { listGitWorktrees, type git } from './git'
import { makeRepo } from './testRepo'

// git stops a worktree listing at another worktree's admin file still empty (an add in another process is writing it,
// turns.ts); a moment later the file is whole. The listing reads again then, and only then.
const RACE = 'fatal: failed to read .git/worktrees/dup/commondir: No error'
const LISTED = 'worktree /r\nHEAD abc\nbranch refs/heads/main\n'

function runner(answers: { ok: boolean; stdout?: string; stderr?: string }[]): { run: typeof git; calls: () => number } {
  let n = 0
  const run = (async () => {
    const a = answers[Math.min(n, answers.length - 1)]
    n++
    return { ok: a.ok, stdout: a.stdout ?? '', stderr: a.stderr ?? '' }
  }) as unknown as typeof git
  return { run, calls: () => n }
}

describe('listGitWorktrees, another worktree half written', () => {
  it('reads again while git says it could not read a worktree admin file, and returns the listing', async () => {
    const r = runner([{ ok: false, stderr: RACE }, { ok: false, stderr: RACE }, { ok: true, stdout: LISTED }])
    expect(await listGitWorktrees('/r', r.run)).toEqual([{ path: '/r', branch: 'main' }])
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

  it("with real git, an empty admin file of another worktree fails the listing in git's words", async () => {
    const repo = await makeRepo('astera-wt-listrace-')
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'dup', path.join(repo, '..', path.basename(repo) + '-dup'), 'main'], { cwd: repo, windowsHide: true })
    await fs.writeFile(path.join(repo, '.git', 'worktrees', path.basename(repo) + '-dup', 'commondir'), '')
    await expect(listGitWorktrees(repo)).rejects.toThrow(/failed to read .*worktrees/)
  })
})
