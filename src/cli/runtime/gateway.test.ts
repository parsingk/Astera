import { describe, it, expect, afterEach } from 'vitest'
import net from 'node:net'
import tls from 'node:tls'
import { PassThrough } from 'node:stream'
import { generateKeyPairSync } from 'node:crypto'
import { buildCertificate, certificatePem, spkiSha256 } from '../../core/remote/cert'
import { connectRuntime, type RuntimeLink } from '../../core/remote/client'
import { sha256Base64url } from '../../host/controllers'
import { chunksOf } from '../../core/remote/chunks'
import { callOn, dial, makePhone } from '../../host/phoneTestClient'
import { bindCode, GATEWAY_LIMITS, isLoopbackPeer, startGateway, type GatewayHandle, type GatewayLimits } from './gateway'

const identity = (() => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return {
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    certPem: certificatePem(buildCertificate({ privateKey, publicKey, runtimeId: 'rt_test', san: '127.0.0.1', now: new Date() })),
    spkiSha256: spkiSha256(publicKey)
  }
})()

const HELLO = {
  t: 'hello' as const,
  runtimeId: 'rt_test',
  displayName: 'test',
  asteraVersion: '9.9.9',
  hostProtocol: 4,
  gatewayProtocol: 1,
  bootId: 'b',
  platform: 'win32',
  pathStyle: 'windows' as const,
  permission: 'full-control' as const,
  capabilities: []
}

const open: Array<{ gw: GatewayHandle; links: RuntimeLink[] }> = []
afterEach(async () => {
  for (const o of open.splice(0)) {
    for (const l of o.links) l.close()
    await o.gw.close()
  }
})

/** A Gateway on 127.0.0.1:0 whose link is two in-memory streams, with a fake Host that records what reaches it. */
const start = async (
  limits: Partial<GatewayLimits> = {},
  host?: (f: Record<string, unknown>, reply: (m: unknown) => void) => void,
  now?: () => number,
  localPeer?: (address: string) => boolean
) => {
  const toHost = new PassThrough()
  const fromHost = new PassThrough()
  const seen: Array<Record<string, unknown>> = []
  const raw: string[] = []
  const reply = (m: unknown): void => void fromHost.write(`${JSON.stringify(m)}\n`)
  let buf = ''
  toHost.on('data', (d: Buffer) => {
    raw.push(d.toString())
    buf += d.toString()
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const f = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>
      buf = buf.slice(nl + 1)
      seen.push(f)
      if (host) host(f, reply)
      else if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: f.tokenHash === sha256Base64url('good-token'), hello: HELLO })
      else if (f.t === 'call') reply({ t: 'result', conn: f.conn, id: f.id, status: 200, body: { cmd: f.cmd } })
    }
  })
  const gw = await startGateway({ identity, listen: '127.0.0.1', port: 0, link: { input: fromHost, output: toHost }, limits, ...(now ? { now } : {}), ...(localPeer ? { localPeer } : {}) })
  if ('error' in gw) throw new Error(gw.error.message)
  const entry = { gw, links: [] as RuntimeLink[] }
  open.push(entry)
  const connect = async (o: { pin?: string; answerPings?: boolean } = {}) => {
    const l = await connectRuntime({ host: '127.0.0.1', port: gw.port, pin: o.pin ?? identity.spkiSha256, answerPings: o.answerPings })
    entry.links.push(l)
    return l
  }
  return { gw, seen, raw, reply, connect }
}

