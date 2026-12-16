import { describe, it, expect } from 'vitest'
import { limitFireOf, limitRestoreAt, limitRetryAt, limitStopOf, stuckOnLimit, turnOnOsc, turnOnState, TURN_NONE, type TurnWatch } from './limitResume'
import type { AgentUsageBuckets } from './usage'

const RESET = '2026-12-17T01:34:40Z'
const RESET_MS = Date.parse(RESET)
const NOW = RESET_MS - 3_600_000
const ZERO: AgentUsageBuckets = { 'gemini-weekly': { remainingFraction: 0, resetTime: RESET } }

describe('limitStopOf', () => {
  it('takes a bucket at 0 with a future reset', () => {
    expect(limitStopOf(ZERO, NOW)).toEqual({ bucket: 'gemini-weekly', resetTime: RESET, weekly: true })
  })
  it('ignores a bucket above 0, one whose reset has passed, and null', () => {
    expect(limitStopOf({ x: { remainingFraction: 0.1, resetTime: RESET } }, NOW)).toBeNull()
    expect(limitStopOf(ZERO, RESET_MS + 1)).toBeNull()
    expect(limitStopOf(null, NOW)).toBeNull()
  })
  it('takes the latest of two at 0', () => {
    const b: AgentUsageBuckets = {
      'a-5h': { remainingFraction: 0, resetTime: '2026-12-17T01:00:00Z' },
      'gemini-weekly': { remainingFraction: 0, resetTime: RESET },
    }
    expect(limitStopOf(b, NOW)).toEqual({ bucket: 'gemini-weekly', resetTime: RESET, weekly: true })
    expect(limitStopOf({ 'a-5h': b['a-5h'] }, NOW)?.weekly).toBe(false)
  })
})

describe('limitRetryAt', () => {
  it('adds 60 s to a known reset', () => {
    expect(limitRetryAt(RESET, NOW)).toBe(RESET_MS + 60_000)
  })
  it('floors at now + 60 s', () => {
    expect(limitRetryAt(RESET, RESET_MS + 30_000)).toBe(RESET_MS + 90_000)
    expect(limitRetryAt(RESET, RESET_MS + 500_000)).toBe(RESET_MS + 560_000)
  })
  it('waits 15 minutes when the reset is unknown', () => {
    expect(limitRetryAt(null, NOW)).toBe(NOW + 900_000)
    expect(limitRetryAt('nonsense', NOW)).toBe(NOW + 900_000)
  })
})

describe('limitRestoreAt', () => {
  it('keeps a restored retry time that is still ahead', () => {
    expect(limitRestoreAt(new Date(RESET_MS + 60_000).toISOString(), NOW)).toBe(RESET_MS + 60_000)
  })
  it('floors one that passed, or is too near, at now + 60 s', () => {
    expect(limitRestoreAt(new Date(NOW - 3_600_000).toISOString(), NOW)).toBe(NOW + 60_000)
    expect(limitRestoreAt(new Date(NOW + 10_000).toISOString(), NOW)).toBe(NOW + 60_000)
  })
})

describe('stuckOnLimit', () => {
  const t = NOW
  const ended = (): TurnWatch => turnOnState(turnOnState(TURN_NONE, 'waiting', 'working', null, 0, t), 'working', 'waiting', null, 0, t + 800)
  it('fires 30 s after a turn that ended with output unchanged at 0%', () => {
    expect(stuckOnLimit(ended(), 0, ZERO, t + 800 + 30_000)?.bucket).toBe('gemini-weekly')
    expect(stuckOnLimit(ended(), 0, ZERO, t + 800 + 29_999)).toBeNull()
  })
  it('does not fire for a turn that produced output', () => {
    const w = turnOnState(TURN_NONE, 'waiting', 'working', null, 10, t)
    const e = turnOnState(w, 'working', 'waiting', null, 25, t + 800)
    expect(stuckOnLimit(e, 25, ZERO, t + 100_000)).toBeNull()
  })
  it('does not fire with no turn at all', () => {
    expect(stuckOnLimit(TURN_NONE, 0, ZERO, t + 100_000)).toBeNull()
  })
  it('does not fire when no bucket is at 0', () => {
    expect(stuckOnLimit(ended(), 0, null, t + 100_000)).toBeNull()
  })
  const started = (out: number): TurnWatch => turnOnState(TURN_NONE, 'waiting', 'working', null, out, t)
  it('fires on a raw error with output unchanged', () => {
    expect(stuckOnLimit(turnOnOsc(started(0), 'error'), 0, ZERO, t)).not.toBeNull()
  })
  it('fires on a blocked with no kind with output unchanged', () => {
    expect(stuckOnLimit(turnOnOsc(started(0), 'blocked'), 0, ZERO, t)).not.toBeNull()
  })
  it('does not fire on blocked permission, question or auth', () => {
    for (const kind of ['permission', 'question', 'auth'] as const) {
      expect(stuckOnLimit(turnOnOsc(started(0), 'blocked', kind), 0, ZERO, t)).toBeNull()
    }
  })
  it('does not fire on a flagged turn whose output grew', () => {
    expect(stuckOnLimit(turnOnOsc(started(10), 'error'), 25, ZERO, t)).toBeNull()
  })
})

