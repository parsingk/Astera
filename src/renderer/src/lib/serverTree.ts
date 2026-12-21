/** The explorer's tree on a server project (remote workspace screens design §2.4): folders listed one at a time by
 *  `files-list`, keyed by their path relative to the project (`''` the top), written with `/`. What a folder last held
 *  stays while its Runtime cannot be reached; a folder the server no longer has drops its rows. */
import type { ChangedFile } from '../../../core/git/changedFile'
import { joinRel } from './serverPath'
import type { ServerAnswer, ServerEntry, ServerFailure } from './serverSource'

export type ServerDir = { entries?: ServerEntry[]; truncated?: boolean; error?: ServerFailure }
export type ServerTree = { dirs: Readonly<Record<string, ServerDir>>; expanded: ReadonlySet<string> }
export type ServerRow = { rel: string; name: string; depth: number; kind: 'file' | 'dir'; outside: boolean }
export type ChangeLetter = 'A' | 'M' | 'D' | 'R'

export const emptyServerTree = (): ServerTree => ({ dirs: {}, expanded: new Set() })

/** The tree with one folder's answer: its entries, or on a failure the reason, keeping the entries an offline one leaves. */
export function withListing(t: ServerTree, dir: string, a: ServerAnswer<{ entries: ServerEntry[]; truncated: boolean }>): ServerTree {
  const prev = t.dirs[dir]
  const next: ServerDir = a.ok
    ? { entries: a.value.entries, truncated: a.value.truncated }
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

/** The rows to draw, depth first: folders first in each folder, then the rest in the server's order. */
export function rowsOf(t: ServerTree): ServerRow[] {
  const out: ServerRow[] = []
  const walk = (dir: string, depth: number): void => {
    const entries = t.dirs[dir]?.entries ?? []
    const ordered = [...entries.filter((e) => kindOf(e) === 'dir'), ...entries.filter((e) => kindOf(e) !== 'dir')]
    for (const e of ordered) {
      const rel = joinRel(dir, e.name)
      const kind = kindOf(e)
      out.push({ rel, name: e.name, depth, kind, outside: e.outside === true })
      if (kind === 'dir' && t.expanded.has(rel)) walk(rel, depth + 1)
    }
  }
  walk('', 0)
  return out
}

/** The folders a refresh lists again: the top and every open one. */
export const foldersToRefresh = (t: ServerTree): string[] => ['', ...[...t.expanded].filter((d) => d !== '')]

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