const until = async (ok: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('startGateway (remote runtime design §2.3, §3.1, §3.2)', () => {
  it('says it is ready on the link with its port and fingerprint', async () => {
    const g = await start()
    expect(g.seen[0]).toEqual({ t: 'gateway-ready', port: g.gw.port, address: '127.0.0.1', fingerprint: identity.spkiSha256 })
  })
  it('authenticates by hash: the token never crosses the link, and a good one gets the hello', async () => {
    const g = await start()
    const l = await g.connect()
    expect(await l.auth('good-token', { name: 'laptop', surface: 'cli' })).toMatchObject({ runtimeId: 'rt_test', permission: 'full-control' })
    expect(g.raw.join('')).not.toContain('good-token')
    expect(g.seen.find((f) => f.t === 'auth')).toMatchObject({ tokenHash: sha256Base64url('good-token') })
  })
  // Remote governance design §7.2: the Runtime classifies a controller by what its client said, so the Gateway passes it on.
  it('the Gateway forwards the controller’s client with the token hash', async () => {
    const g = await start()
    const l = await g.connect()
    await l.auth('good-token', { surface: 'cli', version: '1.5.0', agent: false })
    const line = g.raw.join('').split('\n').find((x) => x.includes('"t":"auth"'))!
    expect(JSON.parse(line)).toEqual({ t: 'auth', conn: expect.any(String), tokenHash: sha256Base64url('good-token'), client: { surface: 'cli', version: '1.5.0', agent: false } })
    expect(line).not.toContain('good-token')
  })
  it('closes a bad token with RUNTIME_AUTH_FAILED', async () => {
    const g = await start()
    const l = await g.connect()
    await expect(l.auth('bad', {})).rejects.toMatchObject({ code: 'RUNTIME_AUTH_FAILED' })
  })
  it('forwards calls with its own connection id and nothing a controller claimed (Review Focus 1)', async () => {
    const g = await start()
    const l = await g.connect()
    await l.auth('good-token', {})
    expect(await l.call('jobs-list', { status: 'running' })).toEqual({ status: 200, body: { cmd: 'jobs-list' } })
    const call = g.seen.find((f) => f.t === 'call')!
    expect(Object.keys(call).sort()).toEqual(['args', 'cmd', 'conn', 'id', 't'])
  })
  it('refuses a call before auth', async () => {
    const g = await start()
    const l = await g.connect()
    await expect(l.call('jobs-list', {})).rejects.toMatchObject({ code: 'RUNTIME_AUTH_FAILED' })
    expect(g.seen.some((f) => f.t === 'call')).toBe(false)
  })
  it('answers the call over the in-flight budget with RUNTIME_BUSY itself', async () => {
    const g = await start({ inFlight: 2 }, (f, reply) => {
      if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: true, hello: HELLO })
    })
    const l = await g.connect()
    await l.auth('t', {})
    void l.call('runs-follow', {}).catch(() => {})
    void l.call('runs-follow', {}).catch(() => {})
    await expect(l.call('jobs-list', {})).rejects.toMatchObject({ code: 'RUNTIME_BUSY' })
    expect(g.seen.filter((f) => f.t === 'call')).toHaveLength(2)
  })
  it('refuses a sign-in over the signed-in budget with RUNTIME_BUSY', async () => {
    const g = await start({ connections: 1 })
    const first = await g.connect()
    await first.auth('good-token', {})
    const second = await g.connect()
    await expect(second.auth('good-token', {})).rejects.toMatchObject({ code: 'RUNTIME_BUSY' })
  })
  // Security audit SEC-2: connections that had not signed in took the 16 controller slots, so anyone who could reach the
  // port held every paired controller off with sockets that said nothing, opened again each time they were closed.
  it('connections that have not signed in do not take a signed-in slot', async () => {
    const g = await start({ connections: 1, unauthedPerAddress: 8 })
    const idle = [await g.connect(), await g.connect(), await g.connect()]
    const mine = await g.connect()
    await expect(mine.auth('good-token', {})).resolves.toMatchObject({ runtimeId: 'rt_test' })
    expect(idle).toHaveLength(3)
  })
  it('an address holds at most unauthedPerAddress connections that have not signed in', async () => {
    const g = await start({}, undefined, undefined, () => false)
    await g.connect()
    await g.connect()
    const third = await g.connect()
    expect(await third.closed).toMatchObject({ code: 'RUNTIME_BUSY' })
  })
  it('passes on a busy answer from the Host as RUNTIME_BUSY', async () => {
    const g = await start({}, (f, reply) => {
      if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: false, code: 'RUNTIME_BUSY' })
    })
    const l = await g.connect()
    await expect(l.auth('t', {})).rejects.toMatchObject({ code: 'RUNTIME_BUSY' })
  })
  // Mobile M1 design §5: with only phones let in, the Gateway runs while Remote is off for computers. One that was told its
  // token is no good would give up for good (link.ts FINAL)
  it('says Remote is off as RUNTIME_OFFLINE, which a paired computer tries again after', async () => {
    const g = await start({}, (f, reply) => {
      if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: false, code: 'RUNTIME_OFFLINE' })
      if (f.t === 'redeem') reply({ t: 'redeemed', conn: f.conn, ok: false, reason: 'off' })
    })
    await expect((await g.connect()).auth('t', {})).rejects.toMatchObject({ code: 'RUNTIME_OFFLINE', message: expect.stringContaining('off') })
    await expect((await g.connect()).redeem('ABC', 'x', {})).rejects.toMatchObject({ code: 'RUNTIME_OFFLINE' })
  })
  it('closes a peer that never speaks, and frees its slot (Review Focus 5)', async () => {
    const g = await start({ connections: 1, firstFrameMs: 100 })
    const silent = await g.connect()
    expect(await silent.closed).toMatchObject({ code: 'REMOTE_TIMEOUT' })
    const next = await g.connect()
    await expect(next.auth('good-token', {})).resolves.toMatchObject({ runtimeId: 'rt_test' })
  })
  // Second pass RR-4: a redeeming connection was never announced, so its close never reached the Host and a pairing
  // the dropped controller would have taken was left on the Runtime.
  it('tells the Host when a connection closes while its pairing is being redeemed', async () => {
    const g = await start({}, () => {})
    const l = await g.connect()
    void l.redeem('CODE', 'laptop', {}).catch(() => {})
    await until(() => g.seen.some((f) => f.t === 'redeem'))
    const conn = g.seen.find((f) => f.t === 'redeem')!.conn
    l.close()
    await until(() => g.seen.some((f) => f.t === 'conn-closed' && f.conn === conn))
  })
  // Second pass RR-6: a Host that never answered an `auth` or a `redeem` held the connection open for good, the
  // controller's pings keeping it alive.
  it('closes a connection whose sign-in the Host does not answer in time', async () => {
    const g = await start({ answerMs: 100, pingMs: 30 }, () => {})
    const l = await g.connect()
    void l.auth('good-token', {}).catch(() => {})
    expect(await l.closed).toMatchObject({ code: 'REMOTE_TIMEOUT' })
  })
  it('closes a peer that stops answering pings', async () => {
    const g = await start({ pingMs: 40, silenceMs: 120 })
    const l = await g.connect({ answerPings: false })
    await l.auth('good-token', {})
    expect(await l.closed).toMatchObject({ code: 'REMOTE_TIMEOUT' })
  })
  it('limits pairing attempts per address without asking the Host', async () => {
    const g = await start({ redeemPerMinute: 2 }, (f, reply) => {
      if (f.t === 'redeem') reply({ t: 'redeemed', conn: f.conn, ok: false, reason: 'unknown' })
    })
    for (let i = 0; i < 2; i++) await expect((await g.connect()).redeem('WRONG', 'x', {})).rejects.toMatchObject({ code: 'RUNTIME_AUTH_FAILED' })
    await expect((await g.connect()).redeem('WRONG', 'x', {})).rejects.toMatchObject({ code: 'RUNTIME_BUSY' })
    expect(g.seen.filter((f) => f.t === 'redeem')).toHaveLength(2)
  })
  it('sends a large result as chunks the client puts back together', async () => {
    const big = 'é'.repeat(800 * 1024)
    const g = await start({}, (f, reply) => {
      if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: true, hello: HELLO })
      if (f.t === 'call') reply({ t: 'result', conn: f.conn, id: f.id, status: 200, body: { big } })
    })
    const l = await g.connect()
    await l.auth('t', {})
    expect(await l.call('state-get', {})).toEqual({ status: 200, body: { big } })
  })
  // Security audit SEC-1: the result went to the controller on the control lane, so a reply of 6 MiB or more passed the
  // connection's 8 MiB hard cap and the controller was cut off instead of answered.
  it('a 7 MiB result reaches the controller whole', async () => {
    const big = 'a'.repeat(7 << 20)
    const g = await start({}, (f, reply) => {
      if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: true, hello: HELLO })
      if (f.t === 'call')
        for (const c of chunksOf(`h${String(f.id)}`, JSON.stringify({ t: 'result', conn: f.conn, id: f.id, status: 200, body: { big } }))) reply({ ...c, conn: f.conn })
    })
    const l = await g.connect()
    await l.auth('t', {})
    expect(((await l.call('state-get', {})).body as { big: string }).big.length).toBe(7 << 20)
  })
  it('a result past the replies’ budget is answered RUNTIME_BUSY, and the connection stays', async () => {
    const big = 'b'.repeat(1 << 20)
    const g = await start({ replyPerConn: 1 << 20 }, (f, reply) => {
      if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: true, hello: HELLO })
      if (f.t === 'call')
        for (const c of chunksOf(`h${String(f.id)}`, JSON.stringify({ t: 'result', conn: f.conn, id: f.id, status: 200, body: { big } }))) reply({ ...c, conn: f.conn })
    })
    const l = await g.connect()
    await l.auth('t', {})
    await expect(l.call('state-get', {})).rejects.toMatchObject({ code: 'RUNTIME_BUSY' })
    expect(await l.call('jobs-list', {}).then(() => 'answered', (e: { code: string }) => e.code)).toBe('RUNTIME_BUSY')
  })
  // Final review I-1: results left the hard cap, and nothing replaced it. One paired controller that asked and never read
  // filled the replies' budget, and every other controller's answers were refused RUNTIME_BUSY until it was revoked.
  const bigHost = (f: Record<string, unknown>, reply: (m: unknown) => void): void => {
    if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: true, hello: HELLO })
    if (f.t !== 'call') return
    const body = f.cmd === 'state-get' ? { big: 'z'.repeat(4 << 20) } : { small: true }
    for (const c of chunksOf(`h${String(f.conn)}${String(f.id)}`, JSON.stringify({ t: 'result', conn: f.conn, id: f.id, status: 200, body }))) reply({ ...c, conn: f.conn })
  }
  /** A signed-in controller that asks and never reads what comes back. */
  const deaf = async (port: number, calls: number): Promise<tls.TLSSocket> => {
    const s = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false })
    s.on('error', () => {})
    await new Promise((r) => s.once('secureConnect', r))
    s.write(`${JSON.stringify({ t: 'auth', token: 't' })}\n`)
    await new Promise((r) => setTimeout(r, 50))
    s.pause()
    for (let i = 0; i < calls; i++) s.write(`${JSON.stringify({ t: 'call', id: `d${i}`, cmd: 'state-get', args: {} })}\n`)
    return s
  }
  it('a controller that fills the replies’ budget and reads nothing is closed, and the others are answered', async () => {
    const g = await start({ replyTotal: 8 << 20, replyPerConn: 64 << 20 }, bigHost)
    const d = await deaf(g.gw.port, 12)
    const l = await g.connect()
    await l.auth('t', {})
    await until(() => g.seen.filter((f) => f.t === 'call').length >= 12)
    // The kernel's socket buffers keep taking what the deaf one is sent after its last reply came in, and how much they
    // take differs by platform: on macOS enough to bring its queue under the budget's margin before the answered call's
    // reply is weighed (CI, 2026-11-27; replies smaller than the buffers fail the same way on Windows). So the deaf one is
    // asked again before each answered call, its replies arriving just ahead of that call's, until the buffers are full
    // and the budget closes it. A closing connection's calls are not passed on, which ends the loop too.
    let asked = 12
    for (let round = 0; round < 20 && !g.seen.some((f) => f.t === 'conn-closed'); round++) {
      if (round > 0) {
        for (let i = 0; i < 2; i++) d.write(`${JSON.stringify({ t: 'call', id: `t${round}-${i}`, cmd: 'state-get', args: {} })}
`)
        asked += 2
        const passedOn = await until(() => g.seen.filter((f) => f.t === 'call').length >= asked, 1000).then(() => true, () => false)
        if (!passedOn) break
      }
      expect(((await l.call('state-get', {})).body as { big: string }).big.length).toBe(4 << 20)
      asked += 1
    }
    // The Gateway closed the deaf one (a paused socket hears no close of its own): the Host was told.
    await until(() => g.seen.some((f) => f.t === 'conn-closed'), 5000)
    d.destroy()
  }, 60_000)
  it('a connection whose output has not moved for silenceMs is closed, though it still pings', async () => {
    const g = await start({ pingMs: 50, silenceMs: 400 }, bigHost)
    const d = await deaf(g.gw.port, 4)
    const pinging = setInterval(() => d.write(`${JSON.stringify({ t: 'ping' })}\n`), 50)
    await until(() => g.seen.some((f) => f.t === 'conn-closed'), 5000)
    clearInterval(pinging)
    d.destroy()
  })
  // Final review I-2: a change that ran but whose answer could not be sent was refused RUNTIME_BUSY, which reads as
  // "not done": sent again under a new request id, it ran twice. A change is told its outcome is unknown instead.
  it('a refused answer to a change is RUNTIME_OUTCOME_UNKNOWN, to a read RUNTIME_BUSY', async () => {
    const g = await start({ replyPerConn: 1 << 20 }, (f, reply) => {
      if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: true, hello: HELLO })
      if (f.t === 'call')
        for (const c of chunksOf(`h${String(f.id)}`, JSON.stringify({ t: 'result', conn: f.conn, id: f.id, status: 200, body: { big: 'b'.repeat(1 << 20) } }))) reply({ ...c, conn: f.conn })
    })
    const l = await g.connect()
    await l.auth('t', {})
    await expect(l.call('jobs-create', {}, { request: 'req-1' })).rejects.toMatchObject({ code: 'RUNTIME_OUTCOME_UNKNOWN' })
    await expect(l.call('jobs-list', {})).rejects.toMatchObject({ code: 'RUNTIME_BUSY' })
  })
  // Final review M-2: replies now come in pieces between checkpoint pieces, and the Gateway held 16 unfinished replies
  // from its Host at most: 16 large checkpoints arriving at once pushed a reply out, and its call was never answered.
  it('a reply arriving among many unfinished checkpoints is still put together', async () => {
    const g = await start({}, (f, reply) => {
      if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: true, hello: HELLO })
      if (f.t !== 'call') return
      const rep = chunksOf('rep', JSON.stringify({ t: 'result', conn: f.conn, id: f.id, status: 200, body: { big: 'r'.repeat(1 << 20) } }))
      reply({ ...rep[0], conn: f.conn })
      for (let i = 0; i < 20; i++) reply({ ...chunksOf(`cp${i}`, 'c'.repeat(1 << 20))[0], conn: f.conn })
      for (const c of rep.slice(1)) reply({ ...c, conn: f.conn })
    })
    const l = await g.connect()
    await l.auth('t', {})
    expect(((await l.call('state-get', {})).body as { big: string }).big.length).toBe(1 << 20)
  })
  it('closes a connection the Host says to close, with the Host’s code, and tells the Host it closed', async () => {
    const g = await start()
    const l = await g.connect()
    await l.auth('good-token', {})
    const conn = g.seen.find((f) => f.t === 'auth')!.conn
    g.reply({ t: 'close-conn', conn, code: 'RUNTIME_AUTH_FAILED' })
    expect(await l.closed).toMatchObject({ code: 'RUNTIME_AUTH_FAILED' })
    await until(() => g.seen.some((f) => f.t === 'conn-closed' && f.conn === conn))
  })
  // Phase 3 minor: every bind failure has its code, not only a port in use.
  it('names each bind failure: in use, denied, and an address this machine does not have', () => {
    expect(bindCode(Object.assign(new Error('x'), { code: 'EADDRINUSE' }))).toBe('BIND_IN_USE')
    expect(bindCode(Object.assign(new Error('x'), { code: 'EACCES' }))).toBe('BIND_DENIED')
    expect(bindCode(Object.assign(new Error('x'), { code: 'EPERM' }))).toBe('BIND_DENIED')
    expect(bindCode(Object.assign(new Error('x'), { code: 'EADDRNOTAVAIL' }))).toBe('BIND_ADDRESS')
  })
  it('reports a port in use as gateway-failed BIND_IN_USE', async () => {
    const blocker = net.createServer()
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r))
    const port = (blocker.address() as net.AddressInfo).port
    const toHost = new PassThrough()
    const lines: string[] = []
    toHost.on('data', (d: Buffer) => lines.push(d.toString()))
    const gw = await startGateway({ identity, listen: '127.0.0.1', port, link: { input: new PassThrough(), output: toHost } })
    blocker.close()
    expect(gw).toMatchObject({ error: { code: 'BIND_IN_USE' } })
    expect(JSON.parse(lines.join(''))).toMatchObject({ t: 'gateway-failed', code: 'BIND_IN_USE' })
  })
})

