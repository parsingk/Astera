// The Git panel's stash writes against real git on temp repositories (design §8, §10): save with its options, apply or
// pop, drop, and stash then switch; each names the stash the panel showed, so a list that moved changes nothing.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../../core/worktrees/git'
import { gitSync, makeRepo, tempDir } from '../../core/worktrees/testRepo'
import { resolveSide } from './operations'
import { applyStash, dropStash, stashSave, stashSwitch } from './stash'

const write = (repo: string, rel: string, text: string): Promise<void> => fs.writeFile(path.join(repo, rel), text)
const read = (repo: string, rel: string): Promise<string> => fs.readFile(path.join(repo, rel), 'utf8')
const exists = (repo: string, rel: string): Promise<boolean> =>
  fs.access(path.join(repo, rel)).then(
    () => true,
    () => false
  )
const subjects = (repo: string): string[] => gitSync(repo, ['stash', 'list', '--format=%s']).split('\n').filter((l) => l !== '')

async function repo(): Promise<string> {
  const r = await makeRepo('astera-gps-')
  gitSync(r, ['config', 'core.autocrlf', 'false'])
  await write(r, 'a.txt', 'one\n')
  gitSync(r, ['add', '-A'])
  gitSync(r, ['commit', '-q', '-m', 'base'])
  return r
}

describe('stashSave', { timeout: 30_000 }, () => {
  it('saves the changes with the message and leaves the work tree clean', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'two\n')
    expect(await stashSave(r, { message: 'try', keepIndex: false, untracked: false })).toEqual({ ok: true })
    expect(subjects(r)).toEqual(['On main: try'])
    expect(gitSync(r, ['status', '--porcelain'])).toBe('')
  })

  it('leaves the staged changes in place when asked to keep them', async () => {
    const r = await repo()
    await write(r, 'b.txt', 'b\n')
    gitSync(r, ['add', 'b.txt'])
    await write(r, 'a.txt', 'two\n')
    expect(await stashSave(r, { message: '', keepIndex: true, untracked: false })).toEqual({ ok: true })
    expect(gitSync(r, ['diff', '--cached', '--name-only'])).toBe('b.txt')
  })

  it('takes untracked files only when asked', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'two\n')
    await write(r, 'new.txt', 'new\n')
    expect(await stashSave(r, { message: '', keepIndex: false, untracked: false })).toEqual({ ok: true })
    expect(await exists(r, 'new.txt')).toBe(true)
    await write(r, 'a.txt', 'three\n')
    expect(await stashSave(r, { message: '', keepIndex: false, untracked: true })).toEqual({ ok: true })
    expect(await exists(r, 'new.txt')).toBe(false)
    expect(gitSync(r, ['show', '--name-only', '--format=', 'stash@{0}^3'])).toBe('new.txt')
  })

  it('answers nothing when only untracked files changed and they are left out', async () => {
    const r = await repo()
    await write(r, 'new.txt', 'new\n')
    expect(await stashSave(r, { message: '', keepIndex: false, untracked: false })).toEqual({ ok: false, reason: 'nothing', output: '' })
    expect(subjects(r)).toEqual([])
  })

  it('takes a message that starts with a dash as the message', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'two\n')
    expect(await stashSave(r, { message: '-x', keepIndex: false, untracked: false })).toEqual({ ok: true })
    expect(subjects(r)).toEqual(['On main: -x'])
  })

  it('saves without an identity, as git stash names itself', async () => {
    const r = await repo()
    gitSync(r, ['config', '--unset', 'user.name'])
    gitSync(r, ['config', '--unset', 'user.email'])
    gitSync(r, ['config', 'user.useConfigOnly', 'true'])
    await write(r, 'a.txt', 'two\n')
    const dir = await tempDir('astera-gps-cfg-')
    await write(dir, 'gitconfig', '')
    const run: typeof git = (args, o) => git(args, { ...o, env: { ...(o?.env ?? {}), GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } })
    expect(await stashSave(r, { message: '', keepIndex: false, untracked: false }, run)).toEqual({ ok: true })
  })
})

