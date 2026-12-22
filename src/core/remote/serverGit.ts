// Server Git writes (server terminal and Git writes design, Part 2): the git-* commands a paired computer sends a Host
// for one of its projects. Shared by the Host (host/serverGit.ts, the commands, the controller gate) and the app.
import type { GitAmendInfo, GitDiffReply, GitOperation, GitStatusSummary, GitWriteReply } from '../git/panelTypes'

/** What a Host that serves the `git-*` commands names in its hello. */
export const SERVER_GIT_CAPABILITY = 'remote.git-write'

/** Reads: any pairing that may read the project's files. */
export const SERVER_GIT_READS = ['git-status', 'git-diff', 'git-amend-info'] as const
/** Writes: a person on a full-control pairing only. */
export const SERVER_GIT_WRITES = ['git-stage', 'git-unstage', 'git-discard', 'git-commit', 'git-fetch', 'git-pull', 'git-push'] as const
export type ServerGitCommand = (typeof SERVER_GIT_READS)[number] | (typeof SERVER_GIT_WRITES)[number]

/** A project's status: its folder's entries, paths relative to the folder, and what the view needs besides. `subfolder`:
 *  the folder lies below its repository's top; then `outsideStaged` and `outsideConflicts` count the staged and the
 *  conflicted files outside it (0 at the top). */
export type ServerGitStatus = GitStatusSummary & {
  operation: GitOperation | null
  remotes: string[]
  subfolder: boolean
  outsideStaged: number
  outsideConflicts: number
}

/** The folder is not in a repository, or git could not answer: as `files-changes` says it. */
export type NoGit = { git: null; reason: 'not-a-repository' | 'git-failed' }

/** A write the Host does not start, and why. */
export type ServerGitRefusal =
  /** `path` is the file past the one-file limit, or `''` when the files together pass what the store keeps. */
  | { refused: 'too-large'; path: string }
  | { refused: 'staged-outside' | 'operation' | 'pull-subfolder' | 'no-upstream' | 'detached' | 'discard-outside' }

/** The Host's server Git, by project folder. Every path in and out is relative to the folder, written with `/`. */
export interface ServerGitPort {
  status(root: string): Promise<{ status: ServerGitStatus } | NoGit>
  /** `credentials: false` (an agent): a rename's old path that is a credential file is left out of the diff. */
  diff(root: string, rel: string, side: 'staged' | 'working', o?: { credentials: boolean }): Promise<GitDiffReply | NoGit>
  amendInfo(root: string): Promise<{ info: GitAmendInfo | null } | NoGit>
  stage(root: string, paths: string[] | 'all'): Promise<GitWriteReply | NoGit>
  unstage(root: string, paths: string[] | 'all'): Promise<GitWriteReply | NoGit>
  discard(root: string, paths: string[]): Promise<GitWriteReply | NoGit | ServerGitRefusal>
  commit(root: string, req: { message: string; amend: boolean }): Promise<GitWriteReply | NoGit | ServerGitRefusal>
  fetch(root: string): Promise<GitWriteReply | NoGit>
  pull(root: string): Promise<GitWriteReply | NoGit | ServerGitRefusal>
  push(root: string): Promise<GitWriteReply | NoGit | ServerGitRefusal>
}
