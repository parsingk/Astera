// The Git panel's reads against real git on temp repositories: history pages, status, refs, a commit's detail and the
// three kinds of diff, with paths as written, an empty repository, someone else's index.lock and a person's config
// that changes git's output.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo, tempDir, addOrigin } from '../worktrees/testRepo'
import { repoTop, readStatus, readPullRebase, readOperation, readDiff, addedFileDiff, readAmendInfo } from './reads'

const CR = String.fromCharCode(13)
const LF = String.fromCharCode(10)
const write = (repo: string, rel: string, text: string): Promise<void> =>
  fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true }).then(() => fs.writeFile(path.join(repo, rel), text))
const commit = (repo: string, msg: string): void => {
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-q', '-m', msg])
}
const head = (repo: string): string => gitSync(repo, ['rev-parse', 'HEAD'])

describe('Git panel reads', { timeout: 30_000 }, () => {

  it('readPullRebase reads merges and true as rebase, false and unset as merge', async () => {
    const repo = await makeRepo('astera-gp-')
    expect(await readPullRebase(repo)).toBe(false)
    for (const [v, want] of [['merges', true], ['true', true], ['false', false], ['no', false], ['off', false], ['0', false], ['FALSE', false]] as const) {
      gitSync(repo, ['config', 'pull.rebase', v])
      expect(await readPullRebase(repo), v).toBe(want)
    }
  })

  it('readPullRebase takes branch.<name>.rebase of the current branch over pull.rebase, as git pull does', async () => {
    const repo = await makeRepo('astera-gp-')
    gitSync(repo, ['config', 'pull.rebase', 'false'])
    gitSync(repo, ['config', 'branch.main.rebase', 'true'])
    expect(await readPullRebase(repo)).toBe(true)
    gitSync(repo, ['config', 'pull.rebase', 'true'])
    gitSync(repo, ['config', 'branch.main.rebase', 'false'])
    expect(await readPullRebase(repo)).toBe(false)
    gitSync(repo, ['checkout', '-q', '-b', 'other'])
    expect(await readPullRebase(repo)).toBe(true)
  })

  it('reads the staged and working sides apart', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, 'f.txt', 'x\nfirst\n')
    gitSync(repo, ['add', 'f.txt'])
    await write(repo, 'f.txt', 'x\nfirst\nsecond\n')
    const staged = (await readDiff({ root: repo, side: 'staged', path: 'f.txt' }))!
    const working = (await readDiff({ root: repo, side: 'working', path: 'f.txt' }))!
    expect(staged.diff).toContain('+first')
    expect(staged.diff).not.toContain('+second')
    expect(working.diff).toContain('+second')
    expect(working.diff).not.toContain('+first')
  })

  it('reads an untracked file as all added', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, 'new/n.txt', 'a\nb\n')
    const out = (await readDiff({ root: repo, side: 'working', path: 'new/n.txt' }))!
    expect(out.diff.split('\n')).toEqual(['@@ -0,0 +1,2 @@', '+a', '+b', ''])
    expect(out.truncated).toBe(false)
    expect(out.binary).toBe(false)
  })

  it('reads a repository inside the work tree as a folder, never as a failed read', async () => {
    const repo = await makeRepo('astera-gp-')
    const nested = path.join(repo, 'nested')
    await fs.mkdir(nested)
    gitSync(nested, ['init', '-q', '-b', 'main'])
    // A new repository has no user config; without it the commit fails where git has no global identity (CI)
    gitSync(nested, ['config', 'user.email', 't@t.com'])
    gitSync(nested, ['config', 'user.name', 'Test User'])
    await write(nested, 'x.txt', 'x' + LF)
    commit(nested, 'inner')
    const status = (await readStatus(repo))!
    expect(status.entries.map((e) => e.path)).toEqual(['nested/'])
    expect(await readDiff({ root: repo, side: 'working', path: 'nested/' })).toEqual({ diff: '', truncated: false, binary: false, folder: true })
  })

  it('reads an untracked binary file as binary', async () => {
    const repo = await makeRepo('astera-gp-')
    await fs.writeFile(path.join(repo, 'b.bin'), Buffer.from([1, 0, 2, 3]))
    const out = (await readDiff({ root: repo, side: 'working', path: 'b.bin' }))!
    expect(out).toEqual({ diff: '', truncated: false, binary: true })
  })

  it.skipIf(process.platform === 'win32')('reads an untracked link as its target, never the file it points at', async () => {
    const repo = await makeRepo('astera-gp-')
    const outside = await tempDir('astera-gp-outside-')
    await fs.writeFile(path.join(outside, 'secret.txt'), 'secret\n')
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(repo, 'link'))
    const out = (await readDiff({ root: repo, side: 'working', path: 'link' }))!
    expect(out.diff).not.toContain('secret\n+')
    expect(out.diff).toContain('+' + path.join(outside, 'secret.txt'))
  })

  it('never reads an ignored file or a file inside .git as an untracked one', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, '.gitignore', '.env\n')
    await write(repo, '.env', 'TOKEN=secret\n')
    const empty = { diff: '', truncated: false, binary: false }
    expect(await readDiff({ root: repo, side: 'working', path: '.env' })).toEqual(empty)
    expect(await readDiff({ root: repo, side: 'working', path: '.git/config' })).toEqual(empty)
  })

  it('says a working file that no longer differs has an empty diff', async () => {
    const repo = await makeRepo('astera-gp-')
    expect(await readDiff({ root: repo, side: 'working', path: 'f.txt' })).toEqual({ diff: '', truncated: false, binary: false })
  })

  it('reads a CRLF file\'s working diff with its carriage returns kept', async () => {
    const repo = await makeRepo('astera-gp-')
    gitSync(repo, ['config', 'core.autocrlf', 'false'])
    await write(repo, 'w.txt', 'a' + CR + LF + 'b' + CR + LF)
    commit(repo, 'crlf')
    await write(repo, 'w.txt', 'a' + CR + LF + 'c' + CR + LF)
    const out = (await readDiff({ root: repo, side: 'working', path: 'w.txt' }))!
    expect(out.diff.split(LF)).toContain('-b' + CR)
    expect(out.diff.split(LF)).toContain('+c' + CR)
  })

  it('finds the top level from a subfolder', async () => {
    const repo = await makeRepo('astera-gp-')
    await fs.mkdir(path.join(repo, 'sub'))
    expect(await repoTop(path.join(repo, 'sub'))).toBe(repo)
    const plain = await tempDir('astera-gp-plain-')
    expect(await repoTop(plain)).toBeNull()
  })
})

