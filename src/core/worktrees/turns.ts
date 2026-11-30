// Each repo's turn at changing its worktrees. git writes a new worktree's admin files (commondir first among them) by
// opening each and then writing it, and `worktree add`, `worktree list`, `worktree remove` and `branch -d` all read
// every worktree of the repo, so one run beside another can read a file still empty and stop with "failed to read
// .git/worktrees/<name>/commondir" (CI, Windows, node 24: two creations at once). In one process they take turns here,
// keyed by the repo's common git directory, which a Run's root worktree and the repo itself share. Another process
// (the app beside the Host) is not covered; a listing that meets one reads again (listGitWorktrees).
import path from 'node:path'
import { comparablePath } from '../files/tree'
import { cancelledError } from './cancel'
import { git } from './git'

/** The key of `repo`'s turn: its common git directory, the same from the repo and from every worktree of it. A folder
 *  git does not answer for (a repo gone) keeps its own path. */
export async function turnKeyOf(repo: string): Promise<string> {
  const r = await git(['rev-parse', '--git-common-dir'], { cwd: repo, timeoutMs: 10_000 })
  return r.ok && r.stdout !== '' ? path.resolve(repo, r.stdout) : repo
}

/** The tail of the adds, removals and rollbacks waiting in each repo, by the comparable path of its turn key. */
const turns = new Map<string, Promise<void>>()

/** Resolves when `p` does, or as soon as `signal` aborts, whichever is first. */
function untilCancelled(p: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return p
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const onAbort = (): void => resolve()
    signal.addEventListener('abort', onAbort, { once: true })
    void p.then(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    })
  })
}

/** Waits for the turn `key` (turnKeyOf) names: until every change that asked before has finished. Returns the end of the turn, which the
 *  caller runs once done. A creation cancelled while it waits throws WORKTREE_CANCELLED at once, and whoever asked
 *  after it still waits for those before it. */
export async function takeTurn(turnKey: string, signal?: AbortSignal): Promise<() => void> {
  const key = comparablePath(path.resolve(turnKey))
  const before = turns.get(key) ?? Promise.resolve()
  let end!: () => void
  const mine = new Promise<void>((resolve) => (end = resolve))
  const tail = before.then(() => mine)
  turns.set(key, tail)
  void tail.then(() => {
    if (turns.get(key) === tail) turns.delete(key)
  })
  await untilCancelled(before, signal)
  if (signal?.aborted) {
    end()
    throw cancelledError()
  }
  return end
}

/** `work` in the turn `turnKey` names. Not cancellable: a removal or a rollback waits for its turn however long that
 *  is. */
export async function inTurn<T>(turnKey: string, work: () => Promise<T>): Promise<T> {
  const end = await takeTurn(turnKey)
  try {
    return await work()
  } finally {
    end()
  }
}
