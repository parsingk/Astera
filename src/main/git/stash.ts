// The Git panel's stash (git panel design §8, §10): save with a message, keeping the staged changes or taking untracked
// files when asked; apply or pop; drop; and stash then switch, for a checkout git refused because of local changes.
// stash@{n} shifts whenever a stash is saved or dropped, so apply, pop and drop name the stash by the ref and the hash
// the panel showed and do nothing (moved) when that ref now names another stash. Refs reach here checked as stash@{n}
// (ipc.ts). No editor is ever started. None throws.
import { git } from '../../core/worktrees/git'
import type { GitCheckoutRequest, GitStashSave, GitStashTarget, GitWriteReply } from '../../core/git/panelTypes'
import { NO_EDITOR } from './operations'
import { checkout } from './refWrites'
import { startStopping, thrown, write, type Run } from './writes'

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

/** The ref still names the stash the panel showed. */
async function sameStash(root: string, t: GitStashTarget, run: Run): Promise<boolean> {
  const r = await run(['rev-parse', '-q', '--verify', t.ref], { cwd: root, ...READ })
  return r.ok && r.stdout.trim() === t.hash
}

/** `git stash push`: `nothing` when git saved no stash (only untracked files changed and they were left out). */
export async function stashSave(root: string, req: GitStashSave, run: Run = git): Promise<GitWriteReply> {
  try {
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

/** `git stash apply`, or `pop` when the person asked to drop it after (git drops it only when the apply succeeded).
 *  Stopping on conflicts answers `stashConflicts`: nothing is in progress, and git keeps the stash even for a pop. */
export async function applyStash(root: string, req: GitStashTarget & { drop: boolean }, run: Run = git): Promise<GitWriteReply> {
  try {
    if (!(await sameStash(root, req, run))) return MOVED
    const reply = await startStopping(root, run, () => write(root, ['stash', req.drop ? 'pop' : 'apply', req.ref], run, STASH))
    return !reply.ok && reply.reason === 'conflicts' ? { ...reply, reason: 'stashConflicts' } : reply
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
 *  When the checkout still fails, the stash is popped back with --index so the files and the index are as they were,
 *  and the checkout's refusal is the answer; a failed pop answers both outputs, the stash kept. */
export async function stashSwitch(root: string, req: { checkout: GitCheckoutRequest; message: string }, run: Run = git): Promise<GitWriteReply> {
  try {
    const before = await stashTip(root, run)
    if (before === null) return UNREAD
    const saved = await write(root, ['stash', 'push', '--include-untracked', `--message=${req.message}`], run, STASH)
    if (!saved.ok) return saved
    const after = await stashTip(root, run)
    const made = after !== null && after !== before
    const switched = await checkout(root, req.checkout, run)
    if (switched.ok || !made) return switched
    const back = await write(root, ['stash', 'pop', '--index', 'stash@{0}'], run, STASH)
    if (back.ok) return switched
    return { ok: false, reason: 'failed', output: [switched.output, back.output].filter((s) => s !== '').join('\n') }
  } catch (e) {
    return thrown(e)
  }
}
