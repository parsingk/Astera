/** Decides which group a new tab goes into.
 *
 *  This gathers the four branches that used to be scattered across App.tsx's spawn success path
 *  (replaces / splitDir / already open / active group) into one pure function. Why it moved: two
 *  Critical bugs found in review were both in App.tsx, and that file has no unit tests, so
 *  "every session belongs to exactly one group" could only be checked by reading the code. The bug
 *  where an already-open session was re-inserted with addTab, leaving the same id straddling two
 *  groups, is the clearest example — a test would have caught it had the placement decision been
 *  a pure function.
 *
 *  Why not in tree.ts: that file holds the primitive tree operations, while this is policy that
 *  branches on "where is the active pane". It follows the convention of keeping policy in its own
 *  file, like core/run/config.ts. */

import {
  activateTab,
  addTab,
  createGroup,
  firstLeaf,
  groupOfTab,
  leafOf,
  leaves,
  replaceTabId,
  splitAndMove,
  type PaneDir,
  type PaneLeaf,
  type PaneNode
} from './tree'
import { gitBlameTab, gitDiffTab, kubeTab, mediaTab, parseRemoteMediaTab, parseTab, pluginTab, remoteDiffTab, remoteMediaTab, taskMediaTab, type RemoteDiffTarget, type RemoteFileTarget, type TaskFileTarget } from './tabId'
import { foldPathCase, runtimePlatform } from '../files/paths'
import { isSubPath } from '../files/ops'
import type { ObjectRef } from '../kube/cluster/types'
import type { GitBlameTarget, GitDiffTarget } from '../git/panelTypes'

export type PlaceResult = {
  root: PaneNode
  /** The group to focus. null means do not change the active pane — restart and rolling only take
   *  over the tab's slot and must not steal the group the user was looking at */
  paneId: string | null
  /** A split was requested but could not happen, so the tab landed in the active group.
   *  Reported so the caller can decide whether to tell the user */
  splitFellBack: boolean
}

export type PlaceOptions = {
  activePaneId?: string | null
  /** Direction to split into a new group (what Ctrl+\ reserves). Without it, opens as a tab in the active group */
  splitDir?: PaneDir | null
  /** Replace this tab (restart/rolling). Only valid while it is in the tree, and takes precedence over splitDir */
  replaces?: string | null
  /** Add as a tab in the active group but **change neither the active tab nor the active pane**
   *  (worker sessions). This is the only switch that stops a session the user did not create from
   *  stealing focus. */
  background?: boolean
}

/** The active pane's group if it is valid, otherwise the first group. */
function targetGroup(root: PaneNode, activePaneId?: string | null): PaneLeaf {
  return (activePaneId ? leafOf(root, activePaneId) : null) ?? firstLeaf(root)
}

/** Adds the tab to the active group. **If it is already in the tree, does not
 *  re-insert** but activates that group instead — the rolling-resume guard has a path that hands
 *  back an already-open live session instead of spawning a new one, and breaking addTab's contract
 *  (must not be in the tree yet) there would leave the same id straddling two groups. */
function intoGroup(root: PaneNode, tabId: string, activePaneId?: string | null): PlaceResult {
  if (groupOfTab(root, tabId)) {
    // not null, since the group was confirmed above
    const act = activateTab(root, tabId)!
    return { root: act.root, paneId: act.paneId, splitFellBack: false }
  }
  const target = targetGroup(root, activePaneId)
  return { root: addTab(root, target.id, tabId), paneId: target.id, splitFellBack: false }
}

/** Adds the tab to the active group but leaves the active tab alone (worker placement).
 *
 *  The addTab that intoGroup uses makes the new tab that group's active tab (tree.ts) — which is
 *  right for sessions the user created. Workers, though, are created by the orchestrator, and the
 *  user may be typing into another tab at that moment. If the active tab switched to the worker,
 *  PaneGrid would hand active over to that terminal and TerminalView would call term.focus(), so
 *  subsequent typing would go into the worker PTY (and if the worker TUI has a permission prompt
 *  up, those keys get consumed as the answer). So worker tabs open as inactive background tabs and
 *  are barred from switching or taking focus.
 *
 *  Returning null for paneId follows the same convention as the replaces path — the "must not steal
 *  the group the user was looking at" note on PlaceResult.paneId applies as-is.
 *
 *  The behaviour of addTab and intoGroup is left unchanged — the user-driven paths use them. */