describe('the Gateway before the handshake (Phase 3 review)', () => {
  it('drops a TCP peer that never finishes the TLS handshake after the first-frame time', async () => {
    const g = await start({ firstFrameMs: 150 })
    const raw = net.connect(g.gw.port, '127.0.0.1')
    raw.on('error', () => {})
    const closedAt = await new Promise<number>((resolve) => {
      const t0 = Date.now()
      raw.once('close', () => resolve(Date.now() - t0))
    })
    expect(closedAt).toBeLessThan(2000)
  })
  it('closes, as it stops, a peer that is still at its handshake, and does not wait for it', async () => {
    const g = await start()
    // One that says nothing yet, and one whose handshake would be done after the Gateway let go of everyone
    const silent = net.connect(g.gw.port, '127.0.0.1')
    await new Promise((r) => silent.once('connect', r))
    const late = tls.connect({ port: g.gw.port, host: '127.0.0.1', rejectUnauthorized: false })
    const gone = Promise.all([silent, late].map((s) => new Promise((r) => (s.on('error', () => {}), s.once('close', r)))))
    await new Promise((r) => late.once('connect', r))
    const at = Date.now()
    await g.gw.close()
    await gone
    expect(Date.now() - at).toBeLessThan(2_000)
  })

  it('an address holds at most perAddress open sockets, the handshake not yet done', async () => {
    const g = await start({ perAddress: 3 }, undefined, undefined, () => false)
    const raws = Array.from({ length: 4 }, () => {
      const s = net.connect(g.gw.port, '127.0.0.1')
      s.on('error', () => {})
      return s
    })
    const closed = await new Promise<number>((resolve) => {
      raws.forEach((s, i) => s.once('close', () => resolve(i)))
    })
    expect(closed).toBe(3)
    raws.forEach((s) => s.destroy())
  })
  it('leaves a connection that finished its handshake alone after that time', async () => {
    const g = await start({ firstFrameMs: 150 })
    const l = await g.connect()
    await l.auth('good-token', {})
    await new Promise((r) => setTimeout(r, 400))
    expect((await l.call('jobs-list', {})).status).toBe(200)
  })

  // Phase 3 minor: the per-address redeem record forgets an address whose attempts are all over a minute old.
  it('forgets the redeem attempts of an address once they are a minute old', async () => {
    let t = 1_000_000
    const g = await start({}, undefined, () => t)
    const c = await g.connect()
    void c.redeem('AAAAAAAAAA', 'x', {}).catch(() => {})
    await until(() => g.seen.some((f) => f.t === 'redeem'))
    expect(g.gw.stats().redeemAddresses).toBe(1)
    t += 61_000
    await g.connect()
    await until(() => g.gw.stats().redeemAddresses === 0)
  })
})

