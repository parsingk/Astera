// A server's language servers on the app's side (server language servers design §5.4, §5.5): the server files open in
// the editor (TypeScript, JavaScript and Python tabs, each once) go to that server by `lsp-open` whenever the set
// changes and after any failure or reconnect; one `lsp-problems` request waits there for their projects' problems, and
// its answer becomes the Problems list's rows for the server project the window shows. Rounds start at least 1.5 s
// apart, a failure backs off 10 s, and nothing is sent while the link is down or nobody can see the window. An empty set
// is sent once, so the server lets the files go, and the answer is forgotten.
import type { Diagnostic } from '../../../core/problems/diagnostic'
import type { LspNote, LspProblem, LspServerId, LspWhy } from '../../../core/lsp/model'
import { LSP_SERVERS, languageOf } from '../../../core/lsp/languages'
import type { ServerFileTab } from './serverFile'
import { WATCH_BACKOFF_MS, WATCH_ROUND_MS } from './serverWatch'

export type ServerLspFile = { project: string; path: string }

/** `lsp-problems`'s answer (host/lsp/serverCommands.ts): paths relative to their project, written with /. */
export type ServerLspAnswer = {
  cursor: number
  files: Array<{ project: string; path: string; server: LspServerId; producedAt: string; problems: LspProblem[]; skipped?: 'too-large'; stale?: 'changed' | 'missing' }>
  servers: Array<{ project: string; server: LspServerId; root: string; status: 'starting' | 'running' | 'stopped' | 'failed'; why?: LspWhy; reason?: string; notes?: LspNote[] }>
}

/** The files each Runtime's language servers should have open: its server tabs of a language they check, each once, a
 *  link out of the project left out. */
export function serverLspFiles(tabs: readonly ServerFileTab[]): Map<string, ServerLspFile[]> {
  const out = new Map<string, ServerLspFile[]>()
  const seen = new Set<string>()
  for (const t of tabs) {
    if (t.outside || languageOf(t.rel) === null) continue
    const key = `${t.runtimeId}\n${t.projectId}\n${t.rel}`
    if (seen.has(key)) continue
    seen.add(key)
    const list = out.get(t.runtimeId) ?? []
    list.push({ project: t.projectId, path: t.rel })
    out.set(t.runtimeId, list)
  }
  return out
}

const keyOf = (files: readonly ServerLspFile[]): string =>
  JSON.stringify(files.map((f) => `${f.project}\n${f.path}`).sort())

export interface ServerLspLoop {
  stop(): void
  /** The open set changed: it goes now, not after the waiting request. */
  changed(): void
  /** The person asked (the Problems tab's refresh): the set again and the rows at once (final review M7). */
  refresh(): void
}

export function createServerLspLoop(o: {
  /** `lsp-open` with the whole set; false when it failed. */
  open(files: ServerLspFile[]): Promise<boolean>
  /** `lsp-problems`, waiting up to 25 s past `cursor`; null when it failed. */
  problems(cursor: number | undefined): Promise<ServerLspAnswer | null>
  files(): ServerLspFile[]
  linkUp(): boolean
  /** True while nobody can see the window: nothing is sent. */
  paused(): boolean
  /** The latest answer, or null once the set emptied (forget this server's rows). */
  onAnswer(a: ServerLspAnswer | null): void
  sleep(ms: number): Promise<void>
  now(): number
}): ServerLspLoop {
  let stopped = false
  /** The set the server last took, or null when it must be sent again (first round, a failure, a reconnect). */
  let sent: string | null = null
  let cursor: number | undefined
  /** Moves on with each set the server took: an answer to a request made before it does not take its cursor (M8). */
  let epoch = 0
  let forgotten = false
  let opening: Promise<boolean> = Promise.resolve(true)

  /** Sends the set if it differs from what the server took, one send at a time. */
  const sendSet = (): Promise<boolean> => {
    opening = opening.then(async () => {
      const files = o.files()
      const key = keyOf(files)
      if (key === sent) return true
      const ok = await o.open(files)
      if (!ok) {
        sent = null
        return false
      }
      sent = key
      // The next answer comes at once, with the new set's projects
      cursor = undefined
      epoch += 1
      return true
    })
    return opening
  }

  const run = async (): Promise<void> => {
    let lastStart = Number.NEGATIVE_INFINITY
    while (!stopped) {
      if (!o.linkUp() || o.paused()) {
        // The server may have let the set lapse meanwhile: it goes again when the link is back
        sent = null
        await o.sleep(WATCH_ROUND_MS)
        continue
      }
      const gap = lastStart + WATCH_ROUND_MS - o.now()
      if (gap > 0) {
        await o.sleep(gap)
        if (stopped) break
        continue
      }
      lastStart = o.now()
      if (!(await sendSet())) {
        await o.sleep(WATCH_BACKOFF_MS)
        continue
      }
      if (stopped) break
      if (o.files().length === 0) {
        if (!forgotten) o.onAnswer(null)
        forgotten = true
        await o.sleep(WATCH_ROUND_MS)
        continue
      }
      forgotten = false
      const asked = epoch
      const a = await o.problems(cursor)
      if (stopped) break
      if (a === null) {
        sent = null
        cursor = undefined
        await o.sleep(WATCH_BACKOFF_MS)
        continue
      }
      if (asked === epoch) cursor = a.cursor
      o.onAnswer(a)
    }
  }
  void run()
  return {
    stop: () => {
      stopped = true
    },
    changed: () => {
      if (stopped || !o.linkUp() || o.paused()) return
      void sendSet()
    },
    refresh: () => {
      if (stopped || !o.linkUp() || o.paused()) return
      // The set goes again (the server may have let it lapse), and the rows are read now, beside a request still waiting
      sent = null
      void sendSet().then(async (ok) => {
        if (!ok || stopped || o.files().length === 0) return
        const a = await o.problems(undefined)
        if (a !== null && !stopped) o.onAnswer(a)
      })
    }
  }
}

