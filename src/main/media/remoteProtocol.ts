// A remote video or image, answered by range (remote render and outputs design §7.3). The player asks astera-media://
// for byte ranges as it does for a file of this computer; here each range is a pull stream that reads the next piece
// from the file's Runtime with `files-chunk`, the command a download uses. Nothing of the file is kept: a piece is
// decoded, checked against its SHA-256, handed to the player and forgotten, so a file of any size costs a few pieces of
// memory (A1). This reader never opens a path of this computer (A2): all it has is the call main gives it, and an
// address that names this computer as its Runtime (`local`, which main's router would run on this computer's own
// Host) is refused before that call is made.
//
// A Task's file on another computer (mobile outputs design §6) comes the same way by its own command, `tasks-media-chunk`.
// Its address may name this computer, whose Run gave the Task away and whose Host has the link: main's call asks for such a
// one only when the Task ran elsewhere (main/ipc.ts taskMedia).

import { createHash } from 'node:crypto'
import { mediaMime, remoteOfMediaUrl, taskOfMediaUrl } from '../../core/files/media'
import { isLocalRuntime } from '../remote/orchRouter'
import { parseRange } from './protocol'

/** One read of the file. Well under what the transport cuts an answer at (core/remote/chunks.ts), so a seek gets its
 *  first bytes after one short call rather than after a megabyte has crossed the link. */
export const MEDIA_PIECE_BYTES = 256 * 1024
/** A read answered offline is asked again after this long. */
export const MEDIA_OFFLINE_RETRY_MS = 3_000
/** An offline spell longer than this errors the stream: the viewer keeps the picture and loads again when the link is
 *  back (design §7.2). */
export const MEDIA_OFFLINE_GIVE_UP_MS = 60_000
/** Reads of one file in flight at once; a further one waits its turn. A player opens a second range for a file whose
 *  index is at its end and a new one at each seek, and this keeps a burst of them from filling the link. */
export const MEDIA_READS_PER_FILE = 4
/** Pieces of one stream asked for behind the one the player waits for. Without them each piece is asked for only once
 *  the one before it has come, and moving in a large video waits for every way there and back. */
export const MEDIA_AHEAD = 2

export type RemoteMediaCall = (runtimeId: string, cmd: 'files-chunk' | 'tasks-media-chunk', args: Record<string, unknown>) => Promise<{ status: number; body: unknown }>

