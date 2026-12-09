// Which merge, rebase, cherry-pick or revert is in progress (git panel design §9), from the files git leaves in the git
// dir while one is stopped. main reads them (reads.ts readOperation); this folds them. Node-free.
import type { GitOperation } from './panelTypes'

/** What main found: whether each *_HEAD file is there, and for a rebase its folder's head-name and step files as read
 *  (null when missing). A rebase is a `rebase-merge` folder, or a `rebase-apply` folder that says `rebasing` (not `git am`). */
export interface GitOperationFiles {
  mergeHead: boolean
  cherryPickHead: boolean
  revertHead: boolean
  rebase: { headName: string | null; step: string | null; total: string | null } | null
}

const HEADS = 'refs/heads/'

const whole = (s: string | null): number | null => {
  const t = s?.trim() ?? ''
  return /^\d+$/.test(t) ? Number(t) : null
}

/** A rebase first: a rebase stopped on a merge or a pick may leave the other files too. */
export function operationFrom(f: GitOperationFiles): GitOperation | null {
  if (f.rebase) {
    const head = f.rebase.headName?.trim() ?? ''
    return { kind: 'rebase', branch: head.startsWith(HEADS) ? head.slice(HEADS.length) : null, step: whole(f.rebase.step), total: whole(f.rebase.total) }
  }
  if (f.mergeHead) return { kind: 'merge' }
  if (f.cherryPickHead) return { kind: 'cherryPick' }
  if (f.revertHead) return { kind: 'revert' }
  return null
}
