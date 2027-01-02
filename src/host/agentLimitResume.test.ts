// The Host waits out an Antigravity session's spent quota and continues it (release step 9, Task 3): over a fake manager and
// fake timers, with the turn agy 1.5.29 was measured to take at quota 0 (r9-measured.md): idle → working for about 0.8 s
// → idle, no output tokens, the weekly bucket at 0 with a future reset throughout, never `error` nor `blocked`.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIMIT_HEALTHY_MS, LIMIT_QUIET_MS, LIMIT_READY_MS, LIMIT_RECHECK_MS } from '../core/agentTerminals/limitResume'
import type { AgentLimitChoice, AgentLimitWait } from '../core/agentTerminals/limitChoice'
import type { AgentUsageBuckets } from '../core/agentTerminals/usage'
import type { SessionState } from '../core/hooks/sessionState'
import { t } from '../core/i18n'
import type { AgentTerminalSignal, HostSession } from '../core/orchestration/command'
import type { AgentInputResult } from '../core/sessions/agentInput'
import type { RollStateEvent } from '../core/types'
import { createAgentLimitResume } from './agentLimitResume'
import type { AgyEvent } from './agentTerminals'

const AGT = 'agt_0123456789ab'
const EXT = 'ext_1f58ba3e'
const RESET = '2026-12-17T01:34:40Z'
const RESET_MS = Date.parse(RESET)
/** Three hours before the weekly reset. */
const T0 = RESET_MS - 3 * 3_600_000
const RETRY = new Date(RESET_MS + 60_000).toISOString()
const ZERO: AgentUsageBuckets = { 'gemini-weekly': { remainingFraction: 0, resetTime: RESET } }
const KO_CONTINUE = t('ko', 'rolling.continuePrompt')

type Turn = { alive: boolean; state: SessionState; prompt: 'permission' | 'question' | null }

