// A run's identity (PE-06): the commit it ran on and whether the folder had uncommitted changes, read with git in the
// config's folder, without git's optional locks (a status beside a worker's `git add` must not take index.lock).
import { describe, it, expect } from 'vitest'
import { fakeRunner } from './fakeRunner'

const { identity, head } = await import('../lib/git.mjs')

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'

describe('a run’s commit', () => {
  it('names the commit of a clean folder', async () => {
    const git = fakeRunner([
      [/^rev-parse HEAD$/, { stdout: `${HEAD}\n` }],
      [/status/, { stdout: '' }]
    ])
    expect(await identity(git, 'C:\\work\\shop')).toEqual({ commit: HEAD, dirty: false })
    expect(git.calls).toEqual([
      { args: ['rev-parse', 'HEAD'], timeoutMs: 12_000, cwd: 'C:\\work\\shop' },
      { args: ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--', '.'], timeoutMs: 12_000, cwd: 'C:\\work\\shop' }
    ])
  })

  it('says the folder has uncommitted changes', async () => {
    const git = fakeRunner([
      [/^rev-parse HEAD$/, { stdout: `${HEAD}\n` }],
      [/status/, { stdout: ' M tests/basic.spec.ts\n' }]
    ])
    expect(await identity(git, 'C:\\work\\shop')).toEqual({ commit: HEAD, dirty: true })
  })

  it('says a folder is not in a repository, and that git is not there', async () => {
    const notRepo = fakeRunner([[/^rev-parse/, { code: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' }]])
    expect(await identity(notRepo, 'C:\\work\\shop')).toEqual({ commit: null, dirty: null, why: 'not-git' })
    expect(notRepo.calls).toHaveLength(1)
    const noGit = fakeRunner([[/./, { code: null, failure: 'not-found' }]])
    expect(await identity(noGit, 'C:\\work\\shop')).toEqual({ commit: null, dirty: null, why: 'no-git' })
  })

  it('reads only the folder’s commit, for marking an older run', async () => {
    const git = fakeRunner([[/^rev-parse HEAD$/, { stdout: `${HEAD}\n` }]])
    expect(await head(git, 'C:\\work\\shop')).toBe(HEAD)
    expect(git.calls).toEqual([{ args: ['rev-parse', 'HEAD'], timeoutMs: 12_000, cwd: 'C:\\work\\shop' }])
    expect(await head(fakeRunner([[/./, { code: 128, stderr: 'fatal: not a git repository' }]]), 'C:\\x')).toBeNull()
    expect(await head(fakeRunner([[/./, { code: null, failure: 'not-found' }]]), 'C:\\x')).toBeNull()
  })

  it('says it could not tell, for anything else', async () => {
    const empty = fakeRunner([[/^rev-parse/, { code: 128, stderr: "fatal: ambiguous argument 'HEAD': unknown revision\n" }]])
    expect(await identity(empty, 'C:\\work\\shop')).toEqual({ commit: null, dirty: null, why: 'failed' })
    const slow = fakeRunner([
      [/^rev-parse HEAD$/, { stdout: `${HEAD}\n` }],
      [/status/, { code: null, failure: 'timeout' }]
    ])
    expect(await identity(slow, 'C:\\work\\shop')).toEqual({ commit: HEAD, dirty: null, why: 'failed' })
  })
})