describe('applyStash', { timeout: 30_000 }, () => {
  it('applies a stash and keeps it', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'two\n')
    gitSync(r, ['stash', 'push', '-m', 'keep'])
    const hash = gitSync(r, ['rev-parse', 'stash@{0}'])
    expect(await applyStash(r, { ref: 'stash@{0}', hash, drop: false })).toEqual({ ok: true })
    expect(await read(r, 'a.txt')).toBe('two\n')
    expect(subjects(r)).toEqual(['On main: keep'])
  })

  it('pops a stash when asked to drop it after', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'two\n')
    gitSync(r, ['stash', 'push', '-m', 'keep'])
    const hash = gitSync(r, ['rev-parse', 'stash@{0}'])
    expect(await applyStash(r, { ref: 'stash@{0}', hash, drop: true })).toEqual({ ok: true })
    expect(await read(r, 'a.txt')).toBe('two\n')
    expect(subjects(r)).toEqual([])
  })

  it('answers moved when the shown ref now names another stash', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'A\n')
    gitSync(r, ['stash', 'push', '-m', 'first'])
    const first = gitSync(r, ['rev-parse', 'stash@{0}'])
    await write(r, 'a.txt', 'B\n')
    gitSync(r, ['stash', 'push', '-m', 'second'])
    expect(await applyStash(r, { ref: 'stash@{0}', hash: first, drop: true })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await read(r, 'a.txt')).toBe('one\n')
    expect(subjects(r)).toEqual(['On main: second', 'On main: first'])
  })

  it('answers stashConflicts and keeps the stash when a pop stops on conflicts', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'two\n')
    gitSync(r, ['stash', 'push', '-m', 'keep'])
    const hash = gitSync(r, ['rev-parse', 'stash@{0}'])
    await write(r, 'a.txt', 'three\n')
    gitSync(r, ['commit', '-q', '-am', 'three'])
    expect(await applyStash(r, { ref: 'stash@{0}', hash, drop: true })).toMatchObject({ ok: false, reason: 'stashConflicts' })
    expect(subjects(r)).toEqual(['On main: keep'])
    expect(gitSync(r, ['ls-files', '-u'])).not.toBe('')
  })

  it('leaves HEAD in the file when 내 것으로 resolves a stash conflict', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'two\n')
    gitSync(r, ['stash', 'push', '-m', 'keep'])
    const hash = gitSync(r, ['rev-parse', 'stash@{0}'])
    await write(r, 'a.txt', 'three\n')
    gitSync(r, ['commit', '-q', '-am', 'three'])
    await applyStash(r, { ref: 'stash@{0}', hash, drop: false })
    expect(await resolveSide(r, { path: 'a.txt', pick: 'mine', kind: null, force: false })).toEqual({ ok: true })
    expect(await read(r, 'a.txt')).toBe('three\n')
  })

  it('answers failed with git output when local changes are in the way', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'two\n')
    gitSync(r, ['stash', 'push', '-m', 'keep'])
    const hash = gitSync(r, ['rev-parse', 'stash@{0}'])
    await write(r, 'a.txt', 'mine\n')
    const reply = await applyStash(r, { ref: 'stash@{0}', hash, drop: false })
    expect(reply).toMatchObject({ ok: false, reason: 'failed' })
    expect(reply.ok === false && reply.output).not.toBe('')
    expect(await read(r, 'a.txt')).toBe('mine\n')
  })
})

describe('dropStash', { timeout: 30_000 }, () => {
  it('drops the shown stash', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'A\n')
    gitSync(r, ['stash', 'push', '-m', 'first'])
    await write(r, 'a.txt', 'B\n')
    gitSync(r, ['stash', 'push', '-m', 'second'])
    expect(await dropStash(r, { ref: 'stash@{1}', hash: gitSync(r, ['rev-parse', 'stash@{1}']) })).toEqual({ ok: true })
    expect(subjects(r)).toEqual(['On main: second'])
  })

  it('answers moved when the shown ref now names another stash', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'A\n')
    gitSync(r, ['stash', 'push', '-m', 'first'])
    const first = gitSync(r, ['rev-parse', 'stash@{0}'])
    await write(r, 'a.txt', 'B\n')
    gitSync(r, ['stash', 'push', '-m', 'second'])
    expect(await dropStash(r, { ref: 'stash@{0}', hash: first })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(subjects(r)).toEqual(['On main: second', 'On main: first'])
  })
})

