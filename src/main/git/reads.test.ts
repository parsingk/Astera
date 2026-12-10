// The Git panel's reads against real git on temp repositories: history pages, status, refs, a commit's detail and the
// three kinds of diff, with paths as written, an empty repository, someone else's index.lock and a person's config
// that changes git's output.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo, tempDir, addOrigin } from '../../core/worktrees/testRepo'
import { repoTop, readStatus, readLogPage, readRefs, readCommitDetail, readStashDetail, readDiff, addedFileDiff, readWorkTrees, readAmendInfo, readPullRebase, readOperation, readLeaving } from './reads'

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
  it('reads the history newest first', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, 'a.txt', '1\n')
    commit(repo, 'second')
    await write(repo, 'a.txt', '2\n')
    commit(repo, 'third')
    const page = (await readLogPage(repo, { skip: 0, scope: 'all' }))!
    expect(page.more).toBe(false)
    expect(page.rows.map((r) => r.subject)).toEqual(['third', 'second', 'init'])
    expect(page.rows[0].parents[0]).toBe(page.rows[1].hash)
    expect(page.rows[1].parents[0]).toBe(page.rows[2].hash)
    expect(page.rows[2].parents).toEqual([])
    expect(page.rows[0].refs).toContainEqual({ kind: 'branch', name: 'main', current: true })
    const older = (await readLogPage(repo, { skip: 1, scope: 'all' }))!
    expect(older.rows.map((r) => r.subject)).toEqual(['second', 'init'])
  })

  it('reads an empty repository as no rows', async () => {
    const repo = await tempDir('astera-gp-empty-')
    gitSync(repo, ['init', '-q', '-b', 'main'])
    expect(await readLogPage(repo, { skip: 0, scope: 'all' })).toEqual({ rows: [], more: false })
    const status = (await readStatus(repo))!
    expect(status.head).toBeNull()
    expect(status.branch).toBe('main')
    expect(await readRefs(repo)).toEqual({ branches: [], remotes: [], tags: [], stashes: [] })
  })

  it('readRefs marks a merged branch merged and an unmerged one not, and an unborn HEAD merges nothing', async () => {
    const repo = await makeRepo('astera-gp-')
    gitSync(repo, ['branch', 'old'])
    gitSync(repo, ['checkout', '-q', '-b', 'side'])
    await write(repo, 's.txt', 's')
    commit(repo, 'side work')
    gitSync(repo, ['checkout', '-q', 'main'])
    const refs = (await readRefs(repo))!
    expect(refs.branches.map((b) => [b.name, b.merged])).toEqual([['main', true], ['old', true], ['side', false]])
    gitSync(repo, ['checkout', '-q', '--orphan', 'fresh'])
    expect((await readRefs(repo))!.branches.every((b) => !b.merged)).toBe(true)
  })

  it('readRefs marks a merged branch merged when a tag has the same name', async () => {
    const repo = await makeRepo('astera-gp-')
    gitSync(repo, ['branch', 'twin'])
    gitSync(repo, ['tag', 'twin'])
    expect((await readRefs(repo))!.branches.find((b) => b.name === 'twin')!.merged).toBe(true)
  })

  it('readRefs leaves out remote-tracking refs of a remote that is not configured', async () => {
    const repo = await makeRepo('astera-gp-')
    await addOrigin(repo)
    gitSync(repo, ['update-ref', 'refs/remotes/gone/main', 'HEAD'])
    expect((await readRefs(repo))!.remotes.map((r) => r.name)).toEqual(['origin'])
  })

  it('readRefs lists a remote added with git remote add and never fetched', async () => {
    const repo = await makeRepo('astera-gp-')
    await addOrigin(repo)
    gitSync(repo, ['remote', 'add', 'mirror', 'https://example.invalid/m.git'])
    const refs = (await readRefs(repo))!
    expect(refs.remotes.map((r) => r.name)).toEqual(['mirror', 'origin'])
    expect(refs.remotes.find((r) => r.name === 'mirror')!.branches).toEqual([])
    expect(refs.remotes.find((r) => r.name === 'origin')!.branches.map((b) => b.name)).toEqual(['main'])
  })

  it('readRefs gives each remote its URL, the first when it has two, and a name with dots in it', async () => {
    const repo = await makeRepo('astera-gp-')
    gitSync(repo, ['remote', 'add', 'mirror', 'https://example.invalid/m.git'])
    gitSync(repo, ['config', '--add', 'remote.mirror.url', 'https://example.invalid/second.git'])
    gitSync(repo, ['remote', 'add', 'up.stream', 'git@example.invalid:u.git'])
    const refs = (await readRefs(repo))!
    expect(refs.remotes.map((r) => [r.name, r.url])).toEqual([
      ['mirror', 'https://example.invalid/m.git'],
      ['up.stream', 'git@example.invalid:u.git'],
    ])
  })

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

  it('reads all branches from an orphan branch, which has no commit of its own yet', async () => {
    const repo = await makeRepo('astera-gp-')
    gitSync(repo, ['checkout', '-q', '--orphan', 'fresh'])
    const all = (await readLogPage(repo, { skip: 0, scope: 'all' }))!
    expect(all.rows.map((r) => r.subject)).toEqual(['init'])
    expect(await readLogPage(repo, { skip: 0, scope: 'current' })).toEqual({ rows: [], more: false })
  })

  it('shows a Korean, spaced, quoted path as written', async () => {
    const repo = await makeRepo('astera-gp-')
    // Windows refuses a double quote in a file name; a single quote there, the double quote elsewhere.
    const name = process.platform === 'win32' ? "한글 파일 'q'.txt" : '한글 파일 "q".txt'
    await write(repo, name, 'one\n')
    commit(repo, 'add it')
    const detail = (await readCommitDetail(repo, head(repo)))!
    expect(detail.files.map((f) => f.path)).toEqual([name])
    await write(repo, name, 'one\ntwo\n')
    const status = (await readStatus(repo))!
    expect(status.entries).toEqual([{ path: name, index: null, worktree: 'modified' }])
    const diff = (await readDiff({ root: repo, side: 'working', path: name }))!
    expect(diff.diff).toContain('\n+two\n')
    expect(diff.binary).toBe(false)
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

  it('reads a root commit against the empty tree', async () => {
    const repo = await makeRepo('astera-gp-')
    const root = gitSync(repo, ['rev-list', '--max-parents=0', 'HEAD'])
    const detail = (await readCommitDetail(repo, root))!
    expect(detail.parents).toEqual([])
    expect(detail.message).toBe('init')
    expect(detail.files).toEqual([expect.objectContaining({ path: 'f.txt', status: 'added' })])
    expect(detail.total).toBe(1)
    const diff = (await readDiff({ root: repo, side: { commit: root }, path: 'f.txt' }))!
    expect(diff.diff).toContain('+x')
  })

  it('reads a renamed file in a commit with its old path', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, 'a.txt', 'one\ntwo\nthree\nfour\n')
    commit(repo, 'a')
    gitSync(repo, ['mv', 'a.txt', 'b.txt'])
    commit(repo, 'move')
    const detail = (await readCommitDetail(repo, head(repo)))!
    expect(detail.files[0]).toMatchObject({ status: 'renamed', path: 'b.txt', oldPath: 'a.txt' })
  })

  it('reads a detached HEAD from real git: no branch in the status, HEAD alone on its row', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, 'a.txt', '1' + LF)
    commit(repo, 'second')
    const first = gitSync(repo, ['rev-parse', 'HEAD~1'])
    gitSync(repo, ['checkout', '-q', '--detach', first])
    const status = (await readStatus(repo))!
    expect(status.branch).toBeNull()
    expect(status.head).toBe(first)
    const page = (await readLogPage(repo, { skip: 0, scope: 'current' }))!
    expect(page.rows.map((r) => r.subject)).toEqual(['init'])
    expect(page.rows[0].refs).toContainEqual({ kind: 'head', name: 'HEAD' })
    const all = (await readLogPage(repo, { skip: 0, scope: 'all' }))!
    expect(all.rows.map((r) => r.subject)).toEqual(['second', 'init'])
  })

  it('reads an octopus merge from real git with all three parents', async () => {
    const repo = await makeRepo('astera-gp-')
    for (const b of ['b1', 'b2']) {
      gitSync(repo, ['checkout', '-q', '-b', b, 'main'])
      await write(repo, `${b}.txt`, b + LF)
      commit(repo, b)
    }
    gitSync(repo, ['checkout', '-q', 'main'])
    // main moves on too, or git leaves it out of the parents as an ancestor of both
    await write(repo, 'm.txt', 'm' + LF)
    commit(repo, 'main moves')
    gitSync(repo, ['merge', '-q', '--no-edit', 'b1', 'b2'])
    const top = (await readLogPage(repo, { skip: 0, scope: 'current' }))!.rows[0]
    expect(top.parents).toHaveLength(3)
    const detail = (await readCommitDetail(repo, top.hash))!
    expect(detail.parents).toHaveLength(3)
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

  it('reads a Korean subject as written when the person set git log to another encoding', async () => {
    const repo = await makeRepo('astera-gp-')
    gitSync(repo, ['config', 'i18n.logOutputEncoding', 'cp949'])
    await write(repo, 'k.txt', 'k' + LF)
    commit(repo, '한글 제목')
    const top = (await readLogPage(repo, { skip: 0, scope: 'current' }))!.rows[0]
    expect(top.subject).toBe('한글 제목')
    expect((await readCommitDetail(repo, top.hash))!.message).toBe('한글 제목')
  })

  it('reads branches, remotes, tags and stashes', async () => {
    const repo = await makeRepo('astera-gp-')
    await addOrigin(repo)
    gitSync(repo, ['tag', '-a', 'v1', '-m', 'one'])
    gitSync(repo, ['branch', 'feat/x'])
    await write(repo, 'f.txt', 'changed\n')
    gitSync(repo, ['stash', 'push', '-m', 'keep this'])
    const refs = (await readRefs(repo))!
    expect(refs.branches.map((b) => [b.name, b.current, b.upstream, b.ahead, b.behind])).toEqual([
      ['feat/x', false, null, null, null],
      ['main', true, 'origin/main', 0, 0],
    ])
    expect(refs.remotes).toEqual([{ name: 'origin', url: gitSync(repo, ['config', '--get', 'remote.origin.url']), branches: [{ name: 'main', tip: head(repo) }] }])
    expect(refs.tags).toEqual([{ name: 'v1', tip: head(repo) }])
    expect(refs.stashes).toEqual([{ ref: 'stash@{0}', hash: gitSync(repo, ['rev-parse', 'stash@{0}']), message: 'On main: keep this' }])
  })

  it('reads a stash with its tracked changes and its untracked files apart', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, 'a.txt', 'one\n')
    commit(repo, 'a')
    await write(repo, 'a.txt', 'two\n')
    await write(repo, 'new.txt', 'new\n')
    gitSync(repo, ['stash', 'push', '-u', '-m', 'keep'])
    const hash = gitSync(repo, ['rev-parse', 'stash@{0}'])
    const d = (await readStashDetail(repo, hash))!
    expect(d.hash).toBe(hash)
    expect(d.base).toBe(head(repo))
    expect(d.message).toBe('On main: keep'); expect(d.author).toBe('Test User')
    expect(d.files.map((f) => [f.path, f.status])).toEqual([['a.txt', 'modified']])
    expect(d.total).toBe(1)
    expect(d.untracked!.commit).toBe(gitSync(repo, ['rev-parse', 'stash@{0}^3']))
    expect(d.untracked!.files.map((f) => [f.path, f.status])).toEqual([['new.txt', 'added']])
    const diff = await readDiff({ root: repo, side: { commit: d.untracked!.commit }, path: 'new.txt' })
    expect(diff!.diff).toContain('+new')
    const tracked = await readDiff({ root: repo, side: { commit: hash }, path: 'a.txt' })
    expect(tracked!.diff).toContain('+two')
  })

  it('a stash saved without untracked files has none', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, 'a.txt', 'one\n')
    commit(repo, 'a')
    await write(repo, 'a.txt', 'two\n')
    gitSync(repo, ['stash', 'push', '-m', 'keep'])
    const d = (await readStashDetail(repo, gitSync(repo, ['rev-parse', 'stash@{0}'])))!
    expect(d.untracked).toBeNull()
    expect(d.files.map((f) => f.path)).toEqual(['a.txt'])
  })

  it('answers null for a commit that is not a stash', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, 'a.txt', 'one\n')
    commit(repo, 'a')
    expect(await readStashDetail(repo, head(repo))).toBeNull()
  })

  it('reads work while index.lock exists', async () => {
    const repo = await makeRepo('astera-gp-')
    await write(repo, 'f.txt', 'edited\n')
    const lock = path.join(repo, '.git', 'index.lock')
    await fs.writeFile(lock, '')
    expect(await readStatus(repo)).not.toBeNull()
    expect(await readLogPage(repo, { skip: 0, scope: 'all' })).not.toBeNull()
    expect(await readRefs(repo)).not.toBeNull()
    expect((await readDiff({ root: repo, side: 'working', path: 'f.txt' }))!.diff).toContain('+edited')
    expect((await readDiff({ root: repo, side: 'staged', path: 'f.txt' }))).not.toBeNull()
    await expect(fs.stat(lock)).resolves.toBeDefined()
  })

  it("ignores the person's output settings", async () => {
    const repo = await makeRepo('astera-gp-')
    gitSync(repo, ['config', 'log.showSignature', 'true'])
    gitSync(repo, ['config', 'color.ui', 'always'])
    gitSync(repo, ['config', 'diff.noprefix', 'true'])
    gitSync(repo, ['config', 'diff.external', 'astera-no-such-tool'])
    gitSync(repo, ['config', 'log.abbrevCommit', 'true'])
    await write(repo, 'f.txt', 'edited\n')
    const page = (await readLogPage(repo, { skip: 0, scope: 'current' }))!
    expect(page.rows[0].hash).toMatch(/^[0-9a-f]{40}$/)
    expect(page.rows[0].subject).toBe('init')
    const diff = (await readDiff({ root: repo, side: 'working', path: 'f.txt' }))!
    expect(diff.diff).toMatch(/^@@ /m)
    expect(diff.diff).not.toContain(String.fromCharCode(27))
    const detail = (await readCommitDetail(repo, page.rows[0].hash))!
    expect(detail.message).toBe('init')
  })

  it('finds the top level from a subfolder', async () => {
    const repo = await makeRepo('astera-gp-')
    await fs.mkdir(path.join(repo, 'sub'))
    expect(await repoTop(path.join(repo, 'sub'))).toBe(repo)
    const plain = await tempDir('astera-gp-plain-')
    expect(await repoTop(plain)).toBeNull()
  })

  it('lists the work trees with the main one first', async () => {
    const repo = await makeRepo('astera-gp-')
    const other = path.join(await tempDir('astera-gp-wt-'), 'linked')
    gitSync(repo, ['worktree', 'add', '-q', '-b', 'side', other])
    const trees = (await readWorkTrees(repo))!
    expect(trees).toEqual([
      { path: repo, branch: 'main', main: true },
      { path: other, branch: 'side', main: false },
    ])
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

  it('counts the commits a reset takes off the branch', async () => {
    const repo = await makeRepo('astera-gp-op-')
    const base = head(repo)
    await write(repo, 'a.txt', '1\n')
    commit(repo, 'one')
    await write(repo, 'a.txt', '2\n')
    commit(repo, 'two')
    expect(await readLeaving(repo, base)).toEqual({ commits: 2, untracked: [] })
    expect(await readLeaving(repo, head(repo))).toEqual({ commits: 0, untracked: [] })
  })

  it('lists the untracked files a hard reset would write over', async () => {
    const repo = await makeRepo('astera-gp-op-')
    await write(repo, 'x.txt', 'tracked\n')
    commit(repo, 'add x')
    const target = head(repo)
    gitSync(repo, ['rm', '-q', 'x.txt'])
    commit(repo, 'remove x')
    await write(repo, 'x.txt', 'mine, untracked\n')
    await write(repo, 'y.txt', 'untracked, not in the target\n')
    expect(await readLeaving(repo, target)).toEqual({ commits: 1, untracked: ['x.txt'] })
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
