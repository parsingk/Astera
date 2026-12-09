// The Git panel's state that is not drawing (git panel design §2 to §4): which rows of the graph are in view, history
// pages laid out one after another, the selection kept across a reload, and which repository the panel opens on.
import { layoutGraph, type GraphRow, type LaneState } from '../../../core/git/graph'
import type { GitBlameLine, GitCommitRow, GitLogPage, GitStash, GitStatusEntry, GitStatusSummary, GitWriteEvent, GitWriteKind, OpenedRepo } from '../../../core/git/panelTypes'
import type { FileChangeBatch } from '../../../core/files/changeBatch'
import { foldPathCase } from '../../../core/files/paths'
import type { ProjectRepo } from '../hooks/useProjectRepo'

/** One row of the graph table, in px. */
export const GIT_ROW_H = 26

/** The rows to draw for a scroll position: those in view and `overscan` more on each side. rowH: the graph's row unless
 *  another list (the blame tab's) draws shorter ones. */
export function visibleRange(scrollTop: number, viewportH: number, total: number, overscan = 10, rowH = GIT_ROW_H): { start: number; end: number } {
  const first = Math.floor(Math.max(0, scrollTop) / rowH)
  const count = Math.ceil(Math.max(0, viewportH) / rowH)
  return { start: Math.min(total, Math.max(0, first - overscan)), end: Math.min(total, first + count + overscan) }
}

/** The scroll position that shows row `index`: unchanged when it is in view already; else as little scrolling as the
 *  row needs ('nearest', the arrow keys) or the row in the middle ('center', a jump to a branch, tag or parent). */
export function scrollToShow(index: number, scrollTop: number, viewportH: number, mode: 'nearest' | 'center'): number {
  const top = index * GIT_ROW_H
  if (top >= scrollTop && top + GIT_ROW_H <= scrollTop + viewportH) return scrollTop
  if (mode === 'center') return Math.max(0, top + GIT_ROW_H / 2 - viewportH / 2)
  return top < scrollTop ? top : top + GIT_ROW_H - viewportH
}

export interface HistoryState {
  rows: GitCommitRow[]
  graph: GraphRow[]
  lanes: LaneState | undefined
  /** Another page follows. */
  more: boolean
  /** A page is being read. */
  loading: boolean
}

export const emptyHistory = (): HistoryState => ({ rows: [], graph: [], lanes: undefined, more: true, loading: false })

/** A page after the rows already there, laid out from where the last page's lanes stopped. */
export function appendPage(s: HistoryState, page: GitLogPage): HistoryState {
  const laid = layoutGraph(page.rows, s.lanes)
  return { rows: [...s.rows, ...page.rows], graph: [...s.graph, ...laid.rows], lanes: laid.state, more: page.more, loading: false }
}

/** The selected commit after the history was read again: kept while it is still there. */
export function selectionAfterReload(rows: GitCommitRow[], prev: string | null): string | null {
  return prev !== null && rows.some((r) => r.hash === prev) ? prev : null
}

/** What the panel has selected: the uncommitted row, a commit, a stash in the sidebar (design §10), which marks no
 *  graph row, or two commits compared, the older first (from) as the graph shows them. */
export type GitSelection =
  | { kind: 'working' }
  | { kind: 'commit'; hash: string }
  | { kind: 'stash'; ref: string; hash: string }
  | { kind: 'compare'; from: string; to: string }

/** Two commits compared (design §10): the lower row in the graph, the older, is `from`, whichever was picked first, so
 *  the diff never runs backwards. A commit the rows do not hold counts as the older. */
export function compareOf(rows: readonly GitCommitRow[], a: string, b: string): GitSelection {
  const at = (h: string): number => {
    const i = rows.findIndex((r) => r.hash === h)
    return i < 0 ? Number.MAX_SAFE_INTEGER : i
  }
  return at(a) >= at(b) ? { kind: 'compare', from: a, to: b } : { kind: 'compare', from: b, to: a }
}

