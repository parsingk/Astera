import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readConversationWindow } from '../../../src/core/history/conversationRead'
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
  talk.heard()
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

  // The page is a window on the transcript's end: one that begins inside a turn has only the rest of it, under another id
  describe('whose newest page begins inside a turn that is held', () => {
    const tool = (id: string, ok: boolean | null = true) => ({ kind: 'tool', id, name: 'Read', target: id, outcome: ok === null ? null : { ok, detail: '' } })
    const says = (text: string) => ({ kind: 'text', text })
    const long = (id: string, parts: unknown[], role = 'assistant') => ({ id, role, parts })
    const of = (turns: unknown[], from: number) => ({ turns, from, more: true, available: true }) as never

    it('goes on from there, with the turn whole and the older ones still before it', async () => {
      const c = await make(of([turn('c'), long('d', [says('I look'), tool('t1'), tool('t2', null)])], 200))
      c.talk.heard()
      await c.newest().give(of([long('d2', [tool('t2'), says('done')]), turn('e')], 900))
      expect(c.ids()).toEqual(['c', 'd', 'e'])
      expect(c.seen.at(-1)!.value!.turns[1].parts).toEqual([says('I look'), tool('t1'), tool('t2'), says('done')])
      void c.talk.older()
      expect(c.newest().args).toEqual({ id: 's1', before: 200 })
    })

    it('and once more while the window moves on through it', async () => {
      const c = await make(of([long('d1', [tool('t1'), tool('t2'), says('on')])], 200))
      const older = c.talk.older()
      const page = c.newest()
      for (const [id, parts] of [['d2', [tool('t2'), says('on'), tool('t3')]], ['d3', [tool('t3'), tool('t4')]]] as const) {
        c.talk.heard()
        await c.newest().give(of([long(id, [...parts])], 900))
      }
      await page.give(of([turn('b')], 100))
      expect(await older).toBe(true)
      expect(c.ids()).toEqual(['b', 'd1'])
      expect(c.seen.at(-1)!.value!.turns[1].parts).toEqual([tool('t1'), tool('t2'), says('on'), tool('t3'), tool('t4')])
    })

    it('but not where the rest is of another turn', async () => {
      for (const other of [long('x', [says('on'), says('else')]), long('x', [tool('t1')]), long('x', [says('done')], 'user'), long('x', [])]) {
        const c = await make(of([turn('c'), long('d', [tool('t1'), says('on'), says('done')])], 200))
        c.talk.heard()
        await c.newest().give(of([other, turn('e')], 900))
        expect(c.ids()).toEqual(['x', 'e'])
      }
    })

    it('as the computer reads a real transcript', async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'astera-talk-'))
      try {
        const file = path.join(dir, 't.jsonl')
        const user = (id: string, content: unknown) => `${JSON.stringify({ type: 'user', uuid: id, message: { role: 'user', content } })}\n`
        const agent = (id: string, block: unknown) => `${JSON.stringify({ type: 'assistant', uuid: id, message: { role: 'assistant', content: [block] } })}\n`
        const used = (n: number) => agent(`a${n}`, { type: 'tool_use', id: `t${n}`, name: 'Read', input: { file_path: `f${n}` } }) + user(`r${n}`, [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'x'.repeat(2_000) }])
        writeFileSync(file, user('u1', 'first') + agent('b1', { type: 'text', text: 'yes' }) + user('u2', 'second') + agent('a0', { type: 'text', text: 'I look' }) + used(1) + used(2) + agent('a3', { type: 'text', text: 'done' }))
        const read = async (before?: number) => {
          const w = (await readConversationWindow(file, { tailBytes: 1_000, ...(before !== undefined ? { endAt: before } : {}) }))!
          return { turns: w.turns, from: w.from, more: w.more, available: true } as never
        }
        const c = await make(await read())
        while (c.seen.at(-1)!.value!.more) {
          void c.talk.older()
          await c.newest().give(await read(c.newest().args.before as number))
        }
        const before = c.seen.at(-1)!.value!.turns
        expect(before.map((t) => t.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
        appendFileSync(file, user('u3', 'go on'))
        const next = (await read()) as { turns: Array<{ id: string }> }
        expect(next.turns.map((t) => t.id)).toEqual(['a3', 'u3'])
        c.talk.heard()
        await c.newest().give(next)
        expect(c.seen.at(-1)!.value!.turns).toEqual([...before, expect.objectContaining({ id: 'u3' })])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  it('stays while the computer has nothing to give for a moment, and says when it cannot read it', async () => {
    const c = await make()
    c.talk.heard()
    await c.newest().give({ turns: [], from: 0, more: false, available: false })
    expect(c.seen.at(-1)!.value).toMatchObject({ available: false, more: true })
    expect(c.ids()).toEqual(['c', 'd'])
    // One line longer than the window is a page of nothing
    c.talk.heard()
    await c.newest().give(page([], 900))
    expect(c.seen.at(-1)!.value).toMatchObject({ available: true })
    expect(c.ids()).toEqual(['c', 'd'])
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

  it('has of which run of the session its cards are', async () => {
    const c = await make({ turns: [turn('a')], from: 0, more: false, available: true }, facts({ proc: 'p1' }))
    expect(c.seen.at(-1)!.value!.facts).toMatchObject({ proc: 'p1' })
    expect((await make({ turns: [turn('a')], from: 0, more: false, available: true }, facts({ proc: 7 }))).seen.at(-1)!.value!.facts).not.toHaveProperty('proc')
  })

  it('has what a terminal asks a permission for', async () => {
    const asking = { tool: 'Bash', command: 'npm run migrate', about: 'Moves the tables' }
    const read = async (over: object) => (await make({ turns: [turn('a')], from: 0, more: false, available: true }, facts({ prompt: 'permission', ...over }))).seen.at(-1)!.value!.facts
    expect(await read({ asking })).toMatchObject({ asking })
    expect(await read({ asking: { command: 'x', about: 7 } })).toMatchObject({ asking: { tool: '', command: 'x' } })
    for (const bad of [7, {}, { command: '' }]) expect(await read({ asking: bad })).not.toHaveProperty('asking')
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