function intoGroupBackground(
  root: PaneNode,
  tabId: string,
  activePaneId?: string | null
): PlaceResult {
  // If it is already in the tree, do nothing — not even activate. This is the path taken when
  // re-adoption (sessions.list) overlaps and the tab gets placed twice
  if (groupOfTab(root, tabId)) return { root, paneId: null, splitFellBack: false }
  const target = targetGroup(root, activePaneId)
  const keep = target.activeTabId
  // Put back the active tab that addTab moved. By invariant 3, keep is guaranteed to be in that
  // group, and it differs from the new tab (confirmed absent from the tree above) — the same
  // assertion convention intoGroup uses
  const restored = activateTab(addTab(root, target.id, tabId), keep)!
  return { root: restored.root, paneId: null, splitFellBack: false }
}

export function placeTab(
  root: PaneNode | null,
  tabId: string,
  opts: PlaceOptions = {}
): PlaceResult {
  // Restart/rolling — swap only the id, keeping the tab's slot, order and active state. Takes
  // precedence over a split request: the point of a restart is to inherit that slot, so moving it
  // into a new group would invert the intent
  if (opts.replaces && root && groupOfTab(root, opts.replaces))
    return {
      root: replaceTabId(root, opts.replaces, tabId),
      paneId: null,
      splitFellBack: false
    }
  if (!root) {
    const g = createGroup(tabId)
    // Background placement does not set the active pane either. It is the only tab so it is visible,
    // but it does not take focus; it becomes the active pane when the user clicks it
    return { root: g, paneId: opts.background ? null : g.id, splitFellBack: false }
  }
  // Checked before the split — the worker path never passes splitDir (a worker is specified as "a
  // new tab in the active group"), and if both arrive we pick the option that preserves focus
  if (opts.background) return intoGroupBackground(root, tabId, opts.activePaneId)
  if (opts.splitDir) {
    const target = targetGroup(root, opts.activePaneId)
    const res = splitAndMove(root, tabId, target.id, opts.splitDir, false)
    if (res) return { root: res.root, paneId: res.paneId, splitFellBack: false }
    // Either MAX_PANES was exceeded, or it is the target group's only tab so splitting would give
    // back the same tree. The tab still has to live somewhere (invariant 1), so it goes into the
    // active group — and it must be intoGroup, not addTab
    return { ...intoGroup(root, tabId, opts.activePaneId), splitFellBack: true }
  }
  return intoGroup(root, tabId, opts.activePaneId)
}

/** A path as a comparison key: separators unified, `.` and `..` folded, case folded where the
 *  filesystem ignores it. No node:path — this file is imported by the renderer. */
function pathKey(p: string, platform: string): string {
  const win = platform === 'win32'
  const parts: string[] = []
  for (const seg of (win ? p.replace(/\\/g, '/') : p).split('/')) {
    if (seg === '.' || (seg === '' && parts.length > 0)) continue
    if (seg === '..' && parts.length > 1) parts.pop()
    else parts.push(seg)
  }
  return foldPathCase(parts.join('/'), platform)
}

/** Opens the media viewer tab for `path`, or focuses the one already showing that file — in whichever
 *  pane it sits. The tab id carries the path as it was first opened; a later link that names the same
 *  file in another spelling (an agent's lower-case drive letter, a relative link with `..`) finds that
 *  tab by key rather than opening a second viewer of the same file. */
export function placeMediaTab(
  root: PaneNode | null,
  path: string,
  opts: PlaceOptions = {},
  platform: string = runtimePlatform()
): PlaceResult & { reopened: string | null } {
  const key = pathKey(path, platform)
  if (root) {
    for (const leaf of leaves(root)) {
      const hit = leaf.tabIds.find((id) => {
        const ref = parseTab(id)
        return ref?.kind === 'media' && pathKey(ref.id, platform) === key
      })
      if (hit) {
        const act = activateTab(root, hit)
        // `reopened` names the tab that was already there, so the caller can tell its viewer to look
        // at the file again — a second click on a link is how the person asks for the new version
        if (act) return { root: act.root, paneId: act.paneId, splitFellBack: false, reopened: hit }
      }
    }
  }
  return { ...placeTab(root, mediaTab(path), opts), reopened: null }
}

/** Opens the read-only editor tab of a cluster object, or focuses the one already showing it, in whichever pane it sits
 *  (kube cluster view spec 4.6). Checked before placeTab, whose split option would otherwise move an open tab into a
 *  new pane rather than bring it forward. */
export function placeKubeTab(root: PaneNode | null, ref: ObjectRef, opts: PlaceOptions = {}): PlaceResult {
  return placeOnce(root, kubeTab(ref), opts)
}

