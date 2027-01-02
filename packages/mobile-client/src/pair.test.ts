import { describe, expect, it } from 'vitest'
import { formatPhoneOffer, phonePairText, type PhoneOffer } from '../../../src/core/remote/phoneText'
import { fakePlatform, settled, type FakePlatform } from '../test/fakes'
import { olderSide, startPairing, type PairStep } from './pair'

const PIN = 'F'.repeat(43)
const OFFER: PhoneOffer = { addresses: ['192.168.0.10'], port: 47_831, offer: 'O'.repeat(22), fingerprint: PIN, runtimeId: 'rt_1', protocol: { min: 1, max: 1 } }
const grant = { actions: ['reply'], projects: ['p1'], namesOnly: false }
const waiting = { t: 'phone-waiting', ms: 120_000, displayName: 'studio', platform: 'win32' }
const paired = { t: 'phone-paired', device: 'ph_1', runtimeId: 'rt_1', displayName: 'studio', grant }

const start = (over: Partial<PhoneOffer> = {}, p: FakePlatform = fakePlatform(), text = formatPhoneOffer({ ...OFFER, ...over })) => {
  const steps: PairStep[] = []
  const pairing = startPairing({ text, name: 'Pixel', os: 'android', platform: p.platform, onStep: (s) => steps.push(s) })
  return { p, steps, pairing }
}
const failed = (why: string): PairStep => ({ at: 'failed', why }) as PairStep

