// The Host waits out an Antigravity terminal session's spent quota and continues it (release step 9, spec §4.9), for a
// session whose record carries the person's choice (`limitResume`); every other session is left alone. The decisions are
// core/agentTerminals/limitResume.ts's; this holds one watch and at most one wait per session, its timers, and what is
// told and typed.
//
// - **Watch.** Each session's turn (`TurnWatch`) from the manager's signals (`turnOnState`) and agy's raw OSC 7501 records
//   (`turnOnOsc`), and the output tokens and quota of its last status read. A turn's end is looked at again
//   LIMIT_QUIET_MS later (`stuckOnLimit`), a flagged turn at once as well. Screen text is never read: two signals or nothing
//   (spec §4.9, "글자만 보고는 발동하지 않는다").
// - **Arm.** The wait goes into the record (`setLimitWait`), so a Host restart finds it, and Claude's own `waiting` roll
//   state is published: the banner, the Slack post and the desktop notice are a Claude session's. The stuck turn is spent
//   on it: another wait needs a turn of its own.
// - **While it waits**, output past the count it armed at says the person went on by hand, and the wait ends right then:
//   no banner and no held schedule for the days a weekly wait can last. A stop (the person ended the session) ends it too;
//   an end with no stop (a crash, the Host leaving) keeps it.
// - **At the retry time** (`limitFireOf`) it types the continue text through the one input path (`deliver`, `by: 'limit'`),
//   or reopens an ended session on its conversation (`resume`) and types at its first idle input box. **Nothing is typed
//   unless the session is idle with no prompt** (spec §2: an Enter at a card approves it): a card at the retry time is
//   looked at again LIMIT_RECHECK_MS later, and a reopened session whose first word is a card, a trust or a sign-in
//   screen is left to the person. One text per wait: the record's wait is cleared before the text goes, so a Host that
//   dies during the send finds nothing to type again, and a `typed: true` (the Enter withheld) is never typed again.
// - **Then**, a session that starts no turn within LIMIT_HEALTHY_MS of the text is told as stalled. Every episode ends
//   in `none`, so the scheduler, which a `waiting` holds, is let go.
//
// A timer can fire a little early by the clock (Node's, about 1 ms; a wall clock set back, more): a look or a retry is
// read at its own due time, never earlier, so an early timer misses nothing.
//
// Imports only core modules and the Host's own: this bundles into the Host.
import type { AgentLimitChoice, AgentLimitWait } from '../core/agentTerminals/limitChoice'
import {
  LIMIT_HEALTHY_MS,
  LIMIT_QUIET_MS,
  LIMIT_READY_MS,
  LIMIT_RECHECK_MS,
  limitFireOf,
  limitRestoreAt,
  limitRetryAt,
  limitStopOf,
  stuckOnLimit,
  turnOnOsc,
  turnOnState,
  TURN_NONE,
  type LimitStop,
  type TurnWatch
} from '../core/agentTerminals/limitResume'
import type { AgentUsageBuckets } from '../core/agentTerminals/usage'
import type { SessionState } from '../core/hooks/sessionState'
import type { AgentTerminalSignal, HostSession } from '../core/orchestration/command'
import type { AgentInputResult } from '../core/sessions/agentInput'
import type { RollStateEvent } from '../core/types'
import type { AgentTerminalManager, AgyEvent } from './agentTerminals'

export interface AgentLimitResumeDeps {
  terminals: Pick<AgentTerminalManager, 'subscribe' | 'onAgyEvent' | 'turnOf' | 'resume' | 'limitOf' | 'setLimitWait' | 'list'>
  /** The one input path, as the limit (`agentInput.deliver(id, text, 'limit')`). */
  deliver(id: string, text: string): Promise<AgentInputResult>
  /** The quota last stored for the registration (usage.json), for a session that is not running. */
  storedBuckets(agentId: string): Promise<AgentUsageBuckets | null>
  /** The Host's roll fan-out (rollingWiring's `publishRollState`), or the apps alone on a Host that rolls nothing. */
  publish(e: RollStateEvent): void
  /** `rolling.continuePrompt` in the Host's language. */
  defaultText(): string
  now(): number
  /** Test seams; absent, the global timers, which never keep the Host up. */
  setTimeout?(fn: () => void, ms: number): unknown
  clearTimeout?(h: unknown): void
  log(m: string): void
}

