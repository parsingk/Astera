// Merge, rebase, cherry-pick, revert and reset against real git on temp repositories (git panel design §9). Every
// fixture sets an editor that fails, so a write that opened one would fail with it.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo, addOrigin } from '../../core/worktrees/testRepo'
import { readOperation } from './reads'
import { cherryPick, merge, rebase, reset, revert } from './operations'

const write = (repo: string, rel: string, text: string): Promise<void> => fs.writeFile(path.join(repo, rel), text)
const read = (repo: string, rel: string): Promise<string> => fs.readFile(path.join(repo, rel), 'utf8')
const exists = (repo: string, rel: string): Promise<boolean> => fs.stat(path.join(repo, rel)).then(() => true, () => false)
const commitAll = (repo: string, msg: string): void => {
  gitSync(repo, ['add', '-A'])
  gitSync(repo, ['commit', '-q', '-m', msg])
}
const tip = (repo: string, ref: string): string => gitSync(repo, ['rev-parse', ref])
const parents = (repo: string, ref: string): string[] => gitSync(repo, ['rev-list', '--parents', '-n', '1', ref]).split(' ').slice(1)
const subject = (repo: string, ref = 'HEAD'): string => gitSync(repo, ['log', '-1', '--format=%s', ref])

async function noEditor(): Promise<string> {
  const repo = await makeRepo('astera-gp-op-')
  gitSync(repo, ['config', 'core.editor', 'false'])
  gitSync(repo, ['config', 'sequence.editor', 'false'])
  // Line endings left as written: this machine's git may have core.autocrlf=true
  gitSync(repo, ['config', 'core.autocrlf', 'false'])
  return repo
}

/** a.txt "base", then "feature" on feature and "main" on main, which is checked out. */
async function conflict(): Promise<string> {
  const repo = await noEditor()
  await write(repo, 'a.txt', 'base\n')
  commitAll(repo, 'base')
  gitSync(repo, ['switch', '-q', '-c', 'feature'])
  await write(repo, 'a.txt', 'feature\n')
  commitAll(repo, 'feature change')
  gitSync(repo, ['switch', '-q', 'main'])
  await write(repo, 'a.txt', 'main\n')
  commitAll(repo, 'main change')
  return repo
}

/** feature adds b.txt, main changes c.txt: they merge without a conflict. main is checked out. */
async function clean(): Promise<string> {
  const repo = await noEditor()
  await write(repo, 'a.txt', 'base\n')
  commitAll(repo, 'base')
  gitSync(repo, ['switch', '-q', '-c', 'feature'])
  await write(repo, 'b.txt', 'b\n')
  commitAll(repo, 'add b')
  gitSync(repo, ['switch', '-q', 'main'])
  await write(repo, 'c.txt', 'c\n')
  commitAll(repo, 'add c')
  return repo
}