/** Opens a plugin panel's tab, or focuses the one already showing it, in whichever pane it sits (Phase 2 step 3): a
 *  second run of the plugin's command brings its panel forward, by the kube tab's rule. `key` is the tab the panel opened
 *  for one thing (tabId.ts pluginTab). */
export function placePluginTab(root: PaneNode | null, pluginId: string, panelId: string, opts: PlaceOptions = {}, key?: string): PlaceResult {
  return placeOnce(root, pluginTab(pluginId, panelId, key), opts)
}

/** Opens a file's diff from the Git panel, or focuses the tab already showing it, by the kube tab's rule (git panel
 *  design §6). */
export function placeGitDiffTab(root: PaneNode | null, t: GitDiffTarget, opts: PlaceOptions = {}): PlaceResult {
  return placeOnce(root, gitDiffTab(t), opts)
}

/** Opens a server change's diff from the server Git view, or focuses the tab already showing it (remote workspace
 *  screens design §2.7), by the kube tab's rule. */
export function placeRemoteDiffTab(root: PaneNode | null, t: RemoteDiffTarget, opts: PlaceOptions = {}): PlaceResult {
  return placeOnce(root, remoteDiffTab(t), opts)
}

/** Opens a file's blame from the Git panel, or focuses the tab already showing it (design §10). */
export function placeGitBlameTab(root: PaneNode | null, t: GitBlameTarget, opts: PlaceOptions = {}): PlaceResult {
  return placeOnce(root, gitBlameTab(t), opts)
}

/** The tab `id` brought forward where it already is, else placed by placeTab. */
function placeOnce(root: PaneNode | null, id: string, opts: PlaceOptions): PlaceResult {
  const act = root && groupOfTab(root, id) ? activateTab(root, id) : null
  if (act) return { root: act.root, paneId: act.paneId, splitFellBack: false }
  return placeTab(root, id, opts)
}

/** Opens the viewer tab of a remote video or image, or brings the one already showing that file forward, in whichever
 *  pane it sits (remote render and outputs design §7.2). `reopened` names a tab that was already there, so the caller
 *  can tell its viewer to look at the file again, as placeMediaTab does. */
export function placeRemoteMediaTab(root: PaneNode | null, t: RemoteFileTarget, opts: PlaceOptions = {}): PlaceResult & { reopened: string | null } {
  return placeViewer(root, remoteMediaTab(t), opts)
}

/** The same for a Task's file on another computer (mobile outputs design §6). */
export function placeTaskMediaTab(root: PaneNode | null, t: TaskFileTarget, opts: PlaceOptions = {}): PlaceResult & { reopened: string | null } {
  return placeViewer(root, taskMediaTab(t), opts)
}

function placeViewer(root: PaneNode | null, id: string, opts: PlaceOptions): PlaceResult & { reopened: string | null } {
  const act = root && groupOfTab(root, id) ? activateTab(root, id) : null
  if (act) return { root: act.root, paneId: act.paneId, splitFellBack: false, reopened: id }
  return { ...placeTab(root, id, opts), reopened: null }
}

/** The ids of one remote project's media tabs at or under `rel`, in every pane: what a rename, move or delete in the
 *  remote explorer touches. An empty `rel` is the project's root, which holds every one of them: what closing the
 *  project closes. A remote path is compared as written, with `/` between its parts. */
export function remoteMediaTabsUnder(root: PaneNode | null, at: { runtimeId: string; projectId: string; rel: string }): string[] {
  if (!root) return []
  const base = at.rel
  return leaves(root)
    .flatMap((l) => l.tabIds)
    .filter((id) => {
      const ref = parseTab(id)
      const t = ref?.kind === 'rmedia' ? parseRemoteMediaTab(ref.id) : null
      if (!t || t.runtimeId !== at.runtimeId || t.projectId !== at.projectId) return false
      return base === '' || t.path === base || t.path.startsWith(`${base}/`)
    })
}

/** The paths of the media tabs at or under `path`, in every pane: what an explorer rename, move or delete of `path`
 *  touches (final review of the explorer opening media, I1). The comparison folds case where the filesystem does. */
export function mediaTabsUnder(root: PaneNode | null, path: string, platform: string = runtimePlatform()): string[] {
  if (!root) return []
  return leaves(root)
    .flatMap((l) => l.tabIds)
    .map(parseTab)
    .filter((t): t is { kind: 'media'; id: string } => t !== null && t.kind === 'media')
    .map((t) => t.id)
    .filter((id) => isSubPath(path, id, platform))
}
