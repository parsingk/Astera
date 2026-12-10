import { describe, it, expect } from 'vitest'
import { layoutGraph } from '../../../core/git/graph'
import type { GitCommitRow, GitStatusEntry, GitStatusSummary } from '../../../core/git/panelTypes'
import { GIT_ROW_H, blameRows, clickSelection, compareOf, dotsGraph, graphColumnWidth, appendPage, commitDate, emptyHistory, batchHasFile, batchTouches, initialTarget, scopeForTip, runningIn, nextRunning, scrollToShow, selectionAfterReload, stashAfterReload, stashOnlyUntracked, unstagePaths, visibleRange, workingLane, workingLists } from './gitPanelModel'

const row = (hash: string, parents: string[]): GitCommitRow => ({ hash, parents, author: 'a', email: 'a@x', time: 0, subject: hash, refs: [] })

describe('visibleRange', () => {
  it('visibleRange draws only the rows in view', () => {
    expect(GIT_ROW_H).toBe(26)
    expect(visibleRange(26_000, 260, 10_000)).toEqual({ start: 990, end: 1020 })
    expect(visibleRange(0, 260, 5)).toEqual({ start: 0, end: 5 })
  })
})

// The screen check: a branch clicked in the sidebar landed on the list's last visible line. A jump (a branch, a tag, a
// parent) puts the row in the middle; the arrow keys keep scrolling only as far as the row needs.
describe('scrollToShow', () => {
  it('leaves the list where it is when the row is already in view', () => {
    expect(scrollToShow(5, 0, 260, 'nearest')).toBe(0)
    expect(scrollToShow(5, 0, 260, 'center')).toBe(0)
  })
  it('scrolls only as far as the row needs for the arrow keys', () => {
    expect(scrollToShow(20, 0, 260, 'nearest')).toBe(21 * 26 - 260)
    expect(scrollToShow(2, 26 * 10, 260, 'nearest')).toBe(2 * 26)
  })
  it('puts a jumped-to row in the middle of the list', () => {
    expect(scrollToShow(100, 0, 260, 'center')).toBe(100 * 26 + 13 - 130)
    expect(scrollToShow(3, 26 * 50, 260, 'center')).toBe(0)
  })
})

describe('appendPage', () => {
  it('appendPage lays out across pages like one layout', () => {
    const all = [row('e', ['d', 'c']), row('d', ['b']), row('c', ['b']), row('b', ['a']), row('a', [])]
    const one = layoutGraph(all).rows
    const s1 = appendPage(emptyHistory(), { rows: all.slice(0, 2), more: true })
    const s2 = appendPage(s1, { rows: all.slice(2), more: false })
    expect(s2.graph).toEqual(one)
    expect(s2.rows.map((r) => r.hash)).toEqual(['e', 'd', 'c', 'b', 'a'])
    expect(s2.more).toBe(false)
    expect(s2.loading).toBe(false)
  })
})

describe('selectionAfterReload', () => {
  it('selectionAfterReload keeps a hash still there and drops a gone one', () => {
    const rows = [row('a', []), row('b', ['a'])]
    expect(selectionAfterReload(rows, 'b')).toBe('b')
    expect(selectionAfterReload(rows, 'z')).toBeNull()
    expect(selectionAfterReload(rows, null)).toBeNull()
  })
})

describe('batchTouches', () => {
  const batch = (...paths: string[]) => ({ parents: [], changes: paths.map((p) => ({ path: p, kind: 'change' as const })) })
  it('says whether a file change is inside the work tree, folding case on win32', () => {
    expect(batchTouches('C:\\repo', batch('C:\\repo\\src\\a.ts'), 'win32')).toBe(true)
    expect(batchTouches('c:/Repo', batch('C:\\REPO\\b.txt'), 'win32')).toBe(true)
    expect(batchTouches('C:\\repo', batch('C:\\repo-other\\a.ts'), 'win32')).toBe(false)
    expect(batchTouches('/home/u/repo', batch('/home/u/Repo/a.ts'), 'linux')).toBe(false)
    expect(batchTouches('/home/u/repo', batch('/home/u/repo/a.ts'), 'linux')).toBe(true)
  })
})

