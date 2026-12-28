// The commit a Task starts from: one that contains the work of every Task it builds on (several-remotes design §9).
//
// The ends are the folders finished attempts worked in, and the branches results came back on from another computer; a commit
// in one of them that the root lacks is work the next Task would otherwise start without. A new worktree is forked from the commit computed here, and joining two ends touches no
// folder: `merge-tree --write-tree` makes the tree and `commit-tree` the commit. Which ends are asked about is decided
// from the state alone (integrate.ts startEnds); this file only does the git.
//
// This module must stay importable by the Host: no electron, nothing from src/main.

import { isSamePath } from '../../files/tree'
import { refusedBeforeActing } from '../../host/orchProtocol'
import { git as realGit, gitVersionAtLeast, GIT_WRITE_TIMEOUT_MS, listGitWorktrees, type GitWorktreeRow } from '../../worktrees/git'
import { askUntilAnswered, defaultActionPresenceCheck, type PresenceCheck } from '../../worktrees/presence'
import type { BranchEnd, End } from '../integrate'
import type { Integration } from './integrateGit'

/** What a start is told about the work its Task builds on. */
export interface StartFrom {
  /** The Run's root: its own worktree, or the project folder when it has none. A new worktree is forked from it. */
  root: string
  /** What holds that work (integrate.ts startEnds), the root among them when some of it was done there. */
  ends: End[]
  /** The root is the Run's own worktree, so work it lacks may be merged into it. The project folder is the person's. */
  merge: boolean
  /** A worker is in the root now: nothing is merged under it. */
  busy: boolean
}

/** One end the root lacks. `branch` is null for a detached worktree, which is taken by its commit; `path` is absent for a
 *  branch no folder has. */
export interface TaskEnd {
  path?: string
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

/** Why a Task was not started. `START_CONFLICT`: the work it builds on has to be merged by somebody, and `ends` is that work.
 *  `START_BUSY`: it has to be merged into a folder a worker is in. `START_FOLDER`: that folder takes no merge as it is
 *  (uncommitted files, a rebase under way), which a person settles. `START_UNREADABLE`: git did not say what the start would
 *  lack. */
export type StartRefusal = 'START_CONFLICT' | 'START_BUSY' | 'START_FOLDER' | 'START_UNREADABLE'
export class StartRefused extends Error {
  constructor(
    readonly code: StartRefusal,
    message: string,
    readonly ends: TaskEnd[] = []
  ) {
    super(message)
    this.name = 'StartRefused'
  }
}

/** A refusal thrown before anything was made or merged, so the whole start can be taken back. */
const refuse = (code: StartRefusal, message: string, ends?: TaskEnd[]): StartRefused => refusedBeforeActing(new StartRefused(code, message, ends))

const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/

const nameOf = (e: TaskEnd): string => e.branch ?? e.commit.slice(0, 12)

/** The commit folder `p` stands on. Read from the repository's own list of worktrees, which answers for one whose folder is
 *  out of reach or was deleted by hand; a folder the list does not name (one below a worktree, or written another way) is
 *  asked itself. Null when it holds no commit of this repository: a worktree that was removed once it was merged, another
 *  repository, no repository at all. */
const standsOn = async (root: string, p: string, rows: GitWorktreeRow[], ctx: StartGitContext): Promise<TaskEnd | null> => {
  const git = ctx.git ?? realGit
  const row = rows.find((r) => isSamePath(r.path, p))
  if (row?.head) return { path: p, branch: row.branch, commit: row.head }
  if ((await askUntilAnswered(ctx.presence ?? defaultActionPresenceCheck, p)) !== 'present') return null
  const at = await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: p })
  if (!at.ok && at.exitCode === undefined) throw refuse('START_UNREADABLE', `git did not answer in ${p}: ${at.stderr}`)
  if (!at.ok) return null
  const here = await git(['cat-file', '-e', `${at.stdout}^{commit}`], { cwd: root })
  if (!here.ok && here.exitCode === undefined) throw refuse('START_UNREADABLE', `git did not answer in ${root}: ${here.stderr}`)
  if (!here.ok) return null
  const on = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: p })
  return { path: p, branch: on.ok ? on.stdout : null, commit: at.stdout }
}

/** What a branch with no folder stands on: the branch as it is now, or the commit it came with once somebody deleted it. A
 *  worktree that is gone was merged first; nothing says that of a branch, so one that is nowhere is no start. */
