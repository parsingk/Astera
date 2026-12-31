import { describe, expect, it } from 'vitest'
import { chunksOf } from '../../../src/core/remote/chunks'
import { fakeClock, fakeWire } from '../test/fakes'
import type { Platform } from './platform'
import { openConn, readFrame, type End, type PhoneIn } from './wire'

const grant = { actions: ['reply'], projects: ['p1'], namesOnly: false }
const ready = {
  t: 'phone-ready', protocol: 1, runtimeId: 'rt_1', displayName: 'studio', version: '1.6.0', bootId: 'b1', platform: 'win32',
  serverTime: '2026-12-30T00:00:00.000Z', device: { id: 'ph_1', name: 'Pixel' }, grant
}

const open = (join?: Platform['join']) => {
  const clock = fakeClock()
  const wire = fakeWire()
  const got: PhoneIn[] = []
  const ends: End[] = []
  const conn = openConn({ wire, platform: { after: clock.after, now: clock.now, ...(join ? { join } : {}) }, onFrame: (f) => got.push(f), onEnd: (e) => ends.push(e) })
  return { clock, wire, got, ends, conn }
}
const result = (id: string, body: unknown = {}) => ({ t: 'result', id, status: 200, body })

describe('one connection', () => {
  it('answers a ping, and nobody else hears of it', () => {
    const c = open()
    c.wire.gives({ t: 'ping' })
    c.wire.gives({ t: 'pong' })
    expect(c.wire.sent).toEqual([{ t: 'pong' }])
    expect(c.got).toEqual([])
  })

  it('gives an answer in pieces as one', () => {
    const c = open()
    const f = result('k1', { text: '가'.repeat(400_000) })
    for (const p of chunksOf('h1', JSON.stringify(f))) c.wire.gives(p)
    expect(c.got).toEqual([f])
  })

  it('keeps what came behind an answer the platform puts together in its place, the end of the connection too', async () => {
    const joins: Array<{ parts: readonly string[]; done(text: string): void; failed(e: Error): void }> = []
    const c = open((parts) => new Promise((done, failed) => void joins.push({ parts, done, failed })))
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r))
    const pieces = (id: string): string[] => {
      const all = chunksOf(id, JSON.stringify(result(id, 'x'.repeat(700_000))))
      for (const p of all) c.wire.gives(p)
      return all.map((p) => p.data)
    }
    const first = pieces('k1')
    c.wire.gives(result('k2'))
    pieces('k3')
    c.wire.gives(result('k4'))
    c.wire.drops()
    expect([c.got, c.ends]).toEqual([[], []])
    expect(joins.map((j) => j.parts)).toEqual([first])
    joins[0].done(JSON.stringify(result('k1', 'whole')))
    await settle()
    expect(c.got).toEqual([result('k1', 'whole'), result('k2')])
    // One that makes no text is passed over, as a broken piece is
    joins[1].failed(new Error('no base64'))
    await settle()
    expect(c.got.slice(2)).toEqual([result('k4')])
    expect(c.ends).toEqual([{ why: 'lost' }])
  })

  it('gives nothing of an answer put together after it was closed', async () => {
    let done = (_: string): void => {}
    const c = open(() => new Promise((r) => (done = r)))
    for (const p of chunksOf('h1', JSON.stringify(result('k1', 'x'.repeat(700_000))))) c.wire.gives(p)
    c.conn.close()
    done(JSON.stringify(result('k1')))
    await new Promise((r) => setTimeout(r))
    expect([c.got, c.ends]).toEqual([[], []])
  })

  it('ends when nothing was heard for 45 seconds, and only then', async () => {
    const c = open()
    await c.clock.pass(44_000)
    c.wire.gives({ t: 'ping' })
    await c.clock.pass(44_000)
    expect(c.ends).toEqual([])
    await c.clock.pass(1_000)
    expect(c.ends).toEqual([{ why: 'silent' }])
    expect(c.wire.closed).toBe(true)
    expect(c.clock.waiting()).toBe(0)
  })

  it('at rest ends when nothing was heard for ten minutes, and says whether it was heard while no timer ran', async () => {
    const c = open()
    c.conn.rest(true)
    expect(c.wire.sent).toEqual([{ t: 'phone-rest', on: true }])
    await c.clock.pass(599_000)
    expect(c.ends).toEqual([])
    c.wire.gives({ t: 'ping' })
    expect(c.conn.quiet()).toBe(false)
    c.clock.sleep(600_001)
    expect(c.conn.quiet()).toBe(true)
    // A clock that was set back says nothing of how long it was
    c.wire.gives({ t: 'ping' })
    c.clock.sleep(-1)
    expect(c.conn.quiet()).toBe(true)
    c.clock.sleep(600_002)
    await c.clock.pass(600_000)
    expect(c.ends).toEqual([{ why: 'silent' }])
  })

  it('that wakes asks whether anybody is there, and has five seconds for the first word', async () => {
    const c = open()
    c.conn.rest(true)
    c.conn.rest(false)
    expect(c.wire.sent.slice(1)).toEqual([{ t: 'phone-rest', on: false }, { t: 'ping' }])
    await c.clock.pass(4_000)
    c.wire.gives({ t: 'pong' })
    await c.clock.pass(44_000)
    expect(c.ends).toEqual([])
    c.conn.rest(true)
    c.conn.rest(false)
    await c.clock.pass(5_000)
    expect(c.ends).toEqual([{ why: 'silent' }])
  })

  it('says why the computer closed it, once', async () => {
    const c = open()
    c.wire.gives({ t: 'closing', code: 'PHONE_NOT_PAIRED' })
    expect(c.ends).toEqual([{ why: 'closed', code: 'PHONE_NOT_PAIRED' }])
    c.wire.drops()
    await c.clock.pass(100_000)
    expect(c.ends).toHaveLength(1)
    const lost = open()
    lost.wire.drops()
    expect(lost.ends).toEqual([{ why: 'lost' }])
  })

  it('passes over what it cannot read, and reads on', () => {
    const c = open()
    for (const odd of ['not json', '[]', 'null', '7', {}, { t: 'made-up' }, { t: 'result', id: 'k1' }, { t: 'result', status: 200 }, { t: 'chunk', ref: 'h', i: 5, n: 6, data: '' }, { t: 'chunk' }, { t: 'phone-ready' }]) c.wire.gives(odd)
    expect(c.got).toEqual([])
    c.wire.gives(result('k2'))
    expect(c.got).toEqual([result('k2')])
    expect(c.ends).toEqual([])
  })

  it('is over when what is sent on it throws, an answer to a ping too', () => {
    for (const send of [(c: ReturnType<typeof open>) => c.conn.send({ t: 'ping' }), (c: ReturnType<typeof open>) => c.wire.gives({ t: 'ping' })]) {
      const c = open()
      c.wire.dead = true
      send(c)
      expect([c.ends, c.wire.closed, c.clock.waiting()]).toEqual([[{ why: 'lost' }], true, 0])
    }
  })

  it('is silent once it was closed from here', async () => {
    const c = open()
    c.conn.close()
    expect(c.wire.closed).toBe(true)
    c.conn.send({ t: 'ping' })
    c.wire.gives(result('k1'))
    c.wire.drops()
    await c.clock.pass(100_000)
    expect([c.got, c.ends, c.wire.sent]).toEqual([[], [], []])
  })
})

