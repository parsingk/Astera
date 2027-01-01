// The commands a person manages their phones with (Mobile M1 design §11), over a real Host, Gateway and phone.
import { afterEach, describe, expect, it } from 'vitest'
import type { OrchCaller } from '../core/host/orchProtocol'
import { parsePhoneOffer } from '../core/remote/phoneText'
import { createPhoneAdmin, PHONE_ADMIN_COMMANDS, projectRows } from './phoneAdmin'
import { createPhoneRegistry, type PhoneRecord } from './phones'
import { callOn, makePhone, type TestPhone } from './phoneTestClient'
import { startTestHost, until, type TestHost } from './placements/testHost'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})
const host = async (): Promise<{ h: TestHost; here: string; other: string }> => {
  const h = await startTestHost({ name: 'studio', gateway: {} }, cleanups)
  return { h, here: await h.addProject(await h.repo('here')), other: await h.addProject(await h.repo('other')) }
}
const LAN = '192.168.0.10'
const VPN = '100.64.0.5'

/** A QR code asked for as the app does, and the phone's request made with it. */
const ask = async (h: TestHost, p: TestPhone) => {
  const made = await h.ok('phones-offer', {})
  const asked = await p.ask(made.text as string)
  await until(async () => expect(await h.ok('phones-offer-wait', { id: made.id, seen: 'waiting' })).toMatchObject({ state: 'asked' }))
  return { id: made.id as string, text: made.text as string, asked }
}
const pair = async (h: TestHost, p: TestPhone, grant: Record<string, unknown>): Promise<string> => {
  const { id, asked } = await ask(h, p)
  const r = await h.cli('phones-answer', { id, digits: asked.digits, accept: true, grant })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  await asked.done
  return p.device!
}

it('a project is shown as gone where its folder is not there, and not where the folder does not answer', async () => {
  const at = { '/here': 'present', '/gone': 'absent', '/share': 'timeout' } as const
  const projects = Object.keys(at).map((path, i) => ({ id: `p${i}`, name: path.slice(1), path, addedAt: 'T0' }))
  expect(await projectRows(projects, async (p) => at[p as keyof typeof at])).toEqual([{ id: 'p0', name: 'here' }, { id: 'p1', name: 'gone', gone: true }, { id: 'p2', name: 'share' }])
})

