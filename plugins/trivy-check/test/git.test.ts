// Git for the check (batch D design §11): the folder's commit and whether it has uncommitted changes, the ignore file as
// committed in the base, and the base commit exported to a temporary folder for its own scan, all without changing the
// repository: no worktree, no index, no lock. A real repository, made with git in the test, in a folder whose name has a
// space and Korean characters.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRunner, childEnv } from '../lib/process.mjs'
import { dirtyOf, exportCommit, fileAtCommit, headOf, tarProgram } from '../lib/git.mjs'

let top = ''
let repo = ''
let first = ''
let second = ''
const git = createRunner({ program: 'git', env: childEnv(process.env) })
const tar = createRunner({ program: tarProgram(process.platform, process.env), env: childEnv(process.env) })
const sh = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Check', '-c', 'user.email=check@example.invalid', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' }).trim()

beforeAll(() => {
  top = mkdtempSync(path.join(os.tmpdir(), 'trivy-git-'))
  repo = path.join(top, 'my repo 한글')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  writeFileSync(path.join(repo, 'a.txt'), 'one\n')
  writeFileSync(path.join(repo, '.trivyignore.yaml'), 'vulnerabilities: []\n')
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
  it('reads a file as a commit has it, and nothing for a file the commit does not have', async () => {
    expect(await fileAtCommit(repo, first, '.trivyignore.yaml', git)).toBe('vulnerabilities: []\n')
    expect(await fileAtCommit(repo, first, 'b.txt', git)).toBeNull()
    expect(await fileAtCommit(repo, second, 'b.txt', git)).toBe('new\n')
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
    await exportCommit(repo, first, out, { git, tar })
    expect(readFileSync(path.join(out, 'a.txt'), 'utf8')).toBe('one\n')
    expect(existsSync(path.join(out, '.trivyignore.yaml'))).toBe(true)
    expect(existsSync(path.join(out, 'b.txt'))).toBe(false)
    expect(existsSync(`${out}.tar`)).toBe(false)
    expect(sh('worktree', 'list', '--porcelain')).toBe(worktreesBefore)
    expect(sh('status', '--porcelain')).toBe(statusBefore)
    rmSync(out, { recursive: true, force: true })
  })
  it('stops when cancelled and leaves no archive behind', async () => {
    const out = path.join(top, 'cancelled')
    const ac = new AbortController()
    ac.abort()
    await expect(exportCommit(repo, first, out, { git, tar }, ac.signal)).rejects.toThrow(/cancel/)
    expect(existsSync(`${out}.tar`)).toBe(false)
  })
})