describe('batchHasFile', () => {
  const batch = (...paths: string[]) => ({ parents: [], changes: paths.map((p) => ({ path: p, kind: 'change' as const })) })
  it('says whether a change is the file itself, by its path in the work tree', () => {
    expect(batchHasFile('C:\\repo', 'src/a.ts', batch('C:\\repo\\src\\a.ts'), 'win32')).toBe(true)
    expect(batchHasFile('c:/Repo/', 'src/A.ts', batch('C:\\REPO\\src\\a.ts'), 'win32')).toBe(true)
    expect(batchHasFile('C:\\repo', 'src/a.ts', batch('C:\\repo\\src\\b.ts', 'C:\\repo\\dist\\a.ts'), 'win32')).toBe(false)
    expect(batchHasFile('/home/u/repo', 'a.ts', batch('/home/u/repo/a.ts'), 'linux')).toBe(true)
    expect(batchHasFile('/home/u/repo', 'a.ts', batch('/home/u/repo/A.ts'), 'linux')).toBe(false)
  })
})

describe('scopeForTip', () => {
  it('switches to all branches for a tip the current branch has not shown, so the click never pages the whole history for nothing', () => {
    const rows = [row('a', []), row('b', ['a'])]
    expect(scopeForTip('current', rows, 'b')).toBe('current')
    expect(scopeForTip('current', rows, 'z')).toBe('all')
    expect(scopeForTip('all', rows, 'z')).toBe('all')
  })
})

describe('initialTarget', () => {
  const opened = [
    { root: '/gone', missing: true, unreachable: false },
    { root: '/other', missing: false, unreachable: false },
    { root: '/third', missing: false, unreachable: false }
  ]
  it('shows the project repository first', () => {
    expect(initialTarget({ projectRepo: { root: '/p' }, opened })).toEqual({ kind: 'repo', root: '/p', source: 'project' })
  })
  it('without a project, opens the most recently used opened repository that is still there', () => {
    expect(initialTarget({ projectRepo: null, opened })).toEqual({ kind: 'repo', root: '/other', source: 'opened' })
  })
  it('without anything to show, shows none', () => {
    expect(initialTarget({ projectRepo: null, opened: [] })).toEqual({ kind: 'none' })
    expect(initialTarget({ projectRepo: null, opened: [{ root: '/gone', missing: true, unreachable: false }] })).toEqual({ kind: 'none' })
    expect(initialTarget({ projectRepo: null, opened: [{ root: '/nas', missing: false, unreachable: true }, { root: '/ok', missing: false, unreachable: false }] })).toEqual({ kind: 'repo', root: '/ok', source: 'opened' })
  })
  it('says so for a project that is not a repository', () => {
    expect(initialTarget({ projectRepo: { notRepo: true }, opened })).toEqual({ kind: 'notRepo' })
  })
})

// Git panel design §4: the uncommitted row's dashed line runs to HEAD in a lane no row between them draws in.
describe('workingLane', () => {
  it('uses HEAD\'s own lane when HEAD is the first row, else the first lane free in every row above HEAD', () => {
    const g = layoutGraph([row('x', ['b']), row('h', ['b']), row('b', [])]).rows
    expect(workingLane(g, 0)).toBe(g[0].lane)
    expect(workingLane(g, 1)).toBe(g[0].width)
    expect(workingLane(g, -1)).toBe(0)
  })
})

describe('graphColumnWidth', () => {
  it('fits the lanes on its own, from 56 to 220px', () => {
    expect(graphColumnWidth(30, null)).toBe(56)
    expect(graphColumnWidth(140, null)).toBe(140)
    expect(graphColumnWidth(400, null)).toBe(220)
  })
  it('takes the width the person dragged, from 56 to 640px, whatever the lanes need', () => {
    expect(graphColumnWidth(30, 400)).toBe(400)
    expect(graphColumnWidth(400, 300)).toBe(300)
    expect(graphColumnWidth(30, 9000)).toBe(640)
    expect(graphColumnWidth(30, 10)).toBe(56)
  })
})

