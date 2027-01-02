import { generateKeyPairSync, sign } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PhoneGrant } from '../core/remote/phoneGrant'
import { phoneAuthText, phonePairText } from '../core/remote/phoneText'
import { openSecretStore } from '../core/secrets/secretStore'
import { phoneDigits } from './phoneKeys'
import { createPhoneRegistry, phoneRecordsFile, PHONE_IDLE_MS, type PhoneRecord } from './phones'
import { REVOKE_RETRY_MS } from './recordSaves'

const FP = 'ZQ1f-5xjgnHwr3vC1fykicEjRqP6ffNA9FF1asvzWPM'
const START = Date.parse('2026-12-29T00:00:00Z')
const DAY = 24 * 60 * 60_000
const see: PhoneGrant = { actions: [], projects: ['p1'], namesOnly: false }

const newPhone = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return {
    key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    sign: (t: string) => sign('sha256', Buffer.from(t, 'utf8'), privateKey).toString('base64url')
  }
}
type Phone = ReturnType<typeof newPhone>

/** Records as a file would keep them, with a save a test can hold or fail. */
const file = (start: PhoneRecord[] = []) => {
  const f = { saved: start, fail: false, hold: null as Promise<void> | null, saves: 0 }
  return {
    f,
    records: {
      load: async () => f.saved,
      save: async (r: PhoneRecord[]) => {
        f.saves++
        if (f.hold) await f.hold
        if (f.fail) throw new Error('the disk is full')
        f.saved = structuredClone(r)
      }
    }
  }
}

const setup = async (start: PhoneRecord[] = []) => {
  const { f, records } = file(start)
  const r = createPhoneRegistry({ fingerprint: () => FP, records })
  await r.load()
  const asks = (p: Phone, offer: string, over: Partial<Parameters<typeof r.ask>[0]> = {}) =>
    r.ask({ linkGen: 1, conn: 'c1', offer, key: p.key, name: 'Pixel', platform: 'android', signature: p.sign(phonePairText({ fingerprint: FP, offer, key: p.key })), ...over })
  const offered = () => {
    const o = r.offer()
    if ('error' in o) throw new Error(o.error)
    return o
  }
  /** Paired, as the person answered. */
  const pair = async (p: Phone, grant = see): Promise<string> => {
    const o = offered()
    const asked = asks(p, o.offer)
    await vi.advanceTimersByTimeAsync(0)
    const done = await r.answer({ id: o.id, digits: phoneDigits({ fingerprint: FP, offer: o.offer, key: p.key }), accept: true, grant })
    if (!done.ok) throw new Error(done.reason)
    const got = await asked
    if (!got.ok) throw new Error(got.reason)
    return got.phone.id
  }
  const signIn = (p: Phone, id: string, conn = 'c9', linkGen = 1) => {
    const nonce = r.challenge(linkGen, conn, id)
    const got = r.prove(linkGen, conn, p.sign(phoneAuthText({ fingerprint: FP, device: id, nonce })), {})
    if (got === 'again') throw new Error('it was not heard')
    return got && got.phone
  }
  return { r, f, asks, offered, pair, signIn }
}

/** A change and how its write ended, as one. */
const whole = async (change: Promise<{ found: boolean; conns: unknown; saved: Promise<{ saveError?: string }> }>): Promise<unknown> => {
  const { saved, ...c } = await change
  return { ...c, ...(await saved) }
}

beforeEach(() => void vi.useFakeTimers({ now: START }))
afterEach(() => void vi.useRealTimers())