// Remote runtime design §3.7 and §3.1 (Phase 8): the Gateway forwards a connection's subscriptions to the Host and the
// Host's stream frames back to that connection alone, each connection with its own stream budget. A controller that
// stops reading loses only its own streams (OUTPUT_GAP), and the Host is told to stop sending them.
describe('the Gateway and pty subscriptions (Phase 8)', () => {
  /** A controller on a raw TLS socket: it sends frames as given and keeps every frame it receives. */
  const raw = async (port: number) => {
    const tls = await import('node:tls')
    const sock = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false })
    await new Promise((r) => sock.once('secureConnect', r))
    const got: Array<Record<string, unknown>> = []
    let buf = ''
    sock.setEncoding('utf8')
    sock.on('data', (d: string) => {
      buf += d
      let nl: number
      while ((nl = buf.indexOf(String.fromCharCode(10))) >= 0) {
        got.push(JSON.parse(buf.slice(0, nl)) as Record<string, unknown>)
        buf = buf.slice(nl + 1)
      }
    })
    sock.on('error', () => {})
    const send = (m: unknown): void => void sock.write(JSON.stringify(m) + String.fromCharCode(10))
    return { sock, got, send }
  }
  const hostThatStreams = () => {
    const subs: Array<Record<string, unknown>> = []
    let reply: (m: unknown) => void = () => {}
    const host = (f: Record<string, unknown>, r: (m: unknown) => void): void => {
      reply = r
      if (f.t === 'auth') r({ t: 'authed', conn: f.conn, ok: f.tokenHash === sha256Base64url('good-token'), hello: HELLO })
      if (f.t === 'subscribe' || f.t === 'unsubscribe') subs.push(f)
    }
    return { host, subs, reply: (m: unknown) => reply(m) }
  }

  it('forwards a subscription with its connection, and the Host frames back without it', async () => {
    const h = hostThatStreams()
    const g = await start({}, h.host)
    const c = await raw(g.gw.port)
    c.send({ t: 'auth', token: 'good-token', client: {} })
    await until(() => c.got.some((f) => f.t === 'hello'))
    c.send({ t: 'subscribe', sub: 's1', pty: 'p1', fromSeq: 3, bootId: 'b' })
    await until(() => h.subs.length === 1)
    const conn = h.subs[0].conn as string
    expect(h.subs[0]).toEqual({ t: 'subscribe', conn, sub: 's1', pty: 'p1', fromSeq: 3, bootId: 'b' })
    h.reply({ t: 'subscribed', conn, sub: 's1', pty: 'p1', bootId: 'b' })
    h.reply({ t: 'pty-out', conn, sub: 's1', events: [{ seq: 3, kind: 'data', data: 'hi' }] })
    h.reply({ t: 'output-gap', conn, sub: 's1', firstSeq: 4, lastSeq: 9, code: 'OUTPUT_GAP' })
    await until(() => c.got.some((f) => f.t === 'output-gap'))
    expect(c.got.filter((f) => f.t !== 'hello' && f.t !== 'ping')).toEqual([
      { t: 'subscribed', sub: 's1', pty: 'p1', bootId: 'b' },
      { t: 'pty-out', sub: 's1', events: [{ seq: 3, kind: 'data', data: 'hi' }] },
      { t: 'output-gap', sub: 's1', firstSeq: 4, lastSeq: 9, code: 'OUTPUT_GAP' }
    ])
    c.send({ t: 'unsubscribe', sub: 's1' })
    await until(() => h.subs.length === 2)
    expect(h.subs[1]).toEqual({ t: 'unsubscribe', conn, sub: 's1' })
    c.sock.destroy()
  })

  // Phase 8 review I3: a checkpoint is stream output: a large one never closes the connection as a control backlog would.
  it('a checkpoint larger than the connection queue reaches the controller, which stays connected', async () => {
    const h = hostThatStreams()
    const g = await start({ queuePerConn: 64 * 1024 }, h.host)
    const c = await raw(g.gw.port)
    c.send({ t: 'auth', token: 'good-token', client: {} })
    await until(() => c.got.some((f) => f.t === 'hello'))
    c.send({ t: 'subscribe', sub: 's1', pty: 'p1' })
    await until(() => h.subs.length === 1)
    const conn = h.subs[0].conn as string
    h.reply({ t: 'subscribed', conn, sub: 's1', pty: 'p1', bootId: 'b' })
    const state = 'z'.repeat(200 * 1024)
    h.reply({ t: 'checkpoint', conn, sub: 's1', checkpoint: { watermark: 3, cols: 80, rows: 24, state, pending: '' }, gap: { firstSeq: 1, lastSeq: 3 } })
    await until(() => c.got.some((f) => f.t === 'checkpoint'), 5_000)
    expect((c.got.find((f) => f.t === 'checkpoint') as { checkpoint: { state: string } }).checkpoint.state).toBe(state)
    expect(c.got.some((f) => f.t === 'closing')).toBe(false)
    expect(c.sock.destroyed).toBe(false)
    c.sock.destroy()
  })

  // Phase 8 review M8: stream output counts in the whole Gateway's budget too; past it the fullest connection goes.
  it('stream output past the Gateway total closes the connection holding the most', async () => {
    const h = hostThatStreams()
    const g = await start({ queuePerConn: 8 << 20, queueTotal: 512 * 1024 }, h.host)
    const c = await raw(g.gw.port)
    c.send({ t: 'auth', token: 'good-token', client: {} })
    await until(() => c.got.some((f) => f.t === 'hello'))
    c.send({ t: 'subscribe', sub: 's1', pty: 'p1' })
    await until(() => h.subs.length === 1)
    const conn = h.subs[0].conn as string
    h.reply({ t: 'subscribed', conn, sub: 's1', pty: 'p1', bootId: 'b' })
    c.sock.pause()
    const chunk = 'q'.repeat(32 * 1024)
    // More than the operating system buffers for a socket that is not read (tens of MB on Windows loopback).
    for (let seq = 1; seq <= 1500; seq++) {
      h.reply({ t: 'pty-out', conn, sub: 's1', events: [{ seq, kind: 'data', data: chunk }] })
      if (seq % 50 === 0) await new Promise((r) => setTimeout(r, 1))
    }
    c.sock.resume()
    // The connection goes (its `closing` frame waits behind the output already queued, so it may not be read before
    // the socket is ended). One stream past its own share would only end that stream and keep the connection.
    await until(() => c.sock.destroyed, 10_000)
    expect(c.got.some((f) => f.t === 'output-gap')).toBe(false)
    c.sock.destroy()
  }, 30_000)

  // Phase 8 review I5: output the Host wrote for an earlier stream under the same id, before it answered the new
  // subscription, is not forwarded: the Host's `subscribed` marks where the new stream starts.
  it('drops a subscription’s output until the Host answers it', async () => {
    const h = hostThatStreams()
    const g = await start({}, h.host)
    const c = await raw(g.gw.port)
    c.send({ t: 'auth', token: 'good-token', client: {} })
    await until(() => c.got.some((f) => f.t === 'hello'))
    c.send({ t: 'subscribe', sub: 's1', pty: 'p1' })
    await until(() => h.subs.length === 1)
    const conn = h.subs[0].conn as string
    h.reply({ t: 'pty-out', conn, sub: 's1', events: [{ seq: 9, kind: 'data', data: 'stale' }] })
    h.reply({ t: 'subscribed', conn, sub: 's1', pty: 'p1', bootId: 'b' })
    h.reply({ t: 'pty-out', conn, sub: 's1', events: [{ seq: 3, kind: 'data', data: 'fresh' }] })
    await until(() => c.got.some((f) => f.t === 'pty-out'))
    expect(c.got.filter((f) => f.t === 'pty-out').map((f) => (f.events as Array<{ data: string }>)[0].data)).toEqual(['fresh'])
    c.sock.destroy()
  })

  it('refuses a subscription before auth', async () => {
    const h = hostThatStreams()
    const g = await start({}, h.host)
    const c = await raw(g.gw.port)
    c.send({ t: 'subscribe', sub: 's1', pty: 'p1' })
    await until(() => c.got.some((f) => f.t === 'error'))
    expect(c.got.find((f) => f.t === 'error')).toMatchObject({ code: 'RUNTIME_AUTH_FAILED' })
    expect(h.subs).toEqual([])
    c.sock.destroy()
  })

  it('a controller that stops reading loses only its own stream, and the Host is told to stop it', async () => {
    const h = hostThatStreams()
    const g = await start({ queuePerConn: 256 * 1024 }, h.host)
    const slow = await raw(g.gw.port)
    const fast = await raw(g.gw.port)
    for (const c of [slow, fast]) c.send({ t: 'auth', token: 'good-token', client: {} })
    await until(() => slow.got.some((f) => f.t === 'hello') && fast.got.some((f) => f.t === 'hello'))
    slow.send({ t: 'subscribe', sub: 's', pty: 'p1' })
    fast.send({ t: 'subscribe', sub: 'f', pty: 'p1' })
    await until(() => h.subs.length === 2)
    const connOf = (sub: string) => h.subs.find((f) => f.sub === sub)?.conn as string
    // The Host answers each subscription first, as it does (gatewayLink.ts): output before that is an earlier stream's.
    for (const sub of ['s', 'f']) h.reply({ t: 'subscribed', conn: connOf(sub), sub, pty: 'p1', bootId: 'b' })
    slow.sock.pause()
    // Output as a busy pty makes it, in bursts the reading connection keeps up with: the stopped one falls behind by
    // more than its queue (and than what the operating system buffers for it), the reading one never does.
    const chunk = 'y'.repeat(32 * 1024)
    const n = 600
    for (let seq = 1; seq <= n; seq++) {
      h.reply({ t: 'pty-out', conn: connOf('s'), sub: 's', events: [{ seq, kind: 'data', data: chunk }] })
      h.reply({ t: 'pty-out', conn: connOf('f'), sub: 'f', events: [{ seq, kind: 'data', data: chunk }] })
      if (seq % 4 === 0) await new Promise((r) => setTimeout(r, 2))
    }
    await until(() => h.subs.some((f) => f.t === 'unsubscribe' && f.sub === 's'), 10_000)
    await until(() => fast.got.filter((f) => f.t === 'pty-out').length === n, 10_000)
    expect(fast.got.some((f) => f.t === 'output-gap')).toBe(false)
    slow.sock.resume()
    await until(() => slow.got.some((f) => f.t === 'output-gap' && f.sub === 's'), 10_000)
    slow.sock.destroy()
    fast.sock.destroy()
  }, 30_000)
})