describe('commitDate', () => {
  it('shows month, day and time this year, and the full date before', () => {
    const now = new Date(2026, 11, 9, 12, 0).getTime()
    expect(commitDate(new Date(2026, 1, 3, 7, 5).getTime() / 1000, now)).toBe('02-03 07:05')
    expect(commitDate(new Date(2025, 11, 31, 23, 0).getTime() / 1000, now)).toBe('2025-12-31')
  })
})

describe('workingLists', () => {
  const summary = (entries: GitStatusEntry[]): GitStatusSummary => ({ branch: 'main', head: 'abc', upstream: null, ahead: null, behind: null, entries, total: entries.length })
  it('puts a partly staged file in both lists and a conflicted one only among the conflicts', () => {
    const both: GitStatusEntry = { path: 'a.ts', index: 'modified', worktree: 'modified' }
    const staged: GitStatusEntry = { path: 'b.ts', index: 'added', worktree: null }
    const loose: GitStatusEntry = { path: 'c.ts', index: null, worktree: 'untracked' }
    const clash: GitStatusEntry = { path: 'd.ts', index: 'conflicted', worktree: 'conflicted' }
    expect(workingLists(summary([both, staged, loose, clash]))).toEqual({ staged: [both, staged], unstaged: [both, loose], conflicted: [clash] })
  })
})

describe('unstagePaths', () => {
  it('gives both paths of a rename or copy, so the old name comes back to the index too', () => {
    expect(unstagePaths({ path: 'new.ts', oldPath: 'old.ts', index: 'renamed', worktree: null })).toEqual(['old.ts', 'new.ts'])
    expect(unstagePaths({ path: 'a.ts', index: 'modified', worktree: null })).toEqual(['a.ts'])
  })
})

describe('nextRunning and runningIn', () => {
  it("keeps each repository's write until that repository's own write ends", () => {
    let s = nextRunning([], { root: 'C:/a', kind: 'commit' }, 'win32')
    s = nextRunning(s, { root: 'C:/b', kind: 'stage' }, 'win32')
    s = nextRunning(s, { root: 'C:/b', kind: null }, 'win32')
    expect(runningIn(s, 'c:\\A\\', 'win32')).toBe('commit')
    expect(runningIn(s, 'C:/b', 'win32')).toBe(null)
    s = nextRunning(s, { root: 'c:/A', kind: null }, 'win32')
    expect(runningIn(s, 'C:/a', 'win32')).toBe(null)
  })
})

describe('stashAfterReload', () => {
  const H1 = '1'.repeat(40)
  const H2 = '2'.repeat(40)
  it('keeps a stash selection by hash and takes its new ref', () => {
    const list = [{ ref: 'stash@{0}', hash: H2, message: 'b' }, { ref: 'stash@{1}', hash: H1, message: 'a' }]
    expect(stashAfterReload(list, { kind: 'stash', ref: 'stash@{0}', hash: H1 })).toEqual({ kind: 'stash', ref: 'stash@{1}', hash: H1 })
  })
  it('says gone for a stash selection whose stash was dropped', () => {
    expect(stashAfterReload([{ ref: 'stash@{0}', hash: H2, message: 'b' }], { kind: 'stash', ref: 'stash@{0}', hash: H1 })).toBe('gone')
  })
  it('leaves a commit or working selection as it is', () => {
    expect(stashAfterReload([], { kind: 'commit', hash: H1 })).toEqual({ kind: 'commit', hash: H1 })
    expect(stashAfterReload([], { kind: 'working' })).toEqual({ kind: 'working' })
    expect(stashAfterReload([], null)).toBe(null)
  })
})

