// What the Git panel does with history (git panel design §9): merge a branch or commit into the current branch, rebase
// onto it, cherry-pick, revert and reset. Names reach here checked against badRefName, remotes against `git remote` and
// commits as hex hashes (ipc.ts). No editor is ever started: merges and reverts pass --no-edit, and every call that
// could open one runs with GIT_EDITOR and GIT_SEQUENCE_EDITOR set to ':', which git reads as "start none". A write that
// stops on conflicts answers `conflicts`. None throws.
import { git } from '../../core/worktrees/git'
import type { GitRefTarget, GitResetMode, GitWriteReply } from '../../core/git/panelTypes'
import { thrown, withConflicts, write, type Run } from './writes'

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