// Managed SSH design §4b: every SSH controller reaches the Gateway from the server's own loopback
describe('gateway — loopback peers', () => {
  it('loopback peers are held to the overall limits, not the per-address ones', async () => {
    const g = await start({ unauthed: 8, perAddress: 2 })
    const a = await g.connect()
    const b = await g.connect()
    const c = await g.connect()
    await expect(c.auth('good-token', {})).resolves.toMatchObject({ runtimeId: 'rt_test' })
    await expect(a.auth('good-token', {})).resolves.toMatchObject({ runtimeId: 'rt_test' })
    await expect(b.auth('good-token', {})).resolves.toMatchObject({ runtimeId: 'rt_test' })
  })
  it('a peer on another computer is still held to the per-address limits', async () => {
    const g = await start({}, undefined, undefined, () => false)
    await g.connect()
    await g.connect()
    expect(await (await g.connect()).closed).toMatchObject({ code: 'RUNTIME_BUSY' })
  })
  it('knows a loopback address in every form a socket reports it', () => {
    for (const a of ['127.0.0.1', '127.5.6.7', '::1', '::ffff:127.0.0.1', '::FFFF:127.9.0.1']) expect(isLoopbackPeer(a), a).toBe(true)
    for (const a of ['10.0.0.2', '128.0.0.1', '::ffff:10.0.0.2', '::2', 'fe80::1', '1270.0.0.1', '?', '']) expect(isLoopbackPeer(a), a).toBe(false)
  })
})

