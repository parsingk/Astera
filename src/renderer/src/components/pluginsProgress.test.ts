import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { PluginsCallAnswer } from '../../../core/types'
import { createProgressPoller } from './pluginsProgress'

// PE-E part 1: what is being installed is read often while it changes, and seldom otherwise. The read is beside the
// Host's change queue, so it never waits behind the install it is about.
describe('createProgressPoller', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const rig = () => {
    let fast = false
    let changes: unknown[] = []
    let answer: PluginsCallAnswer | null = null
    let reads = 0
    const seen: unknown[][] = []
    const poller = createProgressPoller({
      read: async () => {
        reads++
        return answer ?? { ok: true, body: { changes } }
      },
      onRecords: (r) => seen.push(r),
      fast: () => fast
    })
    return {
      poller,
      seen,
      reads: () => reads,
      setFast: (b: boolean) => void (fast = b),
      setChanges: (c: unknown[]) => void (changes = c),
      setAnswer: (a: PluginsCallAnswer | null) => void (answer = a)
    }
  }

  it('polls fast while a change runs and slow otherwise', async () => {
    const r = rig()
    const stop = r.poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.reads()).toBe(1)
    expect(r.seen).toEqual([[]])
    // Nothing runs: every 3 seconds
    await vi.advanceTimersByTimeAsync(2_999)
    expect(r.reads()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(r.reads()).toBe(2)
    // A change of the tab's own: every 500 ms
    r.setFast(true)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(r.reads()).toBe(3)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(r.reads()).toBe(5)
    // An install the tab did not start (the CLI, an auto-update): fast while it has a record
    r.setFast(false)
    r.setChanges([{ id: 'a', stage: 'copying', startedAt: 1, cancellable: true }])
    await vi.advanceTimersByTimeAsync(500)
    expect(r.reads()).toBe(6)
    expect(r.seen.at(-1)).toEqual([{ id: 'a', stage: 'copying', startedAt: 1, cancellable: true }])
    await vi.advanceTimersByTimeAsync(500)
    expect(r.reads()).toBe(7)
    r.setChanges([])
    await vi.advanceTimersByTimeAsync(500)
    expect(r.reads()).toBe(8)
    expect(r.seen.at(-1)).toEqual([])
    await vi.advanceTimersByTimeAsync(2_999)
    expect(r.reads()).toBe(8)
    // now() reads at once and starts the fast pace when a change begins between slow ticks
    r.setFast(true)
    await r.poller.now()
    expect(r.reads()).toBe(9)
    await vi.advanceTimersByTimeAsync(500)
    expect(r.reads()).toBe(10)
    stop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(r.reads()).toBe(10)
  })

  // A Host that went shows no stage and no Cancel that would answer nothing
  it('shows nothing being installed when a read fails, and drops rows that are not records', async () => {
    const r = rig()
    r.setChanges([{ id: 'a', stage: 'downloading', startedAt: 1, cancellable: true }, 'junk', null, { stage: 'copying' }])
    const stop = r.poller.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.seen).toEqual([[{ id: 'a', stage: 'downloading', startedAt: 1, cancellable: true }]])
    r.setAnswer({ ok: false, code: 'HOST_LOST', message: 'gone' })
    await vi.advanceTimersByTimeAsync(500)
    expect(r.seen).toEqual([[{ id: 'a', stage: 'downloading', startedAt: 1, cancellable: true }], []])
    // and reads at the slow pace until something runs again
    await vi.advanceTimersByTimeAsync(2_999)
    expect(r.reads()).toBe(2)
    stop()
  })
})
