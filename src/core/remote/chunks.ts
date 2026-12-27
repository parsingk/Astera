// Chunked replies (remote runtime design §3.1). A reply over CHUNK_THRESHOLD bytes of JSON goes as chunk frames, each
// carrying at most CHUNK_SIZE bytes as base64, so every frame stays under the 1 MiB frame cap whatever the text's
// encoding. The receiver puts them back in order and refuses a body over the reassembly cap.

/** Just under the frame cap (1 MiB, which a line's bytes are never fewer than its characters): what fits one frame goes as
 *  one. A piece of a file is base64 already, and in a chunk it was made so again: a download took 1.78 times its size over
 *  the network and not 1.33 (remote verification, 2026-12-27). A reader of any age takes a frame up to the cap. */
export const CHUNK_THRESHOLD = 1_000_000
/** The largest frame of the control lane. A larger one that is no result goes on the replies' lane, whole or in chunks: a
 *  few of them on control would pass its hard cap (security audit SEC-1). */
export const CONTROL_FRAME_MAX = 512 * 1024
export const CHUNK_SIZE = 512 * 1024
export const REASSEMBLED_CAP = 64 << 20

export interface ChunkFrame {
  t: 'chunk'
  ref: string
  i: number
  n: number
  data: string
}

export function chunksOf(ref: string, json: string): ChunkFrame[] {
  const bytes = Buffer.from(json, 'utf8')
  const n = Math.max(1, Math.ceil(bytes.length / CHUNK_SIZE))
  const out: ChunkFrame[] = []
  for (let i = 0; i < n; i++) out.push({ t: 'chunk', ref, i, n, data: bytes.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE).toString('base64') })
  return out
}

/** How long a reply whose chunks stopped coming is held, and how many are held at once (performance audit H7): its
 *  connection closed or its stream was dropped, and the rest will never come. */
export const REASSEMBLY_STALE_MS = 2 * 60_000
export const REASSEMBLY_MAX_OPEN = 16

/** Answers the whole JSON text when a ref completes, null while it is still arriving, or an error. A ref with no chunk
 *  for `staleMs`, or the oldest past `maxOpen`, is forgotten. */
export function createReassembler(
  o: {
    cap?: number
    /** What every open ref together may hold (security audit SEC-5); unbounded when left out. */
    totalCap?: number
    now?: () => number
    staleMs?: number
    maxOpen?: number
  } = {}
): { add(f: ChunkFrame): string | null | { error: string }; held(): number } {
  const cap = o.cap ?? REASSEMBLED_CAP
  const totalCap = o.totalCap ?? Number.POSITIVE_INFINITY
  const now = o.now ?? Date.now
  const staleMs = o.staleMs ?? REASSEMBLY_STALE_MS
  const maxOpen = o.maxOpen ?? REASSEMBLY_MAX_OPEN
  const open = new Map<string, { n: number; parts: Buffer[]; bytes: number; at: number }>()
  const forgetOld = (): void => {
    const t = now()
    for (const [ref, h] of open) if (t - h.at > staleMs) open.delete(ref)
    for (const ref of open.keys()) {
      if (open.size <= maxOpen) break
      open.delete(ref)
    }
  }
  return {
    held: () => open.size,
    add: (f) => {
      if (!Number.isInteger(f.n) || f.n < 1 || !Number.isInteger(f.i)) return { error: 'bad chunk' }
      forgetOld()
      let held = open.get(f.ref)
      if (!held) {
        if (f.i !== 0) return { error: 'chunk out of order' }
        held = { n: f.n, parts: [], bytes: 0, at: now() }
        open.set(f.ref, held)
        forgetOld()
      }
      held.at = now()
      if (f.n !== held.n || f.i !== held.parts.length) {
        open.delete(f.ref)
        return { error: 'chunk out of order' }
      }
      const part = Buffer.from(f.data, 'base64')
      held.bytes += part.length
      let total = 0
      for (const h of open.values()) total += h.bytes
      if (held.bytes > cap || total > totalCap) {
        open.delete(f.ref)
        return { error: 'REMOTE_REPLY_TOO_LARGE' }
      }
      held.parts.push(part)
      if (held.parts.length < held.n) return null
      open.delete(f.ref)
      return Buffer.concat(held.parts).toString('utf8')
    }
  }
}
