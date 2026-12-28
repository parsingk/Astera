// The Git panel's interactive rebase (git panel design §10, board G5d): the commits above a base on the current branch,
// and a rebase of them run with the todo the person made in the dialog. git is never given an editor: the todo is
// copied over the one git would open (GIT_SEQUENCE_EDITOR is `cp` of a prepared file, run by git's own sh, which Git
// for Windows ships with cp), every other editor is ':' (NO_EDITOR), and a chain's message (a reword, a squash) is set
// from a file (core/git/rebaseTodo.ts says how). The todo and the message files live in the git dir (astera-rebase/),
// as a stop on conflicts may be continued after the app has closed and opened again. An exec that fails (a hook
// refused the amend) is put back by git (--reschedule-failed-exec), so 계속 runs it again. Measured on Git for Windows
// 2026-12-09.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../../core/worktrees/git'
import { GIT_REBASE_MAX, type GitRebaseCommit, type GitRebasePlan, type GitRebaseRequest, type GitWriteReply } from '../../core/git/panelTypes'
import { rebaseTodo, shq } from '../../core/git/rebaseTodo'
import { NO_EDITOR } from './operations'
import { readOperation } from './reads'
import { startStopping, thrown, write, type Run } from '../../core/git/writes'

const NUL = String.fromCharCode(0)
const READ = { timeoutMs: 30_000 }
const MOVED: GitWriteReply = { ok: false, reason: 'moved', output: '' }
const DIR = 'astera-rebase'

const lines = (s: string): string[] => s.split(/\r?\n/).filter((l) => l !== '')

/** The current branch's name, or null when HEAD is detached. */
async function currentBranch(root: string, run: Run): Promise<string | null> {
  const r = await run(['symbolic-ref', '-q', 'HEAD'], { cwd: root, ...READ })
  const ref = r.ok ? r.stdout.trim() : ''
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null
}

async function revParse(root: string, args: string[], run: Run): Promise<string | null> {
  const r = await run(['rev-parse', ...args], { cwd: root, ...READ })
  return r.ok && r.stdout.trim() !== '' ? r.stdout.trim() : null
}

async function count(root: string, args: string[], run: Run): Promise<number | null> {
  const r = await run(['rev-list', '--count', ...args], { cwd: root, ...READ })
  const n = r.ok ? Number(r.stdout.trim()) : NaN
  return Number.isInteger(n) ? n : null
}

/** The commits above `base` on the current branch, oldest first, or why there are none to rebase. null when git
 *  could not be read. */
export async function readRebasePlan(root: string, base: string, run: Run = git): Promise<GitRebasePlan | null> {
  const branch = await currentBranch(root, run)
  if (branch === null) return { kind: 'detached' }
  const head = await revParse(root, ['HEAD'], run)
  if (head === null) return null
  const full = await revParse(root, ['--verify', '-q', `${base}^{commit}`], run)
  if (full === null) return { kind: 'notAncestor' }
  if (full === head) return { kind: 'empty' }
  if (!(await run(['merge-base', '--is-ancestor', full, 'HEAD'], { cwd: root, ...READ })).ok) return { kind: 'notAncestor' }
  const range = `${full}..HEAD`
  const merges = await count(root, ['--merges', range], run)
  if (merges === null) return null
  if (merges > 0) return { kind: 'merges' }
  const total = await count(root, [range], run)
  if (total === null) return null
  if (total > GIT_REBASE_MAX) return { kind: 'tooMany', count: total }
  const upstream = await revParse(root, ['--abbrev-ref', '--symbolic-full-name', '@{u}'], run)
  const notPushed = await run(['rev-list', 'HEAD', `^${full}`, ...(upstream !== null ? ['^@{u}'] : ['--not', '--remotes'])], { cwd: root, ...READ })
  if (!notPushed.ok) return null
  const local = new Set(lines(notPushed.stdout))
  const log = await logCommits(root, range, run)
  if (log === null) return null
  const commits: GitRebaseCommit[] = log.map((c) => ({ ...c, pushed: !local.has(c.hash) }))
  return { kind: 'ready', branch, head, base: full, upstream, commits }
}

/** The commits in `range`, oldest first, with author, time and message. */
async function logCommits(root: string, range: string, run: Run): Promise<Omit<GitRebaseCommit, 'pushed'>[] | null> {
  const log = await run(['-c', 'i18n.logOutputEncoding=UTF-8', 'log', '-z', '--reverse', '--format=%H%x00%an%x00%at%x00%B', range], { cwd: root, ...READ })
  if (!log.ok) return null
  // Four fields a commit, every field and every commit ended by a NUL: no message holds one
  const f = log.stdout.split(NUL)
  const commits: Omit<GitRebaseCommit, 'pushed'>[] = []
  for (let i = 0; i + 3 < f.length; i += 4) commits.push({ hash: f[i].replace(/^\n/, ''), author: f[i + 1], time: Number(f[i + 2]), message: f[i + 3] })
  return commits
}

