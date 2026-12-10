// What the Git panel reads and shows (design: docs/superpowers/specs/2026-12-08-git-panel-design.md).
// Node-free: the renderer imports it.
import type { ChangedFile } from './changedFile'

/** One column of a status entry: what the index holds against HEAD, or the work tree against the index. */
export type GitFileState = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked' | 'conflicted'

export interface GitStatusEntry {
  /** Relative to the work tree top, forward slashes, as git printed it. */
  path: string
  /** A rename's or copy's source. */
  oldPath?: string
  /** null: the index has nothing for this file. */
  index: GitFileState | null
  /** null: the work tree matches the index. */
  worktree: GitFileState | null
}

export interface GitStatusSummary {
  /** null: detached HEAD. */
  branch: string | null
  /** null: no commit yet. */
  head: string | null
  upstream: string | null
  /** null: no upstream. */
  ahead: number | null
  behind: number | null
  /** At most CHANGES_MAX_FILES; `total` says how many there were. */
  entries: GitStatusEntry[]
  total: number
}

export interface GitRefChip {
  kind: 'branch' | 'remote' | 'tag' | 'head'
  name: string
  /** The branch HEAD points at. */
  current?: true
}

export interface GitCommitRow {
  hash: string
  /** Empty for a root commit. */
  parents: string[]
  author: string
  email: string
  /** Author time, seconds since the epoch. */
  time: number
  subject: string
  refs: GitRefChip[]
}

export interface GitLogPage {
  rows: GitCommitRow[]
  /** Another page follows. */
  more: boolean
}

export interface GitBranchRow {
  name: string
  current: boolean
  upstream: string | null
  /** null: no upstream, or it is gone. */
  ahead: number | null
  behind: number | null
  tip: string
  /** In HEAD's history (`for-each-ref --merged HEAD`); false for every branch on an unborn HEAD. */
  merged: boolean
}

/** A configured remote and its fetched branches. */
export interface GitRemoteGroup {
  name: string
  branches: { name: string; tip: string }[]
}

export interface GitSidebarRefs {
  branches: GitBranchRow[]
  /** url: the remote's first `remote.<name>.url`, null when it has none. */
  remotes: (GitRemoteGroup & { url: string | null })[]
  tags: { name: string; tip: string }[]
  stashes: GitStash[]
}

/** A stash in `git stash list`: its reflog name (stash@{n}, which shifts when another stash is saved), the stash
 *  commit and its subject. */
export interface GitStash {
  ref: string
  hash: string
  message: string
}

/** A stash's changes (design §10): the tracked ones against the commit it was made on (its first parent, base), and
 *  the untracked files it took apart (its third parent, a root commit), or null when it took none. */
export interface GitStashDetail {
  hash: string
  base: string
  message: string
  author: string
  email: string
  time: number
  files: ChangedFile[]
  total: number
  untracked: { commit: string; files: ChangedFile[]; total: number } | null
}

/** Stash (design §10): message '' lets git write its own. */
export interface GitStashSave {
  message: string
  keepIndex: boolean
  untracked: boolean
}

/** A stash as the panel showed it: main refuses (moved) when the ref now names another stash. */
export interface GitStashTarget {
  ref: string
  hash: string
}

export interface GitCommitDetail {
  hash: string
  parents: string[]
  author: string
  email: string
  time: number
  /** The whole message, without its trailing newline. */
  message: string
  /** Against the first parent, or the empty tree for a root commit. */
  files: ChangedFile[]
  total: number
}

/** Which two sides a diff compares: a commit against its first parent, the index against HEAD, or the work tree
 *  against the index. */
/** A commit against its first parent, or against `base` when given (two commits compared, design §10). */
export type GitDiffSide = { commit: string; base?: string } | 'working' | 'staged'

export interface GitDiffTarget {
  /** The work tree top. */
  root: string
  side: GitDiffSide
  path: string
  oldPath?: string
}

