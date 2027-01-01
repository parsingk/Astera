// `astera phones …` (Mobile M1 design §11): turning phones on with a Host of paper, and pairing with a real one.
import { afterEach, describe, expect, it } from 'vitest'
import { encode } from 'uqr'
import { REMOTE_DEFAULTS, type RemoteSettings } from '../core/remote/settings'
import type { GatewayState } from '../core/remote/gatewayState'
import { makePhone } from '../host/phoneTestClient'
import { startTestHost, until, type TestHost } from '../host/placements/testHost'
import { runPhonesCommand, terminalQr, type PhonesDeps } from './phones'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

/** A computer whose Host only answers what the switches ask it. */
const machine = (o: { settings?: Partial<RemoteSettings>; here?: string[]; hostUp?: boolean; older?: boolean; gateway?: GatewayState; agent?: boolean } = {}) => {
  let settings: RemoteSettings = { ...REMOTE_DEFAULTS, ...o.settings }
  let up = o.hostUp ?? false
  const calls: string[] = []
  const said: string[] = []
  const deps: PhonesDeps = {
    readSettings: async () => settings,
    writeSettings: async (p) => (settings = { ...settings, ...p }),
    writeLimits: async () => {
      throw new Error('not asked')
    },
    ensureIdentity: async (san) => (calls.push(`identity:${san}`), { runtimeId: 'rt_1', spkiSha256: 'F'.repeat(43), displayName: 'desk' }),
    loadIdentity: async () => null,
    hostCall: async (cmd, _args, co) => {
      if (!up && !co.start) return { down: true }
      up = true
      calls.push(cmd)
      if (cmd.startsWith('phones-')) return o.older ? { status: 501, body: { error: `unknown command: ${cmd}` } } : { status: 200, body: { on: true, phones: [], projects: [], offer: null } }
      // As the supervisor answers: for computers and for phones apart
      const at = (on: boolean, listen = ''): GatewayState => (on ? (o.gateway ?? { state: 'ready', listen, port: settings.port, fingerprint: 'F'.repeat(43) }) : { state: 'disabled' })
      return { status: 200, body: { gateway: at(settings.enabled, settings.listen), phonesGateway: at(settings.phones === true, settings.phonesListen?.[0]) } }
    },
    sleep: async () => {},
    privateAddress: () => o.here?.[0] ?? null,
    privateAddresses: () => o.here ?? ['192.168.0.10'],
    hostname: () => 'desk',
    agentSession: o.agent === true,
    ensureHeadlessSettings: async () => false,
    say: (text) => said.push(text)
  }
  return { deps, calls, said, settings: () => settings }
}