/** a.txt is "base" on both, then "feature" on branch feature and "main" on main, which is checked out. No editor. */
async function conflictRepo(): Promise<string> {
  const repo = await makeRepo('astera-gp-op-')
  gitSync(repo, ['config', 'core.editor', 'false'])
  gitSync(repo, ['config', 'sequence.editor', 'false'])
  await write(repo, 'a.txt', 'base\n')
  commit(repo, 'base')
  gitSync(repo, ['switch', '-q', '-c', 'feature'])
  await write(repo, 'a.txt', 'feature\n')
  commit(repo, 'feature change')
  gitSync(repo, ['switch', '-q', 'main'])
  await write(repo, 'a.txt', 'main\n')
  commit(repo, 'main change')
  return repo
}
/** A git command expected to stop (a conflict exits 1). */
const stops = (repo: string, args: string[]): void => {
  expect(() => gitSync(repo, args)).toThrow()
}

describe('Git panel operation reads', { timeout: 30_000 }, () => {
  it('reads a merge stopped on a conflict', async () => {
    const repo = await conflictRepo()
    expect(await readOperation(repo)).toBeNull()
    stops(repo, ['merge', 'feature'])
    expect(await readOperation(repo)).toEqual({ kind: 'merge' })
  })

  it('reads a rebase stopped on a conflict with its branch and step', async () => {
    const repo = await conflictRepo()
    gitSync(repo, ['switch', '-q', 'feature'])
    stops(repo, ['rebase', 'main'])
    expect(await readOperation(repo)).toEqual({ kind: 'rebase', branch: 'feature', step: 1, total: 1 })
  })

  it('reads a cherry-pick stopped on a conflict', async () => {
    const repo = await conflictRepo()
    stops(repo, ['cherry-pick', 'feature'])
    expect(await readOperation(repo)).toEqual({ kind: 'cherryPick', commit: gitSync(repo, ['rev-parse', 'feature']), empty: false })
  })

  it('reads a cherry-pick left with nothing to commit as empty', async () => {
    const repo = await conflictRepo()
    stops(repo, ['cherry-pick', 'feature'])
    gitSync(repo, ['checkout', '--ours', '--', 'a.txt'])
    gitSync(repo, ['add', '--', 'a.txt'])
    expect(await readOperation(repo)).toMatchObject({ kind: 'cherryPick', empty: true })
  })

  it('reads the operation of a linked worktree there and not in the main one', async () => {
    const repo = await conflictRepo()
    const second = path.join(await tempDir('astera-gp-op-wt-'), 'linked')
    gitSync(repo, ['worktree', 'add', '-q', '-b', 'other', second, 'main'])
    stops(second, ['merge', 'feature'])
    expect(await readOperation(second)).toEqual({ kind: 'merge' })
    expect(await readOperation(repo)).toBeNull()
  })
})

