// Checkout, branch and tag writes on real repositories (git panel design §8).
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../../core/worktrees/git'
import { gitSync, makeRepo, tempDir, addOrigin } from '../../core/worktrees/testRepo'
import { checkout, createBranch, createTag, deleteBranch, deleteTag, renameBranch } from './refWrites'

const write = (repo: string, rel: string, text: string): Promise<void> => fs.writeFile(path.join(repo, rel), text)
const commitAll = (repo: string, msg: string): void => {
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-q', '-m', msg])
}
const current = (repo: string): string => gitSync(repo, ['branch', '--show-current'])
const tip = (repo: string, ref: string): string => gitSync(repo, ['rev-parse', ref])
const has = (repo: string, ref: string): boolean => gitSync(repo, ['for-each-ref', '--format=%(refname)', ref]) !== ''
const upstreamOf = (repo: string, branch: string): string => gitSync(repo, ['for-each-ref', '--format=%(upstream:short)', `refs/heads/${branch}`])

/** A repository with origin, and the remote branches `names` there, fetched. */
async function withRemoteBranches(...names: string[]): Promise<string> {
  const repo = await makeRepo('astera-gp-rw-')
  await addOrigin(repo)
  for (const n of names) gitSync(repo, ['push', '-q', 'origin', `HEAD:refs/heads/${n}`])
  gitSync(repo, ['fetch', '-q', 'origin'])
  return repo
}

