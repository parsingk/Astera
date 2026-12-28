/** IPC for the Git panel (design §2). Every handler checks its work tree by one rule: the path guard allows it, it is
 *  an opened repository, or main itself resolved it from one of those (a project's top level, a work tree in their
 *  `git worktree list`). That widens what this panel runs git on, and nothing else: every other handler keeps the path
 *  guard as it is. Only main's folder dialog adds an opened repository; no channel takes a path to add. */
import path from 'node:path'
import { comparablePath, isPathWithin, isSamePath } from '../../core/files/tree'
import {
  GIT_LOG_MAX_COUNT,
  GIT_REBASE_MAX,
  GIT_REWORD_MAX_BYTES,
  type GitBranchCreate,
  type GitCheckoutRequest,
  type GitDiffSide,
  type GitDiffTarget,
  type GitLinesRequest,
  type GitOperationKind,
  type GitOperationStop,
  type GitPullRequest,
  type GitPushRequest,
  type GitRebaseAction,
  type GitRebaseRequest,
  type GitRebaseStep,
  type GitRefTarget,
  type GitRemoteAdd,
  type GitSubmodule,
  type GitFlowConfig,
  type GitFlowFinish,
  type GitFlowKind,
  type GitFlowStart,
  type GitRemoteRef,
  type GitResetMode,
  type GitSearchRequest,
  type GitStashSave,
  type GitStashTarget,
  type GitTagCreate,
  type GitWriteEvent,
  type OpenedRepo,
} from '../../core/git/panelTypes'
import { badRefName, badRemoteUrl, GIT_REMOTE_URL_MAX } from '../../core/git/refName'
import type { OpenedReposStore } from './openedRepos'
import type * as Reads from './reads'
import type * as Writes from '../../core/git/writes'
import type * as Remotes from '../../core/git/remotes'
import type * as RefWrites from './refWrites'
import type * as Operations from './operations'
import type * as Stash from './stash'
import type * as History from './history'
import type * as Rebase from './interactiveRebase'
import type * as Submodules from './submodules'
import type * as Flow from './gitflow'
import { createWriteQueue } from '../../core/git/writeQueue'
import { createWatchSlot } from '../watchSlot'

export interface GitPanelIpcDeps {
  assertAllowedPath(p: string): Promise<string>
  opened: Pick<OpenedReposStore, 'list' | 'has' | 'add' | 'touch' | 'remove'>
  /** main's folder dialog; null when the person cancels. */
  pickFolder(): Promise<string | null>
  watcher: { watch(root: string): Promise<void>; unwatch(): Promise<void> }
  reads: Pick<typeof Reads, 'repoTop' | 'readStatus' | 'readLogPage' | 'readRefs' | 'readCommitDetail' | 'readStashDetail' | 'readDiff' | 'readWorkTrees' | 'readAmendInfo' | 'readRemoteNames' | 'readPullRebase' | 'readOperation' | 'readLeaving'>
  writes: Pick<typeof Writes, 'stage' | 'unstage' | 'discard' | 'applyLines' | 'commit'>
  remotes: Pick<typeof Remotes, 'fetch' | 'pull' | 'push' | 'deleteRemoteRef' | 'addRemote' | 'renameRemote' | 'removeRemote'>
  refWrites: Pick<typeof RefWrites, 'checkout' | 'createBranch' | 'renameBranch' | 'deleteBranch' | 'createTag' | 'deleteTag'>
  operations: Pick<typeof Operations, 'merge' | 'rebase' | 'cherryPick' | 'revert' | 'reset' | 'continueOperation' | 'abortOperation' | 'skipOperation' | 'resolveSide' | 'markResolved'>
  stash: Pick<typeof Stash, 'stashSave' | 'applyStash' | 'dropStash' | 'stashSwitch'>
  history: Pick<typeof History, 'searchCommits' | 'readFileHistory' | 'readCompare' | 'readBlame'>
  rebase: Pick<typeof Rebase, 'readRebasePlan' | 'interactiveRebase'>
  submodules: Pick<typeof Submodules, 'readSubmodules' | 'updateSubmodule'>
  flow: Pick<typeof Flow, 'readFlow' | 'setupFlow' | 'startFlow' | 'finishFlow' | 'forgetFlow'>
  /** The system trash, for an untracked file the person discards. */
  trash(abs: string): Promise<void>
  /** A write started or a repository's writes ended: sent to the renderer as 'gitPanel:write'. */
  onWrite(e: GitWriteEvent): void
  gitInstalled(): Promise<boolean>
  /** Whether a folder is there, asked off the main thread with a time limit (core/worktrees/presence.ts): a raw stat or
   *  a git spawn on a dead network share holds the process for tens of seconds. */
  presence(p: string): Promise<'present' | 'missing' | 'unreachable'>
}

