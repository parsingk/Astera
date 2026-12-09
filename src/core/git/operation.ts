// Which merge, rebase, cherry-pick or revert is in progress (git panel design §9), from the files git leaves in the git
// dir while one is stopped. main reads them (reads.ts readOperation); this folds them. Node-free.
import type { GitOperation, GitOperationStop } from './panelTypes'

/** What main found: whether each *_HEAD file is there, and for a rebase its folder's head-name and step files as read
 *  (null when missing). A rebase is a `rebase-merge` folder, or a `rebase-apply` folder that says `rebasing` (not `git am`). */
export interface GitOperationFiles {
  mergeHead: boolean
  cherryPickHead: boolean
  revertHead: boolean
  /** done and todo: rebase-merge's done and git-rebase-todo lists, when read. */
  rebase: { headName: string | null; step: string | null; total: string | null; done?: string | null; todo?: string | null } | null
  /** CHERRY_PICK_HEAD's or REVERT_HEAD's text, as read. */
  head?: string | null
  /** The index matches HEAD: nothing is left to commit. */
  empty?: boolean
}

const HEADS = 'refs/heads/'
const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/

const whole = (s: string | null): number | null => {
  const t = s?.trim() ?? ''
  return /^\d+$/.test(t) ? Number(t) : null
}

/** The todo commands that apply a commit; exec, update-ref, label, reset and break lines apply none. */
const COMMIT_COMMANDS = new Set(['pick', 'p', 'reword', 'r', 'edit', 'e', 'squash', 's', 'fixup', 'f', 'drop', 'd', 'merge', 'm'])
const commitLines = (list: string): number => list.split('\n').filter((l) => COMMIT_COMMANDS.has(l.trim().split(' ')[0])).length

/** A rebase first: a rebase stopped on a merge or a pick may leave the other files too. Its step counts the commits
 *  done and to do when both lists are read (git's own numbers count the panel's exec lines too), else git's numbers. */
export function operationFrom(f: GitOperationFiles): GitOperation | null {
  if (f.rebase) {
    const head = f.rebase.headName?.trim() ?? ''
    const branch = head.startsWith(HEADS) ? head.slice(HEADS.length) : null
    const { done, todo } = f.rebase
    if (typeof done === 'string' && typeof todo === 'string') {
      const step = commitLines(done)
      return { kind: 'rebase', branch, step, total: step + commitLines(todo) }
    }
    return { kind: 'rebase', branch, step: whole(f.rebase.step), total: whole(f.rebase.total) }
  }
  if (f.mergeHead) return { kind: 'merge' }
  const picked = { commit: HASH.test(f.head?.trim() ?? '') ? (f.head ?? '').trim() : null, empty: f.empty === true }
  if (f.cherryPickHead) return { kind: 'cherryPick', ...picked }
  if (f.revertHead) return { kind: 'revert', ...picked }
  return null
}

/** git's side for the person's pick: swapped during a rebase, where git's "ours" is the branch being rebased onto and
 *  "theirs" the person's own commit being replayed. With nothing in progress (a stash that stopped on conflicts) the
 *  person's side is ours. */
export function gitSide(op: GitOperation | null, pick: 'mine' | 'other'): 'ours' | 'theirs' {
  const mine = op?.kind === 'rebase' ? 'theirs' : 'ours'
  return pick === 'mine' ? mine : mine === 'ours' ? 'theirs' : 'ours'
}

/** Where a shown rebase, cherry-pick or revert stands, for a skip; null for a merge or nothing. */
export function stopOf(op: GitOperation | null): GitOperationStop | null {
  if (op === null || op.kind === 'merge') return null
  return op.kind === 'rebase' ? { kind: 'rebase', step: op.step, commit: null } : { kind: op.kind, step: null, commit: op.commit }
}

/** Whether the repository still stands where the panel showed it: the same operation, at the same rebase step or on the
 *  same picked commit. */
export function sameStop(op: GitOperation | null, shown: GitOperationStop): boolean {
  if (op === null || op.kind !== shown.kind) return false
  if (op.kind === 'rebase') return op.step === shown.step
  return op.commit === shown.commit
}