// Mobile M1 design §6, §7: the Gateway passes a phone's frames on and keeps the order they may come in. The Host decides.
describe('a phone at the Gateway', () => {
  const PAIR = { t: 'phone-pair', offer: 'AAECAwQFBgcICQoLDA0ODw', key: 'MFkw', name: 'Pixel', signature: 'MEUC', protocol: { min: 1, max: 1 } }
  const HELLO_P = { t: 'phone-hello', device: 'ph_1', protocol: { min: 1, max: 1 } }
  const ready = { t: 'phone-ready', protocol: 1 }
  /** A Host that lets every phone in. */
  const lets = (f: Record<string, unknown>, reply: (m: unknown) => void): void => {
    if (f.t === 'phone-hello') reply({ t: 'phone', conn: f.conn, then: 'prove', frame: { t: 'phone-challenge', nonce: 'BwcH', protocol: 1 } })
    if (f.t === 'phone-proof') reply({ t: 'phone', conn: f.conn, then: 'ready', frame: ready })
    if (f.t === 'call') reply({ t: 'result', conn: f.conn, id: f.id, status: 200, body: { cmd: f.cmd } })
  }
  const signIn = async (port: number, over: { answerPings?: boolean } = {}) => {
    const c = await dial({ port, pin: identity.spkiSha256, ...over })
    c.send(HELLO_P)
    await c.next('phone-challenge')
    c.send({ t: 'phone-proof', signature: 'MEUC' })
    return { c, answer: await c.next('phone-ready', 'error') }
  }

  it('signs in by challenge and proof, and then calls', async () => {
    const g = await start({}, lets)
    const { c, answer } = await signIn(g.gw.port)
    expect(answer).toEqual(ready)
    expect(await callOn(c, 'jobs-list')).toEqual({ status: 200, body: { cmd: 'jobs-list' } })
    expect(g.seen.slice(1, 3)).toEqual([{ ...HELLO_P, conn: 'c1' }, { t: 'phone-proof', conn: 'c1', signature: 'MEUC', client: {} }])
    c.close()
    await until(() => g.seen.some((f) => f.t === 'conn-closed'))
  })
  it('takes no proof before a challenge, no call before the sign-in, and no second hello', async () => {
    const g = await start({}, (f, reply) => f.t !== 'phone-proof' && lets(f, reply))
    const tries: unknown[][] = [[{ t: 'phone-proof', signature: 'MEUC' }], [HELLO_P, { t: 'call', id: '1', cmd: 'jobs-list', args: {} }], [HELLO_P, HELLO_P], [HELLO_P, { t: 'auth', token: 'good-token', client: {} }]]
    for (const frames of tries) {
      const c = await dial({ port: g.gw.port, pin: identity.spkiSha256 })
      c.send(frames[0])
      if (frames[1]) {
        await c.next('phone-challenge')
        c.send(frames[1])
      }
      expect((await c.next('error'))?.code, JSON.stringify(frames)).toMatch(/REMOTE_BAD_FRAME|RUNTIME_AUTH_FAILED/)
      await c.closed
    }
    expect(g.seen.filter((f) => f.t === 'call' || f.t === 'auth')).toEqual([])
  })
  it('keeps a phone that waits for the person past the time a sign-in has, and passes the end on', async () => {
    const g = await start({ answerMs: 60, firstFrameMs: 60, pingMs: 20, silenceMs: 100 }, (f, reply) => {
      if (f.t !== 'phone-pair') return
      reply({ t: 'phone', conn: f.conn, then: 'wait', frame: { t: 'phone-waiting', ms: 120_000 } })
      setTimeout(() => reply({ t: 'phone', conn: f.conn, then: 'close', frame: { t: 'phone-paired', device: 'ph_1' } }), 300)
    })
    const c = await dial({ port: g.gw.port, pin: identity.spkiSha256 })
    c.send(PAIR)
    expect(await c.next('phone-waiting')).toEqual({ t: 'phone-waiting', ms: 120_000 })
    expect(await c.next('phone-paired', 'error')).toEqual({ t: 'phone-paired', device: 'ph_1' })
    expect(await c.next('closing')).toEqual({ t: 'closing', code: 'PAIRED' })
    await c.closed
  })
  it('lets a waiting phone that went silent go, and one that waited too long', async () => {
    const waits = (f: Record<string, unknown>, reply: (m: unknown) => void): void => {
      if (f.t === 'phone-pair') reply({ t: 'phone', conn: f.conn, then: 'wait', frame: { t: 'phone-waiting', ms: 120_000 } })
    }
    const quiet = await start({ pingMs: 20, silenceMs: 80 }, waits)
    const a = await dial({ port: quiet.gw.port, pin: identity.spkiSha256, answerPings: false })
    a.send(PAIR)
    expect((await a.next('error'))?.code).toBe('REMOTE_TIMEOUT')
    const long = await start({ phoneWaitMs: 80 }, waits)
    const b = await dial({ port: long.gw.port, pin: identity.spkiSha256 })
    b.send(PAIR)
    expect((await b.next('error'))?.code).toBe('REMOTE_TIMEOUT')
    await until(() => long.seen.some((f) => f.t === 'conn-closed'))
  })
  it('gives a phone no more time to sign the challenge than it has', async () => {
    const g = await start({ phoneProofMs: 60 }, lets)
    const c = await dial({ port: g.gw.port, pin: identity.spkiSha256 })
    c.send(HELLO_P)
    await c.next('phone-challenge')
    expect((await c.next('error'))?.code).toBe('REMOTE_TIMEOUT')
  })
  it('pings a phone at rest every four minutes and keeps it for ten, and one that wakes as before', async () => {
    expect([GATEWAY_LIMITS.restPingMs, GATEWAY_LIMITS.restSilenceMs]).toEqual([240_000, 600_000])
    const g = await start({ pingMs: 30, silenceMs: 100, restPingMs: 150, restSilenceMs: 60_000 }, lets)
    const { c } = await signIn(g.gw.port, { answerPings: false })
    c.send({ t: 'phone-rest', on: true })
    await callOn(c, 'jobs-list')
    const pings = (): number => c.frames.filter((f) => f.t === 'ping').length
    const before = pings()
    await new Promise((r) => setTimeout(r, 500))
    expect(pings() - before).toBeGreaterThanOrEqual(2)
    expect(pings() - before).toBeLessThanOrEqual(4)
    expect(c.frames.some((f) => f.t === 'error')).toBe(false)
    c.send({ t: 'phone-rest', on: false })
    expect((await c.next('error'))?.code).toBe('REMOTE_TIMEOUT')
    expect(g.seen.some((f) => f.t === 'phone-rest')).toBe(false)
  })
  it('lets a phone at rest go that has not been heard for too long', async () => {
    const g = await start({ pingMs: 30, silenceMs: 60_000, restPingMs: 30, restSilenceMs: 100 }, lets)
    const { c } = await signIn(g.gw.port, { answerPings: false })
    c.send({ t: 'phone-rest', on: true })
    expect((await c.next('error'))?.code).toBe('REMOTE_TIMEOUT')
  })
  it('takes rest from a phone that is signed in, and from nobody else', async () => {
    const g = await start({}, (f, reply) => (f.t === 'auth' ? reply({ t: 'authed', conn: f.conn, ok: true, hello: HELLO }) : f.t !== 'phone-proof' && lets(f, reply)))
    const tries: Array<{ first: unknown; answer: string }> = [
      { first: { t: 'auth', token: 'good-token', client: {} }, answer: 'hello' },
      { first: HELLO_P, answer: 'phone-challenge' }
    ]
    for (const t of tries) {
      const c = await dial({ port: g.gw.port, pin: identity.spkiSha256 })
      c.send(t.first)
      await c.next(t.answer)
      c.send({ t: 'phone-rest', on: true })
      expect((await c.next('error'))?.code, t.answer).toBe('REMOTE_BAD_FRAME')
      await c.closed
    }
  })
  it('says why the Host refused, and closes with it', async () => {
    const g = await start({}, (f, reply) => f.t === 'phone-hello' && reply({ t: 'phone', conn: f.conn, then: 'close', frame: { t: 'phone-refused', code: 'PHONE_PROTOCOL', protocol: { min: 1, max: 1 } } }))
    const c = await dial({ port: g.gw.port, pin: identity.spkiSha256 })
    c.send(HELLO_P)
    expect(await c.next('phone-refused')).toEqual({ t: 'phone-refused', code: 'PHONE_PROTOCOL', protocol: { min: 1, max: 1 } })
    expect(await c.next('closing')).toEqual({ t: 'closing', code: 'PHONE_PROTOCOL' })
  })
  it('counts phones that pair with the computers that do, and phones signed in with the computers signed in', async () => {
    const g = await start({ redeemPerMinute: 2, connections: 1 }, (f, reply) => {
      lets(f, reply)
      if (f.t === 'phone-pair') reply({ t: 'phone', conn: f.conn, then: 'close', frame: { t: 'phone-refused', code: 'PHONE_OFFER_ENDED' } })
      if (f.t === 'redeem') reply({ t: 'redeemed', conn: f.conn, ok: false, reason: 'unknown' })
      if (f.t === 'auth') reply({ t: 'authed', conn: f.conn, ok: true, hello: HELLO })
    })
    const tryPair = async (m: unknown): Promise<unknown> => {
      const c = await dial({ port: g.gw.port, pin: identity.spkiSha256 })
      c.send(m)
      const f = await c.next('phone-refused', 'error')
      await c.closed
      return f?.code
    }
    expect(await tryPair(PAIR)).toBe('PHONE_OFFER_ENDED')
    expect(await tryPair({ t: 'redeem', code: 'ABC', name: 'pc', client: {} })).toBe('RUNTIME_AUTH_FAILED')
    expect(await tryPair(PAIR)).toBe('RUNTIME_BUSY')
    const first = await signIn(g.gw.port)
    expect(first.answer?.t).toBe('phone-ready')
    expect((await signIn(g.gw.port)).answer).toMatchObject({ t: 'error', code: 'RUNTIME_BUSY' })
  })
  it('will not speak to a computer whose key is not the one in the QR code', async () => {
    const g = await start({}, lets)
    const p = makePhone()
    p.device = 'ph_1'
    p.computer = { port: g.gw.port, pin: 'A'.repeat(43) }
    await expect(p.signIn()).rejects.toThrow('different identity')
    expect(g.seen.filter((f) => f.t !== 'gateway-ready')).toEqual([])
  })
})

