// Which paired Runtimes the list of what needs a person asks, and what it shows of one that does not answer (IDE-04)
import { describe, expect, it } from 'vitest'
import type { Need } from './needsYou'
import { createRemoteNeedsWatch, REMOTE_NEEDS_DOWN_MS, type PairedRuntime } from './remoteNeedsWatch'

const need = (key: string): Need => ({ key, kind: 'waiting', title: key, project: { path: 'p', name: 'p' }, open: { runId: 'r' } })
const harness = () => {
  const box = { paired: [] as PairedRuntime[], now: 1000, asked: [] as string[], answers: {} as Record<string, Need[] | null | Error>, held: null as null | (() => void) }
  const w = createRemoteNeedsWatch({
    paired: async () => box.paired,
    read: async (r) => {
      box.asked.push(r.id)
      if (box.held) await new Promise<void>((go) => (box.held = go))
      const a = box.answers[r.id]
      if (a instanceof Error) throw a
      return a ?? null
    },
    now: () => box.now,
    onChange: () => {}
  })
  const tick = async (open = false): Promise<void> => {
    await w.tick(open)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }
  return { box, w, tick }
}
const rt = (id: string, over: Partial<PairedRuntime> = {}): PairedRuntime => ({ runtimeId: id, name: id, offline: false, ...over })

describe('createRemoteNeedsWatch', () => {
  it('asks a Runtime this app is in touch with, and one it has not asked yet only as the list is open', async () => {
    const h = harness()
    h.box.paired = [rt('a'), rt('b', { offline: null })]
    h.box.answers = { a: [need('1')], b: [need('2')] }
    await h.tick()
    expect(h.box.asked).toEqual(['a'])
    expect(h.w.state()).toEqual([{ runtime: { id: 'a', name: 'a' }, state: 'ok', readAt: 1000, items: [need('1')] }])
    await h.tick(true)
    expect(h.box.asked).toEqual(['a', 'a', 'b'])
    // In touch from then on, as the Runtime's own screens leave it
    h.box.asked = []
    await h.tick()
    expect(h.box.asked).toEqual(['a', 'b'])
  })

  it('keeps what a Runtime last said as not sure, with when it said it, and asks it less often', async () => {
    const h = harness()
    h.box.paired = [rt('a')]
    h.box.answers = { a: [need('1')] }
    await h.tick()
    h.box.now = 2000
    h.box.answers = { a: new Error('gone') }
    await h.tick()
    expect(h.w.state()).toEqual([{ runtime: { id: 'a', name: 'a' }, state: 'down', readAt: 1000, items: [{ ...need('1'), unsure: true }] }])
    h.box.asked = []
    h.box.now += REMOTE_NEEDS_DOWN_MS - 1
    await h.tick()
    expect(h.box.asked).toEqual([])
    await h.tick(true)
    expect(h.box.asked).toEqual(['a'])
    h.box.now += REMOTE_NEEDS_DOWN_MS
    h.box.answers = { a: [] }
    await h.tick()
    expect(h.w.state()).toEqual([{ runtime: { id: 'a', name: 'a' }, state: 'ok', readAt: h.box.now, items: [] }])
  })

  it('asks nothing of one this computer disconnected from, and forgets one that is no longer paired', async () => {
    const h = harness()
    h.box.paired = [rt('a')]
    h.box.answers = { a: [need('1')] }
    await h.tick()
    h.box.asked = []
    h.box.paired = [rt('a', { disconnected: true, offline: null }), rt('b', { disconnected: true, offline: null })]
    await h.tick(true)
    expect(h.box.asked).toEqual([])
    expect(h.w.state()).toMatchObject([{ runtime: { id: 'a' }, state: 'down', items: [{ unsure: true }] }])
    h.box.paired = []
    await h.tick()
    expect(h.w.state()).toEqual([])
  })

  it('says it is reading the first time, and never asks twice at once', async () => {
    const h = harness()
    h.box.paired = [rt('a')]
    h.box.held = () => {}
    await h.tick()
    expect(h.w.state()).toEqual([{ runtime: { id: 'a', name: 'a' }, state: 'reading', readAt: null, items: [] }])
    await h.tick(true)
    expect(h.box.asked).toEqual(['a'])
    const go = h.box.held
    h.box.answers = { a: [] }
    go()
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(h.w.state()[0].state).toBe('ok')
  })

  it('keeps what it has where the paired list could not be read', async () => {
    const h = harness()
    h.box.paired = [rt('a')]
    h.box.answers = { a: [] }
    await h.tick()
    h.box.paired = null as never
    await h.tick()
    expect(h.w.state()).toHaveLength(1)
  })
})
