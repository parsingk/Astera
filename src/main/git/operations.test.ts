// Merge, rebase, cherry-pick, revert and reset against real git on temp repositories (git panel design §9). Every
// fixture sets an editor that fails, so a write that opened one would fail with it.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gitSync, makeRepo, addOrigin } from '../../core/worktrees/testRepo'
import { readOperation } from './reads'
import { abortOperation, cherryPick, continueOperation, markResolved, merge, rebase, reset, resolveSide, revert, skipOperation } from './operations'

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

/** A merge of feature into main stopped on a.txt. */
async function mergeStopped(): Promise<string> {
  const repo = await conflict()
  expect(() => gitSync(repo, ['merge', 'feature'])).toThrow()
  return repo
}
const unmerged = (repo: string): string => gitSync(repo, ['ls-files', '-u'])

describe('Git panel operations: continue, abort, skip and resolve', { timeout: 90_000 }, () => {
  it('finishes a merge with git message and no conflict comments', async () => {
    const repo = await mergeStopped()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'merge', force: false })).toEqual({ ok: true })
    expect(await continueOperation(repo, 'merge')).toEqual({ ok: true })
    expect(parents(repo, 'HEAD')).toHaveLength(2)
    expect(gitSync(repo, ['log', '-1', '--format=%B']).trim()).toBe("Merge branch 'feature'")
    expect(await readOperation(repo)).toBeNull()
  })

  it('continues a rebase to its end without an editor', async () => {
    const repo = await conflict()
    gitSync(repo, ['switch', '-q', 'feature'])
    expect(() => gitSync(repo, ['rebase', 'main'])).toThrow()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'rebase', force: false })).toEqual({ ok: true })
    expect(await continueOperation(repo, 'rebase')).toEqual({ ok: true })
    expect(await readOperation(repo)).toBeNull()
    expect(subject(repo)).toBe('feature change')
    expect(tip(repo, 'HEAD~1')).toBe(tip(repo, 'main'))
  })

  it('continues a cherry-pick keeping the picked commit message', async () => {
    const repo = await conflict()
    expect(() => gitSync(repo, ['cherry-pick', 'feature'])).toThrow()
    await write(repo, 'a.txt', 'both\n')
    expect(await markResolved(repo, { path: 'a.txt', force: false })).toEqual({ ok: true })
    expect(await continueOperation(repo, 'cherryPick')).toEqual({ ok: true })
    expect(gitSync(repo, ['log', '-1', '--format=%B']).trim()).toBe('feature change')
    expect(await readOperation(repo)).toBeNull()
  })

  it('refuses to continue while a file is conflicted, changing nothing', async () => {
    const repo = await mergeStopped()
    const before = tip(repo, 'HEAD')
    const r = await continueOperation(repo, 'merge')
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.output).not.toBe('')
    expect(tip(repo, 'HEAD')).toBe(before)
    expect(await readOperation(repo)).toEqual({ kind: 'merge' })
  })

  it('aborts a merge, a rebase and a cherry-pick back to where it started', async () => {
    const repo = await mergeStopped()
    const before = tip(repo, 'HEAD')
    expect(await abortOperation(repo, 'merge')).toEqual({ ok: true })
    expect(tip(repo, 'HEAD')).toBe(before)
    expect(await readOperation(repo)).toBeNull()
    expect(() => gitSync(repo, ['cherry-pick', 'feature'])).toThrow()
    expect(await abortOperation(repo, 'cherryPick')).toEqual({ ok: true })
    expect(tip(repo, 'HEAD')).toBe(before)
    gitSync(repo, ['switch', '-q', 'feature'])
    const feature = tip(repo, 'HEAD')
    expect(() => gitSync(repo, ['rebase', 'main'])).toThrow()
    expect(await abortOperation(repo, 'rebase')).toEqual({ ok: true })
    expect(tip(repo, 'HEAD')).toBe(feature)
    expect(await readOperation(repo)).toBeNull()
  })

  it('skips the rebase step that came out empty', async () => {
    const repo = await conflict()
    gitSync(repo, ['switch', '-q', 'feature'])
    expect(() => gitSync(repo, ['rebase', 'main'])).toThrow()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'other', kind: 'rebase', force: false })).toEqual({ ok: true })
    expect(await skipOperation(repo, { kind: 'rebase', step: 1, commit: null })).toEqual({ ok: true })
    expect(await readOperation(repo)).toBeNull()
    expect(tip(repo, 'HEAD')).toBe(tip(repo, 'main'))
  })

  it('answers moved and does nothing when another operation is in progress', async () => {
    const repo = await mergeStopped()
    const before = tip(repo, 'HEAD')
    expect(await continueOperation(repo, 'rebase')).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await abortOperation(repo, 'cherryPick')).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await skipOperation(repo, { kind: 'revert', step: null, commit: null })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(tip(repo, 'HEAD')).toBe(before)
    expect(await readOperation(repo)).toEqual({ kind: 'merge' })
  })

  it('answers moved when nothing is in progress', async () => {
    const repo = await conflict()
    expect(await continueOperation(repo, 'merge')).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await abortOperation(repo, 'merge')).toEqual({ ok: false, reason: 'moved', output: '' })
  })

  it('takes one side of a conflicted file and marks it resolved', async () => {
    const repo = await mergeStopped()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'merge', force: false })).toEqual({ ok: true })
    expect(await read(repo, 'a.txt')).toBe('main\n')
    expect(unmerged(repo)).toBe('')
    gitSync(repo, ['merge', '--abort'])
    expect(() => gitSync(repo, ['merge', 'feature'])).toThrow()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'other', kind: 'merge', force: false })).toEqual({ ok: true })
    expect(await read(repo, 'a.txt')).toBe('feature\n')
    expect(unmerged(repo)).toBe('')
  })

  it('gives the replayed commit for mine during a rebase', async () => {
    const repo = await conflict()
    gitSync(repo, ['switch', '-q', 'feature'])
    expect(() => gitSync(repo, ['rebase', 'main'])).toThrow()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'rebase', force: false })).toEqual({ ok: true })
    expect(await read(repo, 'a.txt')).toBe('feature\n')
  })

  it('removes the file when the chosen side deleted it, and keeps it otherwise', async () => {
    const repo = await noEditor()
    await write(repo, 'a.txt', 'base\n')
    commitAll(repo, 'base')
    gitSync(repo, ['switch', '-q', '-c', 'feature'])
    gitSync(repo, ['rm', '-q', 'a.txt'])
    gitSync(repo, ['commit', '-q', '-m', 'delete a'])
    gitSync(repo, ['switch', '-q', 'main'])
    await write(repo, 'a.txt', 'main\n')
    commitAll(repo, 'main change')
    expect(() => gitSync(repo, ['merge', 'feature'])).toThrow()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'other', kind: 'merge', force: false })).toEqual({ ok: true })
    expect(await exists(repo, 'a.txt')).toBe(false)
    expect(gitSync(repo, ['ls-files', 'a.txt'])).toBe('')
    expect(unmerged(repo)).toBe('')
    gitSync(repo, ['merge', '--abort'])
    expect(() => gitSync(repo, ['merge', 'feature'])).toThrow()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'merge', force: false })).toEqual({ ok: true })
    expect(await read(repo, 'a.txt')).toBe('main\n')
    expect(unmerged(repo)).toBe('')
  })

  it('answers moved and leaves the working edits of a file no longer conflicted', async () => {
    const repo = await mergeStopped()
    gitSync(repo, ['add', 'a.txt'])
    await write(repo, 'a.txt', 'mine\n')
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'merge', force: false })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await markResolved(repo, { path: 'a.txt', force: true })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await read(repo, 'a.txt')).toBe('mine\n')
  })

  it('answers markers for a file that still has them, and marks it when forced', async () => {
    const repo = await mergeStopped()
    expect(await markResolved(repo, { path: 'a.txt', force: false })).toEqual({ ok: false, reason: 'markers', output: '' })
    expect(unmerged(repo)).not.toBe('')
    expect(await markResolved(repo, { path: 'a.txt', force: true })).toEqual({ ok: true })
    expect(unmerged(repo)).toBe('')
  })

  it('marks a file without markers resolved at once', async () => {
    const repo = await mergeStopped()
    await write(repo, 'a.txt', 'main and feature\n')
    expect(await markResolved(repo, { path: 'a.txt', force: false })).toEqual({ ok: true })
    expect(unmerged(repo)).toBe('')
    expect(gitSync(repo, ['show', ':a.txt'])).toBe('main and feature')
  })
})

