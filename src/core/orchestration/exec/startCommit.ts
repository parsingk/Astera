// The commit a Task starts from: one that contains the work of every Task it builds on (several-remotes design §9).
//
// The ends are the folders finished attempts worked in; a commit in one of them that the root lacks is work the next Task
// would otherwise start without. A new worktree is forked from the commit computed here, and joining two ends touches no
// folder: `merge-tree --write-tree` makes the tree and `commit-tree` the commit. Which folders are asked about is decided
// from the state alone (integrate.ts startEnds); this file only does the git.
//
// This module must stay importable by the Host: no electron, nothing from src/main.

import { git as realGit, gitVersionAtLeast, GIT_WRITE_TIMEOUT_MS } from '../../worktrees/git'
import { askUntilAnswered, defaultActionPresenceCheck, type PresenceCheck } from '../../worktrees/presence'

/** What a start is told about the work its Task builds on. */
export interface StartFrom {
  /** The Run's root: its own worktree, or the project folder when it has none. */
  root: string
  /** The folders that hold that work (integrate.ts startEnds). */
  ends: string[]
  /** The root is the Run's own worktree, so work it lacks may be merged into it. The project folder is the person's. */
  merge: boolean
  /** A worker is in the root now: nothing is merged under it. */
  busy: boolean
}

/** One end the root lacks. `branch` is null for a detached worktree, which is taken by its commit. */
export interface TaskEnd {
  path: string
  branch: string | null
  commit: string
}

export interface StartGitContext {
  log(m: string): void
  /** Test seams; the real ones by default. */
  git?: typeof realGit
  gitAtLeast?: typeof gitVersionAtLeast
  /** Whether a folder is there, asked before git is spawned in it: a cwd on a dead share freezes the calling thread. */
  presence?: PresenceCheck
}

/** Why a Task was not started. `START_CONFLICT`: the work it builds on has to be merged by somebody. `START_BUSY`: it has to
 *  be merged into a folder a worker is in. `START_UNREADABLE`: what it builds on could not be read, so nobody can say what
 *  the start would lack. */
export type StartRefusal = 'START_CONFLICT' | 'START_BUSY' | 'START_UNREADABLE'
export class StartRefused extends Error {
  constructor(
    readonly code: StartRefusal,
    message: string
  ) {
    super(message)
    this.name = 'StartRefused'
  }
}

const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/

const nameOf = (e: { branch: string | null; commit: string }): string => e.branch ?? e.commit.slice(0, 12)

const headOf = async (root: string, ctx: StartGitContext): Promise<TaskEnd> => {
  const git = ctx.git ?? realGit
  const at = await git(['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: root })
  if (!at.ok) throw new StartRefused('START_UNREADABLE', `the commit ${root} stands on could not be read: ${at.stderr || at.stdout}`)
  const on = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root })
  return { path: root, branch: on.ok ? on.stdout : null, commit: at.stdout }
}

/** Whether `later` contains `earlier`. git says no with exit 1; anything else is no answer, and is not taken for a no. */
const contains = async (root: string, later: string, earlier: string, ctx: StartGitContext): Promise<boolean> => {
  if (later === earlier) return true
  const r = await (ctx.git ?? realGit)(['merge-base', '--is-ancestor', earlier, later], { cwd: root })
  if (r.ok) return true
  if (r.exitCode === 1) return false
  throw new StartRefused('START_UNREADABLE', `git did not say whether ${later} contains ${earlier}: ${r.stderr || r.stdout}`)
}

/** The end in folder `p`, or null when it holds none for this repository: a folder that is gone (merged and removed), one
 *  that is no repository, and one of another repository, whose commit this one does not have. */
