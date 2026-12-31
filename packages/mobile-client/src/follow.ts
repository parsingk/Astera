// What the computer says changed (Mobile M2 design §8). A place in its events is taken before anything is read, so nothing
// that happens between the two is missed; then one question at a time waits there for what comes. Where the place is lost,
// everything is read again from a new one.
import type { Calls } from './calls'
import type { Platform } from './platform'
import { isRecord } from './wire'

/** What an event says happened, and to what. What it became is read, never taken from here. */
export interface Heard {
  type: string
  jobId?: string
  runId?: string
  taskId?: string
  sessionId?: string
}
export type Kind = 'jobs' | 'questions' | 'sessions' | 'activity'
/** Off the screen: those that change what happened, by the names the computer has for them. Any other would wake the phone for
 *  nothing. */
export const REST_TYPES: readonly string[] = [
  'run.started', 'run.paused', 'run.resumed', 'run.completed', 'run.failed',
  'question.created', 'question.answered',
  'session.input_needed', 'session.turn_ended', 'session.limit_waiting', 'session.account_switched'
]

/** The computer answers sooner when something happens. */
const WAIT_MS = 25_000
/** Off the screen each question wakes the phone, so it is one in four minutes. */
const REST_WAIT_MS = 240_000
/** An answer's own time over the wait. */
const OVER_MS = 20_000
const AGAIN_MS = 5_000
/** An answer with nothing in it, given sooner than this, is followed by a rest of as long. */
const REST_MS = 1_000

const KINDS: Readonly<Record<string, readonly Kind[]>> = {
  job: ['jobs'],
  task: ['jobs'],
  completion: ['jobs'],
  github: ['jobs'],
  // A Run that ends takes its open questions with it
  run: ['jobs', 'questions', 'activity'],
  question: ['jobs', 'questions', 'activity'],
  // What a Job waits for a person for may be on its session's screen
  session: ['sessions', 'jobs', 'activity']
}
const ALL: readonly Kind[] = ['jobs', 'questions', 'sessions', 'activity']

/** The lists an event touches: all of them for one a newer Astera made up. */
export function kindsOf(type: string): Kind[] {
  const family = type.split('.')[0]
  return [...(Object.hasOwn(KINDS, family) ? KINDS[family] : ALL)]
}

const IDS = ['jobId', 'runId', 'taskId', 'sessionId'] as const
function heardOf(v: unknown): Heard | null {
  if (!isRecord(v) || typeof v.type !== 'string') return null
  const e: Heard = { type: v.type }
  for (const k of IDS) {
    const id = v[k]
    if (typeof id === 'string') e[k] = id
  }
  return e
}
function pageOf(body: unknown): { events: unknown[]; cursor: string; gap: boolean } | null {
  if (!isRecord(body) || !Array.isArray(body.events) || typeof body.cursor !== 'string') return null
  return { events: body.events, cursor: body.cursor, gap: body.gap === true }
}

export function createFollow(o: {
  calls: Pick<Calls, 'call'>
  platform: Pick<Platform, 'after' | 'now'>
  /** Everything is to be read, from here on: the place in the events is taken. */
  onAll(): void
  /** At rest with nothing in it as well, where a whole wait brought nothing. */
  onHeard(e: Heard[]): void
}): {
  start(): void
  stop(): void
  /** Waits longer at a time from the next question on; turned off, everything is read again. */
  rest(on: boolean): void
} {
  let running = false
  let resting = false
  let turn = 0
  let stopTimer = (): void => {}
  /** The place was lost, and no answer was good since: the next time is not at once. */
  let lost = false
  /** This computer does not know all of `REST_TYPES`. */
  let older = false

  const stop = (): void => {
    running = false
    turn++
    stopTimer()
  }
  const later = (ms: number, run: () => void): void => {
    stopTimer = o.platform.after(ms, run)
  }
  const lose = (): void => {
    if (lost) return later(AGAIN_MS, () => void take())
    lost = true
    void take()
  }

  const take = async (): Promise<void> => {
    const mine = turn
    const r = await o.calls.call('events-poll', { tail: true })
    if (mine !== turn || (r.ok === null && r.why !== 'late')) return
    const page = r.ok ? pageOf(r.body) : null
    if (!page) return later(AGAIN_MS, () => void take())
    o.onAll()
    if (mine === turn) void poll(page.cursor)
  }

  const poll = async (after: string, plain = older): Promise<void> => {
    const mine = turn
    const asked = o.platform.now()
    const waitMs = resting ? REST_WAIT_MS : WAIT_MS
    const chosen = resting && !plain
    const r = await o.calls.call('events-poll', { after, waitMs, ...(chosen ? { types: REST_TYPES.join(',') } : {}) }, { ms: waitMs + OVER_MS })
    if (mine !== turn || (r.ok === null && r.why !== 'late')) return
    // It does not know the place, another boot's or one its log let go of, or one of the names
    if (r.ok === false && r.status === 400) return chosen ? void poll(after, true) : lose()
    const page = r.ok ? pageOf(r.body) : null
    if (!page) return later(AGAIN_MS, () => void take())
    if (page.gap) return lose()
    lost = false
    older = plain
    const heard = page.events.map(heardOf).filter((e) => e !== null)
    const early = heard.length === 0 && o.platform.now() - asked < REST_MS
    if (heard.length > 0 || (resting && !early)) o.onHeard(heard)
    if (mine !== turn) return
    if (early) later(REST_MS, () => void poll(page.cursor))
    else void poll(page.cursor)
  }

  const start = (): void => {
    stop()
    running = true
    lost = older = false
    void take()
  }

  return {
    start,
    stop,
    rest: (on) => {
      if (resting === on) return
      resting = on
      if (running && !on) start()
    }
  }
}
