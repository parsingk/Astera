// The Git panel's search, file history and compare against real git on temp repositories (design §10): text found as
// typed, a hash prefix only where it names a commit in scope, renames followed, two commits compared.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo } from '../../core/worktrees/testRepo'
import { readDiff } from './reads'
import { readBlame, readCompare, readFileHistory, searchCommits } from './history'

const write = (repo: string, rel: string, text: string): Promise<void> => fs.writeFile(path.join(repo, rel), text)
const subjects = (rows: { subject: string }[]): string[] => rows.map((r) => r.subject).sort()

async function repo(): Promise<string> {
  const r = await makeRepo('astera-gph-')
  gitSync(r, ['config', 'core.autocrlf', 'false'])
  return r
}
async function commitFile(r: string, rel: string, text: string, message: string, author?: string): Promise<string> {
  await write(r, rel, text)
  gitSync(r, ['add', '-A'])
  gitSync(r, [...(author ? ['-c', `user.name=${author}`] : []), 'commit', '-q', '-m', message])
  return gitSync(r, ['rev-parse', 'HEAD'])
}

describe('searchCommits', { timeout: 60_000 }, () => {
  it('finds by message, author and hash prefix in one search, case ignored', async () => {
    const r = await repo()
    await commitFile(r, 'a.txt', '1\n', 'Catalog search')
    await commitFile(r, 'a.txt', '2\n', 'other', 'Catalina')
    const third = await commitFile(r, 'a.txt', '3\n', 'third')
    const byText = (await searchCommits(r, { text: 'CATAL', content: false, scope: 'all' }))!
    expect(subjects(byText.rows)).toEqual(['Catalog search', 'other'])
    expect(byText.capped).toBe(false)
    const byHash = (await searchCommits(r, { text: third.slice(0, 7).toUpperCase(), content: false, scope: 'all' }))!
    expect(byHash.rows.map((x) => x.hash)).toEqual([third])
  })

  it('reads typed text literally, never as an option or a pattern', async () => {
    const r = await repo()
    await commitFile(r, 'a.txt', '1\n', 'use -n1 here')
    await commitFile(r, 'a.txt', '2\n', 'dot .* star')
    await commitFile(r, 'a.txt', '3\n', 'plain')
    expect(subjects((await searchCommits(r, { text: '-n1', content: false, scope: 'all' }))!.rows)).toEqual(['use -n1 here'])
    expect(subjects((await searchCommits(r, { text: '.*', content: false, scope: 'all' }))!.rows)).toEqual(['dot .* star'])
    expect(subjects((await searchCommits(r, { text: '[', content: false, scope: 'all' }))!.rows)).toEqual([])
  })

  it('finds a commit whose hash prefix is also a branch on another commit', async () => {
    const r = await repo()
    const first = await commitFile(r, 'a.txt', '1\n', 'one')
    await commitFile(r, 'a.txt', '2\n', 'two')
    const prefix = first.slice(0, 8)
    gitSync(r, ['branch', prefix])
    const found = (await searchCommits(r, { text: prefix, content: false, scope: 'all' }))!
    expect(found.rows.map((x) => x.hash)).toEqual([first])
  })

  it('lists no branch tip for a hash prefix that is a branch name', async () => {
    const r = await repo()
    await commitFile(r, 'a.txt', '1\n', 'one')
    gitSync(r, ['branch', 'beef'])
    const tip = gitSync(r, ['rev-parse', 'HEAD'])
    const found = (await searchCommits(r, { text: 'beef', content: false, scope: 'all' }))!
    expect(found.rows.map((x) => x.hash)).toEqual(tip.startsWith('beef') ? [tip] : [])
  })

  it('finds a commit that added or removed the text only when asked for content', async () => {
    const r = await repo()
    await commitFile(r, 'a.txt', 'hay needle hay\n', 'x')
    await commitFile(r, 'a.txt', 'hay\n', 'y')
    expect((await searchCommits(r, { text: 'NEEDLE', content: false, scope: 'all' }))!.rows).toEqual([])
    expect(subjects((await searchCommits(r, { text: 'NEEDLE', content: true, scope: 'all' }))!.rows)).toEqual(['x', 'y'])
  })

  it('keeps to the current branch in the current scope, by text and by hash', async () => {
    const r = await repo()
    await commitFile(r, 'a.txt', '1\n', 'base')
    gitSync(r, ['switch', '-q', '-c', 'other'])
    const only = await commitFile(r, 'b.txt', '1\n', 'only on other')
    gitSync(r, ['switch', '-q', 'main'])
    expect((await searchCommits(r, { text: 'only', content: false, scope: 'current' }))!.rows).toEqual([])
    expect(subjects((await searchCommits(r, { text: 'only', content: false, scope: 'all' }))!.rows)).toEqual(['only on other'])
    expect((await searchCommits(r, { text: only.slice(0, 8), content: false, scope: 'current' }))!.rows).toEqual([])
    expect((await searchCommits(r, { text: only.slice(0, 8), content: false, scope: 'all' }))!.rows.map((x) => x.hash)).toEqual([only])
  })
})

