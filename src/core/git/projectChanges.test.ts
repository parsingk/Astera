// A project's uncommitted changes and one file's diff (remote files design, Git): against HEAD, untracked files
// included, with paths relative to the project even when it sits below its repository's top.
import { describe, it, expect, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { makeRepo, gitSync, tempDir } from '../worktrees/testRepo'
import { readProjectChanges, readProjectFileDiff } from './projectChanges'
import { CHANGES_MAX_FILES, type ChangedFile } from './changedFile'
import type { GitRun } from './range'

const write = (repo: string, rel: string, text: string | Buffer): Promise<void> =>
  fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true }).then(() => fs.writeFile(path.join(repo, rel), text))
const commit = (repo: string, msg: string): void => {
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-q', '-m', msg])
}
const listed = async (root: string): Promise<Record<string, ChangedFile>> => {
  const r = await readProjectChanges(root)
  if (r.git === null) throw new Error(`no git: ${r.reason}`)
  return Object.fromEntries(r.git.files.map((f) => [f.path, f]))
}

// Real git throughout: a loaded Windows runner is slow, as range.test.ts notes
describe('readProjectChanges', { timeout: 30_000 }, () => {
  it('lists modified, deleted, renamed and untracked files against HEAD, with the branch and head', async () => {
    const repo = await makeRepo()
    await write(repo, 'keep.txt', 'a\nb\n')
    await write(repo, 'gone.txt', 'x\n')
    await write(repo, 'old.txt', 'one\ntwo\nthree\nfour\nfive\nsix\n')
    commit(repo, 'base')
    await write(repo, 'keep.txt', 'a\nB\nc\n')
    await fs.rm(path.join(repo, 'gone.txt'))
    gitSync(repo, ['mv', 'old.txt', 'new.txt'])
    await write(repo, 'fresh.txt', 'n1\nn2\n')
    await write(repo, 'pic.bin', Buffer.from([0, 1, 2, 0]))
    const r = await readProjectChanges(repo)
    if (r.git === null) throw new Error('no git')
    expect(r.git.branch).toBe('main')
    expect(r.git.head).toBe(gitSync(repo, ['rev-parse', 'HEAD']))
    const f = Object.fromEntries(r.git.files.map((x) => [x.path, x]))
    expect(f['keep.txt']).toMatchObject({ status: 'modified', additions: 2, deletions: 1 })
    expect(f['gone.txt']).toMatchObject({ status: 'deleted' })
    expect(f['new.txt']).toMatchObject({ status: 'renamed', oldPath: 'old.txt' })
    expect(f['fresh.txt']).toMatchObject({ status: 'added', additions: 2, deletions: 0 })
    expect(f['pic.bin']).toMatchObject({ status: 'added', binary: true })
    expect(r.git.total).toBe(5)
  })

  it('answers the diff of an untracked file against /dev/null', async () => {
    const repo = await makeRepo()
    await write(repo, 'fresh.txt', 'n1\nn2\n')
    const f = (await listed(repo))['fresh.txt']
    const d = await readProjectFileDiff(repo, f.id)
    if (!('diff' in d)) throw new Error(JSON.stringify(d))
    expect(d.file.path).toBe('fresh.txt')
    expect(d.diff).toContain('/dev/null')
    expect(d.diff).toContain('+n1\n+n2\n')
    expect(d.truncated).toBe(false)
  })

  it('answers the diff of a modified tracked file', async () => {
    const repo = await makeRepo()
    await write(repo, 'f.txt', 'changed\n')
    const d = await readProjectFileDiff(repo, (await listed(repo))['f.txt'].id)
    if (!('diff' in d)) throw new Error(JSON.stringify(d))
    expect(d.diff).toContain('+changed')
  })

  it('says a file id no longer listed is not changed', async () => {
    const repo = await makeRepo()
    await write(repo, 'f.txt', 'changed\n')
    const id = (await listed(repo))['f.txt'].id
    await write(repo, 'f.txt', 'x')
    expect(await readProjectFileDiff(repo, id)).toEqual({ notChanged: true })
  })

  it('answers git: null for a folder that is not a repository', async () => {
    const dir = await tempDir('astera-projchanges-')
    expect(await readProjectChanges(dir)).toEqual({ git: null, reason: 'not-a-repository' })
    expect(await readProjectFileDiff(dir, 'x')).toEqual({ git: null, reason: 'not-a-repository' })
  })

  // git answers in the computer's language, and Homebrew's git has the translations (a Mac set to Korean, 2026-12-29)
  it('knows a folder that is no repository whatever language git speaks', async () => {
    const speaksKorean: GitRun = async (_args, opts) => ({
      ok: false,
      stdout: '',
      stderr: opts?.env?.LANGUAGE === 'C' ? 'fatal: not a git repository (or any of the parent directories): .git' : 'fatal: (현재 폴더 또는 상위 폴더 중 일부가) 깃 저장소가 아닙니다: .git',
      exitCode: 128
    })
    expect(await readProjectChanges('/plain', speaksKorean)).toEqual({ git: null, reason: 'not-a-repository' })
  })

  // Review Focus 1: no commit yet, so there is no HEAD to compare with
  it('lists every file as added in a repository with no commit', async () => {
    const dir = await tempDir('astera-projchanges-')
    gitSync(dir, ['init', '-b', 'main'])
    await write(dir, 'a.txt', 'a\n')
    await write(dir, 'b.txt', 'b\n')
    gitSync(dir, ['add', 'a.txt'])
    const r = await readProjectChanges(dir)
    if (r.git === null) throw new Error('no git')
    expect(r.git.head).toBeNull()
    expect(r.git.branch).toBe('main')
    expect(r.git.files.map((f) => [f.path, f.status]).sort()).toEqual([
      ['a.txt', 'added'],
      ['b.txt', 'added']
    ])
    const d = await readProjectFileDiff(dir, r.git.files.find((f) => f.path === 'a.txt')!.id)
    if (!('diff' in d)) throw new Error(JSON.stringify(d))
    expect(d.diff).toContain('+a')
  })

  // Final review M4: a repository made with --object-format=sha256 has another empty tree
  it('lists every file as added in a sha256 repository with no commit', async () => {
    const dir = await tempDir('astera-projchanges-')
    gitSync(dir, ['init', '-b', 'main', '--object-format=sha256'])
    await write(dir, 'a.txt', 'a\n')
    gitSync(dir, ['add', 'a.txt'])
    await write(dir, 'b.txt', 'b\n')
    const r = await readProjectChanges(dir)
    if (r.git === null) throw new Error(`no git: ${r.reason}`)
    expect(r.git.files.map((f) => [f.path, f.status]).sort()).toEqual([
      ['a.txt', 'added'],
      ['b.txt', 'added']
    ])
    const d = await readProjectFileDiff(dir, r.git.files.find((f) => f.path === 'a.txt')!.id)
    if (!('diff' in d)) throw new Error(JSON.stringify(d))
    expect(d.diff).toContain('+a')
  })

  // Final review I2: an untracked folder nobody ignored (a venv, data) must not make every call read all of it
  it('reads only the untracked files it returns, and only the one it diffs', async () => {
    const repo = await makeRepo()
    const n = CHANGES_MAX_FILES + 5
    await fs.mkdir(path.join(repo, 'venv'))
    await Promise.all(Array.from({ length: n }, (_, i) => fs.writeFile(path.join(repo, 'venv', `f${String(i).padStart(5, '0')}.txt`), `${i}\n`)))
    const reads = vi.spyOn(fs, 'readFile')
    try {
      const r = await readProjectChanges(repo)
      if (r.git === null) throw new Error('no git')
      expect(r.git.files).toHaveLength(CHANGES_MAX_FILES)
      expect(r.git.total).toBe(n)
      expect(r.git.files[0]).toMatchObject({ status: 'added', additions: 1, deletions: 0 })
      expect(reads.mock.calls.length).toBe(CHANGES_MAX_FILES)
      reads.mockClear()
      const last = r.git.files[CHANGES_MAX_FILES - 1]
      const d = await readProjectFileDiff(repo, last.id)
      if (!('diff' in d)) throw new Error(JSON.stringify(d))
      expect(d.file).toMatchObject({ path: last.path, additions: 1 })
      expect(reads.mock.calls.length).toBe(1)
    } finally {
      reads.mockRestore()
    }
  }, 120_000)

  // Review Focus 5: a project registered below its repository's top sees its own files only, by its own paths
  it('lists a subfolder project’s changes by paths relative to it, and nothing outside it', async () => {
    const repo = await makeRepo()
    await write(repo, 'app/x.ts', 'a\n')
    await write(repo, 'other.ts', 'b\n')
    commit(repo, 'base')
    await write(repo, 'app/x.ts', 'a\nb\n')
    await write(repo, 'app/new.ts', 'n\n')
    await write(repo, 'other.ts', 'c\n')
    await write(repo, 'loose.ts', 'l\n')
    const app = path.join(repo, 'app')
    const f = await listed(app)
    expect(Object.keys(f).sort()).toEqual(['new.ts', 'x.ts'])
    const d = await readProjectFileDiff(app, f['x.ts'].id)
    if (!('diff' in d)) throw new Error(JSON.stringify(d))
    expect(d.file.path).toBe('x.ts')
    expect(d.diff).toContain('+b')
    const n = await readProjectFileDiff(app, f['new.ts'].id)
    if (!('diff' in n)) throw new Error(JSON.stringify(n))
    expect(n.diff).toContain('+n')
  })

  it('shows an untracked link as a link, never the content of what it names', async () => {
    const repo = await makeRepo()
    const outside = await tempDir('astera-projchanges-out-')
    await fs.writeFile(path.join(outside, 'secret.txt'), 'PRIVATE KEY\n')
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(repo, 'notes.txt'))
    const f = (await listed(repo))['notes.txt']
    expect(f).toMatchObject({ status: 'added' })
    const d = await readProjectFileDiff(repo, f.id)
    expect(JSON.stringify(d)).not.toContain('PRIVATE KEY')
  })
})