function rig(o: {
  limitResume?: AgentLimitChoice | null
  alive?: boolean
  conversationId?: string
  limitWait?: AgentLimitWait
  stored?: AgentUsageBuckets | null
  deliver?: (id: string, text: string) => Promise<AgentInputResult>
  resume?: () => Promise<void>
  /** Every timer fires this many ms early on the clock, as Node's can (review I1). */
  early?: number
  /** Settles each record write, as the manager's registry write does (default: at once). */
  write?: (w: AgentLimitWait | null) => Promise<void>
} = {}) {
  // Each rig starts three hours before the reset, whatever an earlier rig in the same test advanced the clock to
  vi.setSystemTime(T0)
  const signals = new Set<(id: string, s: AgentTerminalSignal) => void>()
  const agy = new Set<(id: string, e: AgyEvent) => void>()
  const rec: { agentId: string; preset: string; conversationId?: string; limitResume?: AgentLimitChoice; limitWait?: AgentLimitWait } = {
    agentId: EXT,
    preset: 'antigravity',
    ...(o.conversationId !== undefined ? { conversationId: o.conversationId } : {}),
    ...(o.limitResume !== null ? { limitResume: o.limitResume ?? {} } : {}),
    ...(o.limitWait !== undefined ? { limitWait: o.limitWait } : {})
  }
  let turn: Turn = { alive: o.alive ?? true, state: o.alive === false ? 'unknown' : 'waiting', prompt: null }
  const published: RollStateEvent[] = []
  const logs: string[] = []
  const tell = (s: AgentTerminalSignal): void => {
    turn = { alive: s.alive, state: s.state, prompt: s.prompt }
    for (const cb of [...signals]) cb(AGT, s)
  }
  /** The record's wait at each send, as a Host that died during the send would find it. */
  const recAtSend: Array<AgentLimitWait | undefined> = []
  const deliver = vi.fn(async (id: string, text: string): Promise<AgentInputResult> => {
    recAtSend.push(rec.limitWait)
    return o.deliver ? o.deliver(id, text) : { ok: true }
  })
  const resume = vi.fn(async (_id: string, _c: { callerBoxed: boolean }): Promise<HostSession> => {
    if (o.resume) await o.resume()
    // As the manager's relaunch tells it: one signal, alive, its state not read yet
    tell({ state: 'unknown', prompt: null, alive: true, notify: false })
    return { id: AGT, kind: 'terminal', title: null, accountId: null, cwd: 'D:/p', alive: true, state: 'unknown' }
  })
  const writes: Array<AgentLimitWait | null> = []
  const setLimitWait = vi.fn(async (_id: string, w: AgentLimitWait | null): Promise<void> => {
    if (w === null) delete rec.limitWait
    else rec.limitWait = w
    writes.push(w)
    if (o.write) await o.write(w)
  })
  const storedBuckets = vi.fn(async (_agentId: string) => o.stored ?? null)
  const terminals = {
    subscribe: (cb: (id: string, s: AgentTerminalSignal) => void) => {
      signals.add(cb)
      return () => void signals.delete(cb)
    },
    onAgyEvent: (cb: (id: string, e: AgyEvent) => void) => {
      agy.add(cb)
      return () => void agy.delete(cb)
    },
    turnOf: (id: string) => (id === AGT ? (turn.alive ? { ...turn } : { alive: false, state: 'unknown' as const, prompt: null }) : null),
    resume,
    limitOf: (id: string) => (id === AGT ? { ...rec } : undefined),
    setLimitWait,
    list: (): HostSession[] => [{ id: AGT, kind: 'terminal', title: null, accountId: null, cwd: 'D:/p', alive: turn.alive, state: turn.state }]
  }
  const m = createAgentLimitResume({
    terminals,
    deliver,
    storedBuckets,
    publish: (e) => void published.push(e),
    defaultText: () => KO_CONTINUE,
    now: () => Date.now(),
    ...(o.early !== undefined
      ? { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, Math.max(0, ms - o.early!)), clearTimeout: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>) }
      : {}),
    log: (l) => void logs.push(l)
  })
  const signal = (state: SessionState, prompt: 'permission' | 'question' | null = null): void => tell({ state, prompt, alive: true, notify: false })
  const ended = (): void => tell({ state: 'unknown', prompt: null, alive: false, notify: false })
  const agyEvent = (e: AgyEvent): void => {
    for (const cb of [...agy]) cb(AGT, e)
  }
  const status = (outputTokens: number | null, buckets: AgentUsageBuckets | null = ZERO): void => agyEvent({ t: 'status', outputTokens, buckets })
  /** The measured refused turn: idle, a send, working for about 0.8 s, idle again; 0 output tokens and the bucket at 0. */
  const refusedTurn = async (): Promise<void> => {
    status(0)
    signal('waiting')
    signal('working')
    status(0)
    await vi.advanceTimersByTimeAsync(800)
    signal('waiting')
    status(0)
  }
  /** A refused turn, then the quiet that arms the wait. */
  const armed = async (): Promise<void> => {
    await refusedTurn()
    await vi.advanceTimersByTimeAsync(LIMIT_QUIET_MS)
  }
  const states = (): string[] => published.map((e) => e.state)
  const untilRetry = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(Date.parse(rec.limitWait!.retryAt) - Date.now())
  }
  return { m, rec, writes, published, states, logs, deliver, recAtSend, resume, setLimitWait, storedBuckets, signal, ended, agyEvent, status, refusedTurn, armed, untilRetry }
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('createAgentLimitResume', () => {
  it("arms 30 s after a refused turn and publishes Claude's waiting state", async () => {
    const r = rig()
    await r.refusedTurn()
    await vi.advanceTimersByTimeAsync(LIMIT_QUIET_MS - 1)
    expect(r.published).toEqual([])
    expect(r.setLimitWait).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    const waiting = { sessionId: AGT, state: 'waiting', nextRetryAt: RETRY, scope: 'weekly' }
    expect(r.published).toEqual([waiting])
    expect(r.setLimitWait).toHaveBeenCalledTimes(1)
    expect(r.setLimitWait).toHaveBeenCalledWith(AGT, { resetTime: RESET, weekly: true, retryAt: RETRY, outputAtArm: 0 })
    expect(r.m.stateOf(AGT)).toEqual(waiting)
    expect(r.deliver).not.toHaveBeenCalled()
  })

  // Review I1: Node timers can fire about 1 ms early by Date.now()
  it('arms when the quiet timer fires 1 ms early on the clock', async () => {
    const r = rig({ early: 1 })
    await r.refusedTurn()
    await vi.advanceTimersByTimeAsync(LIMIT_QUIET_MS - 1)
    expect(r.published).toEqual([{ sessionId: AGT, state: 'waiting', nextRetryAt: RETRY, scope: 'weekly' }])
    expect(r.setLimitWait).toHaveBeenCalledWith(AGT, { resetTime: RESET, weekly: true, retryAt: RETRY, outputAtArm: 0 })
  })

  it('a retry timer that fires 1 ms early on the clock still reads its reset as passed', async () => {
    // A wait whose retry time is the reset itself, restored from the record
    const wait: AgentLimitWait = { resetTime: RESET, weekly: true, retryAt: RESET, outputAtArm: 0 }
    const r = rig({ alive: false, conversationId: 'conv-1', limitWait: wait, stored: ZERO, early: 1 })
    await r.m.boot()
    await vi.advanceTimersByTimeAsync(RESET_MS - Date.now() - 1)
    expect(r.resume).toHaveBeenCalledTimes(1)
    expect(r.states()).toEqual(['waiting'])
  })

  it('arms at once on a raw error, and a session already waiting is not armed again', async () => {
    const r = rig()
    r.status(0)
    r.signal('waiting')
    r.signal('working')
    r.agyEvent({ t: 'osc', state: 'error' })
    r.signal('waiting')
    expect(r.states()).toEqual(['waiting'])
    // Another refused turn while it waits
    await r.refusedTurn()
    await vi.advanceTimersByTimeAsync(LIMIT_QUIET_MS)
    expect(r.states()).toEqual(['waiting'])
    expect(r.setLimitWait).toHaveBeenCalledTimes(1)
  })

  // Review Focus 1
  it('never arms a session without limitResume, nor an idle one with no turn', async () => {
    const off = rig({ limitResume: null })
    await off.refusedTurn()
    await vi.advanceTimersByTimeAsync(10 * LIMIT_QUIET_MS)
    expect(off.published).toEqual([])
    expect(off.setLimitWait).not.toHaveBeenCalled()
    off.m.dispose()

    // A plain idle agy at 0%: opened, read, its status rewritten, and no turn ever runs
    const idle = rig()
    idle.status(0)
    idle.signal('waiting')
    idle.status(0)
    idle.signal('waiting', 'question')
    idle.signal('waiting')
    await vi.advanceTimersByTimeAsync(10 * LIMIT_QUIET_MS)
    expect(idle.published).toEqual([])
    expect(idle.setLimitWait).not.toHaveBeenCalled()
    expect(idle.deliver).not.toHaveBeenCalled()
    idle.m.dispose()

    // Ruling R4: a start or a reopen's first report going straight to working at 0%, even with a raw error, is no turn
    const blip = rig()
    blip.status(0)
    blip.signal('working')
    blip.agyEvent({ t: 'osc', state: 'error' })
    blip.status(0)
    await vi.advanceTimersByTimeAsync(800)
    blip.signal('waiting')
    await vi.advanceTimersByTimeAsync(10 * LIMIT_QUIET_MS)
    expect(blip.published).toEqual([])
    expect(blip.setLimitWait).not.toHaveBeenCalled()
  })

  // Review Focus 2
  it('never arms after a turn that answered, though the bucket reads 0', async () => {
    const r = rig()
    r.status(0)
    r.signal('waiting')
    r.signal('working')
    r.status(0)
    await vi.advanceTimersByTimeAsync(800)
    r.status(150)
    r.signal('waiting')
    await vi.advanceTimersByTimeAsync(10 * LIMIT_QUIET_MS)
    expect(r.published).toEqual([])
    expect(r.setLimitWait).not.toHaveBeenCalled()
  })

  it('types the default text at the retry time when the session is idle', async () => {
    const r = rig()
    await r.armed()
    await r.untilRetry()
    expect(r.deliver).toHaveBeenCalledTimes(1)
    expect(r.deliver).toHaveBeenCalledWith(AGT, KO_CONTINUE)
    // Ruling R5: the record is cleared before the text goes, so a Host that dies during the send never types it again
    expect(r.recAtSend).toEqual([undefined])
    const cleared = r.setLimitWait.mock.calls.findIndex(([, w]) => w === null)
    expect(r.setLimitWait.mock.invocationCallOrder[cleared]).toBeLessThan(r.deliver.mock.invocationCallOrder[0])
    expect(r.setLimitWait.mock.calls.filter(([, w]) => w === null)).toHaveLength(1)
    expect(r.states()).toEqual(['waiting', 'nudged', 'none'])
    expect(r.rec.limitWait).toBeUndefined()
    expect(r.m.stateOf(AGT)).toBeNull()
    // The text started a turn within the health check: nothing more is said
    r.signal('working')
    await vi.advanceTimersByTimeAsync(LIMIT_HEALTHY_MS)
    expect(r.states()).toEqual(['waiting', 'nudged', 'none'])
  })

  it("types the record's own text when it has one", async () => {
    const r = rig({ limitResume: { prompt: 'go on with the plan' } })
    await r.armed()
    await r.untilRetry()
    expect(r.deliver).toHaveBeenCalledWith(AGT, 'go on with the plan')
  })

  // Review Focus 3, ruling R3: the person going on by hand ends the wait at once, not at the retry time
  it('ends the wait at once when the person continues, and types nothing', async () => {
    const r = rig()
    await r.armed()
    // A turn with an answer before the retry time
    r.signal('working')
    expect(r.states()).toEqual(['waiting'])
    r.status(120)
    expect(r.states()).toEqual(['waiting', 'none'])
    expect(r.setLimitWait).toHaveBeenLastCalledWith(AGT, null)
    expect(r.rec.limitWait).toBeUndefined()
    expect(r.m.stateOf(AGT)).toBeNull()
    await vi.advanceTimersByTimeAsync(5_000)
    r.signal('waiting')
    // Past the retry time and its re-checks: nothing typed, nothing more told
    await vi.advanceTimersByTimeAsync(Date.parse(RETRY) - Date.now() + 10 * LIMIT_RECHECK_MS)
    expect(r.deliver).not.toHaveBeenCalled()
    expect(r.states()).toEqual(['waiting', 'none'])
  })

  // Review Focus 4
  it('types nothing while a card is open and re-checks', async () => {
    const r = rig()
    await r.armed()
    r.signal('waiting', 'question')
    await r.untilRetry()
    expect(r.deliver).not.toHaveBeenCalled()
    // The banner is told the next look, not the retry time that has passed
    expect(r.states()).toEqual(['waiting', 'waiting'])
    expect(r.published[1]).toMatchObject({ state: 'waiting', reattach: true, retryOnly: true, nextRetryAt: new Date(Date.now() + LIMIT_RECHECK_MS).toISOString() })
    expect(r.m.stateOf(AGT)?.nextRetryAt).toBe(new Date(Date.now() + LIMIT_RECHECK_MS).toISOString())
    await vi.advanceTimersByTimeAsync(LIMIT_RECHECK_MS)
    expect(r.deliver).not.toHaveBeenCalled()
    // The card cleared to an idle input box: the next re-check types
    r.signal('waiting')
    await vi.advanceTimersByTimeAsync(LIMIT_RECHECK_MS)
    expect(r.deliver).toHaveBeenCalledTimes(1)
    expect(r.states().filter((x) => x !== 'waiting')).toEqual(['nudged', 'none'])
  })

  it('re-checks a BUSY with nothing typed, and the banner comes back meanwhile', async () => {
    const results: AgentInputResult[] = [{ ok: false, code: 'BUSY', reason: 'working' }, { ok: true }]
    const r = rig({ deliver: async () => results.shift()! })
    await r.armed()
    await r.untilRetry()
    expect(r.states()).toEqual(['waiting', 'nudged', 'waiting'])
    expect(r.published[2]).toMatchObject({ state: 'waiting', reattach: true, retryOnly: true, scope: 'weekly', nextRetryAt: new Date(Date.now() + LIMIT_RECHECK_MS).toISOString() })
    expect(r.m.stateOf(AGT)?.state).toBe('waiting')
    // Nothing went in: the wait cleared before the send is written back, for a Host that dies meanwhile
    expect(r.recAtSend).toEqual([undefined])
    expect(r.rec.limitWait).toEqual({ resetTime: RESET, weekly: true, retryAt: RETRY, outputAtArm: 0 })
    await vi.advanceTimersByTimeAsync(LIMIT_RECHECK_MS)
    expect(r.deliver).toHaveBeenCalledTimes(2)
    expect(r.states()).toEqual(['waiting', 'nudged', 'waiting', 'nudged', 'none'])
  })

  // M4 (ruling R6): the clear has settled before the text goes
  it('the record is cleared, and the write has settled, before the text is sent', async () => {
    const order: string[] = []
    let release = (): void => {}
    const r = rig({
      write: async (w) => {
        if (w !== null) return
        order.push('clear-start')
        await new Promise<void>((resolve) => (release = resolve))
        order.push('clear-done')
      },
      deliver: async () => {
        order.push('send')
        return { ok: true }
      }
    })
    await r.armed()
    await r.untilRetry()
    expect(order).toEqual(['clear-start'])
    expect(r.deliver).not.toHaveBeenCalled()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(order).toEqual(['clear-start', 'clear-done', 'send'])
  })

  it('a stop while the record is being cleared types nothing', async () => {
    let release = (): void => {}
    const r = rig({ write: async (w) => (w === null ? new Promise<void>((resolve) => (release = resolve)) : undefined) })
    await r.armed()
    await r.untilRetry()
    r.agyEvent({ t: 'stop' })
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.deliver).not.toHaveBeenCalled()
    expect(r.states()).toEqual(['waiting', 'nudged', 'none'])
  })

  it('rewaits when the bucket still reads 0 with a new future reset', async () => {
    const r = rig()
    await r.armed()
    const next = new Date(RESET_MS + 7 * 24 * 3_600_000).toISOString()
    r.status(0, { 'gemini-weekly': { remainingFraction: 0, resetTime: next } })
    await r.untilRetry()
    const nextRetry = new Date(Date.parse(next) + 60_000).toISOString()
    expect(r.deliver).not.toHaveBeenCalled()
    expect(r.published.at(-1)).toEqual({ sessionId: AGT, state: 'waiting', nextRetryAt: nextRetry, scope: 'weekly' })
    expect(r.rec.limitWait).toEqual({ resetTime: next, weekly: true, retryAt: nextRetry, outputAtArm: 0 })
    expect(r.m.stateOf(AGT)?.nextRetryAt).toBe(nextRetry)
  })

  // Review Focus 5
  describe('reopens an ended session and types at its first idle', () => {
    const endedWhileWaiting = async (r: ReturnType<typeof rig>): Promise<void> => {
      await r.armed()
      // The pty ends with no stop (a crash, the Host leaving): the wait is kept
      r.ended()
      expect(r.states()).toEqual(['waiting'])
      expect(r.rec.limitWait).toBeDefined()
      await r.untilRetry()
      expect(r.storedBuckets).toHaveBeenCalledWith(EXT)
      expect(r.resume).toHaveBeenCalledTimes(1)
      expect(r.resume).toHaveBeenCalledWith(AGT, { callerBoxed: false })
    }

    it('a card first: stalled, then none, and nothing typed', async () => {
      const r = rig({ conversationId: 'conv-1', stored: ZERO })
      await endedWhileWaiting(r)
      r.signal('waiting', 'question')
      await vi.advanceTimersByTimeAsync(LIMIT_READY_MS)
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.states()).toEqual(['waiting', 'stalled', 'none'])
      expect(r.rec.limitWait).toBeUndefined()
    })

    it('an idle input box first: the text goes in', async () => {
      const r = rig({ conversationId: 'conv-1', stored: ZERO })
      await endedWhileWaiting(r)
      expect(r.deliver).not.toHaveBeenCalled()
      r.signal('waiting')
      await vi.advanceTimersByTimeAsync(0)
      expect(r.deliver).toHaveBeenCalledTimes(1)
      expect(r.deliver).toHaveBeenCalledWith(AGT, KO_CONTINUE)
      expect(r.states()).toEqual(['waiting', 'nudged', 'none'])
    })

    it('no idle within the time, or a resume that is refused: stalled, then none', async () => {
      const slow = rig({ conversationId: 'conv-1', stored: ZERO })
      await endedWhileWaiting(slow)
      await vi.advanceTimersByTimeAsync(LIMIT_READY_MS)
      expect(slow.states()).toEqual(['waiting', 'stalled', 'none'])
      slow.signal('waiting')
      await vi.advanceTimersByTimeAsync(0)
      expect(slow.deliver).not.toHaveBeenCalled()
      slow.m.dispose()

      const refused = rig({ conversationId: 'conv-1', stored: ZERO, resume: async () => Promise.reject(Object.assign(new Error('busy'), { code: 'CONVERSATION_OPEN' })) })
      await endedWhileWaiting(refused)
      expect(refused.states()).toEqual(['waiting', 'stalled', 'none'])
      expect(refused.rec.limitWait).toBeUndefined()
      expect(refused.deliver).not.toHaveBeenCalled()
    })

    it('a reopened session that ends before it is ready: stalled, then none, and nothing typed', async () => {
      const r = rig({ conversationId: 'conv-1', stored: ZERO })
      await endedWhileWaiting(r)
      r.ended()
      await vi.advanceTimersByTimeAsync(LIMIT_READY_MS)
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.states()).toEqual(['waiting', 'stalled', 'none'])
      expect(r.rec.limitWait).toBeUndefined()
    })

    it('no conversation to reopen: stalled, then none, and nothing started', async () => {
      const r = rig({ stored: ZERO })
      await r.armed()
      r.ended()
      await r.untilRetry()
      expect(r.resume).not.toHaveBeenCalled()
      expect(r.states()).toEqual(['waiting', 'stalled', 'none'])
      expect(r.rec.limitWait).toBeUndefined()
    })
  })

  // Review Focus 5
  it('restores a wait from the record at boot with the same retry time', async () => {
    const wait: AgentLimitWait = { resetTime: RESET, weekly: true, retryAt: RETRY, outputAtArm: 0 }
    const r = rig({ alive: false, conversationId: 'conv-1', limitWait: wait, stored: ZERO })
    await r.m.boot()
    const waiting = { sessionId: AGT, state: 'waiting', nextRetryAt: RETRY, scope: 'weekly', reattach: true }
    expect(r.published).toEqual([waiting])
    expect(r.m.stateOf(AGT)).toEqual(waiting)
    expect(r.setLimitWait).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(Date.parse(RETRY) - Date.now() - 1)
    expect(r.resume).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(r.resume).toHaveBeenCalledTimes(1)
    r.signal('waiting')
    await vi.advanceTimersByTimeAsync(0)
    expect(r.deliver).toHaveBeenCalledWith(AGT, KO_CONTINUE)
    expect(r.states()).toEqual(['waiting', 'nudged', 'none'])
  })

  // Ruling R4: the reopen's own first report is no turn, but the continue text it was typed is a send at an idle box
  it('a reopened session typed into and refused again arms a new wait', async () => {
    const wait: AgentLimitWait = { resetTime: RESET, weekly: true, retryAt: RETRY, outputAtArm: 0 }
    const r = rig({ alive: false, conversationId: 'conv-1', limitWait: wait, stored: ZERO })
    await r.m.boot()
    await vi.advanceTimersByTimeAsync(Date.parse(RETRY) - Date.now())
    expect(r.resume).toHaveBeenCalledTimes(1)
    r.signal('waiting')
    await vi.advanceTimersByTimeAsync(0)
    expect(r.deliver).toHaveBeenCalledTimes(1)
    const next = new Date(RESET_MS + 7 * 24 * 3_600_000).toISOString()
    const stillZero: AgentUsageBuckets = { 'gemini-weekly': { remainingFraction: 0, resetTime: next } }
    r.status(0, stillZero)
    r.signal('working')
    r.status(0, stillZero)
    await vi.advanceTimersByTimeAsync(800)
    r.signal('waiting')
    await vi.advanceTimersByTimeAsync(LIMIT_QUIET_MS)
    const nextRetry = new Date(Date.parse(next) + 60_000).toISOString()
    expect(r.states()).toEqual(['waiting', 'nudged', 'none', 'waiting'])
    expect(r.published.at(-1)).toEqual({ sessionId: AGT, state: 'waiting', nextRetryAt: nextRetry, scope: 'weekly' })
    expect(r.rec.limitWait).toEqual({ resetTime: next, weekly: true, retryAt: nextRetry, outputAtArm: 0 })
  })

  it('a restored wait whose time passed fires a minute after the boot', async () => {
    const past = new Date(T0 - 3_600_000).toISOString()
    const r = rig({ alive: false, conversationId: 'conv-1', limitWait: { resetTime: null, weekly: false, retryAt: past, outputAtArm: null } })
    await r.m.boot()
    expect(r.published).toEqual([{ sessionId: AGT, state: 'waiting', nextRetryAt: new Date(T0 + 60_000).toISOString(), scope: 'session', reattach: true }])
    await vi.advanceTimersByTimeAsync(59_999)
    expect(r.resume).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(r.resume).toHaveBeenCalledTimes(1)
  })

  it('a malformed wait in the record is cleared at boot, and nothing is published', async () => {
    for (const bad of [
      { resetTime: RESET, weekly: true, retryAt: 'not a time', outputAtArm: 0 },
      { resetTime: RESET, weekly: 'yes', retryAt: RETRY, outputAtArm: 0 },
      { resetTime: 7, weekly: true, retryAt: RETRY, outputAtArm: 0 },
      { resetTime: RESET, weekly: true, retryAt: RETRY, outputAtArm: Number.NaN },
      { resetTime: RESET, weekly: true, outputAtArm: 0 }
    ]) {
      const r = rig({ alive: false, conversationId: 'conv-1', limitWait: bad as unknown as AgentLimitWait })
      await r.m.boot()
      expect(r.published).toEqual([])
      expect(r.setLimitWait).toHaveBeenCalledWith(AGT, null)
      expect(r.logs.some((l) => l.includes(AGT))).toBe(true)
      await vi.advanceTimersByTimeAsync(30 * 24 * 3_600_000)
      expect(r.resume).not.toHaveBeenCalled()
      r.m.dispose()
    }
  })

  it('a stop ends the wait', async () => {
    const r = rig({ conversationId: 'conv-1', stored: ZERO })
    await r.armed()
    r.agyEvent({ t: 'stop' })
    expect(r.states()).toEqual(['waiting', 'none'])
    expect(r.rec.limitWait).toBeUndefined()
    expect(r.m.stateOf(AGT)).toBeNull()
    r.ended()
    await vi.advanceTimersByTimeAsync(RESET_MS + 3_600_000 - Date.now())
    expect(r.resume).not.toHaveBeenCalled()
    expect(r.deliver).not.toHaveBeenCalled()
    expect(r.states()).toEqual(['waiting', 'none'])
  })

  // Ruling R9: the person closing the tab of an ended session (every session after a Host restart) stops it
  it('a wait restored at boot on an ended session is ended by a stop', async () => {
    const wait: AgentLimitWait = { resetTime: RESET, weekly: true, retryAt: RETRY, outputAtArm: 0 }
    const r = rig({ alive: false, conversationId: 'conv-1', limitWait: wait, stored: ZERO })
    await r.m.boot()
    expect(r.states()).toEqual(['waiting'])
    r.agyEvent({ t: 'stop' })
    expect(r.states()).toEqual(['waiting', 'none'])
    expect(r.setLimitWait).toHaveBeenCalledWith(AGT, null)
    expect(r.rec.limitWait).toBeUndefined()
    expect(r.m.stateOf(AGT)).toBeNull()
    await vi.advanceTimersByTimeAsync(Date.parse(RETRY) - Date.now() + 10 * LIMIT_RECHECK_MS)
    expect(r.resume).not.toHaveBeenCalled()
    expect(r.deliver).not.toHaveBeenCalled()
    expect(r.states()).toEqual(['waiting', 'none'])
  })

  // M5: a stop refused BUSY by the manager during the module's own reopen is still told
  it('a stop while the session is being reopened types nothing when it comes up idle', async () => {
    let release = (): void => {}
    const r = rig({ conversationId: 'conv-1', stored: ZERO, resume: () => new Promise<void>((resolve) => (release = resolve)) })
    await r.armed()
    r.ended()
    await r.untilRetry()
    expect(r.resume).toHaveBeenCalledTimes(1)
    r.agyEvent({ t: 'stop' })
    expect(r.states()).toEqual(['waiting', 'none'])
    release()
    await vi.advanceTimersByTimeAsync(0)
    r.signal('waiting')
    await vi.advanceTimersByTimeAsync(LIMIT_READY_MS)
    expect(r.deliver).not.toHaveBeenCalled()
    expect(r.rec.limitWait).toBeUndefined()
    expect(r.states()).toEqual(['waiting', 'none'])
  })

  // M8
  it('a stop while the text is being typed ends the wait and types no second time', async () => {
    let finishSend = (): void => {}
    const r = rig({ deliver: () => new Promise<AgentInputResult>((resolve) => (finishSend = () => resolve({ ok: false, code: 'BUSY', reason: 'working' }))) })
    await r.armed()
    await r.untilRetry()
    expect(r.deliver).toHaveBeenCalledTimes(1)
    r.agyEvent({ t: 'stop' })
    expect(r.states()).toEqual(['waiting', 'nudged', 'none'])
    finishSend()
    await vi.advanceTimersByTimeAsync(10 * LIMIT_RECHECK_MS)
    expect(r.deliver).toHaveBeenCalledTimes(1)
    expect(r.states()).toEqual(['waiting', 'nudged', 'none'])
    expect(r.rec.limitWait).toBeUndefined()
  })

  // M8: a send that throws may have typed something, so it is never tried again; the person is told it stalled
  it('a deliver that throws ends the wait as stalled and types no second time', async () => {
    const r = rig({ deliver: async () => Promise.reject(new Error('pty gone')) })
    await r.armed()
    await r.untilRetry()
    expect(r.states()).toEqual(['waiting', 'nudged', 'stalled', 'none'])
    expect(r.rec.limitWait).toBeUndefined()
    expect(r.logs.some((l) => l.includes('could not be sent') && l.includes('pty gone'))).toBe(true)
    await vi.advanceTimersByTimeAsync(10 * LIMIT_RECHECK_MS + LIMIT_HEALTHY_MS)
    expect(r.deliver).toHaveBeenCalledTimes(1)
  })

  it('a stored quota that cannot be read is logged, and the session is reopened as with none', async () => {
    const r = rig({ alive: false, conversationId: 'conv-1', limitWait: { resetTime: RESET, weekly: true, retryAt: RETRY, outputAtArm: 0 } })
    r.storedBuckets.mockRejectedValue(new Error('disk gone'))
    await r.m.boot()
    await vi.advanceTimersByTimeAsync(Date.parse(RETRY) - Date.now())
    expect(r.logs.some((l) => l.includes(AGT) && l.includes('disk gone'))).toBe(true)
  })

  it('publishes stalled then none when no turn starts within 60 s of the send', async () => {
    const r = rig()
    await r.armed()
    await r.untilRetry()
    expect(r.states()).toEqual(['waiting', 'nudged', 'none'])
    await vi.advanceTimersByTimeAsync(LIMIT_HEALTHY_MS - 1)
    expect(r.states()).toEqual(['waiting', 'nudged', 'none'])
    await vi.advanceTimersByTimeAsync(1)
    expect(r.states()).toEqual(['waiting', 'nudged', 'none', 'stalled', 'none'])
    // One attempt per wait: nothing is typed again
    await vi.advanceTimersByTimeAsync(10 * LIMIT_RECHECK_MS)
    expect(r.deliver).toHaveBeenCalledTimes(1)
  })

  it('publishes stalled then none on typed: true, and never delivers twice', async () => {
    const r = rig({ deliver: async () => ({ ok: false, code: 'BUSY', reason: 'prompt', typed: true }) })
    await r.armed()
    await r.untilRetry()
    expect(r.states()).toEqual(['waiting', 'nudged', 'stalled', 'none'])
    expect(r.rec.limitWait).toBeUndefined()
    await vi.advanceTimersByTimeAsync(10 * LIMIT_RECHECK_MS + LIMIT_HEALTHY_MS)
    expect(r.deliver).toHaveBeenCalledTimes(1)
    expect(r.states()).toEqual(['waiting', 'nudged', 'stalled', 'none'])

    const gone = rig({ deliver: async () => ({ ok: false, code: 'ENDED' }) })
    await gone.armed()
    await gone.untilRetry()
    expect(gone.states()).toEqual(['waiting', 'nudged', 'stalled', 'none'])
    expect(gone.deliver).toHaveBeenCalledTimes(1)
  })

  it('a disposed module publishes and types nothing more', async () => {
    const r = rig()
    await r.armed()
    r.m.dispose()
    await r.untilRetry()
    expect(r.deliver).not.toHaveBeenCalled()
    expect(r.states()).toEqual(['waiting'])
    // The record keeps the wait for the next Host
    expect(r.rec.limitWait).toBeDefined()
  })
})

