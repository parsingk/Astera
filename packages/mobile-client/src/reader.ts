// One thing that is read again and again (Mobile M2 design §8): one question at a time, and what was asked for meanwhile is
// one question more after it, so what is shown is never older than what was heard. What it had stays while the connection is
// gone or an answer cannot be read, with the time it was read; it goes when this phone may not see it any more.
import type { Calls } from './calls'
import type { Platform } from './platform'
import { said, type Said } from './says'

export interface View<T> {
  value: T | null
  /** When the value was read, by this phone's clock. */
  readAt: number | null
  /** It is of an earlier start of the app, and was not read since. */
  kept: boolean
  /** Why the last read gave nothing. */
  problem: Said | null
}

/** Before a read the computer did not answer, or was too busy for, is made again. */
const AGAIN_MS = 5_000
const CLOSED: ReadonlySet<Said['say']> = new Set(['not-allowed', 'names-only', 'gone'])

export interface Reader<T> {
  ask(): void
  view(): View<T>
  /** What was kept from before, while nothing was read. */
  keep(value: T, readAt: number): void
  /** The connection went: nothing is asked until the next `ask`. */
  ended(): void
  /** Forgets it. */
  clear(): void
}

export function createReader<T>(o: {
  cmd: string
  args: Record<string, unknown>
  /** null for a shape it does not know. */
  read(body: unknown): T | null
  /** How long after a read the next is made with nobody asking; null for never. */
  every(): number | null
  calls: Pick<Calls, 'call'>
  platform: Pick<Platform, 'after' | 'now'>
  onView(v: View<T>): void
}): Reader<T> {
  let view: View<T> = { value: null, readAt: null, kept: false, problem: null }
  let reading = false
  let again = false
  let turn = 0
  let stop = (): void => {}

  const show = (v: View<T>): void => {
    view = v
    o.onView(v)
  }
  const later = (ms: number | null): void => {
    if (ms !== null) stop = o.platform.after(ms, ask)
  }
  const ask = (): void => {
    if (reading) again = true
    else void read()
  }
  const read = async (): Promise<void> => {
    stop()
    reading = true
    again = false
    const mine = turn
    const r = await o.calls.call(o.cmd, o.args)
    if (mine !== turn) return
    reading = false
    // The next connection asks
    if (r.ok === null && r.why !== 'late') return
    if (r.ok === null) return later(AGAIN_MS)
    if (r.ok) {
      const value = o.read(r.body)
      show(value === null ? { ...view, problem: { say: 'unknown', code: 'SHAPE' } } : { value, readAt: o.platform.now(), kept: false, problem: null })
    } else {
      const problem = said(r)
      show(CLOSED.has(problem.say) ? { value: null, readAt: null, kept: false, problem } : { ...view, problem })
      if (problem.say === 'busy') return later(AGAIN_MS)
    }
    // Whoever was shown it may have closed it
    if (mine !== turn) return
    if (again) void read()
    else later(o.every())
  }
  const ended = (): void => {
    turn++
    stop()
    reading = false
    again = false
  }
  return {
    ask,
    view: () => view,
    keep: (value, readAt) => {
      if (view.readAt === null) view = { value, readAt, kept: true, problem: null }
    },
    ended,
    clear: () => {
      ended()
      view = { value: null, readAt: null, kept: false, problem: null }
    }
  }
}
