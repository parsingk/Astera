// What the Git panel does with local branches and tags (git panel design §8): checkout, create, rename and delete a
// branch, create and delete a tag. Names reach here checked against badRefName and start points as HEAD or a hash
// (ipc.ts), so none is read as an option. None throws.
import { git } from '../../core/worktrees/git'
import type { GitBranchCreate, GitCheckoutRequest, GitTagCreate, GitWriteReply } from '../../core/git/panelTypes'
import { thrown, withTempFile, write, type Run } from '../../core/git/writes'

const NUL = String.fromCharCode(0)

/** Whether a local branch `name` exists, and its upstream's full ref ('' when it has none). */
async function localBranch(root: string, name: string, run: Run): Promise<{ upstream: string } | null | 'unread'> {
  const ref = `refs/heads/${name}`
  const r = await run(['for-each-ref', '--format=%(refname)%00%(upstream)', ref], { cwd: root, timeoutMs: 30_000 })
  if (!r.ok) return 'unread'
  // The pattern also matches refs/heads/<name>/..., so only the exact ref counts
  for (const line of r.stdout.split('\n')) {
    const [found, upstream] = line.split(NUL)
    if (found === ref) return { upstream: upstream ?? '' }
  }
  return null
}

/** A local branch by name; a remote branch as the local branch of the same name tracking it, made when missing. A local
 *  branch of that name tracking anything else answers `exists`: switching to it would not give the remote's branch. */
export async function checkout(root: string, req: GitCheckoutRequest, run: Run = git): Promise<GitWriteReply> {
  try {
    if (!('remote' in req)) return await write(root, ['switch', '--no-guess', req.branch], run)
    const tracking = `refs/remotes/${req.remote}/${req.branch}`
    const local = await localBranch(root, req.branch, run)
    if (local === 'unread') return { ok: false, reason: 'failed', output: '' }
    if (local === null) return await write(root, ['switch', '--track', '-c', req.branch, tracking], run)
    if (local.upstream !== tracking) return { ok: false, reason: 'exists', output: '' }
    return await write(root, ['switch', '--no-guess', req.branch], run)
  } catch (e) {
    return thrown(e)
  }
}

/** A branch at `start` (HEAD or a commit), switched to when asked. */
export async function createBranch(root: string, req: GitBranchCreate, run: Run = git): Promise<GitWriteReply> {
  try {
    return await write(root, req.switch ? ['switch', '-c', req.name, req.start] : ['branch', req.name, req.start], run)
  } catch (e) {
    return thrown(e)
  }
}

/** `branch -m`: the branch keeps its upstream and reflog under the new name. */
export async function renameBranch(root: string, from: string, to: string, run: Run = git): Promise<GitWriteReply> {
  try {
    return await write(root, ['branch', '-m', from, to], run)
  } catch (e) {
    return thrown(e)
  }
}

/** `-D` when the person asked to delete it anyway, or when HEAD's history holds the branch, as the question said: git's
 *  own `-d` also asks the branch's upstream, and refuses a branch merged locally but not pushed. Otherwise `-d`, which
 *  git refuses with its output for a branch not merged (it moved since the panel read it). */
export async function deleteBranch(root: string, name: string, force: boolean, run: Run = git): Promise<GitWriteReply> {
  try {
    const inHead = force || (await run(['merge-base', '--is-ancestor', `refs/heads/${name}`, 'HEAD'], { cwd: root, timeoutMs: 30_000 })).ok
    return await write(root, ['branch', inHead ? '-D' : '-d', name], run)
  } catch (e) {
    return thrown(e)
  }
}

/** A lightweight tag when the message is empty (`--no-sign`: with tag.gpgSign git would make a signed annotated tag and
 *  open an editor for its message); otherwise an annotated one, its message from a file and kept as typed
 *  (`--cleanup=whitespace`: git tag would otherwise drop lines starting with '#'). An annotated tag names its tagger, so a
 *  missing identity answers `identity`. */
export async function createTag(root: string, req: GitTagCreate, run: Run = git): Promise<GitWriteReply> {
  try {
    if (req.message === '') return await write(root, ['tag', '--no-sign', req.name, req.at], run)
    return await withTempFile('tag-message.txt', req.message, (file) => write(root, ['tag', '-a', '--cleanup=whitespace', '-F', file, req.name, req.at], run, { commit: true }))
  } catch (e) {
    return thrown(e)
  }
}

export async function deleteTag(root: string, name: string, run: Run = git): Promise<GitWriteReply> {
  try {
    return await write(root, ['tag', '-d', name], run)
  } catch (e) {
    return thrown(e)
  }
}
