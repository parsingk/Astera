// What a running language server hears from the server's disk (server language servers design §5.1): Astera's own writes
// are told to the manager by the commands that make them; everything else (the server terminal, a Job's agent, another
// tool) comes from a watch of each root that has a running server, started with it and closed with it. The watch is one
// per folder, entering none of the heavy folders below (Node's own recursive watch on Linux enters every folder,
// node_modules included); measured on the WSL server 2026-12-23: 524288 watches allowed, this repository's root 261
// folders with these skipped, 3492 without. Changes are gathered for 200 ms and sent once, a path no longer there as
// deleted. A watch that cannot start (the system's limit) leaves the server running and the root listed as unwatched,
// which the paired computer hears as a note: changes made outside Astera show after the next save or reopen.
//
// More changes at once than the system can hold are lost without a word (core/files/watchTurn.ts, which hears of it). Then
// every root is watched anew (`again`): a folder made meanwhile is not watched, nor is anything below it, and nothing that
// happens in it would ever be heard.
import { promises as fs, watch as fsWatch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import { watchTurn } from '../../core/files/watchTurn'
import type { LspServerStatus } from '../../core/lsp/model'
import { underRoot } from './rootPath'

export const LSP_WATCH_SKIP: readonly string[] = ['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out']

export interface LspRootWatch {
  /** The roots with a running server, after every state change: new ones watched, gone ones closed. */
  follow(roots: readonly string[]): void
  /** Roots whose watch could not start. */
  unwatched(): ReadonlySet<string>
  /** Every root's watch closed and made again; answers the roots, once each watch is up. */
  again(): Promise<string[]>
  close(): void
}

type Timer = { cancel(): void }

/** The server states a paired computer reads: a root the Host could not watch carries `watch-unavailable`. */
export function withWatchNotes(servers: readonly LspServerStatus[], unwatched: ReadonlySet<string>): LspServerStatus[] {
  return servers.map((s) => (unwatched.has(s.root) && !(s.notes ?? []).includes('watch-unavailable') ? { ...s, notes: [...(s.notes ?? []), 'watch-unavailable'] } : s))
}

const skipped = (rel: string): boolean => rel.split(/[\\/]/).some((seg) => LSP_WATCH_SKIP.includes(seg))

export function createLspRootWatch(d: {
  /** `ready` settles once every folder of the root is watched. */
  watch(root: string, on: (rel: string) => void, failed: (e: unknown) => void): { close(): void; ready?: Promise<void> }
  exists(abs: string): Promise<boolean>
  saved(paths: string[], deleted: string[]): void
  /** The unwatched set changed: the paired computers' notes are due again. */
  unwatchedChanged?(): void
  coalesceMs?: number
  setTimer?: (fn: () => void, ms: number) => Timer
}): LspRootWatch {
  const coalesceMs = d.coalesceMs ?? 200
  const setTimer =
    d.setTimer ??
    ((fn: () => void, ms: number): Timer => {
      const t = setTimeout(fn, ms)
      return { cancel: () => clearTimeout(t) }
    })
  const watches = new Map<string, { close(): void; ready?: Promise<void> }>()
  const unwatched = new Set<string>()
  const pending = new Set<string>()
  let timer: Timer | null = null

  const flush = async (): Promise<void> => {
    timer = null
    const paths = [...pending]
    pending.clear()
    const there = await Promise.all(paths.map((p) => d.exists(p)))
    const changed = paths.filter((_, i) => there[i])
    const deleted = paths.filter((_, i) => !there[i])
    if (changed.length > 0 || deleted.length > 0) d.saved(changed, deleted)
  }
  const heard = (root: string, rel: string): void => {
    if (rel === '' || skipped(rel)) return
    pending.add(underRoot(root, rel))
    if (timer === null) timer = setTimer(() => void flush(), coalesceMs)
  }
  const stop = (root: string): void => {
    watches.get(root)?.close()
    watches.delete(root)
  }

  const self: LspRootWatch = {
    follow(roots) {
      const want = new Set(roots)
      let notes = false
      for (const root of [...watches.keys()]) if (!want.has(root)) stop(root)
      for (const root of [...unwatched])
        if (!want.has(root)) {
          unwatched.delete(root)
          notes = true
        }
      for (const root of want) {
        if (watches.has(root) || unwatched.has(root)) continue
        // A watch can fail before it returns (Node throws ENOSPC from the first fs.watch): kept too (final review M2)
        let made = false
        let failedAtOnce = false
        const h = d.watch(
          root,
          (rel) => heard(root, rel),
          () => {
            if (!made) {
              failedAtOnce = true
              return
            }
            if (!watches.has(root)) return
            stop(root)
            unwatched.add(root)
            d.unwatchedChanged?.()
          }
        )
        made = true
        if (!failedAtOnce) {
          watches.set(root, h)
          continue
        }
        h.close()
        unwatched.add(root)
        notes = true
      }
      if (notes) d.unwatchedChanged?.()
    },
    unwatched: () => unwatched,
    async again() {
      const roots = [...watches.keys(), ...unwatched]
      for (const root of [...watches.keys()]) stop(root)
      unwatched.clear()
      self.follow(roots)
      await Promise.all([...watches.values()].map((w) => w.ready))
      return roots
    },
    close() {
      for (const root of [...watches.keys()]) stop(root)
      timer?.cancel()
      timer = null
      pending.clear()
    }
  }
  return self
}

/**
 * The real watch of a root: one `fs.watch` per folder, the skipped folders not entered, a folder made later watched as it
 * is heard. `on` gets the path relative to the root; `failed` gets the first error that stops the watch from covering the
 * tree (the system's limit), after which this calls nothing more.
 */
export async function watchTree(root: string, skip: readonly string[], on: (rel: string) => void, failed: (e: unknown) => void): Promise<{ close(): void }> {
  const watchers = new Map<string, FSWatcher>()
  let closed = false
  const close = (): void => {
    closed = true
    for (const w of watchers.values()) w.close()
    watchers.clear()
  }
  /** Closes the watch of a folder and of every folder below it. */
  const drop = (gone: string): void => {
    if (!watchers.has(gone)) return
    for (const [d, w] of [...watchers]) {
      if (d !== gone && !d.startsWith(gone + path.sep)) continue
      w.close()
      watchers.delete(d)
    }
  }
  const fail = (e: unknown): void => {
    if (closed) return
    close()
    failed(e)
  }
  const enter = async (dir: string): Promise<void> => {
    if (closed || watchers.has(dir)) return
    let w: FSWatcher
    try {
      w = fsWatch(dir, { persistent: false }, (event, name) => {
        watchTurn.heard(name)
        if (closed || name === null) return
        const abs = path.join(dir, name.toString())
        on(path.relative(root, abs))
        if (!skip.includes(path.basename(abs)))
          void fs.stat(abs).then(
            (st) => {
              if (!st.isDirectory()) return
              // A folder made again under its name (a branch switched): on Linux the old watch heard its own end with
              // no error and hears nothing of the new folder, so it and those below it are replaced (final review)
              if (event === 'rename') drop(abs)
              void enter(abs)
            },
            // Gone: its watches end
            () => drop(abs)
          )
      })
    } catch (e) {
      // A folder gone before it was watched is no failure; anything else (ENOSPC, EMFILE) is
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return
      return fail(e)
    }
    w.on('error', () => {
      // The folder went away: its watch ends, the rest go on
      w.close()
      watchers.delete(dir)
    })
    watchers.set(dir, w)
    let entries: import('node:fs').Dirent[] = []
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) if (e.isDirectory() && !skip.includes(e.name)) await enter(path.join(dir, e.name))
  }
  await enter(root)
  return { close }
}