describe('managing phones', () => {
  it('is for this computer’s app and a person’s own shell', async () => {
    const { h, here } = await host()
    const id = await pair(h, makePhone(), { projects: [here] })
    const to = () => {}
    const phone = { clientId: id, name: 'Pixel', permission: 'read-only' as const, kind: 'person' as const, phone: { actions: ['control' as const], projects: [here], namesOnly: false } }
    const others: Array<[string, OrchCaller, string?]> = [
      ['an agent session', { role: 'cli', toOthers: to }, 'session-1'],
      ['an agent shell', { role: 'cli', agentShell: true, toOthers: to }],
      ['an MCP client', { role: 'mcp', toOthers: to }],
      ['a plugin', { role: 'plugin', plugin: { id: 'p', granted: new Set(['jobs.read']) }, toOthers: to } as OrchCaller],
      ['a paired computer', { role: 'controller', principal: { clientId: 'cli_1', name: 'pc', permission: 'full-control', kind: 'person' }, toOthers: to }],
      ['a phone', { role: 'controller', principal: phone, toOthers: to }]
    ]
    for (const cmd of PHONE_ADMIN_COMMANDS)
      for (const [who, from, session] of others)
        expect((await h.orch.call({ cmd, args: { id }, sessionId: session ?? '', from })).status, `${who}: ${cmd}`).toBe(403)
    expect(h.phones!.list()).toHaveLength(1)
    for (const role of ['app', 'cli'] as const) expect((await h.orch.call({ cmd: 'phones-status', args: {}, sessionId: '', from: { role, toOthers: to } })).status).toBe(200)
  })

  it('pairs a phone: the code, the digits, the grant', async () => {
    const { h, here, other } = await host()
    expect(await h.ok('phones-status', {})).toMatchObject({ on: true, offer: null, phones: [], unsaved: [], projects: [{ id: here }, { id: other }] })
    const p = makePhone('Pixel 9')
    const { id, text, asked } = await ask(h, p)
    expect(parsePhoneOffer(text)).toMatchObject({ fingerprint: h.fingerprint, runtimeId: h.runtimeId, port: h.port })
    expect(await h.ok('phones-status', {})).toMatchObject({ offer: { id, state: 'asked', name: 'Pixel 9', platform: 'android', digits: asked.digits } })

    const answer = (over: Record<string, unknown>) => h.cli('phones-answer', { id, digits: asked.digits, accept: true, grant: { projects: [here] }, ...over })
    expect(await answer({ digits: asked.digits === '000000' ? '000001' : '000000' })).toMatchObject({ status: 409, body: { code: 'PHONE_DIGITS' } })
    expect(await answer({ grant: {} })).toMatchObject({ status: 400 })
    expect(await answer({ grant: { projects: ['nowhere'] } })).toMatchObject({ status: 400, body: { code: 'PHONE_PROJECT' } })
    expect(await answer({ grant: { projects: [here], actions: ['everything'] } })).toMatchObject({ status: 400 })
    expect(await answer({ accept: undefined })).toMatchObject({ status: 400 })
    // None of those answered it
    expect(await h.ok('phones-status', {})).toMatchObject({ offer: { state: 'asked' }, phones: [] })

    const done = await answer({ grant: { projects: [here], actions: ['reply'] }, name: 'My phone' })
    expect(done).toMatchObject({ status: 200, body: { phone: { name: 'My phone', grant: { actions: ['reply'], projects: [here], namesOnly: false } } } })
    expect(await asked.done).toMatchObject({ t: 'phone-paired', grant: { actions: ['reply'] } })
    expect((await p.signIn()).answer).toMatchObject({ t: 'phone-ready' })
    expect(await answer({})).toMatchObject({ status: 409, body: { code: 'PHONE_NOT_ASKED' } })
    const log = h.logs.join('\n')
    for (const secret of [text, text.split(':')[4], asked.digits]) expect(log).not.toContain(secret)
  })

  it('refuses a phone, and takes back a QR code', async () => {
    const { h } = await host()
    const { id, asked } = await ask(h, makePhone())
    expect(await h.cli('phones-answer', { id, digits: asked.digits, accept: false })).toMatchObject({ status: 200, body: { refused: true } })
    expect(await asked.done).toMatchObject({ code: 'PHONE_REFUSED' })
    const made = await h.ok('phones-offer', {})
    const waited = h.ok('phones-offer-wait', { id: made.id, seen: 'waiting' })
    await h.ok('phones-offer-cancel', { id: made.id })
    expect(await waited).toEqual({ state: 'gone' })
    expect(await h.ok('phones-offer-wait', { id: made.id, seen: 'gone', waitMs: 1 })).toEqual({ state: 'gone' })
  })

  it('puts every address a phone can connect at now into the QR code, and says which they are', async () => {
    const { h } = await host()
    h.lets.listen = [LAN, VPN]
    const made = await h.ok('phones-offer', {})
    expect(made).toMatchObject({ addresses: [LAN, VPN] })
    expect(parsePhoneOffer(made.text as string)).toMatchObject({ addresses: [LAN, VPN] })
    expect(await h.ok('phones-status', {})).toMatchObject({ at: [LAN, VPN] })
  })

  it('makes no QR code a phone could not use', async () => {
    const { h } = await host()
    const refused = async (code: string): Promise<void> => expect(await h.cli('phones-offer', {})).toMatchObject({ status: 409, body: { code } })
    expect(await h.ok('phones-offer', {})).toMatchObject({ addresses: [LAN], text: expect.stringContaining(`:${LAN}:`) })
    h.lets.gateway = { state: 'failed', code: 'BIND_IN_USE', message: 'in use' }
    await refused('PHONE_GATEWAY')
    h.lets.gateway = undefined
    h.lets.phones = false
    await refused('PHONE_OFF')
    expect(await h.ok('phones-status', {})).toMatchObject({ on: false })
  })

  it('changes a phone: what is not named stays, and a new grant is told at the next sign-in', async () => {
    const { h, here, other } = await host()
    const p = makePhone()
    const id = await pair(h, p, { projects: [here], actions: ['reply'] })
    const { conn } = await p.signIn()
    expect(await h.ok('phones-set', { id, name: 'Work phone' })).toMatchObject({ phone: { name: 'Work phone', grant: { actions: ['reply'], projects: [here] }, connected: true } })
    expect(await h.ok('phones-set', { id, grant: { projects: [here, other] } })).toMatchObject({ phone: { name: 'Work phone', grant: { actions: ['reply'], projects: [here, other], namesOnly: false } } })
    await conn.closed
    expect(conn.frames.at(-1)).toMatchObject({ code: 'PHONE_GRANT_CHANGED' })
    expect((await p.signIn()).answer).toMatchObject({ grant: { projects: [here, other] } })
    expect(await h.ok('phones-set', { id, grant: { namesOnly: true, actions: [] } })).toMatchObject({ phone: { grant: { actions: [], projects: [here, other], namesOnly: true } } })

    expect((await h.cli('phones-set', { id })).status).toBe(400)
    expect((await h.cli('phones-set', { id, grant: { projects: [] } })).status).toBe(400)
    expect(await h.cli('phones-set', { id, grant: { projects: ['nowhere'] } })).toMatchObject({ status: 400, body: { code: 'PHONE_PROJECT' } })
    expect(await h.cli('phones-set', { id: 'ph_none', name: 'x' })).toMatchObject({ status: 404 })
  })

  // Turning a switch on the screen sends the grant as it was: a project that is gone from Astera meanwhile must not refuse it
  it('keeps a project the phone already had, though Astera no longer has it', async () => {
    const { h, here } = await host()
    const id = await pair(h, makePhone(), { projects: [here] })
    await h.phones!.set(id, { grant: { actions: [], projects: [here, 'removed'], namesOnly: false } })
    expect((await h.cli('phones-set', { id, grant: { projects: [here, 'removed'], actions: ['reply'] } })).status).toBe(200)
  })

  it('removes a phone and closes what it had open', async () => {
    const { h, here } = await host()
    const p = makePhone()
    const id = await pair(h, p, { projects: [here] })
    const { conn } = await p.signIn()
    expect(await h.ok('phones-revoke', { id })).toEqual({ removed: true, id, name: 'Pixel' })
    await conn.closed
    expect(conn.frames.at(-1)).toMatchObject({ code: 'PHONE_NOT_PAIRED' })
    expect(await h.ok('phones-status', {})).toMatchObject({ phones: [] })
    expect((await p.signIn()).answer).toMatchObject({ code: 'PHONE_NOT_PAIRED' })
    expect((await h.cli('phones-revoke', { id })).status).toBe(404)
    expect((await h.cli('phones-revoke', {})).status).toBe(400)
  })

  it('lets a phone go that asks to, and no other', async () => {
    const { h, here } = await host()
    const [p, q] = [makePhone(), makePhone()]
    const id = await pair(h, p, { projects: [here] })
    const other = await pair(h, q, { projects: [here] })
    const { conn } = await p.signIn()
    expect(await callOn(conn, 'phones-leave', { id: other })).toMatchObject({ status: 400 })
    expect(await callOn(conn, 'phones-leave', {}, { request: 'r1' })).toMatchObject({ status: 400 })
    // Its connection closes for an answer
    expect(await callOn(conn, 'phones-leave')).toBeNull()
    expect(conn.frames.at(-1)).toMatchObject({ code: 'PHONE_NOT_PAIRED' })
    expect(await h.ok('phones-status', {})).toMatchObject({ phones: [{ id: other }] })
    expect((await p.signIn()).answer).toMatchObject({ code: 'PHONE_NOT_PAIRED' })
    // A person's own shell has no phone to be
    expect((await h.cli('phones-leave', {})).status).not.toBe(200)
  })

  it('is not there on a Host that keeps no phones', async () => {
    const h = await startTestHost({ name: 'plain' }, cleanups)
    expect((await h.cli('phones-status', {})).status).toBe(501)
  })
})