type Handle = (channel: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void

const HASH = /^[0-9a-f]{4,64}$/
/** stash@{n} as git stash list names it: nothing git could read as an option, a range or another ref. */
const STASH_REF = /^stash@\{(0|[1-9][0-9]{0,5})\}$/
/** Paths in one write: a big change set staged by hand, well past any picked list the panel shows. */
const PATHS_MAX = 5000
/** The diff the person saw: a cut diff is at most DIFF_MAX_BYTES (1 MiB) of UTF-8, which is at most that many characters. */
const SHOWN_MAX = 2 * 1024 * 1024
const ROWS_MAX = 100_000
const MESSAGE_MAX = 64 * 1024
/** Branches, or tag names, in one push. */
const PUSH_REFS_MAX = 100

function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || v === '') throw new Error(`gitPanel: ${what} must be a non-empty string`)
  return v
}

function hash(v: unknown): string {
  if (typeof v !== 'string' || !HASH.test(v)) throw new Error('gitPanel: hash must be hex')
  return v
}

function side(v: unknown): GitDiffSide {
  if (v === 'working' || v === 'staged') return v
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as { commit?: unknown; base?: unknown }
    return { commit: hash(o.commit), ...(o.base !== undefined ? { base: hash(o.base) } : {}) }
  }
  throw new Error('gitPanel: side must be working, staged or { commit, base? }')
}

/** A search's text: one line (git would read a second as another pattern), no NUL. */
const SEARCH_TEXT_MAX = 200
const SEARCH_TEXT = /^[^\r\n\0]+$/

function searchRequest(v: unknown): GitSearchRequest {
  const o = v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const { text, content, scope } = o
  if (typeof text !== 'string' || text.length > SEARCH_TEXT_MAX || !SEARCH_TEXT.test(text) || typeof content !== 'boolean' || (scope !== 'all' && scope !== 'current')) {
    throw new Error(`gitPanel: search must be { text: 1 to ${SEARCH_TEXT_MAX} characters on one line, content, scope }`)
  }
  return { text, content, scope }
}

/** A file path inside the work tree, never the tree itself. */
function inside(root: string, v: unknown): string {
  const p = str(v, 'path')
  const abs = path.resolve(root, p)
  if (!isPathWithin(root, abs) || isSamePath(root, abs)) throw new Error('gitPanel: path must be inside the work tree')
  return p
}

function pathList(root: string, v: unknown, all: boolean): string[] | 'all' {
  if (all && v === 'all') return 'all'
  if (!Array.isArray(v) || v.length === 0 || v.length > PATHS_MAX || !v.every((p) => typeof p === 'string')) {
    throw new Error(`gitPanel: paths must be ${all ? "'all' or " : ''}1 to ${PATHS_MAX} paths`)
  }
  return v.map((p) => inside(root, p))
}

function linesRequest(root: string, v: unknown): GitLinesRequest {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('gitPanel: lines request must be an object')
  const r = v as { path?: unknown; side?: unknown; shown?: unknown; rows?: unknown; action?: unknown }
  const pair = r.side === 'working' ? r.action === 'stage' || r.action === 'discard' : r.side === 'staged' && r.action === 'unstage'
  if (!pair) throw new Error('gitPanel: action must be stage or discard on the working diff, unstage on the staged one')
  const rows = r.rows
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > ROWS_MAX || !rows.every((n) => Number.isInteger(n) && (n as number) >= 0)) {
    throw new Error(`gitPanel: rows must be 1 to ${ROWS_MAX} whole numbers from 0`)
  }
  if (typeof r.shown !== 'string' || r.shown.length > SHOWN_MAX) throw new Error('gitPanel: shown must be the diff text')
  return {
    path: inside(root, r.path),
    side: r.side as GitLinesRequest['side'],
    shown: r.shown,
    rows: rows as number[],
    action: r.action as GitLinesRequest['action'],
  }
}

function commitRequest(v: unknown): { message: string; amend: boolean } {
  const r = (v ?? {}) as { message?: unknown; amend?: unknown }
  if (typeof r.message !== 'string' || r.message.trim() === '' || r.message.length > MESSAGE_MAX) {
    throw new Error(`gitPanel: message must be text, not blank, at most ${MESSAGE_MAX} characters`)
  }
  if (typeof r.amend !== 'boolean') throw new Error('gitPanel: amend must be true or false')
  return { message: r.message, amend: r.amend }
}

function obj(v: unknown, what: string): Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error(`gitPanel: ${what} must be an object`)
  return v as Record<string, unknown>
}

function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw new Error(`gitPanel: ${what} must be true or false`)
  return v
}

/** A branch or tag name git takes, which no git command reads as an option or a refspec. */
function refName(v: unknown, what: string): string {
  if (typeof v !== 'string' || badRefName(v)) throw new Error(`gitPanel: ${what} is not a ref name git takes`)
  return v
}

const FLOW_KINDS: readonly GitFlowKind[] = ['feature', 'release', 'hotfix']

function flowKind(v: unknown): GitFlowKind {
  if (FLOW_KINDS.includes(v as GitFlowKind)) return v as GitFlowKind
  throw new Error('gitPanel: flow kind must be feature, release or hotfix')
}

/** A prefix that makes a branch or tag name git takes once a name follows it (checked with 'x' after it); the
 *  version tag prefix alone may be empty. */