describe('astera phones on, off', () => {
  it('opens this computer to phones alone, at an address a phone can reach, and moves nothing of the computers’', async () => {
    const m = machine()
    expect(await runPhonesCommand('phones-on', {}, m.deps)).toMatchObject({ ok: true, body: { phones: true, enabled: false, listen: ['192.168.0.10'], port: 47831 } })
    expect(m.settings()).toEqual({ ...REMOTE_DEFAULTS, phones: true, phonesListen: ['192.168.0.10'] })
    // The computer's key names the address it is made for
    expect(m.calls[0]).toBe('identity:192.168.0.10')
  })
  // Final review: the computers' address moved for the phones and never moved back
  it('on and off again, a computer reached over SSH alone is as it was', async () => {
    const m = machine({ settings: { enabled: true, listen: '127.0.0.1' }, here: ['192.168.0.10', '100.64.0.5'] })
    await runPhonesCommand('phones-on', { listen: '100.64.0.5' }, m.deps)
    expect(m.settings()).toMatchObject({ enabled: true, listen: '127.0.0.1', phonesListen: ['100.64.0.5'] })
    await runPhonesCommand('phones-off', {}, m.deps)
    expect(m.settings()).toMatchObject({ enabled: true, phones: false, listen: '127.0.0.1' })
    // The next time phones find this computer where they knew it
    expect(await runPhonesCommand('phones-on', {}, m.deps)).toMatchObject({ ok: true, body: { listen: ['100.64.0.5'] } })
  })
  it('takes an address and a port by name, and none that a phone cannot use', async () => {
    const m = machine()
    for (const listen of ['127.0.0.1', 'localhost', '::1', '0.0.0.0', '::', true, ',', '192.168.0.10,127.0.0.1'])
      expect(await runPhonesCommand('phones-on', { listen }, m.deps), String(listen)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(await runPhonesCommand('phones-on', { port: 'x' }, m.deps)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(m.settings()).toEqual(REMOTE_DEFAULTS)
    expect(await runPhonesCommand('phones-on', { listen: '100.64.0.5', port: '50000' }, m.deps)).toMatchObject({ ok: true, body: { listen: ['100.64.0.5'], port: 50000 } })
  })
  it('takes more than one address, and at home and on Tailscale it needs to be told none', async () => {
    const m = machine({ here: ['192.168.0.10', '10.0.0.5', '100.64.0.5'] })
    expect(await runPhonesCommand('phones-on', {}, m.deps)).toMatchObject({ ok: true, body: { listen: ['192.168.0.10', '100.64.0.5'] } })
    expect(await runPhonesCommand('phones-on', { listen: '10.0.0.5, 100.64.0.5,10.0.0.5' }, m.deps)).toMatchObject({ ok: true })
    expect(m.settings()).toMatchObject({ phonesListen: ['10.0.0.5', '100.64.0.5'] })
  })
  it('stays off on a computer no phone could reach, and on one that was shut down', async () => {
    for (const m of [machine({ here: [] }), machine({ settings: { enabled: true, shutDown: true } })]) {
      const before = m.settings()
      expect(await runPhonesCommand('phones-on', {}, m.deps)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
      expect(m.settings()).toEqual(before)
      expect(m.calls).toEqual([])
    }
  })
  // It would read the file, open nothing for phones, and never say so
  it('changes nothing under a Host from before phones, and says what to do', async () => {
    const m = machine({ hostUp: true, older: true })
    expect(await runPhonesCommand('phones-on', {}, m.deps)).toMatchObject({ ok: false, error: { code: 'VERSION_MISMATCH', message: expect.stringContaining('astera host stop') } })
    expect(m.settings()).toEqual(REMOTE_DEFAULTS)
  })
  it('says why the Gateway did not start', async () => {
    const m = machine({ gateway: { state: 'failed', code: 'BIND_IN_USE', message: 'the port is in use' } })
    expect(await runPhonesCommand('phones-on', {}, m.deps)).toMatchObject({ ok: false, error: { message: expect.stringContaining('BIND_IN_USE') } })
  })
  it('turns phones off and leaves computers as they are', async () => {
    const m = machine({ settings: { enabled: true, listen: '192.168.0.10', phones: true, phonesListen: ['100.64.0.5'] }, hostUp: true })
    expect(await runPhonesCommand('phones-off', {}, m.deps)).toMatchObject({ ok: true, body: { phones: false, enabled: true, listen: '192.168.0.10', host: 'running' } })
    expect(m.settings()).toMatchObject({ enabled: true, phones: false })
    expect(await runPhonesCommand('phones-off', {}, machine().deps)).toMatchObject({ ok: true, body: { host: 'not running' } })
  })
  it('is a person’s, in every part', async () => {
    const m = machine({ agent: true, hostUp: true })
    for (const cmd of ['phones-on', 'phones-off', 'phones-status', 'phones-pair', 'phones-approve', 'phones-set', 'phones-revoke'])
      expect(await runPhonesCommand(cmd, {}, m.deps), cmd).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } })
    expect([m.calls, m.settings()]).toEqual([[], REMOTE_DEFAULTS])
  })
  it('tells the switch from the file while no Host runs', async () => {
    const m = machine({ settings: { phones: true, phonesListen: ['192.168.0.10'] } })
    expect(await runPhonesCommand('phones-status', {}, m.deps)).toEqual({ ok: true, body: { on: true, listen: ['192.168.0.10'], port: 47831, host: 'not running' } })
  })
})

