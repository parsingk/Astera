// The waiting watch (server file operations design, `files-watch`): the app keeps one call waiting per open server
// project, and the Host answers it as soon as a folder or file the app shows changes. Stateless but for the calls that
// are waiting: the caller sends what it knows (a folder's listing stamp, a file's revision), so a change made between
// two calls is answered at once by the next one. Node only, so the Host can run it; no chokidar (importFence).
//
// Folders are watched one by one, without recursion (`fs.watch`): only what the explorer shows open is watched. An
// event is only a hint: after a short settle the stamps and revisions are compared again, and a spurious event keeps
// the call waiting. Every watcher closes when the call answers, whatever happened.
import { watch as fsWatch } from 'node:fs'
import path from 'node:path'
import { relSegments } from './relPath'
import { watchTurn } from './watchTurn'
import { answering, lexical, listFiles, realRootOf, refuse, revisionAt, type Refused } from './remoteFiles'

export const WATCH_MAX_WAIT_MS = 25_000
export const WATCH_MAX_DIRS = 256
export const WATCH_MAX_FILES = 64
/** Calls waiting at once on one Host: each holds a few inotify watches for up to WATCH_MAX_WAIT_MS. */
export const WATCH_MAX_WAITING = 16
/** How long a burst of events is let run before the stamps are compared again. */
export const WATCH_SETTLE_MS = 150

export type WatchArgs = {
  /** The caller's id for its loop: a new call with it ends the one still waiting (a reconnect sends the loop again). */
  watch: string
  /** `null`: known missing. Left out: compared with what is there when the call starts. */
  dirs: Array<{ path: string; stamp?: string | null }>
  files: Array<{ path: string; revision?: string | null }>
  wait: number
}
export type WatchAnswer = { dirs: string[]; files: string[]; timedOut: boolean }
export type DirWatcher = (dir: string, onEvent: () => void) => { close(): void }

const realWatchDir: DirWatcher = (dir, onEvent) => {
  const w = fsWatch(dir, { persistent: false }, (_event, name) => {
    watchTurn.heard(name)
    onEvent()
  })
  // A watched folder that goes away errors on some platforms: a hint like any event
  w.on('error', () => onEvent())
  return { close: () => w.close() }
}

const realTimer = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms)
  return () => clearTimeout(t)
}

type State = { dirs: Map<string, string | null>; files: Map<string, string | null> }