export interface GitDiffReply {
  diff: string
  truncated: boolean
  binary: boolean
  /** An untracked folder git lists whole: a repository inside the work tree, whose files are that repository's. */
  folder?: true
}

export interface GitWorkTree {
  path: string
  /** null: detached. */
  branch: string | null
  /** The repository's main work tree (the first `git worktree list` row). */
  main: boolean
}

export interface OpenedRepo {
  root: string
  /** Its folder is gone. */
  missing: boolean
  /** Its folder did not answer in time (a sleeping network share): no git runs there until it does. */
  unreachable: boolean
}

/** Commits read per page of the history. */
export const GIT_LOG_PAGE = 500
/** The most commits one history read returns: a refresh after a ref move reads back what was shown in reads this big,
 *  not a page at a time (about 1 MB of output; git's buffer is 64 MB). */
export const GIT_LOG_MAX_COUNT = 5000

/** What the panel writes (design §7, §8, §9). One write at a time per repository, queued in main (§11.4). */
export type GitWriteKind =
  | 'stage'
  | 'unstage'
  | 'discard'
  | 'commit'
  | 'fetch'
  | 'pull'
  | 'push'
  | 'checkout'
  | 'branch'
  | 'tag'
  | 'merge'
  | 'rebase'
  | 'cherryPick'
  | 'revert'
  | 'reset'
  | 'resolve'
  | 'continue'
  | 'abort'
  | 'skip'
  | 'stash'
  | 'stashApply'
  | 'stashDrop'
  | 'remote'
  | 'submodule'
  | 'flow'
/** locked: another git holds index.lock (the panel never deletes it); identity: git does not know who commits; stale:
 *  the file changed after the person picked lines; split: the picked lines cannot be cut apart; unreachable: the
 *  repository's folder does not answer; rejected: the remote refused a push (it has commits this one lacks, or a lease
 *  went stale); exists: a local branch of that name tracks something else; cancelled: the person stopped a fetch (the
 *  panel shows nothing); conflicts: the write stopped with conflicted files and the operation is in progress; moved: the
 *  repository is not in the state the panel showed, so nothing was done; markers: the file still holds conflict
 *  markers (send again with force to mark it anyway); edited: the conflicted file was changed by hand, so taking a side
 *  would throw that away (send again with force to take it anyway); empty: a cherry-pick or revert stopped with nothing
 *  left to commit (the change is already there), which only a skip or an abort ends; nothing: git saved no stash, as
 *  nothing it would take had changed; stashConflicts: a stash apply stopped with conflicted files and no operation in
 *  progress, the stash kept; stashKept: Stash 하고 전환 saved the changes in a stash, the switch failed, and they could
 *  not be put back (they wait in the stash list); dirty: tracked files have uncommitted changes, which a git-flow finish
 *  would carry from branch to branch, so nothing was done; failed: anything else, with git's output. */
export type GitWriteFailure =
  | 'locked'
  | 'identity'
  | 'stale'
  | 'split'
  | 'unreachable'
  | 'rejected'
  | 'exists'
  | 'cancelled'
  | 'conflicts'
  | 'moved'
  | 'markers'
  | 'edited'
  | 'empty'
  | 'nothing'
  | 'stashConflicts'
  | 'stashKept'
  | 'dirty'
  | 'failed'
export type GitWriteReply = { ok: true } | { ok: false; reason: GitWriteFailure; output: string }

/** Picked rows of the diff the person saw (`shown`, as the diff tab got it), by the diff's line index. main reads the
 *  diff again, refuses when it differs, and builds the patch itself. */
export interface GitLinesRequest {
  path: string
  side: 'working' | 'staged'
  shown: string
  rows: number[]
  action: 'stage' | 'unstage' | 'discard'
}

/** For 마지막 커밋 수정: the last commit's message, and whether HEAD is already on its upstream. */
export interface GitAmendInfo {
  message: string
  upstream: string | null
  pushed: boolean
}