function flowPrefix(v: unknown, what: string, mayBeEmpty = false): string {
  if (typeof v !== 'string' || (v === '' && !mayBeEmpty) || (v !== '' && badRefName(`${v}x`))) throw new Error(`gitPanel: ${what} prefix makes no ref name git takes`)
  return v
}

function flowConfig(v: unknown): GitFlowConfig {
  const o = obj(v, 'flow setup')
  const cfg: GitFlowConfig = {
    production: refName(o.production, 'production branch'),
    develop: refName(o.develop, 'develop branch'),
    feature: flowPrefix(o.feature, 'feature'),
    release: flowPrefix(o.release, 'release'),
    hotfix: flowPrefix(o.hotfix, 'hotfix'),
    versionTag: flowPrefix(o.versionTag, 'version tag', true)
  }
  if (cfg.production === cfg.develop) throw new Error('gitPanel: the production and develop branches must differ')
  return cfg
}

/** A remote URL git takes as one argument and never as an option: one line, no control character, not starting with
 *  '-'. Which transports git allows is git's to say (protocol.allow). */
function remoteUrl(v: unknown): string {
  if (typeof v !== 'string' || badRemoteUrl(v)) throw new Error(`gitPanel: url must be 1 to ${GIT_REMOTE_URL_MAX} characters, not starting with -, with no control character`)
  return v
}

function stashTarget(v: unknown): GitStashTarget {
  const o = obj(v, 'stash')
  if (typeof o.ref !== 'string' || !STASH_REF.test(o.ref)) throw new Error('gitPanel: stash must be stash@{n}')
  return { ref: o.ref, hash: hash(o.hash) }
}

function commitHash(v: unknown): string {
  if (typeof v === 'string' && HASH.test(v)) return v
  throw new Error('gitPanel: a commit must be a hash')
}

const RESET_MODES: readonly GitResetMode[] = ['soft', 'mixed', 'hard']

const REBASE_ACTIONS: readonly GitRebaseAction[] = ['pick', 'reword', 'squash', 'fixup', 'drop']

/** An interactive rebase as git will take it: hex hashes, each commit once, a known action, a reword with a message
 *  that is not blank, at least one commit kept, and no squash or fixup before a kept commit (git refuses both). A
 *  message on another action is not passed on. */
function rebaseRequest(v: unknown): GitRebaseRequest {
  const o = obj(v, 'rebase request')
  if (!Array.isArray(o.steps) || o.steps.length === 0 || o.steps.length > GIT_REBASE_MAX) throw new Error(`gitPanel: steps must be 1 to ${GIT_REBASE_MAX} commits`)
  const seen = new Set<string>()
  let kept = false
  const steps = o.steps.map((x): GitRebaseStep => {
    const st = obj(x, 'step')
    const h = commitHash(st.hash)
    if (seen.has(h)) throw new Error('gitPanel: a commit is listed twice')
    seen.add(h)
    if (!REBASE_ACTIONS.includes(st.action as GitRebaseAction)) throw new Error('gitPanel: action must be pick, reword, squash, fixup or drop')
    const action = st.action as GitRebaseAction
    if ((action === 'squash' || action === 'fixup') && !kept) throw new Error('gitPanel: a squash or fixup needs a kept commit before it')
    if (action !== 'drop') kept = true
    if (action !== 'reword') return { hash: h, action }
    // A NUL ends the message where git reads it (-F), and git refuses the amend
    if (typeof st.message !== 'string' || st.message.trim() === '' || st.message.includes(String.fromCharCode(0)) || Buffer.byteLength(st.message, 'utf8') > GIT_REWORD_MAX_BYTES) {
      throw new Error(`gitPanel: a reword message must be text with no NUL, not blank, at most ${GIT_REWORD_MAX_BYTES} bytes`)
    }
    return { hash: h, action, message: st.message }
  })
  if (!kept) throw new Error('gitPanel: an interactive rebase keeps at least one commit')
  return { base: commitHash(o.base), head: commitHash(o.head), branch: refName(o.branch, 'branch'), steps }
}

const OPERATION_KINDS: readonly GitOperationKind[] = ['merge', 'rebase', 'cherryPick', 'revert']

function operationKind(v: unknown): GitOperationKind {
  if (OPERATION_KINDS.includes(v as GitOperationKind)) return v as GitOperationKind
  throw new Error('gitPanel: kind must be merge, rebase, cherryPick or revert')
}

/** Where a skipped rebase, cherry-pick or revert stood as the panel showed it: a rebase step (a whole number or null)
 *  and the picked commit (a hash or null). */
function operationStop(v: unknown): GitOperationStop {
  const o = obj(v, 'skip request')
  const kind = operationKind(o.kind)
  if (kind === 'merge') throw new Error('gitPanel: a merge has no step to skip')
  if (o.step !== null && !Number.isInteger(o.step)) throw new Error('gitPanel: step must be a whole number or null')
  if (o.commit !== null && !(typeof o.commit === 'string' && HASH.test(o.commit))) throw new Error('gitPanel: commit must be a hash or null')
  return { kind, step: o.step as number | null, commit: o.commit as string | null }
}

