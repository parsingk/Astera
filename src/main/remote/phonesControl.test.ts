// Settings › Phones (Mobile M1 design §5, §11) turns phones on with the CLI's own command and sends the Host the same
// phones-* commands, so the screen and `astera phones ...` cannot disagree.
import { describe, it, expect } from 'vitest'
import type { NetworkInterfaceInfo } from 'node:os'
import { createPhonesControl } from './phonesControl'
import type { ThisMachineDeps } from './thisMachineControl'
import { REMOTE_DEFAULTS, type RemoteSettings } from '../../core/remote/settings'

const nic = (address: string): NetworkInterfaceInfo =>
  ({ address, family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null }) as NetworkInterfaceInfo

const rig = (o: { hostDown?: boolean; older?: boolean; settings?: Partial<RemoteSettings>; addresses?: string[]; gateway?: Record<string, unknown>; answers?: Record<string, { status: number; body: unknown }> } = {}) => {
  let settings: RemoteSettings = { ...REMOTE_DEFAULTS, ...o.settings }
  const calls: Array<[string, Record<string, unknown>, number | undefined]> = []
  const identity = { runtimeId: 'rt_1', spkiSha256: 'sha256:abc', displayName: 'office' }
  const deps: ThisMachineDeps = {
    readSettings: async () => settings,
    writeSettings: async (p) => {
      const { shutDown, phones, ...rest } = { ...settings, ...p }
      return (settings = { ...rest, ...(phones ? { phones: true } : {}), ...(shutDown ? { shutDown: true } : {}) })
    },
    ensureIdentity: async () => identity,
    loadIdentity: async () => identity,
    call: async (cmd, args, more) => {
      calls.push([cmd, args, more?.timeoutMs])
      if (o.hostDown) throw new Error('no connection to the Host')
      if (o.answers?.[cmd]) return o.answers[cmd]
      if (cmd.startsWith('phones-') && o.older) return { status: 501, body: { error: 'this Host keeps no phones' } }
      const gateway = settings.phones ? (o.gateway ?? { state: 'ready', listen: settings.phonesListen?.[0], port: settings.port }) : { state: 'disabled' }
      if (cmd === 'runtime-reload' || cmd === 'runtime-status') return { status: 200, body: { gateway: { state: 'disabled' }, phonesGateway: gateway } }
      if (cmd === 'phones-status') return { status: 200, body: { on: settings.phones === true, gateway, name: 'office', offer: null, phones: [], projects: [{ id: 'p1', name: 'shop-api' }], unsaved: [] } }
      return { status: 200, body: { did: cmd } }
    },
    interfaces: () => ({ 'Wi-Fi': (o.addresses ?? ['192.168.0.235']).map(nic) }),
    hostname: () => 'office',
    sleep: async () => {}
  }
  return { control: createPhonesControl(deps), calls, settings: () => settings }
}