describe('pairing a phone (Mobile M1 design §6)', () => {
  it('takes one request, shows its digits, and pairs when the person says so', async () => {
    const { r, f, asks, offered } = await setup()
    const p = newPhone()
    const o = offered()
    expect(Buffer.from(o.offer, 'base64url')).toHaveLength(16)
    expect(r.offerState(o.id)).toEqual({ state: 'waiting', expiresAt: new Date(START + 120_000).toISOString() })
    const asked = asks(p, o.offer)
    await vi.advanceTimersByTimeAsync(0)
    const digits = phoneDigits({ fingerprint: FP, offer: o.offer, key: p.key })
    expect(r.offerState(o.id)).toEqual({ state: 'asked', name: 'Pixel', platform: 'android', digits, until: new Date(START + 120_000).toISOString() })
    expect(f.saves).toBe(0)

    const grant: PhoneGrant = { actions: ['reply'], projects: ['p1', 'p2'], namesOnly: false }
    const done = await r.answer({ id: o.id, digits, accept: true, grant, name: 'My phone' })
    const got = await asked
    if (!done.ok || !got.ok) throw new Error('not paired')
    expect(got.phone).toMatchObject({ id: done.phone, name: 'My phone', platform: 'android', grant, addedAt: new Date(START).toISOString(), lastSeenAt: null })
    expect(r.offerState(o.id)).toEqual({ state: 'paired', phone: done.phone })
    expect(f.saved).toHaveLength(1)
    expect(JSON.stringify(f.saved)).not.toContain(o.offer)
    expect(JSON.stringify(f.saved)).not.toContain(digits)
  })

  it('takes an offer once: the second phone is told it was used', async () => {
    const { r, asks, offered } = await setup()
    const o = offered()
    void asks(newPhone(), o.offer)
    await vi.advanceTimersByTimeAsync(0)
    const before = r.offerState(o.id)
    expect(await asks(newPhone(), o.offer, { conn: 'c2' })).toEqual({ ok: false, reason: 'used' })
    expect(r.offerState(o.id)).toEqual(before)
  })

  it('ends an offer nobody used after two minutes', async () => {
    const { r, asks, offered } = await setup()
    const o = offered()
    await vi.advanceTimersByTimeAsync(120_001)
    expect(r.offerState(o.id)).toEqual({ state: 'expired' })
    expect(await asks(newPhone(), o.offer)).toEqual({ ok: false, reason: 'expired' })
  })

  it('gives the person two minutes from the request, not from the offer', async () => {
    const { r, asks, offered } = await setup()
    const p = newPhone()
    const o = offered()
    await vi.advanceTimersByTimeAsync(119_000)
    const asked = asks(p, o.offer)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.offerState(o.id).state).toBe('asked')
    await vi.advanceTimersByTimeAsync(60_001)
    expect(await asked).toEqual({ ok: false, reason: 'expired' })
    expect(r.offerState(o.id)).toEqual({ state: 'expired' })
    expect(await r.answer({ id: o.id, digits: phoneDigits({ fingerprint: FP, offer: o.offer, key: p.key }), accept: true, grant: see })).toEqual({ ok: false, reason: 'not-asked' })
  })

  it('keeps one offer at a time', async () => {
    const { r, asks, offered } = await setup()
    const first = offered()
    const waiting = asks(newPhone(), first.offer)
    await vi.advanceTimersByTimeAsync(0)
    const second = offered()
    expect(await waiting).toEqual({ ok: false, reason: 'refused' })
    expect(r.offerState(first.id)).toEqual({ state: 'gone' })
    expect(await asks(newPhone(), first.offer)).toEqual({ ok: false, reason: 'unknown' })
    expect(r.offerState(second.id).state).toBe('waiting')
    r.cancelOffer(first.id)
    expect(r.offerState(second.id).state).toBe('waiting')
    r.cancelOffer(second.id)
    expect(r.offerState(second.id)).toEqual({ state: 'gone' })
  })

  it('ends what waits when phones are turned off', async () => {
    const { r, asks, offered } = await setup()
    const o = offered()
    const waiting = asks(newPhone(), o.offer)
    await vi.advanceTimersByTimeAsync(0)
    r.dropOffers()
    expect(await waiting).toEqual({ ok: false, reason: 'refused' })
    expect(r.offerState(o.id)).toEqual({ state: 'gone' })
  })

  it('takes an answer for the digits on the screen only, and keeps asking after another', async () => {
    const { r, f, asks, offered } = await setup()
    const o = offered()
    const p = newPhone()
    const asked = asks(p, o.offer)
    await vi.advanceTimersByTimeAsync(0)
    const digits = phoneDigits({ fingerprint: FP, offer: o.offer, key: p.key })
    const other = digits === '000000' ? '000001' : '000000'
    expect(await r.answer({ id: o.id, digits: other, accept: true, grant: see })).toEqual({ ok: false, reason: 'digits' })
    expect(r.offerState(o.id).state).toBe('asked')
    expect(await r.answer({ id: o.id, digits, accept: false })).toEqual({ ok: true, phone: null, conns: [] })
    expect(await asked).toEqual({ ok: false, reason: 'refused' })
    expect(r.offerState(o.id)).toEqual({ state: 'refused' })
    expect(f.saves).toBe(0)
  })

  it('does not spend the offer on a key or a signature that is wrong', async () => {
    const { r, asks, offered } = await setup()
    const o = offered()
    const [p, thief] = [newPhone(), newPhone()]
    const signature = thief.sign(phonePairText({ fingerprint: FP, offer: o.offer, key: p.key }))
    expect(await asks(p, o.offer, { signature })).toEqual({ ok: false, reason: 'key' })
    expect(await asks(p, o.offer, { key: 'AAAA' })).toEqual({ ok: false, reason: 'key' })
    expect(await asks(p, 'AAECAwQFBgcICQoLDA0ODw')).toEqual({ ok: false, reason: 'unknown' })
    expect(r.offerState(o.id).state).toBe('waiting')
  })

  it('ends with the phone that went away, and keeps nothing of it', async () => {
    const { r, f, asks, offered } = await setup()
    const p = newPhone()
    const o = offered()
    void asks(p, o.offer)
    await vi.advanceTimersByTimeAsync(0)
    r.unbind(1, 'c1')
    expect(r.offerState(o.id)).toEqual({ state: 'left' })
    expect(f.saves).toBe(0)

    // Gone while the record is being written: it is taken back
    const again = offered()
    void asks(p, again.offer, { conn: 'c2' })
    await vi.advanceTimersByTimeAsync(0)
    let written = (): void => {}
    f.hold = new Promise((res) => (written = res))
    const answering = r.answer({ id: again.id, digits: phoneDigits({ fingerprint: FP, offer: again.offer, key: p.key }), accept: true, grant: see })
    await vi.advanceTimersByTimeAsync(0)
    r.dropLink(1)
    written()
    expect(await answering).toEqual({ ok: false, reason: 'left' })
    expect(r.offerState(again.id)).toEqual({ state: 'left' })
    expect(r.list()).toEqual([])
    expect(f.saved).toEqual([])
  })

  it('says a record that could not be written, and keeps none', async () => {
    const { r, f, asks, offered } = await setup()
    const p = newPhone()
    const o = offered()
    const asked = asks(p, o.offer)
    await vi.advanceTimersByTimeAsync(0)
    f.fail = true
    const digits = phoneDigits({ fingerprint: FP, offer: o.offer, key: p.key })
    const [first, second] = await Promise.all([r.answer({ id: o.id, digits, accept: true, grant: see }), r.answer({ id: o.id, digits, accept: true, grant: see })])
    expect(first).toEqual({ ok: false, reason: 'failed', message: 'the disk is full' })
    // Pressed twice: the second press finds nothing to answer
    expect(second).toEqual({ ok: false, reason: 'not-asked' })
    expect(await asked).toEqual({ ok: false, reason: 'failed' })
    expect(r.offerState(o.id)).toEqual({ state: 'failed' })
    expect(r.list()).toEqual([])
  })

  it('tells who waits about a change, also one that came before they asked', async () => {
    const { r, asks, offered } = await setup()
    const o = offered()
    const seen: string[] = []
    void r.waitOffer(o.id, 'waiting', 25_000).then((s) => seen.push(s.state))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen).toEqual([])
    void asks(newPhone(), o.offer)
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toEqual(['asked'])
    expect((await r.waitOffer(o.id, 'waiting', 25_000)).state).toBe('asked')
    void r.waitOffer(o.id, 'asked', 25_000).then((s) => seen.push(`still ${s.state}`))
    await vi.advanceTimersByTimeAsync(25_000)
    expect(seen).toEqual(['asked', 'still asked'])
  })

  it('makes no offer before this computer has its key', async () => {
    const r = createPhoneRegistry({ fingerprint: () => null })
    expect(r.offer()).toEqual({ error: expect.any(String) })
  })

  it('cleans the name a phone gives itself', async () => {
    const { r, asks, offered } = await setup()
    const o = offered()
    void asks(newPhone(), o.offer, { name: `My\u0000 phone\n${'x'.repeat(100)}` })
    await vi.advanceTimersByTimeAsync(0)
    const s = r.offerState(o.id)
    expect(s.state === 'asked' && s.name).toBe(`My  phone ${'x'.repeat(54)}`)
  })

  it('paired again with the same key, is one phone with the new grant', async () => {
    const { r, pair } = await setup()
    const p = newPhone()
    const id = await pair(p)
    expect(await pair(p, { ...see, actions: ['start'] })).toBe(id)
    expect(r.list().map((x) => x.grant.actions)).toEqual([['start']])
  })

  it('paired again, lets go of what it had open: those connections were told the grant before', async () => {
    const { r, asks, offered, pair, signIn } = await setup()
    const p = newPhone()
    const id = await pair(p)
    signIn(p, id, 'old')
    const o = offered()
    const asked = asks(p, o.offer)
    await vi.advanceTimersByTimeAsync(0)
    const digits = phoneDigits({ fingerprint: FP, offer: o.offer, key: p.key })
    expect(await r.answer({ id: o.id, digits, accept: true, grant: { ...see, actions: ['start'] } })).toEqual({ ok: true, phone: id, conns: [{ linkGen: 1, conn: 'old' }] })
    expect((await asked).ok).toBe(true)
    expect(r.principalFor(1, 'old')).toBeNull()
  })

  it.each([false, true])('removed while its new pairing is written, stays removed (the write failed: %s)', async (fail) => {
    const { r, f, asks, offered, pair } = await setup()
    const p = newPhone()
    const id = await pair(p)
    const o = offered()
    const asked = asks(p, o.offer)
    await vi.advanceTimersByTimeAsync(0)
    let write = (): void => {}
    f.hold = new Promise((res) => (write = res))
    f.fail = fail
    const answered = r.answer({ id: o.id, digits: phoneDigits({ fingerprint: FP, offer: o.offer, key: p.key }), accept: true, grant: see })
    await vi.advanceTimersByTimeAsync(0)
    const removed = r.revoke(id)
    write()
    expect((await answered).ok).toBe(false)
    expect((await asked).ok).toBe(false)
    await removed
    expect(r.list()).toEqual([])
  })
})

