// The flags and environment the Git panel's stash writes pass to git (design §10): a message is one --message= argument
// after the options, no editor starts, and a stash is checked against the hash the panel showed before git touches it.
import { describe, it, expect } from 'vitest'
import type { GitResult } from '../../core/worktrees/git'
import { applyStash, dropStash, stashSave, stashSwitch } from './stash'

type Opts = { cwd?: string; timeoutMs?: number; env?: Record<string, string> }
type Call = { args: string[]; opts?: Opts }
const HASH = 'a'.repeat(40)

function recorder(): { run: (args: string[], opts?: Opts) => Promise<GitResult>; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    run: async (args, opts) => {
      calls.push({ args, opts })
      if (args.includes('rev-parse')) return { ok: true, stdout: HASH + '\n', stderr: '' }
      return { ok: true, stdout: '', stderr: '' }
    },
  }
}

describe('the git the Git panel stashes with', () => {
  it('saves with --message= after its options, with no editor', async () => {
    const r = recorder()
    await stashSave('C:/repo', { message: '-x', keepIndex: true, untracked: true }, r.run)
    const push = r.calls.find((c) => c.args.includes('push'))!
    expect(push.args.slice(-5)).toEqual(['stash', 'push', '--keep-index', '--include-untracked', '--message=-x'])
    expect(push.opts?.env).toMatchObject({ GIT_EDITOR: ':' })
  })

  it('runs git stash without literal pathspecs, which its own commands need', async () => {
    for (const go of [
      (r: ReturnType<typeof recorder>) => stashSave('C:/repo', { message: '', keepIndex: false, untracked: true }, r.run),
      (r: ReturnType<typeof recorder>) => applyStash('C:/repo', { ref: 'stash@{0}', hash: HASH, drop: true }, r.run),
      (r: ReturnType<typeof recorder>) => dropStash('C:/repo', { ref: 'stash@{0}', hash: HASH }, r.run),
    ]) {
      const r = recorder()
      await go(r)
      const calls = r.calls.filter((c) => c.args.includes('stash'))
      expect(calls.length).toBeGreaterThan(0)
      for (const c of calls) expect(c.args).not.toContain('--literal-pathspecs')
    }
  })

  it('leaves the message out when it is empty', async () => {
    const r = recorder()
    await stashSave('C:/repo', { message: '', keepIndex: false, untracked: false }, r.run)
    const push = r.calls.find((c) => c.args.includes('push'))!
    expect(push.args.slice(-2)).toEqual(['stash', 'push'])
  })

  it('checks the ref against the hash before it applies or drops', async () => {
    for (const go of [
      (r: ReturnType<typeof recorder>) => applyStash('C:/repo', { ref: 'stash@{1}', hash: HASH, drop: false }, r.run),
      (r: ReturnType<typeof recorder>) => dropStash('C:/repo', { ref: 'stash@{1}', hash: HASH }, r.run),
    ]) {
      const r = recorder()
      await go(r)
      const check = r.calls.findIndex((c) => c.args.includes('rev-parse') && c.args.includes('stash@{1}'))
      const act = r.calls.findIndex((c) => c.args.includes('stash') && (c.args.includes('apply') || c.args.includes('drop')))
      expect(check).toBeGreaterThanOrEqual(0)
      expect(act).toBeGreaterThan(check)
    }
  })
})

const NEW = 'b'.repeat(40)
const OTHER = 'c'.repeat(40)
const ok = (stdout = ''): GitResult => ({ ok: true, stdout, stderr: '' })
const no = (stderr: string, exitCode = 1): GitResult => ({ ok: false, stdout: '', stderr, exitCode })

/** A run that answers by what git is asked: `answer` first, then the defaults below. */
function scripted(answer: (args: string[]) => GitResult | undefined): { run: (args: string[], opts?: Opts) => Promise<GitResult>; calls: string[][] } {
  const calls: string[][] = []
  return {
    calls,
    run: async (args) => {
      calls.push(args)
      return answer(args) ?? (args.includes('rev-parse') ? ok(HASH + '\n') : ok())
    },
  }
}
const tail = (calls: string[][], n: number): string[][] => calls.filter((a) => a.includes('stash') && !a.includes('list')).map((a) => a.slice(-n))

describe('a stash saved in a terminal meanwhile', () => {
  it('applies the shown stash by its hash and drops it where it stands now', async () => {
    // The shown stash@{0} is stash@{1} by the time the pop drops it: a pop by number would drop the newer one
    const r = scripted((a) => (a.includes('list') ? ok(`${OTHER}\n${HASH}\n`) : undefined))
    expect(await applyStash('C:/repo', { ref: 'stash@{0}', hash: HASH, drop: true }, r.run)).toEqual({ ok: true })
    expect(tail(r.calls, 3)).toEqual([['stash', 'apply', HASH], ['stash', 'drop', 'stash@{1}']])
  })

  it('puts back the stash it made by its hash, not whatever is stash@{0}', async () => {
    let tip = 0
    const r = scripted((a) => {
      if (a.includes('refs/stash')) return tip++ === 0 ? no('', 1) : ok(NEW + '\n')
      if (a.includes('switch')) return no('fatal: invalid reference: missing')
      if (a.includes('list')) return ok(`${OTHER}\n${NEW}\n`)
      return undefined
    })
    const reply = await stashSwitch('C:/repo', { checkout: { branch: 'missing' }, message: 'before missing' }, r.run)
    expect(reply).toMatchObject({ ok: false, reason: 'failed' })
    const [apply, drop] = tail(r.calls, 4).slice(-2)
    expect(apply).toEqual(['stash', 'apply', '--index', NEW])
    expect(drop.slice(-3)).toEqual(['stash', 'drop', 'stash@{1}'])
  })

  it('says the changes stayed in a stash when putting them back fails, with both outputs', async () => {
    let tip = 0
    const r = scripted((a) => {
      if (a.includes('refs/stash')) return tip++ === 0 ? no('', 1) : ok(NEW + '\n')
      if (a.includes('switch')) return no('fatal: invalid reference: missing')
      if (a.includes('apply')) return no('error: could not restore untracked files')
      return undefined
    })
    const reply = await stashSwitch('C:/repo', { checkout: { branch: 'missing' }, message: 'before missing' }, r.run)
    expect(reply).toMatchObject({ ok: false, reason: 'stashKept' })
    expect(!reply.ok && reply.output).toContain('fatal: invalid reference: missing')
    expect(!reply.ok && reply.output).toContain('error: could not restore untracked files')
  })

  it('says the changes may be in a stash when git cannot tell after the save', async () => {
    let tip = 0
    const r = scripted((a) => {
      if (a.includes('refs/stash')) return tip++ === 0 ? no('', 1) : { ok: false, stdout: '', stderr: '' }
      if (a.includes('switch')) return no('fatal: invalid reference: missing')
      return undefined
    })
    const reply = await stashSwitch('C:/repo', { checkout: { branch: 'missing' }, message: 'before missing' }, r.run)
    expect(reply).toMatchObject({ ok: false, reason: 'stashKept' })
    expect(r.calls.some((a) => a.includes('apply'))).toBe(false)
  })
})