export interface AgentLimitResume {
  /** The waits an earlier Host left in the records, armed again. Run after the manager's own `boot()`. Never rejects. */
  boot(): Promise<void>
  /** The last lasting roll state published for the session (`waiting`), else null: the `roll-state` command's answer. */
  stateOf(id: string): RollStateEvent | null
  /** Stops every watch and timer; the records keep their waits for the next Host. */
  dispose(): void
}

/** `idle`: no wait. `waiting`: armed, the retry (or a re-check) timed. `resuming`: an ended session reopened, its first
 *  idle input box awaited. `typing`: the text on its way. `health`: typed, a turn awaited. */
type Phase = 'idle' | 'waiting' | 'resuming' | 'typing' | 'health'

interface Watch {
  turn: TurnWatch
  /** The state its last signal said: a turn's start and end are moves from it. */
  last: SessionState
  /** Its last status read's, kept while a read leaves them out; the output count starts over with each run of its pty. */
  outputTokens: number | null
  buckets: AgentUsageBuckets | null
  /** The look LIMIT_QUIET_MS after a turn's end. */
  quiet: unknown
  phase: Phase
  wait: AgentLimitWait | null
  /** Whether the record holds the wait, as far as this module wrote or read it: cleared before the text goes. */
  recorded: boolean
  /** The retry, re-check, first-idle or health timer, whichever the phase has. */
  timer: unknown
  /** Bumped whenever a wait begins or ends: what an earlier one left under way (a read, a send, a reopen) then does nothing. */
  gen: number
}

/** The longest delay a timer takes (Node's own limit); a longer wait is timed in parts, never fired early. */
const MAX_DELAY_MS = 2 ** 31 - 1

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code
  return typeof c === 'string' ? c : messageOf(e)
}
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** A wait as an earlier Host wrote it, read only when every field is what it writes: a hand-edited or damaged one is not
 *  armed. */
function wellFormedWait(v: unknown): v is AgentLimitWait {
  if (!isObject(v)) return false
  return (
    typeof v.retryAt === 'string' &&
    !Number.isNaN(Date.parse(v.retryAt)) &&
    (v.resetTime === null || typeof v.resetTime === 'string') &&
    typeof v.weekly === 'boolean' &&
    (v.outputAtArm === null || (typeof v.outputAtArm === 'number' && Number.isFinite(v.outputAtArm)))
  )
}