type Answer = { status: number; body: unknown }
// This computer's own Host is a link too, to the computer a Task of its Runs was given to (main/host/hostRoute.ts)
const OFFLINE_CODES = new Set(['RUNTIME_OFFLINE', 'REMOTE_TIMEOUT', 'HOST_NOT_RUNNING', 'HOST_LOST', 'TIMEOUT'])
const codeOf = (r: Answer): string | null => {
  const code = (r.body as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}
const isOffline = (r: Answer): boolean => OFFLINE_CODES.has(codeOf(r) ?? '')
const status = (code: number, headers?: Record<string, string>): Response => new Response(null, { status: code, headers })
const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** What an address asks for: of whom, by which command, and the file as that command names it. */
type AskedFile = { runtimeId: string; cmd: 'files-chunk' | 'tasks-media-chunk'; args: Record<string, string>; path: string }
function askedFileOf(url: string): AskedFile | null {
  const task = taskOfMediaUrl(url)
  if (task) return { runtimeId: task.runtimeId, cmd: 'tasks-media-chunk', args: { id: task.taskId, file: task.file }, path: task.file }
  const t = remoteOfMediaUrl(url)
  // A2: `local` is this computer to the router, and a file of this computer is the local reader's, behind its allowlist
  if (t === null || isLocalRuntime(t.runtimeId)) return null
  return { runtimeId: t.runtimeId, cmd: 'files-chunk', args: { root: t.projectId, path: t.path }, path: t.path }
}

export function createRemoteMedia(d: { call: RemoteMediaCall; pieceBytes?: number; sleep?: (ms: number) => Promise<void>; now?: () => number }): {
  handle(req: Request): Promise<Response>
} {
  const pieceBytes = d.pieceBytes ?? MEDIA_PIECE_BYTES
  const sleep = d.sleep ?? realSleep
  const now = d.now ?? Date.now
  /** A call the link dropped is the same as one it answered offline. */
  const ask = async (f: AskedFile, args: Record<string, unknown>): Promise<Answer> => {
    try {
      return await d.call(f.runtimeId, f.cmd, { ...f.args, ...args })
    } catch (e) {
      return { status: 503, body: { code: 'RUNTIME_OFFLINE', error: e instanceof Error ? e.message : String(e) } }
    }
  }

  /** Per file: how many reads are in flight, and the streams waiting for one to come back. */
  const turns = new Map<string, { busy: number; waiting: Array<() => void> }>()
  /** Runs `fn` as one of at most MEDIA_READS_PER_FILE reads of `key`; null when `gone()` by the time its turn came. */
  const inTurn = async <T>(key: string, gone: () => boolean, fn: () => Promise<T>): Promise<T | null> => {
    let s = turns.get(key)
    if (!s) turns.set(key, (s = { busy: 0, waiting: [] }))
    const turn = s
    if (turn.busy >= MEDIA_READS_PER_FILE) await new Promise<void>((r) => turn.waiting.push(r))
    else turn.busy += 1
    try {
      return gone() ? null : await fn()
    } finally {
      // The turn goes straight to the next in line, so `busy` only falls when nobody waits
      const next = turn.waiting.shift()
      if (next) next()
      else {
        turn.busy -= 1
        if (turn.busy === 0) turns.delete(key)
      }
    }
  }

  const handle = async (req: Request): Promise<Response> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return status(405)
    const t = askedFileOf(req.url)
    if (t === null) return status(404)
    // The extension is checked before anything is asked of the remote: this scheme reads videos and images only
    const mime = mediaMime(t.path)
    if (!mime) return status(403)
    // A zero-length piece is the look at the file: its size, and the identity every later read must still find. An
    // offline spell is waited out as a piece's is: the player asks again right after a drop (a seek, a retry), and a
    // 503 at once would end an element whose Runtime is back seconds later
    let look = await ask(t, { offset: 0, length: 0 })
    for (const offlineSince = now(); isOffline(look); look = await ask(t, { offset: 0, length: 0 })) {
      if (now() - offlineSince >= MEDIA_OFFLINE_GIVE_UP_MS) return status(503)
      await sleep(MEDIA_OFFLINE_RETRY_MS)
      // The player let the request go meanwhile: nothing more is asked for it
      if (req.signal?.aborted) return status(503)
    }
    // Disconnected on this computer on purpose (remote status design §7.8): not reached, which is not "no such file"
    if (codeOf(look) === 'RUNTIME_DISCONNECTED') return status(503)
    const stat = look.status === 200 ? (look.body as { identity?: unknown; size?: unknown } | null) : null
    if (!stat || typeof stat.identity !== 'string' || typeof stat.size !== 'number' || !Number.isSafeInteger(stat.size) || stat.size < 0) return status(404)
    const size = stat.size
    const since = { identity: stat.identity, size }

    const base = { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' }
    const range = parseRange(req.headers.get('range'), size)
    if (range === 'unsatisfiable') return status(416, { ...base, 'Content-Range': `bytes */${size}` })
    const head = req.method === 'HEAD'
    const key = `${t.runtimeId}\n${JSON.stringify(t.args)}`

    /** The bytes `start..end` (inclusive), a piece per pull. */
    const open = (start: number, end: number): ReadableStream<Uint8Array> => {
      type Piece = { offset: number; want: number; dropped: boolean; gaveUp: boolean; bytes: Promise<Uint8Array | null> }
      /** Asked for and not given yet, in order, and where the one after them starts. */
      let asked: Piece[] = []
      let from = start
      let pulls = 0
      let cancelled = false
      const drop = (): void => {
        for (const p of asked) p.dropped = true
        asked = []
      }
      /** One piece, an offline spell waited out; null once nobody waits for it. Throws what ends the stream. */
      const read = async (p: Piece): Promise<Uint8Array | null> => {
        const { offset, want } = p
        const gone = (): boolean => cancelled || p.dropped
        let offlineSince: number | null = null
        for (;;) {
          const r = await inTurn(key, gone, () => ask(t, { offset, length: want, since }))
          if (r === null || gone()) return null
          if (isOffline(r)) {
            offlineSince ??= now()
            if (now() - offlineSince >= MEDIA_OFFLINE_GIVE_UP_MS) {
              p.gaveUp = true
              throw new Error(`${t.path}: its Runtime could not be reached`)
            }
            await sleep(MEDIA_OFFLINE_RETRY_MS)
            if (gone()) return null
            continue
          }
          // FILE_REPLACED and FILE_SHRANK come here too: the file was written again, and the viewer's look finds the new one
          if (r.status !== 200) throw new Error(`${t.path}: ${codeOf(r) ?? `status ${r.status}`}`)
          const b = r.body as { offset?: unknown; base64?: unknown; sha256?: unknown } | null
          if (!b || b.offset !== offset || typeof b.base64 !== 'string' || typeof b.sha256 !== 'string') throw new Error(`${t.path}: not the piece asked for`)
          const bytes = Buffer.from(b.base64, 'base64')
          if (bytes.length === 0 || bytes.length > want) throw new Error(`${t.path}: not the piece asked for`)
          if (createHash('sha256').update(bytes).digest('hex') !== b.sha256) throw new Error(`${t.path}: a piece did not match its checksum`)
          return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
        }
      }
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            // Nothing beside the first: a player often reads the start of a range and lets the rest go
            pulls += 1
            while (asked.length <= Math.min(MEDIA_AHEAD, pulls - 1) && from <= end) {
              const p: Piece = { offset: from, want: Math.min(pieceBytes, end - from + 1), dropped: false, gaveUp: false, bytes: Promise.resolve(null) }
              p.bytes = read(p)
              // What it throws is told when its turn comes, or never when the stream ended before
              p.bytes.catch(() => {})
              asked.push(p)
              from += p.want
            }
            const p = asked.shift()!
            // Given up before anybody waited for it: that spell may be over
            if (p.gaveUp) p.bytes = read(p)
            const bytes = await p.bytes
            // A read in flight when the player cancelled is let finish and dropped
            if (bytes === null) return
            controller.enqueue(bytes)
            const offset = p.offset + bytes.length
            if (bytes.length < p.want) {
              // Shorter than asked: what was asked for behind it starts elsewhere
              drop()
              from = offset
            }
            if (offset > end) controller.close()
          } catch (e) {
            drop()
            if (!cancelled) controller.error(e)
          }
        },
        cancel() {
          cancelled = true
        }
      })
    }

    if (range === null) {
      const headers = { ...base, 'Content-Length': String(size) }
      return new Response(head || size === 0 ? null : open(0, size - 1), { status: 200, headers })
    }
    const headers = { ...base, 'Content-Range': `bytes ${range.start}-${range.end}/${size}`, 'Content-Length': String(range.end - range.start + 1) }
    return new Response(head ? null : open(range.start, range.end), { status: 206, headers })
  }
  return { handle }
}

let media: { handle(req: Request): Promise<Response> } | null = null

/** Main's call to a Runtime, given once the router that owns the links exists (main/ipc.ts); null takes it away. */
export function registerRemoteMediaCall(call: RemoteMediaCall | null): void {
  media = call ? createRemoteMedia({ call }) : null
}

/** The remote half of the astera-media:// handler (main/index.ts). Until the call is registered there is no Runtime to
 *  ask, which is the answer an unreachable one gets. */
export function remoteMediaHandler(): (req: Request) => Promise<Response> {
  return async (req) => (media ? media.handle(req) : status(503))
}
