// A server file downloaded in checked pieces (server file operations design, Download). Node only: main runs it with
// the Runtime's link as `call`, and a CLI `files download` can later run it the same way. Only one piece is ever held:
// each is checked against its SHA-256 and written at its offset in `<dest>.astera-part`, which is renamed over the
// destination only once the last piece is in. A file that grows while it comes down is taken up to the size its first
// piece gave; one replaced or cut short stops the download. A dropped link is waited for, up to RESUME_WINDOW_MS, and
// the download goes on from the last good piece. Whatever stops it removes the part file.
//
// A file written again in place (a render made anew over its old one) has the same number, and may be as large: what came
// down before and after would be of two versions of it. So a file whose time or size moved meanwhile is asked for once
// more by its hashes alone, piece by piece, before it is called done: the same hashes are a file that only grew, any other
// is a changed one (remote verification design F1).
import { createHash } from 'node:crypto'
import { open, rename, rm, type FileHandle } from 'node:fs/promises'
import { CHUNK_MAX_BYTES } from './remoteChunk'

export const RESUME_WINDOW_MS = 300_000
/** One piece: well under the 4 MiB a Runtime gives (CHUNK_MAX_BYTES), so a slow link answers a call within its time; and as
 *  base64 just under what goes as one frame (core/remote/chunks.ts CHUNK_THRESHOLD), so that it is not made base64 twice. */
export const DOWNLOAD_PIECE_BYTES = Math.min(700 * 1024, CHUNK_MAX_BYTES)
/** How long a dropped link is left before the piece is asked for again. */
export const OFFLINE_RETRY_MS = 3_000

