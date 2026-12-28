import { describe, it, expect, vi, afterEach } from 'vitest'
import { startSerialPoll } from './serialPoll'

afterEach(() => vi.useRealTimers())

// Phase 6 review C1: a Runtime that answers slowly must still have its answer drawn. One request at a time, the next
// only after the last answered, so the newest request is always the one whose answer comes.
describe('startSerialPoll', () => {
  // R3 gap 1: the remote Jobs poll slows down while the window is hidden instead of stopping
  it('reads the interval each turn', async () => {
    vi.useFakeTimers()
    let calls = 0
    let hidden = false
    const stop = startSerialPoll(async () => void calls++, () => (hidden ? 15_000 : 5_000))
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(1)
    hidden = true
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls).toBe(2)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(calls).toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(3)
    stop()
  })
  it('never starts a request while one is pending, and waits the interval after each answer', async () => {
    vi.useFakeTimers()
    let pending = 0
    let max = 0
    let calls = 0
    const resolvers: Array<() => void> = []
    const stop = startSerialPoll(() => {
      calls++
      pending++
      max = Math.max(max, pending)
      return new Promise<void>((r) => resolvers.push(() => (pending--, r())))
    }, 5_000)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(calls).toBe(1)
    resolvers.shift()!()
    await vi.advanceTimersByTimeAsync(4_999)
    expect(calls).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(2)
    expect(max).toBe(1)
    stop()
    resolvers.shift()!()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls).toBe(2)
  })
  it('keeps polling after a request that fails', async () => {
    vi.useFakeTimers()
    let calls = 0
    const stop = startSerialPoll(() => {
      calls++
      return Promise.reject(new Error('down'))
    }, 1_000)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(calls).toBe(3)
    stop()
  })
})

// Phase 6 review: nothing is asked while the window is hidden; asking resumes when it shows again.
describe('startSerialPoll paused', () => {
  it('skips asking while paused and asks again once it is not', async () => {
    vi.useFakeTimers()
    let calls = 0
    let hidden = true
    const stop = startSerialPoll(async () => void calls++, 1_000, { paused: () => hidden })
    await vi.advanceTimersByTimeAsync(3_500)
    expect(calls).toBe(0)
    hidden = false
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls).toBe(1)
    stop()
  })
})

// A poll that replaces another (its inputs changed) starts only after the old one's request in flight has settled, so the
// two never overlap.
describe('startSerialPoll after', () => {
  it('holds its first request until the given one settled, and not at all once stopped', async () => {
    vi.useFakeTimers()
    let calls = 0
    let settle!: () => void
    const old = new Promise<void>((r) => (settle = r))
    const stop = startSerialPoll(async () => void calls++, 1_000, { after: old })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls).toBe(0)
    settle()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(1)
    stop()
    let later = 0
    let fail!: () => void
    const failing = new Promise<void>((_, rej) => (fail = () => rej(new Error('x'))))
    const stopped = startSerialPoll(async () => void later++, 1_000, { after: failing })
    stopped()
    fail()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(later).toBe(0)
  })
})
