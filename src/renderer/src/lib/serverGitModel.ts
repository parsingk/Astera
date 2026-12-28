// The server Git view's rules (server terminal and Git writes design, Part 2), read from git-status: which network
// buttons are off and why, why the commit is off, the band an operation stopped part way shows, and what kind of failure
// a write answered. Pure, so the view only draws.
import type { ServerGitStatus } from '../../../core/remote/serverGit'

/** git's words for a remote that asked for credentials the server does not have (prompts are off on the Host). */
const CREDENTIAL = /could not read Username|Authentication failed|Permission denied \(publickey\)|terminal prompts disabled/i

/** git's (the system's) words for a disk with no room, or a quota that is used up. */
const DISK_FULL = /No space left on device|Disk quota exceeded/i

/** A failed write: a full disk on the remote (remote short resources design §5.6), no credentials there, no Git
 *  identity there, or anything else (git's own words shown). The full disk first: with no room, anything else git
 *  says after it is a consequence. */
export function writeFailureKind(r: { reason: string; output: string }): 'disk-full' | 'credential' | 'identity' | 'other' {
  if (DISK_FULL.test(r.output)) return 'disk-full'
  if (CREDENTIAL.test(r.output)) return 'credential'
  if (r.reason === 'identity') return 'identity'
  return 'other'
}

type PullOff = 'subfolder' | 'detached' | 'noUpstream'
type PushOff = 'detached' | 'noUpstream'

/** Pull and Push, each off with its reason or on (null), and the counts their labels carry. Pull is off in a project
 *  below its repository's top before anything else (it changes files outside the folder); Push with no upstream still
 *  goes when there is exactly one remote, which then becomes the upstream. */
export function networkButtons(s: ServerGitStatus): { pull: PullOff | null; push: PushOff | null; behind: number | null; ahead: number | null } {
  const pull: PullOff | null = s.subfolder ? 'subfolder' : s.branch === null ? 'detached' : s.upstream === null ? 'noUpstream' : null
  const push: PushOff | null = s.branch === null ? 'detached' : s.upstream === null && s.remotes.length !== 1 ? 'noUpstream' : null
  return { pull, push, behind: s.behind, ahead: s.ahead }
}

const conflictsIn = (s: ServerGitStatus): number => s.entries.filter((e) => e.index === 'conflicted' || e.worktree === 'conflicted').length

/** Why the commit is off, or null. A commit takes the whole index, so files staged outside the folder turn it off first. */
export function commitBlock(s: ServerGitStatus): null | 'conflicts' | 'outside' | 'rebase' | 'cherryPick' | 'revert' {
  if (s.outsideStaged > 0) return 'outside'
  const k = s.operation?.kind
  if (k === 'rebase' || k === 'cherryPick' || k === 'revert') return k
  if (conflictsIn(s) > 0 || s.outsideConflicts > 0) return 'conflicts'
  return null
}

/** The band over the list while an operation is stopped part way: a merge with its conflicts (in and outside the
 *  folder), a merge a commit concludes, or the other three, which the server terminal continues. */
export function operationBand(
  s: ServerGitStatus
): null | { kind: 'merge'; conflicts: number } | { kind: 'mergeReady' } | { kind: 'rebase' | 'cherryPick' | 'revert' } {
  const op = s.operation
  if (op === null) return null
  if (op.kind !== 'merge') return { kind: op.kind }
  const conflicts = conflictsIn(s) + s.outsideConflicts
  return conflicts > 0 ? { kind: 'merge', conflicts } : { kind: 'mergeReady' }
}

/** A fetch of every remote says which it could not fetch ("error: Could not fetch web"; newer git writes it lower case). */
const COULD_NOT_FETCH = /^error: could not fetch (\S+)/gim

/** The remote a credential failure names: the upstream's for pull and push (the only remote when there is none); for
 *  fetch, which reaches them all, the ones its output says it could not fetch, else every remote. */
export function credentialRemote(s: ServerGitStatus, action: 'fetch' | 'pull' | 'push', output = ''): string {
  if (action === 'fetch') {
    const named = [...output.matchAll(COULD_NOT_FETCH)].map((m) => m[1]).filter((r) => s.remotes.includes(r))
    return (named.length > 0 ? named : s.remotes).join(', ')
  }
  if (s.upstream !== null) {
    // The longest name that starts it: a remote may hold a slash of its own
    const named = [...s.remotes].sort((a, b) => b.length - a.length).find((r) => s.upstream!.startsWith(`${r}/`))
    if (named !== undefined) return named
  }
  return s.remotes[0] ?? ''
}
