// Fetch, pull and push against a local bare remote (git panel design §8, Verification: "on a local bare remote for G3"),
// with a second clone standing in for someone else. Never a network remote.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo, tempDir, addOrigin } from '../worktrees/testRepo'
import { addRemote, deleteRemoteRef, fetch, pull, push, readUpstreams, removeRemote, renameRemote } from './remotes'

const write = (repo: string, rel: string, text: string): Promise<void> => fs.writeFile(path.join(repo, rel), text)
const commitAll = (repo: string, msg: string): void => {
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-q', '-m', msg])
}
const tip = (repo: string, ref: string): string => gitSync(repo, ['rev-parse', ref])
const has = (repo: string, ref: string): boolean => gitSync(repo, ['for-each-ref', '--format=%(refname)', ref]) !== ''
const refsOf = (repo: string): string[] => gitSync(repo, ['for-each-ref', '--format=%(refname)']).split('\n').filter((l) => l !== '')
const upstreamOf = (repo: string, branch: string): string => gitSync(repo, ['rev-parse', '--abbrev-ref', `${branch}@{upstream}`])
const live = (): AbortSignal => new AbortController().signal

/** A repository with origin (a bare repository), and another clone of origin. */
async function pair(): Promise<{ repo: string; bare: string; other: string }> {
  const repo = await makeRepo('astera-gp-r-')
  const bare = await addOrigin(repo)
  const other = await tempDir('astera-gp-o-')
  gitSync(other, ['clone', '-q', bare, '.'])
  gitSync(other, ['config', 'user.email', 'o@t.com'])
  gitSync(other, ['config', 'user.name', 'Other'])
  // An editor that fails: a pull that opened one would fail with it
  gitSync(repo, ['config', 'core.editor', 'false'])
  return { repo, bare, other }
}

