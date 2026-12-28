// The Git panel's stash (git panel design §8, §10): save with a message, keeping the staged changes or taking untracked
// files when asked; apply or pop; drop; and stash then switch, for a checkout git refused because of local changes.
// stash@{n} shifts whenever a stash is saved or dropped, so apply, pop and drop name the stash by the ref and the hash
// the panel showed and do nothing (moved) when that ref now names another stash; a stash is applied by its hash and
// dropped where it stands at that moment. Refs reach here checked as stash@{n} (ipc.ts). A save never runs while a
// merge, cherry-pick, revert or rebase is in progress: its reset would delete that state (MERGE_HEAD and the like)
// without a word. No editor is ever started. None throws.
import { git } from '../../core/worktrees/git'
import type { GitCheckoutRequest, GitStashSave, GitStashTarget, GitWriteReply } from '../../core/git/panelTypes'
import { NO_EDITOR } from './operations'
import { readOperation } from './reads'
import { checkout } from './refWrites'
import { startStopping, thrown, write, type Run } from '../../core/git/writes'

const READ = { timeoutMs: 30_000 }
const MOVED: GitWriteReply = { ok: false, reason: 'moved', output: '' }
const UNREAD: GitWriteReply = { ok: false, reason: 'failed', output: '' }
/** No editor, and pathspec magic left on (see write). No identity check: git stash names itself when git knows no one. */
const STASH = { env: NO_EDITOR, literalPathspecs: false } as const

/** refs/stash's commit: '' when there is no stash, null when git did not answer. git stash push exits 0 having saved
 *  nothing ("No local changes to save", in the person's language), so a save compares this before and after. */
async function stashTip(root: string, run: Run): Promise<string | null> {
  const r = await run(['rev-parse', '-q', '--verify', 'refs/stash'], { cwd: root, ...READ })
  if (r.ok) return r.stdout.trim()
  return r.exitCode === 1 ? '' : null
}

/** Something is in progress, or git could not say: the panel turns stash off then, but a terminal may have started one
 *  it has not seen yet. */
async function operationGoing(root: string, run: Run): Promise<boolean> {
  return (await readOperation(root, run)) !== null
}

/** Drops the stash with this commit where it stands now (a stash saved meanwhile moves it down one); one already gone
 *  leaves nothing to drop. */
async function dropByHash(root: string, hash: string, run: Run): Promise<GitWriteReply> {
  const list = await run(['stash', 'list', '--no-color', '--format=%H'], { cwd: root, ...READ })
  if (!list.ok) return UNREAD
  const at = list.stdout.split('\n').map((l) => l.trim()).indexOf(hash)
  return at < 0 ? { ok: true } : write(root, ['stash', 'drop', `stash@{${at}}`], run, STASH)
}

/** The ref still names the stash the panel showed. */
async function sameStash(root: string, t: GitStashTarget, run: Run): Promise<boolean> {
  const r = await run(['rev-parse', '-q', '--verify', t.ref], { cwd: root, ...READ })
  return r.ok && r.stdout.trim() === t.hash
}

/** `git stash push`: `nothing` when git saved no stash (only untracked files changed and they were left out). */
export async function stashSave(root: string, req: GitStashSave, run: Run = git): Promise<GitWriteReply> {
  try {
    if (await operationGoing(root, run)) return MOVED
    const before = await stashTip(root, run)
    if (before === null) return UNREAD
    const args = [
      'stash',
      'push',
      ...(req.keepIndex ? ['--keep-index'] : []),
      ...(req.untracked ? ['--include-untracked'] : []),
      ...(req.message !== '' ? [`--message=${req.message}`] : []),
    ]
    const reply = await write(root, args, run, STASH)
    if (!reply.ok) return reply
    return (await stashTip(root, run)) === before ? { ok: false, reason: 'nothing', output: '' } : reply
  } catch (e) {
    return thrown(e)
  }
}

/** `git stash apply` of the shown stash's commit, then a drop when the person asked for it (a pop), only when the apply
 *  succeeded. Stopping on conflicts answers `stashConflicts`: nothing is in progress, and the stash is kept. */
export async function applyStash(root: string, req: GitStashTarget & { drop: boolean }, run: Run = git): Promise<GitWriteReply> {
  try {
    if (!(await sameStash(root, req, run))) return MOVED
    const reply = await startStopping(root, run, () => write(root, ['stash', 'apply', req.hash], run, STASH))
    if (!reply.ok) return reply.reason === 'conflicts' ? { ...reply, reason: 'stashConflicts' } : reply
    return req.drop ? await dropByHash(root, req.hash, run) : reply
  } catch (e) {
    return thrown(e)
  }
}

export async function dropStash(root: string, req: GitStashTarget, run: Run = git): Promise<GitWriteReply> {
  try {
    if (!(await sameStash(root, req, run))) return MOVED
    return await write(root, ['stash', 'drop', req.ref], run, STASH)
  } catch (e) {
    return thrown(e)
  }
}

/** Stash 하고 전환: every change, untracked files too (either can block a checkout), into a stash, then the checkout.
 *  When the checkout still fails, the stash it made is applied back by its hash with --index, so the files and the
 *  index are as they were, then dropped; the checkout's refusal is the answer. When that cannot be done (the apply
 *  failed, or git could not say whether a stash was made) the answer is `stashKept`, with both outputs. */
export async function stashSwitch(root: string, req: { checkout: GitCheckoutRequest; message: string }, run: Run = git): Promise<GitWriteReply> {
  try {
    if (await operationGoing(root, run)) return MOVED
    const before = await stashTip(root, run)
    if (before === null) return UNREAD
    const saved = await write(root, ['stash', 'push', '--include-untracked', `--message=${req.message}`], run, STASH)
    if (!saved.ok) return saved
    const after = await stashTip(root, run)
    const switched = await checkout(root, req.checkout, run)
    if (switched.ok || after === before) return switched
    const kept = (more: string): GitWriteReply => ({
      ok: false,
      reason: 'stashKept',
      output: [switched.output, more].filter((s) => s !== '').join('\n'),
    })
    if (after === null || after === '') return kept('')
    const back = await write(root, ['stash', 'apply', '--index', after], run, STASH)
    if (!back.ok) return kept(back.output)
    const dropped = await dropByHash(root, after, run)
    return dropped.ok ? switched : kept(dropped.output)
  } catch (e) {
    return thrown(e)
  }
}
