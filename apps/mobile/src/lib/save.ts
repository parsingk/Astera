// A file of the computer saved to this phone's own pictures and videos (Mobile M3d design §4.4), one at a time. It is read as a
// film is, whole; the phone shows it to nobody before it is, and what was written of one that ends sooner is dropped.
import type { OutputRow, Said } from '../../../../packages/mobile-client/src'
import type { Say } from '../words'
import { createFilm, type Film, type FilmState } from './film'
import { sizeOf, stopSaid } from './outputs'

/** How long a computer that does not answer is waited for, while the app is on the screen. As a download of the PC's. */
export const LOST_MS = 5 * 60_000

export interface SaveFile {
  runtimeId: string
  /** Which file of that computer. */
  key: string
  name: string
  size: number
  read: Parameters<typeof createFilm>[0]['read']
}
/** `denied`: the person does not let the app add to their pictures. */
export type SaveStopped = 'full' | 'changed' | 'format' | 'denied' | 'lost' | Said
type Of = Pick<SaveFile, 'runtimeId' | 'key' | 'name'>
export type SaveState =
  | { at: 'none' }
  /** `waits`: the computer does not answer, or the one named. */
  | (Of & { at: 'saving'; bytes: number; size: number; waits?: { on?: string } })
  | (Of & { at: 'saved' })
  | (Of & { at: 'failed'; size: number; why: SaveStopped })

export interface Save {
  /** Nothing, while another is saved. */
  start(f: SaveFile): void
  cancel(): void
  /** The connection to this computer is back. */
  retry(runtimeId: string): void
  /** This computer is no longer connected with. */
  forget(runtimeId: string): void
  onScreen(is: boolean): void
  /** What came of this one was read. */
  seen(runtimeId: string, key: string): void
  now(): SaveState
  on(cb: () => void): () => void
}

const MIME: Record<string, string> = {
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/x-m4v',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon'
}
/** As core/files/media.ts has it, which the app cannot reach. */
export const mimeOf = (name: string): string => MIME[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream'

const WHY: Record<string, SaveStopped> = { NO_ROOM: 'full', NOT_ALLOWED: 'denied', FORMAT: 'format' }
const whyOf = (e: unknown): SaveStopped => WHY[String((e as { code?: unknown } | null)?.code)] ?? { say: 'unknown' }

export function createSave(o: {
  phone: {
    /** Rejects with the code `NO_ROOM` or `NOT_ALLOWED`. */
    start(id: string, name: string, mime: string, size: number): Promise<void>
    put(id: string, offset: number, base64: string, sha256: string): Promise<boolean>
    /** Rejects with the code `FORMAT` where the phone keeps none of its kind. */
    end(id: string): Promise<void>
    drop(id: string): Promise<void>
  }
  newId(): string
  after(ms: number, run: () => void): () => void
}): Save {
  let state: SaveState = { at: 'none' }
  let one: { runtimeId: string; stop(to: SaveState): void; film: Film | null; whole: boolean } | null = null
  let lost: (() => void) | null = null
  let shown = true
  const heard = new Set<() => void>()
  const say = (to: SaveState): void => {
    state = to
    heard.forEach((cb) => cb())
  }
  const calm = (): void => {
    lost?.()
    lost = null
  }

  const start = async ({ runtimeId, key, name: path, size, read }: SaveFile): Promise<void> => {
    if (one) return
    const id = o.newId()
    const name = path.slice(path.lastIndexOf('/') + 1)
    const of: Of = { runtimeId, key, name }
    const saving = (bytes: number, waits?: { on?: string }): SaveState => ({ at: 'saving', ...of, bytes, size, ...(waits ? { waits } : {}) })
    const failed = (why: SaveStopped): SaveState => ({ at: 'failed', ...of, size, why })
    const mine = {
      runtimeId,
      film: null as Film | null,
      whole: false,
      stop: (to: SaveState): void => {
        if (one !== mine) return
        one = null
        calm()
        mine.film?.close()
        if (to.at !== 'saved') void o.phone.drop(id).catch(() => {})
        say(to)
      }
    }
    one = mine
    let bytes = 0
    say(saving(0))
    try {
      await o.phone.start(id, name, mimeOf(name), size)
    } catch (e) {
      return mine.stop(failed(whyOf(e)))
    }
    // Called off while the person was asked, before there was anything to drop
    if (one !== mine) return void o.phone.drop(id).catch(() => {})
    const end = (): void => {
      mine.whole = true
      o.phone.end(id).then(
        () => mine.stop({ at: 'saved', ...of }),
        (e) => mine.stop(failed(whyOf(e)))
      )
    }
    const on = (s: FilmState): void => {
      if (s.at === 'ended') return mine.stop(failed(s.why))
      if (s.at === 'waiting') {
        if (shown) lost ??= o.after(LOST_MS, () => mine.stop(failed('lost')))
        return say(saving(bytes, s.on === undefined ? {} : { on: s.on }))
      }
      calm()
      bytes = s.bytes
      say(saving(bytes))
      if (bytes === size) end()
    }
    if (size === 0) return end()
    mine.film = createFilm({ size, read, put: (...a) => o.phone.put(id, ...a), after: o.after, ahead: 0, onState: on })
    mine.film.need(0, size)
  }

  const cancel = (): void => void (one && !one.whole && one.stop({ at: 'none' }))
  return {
    start: (f) => void start(f),
    cancel,
    retry: (runtimeId) => void (one?.runtimeId === runtimeId && one.film?.retry()),
    forget: (runtimeId) => void (one?.runtimeId === runtimeId && cancel()),
    onScreen: (is) => {
      shown = is
      // It is asked for again at once, and waited for from now where there is still no answer
      if (is) one?.film?.retry()
      else calm()
    },
    seen: (runtimeId, key) => void ((state.at === 'saved' || state.at === 'failed') && state.runtimeId === runtimeId && state.key === key && say({ at: 'none' })),
    now: () => state,
    on: (cb) => {
      heard.add(cb)
      return () => void heard.delete(cb)
    }
  }
}

/** How far it is, as "31 / 48 MB". */
export function farSaid(bytes: number, size: number): string {
  const [here, all] = [sizeOf(bytes), sizeOf(size)]
  const unit = all.slice(all.indexOf(' '))
  return `${here.endsWith(unit) ? here.slice(0, -unit.length) : here} / ${all}`
}

/** Why it was not saved, and what is left to do where that is not to try again. */
export function saveSaid(why: SaveStopped, size: number, t: Say): { title: string; sub?: string; then?: 'reopen' | 'settings' | 'nothing' } {
  if (why === 'format') return { title: t('save.format'), then: 'nothing' }
  if (why === 'denied') return { title: t('save.denied'), then: 'settings' }
  if (why === 'lost') return { title: t('save.lost') }
  const { title, sub, again } = stopSaid(why, { rel: '', kind: 'video', size } as OutputRow, t)
  return { title: again === 'retry' ? t('save.failed') : title, ...(sub === undefined ? {} : { sub }), ...(again === 'reopen' ? { then: again } : {}) }
}