describe('the file of the paired phones', () => {
  const FP = 'ZQ1f-5xjgnHwr3vC1fykicEjRqP6ffNA9FF1asvzWPM'
  const admin = (records: { load(): Promise<PhoneRecord[]>; save(): Promise<void> }) => {
    const phones = createPhoneRegistry({ fingerprint: () => FP, records })
    const closed: string[] = []
    const ask = createPhoneAdmin({
      phones, on: () => true, gateway: () => ({ state: 'ready', listen: LAN, port: 1 }) as never, at: () => [LAN], self: () => ({ runtimeId: 'rt', displayName: 'studio', spkiSha256: FP }),
      projects: async () => [{ id: 'p1', name: 'one' }], close: (_conns, code) => void closed.push(code), log: () => {}
    })
    return { phones, closed, ask }
  }
  it('that cannot be read is said as that, not as no phones, and no phone is paired over it', async () => {
    const { phones, ask } = admin({ load: async () => Promise.reject(new Error('EBUSY')), save: async () => {} })
    await phones.load().catch(() => {})
    for (const [cmd, args] of [['phones-status', {}], ['phones-offer', {}], ['phones-set', { id: 'ph_1', name: 'x' }], ['phones-revoke', { id: 'ph_1' }]] as const)
      expect(await ask(cmd, args), cmd).toEqual({ status: 500, body: { error: expect.stringContaining('EBUSY'), code: 'PHONE_FAILED' } })
  })
  it('that is slow to write keeps no connection open', async () => {
    const at = new Date().toISOString()
    const one: PhoneRecord = { id: 'ph_1', name: 'x', key: 'k', addedAt: at, lastSeenAt: at, grant: { actions: [], projects: ['p1'], namesOnly: false } }
    const { phones, closed, ask } = admin({ load: async () => [one], save: () => new Promise(() => {}) })
    await phones.load()
    void ask('phones-set', { id: 'ph_1', grant: { actions: ['reply'] } })
    await until(async () => expect(closed).toEqual(['PHONE_GRANT_CHANGED']))
    void ask('phones-revoke', { id: 'ph_1' })
    await until(async () => expect(closed).toEqual(['PHONE_GRANT_CHANGED', 'PHONE_NOT_PAIRED']))
  })
  it('a phone paired again closes what it had open', async () => {
    const { h, here } = await host()
    const p = makePhone()
    await pair(h, p, { projects: [here] })
    const { conn } = await p.signIn()
    await pair(h, p, { projects: [here], actions: ['reply'] })
    await conn.closed
    expect(conn.frames.at(-1)).toMatchObject({ code: 'PHONE_GRANT_CHANGED' })
  })
})
