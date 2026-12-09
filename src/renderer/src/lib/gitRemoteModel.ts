// What Pull and Push start from in the Git panel (git panel design §8): the remote a branch tracks, the branch it pulls,
// the branch a push lands on. Pure: the dialogs and the commit box read them, main checks what they send.
import type { GitBranchRow, GitPullRequest, GitPushRequest, GitSidebarRefs, GitStatusSummary } from '../../../core/git/panelTypes'

/** The configured remote a short upstream ("origin/main") is on: the longest remote name it starts with, then '/'. */
export function upstreamRemote(upstream: string | null, remotes: readonly string[]): string | null {
  if (upstream === null) return null
  let best: string | null = null
  for (const r of remotes) if (upstream.startsWith(`${r}/`) && (best === null || r.length > best.length)) best = r
  return best
}

/** The current branch's upstream remote, else 'origin', else the first; null with no remote. */
export function defaultRemote(status: GitStatusSummary, remotes: readonly string[]): string | null {
  return upstreamRemote(status.upstream, remotes) ?? (remotes.includes('origin') ? 'origin' : (remotes[0] ?? null))
}

const remoteNames = (refs: GitSidebarRefs): string[] => refs.remotes.map((r) => r.name)

/** null on a detached HEAD or with no remote. branch: the upstream's branch when on that remote, else the current
 *  branch's name when that remote has it, else ''. */
export function pullDefaults(status: GitStatusSummary, refs: GitSidebarRefs, rebase: boolean): GitPullRequest | null {
  if (status.branch === null) return null
  const names = remoteNames(refs)
  const remote = defaultRemote(status, names)
  if (remote === null) return null
  if (status.upstream !== null && upstreamRemote(status.upstream, names) === remote) return { remote, branch: status.upstream.slice(remote.length + 1), rebase }
  const has = refs.remotes.find((r) => r.name === remote)?.branches.some((b) => b.name === status.branch) ?? false
  return { remote, branch: has ? status.branch : '', rebase }
}

/** The branch a push of `row` to `remote` lands on: its upstream's branch when the upstream is on that remote, else its
 *  own name. */
export function pushDest(row: GitBranchRow, remote: string, remotes: readonly string[]): string {
  return row.upstream !== null && upstreamRemote(row.upstream, remotes) === remote ? row.upstream.slice(remote.length + 1) : row.name
}

/** The current branch to defaultRemote; null on a detached HEAD or with no remote. */
export function pushAfterCommit(status: GitStatusSummary, refs: GitSidebarRefs): GitPushRequest | null {
  if (status.branch === null) return null
  const remote = defaultRemote(status, remoteNames(refs))
  return remote === null ? null : { remote, branches: [status.branch], tags: [], force: false }
}
