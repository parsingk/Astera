// The Git panel's interactive rebase against real git on temp repositories (design §10): the plan it reads, a todo that
// reorders, rewords, squashes, fixes up and drops, the refusals that keep a moved repository as it is, a stop on
// conflicts that 계속 finishes with the reworded message, a skipped or emptied pick that leaves the commit before it
// alone, a hook that stops the amend, and rebase.updateRefs.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { addOrigin, gitSync, makeRepo } from '../../core/worktrees/testRepo'
import type { GitRebasePlan, GitRebaseStep } from '../../core/git/panelTypes'
import { stopOf } from '../../core/git/operation'
import { continueOperation, skipOperation } from './operations'
import { readOperation } from './reads'
import { interactiveRebase, readRebasePlan } from './interactiveRebase'

const write = (repo: string, rel: string, text: string): Promise<void> => fs.writeFile(path.join(repo, rel), text)
const exists = (repo: string, rel: string): Promise<boolean> =>
  fs.access(path.join(repo, rel)).then(
    () => true,
    () => false
  )
/** base..HEAD's messages, oldest first. */
const messages = (repo: string, base: string): string[] =>
  gitSync(repo, ['log', '--reverse', '--format=%B%x00', `${base}..HEAD`])
    .split(String.fromCharCode(0))
    .map((m) => m.trim())
    .filter((m) => m !== '')

/** A base commit and one commit per name, each adding its own file. */
async function repo(names: string[], prefix = 'astera-irb-'): Promise<{ r: string; base: string; hashes: Record<string, string> }> {
  const r = await makeRepo(prefix)
  gitSync(r, ['config', 'core.autocrlf', 'false'])
  await write(r, 'base.txt', 'base\n')
  gitSync(r, ['add', '-A'])
  gitSync(r, ['commit', '-q', '-m', 'base'])
  const base = gitSync(r, ['rev-parse', 'HEAD'])
  const hashes: Record<string, string> = {}
  for (const n of names) {
    await write(r, `${n}.txt`, `${n}\n`)
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', `msg ${n}`])
    hashes[n] = gitSync(r, ['rev-parse', 'HEAD'])
  }
  return { r, base, hashes }
}

const ready = (p: GitRebasePlan | null): Extract<GitRebasePlan, { kind: 'ready' }> => {
  if (p?.kind !== 'ready') throw new Error(`plan: ${JSON.stringify(p)}`)
  return p
}