const endIn = async (root: string, p: string, ctx: StartGitContext): Promise<TaskEnd | null> => {
  const git = ctx.git ?? realGit
  const there = await askUntilAnswered(ctx.presence ?? defaultActionPresenceCheck, p)
  if (there === 'missing') {
    ctx.log(`start: ${p} is gone, nothing is taken from it`)
    return null
  }
  if (there !== 'present') throw new StartRefused('START_UNREADABLE', `the folder ${p}, which holds work this task builds on, does not answer`)
  const at = await git(['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: p })
  if (!at.ok && at.exitCode === undefined) throw new StartRefused('START_UNREADABLE', `git did not answer in ${p}: ${at.stderr}`)
  const known = at.ok ? await git(['cat-file', '-e', `${at.stdout}^{commit}`], { cwd: root }) : null
  if (known && !known.ok && known.exitCode === undefined)
    throw new StartRefused('START_UNREADABLE', `git did not answer in ${root}: ${known.stderr}`)
  if (!known?.ok) {
    ctx.log(`start: ${p} holds no commit of this repository, nothing is taken from it`)
    return null
  }
  const on = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: p })
  return { path: p, branch: on.ok ? on.stdout : null, commit: at.stdout }
}

const lackingBy = async (head: TaskEnd, paths: string[], ctx: StartGitContext): Promise<TaskEnd[]> => {
  let kept: TaskEnd[] = []
  for (const p of paths) {
    const end = await endIn(head.path, p, ctx)
    if (!end || (await contains(head.path, head.commit, end.commit, ctx))) continue
    let inAnother = false
    const still: TaskEnd[] = []
    for (const k of kept) {
      inAnother ||= await contains(head.path, k.commit, end.commit, ctx)
      if (inAnother || !(await contains(head.path, end.commit, k.commit, ctx))) still.push(k)
    }
    kept = inAnother ? still : [...still, end]
  }
  return kept
}

/** The work in `paths` that the commit `root` stands on does not contain, in order; an end another one contains is left
 *  out. Throws StartRefused when a folder or git does not answer. */
export async function lackingEnds(a: { root: string; paths: string[] }, ctx: StartGitContext): Promise<TaskEnd[]> {
  return a.paths.length === 0 ? [] : lackingBy(await headOf(a.root, ctx), a.paths, ctx)
}

/** The full id of a commit that contains what `root` stands on and the work in every one of `paths`. Throws StartRefused. */
export async function startCommit(a: { root: string; paths: string[] }, ctx: StartGitContext): Promise<string> {
  const git = ctx.git ?? realGit
  const head = await headOf(a.root, ctx)
  let at = head.commit
  let taken = [nameOf(head)]
  for (const end of await lackingBy(head, a.paths, ctx)) {
    if (await contains(a.root, end.commit, at, ctx)) {
      at = end.commit
      taken = [nameOf(end)]
      continue
    }
    if (!(await (ctx.gitAtLeast ?? gitVersionAtLeast)(2, 38)))
      throw new StartRefused(
        'START_CONFLICT',
        `the work it builds on is on separate branches (${[...taken, nameOf(end)].join(', ')}), and this git is older than 2.38, ` +
          'which cannot join them without a folder'
      )
    const joined = await git(['merge-tree', '--write-tree', '--name-only', at, end.commit], { cwd: a.root, timeoutMs: GIT_WRITE_TIMEOUT_MS })
    const [tree = '', ...rest] = joined.stdout.split('\n')
    if (!joined.ok) {
      // A conflict still writes its tree, first; without one git could not do it at all
      if (joined.exitCode !== 1 || !OBJECT_ID.test(tree))
        throw new StartRefused('START_UNREADABLE', `git could not join ${taken.join(', ')} and ${nameOf(end)}: ${joined.stderr || joined.stdout}`)
      const files = rest.slice(0, rest.includes('') ? rest.indexOf('') : rest.length)
      throw new StartRefused('START_CONFLICT', `${taken.join(', ')} and ${nameOf(end)}, which it builds on, conflict in ${files.join(', ')}`)
    }
    const made = await git(['commit-tree', tree, '-p', at, '-p', end.commit, '-m', `Merge ${nameOf(end)} to start a task`], { cwd: a.root })
    if (!made.ok)
      throw new StartRefused('START_UNREADABLE', `git could not make the commit that joins ${taken.join(', ')} and ${nameOf(end)}: ${made.stderr || made.stdout}`)
    at = made.stdout
    taken.push(nameOf(end))
  }
  return at
}
