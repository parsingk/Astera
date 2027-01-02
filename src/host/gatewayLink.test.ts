import { describe, it, expect, vi } from 'vitest'
import { PassThrough, Writable } from 'node:stream'
import { CONNS_PER_CLIENT, SUBS_PER_CONN, attachGatewayLink } from './gatewayLink'
import { createControllerRegistry, sha256Base64url } from './controllers'
import type { OrchCaller } from '../core/host/orchProtocol'
import { phoneAuthText, phonePairText } from '../core/remote/phoneText'
import { createPhoneRegistry, type PhoneRegistry } from './phones'
import { makePhone } from './phoneTestClient'
import { PtyRegistry, type RegistryPty } from './registry'

const HELLO = {
  runtimeId: 'rt',
  displayName: 'd',
  asteraVersion: '9.9.9',
  hostProtocol: 4,
  gatewayProtocol: 1,
  bootId: 'b',
  platform: 'win32',
  pathStyle: 'windows' as const,
  capabilities: ['remote.jobs']
}

type Seen = { cmd: string; args: Record<string, unknown>; sessionId: string; from?: OrchCaller; request?: string; retry?: true }

const setup = async (o: { hardCap?: number; output?: Writable; orch?: (c: Seen) => Promise<{ status: number; body: unknown }>; ptys?: PtyRegistry; streamPerKey?: number; controllers?: ReturnType<typeof createControllerRegistry>; replyMax?: number; releaseGraceMs?: number; phones?: PhoneRegistry; listen?: string[]; on?: { phones: boolean; computers: boolean } } = {}) => {
  const input = new PassThrough()
  const output = o.output ?? new PassThrough()
  const frames: Array<Record<string, unknown>> = []
  if (!o.output) output.on('data', (d: Buffer) => d.toString().split('\n').filter(Boolean).forEach((l) => frames.push(JSON.parse(l))))
  const controllers = o.controllers ?? createControllerRegistry()
  const calls: Seen[] = []
  const logs: string[] = []
  const events: string[] = []
  const link = attachGatewayLink({
    linkGen: 1,
    input,
    output,
    controllers,
    orch: {
      call: async (c) => {
        calls.push(c as Seen)
        return o.orch ? o.orch(c as Seen) : { status: 200, body: { ok: c.cmd } }
      }
    },
    hello: () => HELLO,
    log: (m) => logs.push(m),
    onReady: () => events.push('ready'),
    onFailed: (f) => events.push(`failed:${f.code}`),
    onPhones: (f) => events.push(f.t === 'gateway-phones-ready' ? 'phones ready' : `phones failed:${f.code}`),
    onHardCap: () => events.push('hardcap'),
    ...(o.hardCap ? { hardCap: o.hardCap } : {}),
    ...(o.ptys ? { ptys: o.ptys } : {}),
    ...(o.streamPerKey ? { streamPerKey: o.streamPerKey } : {}),
    ...(o.replyMax ? { replyMax: o.replyMax } : {}),
    ...(o.releaseGraceMs !== undefined ? { releaseGraceMs: o.releaseGraceMs } : {}),
    ...(o.phones ? { phones: { registry: o.phones, on: () => o.on?.phones ?? true, listen: () => o.listen ?? ['192.168.0.10', '100.64.0.5'] } } : {}),
    ...(o.on ? { computersOn: () => o.on!.computers } : {})
  })
  const send = (m: unknown): void => void input.write(`${JSON.stringify(m)}\n`)
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20))
  const pairClient = async (permission: 'read-only' | 'full-control' = 'read-only') => {
    const got = await controllers.redeem(controllers.createPairing({ permission }).code, 'laptop')
    if (!got.ok) throw new Error('redeem')
    return got
  }
  return { link, input, output, frames, controllers, calls, logs, events, send, settle, pairClient }
}

