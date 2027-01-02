import { describe, expect, it } from 'vitest'
import { phoneAuthText } from '../../../src/core/remote/phoneText'
import { fakePlatform, settled, type FakePlatform, type FakeWire } from '../test/fakes'
import { createLink, type LinkState } from './link'
import type { Computer } from './pair'
import type { PhoneIn } from './wire'

const PIN = 'F'.repeat(43)
const grant = { actions: [], projects: ['p1'], namesOnly: false }
const computer = (over: Partial<Computer> = {}): Computer => ({ runtimeId: 'rt_1', name: 'studio', device: 'ph_1', pin: PIN, port: 47_831, addresses: ['a'], keyId: 'k', grant: grant as never, pairedAt: 0, ...over })
const ready = (over: Record<string, unknown> = {}) => ({
  t: 'phone-ready', protocol: 1, runtimeId: 'rt_1', displayName: 'studio', version: '1.6.0', bootId: 'b1', platform: 'win32',
  serverTime: '2026-12-30T00:00:00.000Z', device: { id: 'ph_1', name: 'Pixel' }, grant, ...over
})
const NONCE = 'N'.repeat(43)

const make = (o: { p?: FakePlatform; computer?: Computer; chance?: () => number } = {}) => {
  const p = o.p ?? fakePlatform()
  p.keys.add('k')
  const states: LinkState[] = []
  const frames: PhoneIn[] = []
  const worked: string[][] = []
  const link = createLink({
    computer: o.computer ?? computer(), version: '1.0.0', platform: p.platform, chance: o.chance ?? (() => 0.5),
    onState: (s) => states.push(s), onFrame: (f) => frames.push(f), onAddresses: (a) => worked.push(a)
  })
  const at = () => link.state()
  return { p, link, states, frames, worked, at }
}
const signIn = async (w: FakeWire, over: Record<string, unknown> = {}) => {
  w.gives({ t: 'phone-challenge', nonce: NONCE, protocol: 1 })
  await settled()
  w.gives(ready(over))
}
const live = async (o: Parameters<typeof make>[0] = {}) => {
  const l = make(o)
  l.link.start()
  await settled()
  await signIn(l.p.wire())
  return l
}