/** A click on a commit row: that commit; with Ctrl or Cmd (`mod`) while another commit is selected, the two compared.
 *  From a compare a Ctrl click starts again with the clicked commit alone. */
export function clickSelection(cur: GitSelection | null, hash: string, rows: readonly GitCommitRow[], mod: boolean): GitSelection {
  return mod && cur?.kind === 'commit' && cur.hash !== hash ? compareOf(rows, cur.hash, hash) : { kind: 'commit', hash }
}

/** The graph a search or a file history draws: one dot per row in the first lane, no lines, as its rows are not one
 *  history (design §10). */
export function dotsGraph(n: number): GraphRow[] {
  return Array.from({ length: n }, () => ({ lane: 0, color: 0, up: [], down: [], width: 1 }))
}

/** A stash selection after the stashes were read again: stash@{n} shifts as stashes are saved and dropped, so it is
 *  kept by its hash and takes the ref that hash has now; 'gone' when the stash is no longer listed. Any other selection
 *  comes back as it is. */
export function stashAfterReload(stashes: readonly GitStash[], sel: GitSelection | null): GitSelection | null | 'gone' {
  if (sel?.kind !== 'stash') return sel
  const now = stashes.find((s) => s.hash === sel.hash)
  if (!now) return 'gone'
  return now.ref === sel.ref ? sel : { kind: 'stash', ref: now.ref, hash: sel.hash }
}

/** Every changed file is untracked, counted from a list that was not cut: a stash then saves nothing unless it takes
 *  untracked files. */
export function stashOnlyUntracked(s: GitStatusSummary): boolean {
  return s.total > 0 && s.entries.length === s.total && s.entries.every((e) => e.index === null && e.worktree === 'untracked')
}

/** The uncommitted lists (design §7): a partly staged file is in both, a conflicted one only among the conflicts. */
export function workingLists(s: GitStatusSummary): { staged: GitStatusEntry[]; unstaged: GitStatusEntry[]; conflicted: GitStatusEntry[] } {
  const conflicted = s.entries.filter((e) => e.index === 'conflicted' || e.worktree === 'conflicted')
  const rest = s.entries.filter((e) => !conflicted.includes(e))
  return { staged: rest.filter((e) => e.index !== null), unstaged: rest.filter((e) => e.worktree !== null), conflicted }
}

/** What unstaging an entry names: a rename's or copy's old path too, so the old name comes back to the index. */
export function unstagePaths(e: GitStatusEntry): string[] {
  return e.oldPath !== undefined ? [e.oldPath, e.path] : [e.path]
}

const comparable = (p: string, platform?: string): string => foldPathCase(p.replace(/\\/g, '/').replace(/\/+$/, ''), platform)

/** Whether a file watcher batch changed something inside the work tree `root`: the file watcher sees the work tree's
 *  files (an agent's edits) where the git watcher sees only the git dir. */
export function batchTouches(root: string, batch: FileChangeBatch, platform?: string): boolean {
  const r = comparable(root, platform)
  return batch.changes.some((c) => {
    const p = comparable(c.path, platform)
    return p === r || p.startsWith(r + '/')
  })
}

/** Whether a file watcher batch changed the file `rel` (its path in the work tree `root`) itself: a blame reads one file,
 *  so a build writing elsewhere in the repository is no reason to read it again. */
export function batchHasFile(root: string, rel: string, batch: FileChangeBatch, platform?: string): boolean {
  const want = comparable(`${root.replace(/[\\/]+$/, '')}/${rel}`, platform)
  return batch.changes.some((c) => comparable(c.path, platform) === want)
}

/** The writes main runs, one per repository (`gitPanel:write`): a write that ends in one repository leaves another's. */
export type RunningWrites = { root: string; kind: GitWriteKind }[]

