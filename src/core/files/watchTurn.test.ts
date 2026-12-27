// When more files change than the system can tell of, it tells of the rest nothing at all (remote verification design F3)
import { describe, expect, it, vi } from 'vitest'
import { createWatchTurn } from './watchTurn'

/** A clock, one turn of the event loop at a time. */
function rig(limit = 100) {
  let now = 0
  const soon: Array<() => void> = []
  let timers: Array<{ at: number; fn: () => void }> = []
  const t = createWatchTurn({
    limit,
    soon: (fn) => void soon.push(fn),
    now: () => now,
    setTimer: (fn, ms) => {
      const x = { at: now + ms, fn }
      timers.push(x)
      return () => void (timers = timers.filter((y) => y !== x))
    }
  })
  const lost = vi.fn(() => void at.push(now))
  const at: number[] = []
  t.onLost(lost)
  const turn = (events: number): void => {
    for (let i = 0; i < events; i++) t.heard('f')
    for (const fn of soon.splice(0)) fn()
  }
  const pass = (ms: number): void => {
    const end = now + ms
    for (;;) {
      const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      now = next.at
      timers = timers.filter((x) => x !== next)
      next.fn()
    }
    now = end
  }
  return { t, turn, pass, lost, at }
}

describe('createWatchTurn', () => {
  it('half of what the system can hold, heard in one turn, is a loss: told once, when it has been quiet for 2 s', () => {
    const r = rig()
    r.turn(50)
    r.pass(1_999)
    expect(r.lost).not.toHaveBeenCalled()
    r.pass(1)
    expect(r.lost).toHaveBeenCalledTimes(1)
    r.pass(600_000)
    expect(r.lost).toHaveBeenCalledTimes(1)
  })

  it('the same number over many turns is none', () => {
    const r = rig()
    for (let i = 0; i < 1_000; i++) r.turn(49)
    r.pass(600_000)
    expect(r.lost).not.toHaveBeenCalled()
  })

  it('an event that names nothing is a loss', () => {
    const r = rig()
    r.t.heard(null)
    r.pass(2_000)
    expect(r.lost).toHaveBeenCalledTimes(1)
  })

  // Review Focus 3: a build that writes for ten minutes must not have the language servers started again every 2 s
  it('a burst that goes on is told once a minute, and once more after its end', () => {
    const r = rig()
    for (let s = 0; s < 600; s++) {
      r.turn(60)
      r.pass(1_000)
    }
    r.pass(600_000)
    expect(r.at.length).toBeGreaterThanOrEqual(10)
    expect(r.at.length).toBeLessThanOrEqual(11)
    for (let i = 1; i < r.at.length; i++) expect(r.at[i] - r.at[i - 1]).toBeGreaterThanOrEqual(60_000)
    expect(r.at.at(-1)).toBeGreaterThanOrEqual(599_000)
  })

  it('one who stopped listening is told nothing, and one that throws keeps the others none the less', () => {
    const r = rig()
    const other = vi.fn()
    const off = r.t.onLost(() => {
      throw new Error('no')
    })
    r.t.onLost(other)
    r.turn(50)
    r.pass(2_000)
    expect(r.lost).toHaveBeenCalledTimes(1)
    expect(other).toHaveBeenCalledTimes(1)
    off()
  })
})