describe('signing in', () => {
  it('says who it is, signs what it is given, and is live', async () => {
    const l = make()
    expect(l.at()).toEqual({ at: 'off' })
    l.link.start()
    expect(l.at()).toEqual({ at: 'connecting' })
    await settled()
    expect(l.at()).toEqual({ at: 'signing-in' })
    const w = l.p.wire()
    expect(w.sent).toEqual([{ t: 'phone-hello', device: 'ph_1', protocol: { min: 1, max: 1 } }])
    expect(l.link.send({ t: 'ping' })).toBe(false)
    await signIn(w)
    expect(w.sent[1]).toEqual({ t: 'phone-proof', signature: `signed_${phoneAuthText({ fingerprint: PIN, device: 'ph_1', nonce: NONCE }).split('\n').filter(Boolean).at(-1)}`, client: { version: '1.0.0' } })
    const { t: _t, ...rest } = ready()
    expect(l.at()).toEqual({ at: 'live', ready: rest })
    expect(l.worked).toEqual([['a']])
    expect(l.link.send({ t: 'ping' })).toBe(true)
    w.gives({ t: 'result', id: 'k1', status: 200, body: {} })
    expect(l.frames).toEqual([{ t: 'result', id: 'k1', status: 200, body: {} }])
  })

  it.each([
    ['PHONE_OFF', 'off'],
    ['RUNTIME_BUSY', 'busy'],
    ['PHONE_FAILED', 'failed'],
    ['PHONE_MADE_UP', 'failed']
  ])('told %s, waits and tries again', async (code, why) => {
    const l = make()
    l.link.start()
    await settled()
    l.p.wire().gives({ t: 'phone-refused', code })
    l.p.wire().gives({ t: 'closing', code })
    expect(l.at()).toEqual({ at: 'waiting', why, until: l.p.clock.now() + 1000 })
    await l.p.clock.pass(1000)
    expect(l.p.wires).toHaveLength(2)
    await signIn(l.p.wire())
    expect(l.at().at).toBe('live')
  })

  it.each([
    [{ code: 'PHONE_NOT_PAIRED' }, 'not-paired'],
    [{ code: 'PHONE_PROTOCOL', protocol: { min: 2, max: 3 } }, 'phone-older'],
    [{ code: 'PHONE_PROTOCOL' }, 'computer-older']
  ])('told %o, ends there', async (said, why) => {
    const l = make()
    l.link.start()
    await settled()
    l.p.wire().gives({ t: 'phone-refused', ...said })
    expect(l.at()).toEqual({ at: 'ended', why })
    await l.p.clock.pass(600_000)
    expect(l.p.wires).toHaveLength(1)
    // An update of either side may have come: a person may ask again. A pairing that is gone is gone
    l.link.now()
    await settled()
    expect(l.p.wires).toHaveLength(why === 'not-paired' ? 1 : 2)
  })

  it('that is not answered in 30 seconds is lost', async () => {
    const l = make()
    l.link.start()
    await settled()
    for (let i = 0; i < 2; i++) {
      await l.p.clock.pass(14_000)
      l.p.wire().gives({ t: 'ping' })
    }
    expect(l.at()).toEqual({ at: 'signing-in' })
    await l.p.clock.pass(2_000)
    expect(l.at()).toMatchObject({ at: 'waiting', why: 'lost' })
    expect(l.p.wires[0].closed).toBe(true)
  })

  it('by a computer that calls itself another ends there, with nothing sent to it', async () => {
    const l = make()
    l.link.start()
    await settled()
    await signIn(l.p.wire(), { runtimeId: 'rt_2' })
    expect(l.at()).toEqual({ at: 'ended', why: 'other-computer' })
    expect(l.p.wire().closed).toBe(true)
  })

  it('with a key the phone lost waits, and does not call it unpaired', async () => {
    const l = make()
    l.p.keys.clear()
    l.link.start()
    await settled()
    l.p.wire().gives({ t: 'phone-challenge', nonce: NONCE, protocol: 1 })
    await settled()
    expect(l.at()).toMatchObject({ at: 'waiting', why: 'failed' })
  })
})