export function nextRunning(running: RunningWrites, e: GitWriteEvent, platform?: string): RunningWrites {
  const key = comparable(e.root, platform)
  const rest = running.filter((w) => comparable(w.root, platform) !== key)
  return e.kind === null ? rest : [...rest, { root: e.root, kind: e.kind }]
}

export function runningIn(running: RunningWrites, root: string, platform?: string): GitWriteKind | null {
  const key = comparable(root, platform)
  return running.find((w) => comparable(w.root, platform) === key)?.kind ?? null
}

/** The scope to look for a sidebar tip in. The current branch's history holds only what that branch reaches, so a tip
 *  it has not shown is looked for in all branches; otherwise the search pages to the end and finds nothing. */
export function scopeForTip(scope: 'all' | 'current', rows: GitCommitRow[], hash: string): 'all' | 'current' {
  return scope === 'current' && !rows.some((r) => r.hash === hash) ? 'all' : scope
}

/** The graph column's width bounds: on its own it fits its lanes up to `autoMax`; dragged, it goes up to `max`. */
export const GRAPH_W = { min: 56, autoMax: 220, max: 640 } as const

/** The graph column's width: the one the person dragged, else what the lanes need (`needed`), each within its bounds. */
export function graphColumnWidth(needed: number, chosen: number | null): number {
  const clamp = (w: number, hi: number): number => Math.max(GRAPH_W.min, Math.min(hi, Math.round(w)))
  return chosen !== null ? clamp(chosen, GRAPH_W.max) : clamp(needed, GRAPH_W.autoMax)
}

export type PanelTarget = { kind: 'repo'; root: string; source: 'project' | 'opened' } | { kind: 'notRepo' } | { kind: 'none' }

/** What the panel shows before the person picks: the project's repository; with no project, the most recently used
 *  opened repository whose folder is still there; a project that is not a repository says so. */
export function initialTarget(a: { projectRepo: ProjectRepo; opened: OpenedRepo[] }): PanelTarget {
  if (a.projectRepo !== null) return 'root' in a.projectRepo ? { kind: 'repo', root: a.projectRepo.root, source: 'project' } : { kind: 'notRepo' }
  const first = a.opened.find((r) => !r.missing && !r.unreachable)
  return first ? { kind: 'repo', root: first.root, source: 'opened' } : { kind: 'none' }
}

/** The lane the uncommitted row's node and its dashed line to HEAD (row `headIndex`, -1 when not read) take: HEAD's own
 *  lane when HEAD is the first row, else the first lane none of the rows above HEAD draws in. */
export function workingLane(graph: GraphRow[], headIndex: number): number {
  if (headIndex < 0) return 0
  if (headIndex === 0) return graph[0].lane
  let lane = 0
  for (let i = 0; i < headIndex; i++) lane = Math.max(lane, graph[i].width)
  return lane
}

const two = (n: number): string => String(n).padStart(2, '0')

/** A commit's date in the table: `MM-DD HH:mm` this year, `YYYY-MM-DD` before. `time` in seconds, `now` in ms. */
export function commitDate(time: number, now: number): string {
  const d = new Date(time * 1000)
  if (d.getFullYear() === new Date(now).getFullYear()) return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/** A blame's lines with where each run of lines from one commit starts: the tab writes the commit, author and date
 *  there only (design §10). Lines not committed yet make runs of their own. */
export function blameRows(lines: readonly GitBlameLine[]): { hash: string | null; text: string; first: boolean }[] {
  return lines.map((l, i) => ({ hash: l.hash, text: l.text, first: i === 0 || lines[i - 1].hash !== l.hash }))
}

/** What a blame tab asks of the Git panel (design §10): pick a commit, show the uncommitted changes, or open a file's
 *  history, in the blame's repository. */
export type GitPanelAskWanted = { root: string } & ({ kind: 'commit'; hash: string } | { kind: 'working' } | { kind: 'history'; path: string })
/** An ask as App holds it until the panel answers: n tells one click from the next. */
export type GitPanelAsk = GitPanelAskWanted & { n: number }
