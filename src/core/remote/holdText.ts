// What a start that was held back is told (remote short resources design §5.2): English, for a command line, an agent
// and the Host's log. The app words a hold itself, in the person's language, from the same figures.
import { gbFigure, gbTenths } from './overview'
import { HOLDS_WORK, holdOf, type GateFigures, type Hold } from './limits'

/** Under this much free, a disk is full for the record of a work agent that ended (design §5.7): too little to write
 *  a commit or a report into. Far under the amount the gate keeps free, which is room to start work in. */
export const DISK_FULL_BYTES = 100 * 1024 ** 2

/** What the Runtime was short of when a work agent ended, as one clause for the Task's own record, or null when it
 *  was short of nothing. The disk first, as the gate names it; a figure that says nothing is no reason. */
export function shortNote(f: GateFigures): string | null {
  if (f.disk !== null && Number.isFinite(f.disk.free) && f.disk.free >= 0 && f.disk.free < DISK_FULL_BYTES)
    return `the Runtime's disk was full (${Math.floor(f.disk.free / 1024 ** 2)} MB free)`
  const m = f.memory
  if (m === null || f.limits.freeMemoryPercent <= 0) return null
  if (!Number.isFinite(m.total) || !Number.isFinite(m.available) || m.total <= 0) return null
  return (m.available / m.total) * 100 < f.limits.freeMemoryPercent
    ? `the Runtime was short of memory (${gbTenths(m.total - m.available)} of ${gbFigure(m.total)} GB in use)`
    : null
}

/** The figure that says why, as short as a status line needs: `3 GB free`, `15.4 of 16 GB in use`, `6 of 6`, `1.6.0`. */
export function holdFigure(h: Hold): string {
  if (h.why === 'update') return h.version
  if (h.why === 'away') return 'not asked for in a day'
  if (h.why === 'disk') return `${gbFigure(h.free)} GB free`
  if (h.why === 'memory') return `${gbTenths(h.total - h.available)} of ${gbFigure(h.total)} GB in use`
  return `${h.open} of ${h.limit}`
}

/** One sentence: why nothing starts, that it is a wait and not a failure, and when asking again is worth it. */
export function holdSentence(h: Hold): string {
  if (h.why === 'update')
    return `this Runtime is about to change to ${h.version}, so a Job's work agent waits to start; nothing failed, and it starts by itself on the new version. End your turn rather than asking again: the change waits for the turns under way`
  if (h.why === 'away')
    return 'the computer that handed this work over has not asked for it for a day, so no work agent starts for it; nothing failed, and it starts by itself once that computer connects again'
  if (h.why === 'disk')
    return `this Runtime is short of disk (${holdFigure(h)}, and it keeps ${gbFigure(h.keep)} GB free), so a Job's work agent waits to start; nothing failed, and it starts by itself once there is room. Free some space, then ask again`
  if (h.why === 'memory')
    return `this Runtime is short of memory (${holdFigure(h)}, and it keeps ${h.keepPercent}% available), so a Job's work agent waits to start; nothing failed, and it starts by itself once there is room. Ask again in a minute`
  return `this Runtime runs ${h.limit} of the Jobs' work agents at once and ${holdFigure(h)} are open, so this one waits to start; nothing failed, and it starts by itself when one ends. Ask again after one ends`
}

/** The answer a start that was held back gets: 409 with `code` and the reason at the top of the body, and **no
 *  `retry`**. That mark is a leaving Host's, which ends the dispatch loop's whole round; this is one slot waiting. */
export function holdRefusal(hold: Hold): { status: 409; body: { error: string; code: typeof HOLDS_WORK; hold: Hold } } {
  return { status: 409, body: { error: holdSentence(hold), code: HOLDS_WORK, hold } }
}

/** The hold an answer carries when it is one of those, else null. */
export function refusedHold(reply: { status: number; body: unknown }): Hold | null {
  if (reply.status !== 409) return null
  const body = reply.body as { code?: unknown; hold?: unknown } | null
  return body?.code === HOLDS_WORK ? holdOf(body.hold) : null
}
