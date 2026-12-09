// The git the Git panel's interactive rebase asks and runs (design §10): the plan it reads, the checks before anything
// is written, and the flags and environment of the rebase itself. Real git is in interactiveRebase.test.ts.
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { GitResult } from '../../core/worktrees/git'
import { tempDir } from '../../core/worktrees/testRepo'
import { interactiveRebase, readRebasePlan } from './interactiveRebase'

type Opts = { cwd?: string; timeoutMs?: number; env?: Record<string, string> }
type Call = { args: string[]; opts?: Opts }
const NUL = String.fromCharCode(0)
const BASE = '0'.repeat(39) + '1'
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const OK = (stdout = ''): GitResult => ({ ok: true, stdout, stderr: '' })
const NO: GitResult = { ok: false, stdout: '', stderr: 'no' }

/** A repository whose answers each test picks: `answer` sees the args and returns undefined for the defaults. */
function fake(answer: (args: string[]) => GitResult | undefined = () => undefined, o: { gitDir?: string } = {}) {
  const calls: Call[] = []
  const run = async (args: string[], opts?: Opts): Promise<GitResult> => {
    calls.push({ args, opts })
    const own = answer(args)
    if (own) return own
    const s = args.join(' ')
    if (s.includes('symbolic-ref -q HEAD')) return OK('refs/heads/main\n')
    if (s.includes('rev-parse --verify -q')) return OK(BASE + '\n')
    if (s.endsWith('rev-parse HEAD')) return OK(C + '\n')
    if (s.includes('merge-base --is-ancestor')) return OK()
    if (s.includes('rev-list --count --merges')) return OK('0\n')
    if (s.includes('rev-list --count')) return OK('3\n')
    if (s.includes('--symbolic-full-name @{u}')) return NO
    if (s.includes('rev-list --reverse')) return OK([A, B, C].join('\n') + '\n')
    if (s.includes('rev-list HEAD')) return OK([B, C].join('\n') + '\n')
    if (s.includes('--absolute-git-dir')) return OK((o.gitDir ?? 'C:/nowhere/.git') + '\n')
    if (s.includes(' log ')) return OK([A, 'Kim', '100', 'msg a\n', B, 'Lee', '200', 'msg b\n\nbody b\n', C, 'Kim', '300', 'msg c\n'].join(NUL) + NUL)
    return OK()
  }
  return { run, calls }
}

describe('readRebasePlan', () => {
  it('reads the commits above the base oldest first, the ones a remote has marked pushed', async () => {
    const f = fake()
    const plan = await readRebasePlan('C:/repo', BASE, f.run)
    expect(plan).toEqual({
      kind: 'ready',
      branch: 'main',
      head: C,
      base: BASE,
      upstream: null,
      commits: [
        { hash: A, author: 'Kim', time: 100, message: 'msg a\n', pushed: true },
        { hash: B, author: 'Lee', time: 200, message: 'msg b\n\nbody b\n', pushed: false },
        { hash: C, author: 'Kim', time: 300, message: 'msg c\n', pushed: false }
      ]
    })
    // With no upstream, a commit on any remote branch counts as pushed
    expect(f.calls.some((c) => c.args.join(' ') === `rev-list HEAD ^${BASE} --not --remotes`)).toBe(true)
    const log = f.calls.find((c) => c.args.includes('log'))!
    expect(log.args).toEqual(['-c', 'i18n.logOutputEncoding=UTF-8', 'log', '-z', '--reverse', '--format=%H%x00%an%x00%at%x00%B', `${BASE}..HEAD`])
  })

  it('takes the upstream as what is pushed when the branch has one', async () => {
    const f = fake((args) => (args.join(' ').includes('--symbolic-full-name @{u}') ? OK('origin/main\n') : undefined))
    const plan = await readRebasePlan('C:/repo', BASE, f.run)
    expect(plan).toMatchObject({ kind: 'ready', upstream: 'origin/main' })
    expect(f.calls.some((c) => c.args.join(' ') === `rev-list HEAD ^${BASE} ^@{u}`)).toBe(true)
  })

  it('says why there is nothing to rebase: detached, the base itself, not an ancestor, merges, too many', async () => {
    const s = (part: string, r: GitResult) => (args: string[]) => (args.join(' ').includes(part) ? r : undefined)
    expect(await readRebasePlan('C:/repo', BASE, fake(s('symbolic-ref', NO)).run)).toEqual({ kind: 'detached' })
    expect(await readRebasePlan('C:/repo', BASE, fake((a) => (a.join(' ').endsWith('rev-parse HEAD') ? OK(BASE + '\n') : undefined)).run)).toEqual({ kind: 'empty' })
    expect(await readRebasePlan('C:/repo', BASE, fake(s('is-ancestor', NO)).run)).toEqual({ kind: 'notAncestor' })
    expect(await readRebasePlan('C:/repo', BASE, fake(s('rev-parse --verify', NO)).run)).toEqual({ kind: 'notAncestor' })
    expect(await readRebasePlan('C:/repo', BASE, fake(s('--merges', OK('1\n'))).run)).toEqual({ kind: 'merges' })
    expect(await readRebasePlan('C:/repo', BASE, fake((a) => (a.join(' ').startsWith('rev-list --count ' + BASE) ? OK('201\n') : undefined)).run)).toEqual({
      kind: 'tooMany',
      count: 201
    })
  })
})