// The Host is never run by a test, so its wiring is guarded by its text (the rolling.integration.test.ts pattern).
describe('index.ts wires the limit resume', () => {
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.ts'), 'utf8')
  const builtAt = src.indexOf('createAgentLimitResume({')
  const built = src.slice(builtAt, src.indexOf('\n  })', builtAt))
  it('types through the one input path as the limit, after the agent input is built', () => {
    expect(builtAt).toBeGreaterThan(src.indexOf('const agentInput = createAgentInput('))
    expect(built).toMatch(/agentInput\.deliver\(id, text, 'limit'\)/)
  })
  it("publishes through the rolling's own fan-out, or straight to the apps without one", () => {
    expect(built).toMatch(/rollingWiring\s*\?\s*rollingWiring\.publishRollState\(e\)\s*:\s*server\.broadcast\(\{ t: 'roll-state', event: e \}\)/)
  })
  it("reads the continue text in the Host's language", () => {
    expect(built).toMatch(/t\(wiring \? wiring\.checks\.langNow\(\) : 'en', 'rolling\.continuePrompt'\)/)
  })
  it("boots after the agent terminals' boot, and once the server exists", () => {
    const bootAt = src.indexOf('agentLimitResume.boot()')
    expect(bootAt).toBeGreaterThan(src.indexOf('await agentTerminals.boot()'))
    expect(bootAt).toBeGreaterThan(src.indexOf('server = await startHostServer('))
  })
})