describe('coming back', () => {
  it('waits 1, 2, 4, 8, 15 and then 30 seconds', async () => {
    const l = make({ p: fakePlatform({ reach: () => 'no' }) })
    l.link.start()
    for (const s of [1, 2, 4, 8, 15, 30, 30]) {
      await settled()
      expect(l.at()).toEqual({ at: 'waiting', why: 'unreachable', until: l.p.clock.now() + s * 1000 })
      const tried = l.p.did.length
      await l.p.clock.pass(s * 1000 - 1)
      expect(l.p.did).toHaveLength(tried)
      await l.p.clock.pass(1)
      expect(l.p.did).toHaveLength(tried + 1)
    }
  })

  it.each([
    [0, 750],
    [1, 1250]
  ])('each with up to a quarter of chance (%d)', async (chance, ms) => {
    const l = make({ p: fakePlatform({ reach: () => 'no' }), chance: () => chance })
    l.link.start()
    await settled()
    expect(l.at()).toMatchObject({ until: l.p.clock.now() + ms })
  })

  it('starts over at one second once it held for 10 seconds, and not before', async () => {
    const l = await live()
    for (const [held, wait] of [[1_000, 1_000], [1_000, 2_000], [9_999, 4_000]] as const) {
      await l.p.clock.pass(held)
      l.p.wire().drops()
      expect(l.at()).toMatchObject({ at: 'waiting', why: 'lost', until: l.p.clock.now() + wait })
      await l.p.clock.pass(wait)
      await signIn(l.p.wire())
      expect(l.at().at).toBe('live')
    }
    await l.p.clock.pass(10_000)
    l.p.wire().drops()
    expect(l.at()).toMatchObject({ until: l.p.clock.now() + 1_000 })
  })

  it('tries at once when asked, and once', async () => {
    const l = await live()
    l.link.now()
    await settled()
    expect(l.p.wires).toHaveLength(1)
    l.p.wire().drops()
    l.link.now()
    l.link.now()
    await settled()
    expect(l.p.wires).toHaveLength(2)
    await l.p.clock.pass(1_000)
    expect(l.p.wires).toHaveLength(2)
  })

  it('leaves the connection it has for a new one when the network is another, and waits from the start again', async () => {
    const l = await live()
    const old = l.p.wire()
    l.link.again()
    expect(old.closed).toBe(true)
    await settled()
    expect(l.p.wires).toHaveLength(2)
    expect(l.at().at).toBe('signing-in')
    for (let i = 0; i < 4; i++) {
      l.p.wire().drops()
      await l.p.clock.pass(30_000)
    }
    l.p.wire().drops()
    l.link.again()
    await settled()
    l.p.wire().drops()
    expect(l.at()).toEqual({ at: 'waiting', why: 'lost', until: l.p.clock.now() + 1_000 })
  })

  it('at rest says so at each sign-in, and once it wakes no more', async () => {
    const l = make()
    l.link.rest(true)
    l.link.start()
    await settled()
    await signIn(l.p.wire())
    expect(l.p.wire().of('phone-rest')).toEqual([{ t: 'phone-rest', on: true }])
    l.link.again()
    await settled()
    await signIn(l.p.wire())
    expect(l.p.wire().of('phone-rest')).toEqual([{ t: 'phone-rest', on: true }])
    l.link.rest(false)
    expect(l.p.wire().of('phone-rest').at(-1)).toEqual({ t: 'phone-rest', on: false })
    l.link.again()
    await settled()
    await signIn(l.p.wire())
    expect(l.p.wire().of('phone-rest')).toEqual([])
  })

  it('at rest waits up to a quarter of an hour between two tries, and once it wakes tries at once and as before', async () => {
    const l = make()
    l.link.rest(true)
    l.link.start()
    await settled()
    const waits: number[] = []
    const lose = async () => {
      l.p.wire().drops()
      const s = l.at()
      if (s.at !== 'waiting') throw new Error(s.at)
      waits.push((s.until - l.p.clock.now()) / 1000)
      await l.p.clock.pass(s.until - l.p.clock.now())
    }
    for (let i = 0; i < 12; i++) await lose()
    expect(waits).toEqual([1, 2, 4, 8, 15, 30, 60, 120, 240, 480, 720, 720])
    l.p.wire().drops()
    const tries = l.p.wires.length
    l.link.rest(false)
    await settled()
    expect(l.p.wires).toHaveLength(tries + 1)
    waits.length = 0
    for (let i = 0; i < 7; i++) await lose()
    expect(waits).toEqual([1, 2, 4, 8, 15, 30, 30])
  })

  it('looked at, leaves a connection that died in its sleep, tries at once where it waits, and else does nothing', async () => {
    const l = await live()
    l.link.rest(true)
    l.link.check()
    await settled()
    expect(l.p.wires).toHaveLength(1)
    l.p.clock.sleep(600_001)
    l.link.check()
    await settled()
    expect(l.p.wires).toHaveLength(2)
    l.p.wire().drops()
    l.link.check()
    await settled()
    expect(l.p.wires).toHaveLength(3)
    l.link.stop()
    l.link.check()
    await settled()
    expect(l.p.wires).toHaveLength(3)
  })

  it('looked at, leaves a try that slept through its own time, and no other', async () => {
    const l = await live()
    l.link.rest(true)
    l.p.wire().drops()
    l.link.check()
    await settled()
    expect([l.at().at, l.p.wires.length]).toEqual(['signing-in', 2])
    l.link.check()
    await settled()
    expect(l.p.wires).toHaveLength(2)
    l.p.clock.sleep(60_000)
    l.link.check()
    await settled()
    expect(l.p.wires).toHaveLength(3)
    // One that ended waits for the person
    l.p.wire().gives({ t: 'phone-refused', code: 'PHONE_PROTOCOL', protocol: { min: 99, max: 99 } })
    await settled()
    expect(l.at().at).toBe('ended')
    l.p.clock.sleep(60_000)
    l.link.check()
    await settled()
    expect(l.p.wires).toHaveLength(3)
  })

  it('is not brought back by another network while it is off, or once it is not paired', async () => {
    const off = make()
    off.link.again()
    await settled()
    expect(off.p.wires).toEqual([])
    const l = await live()
    l.p.wire().gives({ t: 'closing', code: 'PHONE_NOT_PAIRED' })
    l.link.again()
    await settled()
    expect(l.p.wires).toHaveLength(1)
  })

  it('signs in again at once when its grant was changed, and waits when that goes on', async () => {
    const l = await live()
    l.p.wire().gives({ t: 'closing', code: 'PHONE_GRANT_CHANGED' })
    await settled()
    expect(l.p.wires).toHaveLength(2)
    l.p.wire().gives({ t: 'phone-refused', code: 'PHONE_GRANT_CHANGED' })
    expect(l.at()).toMatchObject({ at: 'waiting', why: 'lost' })
  })

  it('removed while it was live, ends there', async () => {
    const l = await live()
    l.p.wire().gives({ t: 'closing', code: 'PHONE_NOT_PAIRED' })
    expect(l.at()).toEqual({ at: 'ended', why: 'not-paired' })
  })

  it('hears nothing of a connection that ended', async () => {
    const l = await live()
    const first = l.p.wire()
    first.drops()
    await l.p.clock.pass(1_000)
    first.closed = false
    first.gives({ t: 'result', id: 'k1', status: 200, body: {} })
    first.gives(ready())
    expect(l.frames).toEqual([])
    expect(l.at()).toEqual({ at: 'signing-in' })
  })
})