export type DownloadCall = (cmd: 'files-chunk', args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>
export type DownloadResult = { ok: true; size: number } | { ok: false; reason: 'changed' | 'cancelled' | 'offline' | 'failed'; message?: string }

export const partPathOf = (dest: string): string => `${dest}.astera-part`

// This computer's own Host is a link too, to the computer a Task of its Runs was given to (main/host/hostRoute.ts)
const OFFLINE_CODES = new Set(['RUNTIME_OFFLINE', 'REMOTE_TIMEOUT', 'HOST_NOT_RUNNING', 'HOST_LOST', 'TIMEOUT'])
const CHANGED_CODES = new Set(['FILE_REPLACED', 'FILE_SHRANK'])

type Piece = { identity: string; size: number; mtimeMs?: number; changing?: boolean; offset: number; base64: string; sha256: string }
const pieceOf = (b: unknown): Piece | null => {
  if (typeof b !== 'object' || b === null) return null
  const p = b as Record<string, unknown>
  return typeof p.identity === 'string' &&
    typeof p.size === 'number' &&
    Number.isSafeInteger(p.size) &&
    p.size >= 0 &&
    typeof p.offset === 'number' &&
    typeof p.base64 === 'string' &&
    typeof p.sha256 === 'string'
    ? (p as Piece)
    : null
}
const fieldOf = (b: unknown, k: 'code' | 'error'): string => {
  const v = typeof b === 'object' && b !== null ? (b as Record<string, unknown>)[k] : undefined
  return typeof v === 'string' ? v : ''
}

export async function downloadInChunks(o: {
  call: DownloadCall
  /** The project's id on the Runtime (the command's `root`). */
  root: string
  rel: string
  dest: string
  signal: AbortSignal
  onProgress(done: number, total: number): void
  sleep(ms: number): Promise<void>
  now(): number
  /** The piece asked for; DOWNLOAD_PIECE_BYTES unless a test says otherwise. */
  pieceBytes?: number
}): Promise<DownloadResult> {
  const part = partPathOf(o.dest)
  const pieceBytes = o.pieceBytes ?? DOWNLOAD_PIECE_BYTES
  let handle: FileHandle | null = null
  const stop = async (r: DownloadResult): Promise<DownloadResult> => {
    await handle?.close().catch(() => {})
    handle = null
    await rm(part, { force: true }).catch(() => {})
    return r
  }
  const cancelled: DownloadResult = { ok: false, reason: 'cancelled' }
  /** One piece, waited for while the link is down; or what the download ends with. */
  const pieceAt = async (offset: number, length: number, more: Record<string, unknown>): Promise<Piece | { end: DownloadResult }> => {
    let offlineSince: number | null = null
    for (;;) {
      if (o.signal.aborted) return { end: cancelled }
      let r: { status: number; body: unknown }
      try {
        r = await o.call('files-chunk', { root: o.root, path: o.rel, offset, length, ...more })
      } catch (e) {
        // A call the link dropped is the same as one it answered offline
        r = { status: 503, body: { code: 'RUNTIME_OFFLINE', error: e instanceof Error ? e.message : String(e) } }
      }
      if (o.signal.aborted) return { end: cancelled }
      if (r.status !== 200) {
        const code = fieldOf(r.body, 'code')
        if (OFFLINE_CODES.has(code) || (code === '' && (r.status === 503 || r.status === 504))) {
          offlineSince ??= o.now()
          if (o.now() - offlineSince >= RESUME_WINDOW_MS) return { end: { ok: false, reason: 'offline' } }
          await o.sleep(OFFLINE_RETRY_MS)
          continue
        }
        if (CHANGED_CODES.has(code)) return { end: { ok: false, reason: 'changed' } }
        return { end: { ok: false, reason: 'failed', message: fieldOf(r.body, 'error') || code || `status ${r.status}` } }
      }
      const p = pieceOf(r.body)
      if (p === null || p.offset !== offset) return { end: { ok: false, reason: 'failed', message: 'the server answered something other than the piece asked for' } }
      return p
    }
  }
  try {
    // Never another download's part file (final review I1): two writers to one part file would rename a mix of both
    try {
      handle = await open(part, 'wx')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return { ok: false, reason: 'failed', message: `another download is writing ${part}` }
      throw e
    }
    let first: Piece | null = null
    let offset = 0
    let moved = false
    const taken: Array<{ offset: number; length: number; sha256: string }> = []
    while (first === null || offset < first.size) {
      const length: number = first === null ? pieceBytes : Math.min(pieceBytes, first.size - offset)
      const p: Piece | { end: DownloadResult } = await pieceAt(offset, length, first !== null ? { since: { identity: first.identity, size: first.size } } : {})
      if ('end' in p) return await stop(p.end)
      const bytes = Buffer.from(p.base64, 'base64')
      if (createHash('sha256').update(bytes).digest('hex') !== p.sha256) return await stop({ ok: false, reason: 'failed', message: 'a piece did not match its checksum' })
      first ??= p
      // An older Runtime gives no time: nothing says that the file stayed as it was
      if (p.mtimeMs === undefined || p.mtimeMs !== first.mtimeMs || p.size !== first.size || p.changing === true) moved = true
      // A file that grew is taken up to the size its first piece gave
      const keep = bytes.subarray(0, Math.max(0, first.size - offset))
      if (keep.length === 0 && offset < first.size) return await stop({ ok: false, reason: 'failed', message: 'the server answered an empty piece before the end' })
      if (keep.length > 0) {
        await handle.write(keep, 0, keep.length, offset)
        taken.push({ offset, length: keep.length, sha256: keep.length === bytes.length ? p.sha256 : createHash('sha256').update(keep).digest('hex') })
      }
      offset += keep.length
      o.onProgress(offset, first.size)
    }
    if (moved)
      for (const t of taken) {
        const p = await pieceAt(t.offset, t.length, { since: { identity: first.identity, size: first.size }, bytes: false })
        if ('end' in p) return await stop(p.end)
        if (p.sha256 !== t.sha256) return await stop({ ok: false, reason: 'changed' })
      }
    if (o.signal.aborted) return await stop(cancelled)
    await handle.sync()
    await handle.close()
    handle = null
    await rename(part, o.dest)
    return { ok: true, size: offset }
  } catch (e) {
    return await stop({ ok: false, reason: 'failed', message: e instanceof Error ? e.message : String(e) })
  }
}