/** The rows of one server project, as the local list shows a project's: a note per server not checking it and per
 *  server that cannot see changes made outside Astera, a note per file too large, and a row per problem. Paths are the
 *  server's, absolute (the project's path and the relative one), so the list shows them relative to the project. */
export function serverProblemRows(a: ServerLspAnswer, project: { id: string; path: string }): Diagnostic[] {
  const at = (rel: string): string => `${project.path.replace(/[\\/]+$/, '')}/${rel}`
  const source = (server: LspServerId): Diagnostic['source'] => ({ kind: 'lsp', id: server, label: LSP_SERVERS[server].title })
  const servers = a.servers.filter((s) => s.project === project.id)
  const files = a.files.filter((f) => f.project === project.id)
  const notes = servers.flatMap((s): Diagnostic[] => [
    ...(s.why !== undefined
      ? [{ schemaVersion: 1 as const, id: `lsp:server:unchecked:${s.server}:${project.id}`, source: source(s.server), severity: 'info' as const, message: s.reason ?? s.why, root: project.path, unchecked: s.why }]
      : []),
    ...((s.notes ?? []).includes('watch-unavailable')
      ? [{ schemaVersion: 1 as const, id: `lsp:server:watch:${s.server}:${project.id}`, source: source(s.server), severity: 'info' as const, message: 'changes made outside Astera show after the next save or reopen', root: project.path, unchecked: 'watch-unavailable' as const }]
      : [])
  ])
  const skipped = files
    .filter((f) => f.skipped === 'too-large')
    .map(
      (f): Diagnostic => ({
        schemaVersion: 1,
        id: `lsp:server:skipped:${f.server}:${project.id}:${f.path}`,
        source: source(f.server),
        severity: 'info',
        message: 'not checked: the file is larger than the language servers read',
        path: at(f.path),
        root: project.path,
        unchecked: 'too-large',
        producedAt: f.producedAt
      })
    )
  const rows = files.flatMap((f) =>
    f.problems.map(
      (p, i): Diagnostic => ({
        schemaVersion: 1,
        id: `lsp:server:${f.server}:${project.id}:${f.path}:${p.line}:${p.column}:${p.code ?? ''}:${i}`,
        source: source(f.server),
        severity: p.severity,
        message: p.message,
        path: at(f.path),
        root: project.path,
        line: p.line,
        column: p.column,
        endLine: p.endLine,
        endColumn: p.endColumn,
        ...(p.code !== undefined ? { code: p.code } : {}),
        producedAt: f.producedAt,
        ...(f.stale ? { stale: f.stale } : {})
      })
    )
  )
  return [...notes, ...skipped, ...rows]
}

/** Where a "고치기" on server rows stands (design §5.5): the Jobs view is pointed at the server first, and choosing a
 *  Runtime resets the view's project until that Runtime's projects arrive, closing any form; so the form waits for them
 *  (`projectFor`), then the project is picked, then it opens (real check 12-23: it opened and closed at once). */
export function serverFixStep(
  fix: { runtimeId: string; projectId: string },
  view: {
    runtime: string
    project: string | null
    projectFor: string | null
    /** The ids the Jobs view lists for its Runtime, or null before any came. */
    projects: readonly string[] | null
    /** False while that list is the view's stand-in for a Runtime that did not answer. */
    reached: boolean
  }
): 'wait' | 'pick' | 'open' | 'drop' | 'unreachable' {
  // The person pointed the Jobs view elsewhere: the draft does not open later, when they come back (final review M4)
  if (view.runtime !== fix.runtimeId) return 'drop'
  if (view.projectFor !== fix.runtimeId || view.projects === null) return 'wait'
  // A server that did not answer makes no Job: no form for one
  if (!view.reached) return 'unreachable'
  if (!view.projects.includes(fix.projectId)) return 'drop'
  return view.project === fix.projectId ? 'open' : 'pick'
}
