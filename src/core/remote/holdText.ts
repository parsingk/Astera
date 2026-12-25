// What a start that was held back is told (remote short resources design §5.2): English, for a command line, an agent
// and the Host's log. The app words a hold itself, in the person's language, from the same figures.
import { gbFigure, gbTenths } from './overview'
import { HOLDS_WORK, holdOf, type Hold } from './limits'

/** The figure that says why, as short as a status line needs: `3 GB free`, `15.4 of 16 GB in use`, `6 of 6`. */
export function holdFigure(h: Hold): string {
  if (h.why === 'disk') return `${gbFigure(h.free)} GB free`
  if (h.why === 'memory') return `${gbTenths(h.total - h.available)} of ${gbFigure(h.total)} GB in use`
  return `${h.open} of ${h.limit}`
}

/** One sentence: why nothing starts, that it is a wait and not a failure, and when asking again is worth it. */
export function holdSentence(h: Hold): string {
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