describe('attachGatewayLink (remote runtime design §2.4, §3.3)', () => {
  it('binds a connection whose token hash is paired and answers the hello with the record’s permission', async () => {
    const s = await setup()
    const c = await s.pairClient('read-only')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    s.send({ t: 'auth', conn: 'c2', tokenHash: sha256Base64url('nope') })
    await s.settle()
    expect(s.frames).toEqual([
      { t: 'authed', conn: 'c1', ok: true, hello: { t: 'hello', ...HELLO, permission: 'read-only' } },
      { t: 'authed', conn: 'c2', ok: false }
    ])
    expect(s.controllers.principalFor(1, 'c1')).toMatchObject({ clientId: c.clientId })
  })
  // Second pass RR-7: a sign-in that arrived while the Host was still reading its paired clients (right after a restart,
  // the secret store's checks take a while on Windows) was refused as final, and the controller gave up.
  it('answers a sign-in that arrives while the paired clients are still loading once they are loaded', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const controllers = createControllerRegistry({
      records: {
        load: async () => {
          await gate
          return [{ clientId: 'cli_1', name: 'laptop', tokenHash: sha256Base64url('tok'), permission: 'read-only', createdAt: '2026-10-08T00:00:00.000Z', lastSeenAt: null }]
        },
        save: async () => {}
      }
    })
    void controllers.load()
    const s = await setup({ controllers })
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url('tok') })
    await s.settle()
    release()
    await s.settle()
    expect(s.frames).toMatchObject([{ t: 'authed', conn: 'c1', ok: true }])
  })

  // Security audit SEC-2: one paired client, even read-only, could hold every signed-in slot with idle connections.
  it(`a client already on CONNS_PER_CLIENT connections is answered busy`, async () => {
    const s = await setup()
    const c = await s.pairClient('read-only')
    for (let i = 0; i <= CONNS_PER_CLIENT; i++) s.send({ t: 'auth', conn: `c${i}`, tokenHash: sha256Base64url(c.token) })
    await s.settle()
    const answers = s.frames.filter((f) => f.t === 'authed')
    expect(answers.filter((f) => f.ok === true)).toHaveLength(CONNS_PER_CLIENT)
    expect(answers[CONNS_PER_CLIENT]).toEqual({ t: 'authed', conn: `c${CONNS_PER_CLIENT}`, ok: false, code: 'RUNTIME_BUSY' })
    s.send({ t: 'conn-closed', conn: 'c0' })
    s.send({ t: 'auth', conn: 'again', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ t: 'authed', conn: 'again', ok: true })
  })
  it('runs a call as the bound principal only, whatever the frame claimed (Review Focus 1)', async () => {
    const s = await setup()
    const c = await s.pairClient('full-control')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    s.send({ t: 'call', conn: 'c1', id: '1', cmd: 'runs-stop', args: { id: 'r' }, role: 'app', permission: 'full-control', session: 'coord', request: 'r-1' })
    await s.settle()
    expect(s.calls).toHaveLength(1)
    expect(s.calls[0]).toMatchObject({ cmd: 'runs-stop', args: { id: 'r' }, sessionId: '', request: 'r-1' })
    expect(s.calls[0].from).toMatchObject({ role: 'controller', principal: { clientId: c.clientId, name: 'laptop', permission: 'full-control' } })
    expect(s.frames.at(-1)).toEqual({ t: 'result', conn: 'c1', id: '1', status: 200, body: { ok: 'runs-stop' } })
  })
  // Remote governance design §7.2: the kind comes from the client the Gateway forwarded with the sign-in.
  it('a call’s principal is the one the auth frame’s client made', async () => {
    const s = await setup()
    const c = await s.pairClient('full-control')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token), client: { surface: 'mcp' } })
    await s.settle()
    s.send({ t: 'call', conn: 'c1', id: '1', cmd: 'jobs-list', args: {} })
    await s.settle()
    expect(s.calls[0].from?.principal).toMatchObject({ clientId: c.clientId, kind: 'agent', surface: 'mcp' })
  })
  it('answers a call on a connection nobody bound with RUNTIME_AUTH_FAILED, running nothing', async () => {
    const s = await setup()
    s.send({ t: 'call', conn: 'c9', id: '1', cmd: 'jobs-list', args: {} })
    await s.settle()
    expect(s.calls).toHaveLength(0)
    expect(s.frames).toEqual([{ t: 'result', conn: 'c9', id: '1', status: 401, body: { error: 'this connection is not authenticated', code: 'RUNTIME_AUTH_FAILED' } }])
  })
  it('drops the reply of a call whose client was revoked while it ran', async () => {
    let finish!: (r: { status: number; body: unknown }) => void
    const s = await setup({ orch: () => new Promise((r) => (finish = r)) })
    const c = await s.pairClient('full-control')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    s.send({ t: 'call', conn: 'c1', id: '1', cmd: 'jobs-list', args: {} })
    await s.settle()
    await s.controllers.revoke(c.clientId)
    finish({ status: 200, body: {} })
    await s.settle()
    expect(s.frames.filter((f) => f.t === 'result')).toEqual([])
  })
  it('pairs a redeem without writing the code or the token to its log', async () => {
    const s = await setup()
    const { code } = s.controllers.createPairing({ permission: 'read-only' })
    s.send({ t: 'redeem', conn: 'c1', code, name: 'laptop' })
    s.send({ t: 'redeem', conn: 'c2', code: 'WRONGWRONG', name: 'x' })
    await s.settle()
    const ok = s.frames.find((f) => f.conn === 'c1')!
    expect(ok).toMatchObject({ t: 'redeemed', ok: true, clientId: expect.any(String), token: expect.any(String) })
    expect(s.frames.find((f) => f.conn === 'c2')).toEqual({ t: 'redeemed', conn: 'c2', ok: false, reason: 'unknown' })
    expect(s.logs.join('\n')).not.toContain(code)
    expect(s.logs.join('\n')).not.toContain(ok.token as string)
  })
  // Phase 3 minor: nobody is left to receive the token, so the record it would unlock is removed again.
  it('removes the client record of a pairing that completed after its connection closed', async () => {
    const s = await setup()
    const code = s.controllers.createPairing({ permission: 'read-only' }).code
    s.input.write(`${JSON.stringify({ t: 'redeem', conn: 'c9', code, name: 'laptop' })}
${JSON.stringify({ t: 'conn-closed', conn: 'c9' })}
`)
    await s.settle()
    expect(s.controllers.list()).toEqual([])
    expect(s.frames.some((f) => f.t === 'redeemed')).toBe(false)
  })
  it('closes the connections it is told to, and forgets a closed one', async () => {
    const s = await setup()
    const c = await s.pairClient()
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    s.link.closeConns([{ linkGen: 1, conn: 'c1' }, { linkGen: 0, conn: 'old' }])
    await s.settle()
    expect(s.frames.at(-1)).toEqual({ t: 'close-conn', conn: 'c1', code: 'RUNTIME_AUTH_FAILED' })
    expect(s.frames.filter((f) => f.t === 'close-conn')).toHaveLength(1)
    s.send({ t: 'conn-closed', conn: 'c1' })
    await s.settle()
    expect(s.controllers.principalFor(1, 'c1')).toBeNull()
  })
  it('reports ready and failed, and refuses a frame the Gateway may not send', async () => {
    const s = await setup()
    s.send({ t: 'gateway-ready', port: 1, address: '127.0.0.1', fingerprint: 'f' })
    s.send({ t: 'gateway-failed', code: 'BIND_IN_USE', message: 'm' })
    s.send({ t: 'state-put', conn: 'c1', state: {} })
    await s.settle()
    expect(s.events).toEqual(['ready', 'failed:BIND_IN_USE'])
    expect(s.logs.some((l) => /refused a link frame/.test(l))).toBe(true)
    expect(s.calls).toHaveLength(0)
  })
  it('asks for the Gateway to be killed when its output to it passes the hard cap (Review Focus 2)', async () => {
    const never = new Writable({ highWaterMark: 1, write: () => {} })
    // Results wait on their own lane up to its budget (SEC-1); past it their refusals fill the control lane.
    const s = await setup({ output: never, hardCap: 2000, replyMax: 1000 })
    const c = await s.pairClient()
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    for (let i = 0; i < 40; i++) s.send({ t: 'call', conn: 'c1', id: String(i), cmd: 'jobs-list', args: {} })
    await s.settle()
    expect(s.events).toContain('hardcap')
  })
  it('asks for the Gateway to be killed when it sends a line over the cap', async () => {
    const s = await setup()
    s.input.write('x'.repeat((1 << 20) + 2048))
    await s.settle()
    expect(s.events).toContain('hardcap')
  })
  it('drops every binding of its generation when detached', async () => {
    const s = await setup()
    const c = await s.pairClient()
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    s.link.detach()
    expect(s.controllers.principalFor(1, 'c1')).toBeNull()
  })
})

