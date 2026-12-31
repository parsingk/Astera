import { describe, expect, it, vi } from 'vitest'
import { createPrefs, NONE } from './prefs'

const make = (kept: string | null, over: Partial<{ get: () => Promise<string | null>; set: (k: string, v: string) => Promise<void> }> = {}) => {
  const wrote: string[] = []
  const prefs = createPrefs({ get: async () => kept, set: async (_k, v) => void wrote.push(v), ...over })
  return { prefs, wrote }
}

describe('what the person chose for this app', () => {
  it('is the phone’s own look and language until then, and what was kept after a start', async () => {
    const none = make(null)
    await none.prefs.load()
    expect(none.prefs.now()).toEqual(NONE)
    const kept = make('{"theme":"light","language":"es","computer":"rt_1"}')
    await kept.prefs.load()
    expect(kept.prefs.now()).toEqual({ ...NONE, theme: 'light', language: 'es', computer: 'rt_1' })
  })

  it('takes what it does not know for nothing chosen, each by itself', async () => {
    for (const text of ['{', '7', 'null', '[]', '{"theme":"blue","language":"fr","computer":7}']) {
      const { prefs } = make(text)
      await prefs.load()
      expect(prefs.now()).toEqual(NONE)
    }
    const half = make('{"theme":"dark","language":"tlh"}')
    await half.prefs.load()
    expect(half.prefs.now()).toEqual({ ...NONE, theme: 'dark' })
  })

  it('has the app locked until the person said otherwise', async () => {
    for (const [text, lock] of [[null, true], ['{"lock":"no"}', true], ['{"lock":true}', true], ['{"lock":false}', false]] as const) {
      const { prefs } = make(text)
      await prefs.load()
      expect([text, prefs.now().lock]).toEqual([text, lock])
    }
    const { prefs, wrote } = make(null)
    await prefs.load()
    prefs.set({ lock: false })
    await vi.waitFor(() => expect(wrote).toHaveLength(1))
    expect(JSON.parse(wrote[0])).toMatchObject({ lock: false })
  })

  it('does not stand in the way of the start where it cannot be read', async () => {
    const { prefs } = make(null, { get: () => Promise.reject(new Error('locked')) })
    await prefs.load()
    expect(prefs.now().theme).toBe('system')
  })

  it('is shown at once, kept, and the same object while nothing of it changed', async () => {
    const { prefs, wrote } = make(null)
    await prefs.load()
    let told = 0
    const off = prefs.on(() => void told++)
    prefs.set({ theme: 'dark' })
    expect(prefs.now()).toEqual({ ...NONE, theme: 'dark' })
    const same = prefs.now()
    prefs.set({ theme: 'dark' })
    expect(prefs.now()).toBe(same)
    expect(told).toBe(1)
    off()
    prefs.set({ computer: 'rt_2' })
    expect(told).toBe(1)
    await new Promise((r) => setTimeout(r))
    expect(JSON.parse(wrote.at(-1)!)).toEqual({ ...NONE, theme: 'dark', computer: 'rt_2' })
  })

  it('holds for this run where it could not be kept', async () => {
    const { prefs } = make(null, { set: () => Promise.reject(new Error('full')) })
    await prefs.load()
    prefs.set({ language: 'ja' })
    await new Promise((r) => setTimeout(r))
    expect(prefs.now().language).toBe('ja')
  })

  it('has notices off until they were asked for, and older choices get the new ones', async () => {
    const { prefs } = make('{"theme":"dark","lock":false}')
    await prefs.load()
    expect(prefs.now()).toEqual({ theme: 'dark', language: 'system', computer: null, lock: false, asked: false, notices: false, asks: true, ends: true, replies: true, hold: true, content: false, quiet: { on: false, from: 1320, to: 480 } })
    const odd = make('{"notices":"yes","asks":0,"content":1,"quiet":{"on":true,"from":-1,"to":1440}}')
    await odd.prefs.load()
    expect(odd.prefs.now()).toEqual({ ...NONE, quiet: { on: true, from: 1320, to: 480 } })
  })

  it('has each of the new ones set and kept', async () => {
    for (const over of [{ asked: true }, { notices: true }, { asks: false }, { ends: false }, { replies: false }, { hold: false }, { content: true }, { quiet: { on: true, from: 0, to: 1410 } }]) {
      const { prefs, wrote } = make(null)
      await prefs.load()
      let told = 0
      prefs.on(() => void told++)
      prefs.set(over)
      prefs.set(structuredClone(over))
      await vi.waitFor(() => expect(wrote).toHaveLength(1))
      expect([over, told]).toEqual([over, 1])
      const next = make(wrote[0])
      await next.prefs.load()
      expect(next.prefs.now()).toEqual({ ...NONE, ...over })
    }
  })
})
