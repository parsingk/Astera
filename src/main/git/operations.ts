// What the Git panel does with history (git panel design §9): merge a branch or commit into the current branch, rebase
// onto it, cherry-pick, revert and reset; continue, abort or skip one stopped part way; resolve a conflicted file.
// Names reach here checked against badRefName, remotes against `git remote`, commits as hex hashes and paths as inside
// the work tree (ipc.ts). No editor is ever started: merges and reverts pass --no-edit, and every call that
// could open one runs with GIT_EDITOR and GIT_SEQUENCE_EDITOR set to ':', which git reads as "start none". A write that
// stops on conflicts answers `conflicts`, and a cherry-pick or revert left with nothing to commit `empty`. None throws.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { git } from '../../core/worktrees/git'
import { QUOTEPATH_OFF } from '../../core/git/changes'
import { gitSide, sameStop } from '../../core/git/operation'
import type { GitOperationKind, GitOperationStop, GitRefTarget, GitResetMode, GitWriteReply } from '../../core/git/panelTypes'
import { readOperation } from './reads'
import { startStopping, thrown, withConflicts, write, type Run } from '../../core/git/writes'

const NUL = String.fromCharCode(0)

/** No editor, and no prompt on a terminal there is none of (a filter fetching what a merge checks out may ask). */
export const NO_EDITOR: Record<string, string> = { GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':', GIT_TERMINAL_PROMPT: '0' }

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

/** A refused cherry-pick or revert that left one in progress with nothing to commit (its change is already there):
 *  `empty`, as git cannot continue it and only a skip or an abort ends it; any other reply stays as it is. */
async function withEmpty(root: string, reply: GitWriteReply, run: Run): Promise<GitWriteReply> {
  if (reply.ok || reply.reason !== 'failed') return reply
  const op = await readOperation(root, run)
  return op !== null && (op.kind === 'cherryPick' || op.kind === 'revert') && op.empty ? { ...reply, reason: 'empty' } : reply
}

/** The target into the current branch; `noFf` makes a merge commit even when a fast-forward would do. */
export async function merge(root: string, req: { target: GitRefTarget; noFf: boolean }, run: Run = git): Promise<GitWriteReply> {
  try {
    const name = await mergeName(root, req.target, run)
    return await startStopping(root, run, () => write(root, ['merge', '--no-edit', ...(req.noFf ? ['--no-ff'] : []), name], run, { env: NO_EDITOR }))
  } catch (e) {
    return thrown(e)
  }
}

/** The current branch's commits replayed onto the target. */
export async function rebase(root: string, target: GitRefTarget, run: Run = git): Promise<GitWriteReply> {
  try {
    return await startStopping(root, run, () => write(root, ['rebase', fullRef(target)], run, { env: NO_EDITOR }))
  } catch (e) {
    return thrown(e)
  }
}

/** The commit's change as a new commit on the current branch, with its message. */
export async function cherryPick(root: string, hash: string, run: Run = git): Promise<GitWriteReply> {
  try {
    const m = await mainline(root, hash, run)
    const reply = await startStopping(root, run, () => write(root, ['cherry-pick', ...m, hash], run, { env: NO_EDITOR, commit: true }))
    return await withEmpty(root, reply, run)
  } catch (e) {
    return thrown(e)
  }
}

