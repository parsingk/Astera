// Git-flow against real git on temp repositories (git panel design §10, board G5e 3 and 4): setup, start, and a finish
// that merges, tags and deletes, stops on conflicts with a marker, and resumes without doing a step twice.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo } from '../../core/worktrees/testRepo'
import type { GitFlowConfig, GitFlowFinish } from '../../core/git/panelTypes'
import { continueOperation } from './operations'
import { finishFlow, forgetFlow, readFlow, setupFlow, startFlow } from './gitflow'

const CFG: GitFlowConfig = { production: 'main', develop: 'develop', feature: 'feature/', release: 'release/', hotfix: 'hotfix/', versionTag: 'v' }
const RELEASE: GitFlowFinish = { kind: 'release', name: '1.6.0', tag: 'v1.6.0', deleteBranch: true }

const write = (repo: string, rel: string, text: string): Promise<void> => fs.writeFile(path.join(repo, rel), text)
const head = (r: string): string => gitSync(r, ['symbolic-ref', '--short', 'HEAD'])
const has = (r: string, ref: string): boolean => {
  try {
    gitSync(r, ['rev-parse', '--verify', '-q', ref])
    return true
  } catch {
    return false
  }
}
const ancestor = (r: string, a: string, b: string): boolean => {
  try {
    gitSync(r, ['merge-base', '--is-ancestor', a, b])
    return true
  } catch {
    return false
  }
}
const marker = (r: string): string => path.resolve(r, gitSync(r, ['rev-parse', '--git-path', 'astera-flow-finish.json']))

async function repo(): Promise<string> {
  const r = await makeRepo('astera-flow-')
  gitSync(r, ['config', 'core.autocrlf', 'false'])
  return r
}

/** Set up, with release/1.6.0 started from develop and one commit on it. */
async function released(): Promise<string> {
  const r = await repo()
  expect(await setupFlow(r, CFG)).toEqual({ ok: true })
  expect(await startFlow(r, { kind: 'release', name: '1.6.0' })).toEqual({ ok: true })
  await write(r, 'r.txt', 'release\n')
  gitSync(r, ['add', '-A'])
  gitSync(r, ['commit', '-q', '-m', 'release notes'])
  return r
}

// Real git on temp repositories, merges included: about 9 s for the longest case alone, 27 s on the full local suite and
// past 30 s under more load (2026-12-12). The other Git panel suites give theirs 60 to 90 s too
const REAL_GIT = { timeout: 60_000 }

describe('setupFlow', REAL_GIT, () => {
  it('writes the settings, bugfix and support too, and creates develop at production without switching', async () => {
    const r = await repo()
    expect(await setupFlow(r, CFG)).toEqual({ ok: true })
    expect((await readFlow(r))?.config).toEqual(CFG)
    expect(gitSync(r, ['config', 'gitflow.prefix.bugfix'])).toBe('bugfix/')
    expect(gitSync(r, ['config', 'gitflow.prefix.support'])).toBe('support/')
    expect(gitSync(r, ['rev-parse', 'develop'])).toBe(gitSync(r, ['rev-parse', 'main']))
    expect(head(r)).toBe('main')
  })

  it('keeps a develop branch that exists, and the bugfix and support prefixes the git-flow program wrote', async () => {
    const r = await repo()
    gitSync(r, ['branch', 'develop'])
    await write(r, 'g.txt', 'g\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'main moves'])
    gitSync(r, ['config', 'gitflow.prefix.bugfix', 'fix-'])
    expect(await setupFlow(r, CFG)).toEqual({ ok: true })
    expect(gitSync(r, ['rev-parse', 'develop'])).toBe(gitSync(r, ['rev-parse', 'main~1']))
    expect(gitSync(r, ['config', 'gitflow.prefix.bugfix'])).toBe('fix-')
  })

  it('makes a missing develop tracking the remote one, not at production, as the git-flow program does', async () => {
    const r = await repo()
    gitSync(r, ['branch', 'develop'])
    gitSync(r, ['switch', '-q', 'develop'])
    await write(r, 'd.txt', 'develop moved on\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'develop moves'])
    gitSync(r, ['switch', '-q', 'main'])
    const origin = `${r}-origin.git`
    gitSync(path.dirname(r), ['clone', '-q', '--bare', r, origin])
    gitSync(r, ['remote', 'add', 'origin', origin])
    gitSync(r, ['fetch', '-q', 'origin'])
    const remoteDevelop = gitSync(r, ['rev-parse', 'refs/remotes/origin/develop'])
    gitSync(r, ['branch', '-q', '-D', 'develop'])
    expect(await setupFlow(r, CFG)).toEqual({ ok: true })
    expect(gitSync(r, ['rev-parse', 'refs/heads/develop'])).toBe(remoteDevelop)
    expect(gitSync(r, ['rev-parse', '--abbrev-ref', 'develop@{upstream}'])).toBe('origin/develop')
    expect(head(r)).toBe('main')
  })

  it('makes a production branch only the remote has tracking it, for a clone that checked out develop', async () => {
    const r = await repo()
    gitSync(r, ['branch', 'develop'])
    const origin = `${r}-origin.git`
    gitSync(path.dirname(r), ['clone', '-q', '--bare', r, origin])
    gitSync(r, ['remote', 'add', 'origin', origin])
    gitSync(r, ['fetch', '-q', 'origin'])
    gitSync(r, ['switch', '-q', 'develop'])
    gitSync(r, ['branch', '-q', '-D', 'main'])
    expect(await setupFlow(r, CFG)).toEqual({ ok: true })
    expect(gitSync(r, ['rev-parse', '--abbrev-ref', 'main@{upstream}'])).toBe('origin/main')
    expect((await readFlow(r))?.config).toEqual(CFG)
    expect(head(r)).toBe('develop')
  })

  it('refuses a production branch that does not exist and writes nothing', async () => {
    const r = await repo()
    expect((await setupFlow(r, { ...CFG, production: 'trunk' })).ok).toBe(false)
    expect((await readFlow(r))?.config).toBeNull()
    expect(has(r, 'refs/heads/develop')).toBe(false)
  })
})

describe('startFlow', REAL_GIT, () => {
  it('makes a feature from develop and a hotfix from production, switching to each', async () => {
    const r = await repo()
    await setupFlow(r, CFG)
    await write(r, 'd.txt', 'd\n')
    gitSync(r, ['switch', '-q', 'develop'])
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'develop moves'])
    expect(await startFlow(r, { kind: 'feature', name: 'catalog-search' })).toEqual({ ok: true })
    expect(head(r)).toBe('feature/catalog-search')
    expect(gitSync(r, ['rev-parse', 'HEAD'])).toBe(gitSync(r, ['rev-parse', 'develop']))
    expect(await startFlow(r, { kind: 'hotfix', name: '1.5.9' })).toEqual({ ok: true })
    expect(gitSync(r, ['rev-parse', 'HEAD'])).toBe(gitSync(r, ['rev-parse', 'main']))
  })

  it('refuses when git-flow is not set up', async () => {
    expect((await startFlow(await repo(), { kind: 'feature', name: 'x' })).ok).toBe(false)
  })
})