describe('turnOnState', () => {
  it('starts a new turn on a move from waiting into working', () => {
    expect(turnOnState({ endedAt: 5, outputAtStart: 1, flagged: true }, 'waiting', 'working', null, 7, 9)).toEqual({ endedAt: null, outputAtStart: 7, flagged: false })
  })
  // Ruling R4: a start or a reopen's first report is no send at an idle input box
  it('starts no turn on a move from unknown into working, and drops the one it watched', () => {
    expect(turnOnState({ endedAt: 5, outputAtStart: 1, flagged: true }, 'unknown', 'working', null, 7, 9)).toEqual(TURN_NONE)
  })
  // Review Focus 1: a reopen's start-up blip at 0% is not a refused turn
  it('unknown → working → waiting with output unchanged at 0% never arms, flagged or not', () => {
    const t = NOW
    const blip = turnOnState(turnOnState(TURN_NONE, 'unknown', 'working', null, 0, t), 'working', 'waiting', null, 0, t + 800)
    expect(stuckOnLimit(blip, 0, ZERO, t + 800 + 30_000)).toBeNull()
    expect(stuckOnLimit(blip, 0, ZERO, t + 100_000)).toBeNull()
    expect(stuckOnLimit(turnOnOsc(blip, 'error'), 0, ZERO, t + 800)).toBeNull()
  })
  it('waiting → working → waiting with output unchanged at 0% still arms', () => {
    const t = NOW
    const turn = turnOnState(turnOnState(TURN_NONE, 'waiting', 'working', null, 0, t), 'working', 'waiting', null, 0, t + 800)
    expect(stuckOnLimit(turn, 0, ZERO, t + 800 + 30_000)?.bucket).toBe('gemini-weekly')
  })
  it('does not end a turn that waits on a prompt, and ignores other moves', () => {
    const w: TurnWatch = { endedAt: null, outputAtStart: 0, flagged: false }
    expect(turnOnState(w, 'working', 'waiting', 'permission', 0, 9)).toBe(w)
    expect(turnOnState(w, 'unknown', 'waiting', null, 0, 9)).toBe(w)
  })
})

describe('limitFireOf', () => {
  const base = { alive: true, state: 'waiting' as const, prompt: null, buckets: null, outputSinceArm: false, now: NOW }
  it('done on output since arm, before anything else', () => {
    expect(limitFireOf({ ...base, outputSinceArm: true, buckets: ZERO, alive: false })).toBe('done')
  })
  it('rewait while the stored reset is still in the future', () => {
    expect(limitFireOf({ ...base, buckets: ZERO })).toBe('rewait')
    expect(limitFireOf({ ...base, buckets: ZERO, alive: false })).toBe('rewait')
  })
  it('resume when the process is gone and there is a conversation, else no-conversation', () => {
    expect(limitFireOf({ ...base, alive: false, conversationId: 'c1' })).toBe('resume')
    expect(limitFireOf({ ...base, alive: false })).toBe('no-conversation')
  })
  it('type once the reset has passed and the session waits with no prompt', () => {
    expect(limitFireOf({ ...base, buckets: ZERO, now: RESET_MS + 60_000 })).toBe('type')
    expect(limitFireOf(base)).toBe('type')
  })
  it('recheck when working, unknown or on a prompt', () => {
    expect(limitFireOf({ ...base, state: 'working' })).toBe('recheck')
    expect(limitFireOf({ ...base, state: 'unknown' })).toBe('recheck')
    expect(limitFireOf({ ...base, prompt: 'question' })).toBe('recheck')
  })
})