describe('stashOnlyUntracked', () => {
  const summary = (entries: GitStatusEntry[], total = entries.length): GitStatusSummary => ({ branch: 'main', head: 'abc', upstream: null, ahead: null, behind: null, entries, total })
  const loose = (p: string): GitStatusEntry => ({ path: p, index: null, worktree: 'untracked' })
  it('tells only untracked changes from a cut list or a tracked change', () => {
    expect(stashOnlyUntracked(summary([loose('a'), loose('b')]))).toBe(true)
    expect(stashOnlyUntracked(summary([loose('a'), { path: 'c', index: null, worktree: 'modified' }]))).toBe(false)
    expect(stashOnlyUntracked(summary([loose('a')], 2))).toBe(false)
    expect(stashOnlyUntracked(summary([]))).toBe(false)
  })
})

describe('compareOf', () => {
  const rows = ['h0', 'h1', 'h2'].map((hash) => ({ hash, parents: [], author: 'a', email: 'e', time: 0, subject: hash, refs: [] }))
  it('puts the lower row (the older) first, whichever was picked first', () => {
    expect(compareOf(rows, 'h0', 'h2')).toEqual({ kind: 'compare', from: 'h2', to: 'h0' })
    expect(compareOf(rows, 'h2', 'h0')).toEqual({ kind: 'compare', from: 'h2', to: 'h0' })
  })
})

describe('clickSelection', () => {
  const rows = ['h0', 'h1', 'h2'].map((hash) => ({ hash, parents: [], author: 'a', email: 'e', time: 0, subject: hash, refs: [] }))
  it('selects the commit on a plain click, and on a Ctrl click compares it with the one selected', () => {
    expect(clickSelection({ kind: 'commit', hash: 'h0' }, 'h1', rows, false)).toEqual({ kind: 'commit', hash: 'h1' })
    expect(clickSelection({ kind: 'commit', hash: 'h0' }, 'h1', rows, true)).toEqual({ kind: 'compare', from: 'h1', to: 'h0' })
  })
  it('selects the commit alone on a Ctrl click on the same one, from a compare, or from nothing comparable', () => {
    expect(clickSelection({ kind: 'commit', hash: 'h1' }, 'h1', rows, true)).toEqual({ kind: 'commit', hash: 'h1' })
    expect(clickSelection({ kind: 'compare', from: 'h2', to: 'h0' }, 'h1', rows, true)).toEqual({ kind: 'commit', hash: 'h1' })
    expect(clickSelection({ kind: 'working' }, 'h1', rows, true)).toEqual({ kind: 'commit', hash: 'h1' })
    expect(clickSelection({ kind: 'stash', ref: 'stash@{0}', hash: 'h9' }, 'h1', rows, true)).toEqual({ kind: 'commit', hash: 'h1' })
    expect(clickSelection(null, 'h1', rows, true)).toEqual({ kind: 'commit', hash: 'h1' })
  })
})

describe('dotsGraph', () => {
  it('draws one dot per row in the first lane, with no lines', () => {
    expect(dotsGraph(2)).toEqual([
      { lane: 0, color: 0, up: [], down: [], width: 1 },
      { lane: 0, color: 0, up: [], down: [], width: 1 },
    ])
  })
})

describe('blameRows', () => {
  it('marks the first line of each run from one commit, not committed lines counting as one', () => {
    const A = 'a'.repeat(40)
    const B = 'b'.repeat(40)
    const rows = blameRows([
      { hash: A, text: 'x' },
      { hash: A, text: 'y' },
      { hash: null, text: 'z' },
      { hash: null, text: 'w' },
      { hash: B, text: 'v' },
      { hash: A, text: 'u' }
    ])
    expect(rows.map((r) => r.first)).toEqual([true, false, true, false, true, true])
    expect(rows[2]).toEqual({ hash: null, text: 'z', first: true })
  })
})

describe('visibleRange with a row height', () => {
  it('counts rows of the height given', () => {
    expect(visibleRange(0, 100, 50, 0, 20)).toEqual({ start: 0, end: 5 })
    expect(visibleRange(200, 100, 50, 0, 20)).toEqual({ start: 10, end: 15 })
    expect(visibleRange(0, 2 * GIT_ROW_H, 50, 0)).toEqual({ start: 0, end: 2 })
  })
})