describe('signing in (design §7)', () => {
  it('with the right proof is the person at a read-only computer, with the grant', async () => {
    const { r, pair, signIn } = await setup()
    const p = newPhone()
    const id = await pair(p, { actions: ['reply'], projects: ['p1'], namesOnly: false })
    expect(r.principalFor(1, 'c9')).toBeNull()
    expect(signIn(p, id)?.id).toBe(id)
    expect(r.principalFor(1, 'c9')).toEqual({ clientId: id, name: 'Pixel', permission: 'read-only', kind: 'person', phone: { actions: ['reply'], projects: ['p1'], namesOnly: false } })
    expect(r.stillBound(1, 'c9', id)).toBe(true)
    expect(r.list()[0]).toMatchObject({ connected: true, lastSeenAt: new Date(START).toISOString() })
    r.unbind(1, 'c9')
    expect(r.principalFor(1, 'c9')).toBeNull()
    expect(r.list()[0].connected).toBe(false)
  })

  it('takes a proof once, for its own connection, within thirty seconds', async () => {
    const { r, pair } = await setup()
    const p = newPhone()
    const id = await pair(p)
    const proof = (nonce: string): string => p.sign(phoneAuthText({ fingerprint: FP, device: id, nonce }))
    const nonce = r.challenge(1, 'a', id)
    // None of these is a word on the phone: one told that it is not paired would drop its key
    expect(r.prove(1, 'b', proof(nonce), {})).toBe('again')
    expect(r.prove(2, 'a', proof(nonce), {})).toBe('again')
    expect(r.prove(1, 'a', proof(nonce), {})).toMatchObject({ phone: { id } })
    expect(r.prove(1, 'a', proof(nonce), {})).toBe('again')
    const late = r.challenge(1, 'c', id)
    await vi.advanceTimersByTimeAsync(30_001)
    expect(r.prove(1, 'c', proof(late), {})).toBe('again')
    // A wrong proof spends the challenge
    const next = r.challenge(1, 'd', id)
    expect(r.prove(1, 'd', proof(late), {})).toBeNull()
    expect(r.prove(1, 'd', proof(next), {})).toBe('again')
  })

  // The phone gave the earlier one up, and what it sent on it may still be on its way: it has been told that it did not land
  it('lets the connections it had before go, and no other phone’s', async () => {
    const { r, pair, signIn } = await setup()
    const [p, q] = [newPhone(), newPhone()]
    const [id, other] = [await pair(p), await pair(q)]
    signIn(q, other, 'q')
    signIn(p, id, 'old')
    const nonce = r.challenge(1, 'new', id)
    expect(r.prove(1, 'new', p.sign(phoneAuthText({ fingerprint: FP, device: id, nonce })), {})).toMatchObject({ phone: { id }, conns: [{ linkGen: 1, conn: 'old' }] })
    expect([r.principalFor(1, 'old'), r.stillBound(1, 'old', id), r.stillBound(1, 'new', id), r.stillBound(1, 'q', other)]).toEqual([null, false, true, true])
    // The end of the old one is not that of the new
    r.unbind(1, 'old')
    expect(r.stillBound(1, 'new', id)).toBe(true)
  })

  it('challenges an id nobody paired as any other, and lets nobody in by it', async () => {
    const { r, signIn } = await setup()
    expect(Buffer.from(r.challenge(1, 'x', 'ph_nobody'), 'base64url')).toHaveLength(32)
    expect(signIn(newPhone(), 'ph_nobody')).toBeNull()
  })

  it('ends a pairing not used for thirty days', async () => {
    const { r, f, pair, signIn } = await setup()
    const [used, idle] = [newPhone(), newPhone()]
    const [usedId, idleId] = [await pair(used), await pair(idle)]
    await vi.advanceTimersByTimeAsync(29 * DAY)
    expect(signIn(used, usedId)?.lastSeenAt).toBe(new Date(START + 29 * DAY).toISOString())
    r.unbind(1, 'c9')
    await vi.advanceTimersByTimeAsync(DAY + 1)
    expect(signIn(idle, idleId)).toBeNull()
    expect(r.list().map((x) => x.id)).toEqual([usedId])
    await vi.advanceTimersByTimeAsync(0)
    expect(f.saved.map((x) => x.id)).toEqual([usedId])
    expect(r.list()[0].endsAt).toBe(new Date(START + 29 * DAY + PHONE_IDLE_MS).toISOString())
  })

  it('counts the time a phone stayed connected as use', async () => {
    const { r, pair, signIn } = await setup()
    const p = newPhone()
    const id = await pair(p)
    signIn(p, id)
    await vi.advanceTimersByTimeAsync(40 * DAY)
    expect(r.list().map((x) => x.id)).toEqual([id])
    r.unbind(1, 'c9')
    await vi.advanceTimersByTimeAsync(DAY)
    expect(signIn(p, id)?.id).toBe(id)
  })
})