describe('a frame', () => {
  const waiting = { t: 'phone-waiting', ms: 120_000, displayName: 'studio', platform: 'win32' }

  it('is read field by field, and what it does not know goes no further', () => {
    expect(readFrame({ ...ready, token: 'x', grant: { ...grant, more: 1 } })).toEqual(ready)
    expect(readFrame({ ...waiting, more: 1 })).toEqual(waiting)
    expect(readFrame({ t: 'phone-challenge', nonce: 'n', protocol: 1 })).toEqual({ t: 'phone-challenge', nonce: 'n', protocol: 1 })
    expect(readFrame({ t: 'phone-paired', device: 'ph_1', runtimeId: 'rt_1', displayName: 's', grant })).toEqual({ t: 'phone-paired', device: 'ph_1', runtimeId: 'rt_1', displayName: 's', grant })
    expect(readFrame({ t: 'phone-refused', code: 'PHONE_PROTOCOL', protocol: { min: 2, max: 3 } })).toEqual({ t: 'phone-refused', code: 'PHONE_PROTOCOL', protocol: { min: 2, max: 3 } })
    // A refusal of a later Astera is a refusal
    expect(readFrame({ t: 'phone-refused', code: 'PHONE_NEW', protocol: 'x' })).toEqual({ t: 'phone-refused', code: 'PHONE_NEW' })
    expect(readFrame({ t: 'error', code: 'RUNTIME_BUSY', message: 'm', id: 'k1' })).toEqual({ t: 'error', code: 'RUNTIME_BUSY', message: 'm', id: 'k1' })
    expect(readFrame({ ...result('k1', null), replayed: true })).toEqual({ ...result('k1', null), replayed: true })
  })

  it.each([
    ['no grant', { ...ready, grant: undefined }],
    ['a grant that is none', { ...ready, grant: { actions: [], projects: [] } }],
    ['no device', { ...ready, device: null }],
    ['a boot that is a number', { ...ready, bootId: 7 }],
    ['a wait that is none', { ...waiting, ms: '2' }],
    ['a wait at a computer with no name', { ...waiting, displayName: undefined }],
    ['no nonce', { t: 'phone-challenge', protocol: 1 }],
    ['a refusal with no code', { t: 'phone-refused' }]
  ])('with %s is none', (_what, f) => expect(readFrame(f)).toBeNull())

  it('that is ready says a grant with an action of a later Astera, without it', () => {
    expect(readFrame({ ...ready, grant: { ...grant, actions: ['reply', 'fly'] } })).toEqual(ready)
  })
})