export function createAgentLimitResume(d: AgentLimitResumeDeps): AgentLimitResume {
  const watches = new Map<string, Watch>()
  /** The last lasting state told per session (`waiting`), for `stateOf`. */
  const lasting = new Map<string, RollStateEvent>()
  /** The text a reopened session gets at its first idle input box. */
  const pendingText = new Map<string, string>()
  let disposed = false
  const log = (m: string): void => {
    try {
      d.log(m)
    } catch {
      // a log that throws is no reason for a wait to fail
    }
  }
  const setT =
    d.setTimeout ??
    ((fn: () => void, ms: number): unknown => {
      const h = setTimeout(fn, ms)
      h.unref?.()
      return h
    })
  const clearT = d.clearTimeout ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))

  /** The session's record when its person chose the limit resume, else null: a session without it is never watched. */
  function choiceOf(id: string): { agentId: string; conversationId?: string; limitResume: AgentLimitChoice; limitWait?: AgentLimitWait } | null {
    const l = d.terminals.limitOf(id)
    if (l === undefined || l.preset !== 'antigravity' || !isObject(l.limitResume)) return null
    return { agentId: l.agentId, limitResume: l.limitResume, ...(l.conversationId ? { conversationId: l.conversationId } : {}), ...(l.limitWait !== undefined ? { limitWait: l.limitWait } : {}) }
  }
  /** The record's own text, else the default. */
  const textOf = (c: AgentLimitChoice): string => (typeof c.prompt === 'string' && c.prompt.trim() !== '' ? c.prompt : d.defaultText())

  function watchOf(id: string): Watch {
    let w = watches.get(id)
    if (w === undefined) {
      w = { turn: TURN_NONE, last: 'unknown', outputTokens: null, buckets: null, quiet: null, phase: 'idle', wait: null, recorded: false, timer: null, gen: 0 }
      watches.set(id, w)
    }
    return w
  }
  const current = (w: Watch, gen: number): boolean => !disposed && w.gen === gen

  function publish(e: RollStateEvent): void {
    if (e.state === 'waiting') lasting.set(e.sessionId, e)
    else if (e.state === 'none') lasting.delete(e.sessionId)
    try {
      d.publish(e)
    } catch (err) {
      log(`agent terminal ${e.sessionId}: its limit state ${e.state} could not be told (${messageOf(err)})`)
    }
  }
  /** The record's write, settled once the manager's registry write has: callers that must not go on before it await it;
   *  the rest let it run. Never rejects. */
  const writeWait = async (id: string, wait: AgentLimitWait | null): Promise<void> => {
    try {
      await d.terminals.setLimitWait(id, wait)
    } catch (err) {
      log(`agent terminal ${id}: its limit wait could not be written (${messageOf(err)})`)
    }
  }
  const recordWait = (id: string, w: Watch, wait: AgentLimitWait): void => {
    void writeWait(id, wait)
    w.recorded = true
  }
  /** The record's wait goes, once: a record already cleared (before a send) is not written again. Settles when the write
   *  has. */
  const clearRecord = (id: string, w: Watch): Promise<void> => {
    if (!w.recorded) return Promise.resolve()
    w.recorded = false
    return writeWait(id, null)
  }

  function clearTimer(w: Watch): void {
    if (w.timer !== null) clearT(w.timer)
    w.timer = null
  }
  function clearQuiet(w: Watch): void {
    if (w.quiet !== null) clearT(w.quiet)
    w.quiet = null
  }
  /** `fn(due)` at `due`, in parts past the longest delay a timer takes, as the watch's one timer. `fn` is handed its own due
   *  time: a timer that fires early by the clock is read as on time. */
  function setTimer(w: Watch, due: number, fn: (due: number) => void): void {
    clearTimer(w)
    const step = (left: number): void => {
      const part = Math.min(left, MAX_DELAY_MS)
      w.timer = setT(() => {
        w.timer = null
        if (disposed) return
        if (left > part) step(left - part)
        else fn(due)
      }, part)
    }
    step(Math.max(0, due - d.now()))
  }
  /** The waiting state told again with the time the session will next be looked at, as the same stop (`reattach`: no new
   *  Slack post or notice): a banner must not keep a retry time that has passed. */
  function republishWaiting(id: string, w: Watch, at: number): void {
    const wait = w.wait
    if (wait === null) return
    w.wait = { ...wait, retryAt: new Date(at).toISOString() }
    publish({ sessionId: id, state: 'waiting', nextRetryAt: new Date(at).toISOString(), retryOnly: true, scope: wait.weekly ? 'weekly' : 'session', reattach: true })
  }
  const recheck = (id: string, w: Watch): void => {
    const at = d.now() + LIMIT_RECHECK_MS
    republishWaiting(id, w, at)
    setTimer(w, at, (due) => void fire(id, w, due))
  }

  /** The wait is over: its record and timer go, and `states` are told in order. */
  function finish(id: string, w: Watch, states: Array<'stalled' | 'none'>): void {
    clearTimer(w)
    w.gen += 1
    w.phase = 'idle'
    w.wait = null
    pendingText.delete(id)
    void clearRecord(id, w)
    for (const state of states) publish({ sessionId: id, state })
  }
  const giveUp = (id: string, w: Watch, why: string): void => {
    log(`agent terminal ${id}: not continued after its limit (${why}); the person is told it stalled`)
    finish(id, w, ['stalled', 'none'])
  }

  /** A wait begins: written to the record (not one read back from it), told, and timed for `at` (its own retry time unless
   *  given). */
  function startWait(id: string, w: Watch, wait: AgentLimitWait, o: { write: boolean; reattach?: true; at?: number }): void {
    clearQuiet(w)
    w.turn = TURN_NONE
    w.gen += 1
    w.phase = 'waiting'
    w.wait = wait
    if (o.write) recordWait(id, w, wait)
    else w.recorded = true
    const at = o.at ?? Date.parse(wait.retryAt)
    publish({ sessionId: id, state: 'waiting', nextRetryAt: new Date(at).toISOString(), scope: wait.weekly ? 'weekly' : 'session', ...(o.reattach ? { reattach: true } : {}) })
    setTimer(w, at, (due) => void fire(id, w, due))
  }

  function arm(id: string, w: Watch, stop: LimitStop): void {
    const now = d.now()
    const wait: AgentLimitWait = { resetTime: stop.resetTime, weekly: stop.weekly, retryAt: new Date(limitRetryAt(stop.resetTime, now)).toISOString(), outputAtArm: w.outputTokens }
    log(`agent terminal ${id}: stuck on its limit (${stop.bucket} at 0 until ${stop.resetTime}); it is asked to go on at ${wait.retryAt}`)
    startWait(id, w, wait, { write: true })
  }

  /** Whether the session's last turn is a limit stop at `now`; armed when it is. A session already waiting is not armed
   *  again. */
  function look(id: string, w: Watch, now: number): void {
    if (disposed || w.phase !== 'idle' || choiceOf(id) === null) return
    const stop = stuckOnLimit(w.turn, w.outputTokens, w.buckets, now)
    if (stop !== null) arm(id, w, stop)
  }

  function turnEnded(id: string, w: Watch): void {
    clearQuiet(w)
    if (w.phase !== 'idle') return
    if (w.turn.flagged) look(id, w, d.now())
    if (w.phase !== 'idle') return
    w.quiet = setT(() => {
      w.quiet = null
      // At the quiet's own end even when the timer fired early by the clock: else `stuckOnLimit` would find the quiet
      // short by a millisecond, and nothing would look again
      const endedAt = w.turn.endedAt
      look(id, w, endedAt === null ? d.now() : Math.max(d.now(), endedAt + LIMIT_QUIET_MS))
    }, LIMIT_QUIET_MS)
  }

  /** The text, once. The record's wait goes first, so a Host that dies once the text is in never types it again (ruling
   *  R5). `ok`: the wait is over and a turn is awaited. A BUSY with nothing typed writes the wait back and waits for the
   *  next look. Any other answer (the Enter withheld, the session ended or gone) is left to the person: typing again would
   *  type twice. */
  async function type(id: string, w: Watch, text: string): Promise<void> {
    const gen = w.gen
    const wait = w.wait
    w.phase = 'typing'
    publish({ sessionId: id, state: 'nudged' })
    // The record's wait is cleared, and the clear has settled, before the text goes (ruling R6): a Host that dies once the
    // text is in finds nothing to type again
    await clearRecord(id, w)
    // A stop, or the Host leaving, during the write: nothing is typed
    if (w.gen !== gen) return
    if (disposed) {
      if (wait !== null) recordWait(id, w, wait)
      return
    }
    let r: AgentInputResult | null = null
    try {
      r = await d.deliver(id, text)
    } catch (e) {
      log(`agent terminal ${id}: its continue text could not be sent (${messageOf(e)})`)
    }
    const nothingTyped = r !== null && r.ok === false && r.code === 'BUSY' && r.typed !== true
    if (w.gen !== gen) return
    if (disposed) {
      // The Host is leaving: a wait that typed nothing is the next Host's to retry
      if (nothingTyped && wait !== null) recordWait(id, w, wait)
      return
    }
    if (r?.ok === true) {
      finish(id, w, ['none'])
      w.phase = 'health'
      log(`agent terminal ${id}: asked to go on after its limit`)
      setTimer(w, d.now() + LIMIT_HEALTHY_MS, () => {
        w.phase = 'idle'
        w.gen += 1
        log(`agent terminal ${id}: started no turn within ${LIMIT_HEALTHY_MS} ms of its continue text; the person is told it stalled`)
        publish({ sessionId: id, state: 'stalled' })
        publish({ sessionId: id, state: 'none' })
      })
      return
    }
    if (nothingTyped) {
      // Nothing went in: the wait goes back into the record and on, and the banner the `nudged` took down comes back, as
      // the same stop (no new Slack post or notice)
      w.phase = 'waiting'
      if (wait !== null) recordWait(id, w, wait)
      recheck(id, w)
      return
    }
    const typed = r !== null && (r.code === 'BUSY' || r.code === 'ENDED') && r.typed === true
    giveUp(id, w, r === null ? 'the send failed' : typed ? `the text went in but its Enter was withheld (${r.code})` : r.code)
  }

  /** An ended session, reopened on its conversation; typed into at its first idle input box (the signal handler's part). */
  async function reopen(id: string, w: Watch, text: string): Promise<void> {
    const gen = w.gen
    w.phase = 'resuming'
    pendingText.set(id, text)
    setTimer(w, d.now() + LIMIT_READY_MS, () => giveUp(id, w, `no idle input box within ${LIMIT_READY_MS} ms of its reopening`))
    try {
      await d.terminals.resume(id, { callerBoxed: false })
      if (current(w, gen)) log(`agent terminal ${id}: reopened on its conversation to go on after its limit`)
    } catch (e) {
      if (current(w, gen) && w.phase === 'resuming') giveUp(id, w, `it could not be reopened (${codeOf(e)})`)
    }
  }

  /** The retry time (or a re-check) `due`: what `limitFireOf` says at it, with the quota the session last read, or the
   *  stored one when it is not running. Read no earlier than `due`, so a timer that fired early by the clock does not find
   *  the reset still ahead. Never rejects. */
  async function fire(id: string, w: Watch, due: number): Promise<void> {
    const gen = w.gen
    try {
      const c = choiceOf(id)
      const before = d.terminals.turnOf(id)
      if (c === null || before === null) {
        log(`agent terminal ${id}: its limit wait is dropped: the session or its choice is gone`)
        return finish(id, w, ['none'])
      }
      const buckets = before.alive && w.buckets !== null ? w.buckets : await d.storedBuckets(c.agentId).catch((e) => {
            log(`agent terminal ${id}: the stored quota could not be read (${messageOf(e)}); the reset is taken as not known`)
            return null
          })
      if (!current(w, gen)) return
      // Where it stands now, after the read
      const turn = d.terminals.turnOf(id)
      if (turn === null) return finish(id, w, ['none'])
      const now = Math.max(d.now(), due)
      // Output past the count it armed at ends a wait at once (`onAgy`); one read while the text was on its way (a BUSY
      // with nothing typed) is caught here
      const armedAt = w.wait?.outputAtArm ?? null
      const outputSinceArm = armedAt !== null && w.outputTokens !== null && w.outputTokens > armedAt
      const what = limitFireOf({ alive: turn.alive, state: turn.state, prompt: turn.prompt, buckets, outputSinceArm, ...(c.conversationId ? { conversationId: c.conversationId } : {}), now })
      switch (what) {
        case 'done':
          log(`agent terminal ${id}: went on by hand while it waited on its limit; nothing is typed`)
          return finish(id, w, ['none'])
        case 'rewait': {
          // limitFireOf says rewait only for a bucket at 0 with its reset still ahead, which limitStopOf names
          const stop = limitStopOf(buckets, now)
          if (stop === null) return recheck(id, w)
          const wait: AgentLimitWait = { resetTime: stop.resetTime, weekly: stop.weekly, retryAt: new Date(limitRetryAt(stop.resetTime, now)).toISOString(), outputAtArm: w.wait?.outputAtArm ?? null }
          log(`agent terminal ${id}: its limit has not lifted (${stop.bucket} at 0 until ${stop.resetTime}); it waits until ${wait.retryAt}`)
          return startWait(id, w, wait, { write: true })
        }
        case 'recheck':
          return recheck(id, w)
        case 'type':
          return await type(id, w, textOf(c.limitResume))
        case 'resume':
          return await reopen(id, w, textOf(c.limitResume))
        case 'no-conversation':
          return giveUp(id, w, 'it ended and reported no conversation to reopen')
      }
    } catch (e) {
      log(`agent terminal ${id}: its limit wait failed (${messageOf(e)})`)
      if (current(w, gen)) finish(id, w, ['stalled', 'none'])
    }
  }

  function onSignal(id: string, s: AgentTerminalSignal): void {
    if (disposed || choiceOf(id) === null) return
    const w = watchOf(id)
    if (!s.alive) {
      // Its pty ended: the turn it was in is over unread, and the next run counts its output afresh. A wait goes on
      clearQuiet(w)
      w.turn = TURN_NONE
      w.last = 'unknown'
      w.outputTokens = null
      if (w.phase === 'resuming') giveUp(id, w, 'the reopened session ended before it was ready')
      return
    }
    const prev = w.last
    w.last = s.state
    w.turn = turnOnState(w.turn, prev, s.state, s.prompt, w.outputTokens, d.now())
    if (s.state === 'working' && prev !== 'working') {
      clearQuiet(w)
      if (w.phase === 'health') {
        clearTimer(w)
        w.phase = 'idle'
        w.gen += 1
      }
    }
    if (prev === 'working' && s.state === 'waiting' && s.prompt === null) turnEnded(id, w)
    if (w.phase === 'resuming') {
      // Its first word decides: a card, a trust or a sign-in screen is the person's to answer, never this
      if (s.prompt !== null) return giveUp(id, w, 'the reopened session showed a prompt before an idle input box')
      if (s.state === 'waiting') {
        clearTimer(w)
        const text = pendingText.get(id) ?? d.defaultText()
        pendingText.delete(id)
        void type(id, w, text)
      }
    }
  }

  function onAgy(id: string, e: AgyEvent): void {
    if (disposed || choiceOf(id) === null) return
    const w = watchOf(id)
    if (e.t === 'status') {
      const before = w.outputTokens
      if (e.buckets !== null) w.buckets = e.buckets
      if (e.outputTokens === null) return
      w.outputTokens = e.outputTokens
      // Output past the count it armed at, or a rise within one run (a run after a reopen counts afresh), is a turn the
      // person had: the wait ends right then, with nothing typed (ruling R3). A weekly wait would otherwise keep its banner
      // and hold the schedule for days after the person went on.
      const armedAt = w.wait?.outputAtArm ?? null
      if (w.phase === 'waiting' && ((armedAt !== null && e.outputTokens > armedAt) || (before !== null && e.outputTokens > before))) {
        log(`agent terminal ${id}: went on by hand while it waited on its limit; the wait ends and nothing is typed`)
        finish(id, w, ['none'])
      }
      return
    }
    if (e.t === 'osc') {
      w.turn = turnOnOsc(w.turn, e.state, e.kind)
      if (w.turn.flagged) look(id, w, d.now())
      return
    }
    // A stop: the person ended the session, or closed the tab of one already ended (ruling R9), and the wait with it
    clearQuiet(w)
    w.turn = TURN_NONE
    if (w.phase === 'health') {
      clearTimer(w)
      w.phase = 'idle'
      w.gen += 1
      return
    }
    if (w.phase === 'idle') return
    log(`agent terminal ${id}: stopped while it waited on its limit; the wait ends`)
    finish(id, w, ['none'])
  }

  const offSignals = d.terminals.subscribe((id, s) => {
    try {
      onSignal(id, s)
    } catch (e) {
      log(`agent terminal ${id}: its limit watch could not take a signal (${messageOf(e)})`)
    }
  })
  const offAgy = d.terminals.onAgyEvent((id, e) => {
    try {
      onAgy(id, e)
    } catch (err) {
      log(`agent terminal ${id}: its limit watch could not take a report (${messageOf(err)})`)
    }
  })

  return {
    boot: async () => {
      if (disposed) return
      let rows: HostSession[]
      try {
        rows = d.terminals.list()
      } catch (e) {
        log(`agent terminals: the limit waits could not be read (${messageOf(e)}); none is armed again`)
        return
      }
      for (const row of rows) {
        try {
          const c = choiceOf(row.id)
          if (c === null || c.limitWait === undefined) continue
          const w = watchOf(row.id)
          if (w.phase !== 'idle') continue
          if (!wellFormedWait(c.limitWait)) {
            log(`agent terminal ${row.id}: its limit wait in the record could not be read; it is cleared and not armed`)
            void writeWait(row.id, null)
            continue
          }
          const wait: AgentLimitWait = { resetTime: c.limitWait.resetTime, weekly: c.limitWait.weekly, retryAt: c.limitWait.retryAt, outputAtArm: c.limitWait.outputAtArm }
          const at = limitRestoreAt(wait.retryAt, d.now())
          log(`agent terminal ${row.id}: its limit wait is armed again for ${new Date(at).toISOString()}`)
          // The same stop an earlier Host told: told again for the banner, as a restored wait (no new Slack post or notice)
          startWait(row.id, w, wait, { write: false, reattach: true, at })
        } catch (e) {
          log(`agent terminal ${row.id}: its limit wait could not be armed again (${messageOf(e)})`)
        }
      }
    },
    stateOf: (id) => lasting.get(id) ?? null,
    dispose: () => {
      if (disposed) return
      disposed = true
      offSignals()
      offAgy()
      for (const w of watches.values()) {
        clearTimer(w)
        clearQuiet(w)
      }
    }
  }
}