describe('changing and removing a phone (design §11)', () => {
  it('a new grant counts from then, and names the connections to close', async () => {
    const { r, f, pair, signIn } = await setup()
    const p = newPhone()
    const id = await pair(p)
    signIn(p, id)
    expect(await whole(r.set(id, { name: 'Work phone' }))).toEqual({ found: true, conns: [] })
    expect(r.principalFor(1, 'c9')?.name).toBe('Work phone')
    const grant: PhoneGrant = { actions: ['control'], projects: ['p2'], namesOnly: true }
    expect(await whole(r.set(id, { grant }))).toEqual({ found: true, conns: [{ linkGen: 1, conn: 'c9' }] })
    expect(r.principalFor(1, 'c9')).toBeNull()
    expect(r.stillBound(1, 'c9', id)).toBe(false)
    expect(f.saved[0]).toMatchObject({ name: 'Work phone', grant })
    expect(await whole(r.set('ph_nobody', { name: 'x' }))).toEqual({ found: false, conns: [] })
  })

  it('names the connections to close before the file is written: a slow disk keeps none open', async () => {
    const { r, f, pair, signIn } = await setup()
    const p = newPhone()
    const id = await pair(p)
    f.hold = new Promise(() => {})
    for (const change of [() => r.set(id, { grant: see }), () => r.revoke(id)]) {
      signIn(p, id)
      let conns: unknown = null
      void change().then((c) => (conns = c.conns))
      await vi.advanceTimersByTimeAsync(0)
      expect(conns).toEqual([{ linkGen: 1, conn: 'c9' }])
    }
  })

  it('a removed phone is out before the file is written, and the write is tried again', async () => {
    const { r, f, pair, signIn } = await setup()
    const p = newPhone()
    const id = await pair(p)
    signIn(p, id)
    f.fail = true
    const revoking = r.revoke(id)
    expect(r.principalFor(1, 'c9')).toBeNull()
    expect(await whole(revoking)).toEqual({ found: true, conns: [{ linkGen: 1, conn: 'c9' }], saveError: 'the disk is full' })
    expect(signIn(p, id)).toBeNull()
    expect(r.health()).toEqual({ unsaved: [id] })
    f.fail = false
    await vi.advanceTimersByTimeAsync(REVOKE_RETRY_MS[0])
    expect(f.saved).toEqual([])
    expect(r.health()).toEqual({ unsaved: [] })
  })

  it('names every connection to close when phones are turned off', async () => {
    const { r, pair, signIn } = await setup()
    const [p, q] = [newPhone(), newPhone()]
    signIn(p, await pair(p), 'a')
    signIn(q, await pair(q), 'b', 2)
    expect(r.closeAll()).toEqual([{ linkGen: 1, conn: 'a' }, { linkGen: 2, conn: 'b' }])
    expect(r.principalFor(1, 'a')).toBeNull()
  })
})