/** Sent as 'gitPanel:write': a write started (kind) or the repository's queue went idle (null). */
export interface GitWriteEvent {
  root: string
  kind: GitWriteKind | null
}

/** Pull (design §8): a remote's branch into the current one, merged or rebased. */
export interface GitPullRequest {
  remote: string
  branch: string
  rebase: boolean
}

/** Push (design §8): local branches by name, all tags or some, forced only with a lease. */
export interface GitPushRequest {
  remote: string
  branches: string[]
  tags: 'all' | string[]
  force: boolean
}

/** A local branch, or a remote branch to check out as a local branch tracking it. */
export type GitCheckoutRequest = { branch: string } | { remote: string; branch: string }

/** start: 'HEAD' or a commit hash. */
export interface GitBranchCreate {
  name: string
  start: string
  switch: boolean
}

/** message '' makes a lightweight tag, any other an annotated one. */
export interface GitTagCreate {
  name: string
  at: string
  message: string
}

/** A remote to add (design §10): a name git takes and the URL as the person typed it. */
export interface GitRemoteAdd {
  name: string
  url: string
}

/** A submodule as the index records it (design §10, board G5e 2): its path as git lists it, the commit recorded (ours,
 *  for a conflict), and its state. uninitialized: its folder holds no checkout (.git). changed: checked out at another
 *  commit than the one recorded. conflict: the index holds it in more than one stage. */
export interface GitSubmodule {
  path: string
  commit: string
  state: 'ok' | 'uninitialized' | 'changed' | 'conflict'
}

/** Git-flow (design §10, board G5e 3): the three kinds of branch the panel starts and finishes. */
export type GitFlowKind = 'feature' | 'release' | 'hotfix'

/** The git-flow settings as git config holds them: the production and development branches, each kind's prefix, and
 *  the version tag prefix ('' for none). */
export interface GitFlowConfig {
  production: string
  develop: string
  feature: string
  release: string
  hotfix: string
  versionTag: string
}

/** A flow branch to start: `name` goes after the kind's prefix. */
export interface GitFlowStart {
  kind: GitFlowKind
  name: string
}

/** A flow branch to finish. tag: '' for none (a feature has none). deleteBranch: 마친 뒤 브랜치 지우기. */
export interface GitFlowFinish {
  kind: GitFlowKind
  name: string
  tag: string
  deleteBranch: boolean
}

/** config: null when git-flow is not set up. pending: a finish that stopped part way (on conflicts), to resume.
 *  found: whichever settings git holds, all of them or some, so a setup starts from them. */
export interface GitFlowState {
  config: GitFlowConfig | null
  pending: GitFlowFinish | null
  found: Partial<GitFlowConfig>
}

/** A branch or tag on a remote, to delete there. */
export interface GitRemoteRef {
  remote: string
  kind: 'branch' | 'tag'
  name: string
}

/** A merge, rebase, cherry-pick or revert stopped part way (design §9): from MERGE_HEAD, CHERRY_PICK_HEAD, REVERT_HEAD
 *  and the rebase folders. A rebase names the branch it rewrites (null for a detached HEAD) and its step of total. A
 *  cherry-pick or revert names the commit it applies (null when unreadable) and whether nothing is left to commit
 *  (`empty`: the index matches HEAD, so git cannot continue; only a skip or an abort ends it). */
export type GitOperationKind = 'merge' | 'rebase' | 'cherryPick' | 'revert'
export type GitOperation =
  | { kind: 'merge' }
  | { kind: 'cherryPick' | 'revert'; commit: string | null; empty: boolean }
  | { kind: 'rebase'; branch: string | null; step: number | null; total: number | null }

/** Where a stopped rebase, cherry-pick or revert stands, as the panel showed it: a skip sent with it is refused when the
 *  repository has moved on (a rebase at another step, a pick of another commit). */
export type GitOperationStop = { kind: Exclude<GitOperationKind, 'merge'>; step: number | null; commit: string | null }