/** With rebase.updateRefs on, the local branches pointing at a commit being rebased, which git itself would move: not
 *  the current branch, and not one checked out in any work tree (git refuses to move those). */
async function refsToMove(root: string, branch: string, asked: ReadonlySet<string>, run: Run): Promise<{ ref: string; at: string }[]> {
  const on = await run(['config', '--type=bool', '--get', 'rebase.updateRefs'], { cwd: root, ...READ })
  if (!on.ok || on.stdout.trim() !== 'true') return []
  const [heads, trees] = await Promise.all([
    run(['for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads'], { cwd: root, ...READ }),
    run(['worktree', 'list', '--porcelain'], { cwd: root, ...READ })
  ])
  if (!heads.ok) return []
  const checkedOut = new Set(trees.ok ? lines(trees.stdout).filter((l) => l.startsWith('branch ')).map((l) => l.slice('branch '.length)) : [])
  checkedOut.add(`refs/heads/${branch}`)
  return lines(heads.stdout)
    .map((l) => l.split(NUL))
    .filter(([ref, at]) => ref !== undefined && at !== undefined && asked.has(at) && !checkedOut.has(ref))
    .map(([ref, at]) => ({ ref, at }))
}

/** Whether a rebase git left behind has done nothing yet (it refused the todo): its done list missing or empty. */
async function nothingDone(gitDir: string): Promise<boolean> {
  const merge = path.join(gitDir, 'rebase-merge')
  if (!(await fs.stat(merge).then(() => true, () => false))) return false
  const done = await fs.readFile(path.join(merge, 'done'), 'utf8').catch(() => '')
  return done.trim() === ''
}

/** The rebase the dialog made, refused (`moved`) when an operation is in progress or HEAD, the branch or the commits
 *  above the base are not what the dialog read. A stop on conflicts answers `conflicts` and continues through the
 *  operation bar. */
export async function interactiveRebase(root: string, req: GitRebaseRequest, run: Run = git): Promise<GitWriteReply> {
  try {
    if ((await readOperation(root, run)) !== null) return MOVED
    if ((await revParse(root, ['HEAD'], run)) !== req.head || (await currentBranch(root, run)) !== req.branch) return MOVED
    const listed = await run(['rev-list', '--reverse', `${req.base}..HEAD`], { cwd: root, ...READ })
    const above = listed.ok ? lines(listed.stdout) : null
    const asked = new Set(req.steps.map((s) => s.hash))
    if (above === null || above.length !== asked.size || above.some((h) => !asked.has(h))) return MOVED
    if ((await count(root, ['--merges', `${req.base}..HEAD`], run)) !== 0) return MOVED

    const own = await logCommits(root, `${req.base}..HEAD`, run)
    const gitDir = await revParse(root, ['--absolute-git-dir'], run)
    if (gitDir === null || own === null) return { ok: false, reason: 'failed', output: '' }
    const messageOf = new Map(own.map((c) => [c.hash, c.message]))
    const updateRefs = await refsToMove(root, req.branch, asked, run)
    const dir = path.join(gitDir, DIR)
    // git's own sh reads these paths: forward slashes on every system
    const shPath = (name: string): string => `${gitDir.replace(/\\/g, '/')}/${DIR}/${name}`
    await fs.rm(dir, { recursive: true, force: true })
    await fs.mkdir(dir, { recursive: true })
    const made = rebaseTodo(req.steps, { message: (h) => messageOf.get(h) ?? '', file: shPath, updateRefs })
    for (const f of made.files) await fs.writeFile(path.join(dir, f.name), f.text, 'utf8')
    await fs.writeFile(path.join(dir, 'todo'), made.todo, 'utf8')

    const env = { ...NO_EDITOR, GIT_SEQUENCE_EDITOR: `cp ${shq(shPath('todo'))}` }
    const reply = await startStopping(root, run, () => write(root, ['-c', 'rebase.missingCommitsCheck=error', 'rebase', '-i', '--reschedule-failed-exec', req.base], run, { env }))
    if (!reply.ok && reply.reason !== 'conflicts' && (await nothingDone(gitDir))) {
      // git found a commit the todo lacks (one made after the checks above) and stopped before doing anything
      await write(root, ['rebase', '--abort'], run, { env: NO_EDITOR })
      return MOVED
    }
    return reply
  } catch (e) {
    return thrown(e)
  }
}