// Mobile M1 design §5: the computers' address, the phones' and 127.0.0.1, where the computers that come through SSH arrive,
// each by itself: one this computer has no more (a laptop on another network) does not take the others down
describe('the addresses a Gateway listens at', () => {
  // 192.0.2.1 is TEST-NET-1 (RFC 5737): never an address of this machine
  const NOT_HERE = '192.0.2.1'
  const at = async (listen: string, more: { port?: number; phones?: string[]; limits?: Partial<GatewayLimits> } = {}) => {
    const said: string[] = []
    const frames: Array<Record<string, unknown>> = []
    const toHost = new PassThrough()
    toHost.on('data', (d: Buffer) => {
      for (const line of d.toString().split('\n').filter(Boolean)) frames.push(JSON.parse(line) as Record<string, unknown>)
    })
    const gw = await startGateway({ identity, listen, port: 0, link: { input: new PassThrough(), output: toHost }, log: (m) => said.push(m), ...more })
    if ('error' in gw) throw new Error(gw.error.message)
    open.push({ gw, links: [] })
    return { gw, said, frames }
  }
  const reaches = async (host: string, port: number): Promise<boolean> => {
    try {
      const l = await connectRuntime({ host, port, pin: identity.spkiSha256 })
      l.close()
      return true
    } catch {
      return false
    }
  }
  const taken = async (address: string): Promise<{ port: number; free(): Promise<void> }> => {
    const s = net.createServer()
    await new Promise<void>((r) => s.listen(0, address, r))
    return { port: (s.address() as net.AddressInfo).port, free: () => new Promise((r) => void s.close(() => r())) }
  }
  // macOS answers only at 127.0.0.1 unless an alias is made by hand
  const elsewhere = it.skipIf(process.platform === 'darwin')

  elsewhere('answers at its address and at 127.0.0.1, on one port', async () => {
    const { gw, frames } = await at('127.0.0.2')
    expect(frames).toEqual([{ t: 'gateway-ready', port: gw.port, address: '127.0.0.2', fingerprint: identity.spkiSha256 }])
    expect(await reaches('127.0.0.2', gw.port)).toBe(true)
    expect(await reaches('127.0.0.1', gw.port)).toBe(true)
    await gw.close()
    expect(await reaches('127.0.0.1', gw.port)).toBe(false)
  })
  elsewhere('runs all the same when another program has that port at 127.0.0.1, and says so', async () => {
    const other = await taken('127.0.0.1')
    const { gw, said } = await at('127.0.0.2', { port: other.port })
    expect(await reaches('127.0.0.2', gw.port)).toBe(true)
    expect(said).toEqual([expect.stringContaining('127.0.0.1')])
    await other.free()
  })
  it('opens nothing more when it listens at 127.0.0.1 already', async () => {
    const { gw, said } = await at('127.0.0.1')
    expect(await reaches('127.0.0.1', gw.port)).toBe(true)
    expect(said).toEqual([])
  })
  it('goes on at 127.0.0.1 when its address is not this computer’s any more, and says which failed', async () => {
    const { gw, frames } = await at(NOT_HERE)
    expect(frames).toEqual([{ t: 'gateway-failed', code: 'BIND_ADDRESS', message: expect.any(String) }])
    expect(await reaches('127.0.0.1', gw.port)).toBe(true)
  })
  it('listens for phones at their addresses too, and says of each how that went', async () => {
    const { gw, frames } = await at('127.0.0.1', { phones: [NOT_HERE, '192.0.2.2'] })
    expect(frames).toEqual([
      { t: 'gateway-ready', port: gw.port, address: '127.0.0.1', fingerprint: identity.spkiSha256 },
      { t: 'gateway-phones-failed', address: NOT_HERE, code: 'BIND_ADDRESS', message: expect.any(String) },
      { t: 'gateway-phones-failed', address: '192.0.2.2', code: 'BIND_ADDRESS', message: expect.any(String) }
    ])
  })
  elsewhere('answers a phone at each of the phones’ addresses, and no computer', async () => {
    const { gw, frames } = await at('127.0.0.1', { phones: ['127.0.0.2', '127.0.0.3'] })
    for (const address of ['127.0.0.2', '127.0.0.3']) expect(frames).toContainEqual({ t: 'gateway-phones-ready', port: gw.port, address, fingerprint: identity.spkiSha256 })
    const said = async (host: string, m: unknown): Promise<unknown> => {
      const c = await dial({ host, port: gw.port, pin: identity.spkiSha256 })
      c.send(m)
      const f = await Promise.race([c.next('error'), new Promise((r) => setTimeout(() => r('asked'), 150))])
      c.close()
      return f === 'asked' ? f : (f as { code: string }).code
    }
    for (const m of [{ t: 'auth', token: 'good-token', client: {} }, { t: 'redeem', code: 'ABC', name: 'pc', client: {} }]) {
      expect(await said('127.0.0.2', m), m.t).toBe('RUNTIME_OFFLINE')
      expect(await said('127.0.0.3', m), m.t).toBe('RUNTIME_OFFLINE')
      expect(await said('127.0.0.1', m), m.t).toBe('asked')
    }
    expect(await said('127.0.0.2', { t: 'phone-hello', device: 'ph_1', protocol: { min: 1, max: 1 } })).toBe('asked')
    // Neither the token nor the code went on to the Host from there
    expect(frames.filter((f) => f.t === 'auth' || f.t === 'redeem')).toHaveLength(2)
  })
  elsewhere('tries an address that failed again, and says when it listens there', async () => {
    const other = await taken('127.0.0.2')
    const { gw, frames } = await at('127.0.0.2', { port: other.port, limits: { rebindMs: 30 } })
    await new Promise((r) => setTimeout(r, 120))
    // Said once, however often it fails the same way
    expect(frames).toEqual([{ t: 'gateway-failed', code: 'BIND_IN_USE', message: expect.any(String) }])
    await other.free()
    await until(() => frames.length === 2)
    expect(frames[1]).toMatchObject({ t: 'gateway-ready', port: gw.port, address: '127.0.0.2' })
    expect(await reaches('127.0.0.2', gw.port)).toBe(true)
  })
})