export function createWatchService(o: { watchDir?: DirWatcher; setTimer?: (fn: () => void, ms: number) => () => void } = {}): {
  watch(root: string, a: WatchArgs, o: { credentials: boolean }): Promise<WatchAnswer | Refused>
  waiting(): number
} {
  const watchDir = o.watchDir ?? realWatchDir
  const setTimer = o.setTimer ?? realTimer
  const pending = new Map<string, () => void>()
  let waiting = 0

  const stateOf = async (root: string, a: WatchArgs, credentials: boolean): Promise<State> => {
    const dirs = new Map<string, string | null>()
    const files = new Map<string, string | null>()
    for (const d of a.dirs) {
      const r = await listFiles(root, d.path, { credentials })
      dirs.set(d.path, 'refused' in r ? null : r.stamp)
    }
    for (const f of a.files) {
      const r = await revisionAt(root, f.path, { credentials })
      files.set(f.path, typeof r === 'string' ? r : null)
    }
    return { dirs, files }
  }
  const differs = (known: State, now: State): WatchAnswer => ({
    dirs: [...known.dirs].filter(([p, v]) => now.dirs.get(p) !== v).map(([p]) => p),
    files: [...known.files].filter(([p, v]) => now.files.get(p) !== v).map(([p]) => p),
    timedOut: false
  })

  const watchOnDisk = async (root: string, a: WatchArgs, credentials: boolean): Promise<WatchAnswer | Refused> => {
    if (typeof a.watch !== 'string' || a.watch === '' || a.watch.length > 128) return refuse(400, 'BAD_ARGS', '--watch is required: the id of the caller\'s loop')
    if (!Array.isArray(a.dirs) || !Array.isArray(a.files)) return refuse(400, 'BAD_ARGS', '--dirs and --files are lists')
    if (a.dirs.length > WATCH_MAX_DIRS || a.files.length > WATCH_MAX_FILES)
      return refuse(400, 'TOO_MANY', `a watch takes at most ${WATCH_MAX_DIRS} folders and ${WATCH_MAX_FILES} files`)
    for (const d of a.dirs) {
      const l = typeof d?.path === 'string' ? lexical(d.path, true) : refuse(400, 'PATH_REFUSED', 'a folder needs a path')
      if (l) return l
    }
    for (const f of a.files) {
      const l = typeof f?.path === 'string' ? lexical(f.path, false) : refuse(400, 'PATH_REFUSED', 'a file needs a path')
      if (l) return l
    }
    const realRoot = await realRootOf(root)
    if (typeof realRoot !== 'string') return realRoot
    const wait = Math.max(0, Math.min(WATCH_MAX_WAIT_MS, Number.isFinite(a.wait) ? a.wait : WATCH_MAX_WAIT_MS))

    // The caller's loop sent again: its older call answers now, so one loop never holds two places
    pending.get(a.watch)?.()
    if (waiting >= WATCH_MAX_WAITING) return refuse(503, 'BUSY', 'too many watches are waiting on this Host: read the folders again later')

    const now = await stateOf(root, a, credentials)
    const known: State = {
      dirs: new Map(a.dirs.map((d) => [d.path, d.stamp === undefined ? (now.dirs.get(d.path) ?? null) : d.stamp])),
      files: new Map(a.files.map((f) => [f.path, f.revision === undefined ? (now.files.get(f.path) ?? null) : f.revision]))
    }
    const first = differs(known, now)
    if (first.dirs.length > 0 || first.files.length > 0) return first

    // Each folder once: a listed folder itself when it is there (else its parent), and each file's folder
    const folders = new Set<string>()
    const abs = (rel: string): string => path.join(realRoot, ...relSegments(rel))
    for (const d of a.dirs) folders.add(now.dirs.get(d.path) !== null ? abs(d.path) : path.dirname(abs(d.path)))
    for (const f of a.files) folders.add(path.dirname(abs(f.path)))

    return new Promise<WatchAnswer | Refused>((resolve) => {
      const watchers: Array<{ close(): void }> = []
      const cancels: Array<() => void> = []
      let done = false
      let settling = false
      const finish = (answer: WatchAnswer | Refused): void => {
        if (done) return
        done = true
        for (const w of watchers) {
          try {
            w.close()
          } catch {
            // already closed
          }
        }
        for (const c of cancels) c()
        if (pending.get(a.watch) === end) pending.delete(a.watch)
        waiting--
        resolve(answer)
      }
      const end = (): void => finish({ dirs: [], files: [], timedOut: true })
      pending.set(a.watch, end)
      waiting++
      cancels.push(setTimer(end, wait))
      const onEvent = (): void => {
        if (done || settling) return
        settling = true
        cancels.push(
          setTimer(() => {
            settling = false
            void stateOf(root, a, credentials).then(
              (later) => {
                const changed = differs(known, later)
                if (changed.dirs.length > 0 || changed.files.length > 0) finish(changed)
              },
              () => finish({ dirs: [], files: [], timedOut: true })
            )
          }, WATCH_SETTLE_MS)
        )
      }
      for (const dir of folders) {
        try {
          watchers.push(watchDir(dir, onEvent))
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code
          // A folder gone since the read is simply not watched; any other failure ends the call
          if (code === 'ENOENT' || code === 'ENOTDIR') continue
          finish(refuse(503, 'WATCH_FAILED', `this Host cannot watch more folders now (${typeof code === 'string' ? code : 'error'}): read them again later`))
          return
        }
      }
    })
  }

  return {
    watch: (root, a, o) => answering('', () => watchOnDisk(root, a, o.credentials)),
    waiting: () => waiting
  }
}
