// Server file downloads on this computer (server file operations design, Download): the person picks where in the
// save dialog, main runs the checked-piece loop (core/files/download.ts) over the Runtime's link and sends the strip its
// rows. The renderer never sees the bytes, and names a finished download only by its id to show it in its folder.
// Quitting cancels every running download and removes its part file: nothing of the person's is lost.
import { rmSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { downloadInChunks, partPathOf } from '../../core/files/download'
import type { TaskFileTarget } from '../../core/panes/tabId'
import type { DownloadRow } from '../../core/types'

/** The strip is told at most this often while a download runs (its last row always goes). */
export const PROGRESS_EVERY_MS = 250

/** The save dialog's default: the Downloads folder and the file's own name, or the bare name when this computer cannot
 *  say where Downloads is (the dialog then opens where it last was). */
export const defaultSavePath = (downloadsDir: string | null, rel: string): string => {
  const name = rel.slice(rel.lastIndexOf('/') + 1) || 'download'
  return downloadsDir === null ? name : join(downloadsDir, name)
}
const tried = (fn: () => string): string | null => {
  try {
    return fn()
  } catch {
    return null
  }
}

const abortableSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        resolve()
      },
      { once: true }
    )
  })

export type ServerDownloads = {
  /** A file of a remote project, or a Task's on another computer (mobile outputs design §6), which ends with the computer it
   *  is on. */
  download(a: { runtimeId: string; projectId: string; rel: string } | TaskFileTarget): Promise<{ id: string } | { cancelled: true }>
  /** Writes a file the Runtime makes (its diagnostic file, remote logs and diagnosis design §5.6) where the person picks:
   *  the same dialog and the same row, with no total while it is being made. `make` gives the whole file; one that throws
   *  with a `reason` of its own is said by it. */
  save(a: { runtimeId: string; name: string; make(signal: AbortSignal): Promise<Buffer> }): Promise<{ id: string } | { cancelled: true }>
  cancel(id: string): void
  cancelAll(): void
  /** This computer disconnected from a Runtime (remote status design §7.8): each of its running downloads ends now, as
   *  failed for that reason, its part file removed as a cancel removes it. */
  cancelRuntime(runtimeId: string): void
  reveal(id: string): void
}

/** What a download asks for, from what the window sent: null when it names no file. `on`: the computer whose disconnecting
 *  ends it. */
type AskedDownload = { runtimeId: string; on: string; cmd?: 'tasks-media-chunk'; args: Record<string, string>; rel: string }
function downloadOf(a: unknown): AskedDownload | null {
  const o = (typeof a === 'object' && a !== null ? a : {}) as Record<string, unknown>
  const has = (...keys: string[]): boolean => keys.every((k) => typeof o[k] === 'string' && o[k] !== '')
  const s = o as Record<string, string>
  if (has('runtimeId', 'computer', 'taskId', 'file')) return { runtimeId: s.runtimeId, on: s.computer, cmd: 'tasks-media-chunk', args: { id: s.taskId, file: s.file }, rel: s.file }
  if (has('runtimeId', 'projectId', 'rel')) return { runtimeId: s.runtimeId, on: s.runtimeId, args: { root: s.projectId, path: s.rel }, rel: s.rel }
  return null
}

