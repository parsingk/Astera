// Who remote-runtime.json lets in, and what turning a switch off closes (Mobile M1 design §5).
import { describe, it, expect } from 'vitest'
import { REMOTE_DEFAULTS, type RemoteSettings } from '../core/remote/settings'
import { createControllerRegistry } from './controllers'
import { createPhoneRegistry } from './phones'
import { createRemoteAccess } from './remoteAccess'

const rig = async () => {
  const controllers = createControllerRegistry()
  const phones = createPhoneRegistry({ fingerprint: () => 'F'.repeat(43) })
  const closed: Array<{ conns: string[]; code: string }> = []
  const access = createRemoteAccess({ controllers, phones, close: (conns, code) => closed.push({ conns: conns.map((c) => c.conn), code }) })
  const set = (over: Partial<RemoteSettings>): void => access.apply({ ...REMOTE_DEFAULTS, ...over })
  return { controllers, phones, closed, access, set }
}
const signIn = async (r: Awaited<ReturnType<typeof rig>>, conn: string): Promise<string> => {
  const got = await r.controllers.redeem(r.controllers.createPairing({ permission: 'read-only' }).code, 'laptop')
  if (!got.ok) throw new Error('redeem')
  r.controllers.bind(1, conn, got.clientId)
  return got.clientId
}

describe('createRemoteAccess', () => {
  it('lets nobody in before the file was read, and then whom it says', async () => {
    const r = await rig()
    expect([r.access.open(), r.access.computers(), r.access.phones()]).toEqual([false, false, false])
    r.set({ phones: true })
    expect([r.access.open(), r.access.computers(), r.access.phones()]).toEqual([true, false, true])
    r.set({ enabled: true, phones: true, shutDown: true })
    expect([r.access.open(), r.access.computers(), r.access.phones()]).toEqual([false, false, false])
  })

  it('says where phones connect as the file was last read, none before it was', async () => {
    const r = await rig()
    expect(r.access.phonesListen()).toEqual([])
    r.set({ phones: true, phonesListen: ['192.168.0.10', '100.64.0.5'] })
    expect(r.access.phonesListen()).toEqual(['192.168.0.10', '100.64.0.5'])
  })

  it('turning phones off ends the QR code on the screen and leaves the computers connected', async () => {
    const r = await rig()
    r.set({ enabled: true, phones: true })
    const id = await signIn(r, 'pc')
    const made = r.phones.offer()
    if ('error' in made) throw new Error(made.error)
    r.set({ enabled: true })
    expect(r.phones.offerState(made.id)).toEqual({ state: 'gone' })
    expect(r.closed).toEqual([{ conns: [], code: 'PHONE_OFF' }])
    expect(r.controllers.stillBound(1, 'pc', id)).toBe(true)
  })

  it('turning Remote off while phones stay on closes the computers, which try again later, and spends their codes', async () => {
    const r = await rig()
    r.set({ enabled: true, phones: true })
    const id = await signIn(r, 'pc')
    r.controllers.createPairing({ permission: 'read-only' })
    r.set({ phones: true })
    expect(r.closed).toEqual([{ conns: ['pc'], code: 'RUNTIME_OFFLINE' }])
    expect(r.controllers.stillBound(1, 'pc', id)).toBe(false)
    expect(r.controllers.pendingPairings()).toEqual([])
    // It is paired all the same
    expect(r.controllers.list()).toHaveLength(1)
  })

  it('closes nothing when the file is read again and says the same', async () => {
    const r = await rig()
    r.set({ enabled: true, phones: true })
    await signIn(r, 'pc')
    r.set({ enabled: true, phones: true, port: 50000 })
    expect(r.closed).toEqual([])
  })
})