describe('Git panel operations: empty picks, hand edits and stale views', { timeout: 90_000 }, () => {
  it('answers empty for a cherry-pick whose change is already there, and a skip ends it', async () => {
    const repo = await clean()
    const pick = tip(repo, 'feature')
    expect(await cherryPick(repo, pick)).toEqual({ ok: true })
    const again = await cherryPick(repo, pick)
    expect(again.ok ? '' : again.reason).toBe('empty')
    expect(await readOperation(repo)).toEqual({ kind: 'cherryPick', commit: pick, empty: true })
    const cont = await continueOperation(repo, 'cherryPick')
    expect(cont.ok ? '' : cont.reason).toBe('empty')
    expect(await skipOperation(repo, { kind: 'cherryPick', step: null, commit: pick })).toEqual({ ok: true })
    expect(await readOperation(repo)).toBeNull()
  })

  it('answers empty when a revert resolved to nothing cannot continue', async () => {
    const repo = await conflict()
    await write(repo, 'a.txt', 'main again\n')
    commitAll(repo, 'main again')
    expect(() => gitSync(repo, ['revert', '--no-edit', 'HEAD~1'])).toThrow()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'revert', force: false })).toEqual({ ok: true })
    const cont = await continueOperation(repo, 'revert')
    expect(cont.ok ? '' : cont.reason).toBe('empty')
    expect(await readOperation(repo)).toMatchObject({ kind: 'revert', empty: true })
  })

  it('asks before a side writes over a conflicted file changed by hand, and takes it when forced', async () => {
    const repo = await mergeStopped()
    await write(repo, 'a.txt', 'main and feature\n')
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'other', kind: 'merge', force: false })).toEqual({ ok: false, reason: 'edited', output: '' })
    expect(await read(repo, 'a.txt')).toBe('main and feature\n')
    expect(unmerged(repo)).not.toBe('')
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'other', kind: 'merge', force: true })).toEqual({ ok: true })
    expect(await read(repo, 'a.txt')).toBe('feature\n')
    expect(unmerged(repo)).toBe('')
  })

  it('takes a side at once when the file holds one side as it is', async () => {
    const repo = await mergeStopped()
    await write(repo, 'a.txt', 'feature\n')
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'merge', force: false })).toEqual({ ok: true })
    expect(await read(repo, 'a.txt')).toBe('main\n')
  })

  it('acts only on the conflicted file named, never on a folder holding it', async () => {
    const repo = await noEditor()
    await fs.mkdir(path.join(repo, 'd'))
    await write(repo, 'd/x.txt', 'base\n')
    await write(repo, 'd/k.txt', 'k\n')
    commitAll(repo, 'base')
    gitSync(repo, ['switch', '-q', '-c', 'feature'])
    await write(repo, 'd/x.txt', 'feature\n')
    commitAll(repo, 'feature change')
    gitSync(repo, ['switch', '-q', 'main'])
    await write(repo, 'd/x.txt', 'main\n')
    commitAll(repo, 'main change')
    expect(() => gitSync(repo, ['merge', 'feature'])).toThrow()
    await write(repo, 'd/k.txt', 'my edit\n')
    expect(await resolveSide(repo, { path: 'd', pick: 'mine', kind: 'merge', force: true })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await markResolved(repo, { path: 'd', force: true })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await read(repo, 'd/k.txt')).toBe('my edit\n')
    expect(gitSync(repo, ['diff', '--cached', '--name-only'])).not.toContain('d/k.txt')
    expect(unmerged(repo)).not.toBe('')
  })

  it('refuses a skip when the repository stands at another step or commit than shown', async () => {
    const repo = await conflict()
    gitSync(repo, ['switch', '-q', 'feature'])
    expect(() => gitSync(repo, ['rebase', 'main'])).toThrow()
    const before = tip(repo, 'HEAD')
    expect(await skipOperation(repo, { kind: 'rebase', step: 2, commit: null })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(tip(repo, 'HEAD')).toBe(before)
    gitSync(repo, ['rebase', '--abort'])
    gitSync(repo, ['switch', '-q', 'main'])
    expect(() => gitSync(repo, ['cherry-pick', 'feature'])).toThrow()
    expect(await skipOperation(repo, { kind: 'cherryPick', step: null, commit: tip(repo, 'main') })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await readOperation(repo)).toMatchObject({ kind: 'cherryPick', commit: tip(repo, 'feature') })
  })

  it('refuses a side when the operation shown is not the one in progress', async () => {
    const repo = await mergeStopped()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'rebase', force: false })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(unmerged(repo)).not.toBe('')
  })

  it('during a rebase, mine keeps the replayed commit file and other takes the deletion', async () => {
    const repo = await noEditor()
    await write(repo, 'a.txt', 'base\n')
    commitAll(repo, 'base')
    gitSync(repo, ['switch', '-q', '-c', 'feature'])
    await write(repo, 'a.txt', 'feature\n')
    commitAll(repo, 'feature change')
    gitSync(repo, ['switch', '-q', 'main'])
    gitSync(repo, ['rm', '-q', 'a.txt'])
    gitSync(repo, ['commit', '-q', '-m', 'delete a'])
    gitSync(repo, ['switch', '-q', 'feature'])
    expect(() => gitSync(repo, ['rebase', 'main'])).toThrow()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'mine', kind: 'rebase', force: false })).toEqual({ ok: true })
    expect(await read(repo, 'a.txt')).toBe('feature\n')
    expect(unmerged(repo)).toBe('')
    gitSync(repo, ['rebase', '--abort'])
    expect(() => gitSync(repo, ['rebase', 'main'])).toThrow()
    expect(await resolveSide(repo, { path: 'a.txt', pick: 'other', kind: 'rebase', force: false })).toEqual({ ok: true })
    expect(await exists(repo, 'a.txt')).toBe(false)
    expect(unmerged(repo)).toBe('')
  })

  it('answers failed, not conflicts, for a start git refuses because files were already conflicted', async () => {
    const repo = await mergeStopped()
    const m = await merge(repo, { target: { branch: 'feature' }, noFf: false })
    expect(m.ok ? '' : m.reason).toBe('failed')
    const c = await cherryPick(repo, tip(repo, 'feature'))
    expect(c.ok ? '' : c.reason).toBe('failed')
  })
})
