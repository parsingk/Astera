import { describe, expect, it } from 'vitest'
import { askedCalls } from '../test/asked'
import { fakeClock } from '../test/fakes'
import { openConversation, type Talk } from './conversation'
import type { View } from './views'

const turn = (id: string, text = id) => ({ id, role: 'assistant', parts: [{ kind: 'text', text }] })
const page = (ids: string[], from: number, more = from > 0) => ({ turns: ids.map((i) => turn(i)), from, more, available: true })
const facts = (over: Record<string, unknown> = {}) => ({ id: 's1', alive: true, status: 'waiting', prompt: null, usage: null, model: 'opus', ...over })

const make = async (first = page(['c', 'd'], 200), f = facts()) => {
  const clock = fakeClock()
  const asked = askedCalls()
  const seen: Array<View<Talk>> = []
  const talk = openConversation({ id: 's1', calls: asked.calls, platform: clock, onView: (v) => seen.push(v) })
  await asked.last('sessions-facts').give(f)
  await asked.last('sessions-conversation').give(first)
  return { clock, asked, seen, talk, ids: () => seen.at(-1)!.value?.turns.map((t) => t.id), count: () => asked.of('sessions-conversation').length, newest: () => asked.last('sessions-conversation') }
}

describe('a conversation', () => {
  it('is its newest page and how the session stands', async () => {
    const c = await make()
    expect(c.asked.of('sessions-conversation')[0].args).toEqual({ id: 's1' })
    expect(c.seen.at(-1)).toEqual({
      value: { turns: [turn('c'), turn('d')], more: true, available: true, facts: { alive: true, status: 'waiting', prompt: null, model: 'opus', requests: [] } },
      readAt: c.clock.now(), kept: false, problem: null
    })
  })

  it('goes on from where its newest page meets what is held', async () => {
    const c = await make()
    c.talk.heard()
    await c.newest().give({ ...page(['d', 'e'], 300), turns: [turn('d', 'longer'), turn('e')] })
    expect(c.ids()).toEqual(['c', 'd', 'e'])
    expect(c.seen.at(-1)!.value!.turns[1]).toEqual(turn('d', 'longer'))
    // The window may begin inside a turn that is held whole, which then has another id
    c.talk.heard()
    await c.newest().give(page(['middle of d', 'e', 'f'], 350))
    expect(c.ids()).toEqual(['c', 'd', 'e', 'f'])
    // Nothing in common: too much was said since
    c.talk.heard()
    await c.newest().give(page(['x', 'y'], 900))
    expect(c.ids()).toEqual(['x', 'y'])
  })

  it('has older pages put before it, one at a time, and says when there are no more', async () => {
    const c = await make()
    const done = c.talk.older()
    void c.talk.older()
    expect(c.asked.all.at(-1)).toMatchObject({ cmd: 'sessions-conversation', args: { id: 's1', before: 200 } })
    expect(c.count()).toBe(2)
    await c.newest().give(page(['a', 'b'], 0))
    expect(await done).toBe(true)
    expect(c.ids()).toEqual(['a', 'b', 'c', 'd'])
    expect(c.seen.at(-1)!.value!.more).toBe(false)
    await c.talk.older()
    expect(c.count()).toBe(2)
    // The newest page again leaves the older ones
    c.talk.heard()
    await c.newest().give(page(['d', 'e'], 300))
    expect(c.ids()).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(c.seen.at(-1)!.value!.more).toBe(false)
  })

  it('takes no older page of what it no longer holds', async () => {
    const c = await make()
    void c.talk.older()
    const old = c.newest()
    c.talk.heard()
    await c.newest().give(page(['x', 'y'], 900))
    await old.give(page(['a', 'b'], 0))
    expect(c.ids()).toEqual(['x', 'y'])
    const next = c.talk.older()
    expect(c.newest().args).toEqual({ id: 's1', before: 900 })
    // One that could not be read says so, and may be asked for again
    await c.newest().refuse(503, { code: 'RUNTIME_BUSY' })
    expect(await next).toBe(false)
    expect(c.seen.at(-1)!.value!.more).toBe(true)
    void c.talk.older()
    expect(c.newest().args).toEqual({ id: 's1', before: 900 })
  })

  it.each([
    ['working', 3_000],
    ['unknown', 3_000],
    ['waiting', 10_000],
    ['idle', 10_000]
  ])('is read again while on screen: %s, every %d ms', async (status, ms) => {
    const c = await make(undefined, facts({ status }))
    for (let i = 2; i < 5; i++) {
      await c.clock.pass(ms - 1)
      expect(c.count()).toBe(i - 1)
      await c.clock.pass(1)
      expect(c.count()).toBe(i)
      await c.asked.last('sessions-facts').give(facts({ status }))
      await c.newest().give(page(['c', 'd'], 200))
    }
  })

  it('of a session that ended is read no more by the clock', async () => {
    const c = await make(undefined, facts({ alive: false, status: 'unknown' }))
    await c.clock.pass(600_000)
    expect(c.count()).toBe(1)
    c.talk.heard()
    expect(c.count()).toBe(2)
  })

  it('has the cards a person can answer, and leaves out what it cannot read', async () => {
    const card = { id: 'r1', kind: 'approval', about: { tool: 'Bash', lines: ['npm test'] }, decisions: ['accept', 'decline'] }
    const c = await make({ turns: [turn('a'), 7, { id: 'b', role: 'system', parts: [] }, { id: 'c', role: 'user', parts: [{ kind: 'text', text: 'x' }, { kind: 'hologram' }, 7] }], from: 0, more: false, available: true } as never, facts({ prompt: 'permission', requests: [card, 7] }))
    expect(c.seen.at(-1)!.value!.turns).toEqual([turn('a'), { id: 'c', role: 'user', parts: [{ kind: 'text', text: 'x' }] }])
    expect(c.seen.at(-1)!.value!.facts).toMatchObject({ prompt: 'permission', requests: [card] })
  })

  it('that is not there to read yet is empty and says so', async () => {
    const c = await make({ turns: [], from: 0, more: false, available: false })
    expect(c.seen.at(-1)!.value).toMatchObject({ turns: [], more: false, available: false })
  })

  it('closed to this phone shows nothing, the older pages neither', async () => {
    const c = await make()
    c.talk.heard()
    await c.newest().refuse(403, { code: 'NAMES_ONLY' })
    expect(c.seen.at(-1)).toMatchObject({ value: null, problem: { say: 'names-only' } })
    await c.talk.older()
    expect(c.newest().args).toEqual({ id: 's1' })
  })

  it('goes on after the connection was gone, and is silent once it was closed', async () => {
    const c = await make()
    await c.asked.drop()
    await c.clock.pass(60_000)
    c.asked.at.live = true
    c.talk.heard()
    await c.newest().give(page(['d', 'e'], 300))
    expect(c.ids()).toEqual(['c', 'd', 'e'])
    c.talk.heard()
    const open = c.newest()
    const seen = c.seen.length
    c.talk.close()
    await open.give(page(['z'], 0))
    await c.clock.pass(60_000)
    expect(c.seen).toHaveLength(seen)
    expect(c.newest()).toBe(open)
  })
})