describe('a computer with more than one address', () => {
  it('is tried at each, the one that worked first next time', async () => {
    let there = 'b'
    const p = fakePlatform({ reach: (a) => (a === there ? 'yes' : a === 'c' ? 'other' : 'no') })
    const l = make({ p, computer: computer({ addresses: ['a', 'c', 'b'] }) })
    l.link.start()
    await settled()
    expect(p.did.filter((d) => d.startsWith('connect'))).toEqual(['connect a', 'connect c', 'connect b'])
    await signIn(p.wire())
    expect(l.worked).toEqual([['b', 'a', 'c']])
    p.did.length = 0
    p.wire().drops()
    await p.clock.pass(1_000)
    expect(p.did.filter((d) => d.startsWith('connect'))).toEqual(['connect b'])
    there = 'none'
    p.did.length = 0
    p.wire().drops()
    await p.clock.pass(2_000)
    // Another computer at one of them does not end it while one did not answer
    expect(p.did.filter((d) => d.startsWith('connect'))).toEqual(['connect b', 'connect a', 'connect c'])
    expect(l.at()).toMatchObject({ at: 'waiting', why: 'unreachable' })
  })

  it('ends when another computer is at every one of them, until somebody asks again', async () => {
    let there: 'other' | 'yes' = 'other'
    const p = fakePlatform({ reach: () => there })
    const l = make({ p })
    l.link.start()
    await settled()
    expect(l.at()).toEqual({ at: 'ended', why: 'other-computer' })
    there = 'yes'
    l.link.now()
    await settled()
    expect(l.at()).toEqual({ at: 'signing-in' })
  })
})