describe('pairing', () => {
  it('asks with a key of its own, shows the digits while the person looks, and keeps the computer', async () => {
    const { p, steps, pairing } = start()
    await settled()
    const [asked] = p.wire().sent
    const key = [...p.keys][0]
    expect(asked).toEqual({
      t: 'phone-pair', offer: OFFER.offer, key: `KEY_${key}`, name: 'Pixel', platform: 'android', protocol: { min: 1, max: 1 },
      signature: `signed_${phonePairText({ fingerprint: PIN, offer: OFFER.offer, key: `KEY_${key}` }).split('\n').filter(Boolean).at(-1)}`
    })
    expect(steps).toEqual([{ at: 'connecting' }])
    p.wire().gives(waiting)
    expect(steps.at(-1)).toEqual({ at: 'confirm', digits: '000007', until: p.clock.now() + 120_000, name: 'studio', platform: 'win32' })
    p.wire().gives(paired)
    const computer = { runtimeId: 'rt_1', name: 'studio', device: 'ph_1', pin: PIN, port: 47_831, addresses: ['192.168.0.10'], keyId: key, grant, pairedAt: p.clock.now() }
    expect(await pairing.done).toEqual({ at: 'paired', computer })
    expect(steps.at(-1)).toEqual({ at: 'paired', computer })
    expect(p.keys.size).toBe(1)
    expect(p.wire().closed).toBe(true)
    // What the computer closes it with is not heard as a failure
    p.wire().gives({ t: 'closing', code: 'PAIRED' })
    expect(steps).toHaveLength(3)
  })

  it.each([
    ['PHONE_OFF', 'off'],
    ['PHONE_OFFER_USED', 'used'],
    ['PHONE_OFFER_ENDED', 'ended'],
    ['PHONE_REFUSED', 'refused'],
    ['PHONE_KEY', 'failed'],
    ['PHONE_FAILED', 'failed'],
    ['PHONE_MADE_UP', 'failed']
  ])('says %s as %s, and leaves no key', async (code, why) => {
    const { p, steps, pairing } = start()
    await settled()
    p.wire().gives({ t: 'phone-refused', code })
    expect(await pairing.done).toEqual(failed(why))
    expect(steps.at(-1)).toEqual(failed(why))
    expect(p.keys.size).toBe(0)
  })

  it('tells which side is older before it asks anything', async () => {
    const newer = start({ protocol: { min: 2, max: 3 } })
    expect(await newer.pairing.done).toEqual(failed('phone-older'))
    expect(newer.p.wires).toEqual([])
    expect(olderSide({ min: 1, max: 1 }, { min: 2, max: 3 })).toBe('computer-older')
    // Or when the computer says so
    const said = start()
    await settled()
    said.p.wire().gives({ t: 'phone-refused', code: 'PHONE_PROTOCOL', protocol: { min: 2, max: 3 } })
    expect(await said.pairing.done).toEqual(failed('phone-older'))
  })

  it('says a text that is no code of Astera, and connects to nothing', async () => {
    const { p, pairing } = start({}, fakePlatform(), 'https://example.com')
    expect(await pairing.done).toEqual(failed('not-a-code'))
    expect(p.wires).toEqual([])
  })

  it('says nobody there, another computer there, and a computer that calls itself another', async () => {
    const none = start({}, fakePlatform({ reach: () => 'no' }))
    expect(await none.pairing.done).toEqual(failed('unreachable'))
    const other = start({}, fakePlatform({ reach: () => 'other' }))
    expect(await other.pairing.done).toEqual(failed('other-computer'))
    const odd = start()
    await settled()
    odd.p.wire().gives({ ...paired, runtimeId: 'rt_2' })
    expect(await odd.pairing.done).toEqual(failed('other-computer'))
    expect([none, other, odd].map((x) => x.p.keys.size)).toEqual([0, 0, 0])
  })

  it('asks at the address that answers, and keeps them all with that one first', async () => {
    const { p, steps, pairing } = start({ addresses: ['192.168.0.10', '100.64.0.5'] }, fakePlatform({ reach: (a) => (a === '100.64.0.5' ? 'yes' : new Promise(() => {})) }))
    await p.clock.pass(2_000)
    expect(p.wires.map((w) => [w.address, w.of('phone-pair').length])).toEqual([['100.64.0.5', 1]])
    p.wire().gives(waiting)
    p.wire().gives(paired)
    expect(await pairing.done).toMatchObject({ at: 'paired', computer: { addresses: ['100.64.0.5', '192.168.0.10'] } })
    expect(steps.map((s) => s.at)).toEqual(['connecting', 'confirm', 'paired'])
  })

  it('gives up an address that never answers after 10 seconds', async () => {
    const { p, pairing } = start({}, fakePlatform({ reach: () => new Promise(() => {}) }))
    await p.clock.pass(10_000)
    expect(await pairing.done).toEqual(failed('unreachable'))
  })

  it('ends with the connection, and when nobody answers it', async () => {
    const lost = start()
    await settled()
    lost.p.wire().drops()
    expect(await lost.pairing.done).toEqual(failed('unreachable'))
    // The computer confirms in two minutes or says it did not
    const quiet = start()
    await settled()
    quiet.p.wire().gives(waiting)
    quiet.p.wire().gives({ t: 'closing', code: 'PHONE_REFUSED' })
    expect(await quiet.pairing.done).toEqual(failed('refused'))
    expect([lost, quiet].map((x) => x.p.keys.size)).toEqual([0, 0])
  })

  it('is called off at any moment, with nothing left of it', async () => {
    const soon = start()
    soon.pairing.cancel()
    expect(await soon.pairing.done).toEqual(failed('cancelled'))
    await settled()
    expect(soon.p.wires.every((w) => w.closed && w.sent.length === 0)).toBe(true)
    const late = start()
    await settled()
    late.p.wire().gives(waiting)
    late.pairing.cancel()
    expect(await late.pairing.done).toEqual(failed('cancelled'))
    late.pairing.cancel()
    await settled()
    expect(late.p.wire().closed).toBe(true)
    expect([soon, late].map((x) => x.p.keys.size)).toEqual([0, 0])
    expect(late.steps.filter((s) => s.at === 'failed')).toHaveLength(1)
  })

  it('a key store that cannot make one fails it, and says no more', async () => {
    const p = fakePlatform()
    p.platform.keys.make = async () => {
      throw new Error('no secure hardware')
    }
    expect(await start({}, p).pairing.done).toEqual(failed('failed'))
  })
})
