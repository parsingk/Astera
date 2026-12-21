/** The explorer's tree on a server project (remote workspace screens design §2.4): folders listed one at a time by
 *  `files-list`, keyed by their path relative to the project (`''` the top), written with `/`. What a folder last held
 *  stays while its Runtime cannot be reached; a folder the server no longer has drops its rows. */
import type { ChangedFile } from '../../../core/git/changedFile'
import { joinRel } from './serverPath'
import type { ServerAnswer, ServerEntry, ServerFailure } from './serverSource'

/** `stamp`: the listing's fingerprint, what the waiting watch compares (server file operations design). */
export type ServerDir = { entries?: ServerEntry[]; truncated?: boolean; error?: ServerFailure; stamp?: string }
export type ServerTree = { dirs: Readonly<Record<string, ServerDir>>; expanded: ReadonlySet<string> }
/** A row of the tree: a file, a folder, or one muted note under a folder that could not be listed or was cut (review
 *  M10), its rel noteRel(folder), never selected. */
export type ServerRow = {
  rel: string
  name: string
  depth: number
  kind: 'file' | 'dir' | 'note'
  outside: boolean
  note?: 'failed' | 'cut'
  /** For a cut listing: how many entries are shown. */
  count?: number
}
export type ServerKey = 'up' | 'down' | 'home' | 'end' | 'pageUp' | 'pageDown' | 'left' | 'right' | 'enter'
export type ChangeLetter = 'A' | 'M' | 'D' | 'R'

export const emptyServerTree = (): ServerTree => ({ dirs: {}, expanded: new Set() })

/** The tree with one folder's answer: its entries, or on a failure the reason, keeping the entries an offline one leaves. */
export function withListing(t: ServerTree, dir: string, a: ServerAnswer<{ entries: ServerEntry[]; truncated: boolean; stamp?: string }>): ServerTree {
  const prev = t.dirs[dir]
  const next: ServerDir = a.ok
    ? { entries: a.value.entries, truncated: a.value.truncated, ...(a.value.stamp !== undefined ? { stamp: a.value.stamp } : {}) }
    : a.failure.offline
      ? { ...prev, error: a.failure }
      : { error: a.failure }
  return { ...t, dirs: { ...t.dirs, [dir]: next } }
}

/** The tree with `dir` opened or closed. */
export function toggled(t: ServerTree, dir: string): ServerTree {
  const expanded = new Set(t.expanded)
  if (expanded.has(dir)) expanded.delete(dir)
  else expanded.add(dir)
  return { ...t, expanded }
}

const kindOf = (e: ServerEntry): 'file' | 'dir' => (e.kind === 'link' ? (e.target ?? 'file') : e.kind)

/** A note row's key: a NUL cannot be in a path, so it never equals a listed file's, `#note` included (final review m11). */
export const noteRel = (dir: string): string => `\u0000note:${dir}`

/** The rows to draw, depth first: folders first in each folder, then the rest in the server's order. An open
 *  subfolder whose listing was refused gets one `failed` note; a cut listing ends with one `cut` note. An offline
 *  folder keeps its rows and gets none: the banner says the link is down. */
export function rowsOf(t: ServerTree): ServerRow[] {
  const out: ServerRow[] = []
  const note = (dir: string, depth: number, kind: 'failed' | 'cut', count?: number): void =>
    void out.push({ rel: noteRel(dir), name: '', depth, kind: 'note', outside: false, note: kind, ...(count !== undefined ? { count } : {}) })
  const walk = (dir: string, depth: number): void => {
    const listed = t.dirs[dir]
    const entries = listed?.entries ?? []
    if (dir !== '' && listed?.error && !listed.error.offline && !listed.entries) return note(dir, depth, 'failed')
    const ordered = [...entries.filter((e) => kindOf(e) === 'dir'), ...entries.filter((e) => kindOf(e) !== 'dir')]
    for (const e of ordered) {
      const rel = joinRel(dir, e.name)
      const kind = kindOf(e)
      out.push({ rel, name: e.name, depth, kind, outside: e.outside === true })
      if (kind === 'dir' && t.expanded.has(rel)) walk(rel, depth + 1)
    }
    if (listed?.truncated) note(dir, depth, 'cut', entries.length)
  }
  walk('', 0)
  return out
}

/** The selection after a key (review M10), over the file and folder rows only: arrows, Home, End and pages move it;
 *  Right opens a closed folder or steps into an open one; Left closes an open folder or goes to the parent; Enter opens
 *  a file or toggles a folder. A selection that left the tree (or none) starts at the top (End at the bottom). */
export function moveServerSelection(
  rows: ReadonlyArray<ServerRow>,
  selected: string | null,
  key: ServerKey,
  expanded: ReadonlySet<string>,
  page: number
): { selected: string | null; toggle?: string; open?: string } {
  const nav = rows.filter((r) => r.kind !== 'note')
  if (nav.length === 0) return { selected: null }
  const i = nav.findIndex((r) => r.rel === selected)
  if (i === -1) return { selected: (key === 'end' ? nav[nav.length - 1] : nav[0]).rel }
  const row = nav[i]
  const at = (n: number): { selected: string } => ({ selected: nav[Math.max(0, Math.min(nav.length - 1, n))].rel })
  switch (key) {
    case 'up':
      return at(i - 1)
    case 'down':
      return at(i + 1)
    case 'home':
      return at(0)
    case 'end':
      return at(nav.length - 1)
    case 'pageUp':
      return at(i - page)
    case 'pageDown':
      return at(i + page)
    case 'enter':
      return row.kind === 'dir' ? { selected: row.rel, toggle: row.rel } : { selected: row.rel, open: row.rel }
    case 'right': {
      if (row.kind !== 'dir') return { selected: row.rel }
      if (!expanded.has(row.rel)) return { selected: row.rel, toggle: row.rel }
      const child = nav[i + 1]
      return { selected: child && child.depth > row.depth ? child.rel : row.rel }
    }
    case 'left': {
      if (row.kind === 'dir' && expanded.has(row.rel)) return { selected: row.rel, toggle: row.rel }
      for (let j = i - 1; j >= 0; j--) if (nav[j].depth < row.depth) return { selected: nav[j].rel }
      return { selected: row.rel }
    }
  }
}

/** The folders a refresh lists again: the top and every open one. */
export const foldersToRefresh = (t: ServerTree): string[] => ['', ...[...t.expanded].filter((d) => d !== '')]

/** The folders the waiting watch is sent: the top and each opened folder, with the stamp of its last listing. A folder
 *  not listed yet, or one whose listing was refused, is sent as missing (null): the server answers at once if it is
 *  there, and the explorer lists it. */
export const watchedDirs = (t: ServerTree): Array<{ path: string; stamp: string | null }> =>
  foldersToRefresh(t).map((path) => ({ path, stamp: t.dirs[path]?.stamp ?? null }))

const LETTER: Record<ChangedFile['status'], ChangeLetter> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' }

/** Each changed file's letter by its path, and each folder's count of changes below it, as the local explorer shows. */
export function changeMarks(files: ReadonlyArray<ChangedFile>): { files: Record<string, ChangeLetter>; folders: Record<string, number> } {
  const marks: Record<string, ChangeLetter> = {}
  const folders: Record<string, number> = {}
  for (const f of files) {
    marks[f.path] = LETTER[f.status]
    const parts = f.path.split('/')
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join('/')
      folders[d] = (folders[d] ?? 0) + 1
    }
  }
  return { files: marks, folders }
}
