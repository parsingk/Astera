// Which bytes of a file on the computer are read, and when (Mobile M3d design §4.2). A player says where it stands and gets that
// place first, then what is ahead of it; an image and a file that is saved ask for the whole at once. What came is put into a file
// of the module's, and all of it is of one version of the computer's file.
import type { OutputPiece, Said } from '../../../../packages/mobile-client/src'

/** One question. A larger one is an answer past a million bytes, which the phone's engine is slow to take in. */
export const PIECE = 524_288
export const AT_ONCE = 2
/** How far ahead of a player is read. */
export const AHEAD = 8 << 20
const AGAIN_MS = 5_000

export type FilmState =
  /** `bytes`: how much of it is here; `to`: up to where all of it is, from where the player stands. */
  | { at: 'reading'; bytes: number; to: number }
  /** The computer does not answer, or the one named: it goes on by itself. */
  | { at: 'waiting'; on?: string }
  /** `full`: this phone has no room for it. */
  | { at: 'ended'; why: 'changed' | 'full' | Said }

export interface Film {
  /** The player reads here, or stands here for want of it. */
  need(offset: number, length: number): void
  /** The connection is back. */
  retry(): void
  close(): void
}

export function createFilm(o: {
  size: number
  read(a: { offset: number; length: number; since?: { identity: string; size: number } }): Promise<{ value: OutputPiece } | { problem: Said }>
  /** False for bytes that are not what they were sent as; rejects where there is no room for them. */
  put(offset: number, base64: string, sha256: string): Promise<boolean>
  after(ms: number, run: () => void): () => void
  /** How far ahead of a reader is read. */
  ahead?: number
  onState(s: FilmState): void
}): Film {
  const count = Math.ceil(o.size / PIECE)
  const here = new Set<number>()
  const asked = new Set<number>()
  const broken = new Set<number>()
  /** Where the player stood, the last first: a jump leaves the read before it open until that has its bytes. */
  let places: Array<{ from: number; to: number }> = []
  let version: Pick<OutputPiece, 'identity' | 'size' | 'mtimeMs'> | null = null
  let bytes = 0
  let over = false
  let again: (() => void) | null = null

  const calm = (): void => {
    again?.()
    again = null
  }
  const close = (): void => {
    over = true
    calm()
  }
  const end = (why: Extract<FilmState, { at: 'ended' }>['why']): void => {
    if (over) return
    close()
    o.onState({ at: 'ended', why })
  }
  const next = (): number | undefined => {
    const open = (from: number, to: number): number | undefined => {
      for (let i = from; i <= Math.min(to, count - 1); i++) if (!here.has(i) && !asked.has(i)) return i
      return undefined
    }
    for (const p of places) {
      const i = open(p.from, p.to)
      if (i !== undefined) return i
    }
    return places[0] && open(places[0].to, places[0].to + (o.ahead ?? AHEAD) / PIECE)
  }
  const to = (): number => {
    let i = places[0]?.from ?? 0
    while (here.has(i)) i++
    return Math.min(o.size, i * PIECE)
  }
  const isIt = (p: OutputPiece): boolean =>
    !p.changing && p.size === o.size && (version === null || (p.identity === version.identity && p.mtimeMs === version.mtimeMs))

  const ask = async (i: number): Promise<void> => {
    asked.add(i)
    const offset = i * PIECE
    const length = Math.min(PIECE, o.size - offset)
    const r = await o.read({ offset, length, ...(version ? { since: { identity: version.identity, size: version.size } } : {}) })
    if (over) return
    if ('problem' in r) {
      asked.delete(i)
      const { say, on } = r.problem
      if (say === 'changed') return end('changed')
      if (say !== 'not-reached' && say !== 'busy') return end(r.problem)
      if (again) return
      again = o.after(AGAIN_MS, retry)
      return o.onState({ at: 'waiting', ...(on !== undefined ? { on } : {}) })
    }
    const piece = r.value
    if (!isIt(piece)) return end('changed')
    version ??= piece
    const good = await o.put(offset, piece.base64, piece.sha256).catch(() => null)
    if (over) return
    if (good === null) return end('full')
    asked.delete(i)
    calm()
    if (good) {
      here.add(i)
      bytes += length
      o.onState({ at: 'reading', bytes, to: to() })
    } else if (broken.has(i)) return end('changed')
    else broken.add(i)
    go()
  }
  const go = (): void => {
    places = places.filter((p, k) => k === 0 || Array.from({ length: p.to - p.from + 1 }, (_, n) => p.from + n).some((i) => !here.has(i)))
    while (!over && !again && asked.size < AT_ONCE) {
      const i = next()
      if (i === undefined) return
      void ask(i)
    }
  }
  const retry = (): void => {
    if (!again) return
    calm()
    go()
  }
  return {
    need: (offset, length) => {
      const last = Math.max(offset, Math.min(offset + length, o.size) - 1)
      const [from, to] = [Math.floor(offset / PIECE), Math.min(count - 1, Math.floor(last / PIECE))]
      places = [{ from, to }, ...places.filter((p) => p.from !== from || p.to !== to)]
      go()
    },
    retry,
    close
  }
}