describe('Git panel branch and tag writes', { timeout: 60_000 }, () => {
  it('checkout switches to a local branch, and answers failed with git output when a local change is in the way', async () => {
    const repo = await makeRepo('astera-gp-rw-')
    gitSync(repo, ['checkout', '-q', '-b', 'other'])
    await write(repo, 'f.txt', 'other side\n')
    commitAll(repo, 'other')
    gitSync(repo, ['checkout', '-q', 'main'])
    expect(await checkout(repo, { branch: 'other' })).toEqual({ ok: true })
    expect(current(repo)).toBe('other')

    gitSync(repo, ['checkout', '-q', 'main'])
    await write(repo, 'f.txt', 'mine, not committed\n')
    const before = gitSync(repo, ['status', '--porcelain'])
    const r = await checkout(repo, { branch: 'other' })
    expect(r).toMatchObject({ ok: false, reason: 'failed' })
    if (!r.ok) expect(r.output).toContain('f.txt')
    expect(current(repo)).toBe('main')
    expect(gitSync(repo, ['status', '--porcelain'])).toBe(before)
  })

  it('checkout of a remote branch creates a branch tracking it; an existing one tracking it is switched to; one tracking something else answers exists', async () => {
    const repo = await withRemoteBranches('feat', 'dup')
    expect(await checkout(repo, { remote: 'origin', branch: 'feat' })).toEqual({ ok: true })
    expect(current(repo)).toBe('feat')
    expect(upstreamOf(repo, 'feat')).toBe('origin/feat')

    gitSync(repo, ['checkout', '-q', 'main'])
    expect(await checkout(repo, { remote: 'origin', branch: 'feat' })).toEqual({ ok: true })
    expect(current(repo)).toBe('feat')

    gitSync(repo, ['checkout', '-q', 'main'])
    gitSync(repo, ['branch', 'dup'])
    expect(await checkout(repo, { remote: 'origin', branch: 'dup' })).toMatchObject({ ok: false, reason: 'exists' })
    expect(current(repo)).toBe('main')
    expect(upstreamOf(repo, 'dup')).toBe('')
  })

  it('createBranch from HEAD and from a commit, switching and not', async () => {
    const repo = await makeRepo('astera-gp-rw-')
    const first = tip(repo, 'HEAD')
    await write(repo, 'f.txt', 'two\n')
    commitAll(repo, 'two')
    expect(await createBranch(repo, { name: 'here', start: 'HEAD', switch: true })).toEqual({ ok: true })
    expect(current(repo)).toBe('here')
    expect(tip(repo, 'here')).toBe(tip(repo, 'main'))
    expect(await createBranch(repo, { name: 'back', start: first, switch: false })).toEqual({ ok: true })
    expect(current(repo)).toBe('here')
    expect(tip(repo, 'back')).toBe(first)
    expect(await createBranch(repo, { name: 'here', start: 'HEAD', switch: false })).toMatchObject({ ok: false, reason: 'failed' })
  })

  it('createBranch makes 기능/한글', async () => {
    const repo = await makeRepo('astera-gp-rw-')
    expect(await createBranch(repo, { name: '기능/한글', start: 'HEAD', switch: true })).toEqual({ ok: true })
    expect(current(repo)).toBe('기능/한글')
    expect(has(repo, 'refs/heads/기능/한글')).toBe(true)
  })

  it('renameBranch keeps the upstream', async () => {
    const repo = await withRemoteBranches('b')
    gitSync(repo, ['branch', '--track', 'b', 'origin/b'])
    expect(await renameBranch(repo, 'b', 'c')).toEqual({ ok: true })
    expect(has(repo, 'refs/heads/b')).toBe(false)
    expect(upstreamOf(repo, 'c')).toBe('origin/b')
  })

  it('deleteBranch deletes a merged branch, refuses an unmerged one with git output, and deletes it when forced', async () => {
    const repo = await makeRepo('astera-gp-rw-')
    gitSync(repo, ['branch', 'm'])
    expect(await deleteBranch(repo, 'm', false)).toEqual({ ok: true })
    expect(has(repo, 'refs/heads/m')).toBe(false)

    gitSync(repo, ['checkout', '-q', '-b', 'u'])
    await write(repo, 'u.txt', 'u\n')
    commitAll(repo, 'u')
    gitSync(repo, ['checkout', '-q', 'main'])
    const r = await deleteBranch(repo, 'u', false)
    expect(r).toMatchObject({ ok: false, reason: 'failed' })
    if (!r.ok) expect(r.output).toContain('u')
    expect(has(repo, 'refs/heads/u')).toBe(true)
    expect(await deleteBranch(repo, 'u', true)).toEqual({ ok: true })
    expect(has(repo, 'refs/heads/u')).toBe(false)
  })

  it('deleteBranch without force deletes a branch merged into HEAD whose upstream lacks those commits', async () => {
    const repo = await withRemoteBranches('feat')
    gitSync(repo, ['checkout', '-q', '-b', 'feat', '--track', 'origin/feat'])
    await write(repo, 'g.txt', 'feat work\n')
    commitAll(repo, 'feat work')
    gitSync(repo, ['checkout', '-q', 'main'])
    gitSync(repo, ['merge', '-q', '--no-ff', '--no-edit', 'feat'])
    expect(await deleteBranch(repo, 'feat', false)).toEqual({ ok: true })
    expect(has(repo, 'refs/heads/feat')).toBe(false)
  })

  it('createTag makes a lightweight tag without a message and an annotated one from a message file', async () => {
    const repo = await makeRepo('astera-gp-rw-')
    expect(await createTag(repo, { name: 'light', at: 'HEAD', message: '' })).toEqual({ ok: true })
    expect(gitSync(repo, ['cat-file', '-t', 'light'])).toBe('commit')
    // A line starting with '#' stays: git tag strips such lines by default, as if they were editor comments
    const message = '#12 첫 줄\n\n둘째 줄'
    expect(await createTag(repo, { name: 'v1.0', at: tip(repo, 'HEAD'), message })).toEqual({ ok: true })
    expect(gitSync(repo, ['cat-file', '-t', 'v1.0'])).toBe('tag')
    expect(gitSync(repo, ['for-each-ref', '--format=%(contents)', 'refs/tags/v1.0'])).toBe(message)
  })

  it('createTag without a message makes a lightweight tag even when tag.gpgSign asks for signed ones, opening no editor', async () => {
    const repo = await makeRepo('astera-gp-rw-')
    gitSync(repo, ['config', 'tag.gpgSign', 'true'])
    // An editor that fails: a tag that wanted a message would fail with it
    const editor = process.env.GIT_EDITOR
    process.env.GIT_EDITOR = 'false'
    try {
      expect(await createTag(repo, { name: 'light', at: 'HEAD', message: '' })).toEqual({ ok: true })
    } finally {
      if (editor === undefined) delete process.env.GIT_EDITOR
      else process.env.GIT_EDITOR = editor
    }
    expect(gitSync(repo, ['cat-file', '-t', 'refs/tags/light'])).toBe('commit')
  })

  it('createTag with a message answers identity when git cannot name the tagger', async () => {
    const repo = await makeRepo('astera-gp-rw-')
    gitSync(repo, ['config', '--unset', 'user.name'])
    gitSync(repo, ['config', '--unset', 'user.email'])
    gitSync(repo, ['config', 'user.useConfigOnly', 'true'])
    const empty = path.join(await tempDir('astera-gprw-cfg-'), 'gitconfig')
    await write(path.dirname(empty), 'gitconfig', '')
    const run: typeof git = (args, o) => git(args, { ...o, env: { GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' } })
    expect(await createTag(repo, { name: 'a', at: 'HEAD', message: 'm' }, run)).toMatchObject({ ok: false, reason: 'identity' })
  })

  it('deleteTag deletes a tag', async () => {
    const repo = await makeRepo('astera-gp-rw-')
    gitSync(repo, ['tag', 't'])
    expect(await deleteTag(repo, 't')).toEqual({ ok: true })
    expect(has(repo, 'refs/tags/t')).toBe(false)
  })
})