describe('interactiveRebase', () => {
  const req = { base: BASE, head: C, branch: 'main', steps: [{ hash: A, action: 'pick' as const }, { hash: C, action: 'pick' as const }, { hash: B, action: 'reword' as const, message: 'new b' }] }

  it('refuses when HEAD, the branch or the commits above the base are not what the dialog read, before writing anything', async () => {
    const cases: ((args: string[]) => GitResult | undefined)[] = [
      (a) => (a.join(' ').endsWith('rev-parse HEAD') ? OK(B + '\n') : undefined),
      (a) => (a.join(' ').includes('symbolic-ref') ? OK('refs/heads/other\n') : undefined),
      (a) => (a.join(' ').includes('rev-list --reverse') ? OK([A, B].join('\n') + '\n') : undefined),
      (a) => (a.join(' ').includes('rev-list --count --merges') ? OK('1\n') : undefined)
    ]
    for (const c of cases) {
      const f = fake(c)
      expect(await interactiveRebase('C:/repo', req, f.run)).toEqual({ ok: false, reason: 'moved', output: '' })
      expect(f.calls.some((x) => x.args.includes('rebase'))).toBe(false)
      expect(f.calls.some((x) => x.args.includes('--absolute-git-dir'))).toBe(false)
    }
  })

  it('runs rebase -i on the base with the prepared todo copied in, no editor and missing commits refused', async () => {
    const g = await tempDir('astera-irb-fake-')
    const f = fake(undefined, { gitDir: g })
    expect(await interactiveRebase('C:/repo', req, f.run)).toEqual({ ok: true })
    const rb = f.calls.find((c) => c.args.includes('rebase'))!
    expect(rb.args.slice(-6)).toEqual(['-c', 'rebase.missingCommitsCheck=error', 'rebase', '-i', '--reschedule-failed-exec', BASE])
    // git's sh reads the paths: forward slashes on Windows too
    const sh = g.replace(/\\/g, '/')
    expect(rb.opts?.env).toMatchObject({ GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: `cp '${sh}/astera-rebase/todo'` })
    const dir = path.join(g, 'astera-rebase')
    expect(await fs.readFile(path.join(dir, 'todo'), 'utf8')).toBe(
      `pick ${A}\npick ${C}\nexec git rev-parse HEAD >'${sh}/astera-rebase/1.head'\npick ${B}\n` +
        `exec test "$(git rev-parse HEAD)" = "$(cat '${sh}/astera-rebase/1.head')" || git commit --amend --allow-empty --cleanup=whitespace -F '${sh}/astera-rebase/1.msg'\n`
    )
    expect(await fs.readFile(path.join(dir, '1.msg'), 'utf8')).toBe('new b\n')
  })

  it('starts each rebase with only its own files', async () => {
    const g = await tempDir('astera-irb-fake-')
    await fs.mkdir(path.join(g, 'astera-rebase'))
    await fs.writeFile(path.join(g, 'astera-rebase', '7.msg'), 'old')
    await interactiveRebase('C:/repo', req, fake(undefined, { gitDir: g }).run)
    expect((await fs.readdir(path.join(g, 'astera-rebase'))).sort()).toEqual(['1.msg', 'todo'])
  })

  it('aborts a rebase git left with no command done (it found a commit the todo lacks) and says the repository moved', async () => {
    const g = await tempDir('astera-irb-fake-')
    await fs.mkdir(path.join(g, 'rebase-merge'))
    const f = fake((a) => (a.includes('-i') ? { ok: false, stdout: '', stderr: 'Warning: some commits may have been dropped accidentally.' } : undefined), { gitDir: g })
    expect(await interactiveRebase('C:/repo', req, f.run)).toEqual({ ok: false, reason: 'moved', output: '' })
    expect(f.calls.some((c) => c.args.join(' ').endsWith('rebase --abort'))).toBe(true)
  })

  it('leaves a rebase that did some of its work for the operation bar', async () => {
    const g = await tempDir('astera-irb-fake-')
    await fs.mkdir(path.join(g, 'rebase-merge'))
    await fs.writeFile(path.join(g, 'rebase-merge', 'done'), `pick ${A}\n`)
    const f = fake((a) => (a.includes('-i') ? { ok: false, stdout: '', stderr: 'error: could not apply' } : undefined), { gitDir: g })
    const reply = await interactiveRebase('C:/repo', req, f.run)
    expect(reply.ok).toBe(false)
    expect(f.calls.some((c) => c.args.join(' ').endsWith('rebase --abort'))).toBe(false)
  })
})
