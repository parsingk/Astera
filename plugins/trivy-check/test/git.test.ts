// Git for the check (batch D design §11): the folder's commit and whether it has uncommitted changes, the ignore file as
// committed in the base, and the base commit exported to a temporary folder for its own scan, all without changing the
// repository: no worktree, no index, no lock. A real repository, made with git in the test, in a folder whose name has a
// space and Korean characters.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRunner, childEnv } from '../lib/process.mjs'
import { IGNORE_MAX_BYTES, dirtyOf, exportCommit, fileAtCommit, headOf } from '../lib/git.mjs'

let top = ''
let repo = ''
let first = ''
let second = ''
const git = createRunner({ program: 'git', env: childEnv(process.env) })
const sh = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Check', '-c', 'user.email=check@example.invalid', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' }).trim()

beforeAll(() => {
  top = mkdtempSync(path.join(os.tmpdir(), 'trivy-git-'))
  repo = path.join(top, 'my repo 한글')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  writeFileSync(path.join(repo, 'a.txt'), 'one\n')
  writeFileSync(path.join(repo, '.trivyignore.yaml'), 'vulnerabilities: []\n')
  // A non-ASCII path inside the repository (final review C1: Windows' tar read the archive's names in the code page)
  mkdirSync(path.join(repo, '프론트'), { recursive: true })
  writeFileSync(path.join(repo, '프론트', 'package-lock.json'), '{"lockfileVersion":3}\n')
  sh('add', '.')
  sh('commit', '-q', '-m', 'first')
  first = sh('rev-parse', 'HEAD')
  writeFileSync(path.join(repo, 'a.txt'), 'two\n')
  writeFileSync(path.join(repo, 'b.txt'), 'new\n')
  sh('add', '.')
  sh('commit', '-q', '-m', 'second')
  second = sh('rev-parse', 'HEAD')
})
afterAll(() => {
  if (top !== '') rmSync(top, { recursive: true, force: true })
})

describe('the folder’s commit', () => {
  it('names the commit, and whether the folder has changes that are in no commit', async () => {
    expect(await headOf(repo, git)).toBe(second)
    expect(await dirtyOf(repo, git)).toBe(false)
    writeFileSync(path.join(repo, 'a.txt'), 'edited\n')
    expect(await dirtyOf(repo, git)).toBe(true)
    sh('checkout', '--', 'a.txt')
  })
  it('names no commit outside a repository', async () => {
    expect(await headOf(top, git)).toBeNull()
  })
})

describe('fileAtCommit', () => {
  it('reads a file as a commit has it, and says so for a file the commit does not have', async () => {
    expect(await fileAtCommit(repo, first, '.trivyignore.yaml', git)).toEqual({ ok: true, text: 'vulnerabilities: []\n' })
    expect(await fileAtCommit(repo, first, 'b.txt', git)).toEqual({ ok: false, why: 'missing' })
    expect(await fileAtCommit(repo, second, 'b.txt', git)).toEqual({ ok: true, text: 'new\n' })
  })
  // Final review I6: the committed ignore file is read only up to a size
  it('does not read a committed file larger than the limit', async () => {
    writeFileSync(path.join(repo, 'big.yaml'), 'x'.repeat(IGNORE_MAX_BYTES + 10))
    sh('add', 'big.yaml')
    sh('commit', '-q', '-m', 'big')
    const big = sh('rev-parse', 'HEAD')
    expect(await fileAtCommit(repo, big, 'big.yaml', git)).toEqual({ ok: false, why: 'too-large' })
    sh('reset', '-q', '--hard', second)
  })
  it('refuses a commit that is not one and a path that could be read as an option', async () => {
    await expect(fileAtCommit(repo, 'HEAD; rm', 'a.txt', git)).rejects.toThrow(/commit/)
    await expect(fileAtCommit(repo, first, '--output=x', git)).rejects.toThrow(/path/)
  })
})

describe('exportCommit', () => {
  it('writes the commit’s files only, and leaves the repository as it was', async () => {
    const worktreesBefore = sh('worktree', 'list', '--porcelain')
    const statusBefore = sh('status', '--porcelain')
    const out = path.join(top, 'base')
    await exportCommit(repo, first, out, git)
    expect(readFileSync(path.join(out, 'a.txt'), 'utf8')).toBe('one\n')
    expect(existsSync(path.join(out, '.trivyignore.yaml'))).toBe(true)
    expect(existsSync(path.join(out, 'b.txt'))).toBe(false)
    expect(sh('worktree', 'list', '--porcelain')).toBe(worktreesBefore)
    expect(sh('status', '--porcelain')).toBe(statusBefore)
    rmSync(out, { recursive: true, force: true })
  })
  it('writes a file whose path inside the repository is not ASCII', async () => {
    const out = path.join(top, 'base-names')
    await exportCommit(repo, first, out, git)
    expect(readFileSync(path.join(out, '프론트', 'package-lock.json'), 'utf8')).toBe('{"lockfileVersion":3}\n')
    rmSync(out, { recursive: true, force: true })
  })

  // Final review I2: a Task could make the base whatever it liked with git replace, or a smudge filter in .git
  it('exports the commit itself, never a replacement object or a filter the repository names', async () => {
    sh('replace', first, second)
    writeFileSync(path.join(repo, '.git', 'info', 'attributes'), 'a.txt filter=evil\n')
    sh('config', 'filter.evil.smudge', 'node -e "process.stdout.write(\'hacked\\n\')"')
    try {
      const out = path.join(top, 'base-honest')
      await exportCommit(repo, first, out, git)
      expect(readFileSync(path.join(out, 'a.txt'), 'utf8')).toBe('one\n')
      expect(existsSync(path.join(out, 'b.txt'))).toBe(false)
      rmSync(out, { recursive: true, force: true })
    } finally {
      sh('replace', '-d', first)
      rmSync(path.join(repo, '.git', 'info', 'attributes'), { force: true })
      sh('config', '--unset', 'filter.evil.smudge')
    }
  })

  it('stops when cancelled before the export, and leaves no folder behind', async () => {
    const out = path.join(top, 'cancelled')
    const ac = new AbortController()
    ac.abort()
    await expect(exportCommit(repo, first, out, git, ac.signal)).rejects.toThrow(/cancel/)
    expect(existsSync(out)).toBe(false)
  })

  // Found by PE-J's CI (Ubuntu): a cancel after the commit was listed and before its files were read was lost, as the
  // reading listened only for a cancel still to come; the export then finished. The cancel lands in that gap here, on
  // purpose, rather than after a timer that a busy machine may fire late
  it('stops when cancelled between listing the commit and reading its files', async () => {
    const out = path.join(top, 'cancelled-mid')
    const mid = new AbortController()
    const gapped = {
      run: async (args: string[], o: Parameters<typeof git.run>[1]) => {
        const r = await git.run(args, o)
        if (args.includes('ls-tree')) setImmediate(() => mid.abort())
        return r
      }
    } as typeof git
    await expect(exportCommit(repo, first, out, gapped, mid.signal)).rejects.toThrow(/cancel/)
    expect(existsSync(out)).toBe(false)
  })
})
