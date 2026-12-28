import { describe, it, expect, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { makeRepo, gitSync, tempDir } from '../../worktrees/testRepo'
import { git } from '../../worktrees/git'
import { lackingEnds, startCommit, StartRefused, type StartGitContext } from './startCommit'

let repo: string, side: string, logs: string[]
beforeEach(async () => {
  repo = await makeRepo('astera-start-')
  side = await tempDir('astera-start-wt-')
  logs = []
})
const ctx = (over: Partial<StartGitContext> = {}): StartGitContext => {
  const own = logs
  return { log: (m) => void own.push(m), ...over }
}
const head = (dir: string, ref = 'HEAD'): string => gitSync(dir, ['rev-parse', ref])
const commit = async (dir: string, file: string, body: string): Promise<string> => {
  await fs.writeFile(path.join(dir, file), body)
  gitSync(dir, ['add', file])
  gitSync(dir, ['commit', '-m', `${file}: ${body}`])
  return head(dir)
}
/** A worktree on a branch of its name, forked from `from`, with one commit of its own. */
const worked = async (name: string, o: { from?: string; file?: string; body?: string } = {}): Promise<string> => {
  const wt = path.join(side, name)
  gitSync(repo, ['worktree', 'add', '-b', name, wt, o.from ?? 'HEAD'])
  await commit(wt, o.file ?? `${name}.txt`, o.body ?? name)
  return wt
}
const refusal = async (p: Promise<unknown>): Promise<StartRefused> => {
  const e = await p.then(
    () => null,
    (err: unknown) => err
  )
  expect(e).toBeInstanceOf(StartRefused)
  return e as StartRefused
}

// Real git on temp repositories, several processes a case
describe('the commit a task starts from', { timeout: 60_000 }, () => {
  it("is the root's head when there is nothing to bring", async () => {
    expect(await startCommit({ root: repo, paths: [] }, ctx())).toBe(head(repo))
    const wt = await worked('a')
    gitSync(repo, ['merge', '--no-edit', 'a'])
    expect(await startCommit({ root: repo, paths: [wt] }, ctx())).toBe(head(repo))
  })

  it("is the dependency's own commit when it contains the head", async () => {
    const wt = await worked('a')
    expect(await startCommit({ root: repo, paths: [wt] }, ctx())).toBe(head(wt))
  })

  it('joins two dependencies without touching a folder', async () => {
    const [a, b] = [await worked('a'), await worked('b')]
    const before = head(repo)
    const at = await startCommit({ root: repo, paths: [a, b] }, ctx())
    expect(gitSync(repo, ['show', `${at}:a.txt`])).toBe('a')
    expect(gitSync(repo, ['show', `${at}:b.txt`])).toBe('b')
    for (const dir of [repo, a, b]) expect(gitSync(dir, ['status', '--porcelain'])).toBe('')
    expect(head(repo)).toBe(before)
    // Both ends are ancestors, so a later merge of either finds nothing to do
    gitSync(repo, ['merge-base', '--is-ancestor', 'a', at])
    gitSync(repo, ['merge-base', '--is-ancestor', 'b', at])
  })

  it('takes one end for a chain', async () => {
    const a = await worked('a')
    const b = await worked('b', { from: 'a' })
    expect(await lackingEnds({ root: repo, paths: [a, b] }, ctx())).toEqual([{ path: b, branch: 'b', commit: head(b) }])
    expect(await lackingEnds({ root: repo, paths: [b, a] }, ctx())).toEqual([{ path: b, branch: 'b', commit: head(b) }])
    expect(await startCommit({ root: repo, paths: [a, b] }, ctx())).toBe(head(b))
  })

  it('names one of two folders that stand on the same commit', async () => {
    const a = await worked('a')
    const again = path.join(side, 'again')
    gitSync(repo, ['worktree', 'add', '-b', 'again', again, 'a'])
    expect(await lackingEnds({ root: repo, paths: [a, again] }, ctx())).toEqual([{ path: a, branch: 'a', commit: head(a) }])
  })

  it('skips a folder that is gone, one of another repository, and one that is no repository', async () => {
    const a = await worked('a')
    const other = await makeRepo('astera-start-other-')
    const plain = await tempDir('astera-start-plain-')
    const gone = path.join(side, 'gone')
    expect(await startCommit({ root: repo, paths: [gone, other, plain, a] }, ctx())).toBe(head(a))
    for (const p of [gone, other, plain]) expect(logs.join('\n')).toContain(p)
  })

  it('takes the commits and leaves the uncommitted files', async () => {
    const a = await worked('a')
    await fs.writeFile(path.join(a, 'draft.txt'), 'draft')
    const at = await startCommit({ root: repo, paths: [a] }, ctx())
    expect(gitSync(repo, ['ls-tree', '--name-only', at]).split('\n')).toContain('a.txt')
    expect(gitSync(repo, ['ls-tree', '--name-only', at]).split('\n')).not.toContain('draft.txt')
  })

  it('takes a detached worktree by its commit', async () => {
    const a = await worked('a')
    gitSync(a, ['checkout', '--detach'])
    expect(await lackingEnds({ root: repo, paths: [a] }, ctx())).toEqual([{ path: a, branch: null, commit: head(a) }])
    expect(await startCommit({ root: repo, paths: [a] }, ctx())).toBe(head(a))
  })

  it('refuses a conflict and names the branches and the files', async () => {
    const a = await worked('a', { file: 'same.txt', body: 'one' })
    const b = await worked('b', { file: 'same.txt', body: 'two' })
    const before = [repo, a, b].map((d) => head(d))
    const e = await refusal(startCommit({ root: repo, paths: [a, b] }, ctx()))
    expect(e.code).toBe('START_CONFLICT')
    expect(e.message).toContain('same.txt')
    expect(e.message).toMatch(/\ba\b.*\bb\b/)
    expect([repo, a, b].map((d) => head(d))).toEqual(before)
    for (const dir of [repo, a, b]) expect(gitSync(dir, ['status', '--porcelain'])).toBe('')
  })

  it('refuses when git is too old to join, and does not ask its version for one end', async () => {
    const [a, b] = [await worked('a'), await worked('b')]
    let asked = 0
    const old = ctx({ gitAtLeast: async () => (asked++, false) })
    expect(await startCommit({ root: repo, paths: [a] }, old)).toBe(head(a))
    expect(asked).toBe(0)
    const e = await refusal(startCommit({ root: repo, paths: [a, b] }, old))
    expect(e.code).toBe('START_CONFLICT')
    expect(e.message).toContain('2.38')
  })

  it('refuses a folder that does not answer, and runs no git in it', async () => {
    const a = await worked('a')
    const ranIn: (string | undefined)[] = []
    const e = await refusal(
      startCommit(
        { root: repo, paths: [a] },
        ctx({ presence: async (p) => (p === a ? 'unreachable' : 'present'), git: (args, o) => (ranIn.push(o?.cwd), git(args, o)) })
      )
    )
    expect(e.code).toBe('START_UNREADABLE')
    expect(e.message).toContain(a)
    expect(ranIn).not.toContain(a)
  })

  it("refuses with git's words when no joining commit can be made", async () => {
    const [a, b] = [await worked('a'), await worked('b')]
    const e = await refusal(
      startCommit(
        { root: repo, paths: [a, b] },
        ctx({
          git: async (args, o) =>
            args[0] === 'commit-tree' ? { ok: false, stdout: '', stderr: 'Author identity unknown', exitCode: 128 } : git(args, o)
        })
      )
    )
    expect(e.code).toBe('START_UNREADABLE')
    expect(e.message).toContain('Author identity unknown')
  })

  it('refuses when git does not say whether one contains the other, rather than taking it for a no', async () => {
    const a = await worked('a')
    const e = await refusal(
      startCommit(
        { root: repo, paths: [a] },
        ctx({ git: async (args, o) => (args[0] === 'merge-base' ? { ok: false, stdout: '', stderr: 'boom', timedOut: true } : git(args, o)) })
      )
    )
    expect(e.code).toBe('START_UNREADABLE')
  })
})