describe('phones.json', () => {
  // A file held by a virus scanner for a moment at the Host's start left every phone unpaired until the next one
  it('is read again until it can be, and nothing is lost by the wait', async () => {
    const { f, records } = file([{ id: 'ph_1', name: 'Pixel', key: newPhone().key, addedAt: new Date(START).toISOString(), lastSeenAt: null, grant: see }])
    let busy = 2
    const r = createPhoneRegistry({ fingerprint: () => FP, records: { ...records, load: async () => (busy-- > 0 ? Promise.reject(new Error('EBUSY')) : f.saved) } })
    await expect(r.load()).rejects.toThrow('EBUSY')
    expect([r.unread(), r.list()]).toEqual(['EBUSY', []])
    await vi.advanceTimersByTimeAsync(REVOKE_RETRY_MS[0])
    expect(r.unread()).toBe('EBUSY')
    await vi.advanceTimersByTimeAsync(REVOKE_RETRY_MS[1])
    expect([r.unread(), r.list().map((p) => p.id)]).toEqual([null, ['ph_1']])
    expect(await whole(r.set('ph_1', { name: 'Work phone' }))).toEqual({ found: true, conns: [] })
    expect(f.saved.map((p) => p.name)).toEqual(['Work phone'])
  })
  it('keeps the phones between two Hosts, and leaves out what is no phone', async () => {
    vi.useRealTimers()
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'astera-phones-'))
    try {
      const store = openSecretStore({ dir: path.join(dir, 'remote'), profileDir: dir })
      const good: PhoneRecord = { id: 'ph_1', name: 'Pixel', key: newPhone().key, addedAt: new Date().toISOString(), lastSeenAt: null, grant: see }
      await phoneRecordsFile(store).save([good, { ...good, id: 'ph_2', key: 'AAAA' }, { ...good, id: 'ph_3', grant: { actions: [], namesOnly: false } as never }, { ...good, id: 'ph_4', addedAt: 'never' }])
      expect(await phoneRecordsFile(openSecretStore({ dir: path.join(dir, 'remote'), profileDir: dir })).load()).toEqual([good])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
  it('saves nothing over a file it could not read', async () => {
    const save = vi.fn(async () => {})
    const r = createPhoneRegistry({ fingerprint: () => FP, records: { load: async () => { throw new Error('broken') }, save } })
    await expect(r.load()).rejects.toThrow('broken')
    expect(r.unread()).toBe('broken')
    expect(await whole(r.revoke('ph_1'))).toEqual({ found: false, conns: [] })
    const o = r.offer()
    if ('error' in o) throw new Error(o.error)
    const p = newPhone()
    void r.ask({ linkGen: 1, conn: 'c1', offer: o.offer, key: p.key, name: 'x', signature: p.sign(phonePairText({ fingerprint: FP, offer: o.offer, key: p.key })) })
    await vi.advanceTimersByTimeAsync(0)
    expect(await r.answer({ id: o.id, digits: phoneDigits({ fingerprint: FP, offer: o.offer, key: p.key }), accept: true, grant: see })).toMatchObject({ ok: false, reason: 'failed' })
    expect(save).not.toHaveBeenCalled()
  })
})