describe('createPhonesControl', () => {
  it('says how phones stand, with the address they connect to and the ones there are', async () => {
    const h = rig({ settings: { enabled: true, phones: true, phonesListen: ['192.168.0.235'] } })
    expect(await h.control.status()).toEqual({
      ok: true,
      body: {
        on: true, gateway: { state: 'ready', listen: '192.168.0.235', port: 47831 }, name: 'office', offer: null, phones: [], projects: [{ id: 'p1', name: 'shop-api' }], unsaved: [],
        // A Host that does not say which of them it listens at is not said to miss one
        listen: ['192.168.0.235'], at: ['192.168.0.235'], addresses: [{ address: '192.168.0.235', iface: 'Wi-Fi' }]
      }
    })
  })

  it('says which of the addresses the Host listens at', async () => {
    const body = { on: true, gateway: { state: 'ready' }, at: ['100.70.1.2'], phones: [], projects: [] }
    const h = rig({ settings: { phones: true, phonesListen: ['192.168.9.9', '100.70.1.2'] }, answers: { 'phones-status': { status: 200, body } } })
    expect(await h.control.status()).toMatchObject({ body: { listen: ['192.168.9.9', '100.70.1.2'], at: ['100.70.1.2'] } })
  })

  // Review focus 5: the app is new and the Host that still runs is not
  it('a Host from before phones is said to be one, and nothing is written', async () => {
    const h = rig({ older: true })
    expect(await h.control.status()).toMatchObject({ ok: false, code: 'VERSION_MISMATCH' })
    expect(await h.control.on()).toMatchObject({ ok: false, code: 'VERSION_MISMATCH' })
    expect(h.settings()).toEqual(REMOTE_DEFAULTS)
  })

  it('turns phones on at the first private address, and keeps computers off', async () => {
    const h = rig()
    expect(await h.control.on()).toMatchObject({ ok: true })
    expect(h.settings()).toEqual({ ...REMOTE_DEFAULTS, phones: true, phonesListen: ['192.168.0.235'] })
    expect(await h.control.off()).toMatchObject({ ok: true })
    expect(h.settings().phones).toBeUndefined()
  })

  it('takes the addresses this computer has now, one or more', async () => {
    const h = rig({ addresses: ['192.168.0.235', '100.70.1.2'] })
    expect(await h.control.on(['100.70.1.2'])).toMatchObject({ ok: true })
    expect(h.settings()).toMatchObject({ listen: '127.0.0.1', phonesListen: ['100.70.1.2'] })
    for (const bad of [['127.0.0.1'], ['0.0.0.0'], ['10.0.0.9'], ['100.70.1.2', '10.0.0.9'], [], [5], '100.70.1.2', 5]) expect(await h.control.on(bad), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'PHONE_ADDRESS' })
    expect(h.settings()).toMatchObject({ listen: '127.0.0.1', phonesListen: ['100.70.1.2'] })
    expect(await h.control.on(['192.168.0.235', '100.70.1.2'])).toMatchObject({ ok: true })
    expect(h.settings()).toMatchObject({ phonesListen: ['192.168.0.235', '100.70.1.2'] })
  })

  it('keeps an address it does not have at this moment beside one it has, and not by itself', async () => {
    const h = rig({ settings: { phones: true, phonesListen: ['192.168.9.9'] }, addresses: ['192.168.0.235', '100.70.1.2'] })
    expect(await h.control.on(['192.168.9.9', '100.70.1.2'])).toMatchObject({ ok: true })
    expect(h.settings()).toMatchObject({ phonesListen: ['192.168.9.9', '100.70.1.2'] })
    expect(await h.control.on(['192.168.9.9'])).toMatchObject({ ok: false, code: 'PHONE_ADDRESS' })
  })

  it('with no network a phone could use, the switch stays off', async () => {
    const h = rig({ addresses: [] })
    expect(await h.control.on()).toMatchObject({ ok: false, code: 'PHONE_NO_ADDRESS' })
    expect(h.settings()).toEqual(REMOTE_DEFAULTS)
  })

  it('a Runtime that was shut down is not opened by letting phones in', async () => {
    const h = rig({ settings: { enabled: true, shutDown: true, listen: '192.168.0.235' } })
    expect(await h.control.on()).toMatchObject({ ok: false, code: 'PHONE_SHUT_DOWN' })
    expect(h.settings().phones).toBeUndefined()
  })

  // As for `runtime-start` (thisMachineControl): the next Host would have opened what the screen said had failed
  it('with no Host to take it, the settings are as they were', async () => {
    const h = rig({ hostDown: true })
    expect(await h.control.on()).toMatchObject({ ok: false, code: 'HOST_NOT_RUNNING' })
    expect(h.settings()).toEqual(REMOTE_DEFAULTS)
    expect(await h.control.status()).toMatchObject({ ok: false, code: 'HOST_NOT_RUNNING' })
    expect(await h.control.offer()).toMatchObject({ ok: false, code: 'HOST_NOT_RUNNING' })
  })

  it('names why the Gateway could not listen', async () => {
    const h = rig({ gateway: { state: 'failed', code: 'BIND_IN_USE', message: 'in use' } })
    expect(await h.control.on()).toMatchObject({ ok: false, code: 'GATEWAY_FAILED', gateway: 'BIND_IN_USE' })
  })

  it('sends the pairing and the changes as they are, and waits longer than the Host holds a wait', async () => {
    const h = rig()
    await h.control.offer()
    await h.control.offerWait('o1', 'waiting')
    await h.control.cancel('o1')
    const grant = { actions: ['reply'], projects: ['p1'], namesOnly: false }
    await h.control.answer({ id: 'o1', digits: '482190', accept: true, grant })
    await h.control.set('ph_1', { grant })
    await h.control.revoke('ph_1')
    expect(h.calls.map(([cmd, args]) => [cmd, args])).toEqual([
      ['phones-offer', {}],
      ['phones-offer-wait', { id: 'o1', seen: 'waiting' }],
      ['phones-offer-cancel', { id: 'o1' }],
      ['phones-answer', { id: 'o1', digits: '482190', accept: true, grant }],
      ['phones-set', { id: 'ph_1', grant }],
      ['phones-revoke', { id: 'ph_1' }]
    ])
    expect(h.calls[1][2]).toBeGreaterThan(25_000)
  })

  it("a refusal keeps the Host's code and its words", async () => {
    const h = rig({ answers: { 'phones-answer': { status: 409, body: { error: 'the phone went away', code: 'PHONE_LEFT' } }, 'phones-set': { status: 500, body: { error: 'phones.json could not be written' } } } })
    expect(await h.control.answer({ id: 'o1', digits: '1', accept: false })).toEqual({ ok: false, code: 'PHONE_LEFT', message: 'the phone went away' })
    expect(await h.control.set('ph_1', { name: 'x' })).toEqual({ ok: false, code: 'FAILED', message: 'phones.json could not be written' })
  })

  it('what the screen sends is checked here all the same', async () => {
    const h = rig()
    for (const r of [await h.control.offerWait(1, 'waiting'), await h.control.cancel(''), await h.control.answer(null), await h.control.set('ph_1', null), await h.control.revoke({})])
      expect(r).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' })
    expect(h.calls).toEqual([])
  })
})