describe('Git panel remote writes', { timeout: 90_000 }, () => {
  it('fetch brings a branch another clone pushed, and prune drops one it deleted', async () => {
    const { repo, other } = await pair()
    gitSync(other, ['push', '-q', 'origin', 'HEAD:refs/heads/feat'])
    expect(await fetch(repo, { prune: false }, live())).toEqual({ ok: true })
    expect(has(repo, 'refs/remotes/origin/feat')).toBe(true)
    gitSync(other, ['push', '-q', 'origin', ':refs/heads/feat'])
    expect(await fetch(repo, { prune: false }, live())).toEqual({ ok: true })
    expect(has(repo, 'refs/remotes/origin/feat')).toBe(true)
    expect(await fetch(repo, { prune: true }, live())).toEqual({ ok: true })
    expect(has(repo, 'refs/remotes/origin/feat')).toBe(false)
  })

  it('fetch with an aborted signal answers cancelled and moves no ref', async () => {
    const { repo, other } = await pair()
    gitSync(other, ['push', '-q', 'origin', 'HEAD:refs/heads/late'])
    const stop = new AbortController()
    stop.abort()
    expect(await fetch(repo, { prune: false }, stop.signal)).toEqual({ ok: false, reason: 'cancelled', output: '' })
    expect(has(repo, 'refs/remotes/origin/late')).toBe(false)
  })

  it('pull merges by default and rebases when asked, starting no editor', async () => {
    const { repo, other } = await pair()
    await write(other, 'b.txt', 'b\n')
    commitAll(other, 'other b')
    gitSync(other, ['push', '-q'])
    await write(repo, 'c.txt', 'c\n')
    commitAll(repo, 'mine c')
    expect(await pull(repo, { remote: 'origin', branch: 'main', rebase: false })).toEqual({ ok: true })
    expect(gitSync(repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ')).toHaveLength(3)

    await write(other, 'd.txt', 'd\n')
    commitAll(other, 'other d')
    gitSync(other, ['push', '-q'])
    await write(repo, 'e.txt', 'e\n')
    commitAll(repo, 'mine e')
    expect(await pull(repo, { remote: 'origin', branch: 'main', rebase: true })).toEqual({ ok: true })
    // Rebased: my commits sit on top of the remote's, with no merge commit between
    expect(gitSync(repo, ['rev-list', '--merges', 'origin/main..HEAD'])).toBe('')
    expect(gitSync(repo, ['log', '--format=%s', 'origin/main..HEAD']).split('\n')).toEqual(['mine e', 'mine c'])
  })

  it('pull of a branch that shares its name with a tag on the remote merges the branch, not the tag', async () => {
    const { repo, other } = await pair()
    gitSync(other, ['tag', 'rel'])
    gitSync(other, ['push', '-q', 'origin', 'refs/tags/rel'])
    gitSync(other, ['checkout', '-q', '-b', 'rel'])
    await write(other, 'r.txt', 'r\n')
    commitAll(other, 'on rel')
    gitSync(other, ['push', '-q', 'origin', 'refs/heads/rel'])
    expect(await pull(repo, { remote: 'origin', branch: 'rel', rebase: false })).toEqual({ ok: true })
    expect(tip(repo, 'HEAD')).toBe(tip(other, 'refs/heads/rel'))
  })

  it('answers conflicts when a pull stops on one, leaving the file conflicted in status', async () => {
    const { repo, other } = await pair()
    await write(other, 'f.txt', 'theirs\n')
    commitAll(other, 'other f')
    gitSync(other, ['push', '-q'])
    await write(repo, 'f.txt', 'mine\n')
    commitAll(repo, 'mine f')
    const r = await pull(repo, { remote: 'origin', branch: 'main', rebase: false })
    expect(r).toMatchObject({ ok: false, reason: 'conflicts' })
    expect(gitSync(repo, ['status', '--porcelain'])).toContain('UU f.txt')
    // Pulled again while that merge is still conflicted: git refuses, which is not a new stop
    const again = await pull(repo, { remote: 'origin', branch: 'main', rebase: false })
    expect(again).toMatchObject({ ok: false, reason: 'failed' })
  })

  it('push of a new branch sets its upstream; a branch tracking another remote keeps it', async () => {
    const { repo } = await pair()
    const mirror = await tempDir('astera-gp-m-')
    gitSync(mirror, ['init', '-q', '--bare', '-b', 'main'])
    gitSync(repo, ['remote', 'add', 'mirror', mirror])
    gitSync(repo, ['branch', 'newb'])
    gitSync(repo, ['branch', 'm'])
    gitSync(repo, ['push', '-q', '-u', 'mirror', 'm'])
    expect(await push(repo, { remote: 'origin', branches: ['newb', 'm'], tags: [], force: false })).toEqual({ ok: true })
    expect(upstreamOf(repo, 'newb')).toBe('origin/newb')
    expect(upstreamOf(repo, 'm')).toBe('mirror/m')
    expect(has(repo, 'refs/remotes/origin/m')).toBe(true)
  })

  it('push of a new branch sets its upstream in a single-branch clone, and beside a local branch named origin/<it>', async () => {
    const { bare } = await pair()
    const single = await tempDir('astera-gp-s-')
    gitSync(single, ['clone', '-q', '--single-branch', '-b', 'main', bare, '.'])
    gitSync(single, ['checkout', '-q', '-b', 'solo'])
    expect(await push(single, { remote: 'origin', branches: ['solo'], tags: [], force: false })).toEqual({ ok: true })
    expect(gitSync(single, ['config', 'branch.solo.remote'])).toBe('origin')
    expect(gitSync(single, ['config', 'branch.solo.merge'])).toBe('refs/heads/solo')

    gitSync(single, ['branch', 'origin/twin'])
    gitSync(single, ['checkout', '-q', '-b', 'twin'])
    expect(await push(single, { remote: 'origin', branches: ['twin'], tags: [], force: false })).toEqual({ ok: true })
    expect(gitSync(single, ['config', 'branch.twin.remote'])).toBe('origin')
    expect(gitSync(single, ['config', 'branch.twin.merge'])).toBe('refs/heads/twin')
  })

  it('push answers rejected when the remote has a commit this one lacks, and force-with-lease with no fetch since is rejected too', async () => {
    const { repo, bare, other } = await pair()
    await write(other, 'b.txt', 'b\n')
    commitAll(other, 'other b')
    gitSync(other, ['push', '-q'])
    const theirs = tip(bare, 'main')
    await write(repo, 'c.txt', 'c\n')
    commitAll(repo, 'mine c')
    expect(await push(repo, { remote: 'origin', branches: ['main'], tags: [], force: false })).toMatchObject({ ok: false, reason: 'rejected' })
    expect(await push(repo, { remote: 'origin', branches: ['main'], tags: [], force: true })).toMatchObject({ ok: false, reason: 'rejected' })
    expect(tip(bare, 'main')).toBe(theirs)
  })

  it('a forced push after a fetch that brought someone else a commit is rejected until that commit is taken in, then replaces', async () => {
    const { repo, bare, other } = await pair()
    await write(other, 'b.txt', 'b\n')
    commitAll(other, 'other b')
    gitSync(other, ['push', '-q'])
    await write(repo, 'c.txt', 'c\n')
    commitAll(repo, 'mine c')
    // The fetch moves the lease to their commit: force-with-lease alone would overwrite it unseen
    expect(await fetch(repo, { prune: false }, live())).toEqual({ ok: true })
    expect(await push(repo, { remote: 'origin', branches: ['main'], tags: [], force: true })).toMatchObject({ ok: false, reason: 'rejected' })
    expect(tip(bare, 'main')).toBe(tip(other, 'HEAD'))

    gitSync(repo, ['rebase', '-q', 'origin/main'])
    expect(await push(repo, { remote: 'origin', branches: ['main'], tags: [], force: false })).toEqual({ ok: true })
    gitSync(repo, ['commit', '-q', '--amend', '-m', 'mine c, reworded'])
    expect(await push(repo, { remote: 'origin', branches: ['main'], tags: [], force: true })).toEqual({ ok: true })
    expect(tip(bare, 'main')).toBe(tip(repo, 'HEAD'))
  })

  it('push of 기능/한글 and of the tag v1.0 arrive byte for byte', async () => {
    const { repo, bare } = await pair()
    gitSync(repo, ['branch', '기능/한글'])
    gitSync(repo, ['tag', 'v1.0'])
    gitSync(repo, ['tag', 'v2.0'])
    expect(await push(repo, { remote: 'origin', branches: ['기능/한글'], tags: ['v1.0'], force: false })).toEqual({ ok: true })
    expect(refsOf(bare)).toEqual(expect.arrayContaining(['refs/heads/기능/한글', 'refs/tags/v1.0']))
    expect(refsOf(bare)).not.toContain('refs/tags/v2.0')
    expect(upstreamOf(repo, '기능/한글')).toBe('origin/기능/한글')
    expect(await push(repo, { remote: 'origin', branches: [], tags: 'all', force: false })).toEqual({ ok: true })
    expect(refsOf(bare)).toContain('refs/tags/v2.0')
  })

  it('deleteRemoteRef deletes a branch and a tag on the remote', async () => {
    const { repo, bare } = await pair()
    gitSync(repo, ['tag', 't1'])
    gitSync(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/x', 'refs/tags/t1'])
    expect(await deleteRemoteRef(repo, { remote: 'origin', kind: 'branch', name: 'x' })).toEqual({ ok: true })
    expect(await deleteRemoteRef(repo, { remote: 'origin', kind: 'tag', name: 't1' })).toEqual({ ok: true })
    expect(refsOf(bare)).not.toContain('refs/heads/x')
    expect(refsOf(bare)).not.toContain('refs/tags/t1')
    expect(has(repo, 'refs/tags/t1')).toBe(true)
  })

  it('a push to an ssh remote that cannot answer fails within 30 seconds', async () => {
    const { repo } = await pair()
    gitSync(repo, ['remote', 'add', 'dead', 'ssh://nobody@127.0.0.1:9/x.git'])
    const started = Date.now()
    const r = await push(repo, { remote: 'dead', branches: ['main'], tags: [], force: false })
    expect(r.ok).toBe(false)
    expect(Date.now() - started).toBeLessThan(30_000)
  })

  it('adds a remote without reaching it, renames it with the upstream that named it, and removes it with its branches', async () => {
    const { repo, bare } = await pair()
    expect(await addRemote(repo, { name: 'mirror', url: 'https://example.invalid/never.git' })).toEqual({ ok: true })
    expect(gitSync(repo, ['config', '--get', 'remote.mirror.url'])).toBe('https://example.invalid/never.git')
    expect(has(repo, 'refs/remotes/mirror')).toBe(false)
    expect(await addRemote(repo, { name: 'mirror', url: bare })).toMatchObject({ ok: false, reason: 'failed' })
    expect(await fetch(repo, { prune: false, remote: 'origin' }, live())).toEqual({ ok: true })
    expect(upstreamOf(repo, 'main')).toBe('origin/main')
    expect(await renameRemote(repo, 'origin', 'home')).toEqual({ ok: true })
    expect(upstreamOf(repo, 'main')).toBe('home/main')
    expect(has(repo, 'refs/remotes/home/main')).toBe(true)
    expect(await removeRemote(repo, 'home')).toEqual({ ok: true })
    expect(refsOf(repo).filter((r) => r.startsWith('refs/remotes/'))).toEqual([])
    expect(await removeRemote(repo, 'home')).toMatchObject({ ok: false, reason: 'failed' })
  })

  it('fetches one remote alone when it is named', async () => {
    const { repo, bare, other } = await pair()
    gitSync(repo, ['remote', 'add', 'second', bare])
    gitSync(other, ['push', '-q', 'origin', 'HEAD:refs/heads/feat'])
    expect(await fetch(repo, { prune: false, remote: 'second' }, live())).toEqual({ ok: true })
    expect(has(repo, 'refs/remotes/second/feat')).toBe(true)
    expect(has(repo, 'refs/remotes/origin/feat')).toBe(false)
  })
})

// Server Git writes (R2b Part 2): the server's Pull asks which remote and branch the current branch follows
describe('readUpstreams', { timeout: 60_000 }, () => {
  it("names each branch's upstream remote and ref", async () => {
    const { other } = await pair()
    const branch = gitSync(other, ['symbolic-ref', '--short', 'HEAD'])
    const ups = await readUpstreams(other)
    expect(ups?.get(branch)).toEqual({ remote: 'origin', ref: `refs/heads/${branch}` })
  })
})
