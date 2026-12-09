// What the Git panel's merge, rebase and conflict controls mean in git's terms (git panel design §9). Pure.
import type { GitCommitRow, GitOperation, GitRefTarget } from '../../../core/git/panelTypes'

/** git's side for the person's pick: swapped during a rebase, where git's "ours" is the branch being rebased onto and
 *  "theirs" the person's own commit being replayed. */
export function gitSide(op: GitOperation | null, pick: 'mine' | 'other'): 'ours' | 'theirs' {
  const mine = op?.kind === 'rebase' ? 'theirs' : 'ours'
  return pick === 'mine' ? mine : mine === 'ours' ? 'theirs' : 'ours'
}

/** What the toolbar's 병합 merges for a selected row: a local branch on it that is not the current one, else a branch of
 *  a configured remote on it (the longest remote name that fits, as a remote's name may hold a slash), else the hash. */
export function mergeTargetOf(row: GitCommitRow, current: string | null, remotes: readonly string[]): GitRefTarget {
  const local = row.refs.find((c) => c.kind === 'branch' && c.current !== true && c.name !== current)
  if (local) return { branch: local.name }
  const byLength = [...remotes].sort((a, b) => b.length - a.length)
  for (const chip of row.refs) {
    if (chip.kind !== 'remote') continue
    const remote = byLength.find((r) => chip.name.startsWith(`${r}/`) && chip.name.length > r.length + 1)
    if (remote) return { remote, branch: chip.name.slice(remote.length + 1) }
  }
  return { commit: row.hash }
}

/** How a question names a target: the branch, remote/branch, or the hash cut to 8. */
export function targetLabel(t: GitRefTarget): string {
  if ('commit' in t) return t.commit.slice(0, 8)
  return 'remote' in t ? `${t.remote}/${t.branch}` : t.branch
}

/** A work tree path (git's, with forward slashes) as the editor opens it: joined with the root's own separator. */
export function absPath(root: string, rel: string): string {
  const sep = root.includes('\\') ? '\\' : '/'
  return `${root.replace(/[\\/]+$/, '')}${sep}${rel.split('/').join(sep)}`
}