describe('stashSwitch', { timeout: 30_000 }, () => {
  it('stashes changes and untracked files, then switches', async () => {
    const r = await repo()
    gitSync(r, ['branch', 'other'])
    await write(r, 'a.txt', 'two\n')
    await write(r, 'new.txt', 'new\n')
    expect(await stashSwitch(r, { checkout: { branch: 'other' }, message: 'before other' })).toEqual({ ok: true })
    expect(gitSync(r, ['branch', '--show-current'])).toBe('other')
    expect(subjects(r)).toEqual(['On main: before other'])
    expect(gitSync(r, ['show', '--name-only', '--format=', 'stash@{0}^3'])).toBe('new.txt')
    expect(gitSync(r, ['status', '--porcelain'])).toBe('')
  })

  it('switches without a stash when nothing changed', async () => {
    const r = await repo()
    gitSync(r, ['branch', 'other'])
    expect(await stashSwitch(r, { checkout: { branch: 'other' }, message: 'before other' })).toEqual({ ok: true })
    expect(gitSync(r, ['branch', '--show-current'])).toBe('other')
    expect(subjects(r)).toEqual([])
  })

  it('puts everything back as it was when the switch still fails', async () => {
    const r = await repo()
    await write(r, 'b.txt', 'b\n')
    gitSync(r, ['add', 'b.txt'])
    await write(r, 'a.txt', 'two\n')
    await write(r, 'new.txt', 'new\n')
    const reply = await stashSwitch(r, { checkout: { branch: 'missing' }, message: 'before missing' })
    expect(reply.ok).toBe(false)
    expect(gitSync(r, ['branch', '--show-current'])).toBe('main')
    expect(gitSync(r, ['diff', '--cached', '--name-only'])).toBe('b.txt')
    expect(await read(r, 'a.txt')).toBe('two\n')
    expect(await read(r, 'new.txt')).toBe('new\n')
    expect(subjects(r)).toEqual([])
  })
})

describe('stash while a merge is in progress', { timeout: 30_000 }, () => {
  it('answers moved and leaves a resolved merge in place, as a stash would reset it away', async () => {
    const r = await repo()
    gitSync(r, ['switch', '-q', '-c', 'side'])
    await write(r, 'a.txt', 'side\n')
    gitSync(r, ['commit', '-q', '-am', 'side'])
    gitSync(r, ['switch', '-q', 'main'])
    await write(r, 'a.txt', 'main\n')
    gitSync(r, ['commit', '-q', '-am', 'main'])
    gitSync(r, ['branch', 'other'])
    await git(['merge', 'side'], { cwd: r })
    await write(r, 'a.txt', 'resolved\n')
    gitSync(r, ['add', 'a.txt'])
    const moved = { ok: false, reason: 'moved', output: '' }
    expect(await stashSwitch(r, { checkout: { branch: 'other' }, message: 'before other' })).toEqual(moved)
    expect(await stashSave(r, { message: '', keepIndex: false, untracked: false })).toEqual(moved)
    expect(await exists(r, '.git/MERGE_HEAD')).toBe(true)
    expect(gitSync(r, ['branch', '--show-current'])).toBe('main')
    expect(subjects(r)).toEqual([])
  })
})

describe('a save git refuses', { timeout: 30_000 }, () => {
  it('answers failed and changes nothing', async () => {
    const r = await repo()
    await write(r, 'a.txt', 'two\n')
    await write(r, 'n.txt', 'n\n')
    gitSync(r, ['add', '-N', 'n.txt'])
    const reply = await stashSave(r, { message: '', keepIndex: false, untracked: false })
    expect(reply.ok).toBe(false)
    expect(subjects(r)).toEqual([])
    expect(await read(r, 'a.txt')).toBe('two\n')
    const switched = await stashSwitch(r, { checkout: { branch: 'main' }, message: 'x' })
    expect(switched.ok).toBe(false)
    expect(subjects(r)).toEqual([])
    expect(await read(r, 'a.txt')).toBe('two\n')
  })
})