describe('readFileHistory', { timeout: 60_000 }, () => {
  it('follows a file across two renames and names the old paths', async () => {
    const r = await repo()
    const c1 = await commitFile(r, 'a.txt', 'one\ntwo\nthree\nfour\n', 'add a')
    await commitFile(r, 'other.txt', 'x\n', 'unrelated')
    const c2 = await commitFile(r, 'a.txt', 'one\ntwo\nthree\nfour\nfive\n', 'edit a')
    gitSync(r, ['mv', 'a.txt', 'b.txt'])
    gitSync(r, ['commit', '-q', '-m', 'a to b'])
    const c3 = gitSync(r, ['rev-parse', 'HEAD'])
    gitSync(r, ['mv', 'b.txt', 'c.txt'])
    gitSync(r, ['commit', '-q', '-m', 'b to c'])
    const c4 = gitSync(r, ['rev-parse', 'HEAD'])
    const h = (await readFileHistory(r, { path: 'c.txt', scope: 'all' }))!
    expect(h.rows.map((x) => x.subject)).toEqual(['b to c', 'a to b', 'edit a', 'add a'])
    // Then deleted: its history reads from the deletion back through both renames
    gitSync(r, ['rm', '-q', 'c.txt'])
    gitSync(r, ['commit', '-q', '-m', 'drop c'])
    const gone = (await readFileHistory(r, { path: 'c.txt', scope: 'all' }))!
    expect(gone.rows.map((x) => x.subject)).toEqual(['drop c', 'b to c', 'a to b', 'edit a', 'add a'])
    expect(h.paths[c4]).toEqual({ path: 'c.txt', oldPath: 'b.txt' })
    expect(h.paths[c3]).toEqual({ path: 'b.txt', oldPath: 'a.txt' })
    expect(h.paths[c2]).toEqual({ path: 'a.txt' })
    expect(h.paths[c1]).toEqual({ path: 'a.txt' })
    expect(h.capped).toBe(false)
  })

  it('reads a path git would read as a pattern literally', async () => {
    const r = await repo()
    // Different contents: --follow takes a file added with another's exact content for a copy of it
    await commitFile(r, 'a.txt', 'plain\n', 'plain a')
    await commitFile(r, '[ab].txt', 'bracketed\n', 'bracketed')
    const h = (await readFileHistory(r, { path: '[ab].txt', scope: 'all' }))!
    expect(h.rows.map((x) => x.subject)).toEqual(['bracketed'])
  })
})

describe('readCompare', { timeout: 60_000 }, () => {
  it('lists what changed from one commit to another, and the diff between them reads', async () => {
    const r = await repo()
    const c1 = await commitFile(r, 'a.txt', 'one\n', 'c1')
    await commitFile(r, 'a.txt', 'two\n', 'c2')
    await write(r, 'b.txt', 'new\n')
    const c3 = await commitFile(r, 'a.txt', 'three\n', 'c3')
    const c = (await readCompare(r, { from: c1, to: c3 }))!
    expect(c.from).toBe(c1)
    expect(c.to).toBe(c3)
    expect(c.files.map((f) => [f.path, f.status]).sort()).toEqual([['a.txt', 'modified'], ['b.txt', 'added']])
    expect(c.total).toBe(2)
    const diff = (await readDiff({ root: r, side: { commit: c3, base: c1 }, path: 'a.txt' }))!
    expect(diff.diff).toContain('-one')
    expect(diff.diff).toContain('+three')
  })

  it('takes the older commit as from whichever way the two were given', async () => {
    const r = await repo()
    const c1 = await commitFile(r, 'a.txt', 'one\n', 'c1')
    const c2 = await commitFile(r, 'a.txt', 'two\n', 'c2')
    const c = (await readCompare(r, { from: c2, to: c1 }))!
    expect([c.from, c.to]).toEqual([c1, c2])
  })

  it('orders two unrelated commits by author time', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'main\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '--date=2030-01-01T00:00:00', '-m', 'newer'])
    const newer = gitSync(r, ['rev-parse', 'HEAD'])
    gitSync(r, ['checkout', '-q', '--orphan', 'other'])
    gitSync(r, ['rm', '-rqf', '.'])
    await write(r, 'o.txt', 'other\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '--date=2001-01-01T00:00:00', '-m', 'older'])
    const older = gitSync(r, ['rev-parse', 'HEAD'])
    const c = (await readCompare(r, { from: newer, to: older }))!
    expect([c.from, c.to]).toEqual([older, newer])
  })
})

