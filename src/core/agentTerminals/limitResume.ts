// When an Antigravity terminal session is stuck on its quota limit, when to retry, and what to do at the retry time
// (release step 9). Pure and node-free: the Host module drives it and passes the clock in as `now`.
import type { SessionState } from '../hooks/sessionState'
import { RETRY_FALLBACK_MS, RETRY_MARGIN_MS, RETRY_MIN_FLOOR_MS } from '../rolling/retry'
import type { ProgramState } from '../terminal/programStatus'
import type { AgentUsageBuckets } from './usage'

/** A turn that ended this long ago with no output at all is read as a limit stop. */
export const LIMIT_QUIET_MS = 30_000
/** The wait before looking again when the session was not ready at the retry time. */
export const LIMIT_RECHECK_MS = 60_000
/** A resumed session must stay healthy this long before the wait is called over. */
export const LIMIT_HEALTHY_MS = 60_000
/** How long a resumed session may take to become ready. */
export const LIMIT_READY_MS = 120_000

export interface LimitStop {
  bucket: string
  resetTime: string
  weekly: boolean
}

/** The bucket at 0 whose reset is still ahead and latest, or null. */
export function limitStopOf(buckets: AgentUsageBuckets | null, now: number): LimitStop | null {
  if (!buckets) return null
  let best: LimitStop | null = null
  let bestAt = -Infinity
  for (const [bucket, b] of Object.entries(buckets)) {
    if (b.remainingFraction !== 0) continue
    const at = Date.parse(b.resetTime)
    if (!(at > now) || at <= bestAt) continue
    best = { bucket, resetTime: b.resetTime, weekly: bucket.endsWith('weekly') }
    bestAt = at
  }
  return best
}

export function limitRetryAt(resetTime: string | null, now: number): number {
  const at = resetTime === null ? NaN : Date.parse(resetTime)
  if (Number.isNaN(at)) return now + RETRY_FALLBACK_MS
  return Math.max(at + RETRY_MARGIN_MS, now + RETRY_MIN_FLOOR_MS)
}

/** When a wait an earlier Host left in the record is retried: its own `retryAt`, or a minute from now when that has passed
 *  or is nearer, so a Host restart never retries at once. `retryAt` is an ISO time the caller checked. */
export function limitRestoreAt(retryAt: string, now: number): number {
  return Math.max(Date.parse(retryAt), now + RETRY_MIN_FLOOR_MS)
}

export interface TurnWatch {
  endedAt: number | null
  outputAtStart: number | null
  flagged: boolean
}
export const TURN_NONE: TurnWatch = { endedAt: null, outputAtStart: null, flagged: false }

/**
 * A turn starts only on a move from `waiting` into `working`: a send at an idle input box. A move into `working` from
 * `unknown` (a start, or a reopen's first report) starts none and drops the turn watched, so its end is never read as a
 * limit stop: a reopen's start-up blip at 0% is no refused turn (Review Focus 1, ruling R4). A turn ends on a move from
 * `working` back to `waiting` with no prompt.
 */
export function turnOnState(
  w: TurnWatch,
  prev: SessionState,
  next: SessionState,
  prompt: 'permission' | 'question' | null,
  outputTokens: number | null,
  now: number,
): TurnWatch {
  if (next === 'working' && prev === 'waiting') return { endedAt: null, outputAtStart: outputTokens, flagged: false }
  if (next === 'working' && prev !== 'working') return TURN_NONE
  if (prev === 'working' && next === 'waiting' && prompt === null) return { ...w, endedAt: now }
  return w
}

/**
 * Only a raw `error`, or a `blocked` with no kind, flags the turn. A `blocked` with a kind is a card (the agent asking
 * the person: permission, question) or a sign-in screen (auth); a card on the turn that spent the quota must not raise
 * a limit banner over the card.
 */
export function turnOnOsc(w: TurnWatch, state: ProgramState, kind?: 'permission' | 'question' | 'auth'): TurnWatch {
  if (state === 'error' || (state === 'blocked' && kind === undefined)) return { ...w, flagged: true }
  return w
}

export function stuckOnLimit(w: TurnWatch, outputTokens: number | null, buckets: AgentUsageBuckets | null, now: number): LimitStop | null {
  const stop = limitStopOf(buckets, now)
  if (!stop) return null
  if (w.outputAtStart === null || outputTokens !== w.outputAtStart) return null
  if (w.flagged) return stop
  if (w.endedAt !== null && now - w.endedAt >= LIMIT_QUIET_MS) return stop
  return null
}

export type LimitFire = 'type' | 'resume' | 'rewait' | 'recheck' | 'done' | 'no-conversation'

export function limitFireOf(f: {
  alive: boolean
  state: SessionState
  prompt: 'permission' | 'question' | null
  buckets: AgentUsageBuckets | null
  outputSinceArm: boolean
  conversationId?: string
  now: number
}): LimitFire {
  if (f.outputSinceArm) return 'done'
  if (limitStopOf(f.buckets, f.now) !== null) return 'rewait'
  if (!f.alive) return f.conversationId ? 'resume' : 'no-conversation'
  if (f.state === 'waiting' && f.prompt === null) return 'type'
  return 'recheck'
}