const branchStandsOn = async (root: string, end: BranchEnd, ctx: StartGitContext): Promise<TaskEnd> => {
  const git = ctx.git ?? realGit
  for (const at of [`refs/heads/${end.branch}`, ...(end.commit !== undefined ? [end.commit] : [])]) {
    const r = await git(['rev-parse', '--verify', '--quiet', `${at}^{commit}`], { cwd: root })
    if (r.ok) return { branch: end.branch, commit: r.stdout }
    if (r.exitCode === undefined) throw refuse('START_UNREADABLE', `git did not answer in ${root}: ${r.stderr}`)
  }
  throw refuse('START_UNREADABLE', `the branch ${end.branch}, which holds work it builds on, is not in ${root} any more`)
}

/** What `root` stands on, the ends it lacks, and whether one of those contains what it stands on. */
const compare = async (
  root: string,
  from: End[],
  ctx: StartGitContext
): Promise<{ head: TaskEnd; lacking: TaskEnd[]; headIsIn: boolean }> => {
  const git = ctx.git ?? realGit
  if ((await askUntilAnswered(ctx.presence ?? defaultActionPresenceCheck, root)) !== 'present')
    throw refuse('START_UNREADABLE', `the folder ${root} does not answer`)
  let rows: GitWorktreeRow[]
  try {
    rows = await listGitWorktrees(root, git)
  } catch (e) {
    throw refuse('START_UNREADABLE', `the worktrees of ${root} could not be read: ${e instanceof Error ? e.message : String(e)}`)
  }
  const head = await standsOn(root, root, rows, ctx)
  if (!head) throw refuse('START_UNREADABLE', `${root} stands on no commit`)
  const ends: TaskEnd[] = []
  for (const p of from) {
    if (typeof p !== 'string') {
      ends.push(await branchStandsOn(root, p, ctx))
      continue
    }
    if (isSamePath(p, root)) continue
    const end = await standsOn(root, p, rows, ctx)
    if (end) ends.push(end)
    else ctx.log(`start: ${p} holds no commit of this repository now, so nothing is taken from it`)
  }
  if (ends.length === 0) return { head, lacking: [], headIsIn: false }
  // The commits none of the others contains: what is in the root already drops out, and so does an end inside another
  const apart = await git(['merge-base', '--independent', head.commit, ...ends.map((e) => e.commit)], { cwd: root })
  if (!apart.ok) throw refuse('START_UNREADABLE', `git did not say which of that work ${root} contains: ${apart.stderr || apart.stdout}`)
  const kept = new Set(apart.stdout.split('\n'))
  const lacking = ends.filter((e, i) => e.commit !== head.commit && kept.has(e.commit) && ends.findIndex((x) => x.commit === e.commit) === i)
  return { head, lacking, headIsIn: !kept.has(head.commit) }
}

/** The work in `ends` that the commit `root` stands on does not contain, in order; an end another one contains is left
 *  out. Throws StartRefused when git does not answer. */
export async function lackingEnds(a: { root: string; ends: End[] }, ctx: StartGitContext): Promise<TaskEnd[]> {
  return a.ends.every((e) => typeof e === 'string' && isSamePath(e, a.root)) ? [] : (await compare(a.root, a.ends, ctx)).lacking
}

/** The full id of a commit that contains what `root` stands on and the work in every one of `ends`. Throws StartRefused,
 *  and then nothing was made. */
