// Each repo's turn at changing its worktrees. git writes a new worktree's admin files (commondir first among them) by
// opening each and then writing it, and `worktree add`, `worktree remove` and `branch -d` all read every worktree of
// the repo, so one run beside another can read a file still empty and stop with "failed to read
// .git/worktrees/<name>/commondir" (CI, Windows, node 24: two creations at once). In one process they take turns here;
// another process that changes the same repo's worktrees at the same moment is not covered.
import path from 'node:path'
import { comparablePath } from '../files/tree'
import { cancelledError } from './cancel'

/** The tail of the adds, removals and rollbacks waiting in each repo, by the repo's comparable path. */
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

/** Waits for `repo`'s turn: until every change that asked before has finished. Returns the end of the turn, which the
 *  caller runs once done. A creation cancelled while it waits throws WORKTREE_CANCELLED at once, and whoever asked
 *  after it still waits for those before it. */
export async function takeTurn(repo: string, signal?: AbortSignal): Promise<() => void> {
  const key = comparablePath(path.resolve(repo))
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

/** `work` in `repo`'s turn. Not cancellable: a removal or a rollback waits for its turn however long that is. */
export async function inTurn<T>(repo: string, work: () => Promise<T>): Promise<T> {
  const end = await takeTurn(repo)
  try {
    return await work()
  } finally {
    end()
  }
}