/** Where a new branch or tag starts: HEAD or a commit hash, never a name git could read another way. */
function startPoint(v: unknown): string {
  if (v === 'HEAD' || (typeof v === 'string' && HASH.test(v))) return v
  throw new Error('gitPanel: start must be HEAD or a hash')
}

function tagMessage(v: unknown): string {
  if (typeof v !== 'string' || v.length > MESSAGE_MAX) throw new Error(`gitPanel: message must be text of at most ${MESSAGE_MAX} characters`)
  return v
}

function refList(v: unknown, what: string): string[] {
  if (!Array.isArray(v) || v.length > PUSH_REFS_MAX) throw new Error(`gitPanel: push ${what} must be 0 to ${PUSH_REFS_MAX} names`)
  return v.map((n) => refName(n, what))
}

/** The push shape: some branches, all tags or some, forced or not, and something to push. Names are checked here; the
 *  remote by the caller, against the repository's remotes. */
function pushShape(v: unknown): GitPushRequest {
  const r = obj(v, 'push request')
  if (typeof r.force !== 'boolean') throw new Error('gitPanel: push force must be true or false')
  if (r.tags !== 'all' && !Array.isArray(r.tags)) throw new Error(`gitPanel: push tags must be 'all' or a list`)
  const branches = refList(r.branches, 'branch')
  const tags = r.tags === 'all' ? 'all' : refList(r.tags, 'tag')
  if (branches.length === 0 && tags !== 'all' && tags.length === 0) throw new Error('gitPanel: push needs a branch or a tag')
  return { remote: str(r.remote, 'remote'), branches, tags, force: r.force }
}

/** Registers the panel's channels. Answers the unwatch main runs for a new document: through the same slot as
 *  gitPanel.unwatch, so a watch still waiting on its root check does not land after it. */