/** What a hard reset to a commit loses besides the uncommitted changes the status lists: how many commits leave the
 *  branch, and the untracked or ignored files the commit holds a file of the same name for, which it writes over. */
export type GitResetLoss = { commits: number; untracked: string[] }

/** A branch, a remote branch on a configured remote, or a commit: what a merge or rebase takes. */
export type GitRefTarget = { branch: string } | { remote: string; branch: string } | { commit: string }

export type GitResetMode = 'soft' | 'mixed' | 'hard'

/** Search, file history and compare (design §10): at most this many commits come back. */
export const GIT_SEARCH_MAX = 500

/** Commits whose message or author holds the text, or whose hash starts with it; with content, also those that added
 *  or removed it. Text is matched as typed, case ignored. */
export interface GitSearchRequest {
  text: string
  content: boolean
  scope: 'all' | 'current'
}

/** capped: more matched than GIT_SEARCH_MAX. Newest author time first. */
export interface GitSearchReply {
  rows: GitCommitRow[]
  capped: boolean
  /** The content search ran out of time or was stopped by a newer one: the rows hold the rest. */
  contentFailed?: true
}

/** One file's commits, following renames: the path it had in each (and the old one where it was renamed). */
export interface GitFileHistory {
  rows: GitCommitRow[]
  paths: Record<string, { path: string; oldPath?: string }>
  capped: boolean
}

/** What changed from one commit to another: from is the older one as the graph shows them. */
export interface GitCompare {
  from: string
  to: string
  files: ChangedFile[]
  total: number
}

/** A file's blame, opened from the Git panel (design §10): at a commit, or the work tree with what is not committed. */
export interface GitBlameTarget {
  root: string
  rev: string | 'working'
  path: string
}
/** A commit a blame names, read the first time it shows. */
export interface GitBlameCommit {
  author: string
  /** Author time, seconds. */
  time: number
  summary: string
}
/** One line of the file and the commit that last changed it; null when it is not committed yet. */
export interface GitBlameLine {
  hash: string | null
  text: string
}
/** Larger files are not blamed: the tab says so. */
export const GIT_BLAME_MAX_BYTES = 1024 * 1024
/** ignoreRevs: git refused because a blame.ignoreRevsFile setting names a file that is missing (file: as set). */
export type GitBlame =
  | { kind: 'lines'; lines: GitBlameLine[]; commits: Record<string, GitBlameCommit> }
  | { kind: 'tooBig' }
  | { kind: 'binary' }
  | { kind: 'ignoreRevs'; file: string }

// Interactive rebase (design §10, board G5d): the commits above a base on the current branch, oldest first, and what
// the person makes of each
/** More commits than this are not offered for an interactive rebase: the dialog says so. */
export const GIT_REBASE_MAX = 200
/** The longest reworded message main takes. */
export const GIT_REWORD_MAX_BYTES = 64 * 1024
export type GitRebaseAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop'
/** One commit of the todo; message only for reword, the whole new message. */
export interface GitRebaseStep {
  hash: string
  action: GitRebaseAction
  message?: string
}
/** A commit above the base: pushed when a remote already has it (the upstream, or any remote branch with none). */
export interface GitRebaseCommit {
  hash: string
  author: string
  time: number
  message: string
  pushed: boolean
}
/** What the dialog shows: the commits, or why there is nothing it can rebase. */
export type GitRebasePlan =
  | { kind: 'ready'; branch: string; head: string; base: string; upstream: string | null; commits: GitRebaseCommit[] }
  | { kind: 'merges' }
  | { kind: 'tooMany'; count: number }
  | { kind: 'notAncestor' }
  | { kind: 'detached' }
  | { kind: 'empty' }
/** The steps in the order the person left them, with the branch, HEAD and base the dialog read: main refuses when
 *  any of them moved. */
export interface GitRebaseRequest {
  base: string
  head: string
  branch: string
  steps: GitRebaseStep[]
}