describe('readRebasePlan', { timeout: 30_000 }, () => {
  it('lists the commits above the base oldest first, with their messages', async () => {
    const { r, base, hashes } = await repo(['a', 'b'])
    const p = ready(await readRebasePlan(r, base))
    expect(p.branch).toBe('main')
    expect(p.head).toBe(hashes.b)
    expect(p.base).toBe(base)
    expect(p.upstream).toBeNull()
    expect(p.commits.map((c) => [c.hash, c.message.trim(), c.pushed])).toEqual([
      [hashes.a, 'msg a', false],
      [hashes.b, 'msg b', false]
    ])
  })

  it('marks the commits the upstream already has', async () => {
    const { r, base, hashes } = await repo(['a'])
    await addOrigin(r)
    await write(r, 'b.txt', 'b\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'msg b'])
    const p = ready(await readRebasePlan(r, base))
    expect(p.upstream).toBe('origin/main')
    expect(p.commits.map((c) => [c.hash === hashes.a, c.pushed])).toEqual([
      [true, true],
      [false, false]
    ])
  })

  it('refuses a range with a merge commit, and a base on another branch', async () => {
    const { r, base } = await repo(['a'])
    gitSync(r, ['checkout', '-q', '-b', 'side', base])
    await write(r, 's.txt', 's\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'side'])
    const side = gitSync(r, ['rev-parse', 'HEAD'])
    gitSync(r, ['checkout', '-q', 'main'])
    expect(await readRebasePlan(r, side)).toEqual({ kind: 'notAncestor' })
    gitSync(r, ['merge', '-q', '--no-ff', '-m', 'merge side', 'side'])
    expect(await readRebasePlan(r, base)).toEqual({ kind: 'merges' })
  })
})

describe('interactiveRebase', { timeout: 60_000 }, () => {
  it('reorders, rewords, squashes, fixes up and drops as the steps say', async () => {
    const { r, base, hashes: h } = await repo(['a', 'b', 'c', 'd', 'e'])
    const p = ready(await readRebasePlan(r, base))
    const reworded = `#42 첫 줄\n\nit's "quoted"\n\n두 번째 문단`
    const steps: GitRebaseStep[] = [
      { hash: h.a, action: 'reword', message: reworded },
      { hash: h.c, action: 'pick' },
      { hash: h.b, action: 'squash' },
      { hash: h.d, action: 'drop' },
      { hash: h.e, action: 'fixup' }
    ]
    expect(await interactiveRebase(r, { base, head: p.head, branch: 'main', steps })).toEqual({ ok: true })
    expect(messages(r, base)).toEqual([reworded, 'msg c\n\nmsg b'])
    expect(await exists(r, 'd.txt')).toBe(false)
    for (const n of ['a', 'b', 'c', 'e']) expect(await exists(r, `${n}.txt`)).toBe(true)
    expect(await readOperation(r)).toBeNull()
  })

  it('refuses when HEAD moved after the dialog read it, and leaves the branch as it is', async () => {
    const { r, base, hashes: h } = await repo(['a', 'b'])
    const p = ready(await readRebasePlan(r, base))
    await write(r, 'agent.txt', 'x\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'agent'])
    const after = gitSync(r, ['rev-parse', 'HEAD'])
    const steps: GitRebaseStep[] = [
      { hash: h.b, action: 'pick' },
      { hash: h.a, action: 'pick' }
    ]
    expect(await interactiveRebase(r, { base, head: p.head, branch: 'main', steps })).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(gitSync(r, ['rev-parse', 'HEAD'])).toBe(after)
  })

  it('refuses while another operation is in progress, before writing its files', async () => {
    const { r, base, hashes: h } = await repo(['a'])
    const gitDir = gitSync(r, ['rev-parse', '--absolute-git-dir'])
    await fs.writeFile(path.join(gitDir, 'MERGE_HEAD'), h.a + '\n')
    const reply = await interactiveRebase(r, { base, head: h.a, branch: 'main', steps: [{ hash: h.a, action: 'reword', message: 'x' }] })
    expect(reply).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(await exists(gitDir, 'astera-rebase')).toBe(false)
  })

  it('works when the git dir path holds a space and a quote', async () => {
    const { r, base, hashes: h } = await repo(['a', 'b'], "astera irb it's-")
    const steps: GitRebaseStep[] = [
      { hash: h.a, action: 'pick' },
      { hash: h.b, action: 'reword', message: 'renamed b' }
    ]
    expect(await interactiveRebase(r, { base, head: h.b, branch: 'main', steps })).toEqual({ ok: true })
    expect(messages(r, base)).toEqual(['msg a', 'renamed b'])
  })

  it('stops on conflicts, and 계속 finishes with the reworded message', async () => {
    const r = await makeRepo('astera-irb-')
    gitSync(r, ['config', 'core.autocrlf', 'false'])
    await write(r, 'f.txt', '0\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'base'])
    const base = gitSync(r, ['rev-parse', 'HEAD'])
    await write(r, 'f.txt', '1\n')
    gitSync(r, ['commit', '-qam', 'one'])
    const one = gitSync(r, ['rev-parse', 'HEAD'])
    await write(r, 'f.txt', '2\n')
    gitSync(r, ['commit', '-qam', 'two'])
    const two = gitSync(r, ['rev-parse', 'HEAD'])
    const steps: GitRebaseStep[] = [
      { hash: two, action: 'reword', message: 'two renamed' },
      { hash: one, action: 'pick' }
    ]
    expect(await interactiveRebase(r, { base, head: two, branch: 'main', steps })).toMatchObject({ ok: false, reason: 'conflicts' })
    await write(r, 'f.txt', '2\n')
    gitSync(r, ['add', 'f.txt'])
    expect(await continueOperation(r, 'rebase')).toMatchObject({ ok: false, reason: 'conflicts' })
    await write(r, 'f.txt', '1\n')
    gitSync(r, ['add', 'f.txt'])
    expect(await continueOperation(r, 'rebase')).toEqual({ ok: true })
    expect(messages(r, base)).toEqual(['two renamed', 'one'])
  })

  /** base (f=0), one (f=1), two (f=2): two replayed on base first conflicts. */
  async function conflicting(): Promise<{ r: string; base: string; one: string; two: string }> {
    const r = await makeRepo('astera-irb-')
    gitSync(r, ['config', 'core.autocrlf', 'false'])
    await write(r, 'f.txt', '0\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'base'])
    const base = gitSync(r, ['rev-parse', 'HEAD'])
    await write(r, 'f.txt', '1\n')
    gitSync(r, ['commit', '-qam', 'one'])
    const one = gitSync(r, ['rev-parse', 'HEAD'])
    await write(r, 'f.txt', '2\n')
    gitSync(r, ['commit', '-qam', 'two'])
    const two = gitSync(r, ['rev-parse', 'HEAD'])
    return { r, base, one, two }
  }

  it('a reworded first row skipped on conflicts leaves the base as it was', async () => {
    const { r, base, one, two } = await conflicting()
    const steps: GitRebaseStep[] = [
      { hash: two, action: 'reword', message: 'two renamed' },
      { hash: one, action: 'pick' }
    ]
    expect(await interactiveRebase(r, { base, head: two, branch: 'main', steps })).toMatchObject({ ok: false, reason: 'conflicts' })
    const shown = stopOf(await readOperation(r))!
    expect(await skipOperation(r, shown)).toEqual({ ok: true })
    expect(gitSync(r, ['rev-parse', 'HEAD~1'])).toBe(base)
    expect(messages(r, base)).toEqual(['one'])
  })

  it('a reworded row resolved to nothing and continued leaves the commit before it as it was', async () => {
    const { r, base, one, two } = await conflicting()
    const steps: GitRebaseStep[] = [
      { hash: two, action: 'reword', message: 'two renamed' },
      { hash: one, action: 'pick' }
    ]
    expect(await interactiveRebase(r, { base, head: two, branch: 'main', steps })).toMatchObject({ ok: false, reason: 'conflicts' })
    await write(r, 'f.txt', '0\n')
    gitSync(r, ['add', 'f.txt'])
    await continueOperation(r, 'rebase')
    expect(gitSync(r, ['log', '-1', '--format=%B', base])).toBe('base')
    expect(gitSync(r, ['rev-list', '--count', `${base}..HEAD`])).toBe('1')
    expect(messages(r, base)).toEqual(['one'])
  })

  it('a squash keeps message lines that start with #, its own and the reworded ones', async () => {
    const { r, base } = await repo([])
    await write(r, 'x.txt', 'x\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', '#7 fix the thing'])
    const x = gitSync(r, ['rev-parse', 'HEAD'])
    await write(r, 'y.txt', 'y\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', '#8 and this'])
    const y = gitSync(r, ['rev-parse', 'HEAD'])
    await write(r, 'z.txt', 'z\n')
    gitSync(r, ['add', '-A'])
    gitSync(r, ['commit', '-q', '-m', 'zed'])
    const z = gitSync(r, ['rev-parse', 'HEAD'])
    const steps: GitRebaseStep[] = [
      { hash: x, action: 'pick' },
      { hash: y, action: 'squash' },
      { hash: z, action: 'reword', message: '#42 title\n\nbody' }
    ]
    expect(await interactiveRebase(r, { base, head: z, branch: 'main', steps })).toEqual({ ok: true })
    expect(messages(r, base)).toEqual(['#7 fix the thing\n\n#8 and this', '#42 title\n\nbody'])
  })

  it('a reword a failing hook stopped takes its message on 계속', async () => {
    const { r, base, hashes: h } = await repo(['a', 'b'])
    const hooks = path.join(gitSync(r, ['rev-parse', '--absolute-git-dir']), 'hooks')
    await fs.mkdir(hooks, { recursive: true })
    await fs.writeFile(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const steps: GitRebaseStep[] = [
      { hash: h.a, action: 'pick' },
      { hash: h.b, action: 'reword', message: 'new b' }
    ]
    expect((await interactiveRebase(r, { base, head: h.b, branch: 'main', steps })).ok).toBe(false)
    expect(await readOperation(r)).toMatchObject({ kind: 'rebase' })
    await fs.rm(path.join(hooks, 'pre-commit'))
    expect(await continueOperation(r, 'rebase')).toEqual({ ok: true })
    expect(messages(r, base)).toEqual(['msg a', 'new b'])
  })

  it('moves a branch inside the range when rebase.updateRefs is set, and leaves it otherwise', async () => {
    for (const updateRefs of [true, false]) {
      const { r, base, hashes: h } = await repo(['a', 'b'])
      gitSync(r, ['branch', 'side', h.a])
      if (updateRefs) gitSync(r, ['config', 'rebase.updateRefs', 'true'])
      const steps: GitRebaseStep[] = [
        { hash: h.a, action: 'reword', message: 'renamed a' },
        { hash: h.b, action: 'pick' }
      ]
      expect(await interactiveRebase(r, { base, head: h.b, branch: 'main', steps })).toEqual({ ok: true })
      expect(gitSync(r, ['log', '-1', '--format=%B', 'side']), String(updateRefs)).toBe(updateRefs ? 'renamed a' : 'msg a')
    }
  })

  it('leaves no rebase behind when git refuses to start (a changed tracked file)', async () => {
    const { r, base, hashes: h } = await repo(['a', 'b'])
    await write(r, 'a.txt', 'changed\n')
    const steps: GitRebaseStep[] = [
      { hash: h.b, action: 'pick' },
      { hash: h.a, action: 'pick' }
    ]
    const reply = await interactiveRebase(r, { base, head: h.b, branch: 'main', steps })
    expect(reply.ok).toBe(false)
    expect(await readOperation(r)).toBeNull()
    expect(gitSync(r, ['rev-parse', 'HEAD'])).toBe(h.b)
  })
})
