/** The folder the person pinned for the explorer ("탭을 바꿔도 이 폴더를 보여줌"), remembered across restarts, and the
 *  pure rules around it. Same shape as stickyProject.ts: the path is kept as it was given, and whether it is still
 *  usable is for the caller to find out (main's list decides what the explorer may read). */
import { foldPathCase } from '../../../core/files/paths'
import { folderLinkAction } from './folderLink'
import { parseRemoteRoot, type RemoteRoot } from './workspaceRoot'

const KEY = 'cm.explorerPin'

/** The stored pin as it was written: a local folder's path as given, or a server project's root as JSON (remote
 *  workspace screens design §2.2). A local path never starts with `{`, so an old stored pin still reads as local. */
function stored(): string | null {
  try {
    const raw = localStorage.getItem(KEY)
    return raw && raw.trim() !== '' ? raw : null
  } catch {
    return null
  }
}

/** The pinned local folder; null when nothing is pinned or the pin is a server project. */
export function read(): string | null {
  const raw = stored()
  return raw === null || raw.startsWith('{') ? null : raw
}

/** The pinned server project; null when nothing is pinned or the pin is a local folder. */
export function readRemote(): RemoteRoot | null {
  const raw = stored()
  return raw !== null && raw.startsWith('{') ? parseRemoteRoot(raw) : null
}

export function write(pin: string | RemoteRoot): void {
  try {
    localStorage.setItem(KEY, typeof pin === 'string' ? pin : JSON.stringify(pin))
  } catch {
    // The state in memory still holds the pin for this run; only a restart forgets it.
  }
}

export function clear(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // Swallowed for the same reason as read.
  }
}

/** The folder the explorer shows: the pin when there is one, else the current tab's project. */
export function explorerRootOf(pin: string | null, current: string | null): string | null {
  return pin ?? current
}

/** One spelling for comparing, as GitPicker's `norm`: forward slashes, no trailing slash, case folded per platform. */
const norm = (p: string, platform: string): string => foldPathCase(p.replace(/\\/g, '/').replace(/\/+$/, ''), platform)

export function samePath(a: string | null, b: string | null, platform: string): boolean {
  return a !== null && b !== null && norm(a, platform) === norm(b, platform)
}

/** The open tabs' project folders for the picker's menu: each once in first-seen order, never the current one. */
export function tabProjects(roots: Array<string | null | undefined>, current: string | null, platform: string): string[] {
  const seen = new Set<string>()
  if (current !== null) seen.add(norm(current, platform))
  const out: string[] = []
  for (const root of roots) {
    if (!root) continue
    const key = norm(root, platform)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(root)
  }
  return out
}

/** What a run asked on a pinned folder's file does once the active tab changes: it waits for its file's own tab
 *  (App's openFile activates that tab at once), runs when that tab is active and is dropped when any other is, so it
 *  never fires later on an unrelated switch. Keyed on the tab, not the project: a file already open as a tab of an
 *  enclosing project activates that tab, whose project still holds the file, and the run must not vanish. */
export function pendingRunAction(
  pending: { tabId: string; filePath: string } | null,
  activeTabId: string | null
): 'run' | 'drop' | 'wait' {
  if (pending === null) return 'wait'
  return activeTabId === pending.tabId ? 'run' : 'drop'
}

/** The project a file the explorer opens, runs or acts on belongs to: the current project when every path lies within
 *  it, as before the pin, whether the pin lies inside the project or the project inside the pin; else the explorer's
 *  root (a pinned folder's file outside the project). Containment by folderLink's rule, for the reason revealKeepsPin
 *  gives. */
export function explorerProjectOf(paths: readonly string[], root: string | null, current: string | null): string | null {
  if (current !== null && paths.length > 0 && paths.every((p) => folderLinkAction(p, current).kind === 'explorer')) return current
  return root
}

/** The current project to watch beside the explorer's root, or null when that root already covers it (equal counts as
 *  covered). main's explorer watcher follows the explorer's root, and its change stream also keeps the project's open
 *  tabs, run seeds and Git panel up to date, so a pin elsewhere must not leave the project unwatched. Containment by
 *  folderLink's rule, for the reason revealKeepsPin gives. */
export function projectToWatch(root: string | null, project: string | null): string | null {
  if (root === null || project === null) return null
  return folderLinkAction(project, root).kind === 'explorer' ? null : project
}

/** Whether revealing `folder` (a terminal link) can happen inside the pinned folder, so the pin stays. Uses
 *  folderLink's rule (Windows case, a root's trailing separator) because the renderer cannot import core/files/tree.
 *  It is the terminal folder links' rule (folderLink.ts), so a reveal and a folder link agree on what lies under the pin;
 *  it decides Windows case from the path's own spelling, not from a platform argument. */
export function revealKeepsPin(pin: string, folder: string): boolean {
  return folderLinkAction(folder, pin).kind === 'explorer'
}