describe('finishFlow', REAL_GIT, () => {
  it('merges a release into production with a merge commit, tags it there, merges develop, ends on develop and deletes the branch', async () => {
    const r = await released()
    const tip = gitSync(r, ['rev-parse', 'HEAD'])
    expect(await finishFlow(r, RELEASE)).toEqual({ ok: true })
    expect(gitSync(r, ['rev-list', '--parents', '-n', '1', 'main']).split(' ')).toHaveLength(3)
    expect(gitSync(r, ['cat-file', '-t', 'v1.6.0'])).toBe('tag')
    expect(gitSync(r, ['tag', '-l', '--format=%(contents:subject)', 'v1.6.0'])).toBe('v1.6.0')
    expect(gitSync(r, ['rev-parse', 'v1.6.0^{commit}'])).toBe(gitSync(r, ['rev-parse', 'main']))
    expect(ancestor(r, tip, 'develop')).toBe(true)
    expect(head(r)).toBe('develop')
    expect(has(r, 'refs/heads/release/1.6.0')).toBe(false)
    expect((await readFlow(r))?.pending).toBeNull()
  })

  it('merges a feature into develop only, and keeps the branch when asked', async () => {
    const r = await repo()
    await setupFlow(r, CFG)
    await startFlow(r, { kind: 'feature', name: 'x' })
    await write(r, 'x.txt', 'x\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'x'])
    const mainBefore = gitSync(r, ['rev-parse', 'main'])
    expect(await finishFlow(r, { kind: 'feature', name: 'x', tag: '', deleteBranch: false })).toEqual({ ok: true })
    expect(gitSync(r, ['rev-parse', 'main'])).toBe(mainBefore)
    expect(ancestor(r, 'feature/x', 'develop')).toBe(true)
    expect(has(r, 'refs/heads/feature/x')).toBe(true)
    expect(head(r)).toBe('develop')
  })

  it('stops on conflicts in the first merge with the marker left, and the same finish resumes without merging twice', async () => {
    const r = await released()
    gitSync(r, ['switch', '-q', 'main'])
    await write(r, 'r.txt', 'hotfixed on main\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'main changes r'])
    gitSync(r, ['switch', '-q', 'release/1.6.0'])
    expect(await finishFlow(r, RELEASE)).toMatchObject({ ok: false, reason: 'conflicts' })
    expect((await readFlow(r))?.pending).toEqual(RELEASE)
    // Pressed again before 계속: a merge is in progress
    expect(await finishFlow(r, RELEASE)).toMatchObject({ ok: false, reason: 'moved' })
    await write(r, 'r.txt', 'resolved\n')
    gitSync(r, ['add', 'r.txt'])
    expect(await continueOperation(r, 'merge')).toEqual({ ok: true })
    expect(await finishFlow(r, RELEASE)).toEqual({ ok: true })
    expect(gitSync(r, ['rev-list', '--merges', '--count', 'main~1..main'])).toBe('1')
    expect(gitSync(r, ['tag', '-l', 'v*'])).toBe('v1.6.0')
    expect(gitSync(r, ['rev-parse', 'v1.6.0^{commit}'])).toBe(gitSync(r, ['rev-parse', 'main']))
    expect(ancestor(r, 'main~1', 'develop') || ancestor(r, gitSync(r, ['rev-parse', 'main^2']), 'develop')).toBe(true)
    expect(head(r)).toBe('develop')
    expect(has(r, 'refs/heads/release/1.6.0')).toBe(false)
    await expect(fs.stat(marker(r))).rejects.toThrow()
  })

  it('refuses a tag that already names a commit without the branch, before doing anything', async () => {
    const r = await released()
    gitSync(r, ['tag', 'v1.6.0', 'main'])
    const mainBefore = gitSync(r, ['rev-parse', 'main'])
    expect(await finishFlow(r, RELEASE)).toMatchObject({ ok: false, reason: 'exists' })
    expect(gitSync(r, ['rev-parse', 'main'])).toBe(mainBefore)
    expect((await readFlow(r))?.pending).toBeNull()
  })

  it('refuses a finish while a tracked file has uncommitted changes, before the marker or any merge; an untracked file is no bar', async () => {
    const r = await released()
    await write(r, 'f.txt', 'an edit not committed\n')
    expect(await finishFlow(r, RELEASE)).toEqual({ ok: false, reason: 'dirty', output: '' })
    await expect(fs.stat(marker(r))).rejects.toThrow()
    expect(ancestor(r, 'release/1.6.0', 'main')).toBe(false)
    expect(head(r)).toBe('release/1.6.0')
    gitSync(r, ['checkout', '--', 'f.txt'])
    await write(r, 'scratch.txt', 'untracked\n')
    expect(await finishFlow(r, RELEASE)).toEqual({ ok: true })
    expect(head(r)).toBe('develop')
  })

  it('refuses a finish from another branch when no marker names it', async () => {
    const r = await released()
    gitSync(r, ['switch', '-q', 'develop'])
    expect(await finishFlow(r, RELEASE)).toMatchObject({ ok: false, reason: 'moved' })
  })

  it('a branch git will not delete leaves the finish done, the marker gone and git saying why', async () => {
    const r = await released()
    // An upstream without the release commit: git calls the branch unmerged there, though develop holds it
    gitSync(r, ['update-ref', 'refs/remotes/origin/release/1.6.0', 'develop'])
    gitSync(r, ['config', 'remote.origin.url', path.join(r, 'nowhere')])
    gitSync(r, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'])
    gitSync(r, ['config', 'branch.release/1.6.0.remote', 'origin'])
    gitSync(r, ['config', 'branch.release/1.6.0.merge', 'refs/heads/release/1.6.0'])
    const answer = await finishFlow(r, RELEASE)
    expect(answer).toMatchObject({ ok: false, reason: 'failed' })
    expect(answer.ok === false ? answer.output : '').toMatch(/not fully merged/)
    expect(gitSync(r, ['rev-parse', 'v1.6.0^{commit}'])).toBe(gitSync(r, ['rev-parse', 'main']))
    expect(head(r)).toBe('develop')
    expect((await readFlow(r))?.pending).toBeNull()
  })
})

describe('readFlow and forgetFlow', REAL_GIT, () => {
  it('reads no setup as config null, ignores a marker whose branch is gone, and forgets a marker', async () => {
    const r = await repo()
    expect(await readFlow(r)).toEqual({ config: null, pending: null, found: {} })
    await setupFlow(r, CFG)
    await fs.writeFile(marker(r), JSON.stringify({ kind: 'feature', name: 'gone', tag: '', deleteBranch: true }))
    expect((await readFlow(r))?.pending).toBeNull()
    gitSync(r, ['branch', 'feature/here', 'develop'])
    await fs.writeFile(marker(r), JSON.stringify({ kind: 'feature', name: 'here', tag: '', deleteBranch: true }))
    expect((await readFlow(r))?.pending).toEqual({ kind: 'feature', name: 'here', tag: '', deleteBranch: true })
    expect(await forgetFlow(r)).toEqual({ ok: true })
    expect((await readFlow(r))?.pending).toBeNull()
  })
})

describe('readFlow settings git holds twice or in part', REAL_GIT, () => {
  it('takes the last value of a key, as git config --get does (a global prefix under a local one)', async () => {
    const r = await repo()
    await setupFlow(r, CFG)
    gitSync(r, ['config', '--add', 'gitflow.prefix.feature', 'feat/'])
    expect(gitSync(r, ['config', '--get', 'gitflow.prefix.feature'])).toBe('feat/')
    expect((await readFlow(r))?.config?.feature).toBe('feat/')
  })

  it('gives the settings found when they are not all there, so setup starts from them', async () => {
    const r = await repo()
    gitSync(r, ['config', 'gitflow.branch.master', 'main'])
    gitSync(r, ['config', 'gitflow.prefix.feature', 'feat-'])
    expect(await readFlow(r)).toEqual({ config: null, pending: null, found: { production: 'main', feature: 'feat-' } })
  })
})
