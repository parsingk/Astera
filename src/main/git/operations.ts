// What the Git panel does with history (git panel design §9): merge a branch or commit into the current branch, rebase
// onto it, cherry-pick, revert and reset; continue, abort or skip one stopped part way; resolve a conflicted file.
// Names reach here checked against badRefName, remotes against `git remote`, commits as hex hashes and paths as inside
// the work tree (ipc.ts). No editor is ever started: merges and reverts pass --no-edit, and every call that
// could open one runs with GIT_EDITOR and GIT_SEQUENCE_EDITOR set to ':', which git reads as "start none". A write that
// stops on conflicts answers `conflicts`. None throws.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../../core/worktrees/git'
import { QUOTEPATH_OFF } from '../../core/git/changes'
import type { GitOperationKind, GitRefTarget, GitResetMode, GitWriteReply } from '../../core/git/panelTypes'
import { readOperation } from './reads'
import { thrown, withConflicts, write, type Run } from './writes'

const NUL = String.fromCharCode(0)

export const NO_EDITOR: Record<string, string> = { GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':' }

const READ = { timeoutMs: 30_000 }

/** A branch's full ref, or the hash. */
function fullRef(t: GitRefTarget): string {
  if ('commit' in t) return t.commit
  return 'remote' in t ? `refs/remotes/${t.remote}/${t.branch}` : `refs/heads/${t.branch}`
}

/** The name a merge is given: the short one, so git writes its usual message ("Merge branch 'x'"), unless git would
 *  read that name as something else (a tag of the same name comes first): then the full ref. */
async function mergeName(root: string, t: GitRefTarget, run: Run): Promise<string> {
  if ('commit' in t) return t.commit
  const short = 'remote' in t ? `${t.remote}/${t.branch}` : t.branch
  const r = await run(['rev-parse', '--verify', '-q', '--symbolic-full-name', short], { cwd: root, ...READ })
  return r.ok && r.stdout.trim() === fullRef(t) ? short : fullRef(t)
}

/** `-m 1` for a merge commit: its change is taken against its first parent, as the panel shows its files. */
async function mainline(root: string, hash: string, run: Run): Promise<string[]> {
  const r = await run(['rev-list', '--parents', '-n', '1', hash], { cwd: root, ...READ })
  return r.ok && r.stdout.trim().split(' ').length > 2 ? ['-m', '1'] : []
}

/** The target into the current branch; `noFf` makes a merge commit even when a fast-forward would do. */
export async function merge(root: string, req: { target: GitRefTarget; noFf: boolean }, run: Run = git): Promise<GitWriteReply> {
  try {
    const name = await mergeName(root, req.target, run)
    return await withConflicts(root, await write(root, ['merge', '--no-edit', ...(req.noFf ? ['--no-ff'] : []), name], run, { env: NO_EDITOR }), run)
  } catch (e) {
    return thrown(e)
  }
}

/** The current branch's commits replayed onto the target. */
export async function rebase(root: string, target: GitRefTarget, run: Run = git): Promise<GitWriteReply> {
  try {
    return await withConflicts(root, await write(root, ['rebase', fullRef(target)], run, { env: NO_EDITOR }), run)
  } catch (e) {
    return thrown(e)
  }
}

/** The commit's change as a new commit on the current branch, with its message. */
export async function cherryPick(root: string, hash: string, run: Run = git): Promise<GitWriteReply> {
  try {
    const m = await mainline(root, hash, run)
    return await withConflicts(root, await write(root, ['cherry-pick', ...m, hash], run, { env: NO_EDITOR, commit: true }), run)
  } catch (e) {
    return thrown(e)
  }
}

/** A new commit undoing the commit's change, with git's message. */
export async function revert(root: string, hash: string, run: Run = git): Promise<GitWriteReply> {
  try {
    const m = await mainline(root, hash, run)
    return await withConflicts(root, await write(root, ['revert', '--no-edit', ...m, hash], run, { env: NO_EDITOR, commit: true }), run)
  } catch (e) {
    return thrown(e)
  }
}

/** The current branch (or a detached HEAD) moved to the commit. `--` after the hash: never read as a path. */
export async function reset(root: string, req: { hash: string; mode: GitResetMode }, run: Run = git): Promise<GitWriteReply> {
  try {
    return await write(root, ['reset', `--${req.mode}`, req.hash, '--'], run)
  } catch (e) {
    return thrown(e)
  }
}