describe('terminalQr', () => {
  // Read back from what a terminal shows: black and white by name, so a dark terminal does not turn it inside out
  it('draws the code uqr makes, two rows a line, in black on white', () => {
    const text = 'astera-phone:v1:192.168.0.10:47831:AbCdEfGhIjKlMnOpQrStUv:' + 'f'.repeat(43) + ':rt_1:1-1'
    const want = encode(text, { ecc: 'M', border: 4 }).data
    const lines = terminalQr(text).split('\n')
    const got: boolean[][] = []
    for (const line of lines) {
      const m = /^\u001b\[38;5;16;48;5;231m([ ▀▄█]+)\u001b\[0m$/.exec(line)
      if (!m) throw new Error(`a line of the code is ${JSON.stringify(line)}`)
      got.push([...m[1]].map((c) => c === '▀' || c === '█'), [...m[1]].map((c) => c === '▄' || c === '█'))
    }
    expect(got.slice(0, want.length)).toEqual(want)
    expect(got.length - want.length).toBeLessThanOrEqual(1)
  })
})

describe('astera phones pair, approve, set, revoke', () => {
  const over = (h: TestHost) => {
    const said: string[] = []
    const deps: PhonesDeps = {
      ...machine().deps,
      readSettings: async () => ({ ...REMOTE_DEFAULTS, phones: h.lets.phones, phonesListen: h.lets.listen }),
      hostCall: (cmd, args) => h.cli(cmd, args),
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
      say: (text) => said.push(text)
    }
    const run = (cmd: string, args: Record<string, unknown> = {}) => runPhonesCommand(cmd, args, deps)
    return { said, run }
  }
  const host = async (): Promise<{ h: TestHost; here: string; other: string }> => {
    const h = await startTestHost({ name: 'studio', gateway: {} }, cleanups)
    return { h, here: await h.addProject(await h.repo('here')), other: await h.addProject(await h.repo('other')) }
  }
  const offered = (said: string[]): Promise<string> =>
    until(() => {
      const m = /astera-phone:v1:\S+/.exec(said.join('\n'))
      if (!m) throw new Error('no code yet')
      return m[0]
    })

  it('shows the code, waits for a phone, and says its name and digits', async () => {
    const { h, here, other } = await host()
    const c = over(h)
    const waiting = c.run('phones-pair')
    const text = await offered(c.said)
    expect(c.said.join('\n')).toContain(terminalQr(text))
    const p = makePhone('Pixel 9')
    const asked = await p.ask(text)
    const r = await waiting
    expect(r).toMatchObject({ ok: true, body: { name: 'Pixel 9', platform: 'android', digits: asked.digits, projects: [{ id: here }, { id: other }] } })
    // What pairs is said to the person's terminal alone, never in the answer a script keeps
    expect(JSON.stringify(r)).not.toContain('astera-phone')

    const wrong = asked.digits === '000000' ? '000001' : '000000'
    expect(await c.run('phones-approve', { digits: wrong, project: here })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    expect(h.phones!.list()).toEqual([])
    expect(await c.run('phones-approve', { digits: asked.digits })).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS', message: expect.stringContaining('--project') } })
    expect(await c.run('phones-approve', { digits: asked.digits, project: 'nowhere' })).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(await c.run('phones-approve', { digits: asked.digits, project: here, allow: 'reply,everything' })).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    const name = h.state().projects.find((x) => x.id === other)!.name
    const done = await c.run('phones-approve', { digits: `${asked.digits.slice(0, 3)} ${asked.digits.slice(3)}`, project: `${here},${name}`, allow: 'reply,control', name: 'My phone' })
    expect(done).toMatchObject({ ok: true, body: { phone: { name: 'My phone', grant: { actions: ['reply', 'control'], projects: [here, other], namesOnly: false } } } })
    expect(await asked.done).toMatchObject({ t: 'phone-paired' })

    const id = p.device!
    expect(await c.run('phones-status')).toMatchObject({ ok: true, body: { on: true, phones: [{ id, name: 'My phone' }] } })
    expect(await c.run('phones-set', { id, allow: 'none', namesOnly: 'on' })).toMatchObject({ ok: true, body: { phone: { name: 'My phone', grant: { actions: [], projects: [here, other], namesOnly: true } } } })
    expect(await c.run('phones-set', { id, project: here, namesOnly: 'off', name: 'Phone' })).toMatchObject({ ok: true, body: { phone: { name: 'Phone', grant: { projects: [here], namesOnly: false } } } })
    for (const bad of [{ id }, { id, namesOnly: true }, { id, allow: true }, { name: 'x' }]) expect(await c.run('phones-set', bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
    expect(await c.run('phones-revoke', { id })).toMatchObject({ ok: true, body: { removed: true, id, name: 'Phone' } })
    expect(await c.run('phones-revoke', { id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } })
    expect(await c.run('phones-revoke')).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } })
  })

  it('says it when phones are off, and when another code took the place of this one', async () => {
    const { h } = await host()
    const c = over(h)
    const waiting = c.run('phones-pair')
    await offered(c.said)
    await h.ok('phones-offer', {})
    expect(await waiting).toMatchObject({ ok: false, error: { code: 'CONFLICT' } })
    h.lets.phones = false
    expect(await c.run('phones-pair')).toMatchObject({ ok: false, error: { code: 'CONFLICT', message: expect.stringContaining('astera phones on') } })
    expect(await c.run('phones-approve', { digits: '123456', project: 'x' })).toMatchObject({ ok: false, error: { code: 'CONFLICT', message: expect.stringContaining('astera phones pair') } })
  })
})
