// The local run's console source: the app's own run, read and typed into over IPC as the Run tab always did.
import { describe, it, expect } from 'vitest'
import { localRunSource } from './runConsoleSource'

function rig(replay: Promise<{ text: string; end: number }>) {
  let live: ((e: { runId: string; data: string; end: number }) => void) | null = null
  const sent: unknown[][] = []
  const source = localRunSource('run-1', {
    run: {
      replay: () => replay,
      write: (...a: unknown[]) => void sent.push(['write', ...a]),
      resize: (...a: unknown[]) => void sent.push(['resize', ...a]),
      resolveLink: async (_id: string, target: string) => (target === 'a.ts' ? { path: '/p/a.ts' } : null)
    } as never,
    on: ((channel: string, fn: (e: { runId: string; data: string; end: number }) => void) => {
      if (channel === 'run:data') live = fn
      return () => {
        live = null
      }
    }) as never
  })
  return { source, sent, live: () => live }
}

describe('localRunSource', () => {
  it('the local source joins the replay and the live output as before', async () => {
    let resolve!: (v: { text: string; end: number }) => void
    const h = rig(new Promise((r) => (resolve = r)))
    const seen: string[] = []
    const stop = h.source.connect({ reset: (s) => seen.push(`reset:${s}`), data: (d) => seen.push(d) })
    // Output that raced the replay is held, and written past where the replay ends
    h.live()!({ runId: 'run-1', data: 'cd', end: 4 })
    h.live()!({ runId: 'other', data: 'zz', end: 2 })
    resolve({ text: 'abc', end: 3 })
    await new Promise((r) => setTimeout(r, 0))
    expect(seen.join('')).toBe('abcd')
    stop()
    expect(h.live()).toBeNull()
  })

  it('types, sizes and resolves links through the run API', async () => {
    const h = rig(Promise.resolve({ text: '', end: 0 }))
    h.source.write('y')
    h.source.resize(80, 24)
    expect(h.sent).toEqual([['write', 'run-1', 'y'], ['resize', 'run-1', 80, 24]])
    await expect(h.source.resolveLink('a.ts')).resolves.toBe('/p/a.ts')
    await expect(h.source.resolveLink('b.ts')).resolves.toBeNull()
  })
})