export async function startCommit(a: { root: string; ends: End[] }, ctx: StartGitContext): Promise<string> {
  const git = ctx.git ?? realGit
  const { head, lacking, headIsIn } = await compare(a.root, a.ends, ctx)
  const [first, ...rest] = headIsIn ? lacking : [head, ...lacking]
  let at = first.commit
  const taken = [nameOf(first)]
  for (const end of rest) {
    if (!(await (ctx.gitAtLeast ?? gitVersionAtLeast)(2, 38)))
      throw refuse(
        'START_CONFLICT',
        `the work it builds on is on separate branches (${[...taken, nameOf(end)].join(', ')}), and this git is older than 2.38, which cannot join them without a folder`,
        lacking
      )
    // Unquoted: the names go to a person and an agent, and git would write one that is not ASCII as octal
    const joined = await git(['-c', 'core.quotePath=false', 'merge-tree', '--write-tree', '--name-only', at, end.commit], { cwd: a.root, timeoutMs: GIT_WRITE_TIMEOUT_MS })
    const [tree = '', ...files] = joined.stdout.split('\n')
    if (!joined.ok) {
      // A conflict still writes its tree, first; without one git could not do it at all
      if (joined.exitCode !== 1 || !OBJECT_ID.test(tree))
        throw refuse('START_UNREADABLE', `git could not join ${taken.join(', ')} and ${nameOf(end)}: ${joined.stderr || joined.stdout}`)
      const named = files.slice(0, files.includes('') ? files.indexOf('') : files.length)
      throw refuse('START_CONFLICT', `${taken.join(', ')} and ${nameOf(end)}, which it builds on, conflict in ${named.join(', ')}`, lacking)
    }
    const made = await git(['commit-tree', tree, '-p', at, '-p', end.commit, '-m', `Merge ${nameOf(end)} to start a task`], { cwd: a.root })
    if (!made.ok)
      throw refuse('START_UNREADABLE', `git could not make the commit that joins ${taken.join(', ')} and ${nameOf(end)}: ${made.stderr || made.stdout}`)
    at = made.stdout
    taken.push(nameOf(end))
  }
  return at
}

/** The ref that holds the commit attempt `dispatchId` starts from until a branch does: one startCommit made is reached by
 *  nothing else, and a worktree is not made of it at once when the work runs on another computer. */
export const START_REFS = 'refs/astera/start'
export const startRef = (dispatchId: string): string => `${START_REFS}/${dispatchId}`
export async function holdStart(root: string, dispatchId: string, commit: string, git: typeof realGit = realGit): Promise<void> {
  const r = await git(['update-ref', startRef(dispatchId), commit], { cwd: root })
  if (!r.ok) throw new Error(`the commit ${commit} could not be held in ${root}: ${r.stderr || r.stdout}`)
}
export async function dropStart(root: string, dispatchId: string, git: typeof realGit = realGit): Promise<void> {
  const r = await git(['update-ref', '-d', startRef(dispatchId)], { cwd: root })
  if (!r.ok) throw new Error(`the ref ${startRef(dispatchId)} could not be removed in ${root}: ${r.stderr || r.stdout}`)
}

/** What a folder somebody else keeps lacks of the work in `ends`, for the brief of whoever works there. It is only told, so
 *  one that cannot be read is logged and none is told. */
export async function lackingHere(a: { cwd: string; ends: End[] }, ctx: StartGitContext): Promise<TaskEnd[]> {
  try {
    return await lackingEnds({ root: a.cwd, ends: a.ends }, ctx)
  } catch (e) {
    ctx.log(`start: what ${a.cwd} lacks could not be read, and the start goes on: ${e instanceof Error ? e.message : String(e)}`)
    return []
  }
}

/** A worker is about to work in `cwd`, a folder that is there already. When it is the Run's own worktree, the work the Task
 *  builds on is merged into it first, and a start that cannot have it throws StartRefused. Any other folder is somebody's
 *  own (the person's project folder, one a coordinator chose): nothing is merged there unasked, and what it lacks is
 *  answered, for the worker's brief and whoever started it. */
export async function bringWork(
  a: { cwd: string; start: StartFrom },
  ctx: StartGitContext & { merge(root: string, ends: End[]): Promise<Integration> }
): Promise<TaskEnd[]> {
  const { root, ends, merge, busy } = a.start
  if (!merge || !isSamePath(a.cwd, root)) return lackingHere({ cwd: a.cwd, ends }, ctx)
  const lacking = await lackingEnds({ root, ends }, ctx)
  if (lacking.length === 0) return []
  const names = lacking.map(nameOf).join(', ')
  if (busy) throw refuse('START_BUSY', `${names} must be merged into ${root} first, and a worker is still working there`)
  const merged = await ctx.merge(
    root,
    lacking.map((e) => e.path ?? { branch: nameOf(e), commit: e.commit })
  )
  if (merged.kind === 'merged') return []
  const refusal = new StartRefused(
    merged.kind === 'agent' ? 'START_CONFLICT' : 'START_FOLDER',
    `${names} could not be merged into ${root}: ${merged.kind === 'agent' ? merged.reason : merged.why}`,
    lacking
  )
  // The ones before the one that stopped are merged, and stay: such a start did not leave nothing
  throw merged.moved ? refusal : refusedBeforeActing(refusal)
}