describe('Git panel operations', { timeout: 90_000 }, () => {
  it('merges a branch with a merge commit when asked, under git usual message', async () => {
    const repo = await clean()
    expect(await merge(repo, { target: { branch: 'feature' }, noFf: true })).toEqual({ ok: true })
    expect(parents(repo, 'HEAD')).toHaveLength(2)
    expect(subject(repo)).toBe("Merge branch 'feature'")
  })

  it('fast-forwards when it can and no merge commit is asked for', async () => {
    const repo = await clean()
    gitSync(repo, ['reset', '-q', '--hard', 'HEAD~1'])
    expect(await merge(repo, { target: { branch: 'feature' }, noFf: false })).toEqual({ ok: true })
    expect(tip(repo, 'HEAD')).toBe(tip(repo, 'feature'))
    expect(parents(repo, 'HEAD')).toHaveLength(1)
  })

  it('merges the branch, not a tag of the same name', async () => {
    const repo = await clean()
    gitSync(repo, ['tag', 'feature', 'HEAD~1'])
    expect(await merge(repo, { target: { branch: 'feature' }, noFf: true })).toEqual({ ok: true })
    expect(tip(repo, 'HEAD^2')).toBe(tip(repo, 'refs/heads/feature'))
  })

  it('merges a remote branch by its remote-tracking ref', async () => {
    const repo = await clean()
    await addOrigin(repo)
    gitSync(repo, ['push', '-q', 'origin', 'feature'])
    gitSync(repo, ['branch', '-q', '-D', 'feature'])
    expect(await merge(repo, { target: { remote: 'origin', branch: 'feature' }, noFf: true })).toEqual({ ok: true })
    expect(subject(repo)).toBe("Merge remote-tracking branch 'origin/feature'")
    expect(await exists(repo, 'b.txt')).toBe(true)
  })

  it('answers conflicts when a merge stops on one, and leaves it in progress', async () => {
    const repo = await conflict()
    const r = await merge(repo, { target: { branch: 'feature' }, noFf: false })
    expect(r).toMatchObject({ ok: false, reason: 'conflicts' })
    expect(r.ok ? '' : r.output).toContain('a.txt')
    expect(await readOperation(repo)).toEqual({ kind: 'merge' })
  })

  it('answers failed and starts nothing when local changes are in the way', async () => {
    const repo = await conflict()
    await write(repo, 'a.txt', 'edited\n')
    expect(await merge(repo, { target: { branch: 'feature' }, noFf: false })).toMatchObject({ ok: false, reason: 'failed' })
    expect(await readOperation(repo)).toBeNull()
    expect(await read(repo, 'a.txt')).toBe('edited\n')
  })

  it('rebases the current branch onto a branch', async () => {
    const repo = await clean()
    gitSync(repo, ['switch', '-q', 'feature'])
    expect(await rebase(repo, { branch: 'main' })).toEqual({ ok: true })
    expect(tip(repo, 'HEAD~1')).toBe(tip(repo, 'main'))
    expect(subject(repo)).toBe('add b')
  })

  it('answers conflicts when a rebase stops on one', async () => {
    const repo = await conflict()
    gitSync(repo, ['switch', '-q', 'feature'])
    expect(await rebase(repo, { branch: 'main' })).toMatchObject({ ok: false, reason: 'conflicts' })
    expect(await readOperation(repo)).toMatchObject({ kind: 'rebase', branch: 'feature' })
  })

  it('cherry-picks a commit as a new commit with its message', async () => {
    const repo = await clean()
    const picked = tip(repo, 'feature')
    expect(await cherryPick(repo, picked)).toEqual({ ok: true })
    expect(subject(repo)).toBe('add b')
    expect(tip(repo, 'HEAD')).not.toBe(picked)
    expect(await read(repo, 'b.txt')).toBe('b\n')
  })

  it('cherry-picks and reverts a merge commit against its first parent', async () => {
    const repo = await clean()
    gitSync(repo, ['merge', '-q', '--no-ff', '--no-edit', 'feature'])
    const mergeHash = tip(repo, 'HEAD')
    gitSync(repo, ['switch', '-q', '-c', 'side', 'HEAD~1'])
    expect(await cherryPick(repo, mergeHash)).toEqual({ ok: true })
    expect(await read(repo, 'b.txt')).toBe('b\n')
    gitSync(repo, ['switch', '-q', 'main'])
    expect(await revert(repo, mergeHash)).toEqual({ ok: true })
    expect(await exists(repo, 'b.txt')).toBe(false)
  })

  it('reverts a commit with git usual message', async () => {
    const repo = await clean()
    expect(await revert(repo, tip(repo, 'HEAD'))).toEqual({ ok: true })
    expect(subject(repo)).toBe('Revert "add c"')
    expect(await exists(repo, 'c.txt')).toBe(false)
  })

  it('resets soft, mixed and hard as git does, leaving untracked files', async () => {
    const repo = await clean()
    const back = tip(repo, 'HEAD~1')
    const top = tip(repo, 'HEAD')
    await write(repo, 'u.txt', 'untracked\n')
    expect(await reset(repo, { hash: back, mode: 'soft' })).toEqual({ ok: true })
    expect(gitSync(repo, ['status', '--porcelain'])).toContain('A  c.txt')
    gitSync(repo, ['reset', '-q', '--hard', top])
    expect(await reset(repo, { hash: back, mode: 'mixed' })).toEqual({ ok: true })
    expect(gitSync(repo, ['status', '--porcelain'])).toContain('?? c.txt')
    gitSync(repo, ['reset', '-q', '--hard', top])
    expect(await reset(repo, { hash: back, mode: 'hard' })).toEqual({ ok: true })
    expect(await exists(repo, 'c.txt')).toBe(false)
    expect(await read(repo, 'u.txt')).toBe('untracked\n')
    expect(tip(repo, 'HEAD')).toBe(back)
  })
})