export function registerGitPanelIpc(ipcMain: { handle: Handle }, deps: GitPanelIpcDeps): { unwatch(): Promise<void> } {
  const { assertAllowedPath, opened, reads, watcher } = deps
  // In memory only: empty at each launch, filled as main resolves roots for the renderer. An opened repository is
  // allowed by the list itself, not by a grant, so taking it off the list leaves a grant the project made.
  const grants: string[] = []
  const grant = (root: string): void => {
    if (!grants.some((g) => isSamePath(g, root))) grants.push(root)
  }

  const checkRoot = async (v: unknown): Promise<string> => {
    const root = path.resolve(str(v, 'root'))
    if (opened.has(root)) {
      // An opened repository may sit on a share that has gone to sleep: ask first, every time, and run no git there
      if ((await deps.presence(root)) !== 'present') throw new Error('gitPanel: repository cannot be reached')
      return root
    }
    if (grants.some((g) => isSamePath(g, root))) return root
    try {
      await assertAllowedPath(root)
    } catch {
      throw new Error('gitPanel: root not allowed')
    }
    grant(root)
    return root
  }

  ipcMain.handle('gitPanel.probe', async () => ({ installed: await deps.gitInstalled() }))

  ipcMain.handle('gitPanel.repoOf', async (_e, projectPath) => {
    const dir = str(projectPath, 'project path')
    await assertAllowedPath(dir)
    const top = await reads.repoTop(dir)
    if (!top) return { notRepo: true }
    grant(top)
    return { root: top }
  })

  ipcMain.handle('gitPanel.workTrees', async (_e, root) => {
    const rows = await reads.readWorkTrees(await checkRoot(root))
    for (const r of rows ?? []) grant(r.path)
    return rows
  })

  ipcMain.handle('gitPanel.opened', async (): Promise<OpenedRepo[]> =>
    Promise.all(
      opened.list().map(async (root) => {
        const p = await deps.presence(root)
        return { root, missing: p === 'missing', unreachable: p === 'unreachable' }
      })
    ),
  )

  // Takes no argument: the folder is the one the person chose in main's dialog.
  ipcMain.handle('gitPanel.openRepo', async () => {
    const picked = await deps.pickFolder()
    if (picked === null) return null
    const top = await reads.repoTop(picked)
    if (!top) return { notRepo: true }
    await opened.add(top)
    return { root: top }
  })

  ipcMain.handle('gitPanel.forget', async (_e, root) => {
    const r = path.resolve(str(root, 'root'))
    if (!opened.has(r)) throw new Error('gitPanel: not an opened repository')
    await opened.remove(r)
  })

  ipcMain.handle('gitPanel.use', async (_e, root) => {
    await opened.touch(path.resolve(str(root, 'root')))
  })

  ipcMain.handle('gitPanel.status', async (_e, root) => reads.readStatus(await checkRoot(root)))

  ipcMain.handle('gitPanel.log', async (_e, root, page) => {
    const p = page as { skip?: unknown; scope?: unknown; count?: unknown } | null
    if (!p || typeof p.skip !== 'number' || !Number.isInteger(p.skip) || p.skip < 0 || (p.scope !== 'all' && p.scope !== 'current')) {
      throw new Error('gitPanel: page must be { skip, scope }')
    }
    const c = p.count
    if (c !== undefined && (typeof c !== 'number' || !Number.isInteger(c) || c < 1 || c > GIT_LOG_MAX_COUNT)) {
      throw new Error(`gitPanel: page count must be a whole number from 1 to ${GIT_LOG_MAX_COUNT}`)
    }
    return reads.readLogPage(await checkRoot(root), { skip: p.skip, scope: p.scope, ...(c !== undefined ? { count: c } : {}) })
  })

  ipcMain.handle('gitPanel.refs', async (_e, root) => reads.readRefs(await checkRoot(root)))

  ipcMain.handle('gitPanel.detail', async (_e, root, h) => {
    const r = await checkRoot(root)
    return reads.readCommitDetail(r, hash(h))
  })

  ipcMain.handle('gitPanel.stashDetail', async (_e, root, h) => {
    const r = await checkRoot(root)
    return reads.readStashDetail(r, hash(h))
  })

  ipcMain.handle('gitPanel.diff', async (_e, target) => {
    if (target === null || typeof target !== 'object' || Array.isArray(target)) throw new Error('gitPanel: target must be an object')
    const t = target as { root?: unknown; side?: unknown; path?: unknown; oldPath?: unknown }
    const root = await checkRoot(t.root)
    const out: GitDiffTarget = { root, side: side(t.side), path: inside(root, t.path) }
    if (t.oldPath !== undefined) out.oldPath = inside(root, t.oldPath)
    return reads.readDiff(out)
  })

  // Search, file history and compare (design §10): reads only
  ipcMain.handle('gitPanel.search', async (_e, root, req) => {
    const r = await checkRoot(root)
    return deps.history.searchCommits(r, searchRequest(req))
  })
  ipcMain.handle('gitPanel.fileHistory', async (_e, root, req) => {
    const r = await checkRoot(root)
    const o = obj(req, 'file history')
    if (o.scope !== 'all' && o.scope !== 'current') throw new Error('gitPanel: scope must be all or current')
    return deps.history.readFileHistory(r, { path: inside(r, o.path), scope: o.scope })
  })
  ipcMain.handle('gitPanel.compare', async (_e, root, req) => {
    const r = await checkRoot(root)
    const o = obj(req, 'compare')
    return deps.history.readCompare(r, { from: hash(o.from), to: hash(o.to) })
  })
  ipcMain.handle('gitPanel.blame', async (_e, root, req) => {
    const r = await checkRoot(root)
    const o = obj(req, 'blame')
    return deps.history.readBlame(r, { rev: o.rev === 'working' ? 'working' : hash(o.rev), path: inside(r, o.path) })
  })

  // Interactive rebase (design §10): the commits above a base, then the rebase the dialog made
  ipcMain.handle('gitPanel.rebasePlan', async (_e, root, req) => {
    const r = await checkRoot(root)
    return deps.rebase.readRebasePlan(r, commitHash(obj(req, 'rebase plan').base))
  })

  ipcMain.handle('gitPanel.amendInfo', async (_e, root) => reads.readAmendInfo(await checkRoot(root)))

  // Merge, rebase and conflicts (design §9): what is in progress, and what a reset takes off the branch
  ipcMain.handle('gitPanel.operation', async (_e, root) => reads.readOperation(await checkRoot(root)))
  ipcMain.handle('gitPanel.leaving', async (_e, root, h) => {
    const r = await checkRoot(root)
    return reads.readLeaving(r, commitHash(h))
  })

  // Writes (design §7): one at a time per repository (§11.4), every argument checked before anything is queued.
  const queue = createWriteQueue(deps.onWrite)
  /** A write's root: one the rule accepts that is its repository's top level. Status paths are relative to the top
   *  level, and the queue keeps one write at a time per root, so two folders of one repository must not be two roots. */
  const writeRoot = async (v: unknown): Promise<string> => {
    const root = await checkRoot(v)
    const top = await reads.repoTop(root)
    if (top === null || !isSamePath(top, root)) throw new Error('gitPanel: root is not the top level of its repository')
    return root
  }
  const { writes } = deps

  ipcMain.handle('gitPanel.stage', async (_e, root, paths) => {
    const r = await writeRoot(root)
    const list = pathList(r, paths, true)
    return queue.run(r, 'stage', () => writes.stage(r, list))
  })

  ipcMain.handle('gitPanel.unstage', async (_e, root, paths) => {
    const r = await writeRoot(root)
    const list = pathList(r, paths, true)
    return queue.run(r, 'unstage', () => writes.unstage(r, list))
  })

  ipcMain.handle('gitPanel.discard', async (_e, root, paths) => {
    const r = await writeRoot(root)
    const list = pathList(r, paths, false) as string[]
    return queue.run(r, 'discard', () => writes.discard(r, list, deps.trash))
  })

  ipcMain.handle('gitPanel.applyLines', async (_e, root, req) => {
    const r = await writeRoot(root)
    const lines = linesRequest(r, req)
    return queue.run(r, lines.action, () => writes.applyLines(r, lines))
  })

  ipcMain.handle('gitPanel.commit', async (_e, root, req) => {
    const r = await writeRoot(root)
    const c = commitRequest(req)
    return queue.run(r, 'commit', () => writes.commit(r, c))
  })

  // Remotes, branches and tags (design §8). A remote must be one `git remote` lists: never a URL or a path from the
  // renderer, so git reaches only what the person configured. Names pass badRefName, start points are HEAD or a hash.
  const { remotes, refWrites } = deps
  const remoteOf = async (root: string, v: unknown): Promise<string> => {
    const name = str(v, 'remote')
    const names = await reads.readRemoteNames(root)
    if (names === null || !names.includes(name)) throw new Error('gitPanel: remote is not configured')
    return name
  }
  /** Each root's fetches, queued or running: the only write the person can stop (it moves no working file). */
  const fetching = new Map<string, Set<AbortController>>()

  ipcMain.handle('gitPanel.fetch', async (_e, root, o) => {
    const r = await writeRoot(root)
    const fo = obj(o, 'fetch options')
    const prune = bool(fo.prune, 'prune')
    const one = fo.remote === undefined ? {} : { remote: await remoteOf(r, fo.remote) }
    const key = comparablePath(r)
    const stop = new AbortController()
    const set = fetching.get(key) ?? new Set<AbortController>()
    fetching.set(key, set)
    set.add(stop)
    try {
      return await queue.run(r, 'fetch', () => remotes.fetch(r, { prune, ...one }, stop.signal))
    } finally {
      set.delete(stop)
      if (set.size === 0 && fetching.get(key) === set) fetching.delete(key)
    }
  })

  ipcMain.handle('gitPanel.cancelFetch', async (_e, root) => {
    const r = await writeRoot(root)
    for (const stop of fetching.get(comparablePath(r)) ?? []) stop.abort()
  })

  ipcMain.handle('gitPanel.pullRebase', async (_e, root) => reads.readPullRebase(await checkRoot(root)))

  ipcMain.handle('gitPanel.pull', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'pull request')
    const branch = refName(o.branch, 'branch')
    const rebase = bool(o.rebase, 'rebase')
    const p: GitPullRequest = { remote: await remoteOf(r, o.remote), branch, rebase }
    return queue.run(r, 'pull', () => remotes.pull(r, p))
  })

  ipcMain.handle('gitPanel.push', async (_e, root, req) => {
    const r = await writeRoot(root)
    const shape = pushShape(req)
    const p: GitPushRequest = { ...shape, remote: await remoteOf(r, shape.remote) }
    return queue.run(r, 'push', () => remotes.push(r, p))
  })

  ipcMain.handle('gitPanel.deleteRemoteRef', async (_e, root, ref) => {
    const r = await writeRoot(root)
    const o = obj(ref, 'remote ref')
    if (o.kind !== 'branch' && o.kind !== 'tag') throw new Error('gitPanel: kind must be branch or tag')
    const name = refName(o.name, o.kind)
    const target: GitRemoteRef = { remote: await remoteOf(r, o.remote), kind: o.kind, name }
    return queue.run(r, 'push', () => remotes.deleteRemoteRef(r, target))
  })

  // Remotes (design §10): add, rename, remove. None changes a working file, so none asks past the agent sessions.
  ipcMain.handle('gitPanel.addRemote', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'remote')
    const add: GitRemoteAdd = { name: refName(o.name, 'remote'), url: remoteUrl(o.url) }
    return queue.run(r, 'remote', () => remotes.addRemote(r, add))
  })

  ipcMain.handle('gitPanel.renameRemote', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'rename request')
    const from = await remoteOf(r, o.from)
    const to = refName(o.to, 'remote')
    return queue.run(r, 'remote', () => remotes.renameRemote(r, from, to))
  })

  ipcMain.handle('gitPanel.removeRemote', async (_e, root, name) => {
    const r = await writeRoot(root)
    const n = await remoteOf(r, name)
    return queue.run(r, 'remote', () => remotes.removeRemote(r, n))
  })

  // Git-flow (design §10): a start or finish name is checked with its prefix, from the settings git holds now
  const flowSettings = async (root: string): Promise<GitFlowConfig> => {
    const cfg = (await deps.flow.readFlow(root))?.config ?? null
    if (cfg === null) throw new Error('gitPanel: git-flow is not set up')
    return cfg
  }
  const flowName = (cfg: GitFlowConfig, kind: GitFlowKind, v: unknown): string => {
    if (typeof v !== 'string' || v === '') throw new Error('gitPanel: flow name must be a non-empty string')
    refName(`${cfg[kind]}${v}`, 'flow branch')
    return v
  }

  ipcMain.handle('gitPanel.flow', async (_e, root) => deps.flow.readFlow(await checkRoot(root)))

  ipcMain.handle('gitPanel.setupFlow', async (_e, root, cfg) => {
    const r = await writeRoot(root)
    const c = flowConfig(cfg)
    return queue.run(r, 'flow', () => deps.flow.setupFlow(r, c))
  })

  ipcMain.handle('gitPanel.startFlow', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'flow start')
    const kind = flowKind(o.kind)
    const start: GitFlowStart = { kind, name: flowName(await flowSettings(r), kind, o.name) }
    return queue.run(r, 'flow', () => deps.flow.startFlow(r, start))
  })

  ipcMain.handle('gitPanel.finishFlow', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'flow finish')
    const kind = flowKind(o.kind)
    const name = flowName(await flowSettings(r), kind, o.name)
    // A feature carries no tag; a release or hotfix one git takes, or none
    if (typeof o.tag !== 'string' || (o.tag !== '' && (kind === 'feature' || badRefName(o.tag)))) throw new Error('gitPanel: flow tag must be a tag name git takes, and none for a feature')
    const finish: GitFlowFinish = { kind, name, tag: o.tag, deleteBranch: bool(o.deleteBranch, 'deleteBranch') }
    return queue.run(r, 'flow', () => deps.flow.finishFlow(r, finish))
  })

  ipcMain.handle('gitPanel.forgetFlow', async (_e, root) => {
    const r = await writeRoot(root)
    return queue.run(r, 'flow', () => deps.flow.forgetFlow(r))
  })

  // Submodules (design §10): only a path the index records now, as git lists it, reaches git
  const submoduleOf = async (root: string, v: unknown): Promise<GitSubmodule> => {
    const p = str(v, 'submodule path')
    const sub = (await deps.submodules.readSubmodules(root))?.find((s) => s.path === p)
    if (!sub) throw new Error('gitPanel: not a submodule of this repository')
    return sub
  }

  ipcMain.handle('gitPanel.submodules', async (_e, root) => deps.submodules.readSubmodules(await checkRoot(root)))

  ipcMain.handle('gitPanel.updateSubmodule', async (_e, root, p) => {
    const r = await writeRoot(root)
    const sub = await submoduleOf(r, p)
    return queue.run(r, 'submodule', () => deps.submodules.updateSubmodule(r, sub.path))
  })

  /** 저장소로 열기: the submodule joins the opened repositories, so the panel can switch to it. Null when it has no
   *  checkout, or its folder answers as another repository (git sees no work tree of its own there). */
  ipcMain.handle('gitPanel.openSubmodule', async (_e, root, p) => {
    const r = await checkRoot(root)
    const sub = await submoduleOf(r, p)
    if (sub.state === 'uninitialized') return null
    const dir = path.join(r, sub.path)
    const top = await reads.repoTop(dir)
    if (!top || !isSamePath(top, dir)) return null
    await opened.add(top)
    return { root: top }
  })

  const checkoutRequest = async (root: string, v: unknown): Promise<GitCheckoutRequest> => {
    const o = obj(v, 'checkout request')
    const branch = refName(o.branch, 'branch')
    return o.remote === undefined ? { branch } : { remote: await remoteOf(root, o.remote), branch }
  }

  ipcMain.handle('gitPanel.checkout', async (_e, root, req) => {
    const r = await writeRoot(root)
    const c = await checkoutRequest(r, req)
    return queue.run(r, 'checkout', () => refWrites.checkout(r, c))
  })

  ipcMain.handle('gitPanel.createBranch', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'branch request')
    const b: GitBranchCreate = { name: refName(o.name, 'branch'), start: startPoint(o.start), switch: bool(o.switch, 'switch') }
    return queue.run(r, 'branch', () => refWrites.createBranch(r, b))
  })

  ipcMain.handle('gitPanel.renameBranch', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'rename request')
    const from = refName(o.from, 'branch')
    const to = refName(o.to, 'branch')
    return queue.run(r, 'branch', () => refWrites.renameBranch(r, from, to))
  })

  ipcMain.handle('gitPanel.deleteBranch', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'delete request')
    const name = refName(o.name, 'branch')
    const force = bool(o.force, 'force')
    return queue.run(r, 'branch', () => refWrites.deleteBranch(r, name, force))
  })

  ipcMain.handle('gitPanel.createTag', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'tag request')
    const t: GitTagCreate = { name: refName(o.name, 'tag'), at: startPoint(o.at), message: tagMessage(o.message) }
    return queue.run(r, 'tag', () => refWrites.createTag(r, t))
  })

  ipcMain.handle('gitPanel.deleteTag', async (_e, root, name) => {
    const r = await writeRoot(root)
    const n = refName(name, 'tag')
    return queue.run(r, 'tag', () => refWrites.deleteTag(r, n))
  })

  // Merge, rebase, cherry-pick, revert and reset (design §9)
  const { operations } = deps
  /** A branch git takes, a branch on a configured remote, or a commit hash: nothing git could read another way. */
  const refTarget = async (root: string, v: unknown): Promise<GitRefTarget> => {
    const o = obj(v, 'target')
    if ('commit' in o) return { commit: commitHash(o.commit) }
    const branch = refName(o.branch, 'branch')
    return 'remote' in o ? { remote: await remoteOf(root, o.remote), branch } : { branch }
  }

  ipcMain.handle('gitPanel.merge', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'merge request')
    const noFf = bool(o.noFf, 'noFf')
    const target = await refTarget(r, o.target)
    return queue.run(r, 'merge', () => operations.merge(r, { target, noFf }))
  })

  ipcMain.handle('gitPanel.rebase', async (_e, root, req) => {
    const r = await writeRoot(root)
    const target = await refTarget(r, req)
    return queue.run(r, 'rebase', () => operations.rebase(r, target))
  })

  ipcMain.handle('gitPanel.cherryPick', async (_e, root, h) => {
    const r = await writeRoot(root)
    const hash = commitHash(h)
    return queue.run(r, 'cherryPick', () => operations.cherryPick(r, hash))
  })

  ipcMain.handle('gitPanel.revert', async (_e, root, h) => {
    const r = await writeRoot(root)
    const hash = commitHash(h)
    return queue.run(r, 'revert', () => operations.revert(r, hash))
  })

  ipcMain.handle('gitPanel.interactiveRebase', async (_e, root, req) => {
    const r = await writeRoot(root)
    const request = rebaseRequest(req)
    return queue.run(r, 'rebase', () => deps.rebase.interactiveRebase(r, request))
  })

  ipcMain.handle('gitPanel.reset', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'reset request')
    const hash = commitHash(o.hash)
    if (!RESET_MODES.includes(o.mode as GitResetMode)) throw new Error('gitPanel: reset mode must be soft, mixed or hard')
    const mode = o.mode as GitResetMode
    return queue.run(r, 'reset', () => operations.reset(r, { hash, mode }))
  })

  // An operation stopped part way, and its conflicted files (design §9). main checks each against the repository again
  // inside the job (operations.ts answers moved), so a stale view changes nothing.
  ipcMain.handle('gitPanel.continueOperation', async (_e, root, kind) => {
    const r = await writeRoot(root)
    const k = operationKind(kind)
    return queue.run(r, 'continue', () => operations.continueOperation(r, k))
  })

  ipcMain.handle('gitPanel.abortOperation', async (_e, root, kind) => {
    const r = await writeRoot(root)
    const k = operationKind(kind)
    return queue.run(r, 'abort', () => operations.abortOperation(r, k))
  })

  ipcMain.handle('gitPanel.skipOperation', async (_e, root, shown) => {
    const r = await writeRoot(root)
    const stop = operationStop(shown)
    return queue.run(r, 'skip', () => operations.skipOperation(r, stop))
  })

  ipcMain.handle('gitPanel.resolveSide', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'resolve request')
    const file = inside(r, o.path)
    if (o.pick !== 'mine' && o.pick !== 'other') throw new Error('gitPanel: pick must be mine or other')
    const pick = o.pick
    const kind = o.kind === null ? null : operationKind(o.kind)
    const force = bool(o.force, 'force')
    return queue.run(r, 'resolve', () => operations.resolveSide(r, { path: file, pick, kind, force }))
  })

  ipcMain.handle('gitPanel.markResolved', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'resolve request')
    const file = inside(r, o.path)
    const force = bool(o.force, 'force')
    return queue.run(r, 'resolve', () => operations.markResolved(r, { path: file, force }))
  })

  // Stash (design §8, §10)
  const { stash } = deps
  ipcMain.handle('gitPanel.stashSave', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'stash request')
    if (typeof o.message !== 'string' || o.message.length > MESSAGE_MAX) throw new Error(`gitPanel: message must be text of at most ${MESSAGE_MAX} characters`)
    const s: GitStashSave = { message: o.message, keepIndex: bool(o.keepIndex, 'keepIndex'), untracked: bool(o.untracked, 'untracked') }
    return queue.run(r, 'stash', () => stash.stashSave(r, s))
  })

  ipcMain.handle('gitPanel.applyStash', async (_e, root, req) => {
    const r = await writeRoot(root)
    const t = stashTarget(req)
    const drop = bool(obj(req, 'stash').drop, 'drop')
    return queue.run(r, 'stashApply', () => stash.applyStash(r, { ...t, drop }))
  })

  ipcMain.handle('gitPanel.dropStash', async (_e, root, req) => {
    const r = await writeRoot(root)
    const t = stashTarget(req)
    return queue.run(r, 'stashDrop', () => stash.dropStash(r, t))
  })

  /** Stash 하고 전환 runs as a checkout: that is what the person asked for, the stash only clears its way. */
  ipcMain.handle('gitPanel.stashSwitch', async (_e, root, req) => {
    const r = await writeRoot(root)
    const o = obj(req, 'stash switch request')
    const checkout = await checkoutRequest(r, o.checkout)
    if (typeof o.message !== 'string' || o.message.trim() === '' || o.message.length > MESSAGE_MAX) {
      throw new Error(`gitPanel: message must be text, not blank, at most ${MESSAGE_MAX} characters`)
    }
    const message = o.message
    return queue.run(r, 'checkout', () => stash.stashSwitch(r, { checkout, message }))
  })

  // The root check can be slow (an opened repository's presence probe, the path guard), so the watch goes through a slot:
  // one whose check answers after a later unwatch or watch does nothing (main/watchSlot.ts). The slot watches the root
  // the check resolves.
  const watchSlot = createWatchSlot(watcher, checkRoot)
  ipcMain.handle('gitPanel.watch', (_e, root) => watchSlot.watch(str(root, 'root')))
  ipcMain.handle('gitPanel.unwatch', () => watchSlot.unwatch())
  return { unwatch: () => watchSlot.unwatch() }
}
