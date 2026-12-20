// A Run's changed files and one file's diff, from the owning machine's git (remote runtime design Phase 10): the list
// with a stable id per file, its status, its line counts and a rename's source; the diff exactly as `git diff` prints
// it for the same range, bounded.
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeRepo, gitSync } from '../worktrees/testRepo'
import { CHANGES_MAX_FILES, fileIdOf, readChanges, readFileDiff, readRangeDiff, trackedTreeState, type ChangedFile } from './changes'

const head = (repo: string): string => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, windowsHide: true, encoding: 'utf8' }).trim()
const gitDiff = (repo: string, args: string[]): string =>
  execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '-M', ...args], { cwd: repo, windowsHide: true, encoding: 'utf8' })
const write = (repo: string, rel: string, text: string | Buffer): Promise<void> =>
  fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true }).then(() => fs.writeFile(path.join(repo, rel), text))
const commit = (repo: string, msg: string): void => {
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-q', '-m', msg])
}
const byPath = (files: ChangedFile[]): Record<string, ChangedFile> => Object.fromEntries(files.map((f) => [f.path, f]))

// Real git throughout: a loaded Windows runner is slow, as range.test.ts notes.
describe('readChanges', { timeout: 30_000 }, () => {
  it('lists added, modified, deleted and renamed files with their counts and a rename’s source', async () => {
    const repo = await makeRepo()
    await write(repo, 'keep.txt', 'a\nb\nc\n')
    await write(repo, 'gone.txt', 'x\n')
    await write(repo, 'old name.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n')
    commit(repo, 'base')
    const base = head(repo)
    await write(repo, 'keep.txt', 'a\nB\nc\nd\n')
    await fs.rm(path.join(repo, 'gone.txt'))
    await fs.mkdir(path.join(repo, 'dir'), { recursive: true })
    gitSync(repo, ['mv', 'old name.txt', 'dir/새 이름.txt'])
    await write(repo, 'dir/새 이름.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\nEIGHT\n')
    await write(repo, 'has space/한글.txt', 'z\n')
    commit(repo, 'work')
    const files = (await readChanges(repo, base, head(repo)))!
    const f = byPath(files)
    expect(Object.keys(f).sort()).toEqual(['dir/새 이름.txt', 'gone.txt', 'has space/한글.txt', 'keep.txt'])
    expect(f['keep.txt']).toMatchObject({ status: 'modified', additions: 2, deletions: 1 })
    expect(f['gone.txt']).toMatchObject({ status: 'deleted', additions: 0, deletions: 1 })
    expect(f['has space/한글.txt']).toMatchObject({ status: 'added', additions: 1, deletions: 0 })
    expect(f['dir/새 이름.txt']).toMatchObject({ status: 'renamed', oldPath: 'old name.txt', additions: 1, deletions: 1 })
    expect(new Set(files.map((x) => x.id)).size).toBe(4)
    for (const x of files) expect(x.id).toBe(fileIdOf(x))
  })

  // The project commands read a project registered below its repository's top (remote files design, Git)
  it('lists only the files under a pathspec when one is given', async () => {
    const repo = await makeRepo()
    await write(repo, 'app/x.ts', 'a\n')
    await write(repo, 'other.ts', 'b\n')
    commit(repo, 'base')
    await write(repo, 'app/x.ts', 'a\nb\n')
    await write(repo, 'other.ts', 'c\n')
    const files = (await readChanges(repo, 'HEAD', null, undefined, { pathspec: 'app/' }))!
    expect(files.map((x) => x.path)).toEqual(['app/x.ts'])
  })

  it('a rename that changes only the case is one renamed file', async () => {
    const repo = await makeRepo()
    await write(repo, 'Readme.md', 'hello\n')
    commit(repo, 'base')
    const base = head(repo)
    gitSync(repo, ['mv', 'Readme.md', 'README.md'])
    commit(repo, 'case')
    expect(await readChanges(repo, base, head(repo))).toEqual([
      expect.objectContaining({ path: 'README.md', oldPath: 'Readme.md', status: 'renamed' })
    ])
  })

  it('a binary file has no line counts and says so', async () => {
    const repo = await makeRepo()
    const base = head(repo)
    await write(repo, 'img.bin', Buffer.from([0, 1, 2, 0, 255, 0]))
    commit(repo, 'bin')
    const [f] = (await readChanges(repo, base, head(repo)))!
    expect(f).toMatchObject({ path: 'img.bin', status: 'added', binary: true })
    expect(f.additions).toBeUndefined()
  })

  it('with no head it compares the base with the working tree, so uncommitted edits count', async () => {
    const repo = await makeRepo()
    await write(repo, 'w.txt', 'a\n')
    commit(repo, 'base')
    const base = head(repo)
    await write(repo, 'w.txt', 'a\nb\n')
    expect(await readChanges(repo, base, null)).toEqual([expect.objectContaining({ path: 'w.txt', status: 'modified', additions: 1 })])
  })

  it('a base git does not know answers null', async () => {
    const repo = await makeRepo()
    expect(await readChanges(repo, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', null)).toBeNull()
  })
})

// GitHub lifecycle G5a (design §7.4, S9): the whole pull request's diff, for weakeningFindings
describe('readRangeDiff', { timeout: 30_000 }, () => {
  it('is exactly what git diff prints for the whole range, a rename included', async () => {
    const repo = await makeRepo()
    await write(repo, 'a.txt', 'one\ntwo\nthree\nfour\nfive\nsix\n')
    await write(repo, 'b.test.ts', 'it("b")\n')
    commit(repo, 'base')
    const base = head(repo)
    gitSync(repo, ['mv', 'a.txt', 'renamed.txt'])
    await write(repo, 'renamed.txt', 'one\ntwo\nthree\nfour\nfive\nSIX\n')
    await fs.rm(path.join(repo, 'b.test.ts'))
    commit(repo, 'work')
    const to = head(repo)
    expect(await readRangeDiff(repo, base, to)).toEqual({ diff: gitDiff(repo, [base, to]), truncated: false })
  })

  it('is cut at a line past its bound, and says so', async () => {
    const repo = await makeRepo()
    await write(repo, 'big.txt', 'x\n')
    commit(repo, 'base')
    const base = head(repo)
    await write(repo, 'big.txt', Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n') + '\n')
    commit(repo, 'work')
    const r = (await readRangeDiff(repo, base, head(repo), { maxBytes: 1000 }))!
    expect(r.truncated).toBe(true)
    expect(Buffer.byteLength(r.diff)).toBeLessThanOrEqual(1000)
    expect(r.diff.endsWith('\n')).toBe(true)
  })

  it('is null when git cannot answer', async () => {
    const repo = await makeRepo()
    await write(repo, 'a.txt', 'a\n')
    commit(repo, 'base')
    expect(await readRangeDiff(repo, 'f'.repeat(40), head(repo))).toBeNull()
  })

  // G5a final review I-1: a person's prefix setting would leave the parser with no path
  it('names the paths a/ and b/ whatever diff.noprefix says', async () => {
    const repo = await makeRepo()
    await write(repo, 'a.txt', 'a\n')
    commit(repo, 'base')
    const base = head(repo)
    await write(repo, 'a.txt', 'b\n')
    commit(repo, 'work')
    gitSync(repo, ['config', 'diff.noprefix', 'true'])
    const r = (await readRangeDiff(repo, base, head(repo)))!
    expect(r.diff).toContain('diff --git a/a.txt b/a.txt')
    expect(r.diff).toContain('+++ b/a.txt')
  })

  // G5a final review M-8: a lockfile does not spend the budget before the tests
  it('leaves lockfiles out, so a big one does not push the tests past the bound', async () => {
    const repo = await makeRepo()
    await write(repo, 'package-lock.json', '{}\n')
    await write(repo, 'test/a.test.ts', 'it("a")\n')
    commit(repo, 'base')
    const base = head(repo)
    await write(repo, 'package-lock.json', Array.from({ length: 2000 }, (_, i) => `"dep${i}": "1.0.${i}",`).join('\n') + '\n')
    await write(repo, 'test/a.test.ts', 'it.skip("a")\n')
    commit(repo, 'work')
    const r = (await readRangeDiff(repo, base, head(repo), { maxBytes: 4000 }))!
    expect(r.diff).toContain('it.skip("a")')
    expect(r.diff).not.toContain('package-lock.json')
  })
})

describe('readFileDiff', { timeout: 30_000 }, () => {
  it('is exactly what git diff prints for that file, a rename included', async () => {
    const repo = await makeRepo()
    await write(repo, 'old name.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n')
    await write(repo, 'm.txt', 'x\n')
    commit(repo, 'base')
    const base = head(repo)
    await fs.mkdir(path.join(repo, 'dir'), { recursive: true })
    gitSync(repo, ['mv', 'old name.txt', 'dir/새 이름.txt'])
    await write(repo, 'dir/새 이름.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\nEIGHT\n')
    await write(repo, 'm.txt', 'y\n')
    commit(repo, 'work')
    const to = head(repo)
    const f = byPath((await readChanges(repo, base, to))!)
    const renamed = (await readFileDiff(repo, base, to, f['dir/새 이름.txt']))!
    expect(renamed).toEqual({ diff: gitDiff(repo, [base, to, '--', 'old name.txt', 'dir/새 이름.txt']), truncated: false })
    expect(renamed.diff).toContain('rename from old name.txt')
    expect((await readFileDiff(repo, base, to, f['m.txt']))!.diff).toBe(gitDiff(repo, [base, to, '--', 'm.txt']))
  })

  it('against the working tree too', async () => {
    const repo = await makeRepo()
    await write(repo, 'w.txt', 'a\n')
    commit(repo, 'base')
    const base = head(repo)
    await write(repo, 'w.txt', 'a\nb\n')
    const [f] = (await readChanges(repo, base, null))!
    expect((await readFileDiff(repo, base, null, f))!.diff).toBe(gitDiff(repo, [base, '--', 'w.txt']))
  })

  it('a diff past the limit is cut at a line and says so', async () => {
    const repo = await makeRepo()
    const base = head(repo)
    await write(repo, 'big.txt', Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n') + '\n')
    commit(repo, 'big')
    const [f] = (await readChanges(repo, base, head(repo)))!
    const r = (await readFileDiff(repo, base, head(repo), f, { maxBytes: 1000 }))!
    expect(r.truncated).toBe(true)
    expect(Buffer.byteLength(r.diff)).toBeLessThanOrEqual(1000)
    expect(r.diff.endsWith('\n')).toBe(true)
  })
})

// Phase 10 review: a path is a path, never a pattern; a base or head is a revision, never an option; and neither the
// list nor a diff is read past its bound.
describe('git reads are bounded and literal', { timeout: 60_000 }, () => {
  it('a file whose name is a glob gets its own diff only', async () => {
    const repo = await makeRepo()
    await write(repo, '[id].tsx', 'a\n')
    await write(repo, 'd.tsx', 'a\n')
    commit(repo, 'base')
    const base = head(repo)
    await write(repo, '[id].tsx', 'b\n')
    await write(repo, 'd.tsx', 'b\n')
    commit(repo, 'work')
    const f = byPath((await readChanges(repo, base, head(repo)))!)
    const d = (await readFileDiff(repo, base, head(repo), f['[id].tsx']))!.diff
    expect(d).toContain('[id].tsx')
    expect(d).not.toContain('d.tsx')
  })
  it('a base that looks like an option is not taken for one', async () => {
    const repo = await makeRepo()
    const out = path.join(repo, 'pwned.txt')
    expect(await readChanges(repo, `--output=${out}`, null)).toBeNull()
    await expect(fs.stat(out)).rejects.toThrow()
  })
  it('a list longer than the bound is cut and says how many there were', async () => {
    const repo = await makeRepo()
    const base = head(repo)
    for (let i = 0; i < 15; i++) await write(repo, `many/f${i}.txt`, 'x\n')
    commit(repo, 'many')
    const r = (await readChanges(repo, base, head(repo), undefined, { maxFiles: 10 }))!
    expect(r.length).toBe(10)
    expect((r as ChangedFile[] & { total?: number }).total).toBe(15)
    expect(CHANGES_MAX_FILES).toBe(2000)
  })
  it('a diff past the bound stops git and is cut, however large the file', async () => {
    const repo = await makeRepo()
    const base = head(repo)
    await write(repo, 'huge.txt', 'line of text\n'.repeat(400_000))
    commit(repo, 'huge')
    const [f] = (await readChanges(repo, base, head(repo)))!
    const r = (await readFileDiff(repo, base, head(repo), f, { maxBytes: 64 * 1024 }))!
    expect(r.truncated).toBe(true)
    expect(Buffer.byteLength(r.diff)).toBeLessThanOrEqual(64 * 1024)
  })
})

// A live Job's changes are read from the folder its agent works in (head null): a read that rewrites the index holds
// .git/index.lock, and the agent's `git add` at that moment fails (Phase 3 research; as trackedTreeState below)
describe('the live reads', { timeout: 30_000 }, () => {
  it('read a working tree without rewriting the index', async () => {
    const repo = await makeRepo()
    try {
      await write(repo, 'same.txt', 'same\n')
      commit(repo, 'base')
      const base = head(repo)
      await write(repo, 'f.txt', 'changed\n')
      const index = path.join(repo, '.git', 'index')
      // A file whose content stays and whose time alone moves: its stat data in the index is stale, and git diff compares
      // its content and then rewrites the index under index.lock unless told not to
      const later = new Date(Date.now() + 60_000)
      await fs.utimes(path.join(repo, 'same.txt'), later, later)
      const before = await fs.readFile(index)
      const files = await readChanges(repo, base, null)
      expect(files?.map((f) => f.path)).toEqual(['f.txt'])
      expect((await fs.readFile(index)).equals(before)).toBe(true)
      expect((await readFileDiff(repo, base, null, files![0]))?.diff).toContain('+changed')
      expect((await fs.readFile(index)).equals(before)).toBe(true)
    } finally {
      await fs.rm(repo, { recursive: true, force: true })
    }
  })
})

describe('trackedTreeState', { timeout: 30_000 }, () => {
  // It is read before and after an external review, in a folder a person or another git may be using. A status that
  // rewrites the index holds .git/index.lock, and their `git add` at that moment fails with "index.lock: File exists".
  it('reads without rewriting the index, so git run by someone else does not meet a held index.lock', async () => {
    const repo = await makeRepo()
    try {
      const clean = await trackedTreeState(repo)
      // The content stays and only the time moves: the index's stat data is stale, which a plain status rewrites.
      const later = new Date(Date.now() + 60_000)
      await fs.utimes(path.join(repo, 'f.txt'), later, later)
      const index = path.join(repo, '.git', 'index')
      const before = await fs.readFile(index)
      expect(await trackedTreeState(repo)).toBe(clean)
      expect((await fs.readFile(index)).equals(before)).toBe(true)
    } finally {
      await fs.rm(repo, { recursive: true, force: true })
    }
  })

  it('is null outside a repository', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-tts-'))
    try {
      expect(await trackedTreeState(dir)).toBeNull()
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('names HEAD and the tracked changes, and ignores untracked files', async () => {
    const repo = await makeRepo()
    try {
      await write(repo, 'a.txt', 'one\n')
      commit(repo, 'base')
      const clean = (await trackedTreeState(repo))!
      expect(clean.startsWith(`${head(repo)}\n`)).toBe(true)
      await write(repo, 'new.txt', 'untracked\n')
      expect(await trackedTreeState(repo)).toBe(clean)
      await write(repo, 'a.txt', 'two\n')
      const dirty = (await trackedTreeState(repo))!
      expect(dirty).not.toBe(clean)
      expect(dirty).toContain(' M a.txt')
      commit(repo, 'next')
      const next = (await trackedTreeState(repo))!
      expect(next.startsWith(`${head(repo)}\n`)).toBe(true)
      expect(next).not.toBe(clean)
    } finally {
      await fs.rm(repo, { recursive: true, force: true })
    }
  })

  // Final fix wave A1: the status line of a file already modified does not change when it is edited again
  it('changes when a tracked file that is already modified is edited again', async () => {
    const repo = await makeRepo()
    try {
      await write(repo, 'a.txt', 'one\n')
      commit(repo, 'base')
      await write(repo, 'a.txt', 'two\n')
      const first = (await trackedTreeState(repo))!
      expect(await trackedTreeState(repo)).toBe(first)
      await write(repo, 'a.txt', 'three\n')
      const second = (await trackedTreeState(repo))!
      expect(second).not.toBe(first)
    } finally {
      await fs.rm(repo, { recursive: true, force: true })
    }
  })
})