/** A new commit undoing the commit's change, with git's message. */
export async function revert(root: string, hash: string, run: Run = git): Promise<GitWriteReply> {
  try {
    const m = await mainline(root, hash, run)
    const reply = await startStopping(root, run, () => write(root, ['revert', '--no-edit', ...m, hash], run, { env: NO_EDITOR, commit: true }))
    return await withEmpty(root, reply, run)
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

/** The sides git holds of a conflicted file, stage to blob (1 the base, 2 ours, 3 theirs); null when that file is not
 *  conflicted. Only entries for exactly this path count: ls-files would also match the files of a folder of the name. */
async function stagesOf(root: string, file: string, run: Run): Promise<Map<string, string> | null> {
  const r = await run([...QUOTEPATH_OFF, 'ls-files', '-u', '-z', '--', file], { cwd: root, ...READ })
  if (!r.ok) return null
  const stages = new Map<string, string>()
  for (const entry of r.stdout.split(NUL)) {
    const tab = entry.indexOf('\t')
    if (tab < 0 || entry.slice(tab + 1) !== file) continue
    const [, blob, stage] = entry.slice(0, tab).split(' ')
    stages.set(stage, blob)
  }
  return stages.size > 0 ? stages : null
}

/** Finishes what is in progress: a merge commits with git's message, its `# Conflicts` comment lines stripped; the
 *  others continue with no editor. `moved` when `kind` is not what is in progress. */
export async function continueOperation(root: string, kind: GitOperationKind, run: Run = git): Promise<GitWriteReply> {
  try {
    if (!(await inProgress(root, kind, run))) return MOVED
    const args = kind === 'merge' ? ['commit', '--no-edit', '--cleanup=strip'] : [COMMAND[kind], '--continue']
    return await withEmpty(root, await withConflicts(root, await write(root, args, run, { env: NO_EDITOR, commit: true }), run), run)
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

/** Drops the step being applied and goes on with the next. `moved` unless the repository stands where the panel showed
 *  it (the same rebase step, the same picked commit): a skip drops a commit, so never one the person did not see. Not
 *  for a merge (ipc refuses it). */
export async function skipOperation(root: string, shown: GitOperationStop, run: Run = git): Promise<GitWriteReply> {
  try {
    if (!sameStop(await readOperation(root, run), shown)) return MOVED
    return await withEmpty(root, await withConflicts(root, await write(root, [COMMAND[shown.kind], '--skip'], run, { env: NO_EDITOR, commit: true }), run), run)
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

/** Whether a conflicted file was changed by hand: it is there, holds no conflict markers, and is neither side as git
 *  holds it (hash-object reads it as `git add` would, through the repository's filters). Taking a side would lose it. */
async function editedByHand(root: string, file: string, stages: Map<string, string>, run: Run): Promise<boolean> {
  const abs = path.resolve(root, file)
  const stat = await fs.stat(abs).catch(() => null)
  if (stat === null || !stat.isFile() || (await hasMarkers(abs))) return false
  const r = await run(['hash-object', '--', file], { cwd: root, ...READ })
  // Unreadable: ask rather than lose it
  if (!r.ok) return true
  const blob = r.stdout.trim()
  return blob !== stages.get('2') && blob !== stages.get('3')
}

/** The person's pick of a conflicted file, 내 것으로 or 저쪽 것으로, marked resolved; a side that deleted the file removes
 *  it. main maps the pick to git's side for what is in progress (swapped during a rebase). `moved` when the operation
 *  is not the one the panel showed (`kind`, null for none), or the file is no longer conflicted: `checkout --ours` would
 *  then throw its working edits away. Unless `force`, a file changed by hand answers `edited`. */
export async function resolveSide(
  root: string,
  req: { path: string; pick: 'mine' | 'other'; kind: GitOperationKind | null; force: boolean },
  run: Run = git
): Promise<GitWriteReply> {
  try {
    const op = await readOperation(root, run)
    if ((op?.kind ?? null) !== req.kind) return MOVED
    const stages = await stagesOf(root, req.path, run)
    if (stages === null) return MOVED
    if (!req.force && (await editedByHand(root, req.path, stages, run))) return { ok: false, reason: 'edited', output: '' }
    const side = gitSide(op, req.pick)
    if (!stages.has(side === 'ours' ? '2' : '3')) return await write(root, ['rm', '--quiet', '--', req.path], run)
    const taken = await write(root, ['checkout', `--${side}`, '--', req.path], run)
    return taken.ok ? await write(root, ['add', '--', req.path], run) : taken
  } catch (e) {
    return thrown(e)
  }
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