describe('readBlame', { timeout: 60_000 }, () => {
  const linesOf = (b: Awaited<ReturnType<typeof readBlame>>): { hash: string | null; text: string }[] => (b && b.kind === 'lines' ? b.lines : [])

  it('names each line commit in the work tree, what is not committed as null, and none of that at a commit', async () => {
    const r = await repo()
    const first = await commitFile(r, 'a.txt', 'one\ntwo\n', 'first', 'Kim')
    const second = await commitFile(r, 'a.txt', 'one\nTWO\nthree\n', 'second', 'Lee')
    await write(r, 'a.txt', 'one\nTWO\nthree\nfour\n')
    const work = (await readBlame(r, { rev: 'working', path: 'a.txt' }))!
    expect(linesOf(work)).toEqual([
      { hash: first, text: 'one' },
      { hash: second, text: 'TWO' },
      { hash: second, text: 'three' },
      { hash: null, text: 'four' }
    ])
    expect(work.kind === 'lines' && work.commits[first]).toEqual({ author: 'Kim', time: expect.any(Number), summary: 'first' })
    const at = (await readBlame(r, { rev: second, path: 'a.txt' }))!
    expect(linesOf(at).map((l) => l.hash)).toEqual([first, second, second])
  })

  it('follows a rename: the early lines name the commit before it', async () => {
    const r = await repo()
    const first = await commitFile(r, 'old.txt', 'kept line\n', 'first')
    gitSync(r, ['mv', 'old.txt', 'new.txt'])
    await write(r, 'new.txt', 'kept line\nadded\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'renamed'])
    const renamed = gitSync(r, ['rev-parse', 'HEAD'])
    expect(linesOf(await readBlame(r, { rev: renamed, path: 'new.txt' })).map((l) => l.hash)).toEqual([first, renamed])
  })

  it('reads nothing for a path the revision does not have', async () => {
    const r = await repo()
    const c = await commitFile(r, 'a.txt', '1\n', 'one')
    expect(await readBlame(r, { rev: c, path: 'missing.txt' })).toBeNull()
    expect(await readBlame(r, { rev: 'working', path: 'missing.txt' })).toBeNull()
  })

  it('says a file is too big before blaming it, at a commit and in the work tree', async () => {
    const r = await repo()
    const c = await commitFile(r, 'a.txt', 'x'.repeat(40) + '\n', 'one')
    expect(await readBlame(r, { rev: c, path: 'a.txt' }, undefined, { maxBytes: 16 })).toEqual({ kind: 'tooBig' })
    expect(await readBlame(r, { rev: 'working', path: 'a.txt' }, undefined, { maxBytes: 16 })).toEqual({ kind: 'tooBig' })
    expect((await readBlame(r, { rev: c, path: 'a.txt' }, undefined, { maxBytes: 64 }))?.kind).toBe('lines')
  })

  it('says a binary file is binary', async () => {
    const r = await repo()
    await fs.writeFile(path.join(r, 'b.bin'), Buffer.from([0x61, 0x00, 0x62, 0x0a]))
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'bin'])
    expect(await readBlame(r, { rev: 'working', path: 'b.bin' })).toEqual({ kind: 'binary' })
  })

  it('names the blame.ignoreRevsFile setting when the file it names is missing, as git then blames nothing', async () => {
    const r = await repo()
    await commitFile(r, 'a.txt', 'one\n', 'first', 'Kim')
    gitSync(r, ['config', 'blame.ignoreRevsFile', '.git-blame-ignore-revs'])
    expect(await readBlame(r, { rev: 'working', path: 'a.txt' })).toEqual({ kind: 'ignoreRevs', file: '.git-blame-ignore-revs' })
    await write(r, '.git-blame-ignore-revs', '')
    expect((await readBlame(r, { rev: 'working', path: 'a.txt' }))?.kind).toBe('lines')
  })

  it('keeps each doc comment on its own function', async () => {
    const src = await fs.readFile(path.join(__dirname, 'history.ts'), 'utf8')
    const before = (decl: string): string => {
      const at = src.indexOf(decl)
      return src.slice(src.lastIndexOf('/**', at), at)
    }
    expect(before('export async function readBlame(')).toContain('Every line of the file')
    expect(before('async function missingIgnoreRevs(')).toContain('blame.ignoreRevsFile')
    expect(before('async function missingIgnoreRevs(')).not.toContain('Every line of the file')
  })
})