// Server Git writes (R2b Part 2): a project below its repository's top reads its own folder's status, with the branch
describe('readStatus with a pathspec', { timeout: 30_000 }, () => {
  it("lists that folder's entries and the branch", async () => {
    const r = await makeRepo('astera-gp-ps-')
    await write(r, 'sub/x.txt', 'x\n')
    await write(r, 'top.txt', 't\n')
    const s = await readStatus(r, undefined, { pathspec: 'sub' })
    expect(s?.entries.map((e) => e.path)).toEqual(['sub/x.txt'])
    expect(s?.branch).toBe(gitSync(r, ['symbolic-ref', '--short', 'HEAD']))
  })
})

describe('addedFileDiff', () => {
  it("keeps git's ends of lines", () => {
    expect(addedFileDiff('a' + CR + LF + 'b').split(LF)).toEqual(['@@ -0,0 +1,2 @@', '+a' + CR, '+b', '\\ No newline at end of file', ''])
  })

  it('counts one line for a single line with its newline', () => {
    expect(addedFileDiff('only\n')).toBe('@@ -0,0 +1 @@\n+only\n')
  })
})

describe('readAmendInfo', { timeout: 30_000 }, () => {
  it('is null before the first commit', async () => {
    const repo = await tempDir('astera-gp-amend-')
    gitSync(repo, ['init', '-q', '-b', 'main'])
    expect(await readAmendInfo(repo)).toBeNull()
  })

  it('says whether HEAD is already on its upstream', async () => {
    const repo = await makeRepo('astera-gp-amend-')
    expect(await readAmendInfo(repo)).toEqual({ message: 'init', upstream: null, pushed: false })
    await addOrigin(repo)
    expect(await readAmendInfo(repo)).toEqual({ message: 'init', upstream: 'origin/main', pushed: true })
    await write(repo, 'a.txt', '1\n')
    gitSync(repo, ['add', '-A'])
    gitSync(repo, ['commit', '-q', '-m', '둘째 줄까지\n\n본문'])
    expect(await readAmendInfo(repo)).toEqual({ message: '둘째 줄까지\n\n본문', upstream: 'origin/main', pushed: false })
  })
})
