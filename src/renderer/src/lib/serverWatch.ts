// The waiting watch on the app's side (server file operations design): one loop per server project the explorer shows or
// a tab is open in, each round sending the folders and files on screen with what was last read of each, and the server
// answering as soon as one changes or after 25 s. Rounds start at least 1.5 s apart, so a log written without pause
// costs one request every 1.5 s and no more. Whenever the watch cannot run (the link down, a Runtime too busy or out of
// watches) the loop says so (`onActive(false)`) and the 10 s reads take over until it runs again.
import type { ServerBuffer } from './serverFile'
import type { ServerSource } from './serverSource'

export const WATCH_WAIT_MS = 25_000
export const WATCH_ROUND_MS = 1_500
export const WATCH_BACKOFF_MS = 10_000

type Dirs = Array<{ path: string; stamp: string | null }>
type Files = Array<{ path: string; revision: string | null }>

export function createWatchLoop(o: {
  watch: ServerSource['watch']
  targets(): { dirs: Dirs; files: Files }
  onChanged(c: { dirs: string[]; files: string[] }): void
  linkUp(): boolean
  /** True while nobody can see the window (final review I2): the loop sends nothing, and focus reads everything again. */
  paused?(): boolean
  onActive(active: boolean): void
  sleep(ms: number): Promise<void>
  now(): number
  /** The loop's id: the server ends a call still waiting under it when the next one comes. */
  id: string
}): { stop(): void } {
  let stopped = false
  let active: boolean | null = null
  const say = (on: boolean): void => {
    if (active === on) return
    active = on
    o.onActive(on)
  }
  const run = async (): Promise<void> => {
    let lastStart = Number.NEGATIVE_INFINITY
    while (!stopped) {
      // A link that is down comes back by another read's answer: the loop looks again each round
      if (!o.linkUp() || o.paused?.() === true) {
        say(false)
        await o.sleep(WATCH_ROUND_MS)
        continue
      }
      const gap = lastStart + WATCH_ROUND_MS - o.now()
      if (gap > 0) {
        await o.sleep(gap)
        if (stopped) break
      }
      const t = o.targets()
      if (t.dirs.length === 0 && t.files.length === 0) {
        await o.sleep(WATCH_ROUND_MS)
        continue
      }
      lastStart = o.now()
      say(true)
      const r = await o.watch({ watch: o.id, dirs: t.dirs, files: t.files, wait: WATCH_WAIT_MS })
      if (stopped) break
      if (r.ok) {
        if (r.value.dirs.length > 0 || r.value.files.length > 0) o.onChanged({ dirs: r.value.dirs, files: r.value.files })
        continue
      }
      say(false)
      // Offline: the top of the loop waits for the link. Anything else (BUSY, WATCH_FAILED, a refusal) backs off
      if (!r.failure.offline) await o.sleep(WATCH_BACKOFF_MS)
    }
    say(false)
  }
  void run()
  return {
    stop: () => {
      stopped = true
    }
  }
}

/**
 * The files a watch is sent for a project's open tabs: each tab's file with the revision last seen of it on the server.
 * A tab marked changed on the server sends what that read saw (`serverRevision`, null when the file was gone), so the
 * server does not answer again for the change the tab already shows. A tab not read yet, and a link out of the project,
 * are not watched.
 */
/** Whether the watch follows a tab's file. A large or binary one is left to the active tab's 10 s reads (final review I2):
 *  a log past 1 MiB changes its revision on every write, and each answer would read its 1 MiB head again. */
export const watchesTab = (b: ServerBuffer | undefined): boolean => b !== undefined && b.lock !== 'large' && b.lock !== 'binary'

export function watchFiles(tabs: ReadonlyArray<{ id: string; rel: string; outside: boolean }>, buffers: Readonly<Record<string, ServerBuffer>>): Files {
  const out: Files = []
  for (const t of tabs) {
    const b = buffers[t.id]
    if (!b || !watchesTab(b) || t.outside || b.loading || b.lock === 'waiting' || b.lock === 'gone') continue
    const revision = b.changedOnServer && b.serverRevision !== undefined ? b.serverRevision : b.revision
    if (revision === null && !b.changedOnServer) continue
    out.push({ path: t.rel, revision })
  }
  return out
}

// Each project's watch state, by its key (watchKeyOf): the folders the explorer shows, whether a loop is running, and who
// hears the folders an answer named
const dirsOf = new Map<string, Dirs>()
const activeOf = new Set<string>()
const listeners = new Map<string, Set<(dirs: string[]) => void>>()

/** A server project's key in the registry. */
export const watchKeyOf = (root: { runtimeId: string; projectId: string }): string => `${root.runtimeId}\u0000${root.projectId}`

export function setWatchedDirs(rootKey: string, dirs: Dirs): void {
  dirsOf.set(rootKey, dirs)
}
export function watchedDirsOf(rootKey: string): Dirs {
  return dirsOf.get(rootKey) ?? []
}
/** Whether the project's loop is running: its 10 s reads skip meanwhile. */
export function watchActive(rootKey: string): boolean {
  return activeOf.has(rootKey)
}
export function setWatchActive(rootKey: string, on: boolean): void {
  if (on) activeOf.add(rootKey)
  else activeOf.delete(rootKey)
}
export function subscribeWatch(rootKey: string, fn: (dirs: string[]) => void): () => void {
  const set = listeners.get(rootKey) ?? new Set()
  set.add(fn)
  listeners.set(rootKey, set)
  return () => {
    set.delete(fn)
    if (set.size === 0) listeners.delete(rootKey)
  }
}
/** The folders an answer named, to whoever shows the project. */
export function emitWatch(rootKey: string, dirs: string[]): void {
  for (const fn of [...(listeners.get(rootKey) ?? [])]) fn(dirs)
}