export function createServerDownloads(d: {
  call(runtimeId: string, cmd: string, args: Record<string, unknown>): Promise<{ status: number; body: unknown }>
  /** The save dialog: the path picked, or null when the person closed it. */
  askDest(defaultPath: string): Promise<string | null>
  downloadsDir(): string
  send(row: DownloadRow): void
  reveal(path: string): void
}): ServerDownloads {
  /** `why`: the reason a download was ended for, when it was not the person's own cancel. */
  const running = new Map<string, { ac: AbortController; dest: string; runtimeId: string; why?: string }>()
  // One download per destination (final review I1): the same name on a disk that ignores case is the same file
  const destKey = (p: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p)
  const busy = (dest: string): boolean => [...running.values()].some((r) => destKey(r.dest) === destKey(dest))
  const finished = new Map<string, string>()
  let n = 0
  const nextId = (): string => `dl-${Date.now().toString(36)}-${++n}`
  return {
    async save(a) {
      const dest = await d.askDest(defaultSavePath(tried(d.downloadsDir), a.name))
      if (!dest) return { cancelled: true }
      const id = nextId()
      const row = (r: Partial<DownloadRow>): void => d.send({ id, name: basename(dest), done: 0, total: 0, state: 'running', about: a.runtimeId, ...r })
      if (busy(dest)) {
        row({ state: 'failed', reason: 'busy' })
        return { id }
      }
      const ac = new AbortController()
      running.set(id, { ac, dest, runtimeId: a.runtimeId })
      row({})
      const part = partPathOf(dest)
      // The end of it, once, whichever comes first: the person's cancel, the remote disconnected, or the file
      const stopped = new Promise<null>((r) => ac.signal.addEventListener('abort', () => r(null), { once: true }))
      void (async () => {
        try {
          const bytes = await Promise.race([a.make(ac.signal), stopped])
          if (bytes === null || ac.signal.aborted) return null
          await writeFile(part, bytes)
          if (ac.signal.aborted) return null
          await rename(part, dest)
          return bytes.length
        } finally {
          await rm(part, { force: true }).catch(() => {})
        }
      })().then(
        (size) => {
          const why = running.get(id)?.why
          running.delete(id)
          if (size === null) return row(why !== undefined ? { state: 'failed', reason: why } : { state: 'cancelled' })
          finished.set(id, dest)
          row({ done: size, total: size, state: 'done', dest })
        },
        (e: unknown) => {
          running.delete(id)
          const reason = (e as { reason?: unknown } | null)?.reason
          row({ state: 'failed', reason: typeof reason === 'string' ? reason : 'failed', message: e instanceof Error ? e.message : String(e) })
        }
      )
      return { id }
    },
    async download(a) {
      const file = downloadOf(a)
      if (file === null) throw new Error('a download names a runtime, a project or a task, and a file')
      // Electron throws when the OS cannot say where Downloads is (a profile without one): the download goes on
      const dest = await d.askDest(defaultSavePath(tried(d.downloadsDir), file.rel))
      if (!dest) return { cancelled: true }
      const id = nextId()
      const name = basename(dest)
      const row = (r: Partial<DownloadRow>): void => d.send({ id, name, done: 0, total: 0, state: 'running', ...r })
      if (busy(dest)) {
        row({ state: 'failed', reason: 'busy' })
        return { id }
      }
      const ac = new AbortController()
      running.set(id, { ac, dest, runtimeId: file.on })
      row({})
      // A part file no running download writes is one a crash left: the app runs once, so it is replaced
      await rm(partPathOf(dest), { force: true }).catch(() => {})
      let last = 0
      void downloadInChunks({
        call: (cmd, { root: _, path: __, ...piece }) => d.call(file.runtimeId, file.cmd ?? cmd, { ...file.args, ...piece }),
        root: '',
        rel: file.rel,
        dest,
        signal: ac.signal,
        onProgress: (done, total) => {
          const now = Date.now()
          if (done < total && now - last < PROGRESS_EVERY_MS) return
          last = now
          row({ done, total })
        },
        sleep: (ms) => abortableSleep(ms, ac.signal),
        now: () => Date.now()
      }).then((r) => {
        const why = running.get(id)?.why
        running.delete(id)
        if (r.ok) {
          finished.set(id, dest)
          row({ done: r.size, total: r.size, state: 'done', dest })
        } else if (why !== undefined) row({ state: 'failed', reason: why })
        else row({ state: r.reason === 'cancelled' ? 'cancelled' : 'failed', reason: r.reason, ...(r.message ? { message: r.message } : {}) })
      })
      return { id }
    },
    cancel(id) {
      running.get(id)?.ac.abort()
    },
    cancelAll() {
      // At quit there is no turn left for the loop's own cleanup: the part files go now (an open one is removed when its
      // handle closes)
      for (const { ac, dest } of running.values()) {
        ac.abort()
        try {
          rmSync(partPathOf(dest), { force: true })
        } catch {
          /* the loop removes it if it still can */
        }
      }
    },
    cancelRuntime(runtimeId) {
      for (const r of running.values()) {
        // One the person cancelled a moment ago stays theirs
        if (r.runtimeId !== runtimeId || r.ac.signal.aborted) continue
        r.why = 'RUNTIME_DISCONNECTED'
        r.ac.abort()
      }
    },
    reveal(id) {
      const p = finished.get(id)
      if (p !== undefined) d.reveal(p)
    }
  }
}

// The one set of downloads, for the quit handler in index.ts (registered by ipc.ts)
let current: ServerDownloads | null = null
export const registerServerDownloads = (s: ServerDownloads): void => {
  current = s
}
export const cancelAllServerDownloads = (): void => current?.cancelAll()