const MOVED: GitWriteReply = { ok: false, reason: 'moved', output: '' }
/** git's command for each operation. */
const COMMAND: Record<GitOperationKind, string> = { merge: 'merge', rebase: 'rebase', cherryPick: 'cherry-pick', revert: 'revert' }
/** The most of a file marked resolved that is searched for conflict markers. */
const MARKERS_MAX_BYTES = 8 * 1024 * 1024
const BINARY_SNIFF_BYTES = 8000

/** Whether `kind` is what is in progress now: the panel's view may be older than the repository. */
async function inProgress(root: string, kind: GitOperationKind, run: Run): Promise<boolean> {
  return (await readOperation(root, run))?.kind === kind
}

/** Which sides of a conflicted file git holds (stage 2 is ours, 3 theirs); null when the file is not conflicted. */
async function stagesOf(root: string, file: string, run: Run): Promise<Set<string> | null> {
  const r = await run([...QUOTEPATH_OFF, 'ls-files', '-u', '-z', '--', file], { cwd: root, ...READ })
  if (!r.ok) return null
  const stages = new Set(r.stdout.split(NUL).filter((l) => l !== '').map((l) => l.split('\t')[0].split(' ')[2]))
  return stages.size > 0 ? stages : null
}

/** Finishes what is in progress: a merge commits with git's message, its `# Conflicts` comment lines stripped; the
 *  others continue with no editor. `moved` when `kind` is not what is in progress. */
export async function continueOperation(root: string, kind: GitOperationKind, run: Run = git): Promise<GitWriteReply> {
  try {
    if (!(await inProgress(root, kind, run))) return MOVED
    const args = kind === 'merge' ? ['commit', '--no-edit', '--cleanup=strip'] : [COMMAND[kind], '--continue']
    return await withConflicts(root, await write(root, args, run, { env: NO_EDITOR, commit: true }), run)
  } catch (e) {
    return thrown(e)
  }
}

/** Back to where the operation started. `moved` when `kind` is not what is in progress. */
export async function abortOperation(root: string, kind: GitOperationKind, run: Run = git): Promise<GitWriteReply> {
  try {
    if (!(await inProgress(root, kind, run))) return MOVED
    return await write(root, [COMMAND[kind], '--abort'], run, { env: NO_EDITOR })
  } catch (e) {
    return thrown(e)
  }
}

/** Drops the step being applied and goes on with the next. Not for a merge (ipc refuses it). */
export async function skipOperation(root: string, kind: Exclude<GitOperationKind, 'merge'>, run: Run = git): Promise<GitWriteReply> {
  try {
    if (!(await inProgress(root, kind, run))) return MOVED
    return await withConflicts(root, await write(root, [COMMAND[kind], '--skip'], run, { env: NO_EDITOR, commit: true }), run)
  } catch (e) {
    return thrown(e)
  }
}

/** One side of a conflicted file, as git names it, marked resolved; a side that deleted the file removes it. `moved`
 *  when the file is no longer conflicted: `checkout --ours` would then throw its working edits away. */
export async function resolveSide(root: string, req: { path: string; side: 'ours' | 'theirs' }, run: Run = git): Promise<GitWriteReply> {
  try {
    const stages = await stagesOf(root, req.path, run)
    if (stages === null) return MOVED
    if (!stages.has(req.side === 'ours' ? '2' : '3')) return await write(root, ['rm', '--quiet', '--', req.path], run)
    const taken = await write(root, ['checkout', `--${req.side}`, '--', req.path], run)
    return taken.ok ? await write(root, ['add', '--', req.path], run) : taken
  } catch (e) {
    return thrown(e)
  }
}

/** Whether a file's text holds a `<<<<<<<` line and a `>>>>>>>` line. A missing, large or binary file holds none. */
async function hasMarkers(abs: string): Promise<boolean> {
  const stat = await fs.stat(abs).catch(() => null)
  if (stat === null || !stat.isFile() || stat.size > MARKERS_MAX_BYTES) return false
  const bytes = await fs.readFile(abs)
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return false
  const text = bytes.toString('utf8')
  return /^<{7}(?: |$)/m.test(text) && /^>{7}(?: |$)/m.test(text)
}

/** The file as it is in the work tree, marked resolved (a deleted file records its deletion). Unless `force`, a file
 *  that still holds conflict markers answers `markers`. `moved` when the file is no longer conflicted. */
export async function markResolved(root: string, req: { path: string; force: boolean }, run: Run = git): Promise<GitWriteReply> {
  try {
    if ((await stagesOf(root, req.path, run)) === null) return MOVED
    if (!req.force && (await hasMarkers(path.resolve(root, req.path)))) return { ok: false, reason: 'markers', output: '' }
    return await write(root, ['add', '-A', '--', req.path], run)
  } catch (e) {
    return thrown(e)
  }
}
