// PE-D part 3: one desktop notification when the Host turned Safe Mode on after a crash loop, as main reads the plugin list.
import { describe, it, expect } from 'vitest'
import { createCrashLoopWatch } from './crashLoopWatch'

describe('createCrashLoopWatch', () => {
  it('notifies once per crash loop, the first read included', () => {
    let told = 0
    const w = createCrashLoopWatch({ notify: () => void (told += 1) })
    const loop = (at: number) => ({ plugins: [], safeMode: true, safeModeBy: 'crash-loop', safeModeAt: at })
    // It happened at a Host start the app may not have seen: the first read tells it
    w.seen(loop(5))
    expect(told).toBe(1)
    w.seen(loop(5))
    expect(told).toBe(1)
    // A person's Safe Mode, none, and a malformed answer say nothing
    w.seen({ plugins: [], safeMode: true })
    w.seen({ plugins: [] })
    w.seen(null)
    w.seen({ plugins: [], safeMode: true, safeModeBy: 'crash-loop' })
    expect(told).toBe(1)
    // A later loop is told again
    w.seen(loop(9))
    expect(told).toBe(2)
  })

  // Final review m10: the app opened again while Safe Mode stays on does not tell the same loop again
  it('does not tell again a loop it told before the app opened again', () => {
    let kept: number | null = null
    const store = { get: () => kept, set: (at: number) => void (kept = at) }
    let told = 0
    const first = createCrashLoopWatch({ notify: () => void (told += 1), told: store })
    first.seen({ plugins: [], safeMode: true, safeModeBy: 'crash-loop', safeModeAt: 5 })
    expect([told, kept]).toEqual([1, 5])
    const again = createCrashLoopWatch({ notify: () => void (told += 1), told: store })
    again.seen({ plugins: [], safeMode: true, safeModeBy: 'crash-loop', safeModeAt: 5 })
    expect(told).toBe(1)
    again.seen({ plugins: [], safeMode: true, safeModeBy: 'crash-loop', safeModeAt: 9 })
    expect([told, kept]).toEqual([2, 9])
  })
})
