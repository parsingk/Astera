// A phone from the QR code on (Mobile M1 design §13): a real Host, its registry on disk, a real Gateway on loopback with TLS
// 1.3, and a phone that holds a real P-256 key.
import { afterEach, describe, expect, it } from 'vitest'
import type { PhoneGrant } from '../core/remote/phoneGrant'
import { callOn, makePhone, type TestPhone } from './phoneTestClient'
import { startTestHost, until, type TestHost } from './placements/testHost'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})
const host = (o: Partial<Parameters<typeof startTestHost>[0]> = {}): Promise<TestHost> => startTestHost({ name: 'studio', gateway: {}, ...o }, cleanups)
const see: PhoneGrant = { actions: [], projects: ['p1'], namesOnly: false }

/** The person saw the same digits on both screens and pressed 연결. */
const pair = async (h: TestHost, p: TestPhone, grant = see): Promise<{ id: string; digits: string; text: string }> => {
  const { id, text } = h.qr()
  const asked = await p.ask(text)
  const s = await until(() => {
    const at = h.phones!.offerState(id)
    if (at.state !== 'asked') throw new Error(at.state)
    return at
  })
  expect(s.digits).toBe(asked.digits)
  expect((await h.phones!.answer({ id, digits: asked.digits, accept: true, grant })).ok).toBe(true)
  const done = await asked.done
  expect(done).toMatchObject({ t: 'phone-paired', displayName: 'studio', runtimeId: h.runtimeId, grant })
  await asked.conn.closed
  return { id: p.device!, digits: s.digits, text }
}

describe('a phone and this computer', () => {
  it('pair by the QR code and the six digits, and the phone signs in and asks', async () => {
    const h = await host()
    const p = makePhone()
    const { id, digits, text } = await pair(h, p)
    const { conn, answer } = await p.signIn()
    expect(answer).toMatchObject({ t: 'phone-ready', protocol: 1, device: { id, name: 'Pixel' }, grant: see })
    expect((await callOn(conn, 'jobs-list'))?.status).toBe(200)
    expect(h.phones!.list()).toMatchObject([{ id, connected: true, version: '1.0.0' }])
    conn.close()
    await until(() => expect(h.phones!.list()[0].connected).toBe(false))
    // Nothing of the pairing is in the log (AMC-14)
    const log = h.logs.join('\n')
    expect(log).toContain(id)
    for (const secret of [text, text.split(':')[4], digits, p.key]) expect(log).not.toContain(secret)
  })

  it('let nobody else in by the same QR code, before or after', async () => {
    const h = await host()
    const [mine, thief] = [makePhone('Mine'), makePhone('Thief')]
    const { id, text } = h.qr()
    const first = await thief.ask(text)
    const second = await mine.ask(text)
    expect(await second.done).toMatchObject({ t: 'phone-refused', code: 'PHONE_OFFER_USED' })
    // The computer shows the digits of the one that asked, which are not those of the phone in the person's hand
    const s = h.phones!.offerState(id)
    expect(s.state === 'asked' && s.digits).toBe(first.digits)
    expect(first.digits).not.toBe(second.digits)
    await h.phones!.answer({ id, digits: first.digits, accept: false })
    expect(await first.done).toMatchObject({ t: 'phone-refused', code: 'PHONE_REFUSED' })
    expect(await (await mine.ask(text)).done).toMatchObject({ code: 'PHONE_OFFER_USED' })
    expect(h.phones!.list()).toEqual([])
  })

  it('know each other after the Host started again, with another name', async () => {
    const h = await host()
    const p = makePhone()
    const { id } = await pair(h, p)
    await h.stop()
    const again = await host({ name: 'renamed', at: h.folders, gateway: { port: h.port } })
    const { answer } = await p.signIn()
    expect(answer).toMatchObject({ t: 'phone-ready', device: { id }, grant: see })
    expect(again.fingerprint).toBe(h.fingerprint)
  })

  it('a removed phone is out at once, on the connection it has open too', async () => {
    const h = await host()
    const p = makePhone()
    const { id } = await pair(h, p)
    const { conn } = await p.signIn()
    const { conns } = await h.phones!.revoke(id)
    h.closeConns(conns, 'PHONE_NOT_PAIRED')
    expect(await conn.next('closing')).toEqual({ t: 'closing', code: 'PHONE_NOT_PAIRED' })
    await conn.closed
    expect((await p.signIn()).answer).toMatchObject({ t: 'phone-refused', code: 'PHONE_NOT_PAIRED' })
  })

  it('refuse a proof made for another challenge, computer or phone', async () => {
    const h = await host()
    const [p, other] = [makePhone(), makePhone()]
    const { id } = await pair(h, p)
    let old = ''
    await p.signIn({ proof: (n) => (old = p.signed(`astera-phone-auth:v1\n${h.fingerprint}\n${id}\n${n}\n`)) })
    const refused = { t: 'phone-refused', code: 'PHONE_NOT_PAIRED' }
    expect((await p.signIn({ proof: () => old })).answer).toMatchObject(refused)
    expect((await p.signIn({ proof: (n) => p.signed(`astera-phone-auth:v1\n${'A'.repeat(43)}\n${id}\n${n}\n`) })).answer).toMatchObject(refused)
    other.device = id
    other.computer = p.computer
    expect((await other.signIn()).answer).toMatchObject(refused)
    expect((await p.signIn({ protocol: { min: 7, max: 9 } })).answer).toMatchObject({ code: 'PHONE_PROTOCOL', protocol: { min: 1, max: 1 } })
  })
})