describe('an address that does not answer', () => {
  const slow = () => {
    const answer: Record<string, (r: 'yes' | 'no' | 'other') => void> = {}
    const p = fakePlatform({ reach: (a) => new Promise((r) => (answer[a] = r)) })
    const tried = (): string[] => p.did.filter((d) => d.startsWith('connect')).map((d) => d.slice(8))
    return { p, answer, tried }
  }
  it('has the next tried beside it, and what comes of it after that one is closed', async () => {
    const { p, answer, tried } = slow()
    const l = make({ p, computer: computer({ addresses: ['a', 'b', 'c'] }) })
    l.link.start()
    await p.clock.pass(1_499)
    expect(tried()).toEqual(['a'])
    await p.clock.pass(1)
    expect(tried()).toEqual(['a', 'b'])
    answer.b('yes')
    await settled()
    answer.a('yes')
    await p.clock.pass(5_000)
    expect(p.wires.map((w) => [w.address, w.closed])).toEqual([['b', false], ['a', true]])
    // Nobody is asked any more once one is there
    expect(tried()).toEqual(['a', 'b'])
    await signIn(p.wires[0])
    expect(l.at().at).toBe('live')
  })
  it('is still the one when it answers after all, before the next does', async () => {
    const { p, answer } = slow()
    const l = make({ p, computer: computer({ addresses: ['a', 'b'] }) })
    l.link.start()
    await p.clock.pass(3_000)
    answer.a('yes')
    await settled()
    answer.b('yes')
    await settled()
    expect(p.wires.map((w) => [w.address, w.closed])).toEqual([['a', false], ['b', true]])
    await signIn(p.wires[0])
    expect(l.at().at).toBe('live')
  })
  it('is given up 10 seconds after it was tried, and then there is none', async () => {
    const { p } = slow()
    const l = make({ p, computer: computer({ addresses: ['a', 'b'] }) })
    l.link.start()
    await p.clock.pass(11_499)
    expect(l.at().at).toBe('connecting')
    await p.clock.pass(1)
    expect(l.at()).toMatchObject({ at: 'waiting', why: 'unreachable' })
  })
  it('has no other tried once the connecting was stopped', async () => {
    const { p, answer, tried } = slow()
    const l = make({ p, computer: computer({ addresses: ['a', 'b'] }) })
    l.link.start()
    await settled()
    l.link.stop()
    answer.a('no')
    await p.clock.pass(20_000)
    expect(tried()).toEqual(['a'])
  })
})

describe('the addresses the computer says it has', () => {
  it('are the ones tried from then on, the one that worked first', async () => {
    let there = 'a'
    const p = fakePlatform({ reach: (a) => (a === there ? 'yes' : 'no') })
    const l = make({ p, computer: computer({ addresses: ['old', 'a'] }) })
    l.link.start()
    await settled()
    await signIn(p.wire(), { addresses: ['vpn', 'a', 'lan'] })
    expect(l.worked).toEqual([['a', 'vpn', 'lan']])
    there = 'lan'
    p.did.length = 0
    p.wire().drops()
    await p.clock.pass(1_000)
    expect(p.did.filter((d) => d.startsWith('connect'))).toEqual(['connect a', 'connect vpn', 'connect lan'])
  })
  it('change nothing where an Astera from before says none, or what it says are none', async () => {
    for (const addresses of [undefined, [], 'a', [7], [{}]]) {
      const l = make({ computer: computer({ addresses: ['a', 'b'] }) })
      l.link.start()
      await settled()
      await signIn(l.p.wire(), { addresses })
      expect(l.at().at).toBe('live')
      expect(l.worked).toEqual([['a', 'b']])
    }
  })
})

describe('stopping', () => {
  it('closes what is open, and what opens after', async () => {
    const l = await live()
    l.link.stop()
    expect(l.p.wire().closed).toBe(true)
    expect(l.at()).toEqual({ at: 'off' })
    expect(l.p.clock.waiting()).toBe(0)
    let open!: () => void
    const p = fakePlatform({ reach: () => new Promise((r) => (open = () => r('yes'))) })
    const slow = make({ p })
    slow.link.start()
    slow.link.stop()
    slow.link.start()
    await settled()
    slow.link.stop()
    open()
    await settled()
    expect(p.wires.every((w) => w.closed && w.sent.length === 0)).toBe(true)
    expect(slow.at()).toEqual({ at: 'off' })
  })

  it('does not try while it is off, whoever asks', async () => {
    const l = make()
    l.link.now()
    await l.p.clock.pass(60_000)
    expect(l.p.wires).toEqual([])
  })
})