describe('large replies on the link (Phase 3 review C1)', () => {
  it('sends a result too large for one frame as chunk frames that each fit the link cap', async () => {
    const body = { big: 'a'.repeat(1_600_000) }
    const s = await setup({ orch: async () => ({ status: 200, body }) })
    const c = await s.pairClient()
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    s.send({ t: 'call', conn: 'c1', id: '1', cmd: 'state-get', args: {} })
    await new Promise((r) => setTimeout(r, 100))
    const chunks = s.frames.filter((f) => f.t === 'chunk')
    expect(chunks.length).toBeGreaterThanOrEqual(3)
    for (const f of chunks) expect(JSON.stringify(f).length).toBeLessThan(1 << 20)
    expect(chunks.every((f) => f.conn === 'c1')).toBe(true)
    expect(s.frames.some((f) => f.t === 'result')).toBe(false)
  })

  // Security audit SEC-1: the chunks went on the control lane, so a reply of 6 MiB or more, or 32 replies of 400 KiB at
  // once, passed the 8 MiB hard cap and the Host killed its Gateway: every controller cut off, by a read-only one.
  const slowGateway = () => {
    const out = new Writable({ highWaterMark: 16 * 1024, write: (_c, _e, cb) => void setImmediate(cb) })
    const lines: Array<Record<string, unknown>> = []
    let carry = ''
    const write = out.write.bind(out)
    out.write = ((chunk: string, ...rest: unknown[]) => {
      const parts = (carry + String(chunk)).split(String.fromCharCode(10))
      carry = parts.pop() ?? ''
      parts.filter(Boolean).forEach((l) => lines.push(JSON.parse(l)))
      return (write as (c: string, ...r: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof out.write
    return { out, lines }
  }
  const joined = (lines: Array<Record<string, unknown>>): Map<string, string> => {
    const by = new Map<string, Buffer[]>()
    for (const f of lines) if (f.t === 'chunk') by.set(f.ref as string, [...(by.get(f.ref as string) ?? []), Buffer.from(f.data as string, 'base64')])
    return new Map([...by].map(([k, v]) => [k, Buffer.concat(v).toString('utf8')]))
  }
  it('a 7 MiB result arrives whole, and the Gateway is not killed', async () => {
    const g = slowGateway()
    const s = await setup({ output: g.out, orch: async () => ({ status: 200, body: { big: 'a'.repeat(7 << 20) } }) })
    const c = await s.pairClient('read-only')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    s.send({ t: 'call', conn: 'c1', id: '1', cmd: 'state-get', args: {} })
    await vi.waitFor(() => expect(g.lines.filter((f) => f.t === 'chunk').length).toBe(Math.ceil(((7 << 20) + 80) / (512 * 1024))), { timeout: 10_000, interval: 10 })
    expect(s.events).not.toContain('hardcap')
    const [whole] = [...joined(g.lines).values()]
    expect((JSON.parse(whole) as { body: { big: string } }).body.big.length).toBe(7 << 20)
  })
  it('32 results of 400 KiB at once all arrive, and the Gateway is not killed', async () => {
    const g = slowGateway()
    const s = await setup({ output: g.out, orch: async () => ({ status: 200, body: { big: 'b'.repeat(400 * 1024) } }) })
    const c = await s.pairClient('read-only')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    for (let i = 0; i < 32; i++) s.send({ t: 'call', conn: 'c1', id: String(i), cmd: 'jobs-list', args: {} })
    await vi.waitFor(() => expect(g.lines.filter((f) => f.t === 'result' || f.t === 'chunk').length).toBeGreaterThanOrEqual(32), { timeout: 10_000, interval: 10 })
    await new Promise((r) => setTimeout(r, 200))
    expect(s.events).not.toContain('hardcap')
  })
  it('a result past the replies’ budget is answered RUNTIME_BUSY instead', async () => {
    const lines: Array<Record<string, unknown>> = []
    const held: Array<() => void> = []
    let carry = ''
    const out = new Writable({
      highWaterMark: 1,
      write: (chunk: Buffer, _e, cb) => {
        const parts = (carry + chunk.toString()).split(String.fromCharCode(10))
        carry = parts.pop() ?? ''
        parts.filter(Boolean).forEach((l) => lines.push(JSON.parse(l)))
        held.push(cb)
      }
    })
    const s = await setup({ output: out, replyMax: 2 << 20, orch: async () => ({ status: 200, body: { big: 'c'.repeat(1 << 20) } }) })
    const c = await s.pairClient('read-only')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    for (let i = 0; i < 4; i++) s.send({ t: 'call', conn: 'c1', id: String(i), cmd: 'jobs-list', args: {} })
    await s.settle()
    for (let i = 0; i < 40; i++) {
      held.splice(0).forEach((cb) => cb())
      await new Promise((r) => setImmediate(r))
    }
    expect(s.events).not.toContain('hardcap')
    const busy = lines.filter((f) => f.t === 'result' && f.status === 503)
    expect(busy.length).toBeGreaterThan(0)
    expect(busy[0]).toMatchObject({ body: { code: 'RUNTIME_BUSY' } })
  })
  // Final review I-2: a change that ran and whose answer was refused must not read as "not done".
  it('a refused answer to a call that carried a request id is RUNTIME_OUTCOME_UNKNOWN', async () => {
    const lines: Array<Record<string, unknown>> = []
    const held: Array<() => void> = []
    let carry = ''
    const out = new Writable({
      highWaterMark: 1,
      write: (chunk: Buffer, _e, cb) => {
        const parts = (carry + chunk.toString()).split(String.fromCharCode(10))
        carry = parts.pop() ?? ''
        parts.filter(Boolean).forEach((l) => lines.push(JSON.parse(l)))
        held.push(cb)
      }
    })
    const s = await setup({ output: out, replyMax: 2 << 20, orch: async () => ({ status: 200, body: { big: 'c'.repeat(1 << 20) } }) })
    const c = await s.pairClient('full-control')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    for (let i = 0; i < 4; i++) s.send({ t: 'call', conn: 'c1', id: String(i), cmd: 'jobs-create', args: {}, request: `req-${i}` })
    await s.settle()
    for (let i = 0; i < 40; i++) {
      held.splice(0).forEach((cb) => cb())
      await new Promise((r) => setImmediate(r))
    }
    const refused = lines.filter((f) => f.t === 'result' && f.status === 503)
    expect(refused.length).toBeGreaterThan(0)
    for (const f of refused) expect(f).toMatchObject({ body: { code: 'RUNTIME_OUTCOME_UNKNOWN' } })
  })
})

// Remote runtime design §3.7 (Phase 8): a paired controller subscribes to a pty and gets a checkpoint or the events
// from its seq, then live output; an overflow ends the stream with OUTPUT_GAP; a closed connection drops its streams.
describe('attachGatewayLink pty subscriptions (Phase 8)', () => {
  const ptyRig = () => {
    let emit: (d: string) => void = () => {}
    let exit: (e: { exitCode: number }) => void = () => {}
    const pty: RegistryPty = {
      pid: 1,
      onData: (cb) => void (emit = cb),
      onExit: (cb) => void (exit = cb),
      write: () => {},
      resize: () => {},
      kill: () => {},
      pause: () => {},
      resume: () => {}
    }
    // p1 is the pty the tests drive; the shell tab gets one of its own that says nothing.
    let spawned = 0
    const registry = new PtyRegistry({ spawn: () => (spawned++ === 0 ? pty : { ...pty, onData: () => {}, onExit: () => {} }), log: () => {}, bootId: 'boot-1' })
    registry.open({ id: 'p1', file: 'sh', args: [], opts: { cwd: 'D:/p', cols: 40, rows: 5, env: {} }, meta: { kind: 'session', id: 's1', restore: {} } })
    // A plain shell tab of the person's own, which no controller is shown (security audit SEC-7).
    registry.open({ id: 'shell', file: 'sh', args: [], opts: { cwd: 'D:/p', cols: 40, rows: 5, env: {} }, meta: { kind: 'terminal', id: 't1', restore: {} } })
    return { registry, emit: (d: string) => emit(d), exit: (c: number) => exit({ exitCode: c }) }
  }
  const ready = async (o: { streamPerKey?: number } = {}) => {
    const p = ptyRig()
    const s = await setup({ ptys: p.registry, ...o })
    const c = await s.pairClient('read-only')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    s.frames.length = 0
    return { ...s, ...p }
  }
  const of = (frames: Array<Record<string, unknown>>, t: string) => frames.filter((f) => f.t === t)
  /** Waits for a condition rather than a fixed time: the first live terminal loads @xterm/headless, which a loaded CI
   *  runner takes far longer than 20 ms to do (Windows CI, 2026-10-08). */
  const eventually = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 10_000, interval: 10 })

  // Security audit SEC-7: any pty was streamed to any signed-in controller that named its id, the person's own shell tabs
  // and Run consoles included. A controller reads sessions; anything else is as unknown as a pty that does not exist.
  it('a pty that is not a session is not streamed, and is answered as unknown', async () => {
    const s = await ready()
    s.send({ t: 'subscribe', conn: 'c1', sub: 's9', pty: 'shell' })
    await eventually(() => expect(of(s.frames, 'sub-error')).toHaveLength(1))
    expect(of(s.frames, 'sub-error')[0]).toMatchObject({ code: 'RUNTIME_NOT_FOUND' })
    expect(of(s.frames, 'subscribed')).toEqual([])
  })
  it('a read-only controller subscribes: subscribed, then a checkpoint with the gap, then live output', async () => {
    const s = await ready()
    s.emit('before')
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1' })
    await eventually(() => expect(of(s.frames, 'checkpoint')).toHaveLength(1))
    expect(of(s.frames, 'subscribed')).toEqual([{ t: 'subscribed', conn: 'c1', sub: 's1', pty: 'p1', bootId: 'boot-1' }])
    const [cp] = of(s.frames, 'checkpoint') as Array<{ checkpoint: { watermark: number; state: string }; gap: unknown }>
    expect(cp.checkpoint.watermark).toBe(1)
    expect(cp.checkpoint.state).toContain('before')
    expect(cp.gap).toEqual({ firstSeq: 1, lastSeq: 1 })
    s.emit('after')
    await eventually(() => expect(of(s.frames, 'pty-out')).toEqual([{ t: 'pty-out', conn: 'c1', sub: 's1', events: [{ seq: 2, kind: 'data', data: 'after' }] }]))
  })

  // Phase 8 review I3: a checkpoint is stream output, not control: a large one never trips the link's hard cap.
  it('a checkpoint larger than the control cap goes on the stream lane and arrives whole', async () => {
    const p = ptyRig()
    // A Gateway that takes each line slowly, so what waits on the link is counted against the caps.
    const out = new Writable({ highWaterMark: 1, write: (_c, _e, cb) => void setTimeout(cb, 5) })
    const lines: Array<Record<string, unknown>> = []
    const write = out.write.bind(out)
    out.write = ((chunk: string, ...rest: unknown[]) => {
      String(chunk).split(String.fromCharCode(10)).filter(Boolean).forEach((l) => lines.push(JSON.parse(l)))
      return (write as (c: string, ...r: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof out.write
    const s = await setup({ ptys: p.registry, hardCap: 64 * 1024, output: out })
    const c = await s.pairClient('read-only')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    // A colour change on every cell: the serialized screen carries an SGR per cell, well over the 64 KiB cap.
    const E = String.fromCharCode(27)
    const row = Array.from({ length: 35 }, (_, x) => `${E}[3${x % 8}mw`).join('')
    for (let i = 0; i < 1000; i++) p.emit(row + String.fromCharCode(13, 10))
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1' })
    await eventually(() => expect(of(lines, 'checkpoint')).toHaveLength(1))
    expect(s.events).not.toContain('hardcap')
    const [cp] = of(lines, 'checkpoint') as Array<{ checkpoint: { state: string } }>
    expect(cp.checkpoint.state.length).toBeGreaterThan(64 * 1024)
  })

  it('a held fromSeq on the same boot replays the events and no checkpoint', async () => {
    const s = await ready()
    s.emit('one')
    s.emit('two')
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1', fromSeq: 2, bootId: 'boot-1' })
    await eventually(() => expect(of(s.frames, 'pty-out')).toHaveLength(1))
    expect(of(s.frames, 'checkpoint')).toEqual([])
    expect(of(s.frames, 'pty-out').flatMap((f) => (f.events as Array<{ seq: number }>).map((e) => e.seq))).toEqual([2])
  })

  it('a cursor from an earlier boot gets a checkpoint (OUTPUT_GAP)', async () => {
    const s = await ready()
    s.emit('one')
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1', fromSeq: 1, bootId: 'boot-0' })
    await eventually(() => expect(of(s.frames, 'checkpoint')).toHaveLength(1))
  })

  it('an unknown pty is RUNTIME_NOT_FOUND; an unauthenticated connection RUNTIME_AUTH_FAILED', async () => {
    const s = await ready()
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'nope' })
    s.send({ t: 'subscribe', conn: 'c9', sub: 's2', pty: 'p1' })
    await eventually(() => expect(of(s.frames, 'sub-error')).toHaveLength(2))
    // The refusal for an unauthenticated connection is immediate, the unknown pty's after the replay: compared unordered.
    expect(of(s.frames, 'sub-error').map((f) => [f.sub, f.code]).sort()).toEqual([['s1', 'RUNTIME_NOT_FOUND'], ['s2', 'RUNTIME_AUTH_FAILED']])
  })

  // Server terminal design 1.1: a shell a paired computer opened is streamed to that computer, when it is a person with
  // full control, and to nobody else: another computer, the same one at read-only or as an agent, all get "no pty".
  describe('a server shell', () => {
    const shellRig = async (o: { permission?: 'read-only' | 'full-control'; surface?: 'desktop' | 'mcp'; owner?: 'self' | 'other' } = {}) => {
      const p = ptyRig()
      const s = await setup({ ptys: p.registry })
      const c = await s.pairClient(o.permission ?? 'full-control')
      const owner = o.owner === 'other' ? 'someone-else' : c.clientId
      p.registry.open({ id: 'sh-pty', file: 'bash', args: ['-l'], opts: { cwd: '/srv/repo', cols: 40, rows: 5, env: {} }, meta: { kind: 'shell', id: 'sh_1', restore: { owner, projectId: 'p1', title: 'repo' } } })
      s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token), client: { surface: o.surface ?? 'desktop' } })
      await s.settle()
      s.frames.length = 0
      s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'sh-pty' })
      return s
    }
    it('a pairing subscribes to its own shell', async () => {
      const s = await shellRig()
      await eventually(() => expect(of(s.frames, 'subscribed')).toHaveLength(1))
      expect(of(s.frames, 'sub-error')).toEqual([])
    })
    it("another pairing's shell, a read-only or agent pairing, and a local shell tab are no pty", async () => {
      for (const o of [{ owner: 'other' as const }, { permission: 'read-only' as const }, { surface: 'mcp' as const }]) {
        const s = await shellRig(o)
        await eventually(() => expect(of(s.frames, 'sub-error')).toHaveLength(1))
        expect(of(s.frames, 'sub-error')[0]).toMatchObject({ code: 'RUNTIME_NOT_FOUND' })
        expect(of(s.frames, 'subscribed')).toEqual([])
      }
      // The person's own shell tab on this machine stays out of reach, for a full-control person too
      const s = await shellRig()
      s.frames.length = 0
      s.send({ t: 'subscribe', conn: 'c1', sub: 's2', pty: 'shell' })
      await eventually(() => expect(of(s.frames, 'sub-error')).toHaveLength(1))
      expect(of(s.frames, 'sub-error')[0]).toMatchObject({ code: 'RUNTIME_NOT_FOUND' })
    })
  })

  // Server runs design §5.5: a run the server started for its paired computers is theirs to watch, a read-only person's
  // too; an agent's controller gets no pty, nor does anyone get the app's own runs (a check, a run of the server's app)
  describe('a server run', () => {
    const runRig = async (o: { permission?: 'read-only' | 'full-control'; surface?: 'desktop' | 'mcp'; kind?: 'server-run' | 'run' } = {}) => {
      const p = ptyRig()
      const s = await setup({ ptys: p.registry })
      const c = await s.pairClient(o.permission ?? 'full-control')
      p.registry.open({ id: 'run-pty', file: 'sh', args: ['-c', 'npm test'], opts: { cwd: '/srv/repo', cols: 80, rows: 24, env: {} }, meta: { kind: o.kind ?? 'server-run', id: 'run_1', restore: { projectId: 'p1', by: 'someone-else' } } })
      s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token), client: { surface: o.surface ?? 'desktop' } })
      await s.settle()
      s.frames.length = 0
      s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'run-pty' })
      return s
    }
    it('a person paired read-only may subscribe to a server-run pty', async () => {
      const s = await runRig({ permission: 'read-only' })
      await eventually(() => expect(of(s.frames, 'subscribed')).toHaveLength(1))
      expect(of(s.frames, 'sub-error')).toEqual([])
    })
    it('an agent controller may not subscribe to a server-run pty', async () => {
      const s = await runRig({ surface: 'mcp' })
      await eventually(() => expect(of(s.frames, 'sub-error')).toHaveLength(1))
      expect(of(s.frames, 'sub-error')[0]).toMatchObject({ code: 'RUNTIME_NOT_FOUND' })
    })
    it('a run pty (a check or a server app run) stays refused', async () => {
      const s = await runRig({ kind: 'run' })
      await eventually(() => expect(of(s.frames, 'sub-error')).toHaveLength(1))
      expect(of(s.frames, 'sub-error')[0]).toMatchObject({ code: 'RUNTIME_NOT_FOUND' })
    })
  })

  it('the 65th subscription on one connection is RUNTIME_BUSY', async () => {
    const s = await ready()
    for (let i = 0; i < SUBS_PER_CONN + 1; i++) s.send({ t: 'subscribe', conn: 'c1', sub: `s${i}`, pty: 'p1' })
    await eventually(() => expect(of(s.frames, 'subscribed')).toHaveLength(SUBS_PER_CONN))
    expect(of(s.frames, 'sub-error').map((f) => f.code)).toEqual(['RUNTIME_BUSY'])
  })

  it('unsubscribe and a closed connection stop the output', async () => {
    const s = await ready()
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1' })
    await eventually(() => expect(of(s.frames, 'checkpoint')).toHaveLength(1))
    s.send({ t: 'unsubscribe', conn: 'c1', sub: 's1' })
    s.send({ t: 'subscribe', conn: 'c1', sub: 's2', pty: 'p1' })
    await eventually(() => expect(of(s.frames, 'checkpoint')).toHaveLength(2))
    s.send({ t: 'conn-closed', conn: 'c1' })
    await s.settle()
    s.frames.length = 0
    s.emit('nobody')
    await s.settle()
    expect(of(s.frames, 'pty-out')).toEqual([])
  })

  it('an overflow ends the stream with output-gap, and nothing more is sent on it', async () => {
    // A slow Gateway: each line takes a while to be taken, so the stream backs up past its budget, and the gap (a
    // control line) still goes out once the link drains.
    const out = new Writable({ highWaterMark: 1, write: (_c, _e, cb) => void setTimeout(cb, 20) })
    const p = ptyRig()
    const s = await setup({ ptys: p.registry, output: out, streamPerKey: 64 })
    const frames: Array<Record<string, unknown>> = []
    const write = out.write.bind(out)
    out.write = ((chunk: string, ...rest: unknown[]) => {
      String(chunk).split(String.fromCharCode(10)).filter(Boolean).forEach((l) => frames.push(JSON.parse(l)))
      return (write as (c: string, ...r: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof out.write
    const c = await s.pairClient('read-only')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1' })
    await s.settle()
    for (let i = 0; i < 20; i++) p.emit(`chunk ${i} ${'x'.repeat(40)}`)
    await eventually(() => expect(frames.some((f) => f.t === 'output-gap' && f.sub === 's1')).toBe(true))
    const gap = frames.findIndex((f) => f.t === 'output-gap' && f.sub === 's1')
    p.emit('after the gap')
    await new Promise((r) => setTimeout(r, 100))
    expect(frames.slice(gap).some((f) => f.t === 'pty-out' && JSON.stringify(f).includes('after the gap'))).toBe(false)
  })

  // Phase 8 review M5: a terminal that cannot catch up with the output is not "no such pty": the stream ends with a gap
  // and the controller subscribes again.
  it('a replay that stays behind the output ends the stream with output-gap, never RUNTIME_NOT_FOUND', async () => {
    const ptys = { bootId: 'b', onEvent: () => () => {}, replayFrom: async () => 'behind' as const, metaOf: () => ({ kind: 'session' }) }
    const s = await setup({ ptys: ptys as never })
    const c = await s.pairClient('read-only')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1' })
    await s.settle()
    expect(of(s.frames, 'sub-error')).toEqual([])
    expect(of(s.frames, 'output-gap')).toMatchObject([{ sub: 's1', code: 'OUTPUT_GAP' }])
  })

  // Phase 8 review M6: what arrives while a replay is computed is held, within the stream's budget; past it the stream
  // ends with a gap rather than holding without bound.
  it('output held during a slow replay past the stream budget ends the stream with output-gap', async () => {
    let tell: (id: string, e: { seq: number; kind: 'data'; data: string }) => void = () => {}
    let finish: (v: unknown) => void = () => {}
    const ptys = {
      bootId: 'b',
      onEvent: (cb: typeof tell) => ((tell = cb), () => {}),
      replayFrom: () => new Promise((r) => (finish = r)),
      metaOf: () => ({ kind: 'session' })
    }
    const s = await setup({ ptys: ptys as never, streamPerKey: 1_000 })
    const c = await s.pairClient('read-only')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1' })
    await s.settle()
    for (let seq = 1; seq <= 10; seq++) tell('p1', { seq, kind: 'data', data: 'x'.repeat(200) })
    finish({ gap: null, checkpoint: null, events: [] })
    await s.settle()
    expect(of(s.frames, 'output-gap')).toMatchObject([{ sub: 's1' }])
    expect(of(s.frames, 'pty-out')).toEqual([])
  })

  // Final review M5 (terminal size follows the side that typed last): a controller that closed its tab, or whose
  // connection went, gives the pty's size back after a grace; one that comes back within it keeps the size.
  it('a controller that stops watching a pty gives its size back after a grace, unless it comes back', async () => {
    const p = ptyRig()
    const s = await setup({ ptys: p.registry, releaseGraceMs: 40 })
    const c = await s.pairClient('full-control')
    s.send({ t: 'auth', conn: 'c1', tokenHash: sha256Base64url(c.token) })
    await s.settle()
    const side = `controller:${c.clientId}`
    p.registry.resizeFor('p1', side, 90, 20, { free: true })
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1' })
    await eventually(() => expect(of(s.frames, 'checkpoint')).toHaveLength(1))
    s.send({ t: 'unsubscribe', conn: 'c1', sub: 's1' })
    await s.settle()
    s.send({ t: 'subscribe', conn: 'c1', sub: 's2', pty: 'p1' })
    await new Promise((r) => setTimeout(r, 80))
    expect(p.registry.ownerOf('p1')).toBe(side)
    s.send({ t: 'conn-closed', conn: 'c1' })
    await eventually(() => expect(p.registry.ownerOf('p1')).toBeNull())
  })

  // Phase 8 review M9: a revoked connection streams nothing more, without waiting for the Gateway to report it closed.
  it('closeConns drops that connection’s subscriptions at once', async () => {
    const s = await ready()
    s.send({ t: 'subscribe', conn: 'c1', sub: 's1', pty: 'p1' })
    await eventually(() => expect(of(s.frames, 'checkpoint')).toHaveLength(1))
    s.link.closeConns([{ linkGen: 1, conn: 'c1' }])
    s.frames.length = 0
    s.emit('after the revocation')
    await s.settle()
    expect(of(s.frames, 'pty-out')).toEqual([])
  })
})

// Mobile M1 design §6, §7: the phones beside the paired computers, on the same link.
describe('phones on the link', () => {
  const PIN = 'ZQ1f-5xjgnHwr3vC1fykicEjRqP6ffNA9FF1asvzWPM'
  const one = { min: 1, max: 1 }
  const HI = { t: 'phone-hello', protocol: one }
  const link = async (over: Parameters<typeof setup>[0] = {}) => {
    const phones = createPhoneRegistry({ fingerprint: () => PIN })
    const s = await setup({ phones, ...over })
    const p = makePhone()
    const offer = (): { id: string; offer: string } => {
      const o = phones.offer()
      if ('error' in o) throw new Error(o.error)
      return o
    }
    const asks = (conn: string, o: string): void =>
      s.send({ t: 'phone-pair', conn, offer: o, key: p.key, name: 'Pixel', signature: p.signed(phonePairText({ fingerprint: PIN, offer: o, key: p.key })), protocol: one })
    const pair = async (): Promise<string> => {
      const o = offer()
      asks('pairing', o.offer)
      await s.settle()
      const st = phones.offerState(o.id)
      if (st.state !== 'asked') throw new Error(st.state)
      const r = await phones.answer({ id: o.id, digits: st.digits, accept: true, grant: { actions: ['reply'], projects: ['p1'], namesOnly: false } })
      if (!r.ok || r.phone === null) throw new Error('not paired')
      await s.settle()
      return r.phone
    }
    const signIn = async (conn: string, device: string): Promise<Record<string, unknown> | undefined> => {
      s.send({ ...HI, conn, device })
      await s.settle()
      const c = s.frames.filter((f) => f.conn === conn).at(-1) as { frame: { t: string; nonce: string } }
      if (c.frame.t !== 'phone-challenge') return c
      s.send({ t: 'phone-proof', conn, signature: p.signed(phoneAuthText({ fingerprint: PIN, device, nonce: c.frame.nonce })), client: {} })
      await s.settle()
      return s.frames.filter((f) => f.conn === conn).at(-1)
    }
    return { ...s, phones, p, offer, asks, pair, signIn }
  }

  it('a phone asks, waits, is paired, signs in with its grant and calls as itself', async () => {
    const s = await link()
    const id = await s.pair()
    expect(s.frames).toEqual([
      { t: 'phone', conn: 'pairing', then: 'wait', frame: { t: 'phone-waiting', ms: 120_000, displayName: 'd', platform: 'win32' } },
      { t: 'phone', conn: 'pairing', then: 'close', frame: { t: 'phone-paired', device: id, runtimeId: 'rt', displayName: 'd', grant: { actions: ['reply'], projects: ['p1'], namesOnly: false } } }
    ])
    const ready = await s.signIn('c1', id)
    expect(ready).toEqual({
      t: 'phone', conn: 'c1', then: 'ready',
      frame: {
        t: 'phone-ready', protocol: 1, runtimeId: 'rt', displayName: 'd', version: '9.9.9', bootId: 'b', platform: 'win32', serverTime: expect.any(String),
        device: { id, name: 'Pixel' }, grant: { actions: ['reply'], projects: ['p1'], namesOnly: false },
        // Where else it finds this computer: one added since it was paired needs no new QR code
        addresses: ['192.168.0.10', '100.64.0.5']
      }
    })
    s.send({ t: 'call', conn: 'c1', id: '1', cmd: 'jobs-list', args: {}, request: 'r1' })
    await s.settle()
    expect(s.calls[0]).toMatchObject({ cmd: 'jobs-list', sessionId: '', request: 'r1', from: { role: 'controller', principal: { clientId: id, permission: 'read-only', kind: 'person', phone: { projects: ['p1'] } } } })
    expect(s.logs.join('\n')).not.toContain(s.p.key)
  })

  it('answers every way a pairing can fail with its own code', async () => {
    const s = await link()
    const why = async (conn: string): Promise<unknown> => {
      await s.settle()
      const f = s.frames.filter((x) => x.conn === conn).at(-1) as { then: string; frame: Record<string, unknown> }
      return f.then === 'close' ? f.frame.code : f.then
    }
    s.asks('a', 'AAECAwQFBgcICQoLDA0ODw')
    expect(await why('a')).toBe('PHONE_OFFER_ENDED')
    const o = s.offer()
    s.send({ t: 'phone-pair', conn: 'b', offer: o.offer, key: s.p.key, name: 'x', signature: 'MEUC', protocol: one })
    expect(await why('b')).toBe('PHONE_KEY')
    s.send({ t: 'phone-pair', conn: 'c', offer: o.offer, key: s.p.key, name: 'x', signature: 'MEUC', protocol: { min: 2, max: 3 } })
    expect(await why('c')).toBe('PHONE_PROTOCOL')
    s.asks('d', o.offer)
    expect(await why('d')).toBe('wait')
    s.asks('e', o.offer)
    expect(await why('e')).toBe('PHONE_OFFER_USED')
    const st = s.phones.offerState(o.id)
    await s.phones.answer({ id: o.id, digits: st.state === 'asked' ? st.digits : '', accept: false })
    expect(await why('d')).toBe('PHONE_REFUSED')
  })

  it('a phone that leaves while the person decides leaves nothing', async () => {
    const s = await link()
    const o = s.offer()
    s.asks('a', o.offer)
    await s.settle()
    s.send({ t: 'conn-closed', conn: 'a' })
    await s.settle()
    expect(s.phones.offerState(o.id)).toEqual({ state: 'left' })
    expect(s.frames).toHaveLength(1)
  })

  it('answers one thing to an unknown phone, a wrong signature and a removed phone, and names both ranges when none fits', async () => {
    const s = await link()
    const id = await s.pair()
    const refused = { t: 'phone-refused', code: 'PHONE_NOT_PAIRED' }
    expect(await s.signIn('a', 'ph_nobody')).toMatchObject({ then: 'close', frame: refused })
    s.send({ ...HI, conn: 'b', device: id })
    await s.settle()
    s.send({ t: 'phone-proof', conn: 'b', signature: 'MEUC', client: {} })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ conn: 'b', then: 'close', frame: refused })
    await s.phones.revoke(id)
    expect(await s.signIn('c', id)).toMatchObject({ then: 'close', frame: refused })
    s.send({ ...HI, conn: 'd', device: id, protocol: { min: 2, max: 9 } })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ conn: 'd', then: 'close', frame: { t: 'phone-refused', code: 'PHONE_PROTOCOL', protocol: { min: 1, max: 1 } } })
  })

  // Review Focus 1: a paired computer may read any session's terminal output; a phone reads a session as its conversation,
  // in the projects it was given, so this way past the command table is closed to it.
  it('streams no terminal to a phone, whatever it was allowed', async () => {
    const spawn = (): RegistryPty => ({ pid: 1, onData() {}, onExit() {}, write() {}, resize() {}, kill() {}, pause() {}, resume() {} })
    const ptys = new PtyRegistry({ spawn, log: () => {} })
    ptys.open({ id: 'p1', file: 'x', args: [], opts: { cwd: 'C:/x', cols: 80, rows: 24, env: {} }, meta: { kind: 'session', id: 's1' } as never })
    const s = await link({ ptys })
    const id = await s.pair()
    await s.phones.set(id, { grant: { actions: ['reply', 'approve', 'control', 'start'], projects: ['p1'], namesOnly: false } })
    await s.signIn('c1', id)
    s.send({ t: 'subscribe', conn: 'c1', sub: 's', pty: 'p1' })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ t: 'sub-error', sub: 's', code: 'RUNTIME_NOT_FOUND' })
  })

  it('has a switch for phones and one for computers', async () => {
    const on = { phones: true, computers: true }
    const s = await link({ on })
    const id = await s.pair()
    const pc = await s.pairClient()
    on.phones = false
    expect(await s.signIn('a', id)).toMatchObject({ then: 'close', frame: { code: 'PHONE_OFF' } })
    s.asks('b', s.offer().offer)
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ conn: 'b', then: 'close', frame: { code: 'PHONE_OFF' } })
    s.send({ t: 'auth', conn: 'c', tokenHash: sha256Base64url(pc.token) })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ t: 'authed', conn: 'c', ok: true })

    on.phones = true
    on.computers = false
    s.send({ t: 'auth', conn: 'd', tokenHash: sha256Base64url(pc.token) })
    await s.settle()
    // Off is not "no longer paired": a computer told that would stop trying, and stay away once it is on again
    expect(s.frames.at(-1)).toEqual({ t: 'authed', conn: 'd', ok: false, code: 'RUNTIME_OFFLINE' })
    s.send({ t: 'redeem', conn: 'e', code: s.controllers.createPairing({ permission: 'full-control' }).code, name: 'x' })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ t: 'redeemed', conn: 'e', ok: false })
    expect((await s.signIn('f', id))?.then).toBe('ready')
  })

  // To be told it is not paired is final for a phone: it would forget a pairing that is still in the file
  it('does not call a phone unpaired while the file of the paired ones cannot be read', async () => {
    let read: Promise<never[]> = Promise.reject(new Error('EBUSY'))
    const phones = createPhoneRegistry({ fingerprint: () => PIN, records: { load: () => read, save: async () => {} } })
    await phones.load().catch(() => {})
    const s = await setup({ phones })
    s.send({ ...HI, conn: 'a', device: 'ph_1' })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ conn: 'a', then: 'close', frame: { t: 'phone-refused', code: 'PHONE_FAILED' } })
    read = Promise.resolve([])
    await phones.load()
    s.send({ ...HI, conn: 'b', device: 'ph_1' })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ conn: 'b', then: 'prove' })
  })

  it('knows no phone at all on a Host that keeps none', async () => {
    const s = await setup()
    s.send({ ...HI, conn: 'a', device: 'ph_1' })
    await s.settle()
    expect(s.frames).toEqual([{ t: 'phone', conn: 'a', then: 'close', frame: { t: 'phone-refused', code: 'PHONE_OFF' } }])
  })

  it('has one connection of a phone, the last that signed in, and runs nothing that comes on the one before', async () => {
    const ran: string[] = []
    const s = await link({ orch: async (c) => (ran.push(c.cmd), { status: 200, body: {} }) })
    const id = await s.pair()
    await s.signIn('old', id)
    expect((await s.signIn('new', id))?.then).toBe('ready')
    expect(s.frames.filter((f) => f.t === 'close-conn')).toEqual([{ t: 'close-conn', conn: 'old', code: 'PHONE_SIGNED_IN_AGAIN' }])
    s.send({ t: 'call', conn: 'old', id: '1', cmd: 'sessions-send', args: { id: 's1', text: 'late' }, request: 'req_1' })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ t: 'result', conn: 'old', id: '1', status: 401 })
    s.send({ t: 'conn-closed', conn: 'old' })
    s.send({ t: 'call', conn: 'new', id: '1', cmd: 'jobs-list', args: {} })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ t: 'result', conn: 'new', id: '1', status: 200 })
    expect(ran).toEqual(['jobs-list'])
  })

  // As with the file that cannot be read: "not paired" is final, and a phone that was held still may sign too late
  it('does not call a phone unpaired for a signature that answers nothing', async () => {
    const s = await link()
    await s.pair()
    s.send({ t: 'phone-proof', conn: 'a', signature: 'MEUC', client: {} })
    await s.settle()
    expect(s.frames.at(-1)).toMatchObject({ conn: 'a', then: 'close', frame: { t: 'phone-refused', code: 'PHONE_FAILED' } })
  })

  // Review Focus 3: what was asked under the old grant is not answered under the new one.
  it('sends no answer to a call that was running when the phone was removed or its grant changed', async () => {
    const held: Array<() => void> = []
    const s = await link({ orch: () => new Promise((res) => held.push(() => res({ status: 200, body: { jobs: ['x'] } }))) })
    const id = await s.pair()
    await s.signIn('c1', id)
    s.send({ t: 'call', conn: 'c1', id: '1', cmd: 'jobs-list', args: {} })
    await s.settle()
    const { conns } = await s.phones.set(id, { grant: { actions: [], projects: ['p2'], namesOnly: true } })
    s.link.closeConns(conns, 'PHONE_GRANT_CHANGED')
    held[0]()
    await s.settle()
    expect(s.frames.at(-1)).toEqual({ t: 'close-conn', conn: 'c1', code: 'PHONE_GRANT_CHANGED' })
    expect(s.frames.filter((f) => f.t === 'result')).toEqual([])
  })

  // Mobile M1 design §8: which phone, which command, which target, what came of it. Never a text.
  it('writes one line for each change a phone asked for, also when its answer reaches nobody', async () => {
    const held: Array<() => void> = []
    const s = await link({
      orch: async (c) => {
        if (c.cmd === 'runs-stop') await new Promise<void>((res) => held.push(res))
        return c.args.id === 'gone' ? { status: 404, body: { code: 'NOT_FOUND', error: 'SECRET' } } : { status: 200, body: { said: 'SECRET' } }
      }
    })
    const id = await s.pair()
    await s.signIn('c1', id)
    s.logs.length = 0
    s.send({ t: 'call', conn: 'c1', id: '1', cmd: 'jobs-list', args: {} })
    s.send({ t: 'call', conn: 'c1', id: '2', cmd: 'sessions-send', args: { id: 'term_1', text: 'SECRET' } })
    s.send({ t: 'call', conn: 'c1', id: '3', cmd: 'sessions-create', args: { project: 'p1', prompt: 'SECRET' } })
    s.send({ t: 'call', conn: 'c1', id: '4', cmd: 'questions-answer', args: { id: 'gone', answer: 'SECRET' } })
    s.send({ t: 'call', conn: 'c1', id: '5', cmd: 'runs-stop', args: { id: 'run\n1' } })
    await s.settle()
    await s.phones.revoke(id)
    held[0]()
    await s.settle()
    expect(s.logs.filter((l) => !l.includes('removed'))).toEqual([
      `phones: "Pixel" (${id}) sent sessions-send for "term_1": 200`,
      `phones: "Pixel" (${id}) sent sessions-create for "p1": 200`,
      `phones: "Pixel" (${id}) sent questions-answer for "gone": 404 NOT_FOUND`,
      `phones: "Pixel" (${id}) sent runs-stop for "run\\n1": 200`
    ])
    expect(s.logs.join('\n')).not.toContain('SECRET')
  })

  it('lets every phone of a link go with it', async () => {
    const s = await link()
    const id = await s.pair()
    await s.signIn('c1', id)
    s.link.detach()
    expect(s.phones.principalFor(1, 'c1')).toBeNull()
  })
})
