import { describe, it, expect } from 'vitest'
import path from 'node:path'
import { openRemoteLink, RECONNECT_STEPS_MS, sshKnownHostsFile, targetOf, type RemoteTarget } from './link'
import type { RuntimeProfile } from '../runtimes/registry'
import { RemoteError, type CallReply, type RuntimeLink } from './client'
import type { HelloFrame } from './frames'

const target: RemoteTarget = { runtimeId: 'rt_a', address: '10.0.0.2', port: 47831, fingerprint: 'F'.repeat(43), token: 'tok' }
const hello = (over: Partial<HelloFrame> = {}): HelloFrame => ({
  t: 'hello', runtimeId: 'rt_a', displayName: 'Office', asteraVersion: '1.4.8', hostProtocol: 4, gatewayProtocol: 1, bootId: 'boot1',
  platform: 'win32', pathStyle: 'windows', permission: 'full-control', capabilities: [], ...over
})

type Sent = { cmd: string; args: Record<string, unknown>; o?: { request?: string; retry?: true } }
/** A scripted Runtime: each connection answers calls through `answer`, which may drop the connection instead. */
function fakeRuntime(o: {
  connectFails?: (n: number) => Error | null
  hello?: HelloFrame
  authFails?: RemoteError
  answer?: (s: Sent, conn: number) => CallReply | 'drop' | 'hang' | 'unsent' | RemoteError | { dropWith: string }
  connectHangs?: (n: number) => boolean
  authHangs?: boolean
}) {
  const sent: Array<Sent & { conn: number }> = []
  let conns = 0
  let auths = 0
  const connect = async (): Promise<RuntimeLink> => {
    const n = ++conns
    const fail = o.connectFails?.(n) ?? null
    if (fail) throw fail
    if (o.connectHangs?.(n)) await new Promise(() => {})
    let closeIt!: (v: { code?: string }) => void
    const closed = new Promise<{ code?: string }>((r) => (closeIt = r))
    let gone = false
    const waiting: Array<(e: Error) => void> = []
    const link: RuntimeLink = {
      auth: async () => {
        auths++
        if (o.authHangs) await new Promise(() => {})
        if (o.authFails) throw o.authFails
        return o.hello ?? hello()
      },
      redeem: async () => ({ clientId: 'c', token: 't' }),
      call: (cmd, args, co) =>
        new Promise((resolve, reject) => {
          if (gone) return reject(new RemoteError('RUNTIME_OFFLINE', 'closed'))
          const s = { cmd, args, ...(co ? { o: co } : {}) }
          sent.push({ ...s, conn: n })
          const a = o.answer ? o.answer(s, n) : { status: 200, body: { ok: true } }
          if (a === 'hang') return
          if (a === 'unsent') {
            gone = true
            reject(Object.assign(new RemoteError('RUNTIME_OFFLINE', 'the connection to the Runtime is closed'), { lost: true, unsent: true }))
            closeIt({})
            return
          }
          if (a === 'drop' || (typeof a === 'object' && 'dropWith' in a)) {
            gone = true
            const code = a === 'drop' ? 'RUNTIME_OFFLINE' : a.dropWith
            reject(Object.assign(new RemoteError(code, 'the connection to the Runtime closed'), { lost: true }))
            for (const w of waiting.splice(0)) w(new RemoteError('RUNTIME_OFFLINE', 'closed'))
            closeIt({})
            return
          }
          if (a instanceof RemoteError) return reject(a)
          resolve(a)
        }),
      close: () => {
        gone = true
        closeIt({})
      },
      closed
    }
    return link
  }
  return { connect, sent, conns: () => conns, auths: () => auths }
}

const fastLink = (rt: ReturnType<typeof fakeRuntime>, over: Partial<Parameters<typeof openRemoteLink>[0]> = {}) => {
  const sleeps: number[] = []
  let clock = 0
  const link = openRemoteLink({
    target,
    client: { surface: 'cli' },
    connect: rt.connect as never,
    sleep: async (ms) => {
      sleeps.push(ms)
      clock += ms
    },
    random: () => 0.5,
    now: () => clock,
    reconnectForMs: 60_000,
    ...over
  })
  return { link, sleeps, advance: (ms: number) => void (clock += ms) }
}

describe('openRemoteLink (remote runtime design §2.8, §3.9)', () => {
  it('signs in once at the first call and reuses the connection', async () => {
    const rt = fakeRuntime({})
    const { link } = fastLink(rt)
    expect(await link.call('jobs-list', {})).toEqual({ status: 200, body: { ok: true } })
    expect(await link.call('runs-list', {})).toEqual({ status: 200, body: { ok: true } })
    expect(rt.conns()).toBe(1)
    expect(rt.auths()).toBe(1)
    expect(link.hello()).toMatchObject({ runtimeId: 'rt_a', bootId: 'boot1' })
  })

  // Final review I-3: an MCP server keeps its link for its whole life, and one starts per agent session, so a few idle
  // sessions held a pairing's connections and the next was refused. An idle connection is closed, and opened again
  // when it is next needed.
  it('closes a connection idle for idleMs with no call and no stream, and opens one again when asked', async () => {
    const rt = fakeRuntime({})
    const { link } = fastLink(rt, { idleMs: 40 })
    await link.call('jobs-list', {})
    await new Promise((r) => setTimeout(r, 150))
    await link.call('jobs-list', {})
    expect(rt.conns()).toBe(2)
  })
  it('keeps a connection with a call still in flight', async () => {
    let first = true
    const rt = fakeRuntime({ answer: (s) => (s.cmd === 'runs-wait' && first ? ((first = false), 'hang') : { status: 200, body: {} }) })
    const { link } = fastLink(rt, { idleMs: 40 })
    void link.call('runs-wait', {}, { timeoutMs: 10_000 })
    await new Promise((r) => setTimeout(r, 150))
    await link.call('jobs-list', {})
    expect(rt.conns()).toBe(1)
  })
  it('refuses a Runtime of another remote protocol before any call, naming both', async () => {
    const rt = fakeRuntime({ hello: hello({ gatewayProtocol: 2 }) })
    const { link } = fastLink(rt)
    const r = await link.call('jobs-list', {})
    expect(r).toMatchObject({ code: 'RUNTIME_PROTOCOL_MISMATCH' })
    expect((r as RemoteError).message).toMatch(/2.*1|1.*2/)
    expect(rt.sent).toEqual([])
  })

  it('a different key is RUNTIME_IDENTITY_CHANGED, and is not retried', async () => {
    const rt = fakeRuntime({ connectFails: () => Object.assign(new Error('different identity'), { code: 'RUNTIME_IDENTITY_CHANGED' }) })
    const { link, sleeps } = fastLink(rt)
    expect(await link.call('jobs-list', {})).toMatchObject({ code: 'RUNTIME_IDENTITY_CHANGED' })
    expect(rt.conns()).toBe(1)
    expect(sleeps).toEqual([])
  })

  // Remote governance design §4.4: the same key under another id is a reinstalled Runtime, not the one paired.
  it('a hello naming another runtime id is RUNTIME_IDENTITY_CHANGED and is not retried', async () => {
    const rt = fakeRuntime({ hello: hello({ runtimeId: 'rt_b' }) })
    const { link, sleeps } = fastLink(rt)
    const r = await link.call('jobs-list', {})
    expect(r).toBeInstanceOf(RemoteError)
    expect(r).toMatchObject({ code: 'RUNTIME_IDENTITY_CHANGED' })
    expect((r as RemoteError).message).toBe(
      'the Runtime at 10.0.0.2:47831 says it is rt_b, and this computer paired rt_a; pair it again if it was reinstalled'
    )
    expect(rt.conns()).toBe(1)
    expect(rt.sent).toEqual([])
    expect(sleeps).toEqual([])
  })

  it('onHello hears each connection\'s hello once, after the checks', async () => {
    const heard: HelloFrame[] = []
    const rt = fakeRuntime({ answer: (_s, conn) => (conn === 1 ? 'drop' : { status: 200, body: [] }) })
    const { link } = fastLink(rt, { onHello: (h) => void heard.push(h) })
    expect(await link.call('jobs-list', {})).toEqual({ status: 200, body: [] })
    expect(rt.conns()).toBe(2)
    expect(heard).toHaveLength(2)
    expect(heard[0]).toMatchObject({ runtimeId: 'rt_a', asteraVersion: '1.4.8' })

    const none: HelloFrame[] = []
    const old = fakeRuntime({ hello: hello({ gatewayProtocol: 2 }) })
    await fastLink(old, { onHello: (h) => void none.push(h) }).link.call('jobs-list', {})
    const other = fakeRuntime({ hello: hello({ runtimeId: 'rt_b' }) })
    await fastLink(other, { onHello: (h) => void none.push(h) }).link.call('jobs-list', {})
    expect(none).toEqual([])
  })

  it('a revoked pairing is RUNTIME_AUTH_FAILED, and is not retried', async () => {
    const rt = fakeRuntime({ authFails: new RemoteError('RUNTIME_AUTH_FAILED', 'unknown token') })
    const { link } = fastLink(rt)
    expect(await link.call('jobs-list', {})).toMatchObject({ code: 'RUNTIME_AUTH_FAILED' })
    expect(rt.conns()).toBe(1)
  })

  it('a change whose connection drops is sent again with its request id and retry: true', async () => {
    const rt = fakeRuntime({ answer: (_s, conn) => (conn === 1 ? 'drop' : { status: 200, body: { id: 'job_1' }, replayed: true }) })
    const { link } = fastLink(rt)
    const r = await link.call('jobs-create', { cwd: 'C:/p' }, { request: 'req-1' })
    expect(r).toEqual({ status: 200, body: { id: 'job_1' }, replayed: true })
    expect(rt.sent.map((s) => ({ conn: s.conn, o: s.o }))).toEqual([
      { conn: 1, o: { request: 'req-1' } },
      { conn: 2, o: { request: 'req-1', retry: true } }
    ])
  })

  // R3 gap 3: a resend the person asked for is a retry from its first frame, and only to a Runtime that can answer one
  it('a change the caller marks as a retry carries retry: true from its first send', async () => {
    const rt = fakeRuntime({ hello: hello({ capabilities: ['remote.retry'] }) })
    const { link } = fastLink(rt)
    await link.call('jobs-create', { cwd: 'C:/p' }, { request: 'req-r', retry: true })
    expect(rt.sent.map((x) => x.o)).toEqual([{ request: 'req-r', retry: true }])
  })
  it('a retry to a Runtime that cannot answer one is refused before anything is sent', async () => {
    const rt = fakeRuntime({ hello: hello({ capabilities: [] }) })
    const { link } = fastLink(rt)
    const r = await link.call('jobs-create', { cwd: 'C:/p' }, { request: 'req-r', retry: true })
    expect(r).toMatchObject({ code: 'RUNTIME_CAPABILITY_MISSING' })
    expect(rt.sent).toEqual([])
  })

  it('a read whose connection drops is simply sent again, with no request id', async () => {
    const rt = fakeRuntime({ answer: (_s, conn) => (conn === 1 ? 'drop' : { status: 200, body: [] }) })
    const { link } = fastLink(rt)
    expect(await link.call('jobs-list', {})).toEqual({ status: 200, body: [] })
    expect(rt.sent.map((s) => s.o)).toEqual([undefined, undefined])
  })

  it('out of reconnect time: a change is RUNTIME_OUTCOME_UNKNOWN, a read RUNTIME_OFFLINE', async () => {
    const down = (n: number) => (n === 1 ? null : Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    const rt = fakeRuntime({ connectFails: down, answer: () => 'drop' })
    const { link } = fastLink(rt)
    const r = await link.call('jobs-run', { id: 'job_1' }, { request: 'req-2' })
    expect(r).toMatchObject({ code: 'RUNTIME_OUTCOME_UNKNOWN' })
    const rt2 = fakeRuntime({ connectFails: down, answer: () => 'drop' })
    expect(await fastLink(rt2).link.call('jobs-list', {})).toMatchObject({ code: 'RUNTIME_OFFLINE' })
  })

  it('a Runtime that never answered a change is RUNTIME_OFFLINE: nothing was sent', async () => {
    const rt = fakeRuntime({ connectFails: () => Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }) })
    const { link } = fastLink(rt)
    expect(await link.call('jobs-run', { id: 'job_1' }, { request: 'req-3' })).toMatchObject({ code: 'RUNTIME_OFFLINE' })
  })

  it('backs off 1 s, 2 s, 5 s, 10 s, then 30 s, with jitter around each', async () => {
    const rt = fakeRuntime({ connectFails: (n) => (n === 1 ? null : Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' })), answer: () => 'drop' })
    const jitters = [0, 0.99, 0.5, 0.25, 0.75, 0.5]
    let i = 0
    const { link, sleeps } = fastLink(rt, { random: () => jitters[i++ % jitters.length], reconnectForMs: 100_000 })
    await link.call('jobs-list', {})
    expect(sleeps.length).toBeGreaterThanOrEqual(5)
    sleeps.slice(0, 5).forEach((ms, k) => {
      const base = RECONNECT_STEPS_MS[k]
      expect(ms, `step ${k}`).toBeGreaterThanOrEqual(base * 0.5)
      expect(ms, `step ${k}`).toBeLessThanOrEqual(Math.min(base * 1.5, 30_000))
    })
  })

  it('a reply that does not come in time is REMOTE_TIMEOUT', async () => {
    const rt = fakeRuntime({ answer: () => 'hang' })
    const { link } = fastLink(rt, { sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))) })
    expect(await link.call('jobs-list', {}, { timeoutMs: 20 })).toMatchObject({ code: 'REMOTE_TIMEOUT' })
  })

  it("the Runtime's own refusal of a call is its answer, not a lost connection", async () => {
    const rt = fakeRuntime({ answer: () => new RemoteError('RUNTIME_BUSY', 'too many calls') })
    const { link } = fastLink(rt)
    expect(await link.call('jobs-list', {})).toMatchObject({ code: 'RUNTIME_BUSY' })
    expect(rt.sent).toHaveLength(1)
  })

  // Final review C1: a connection the Gateway closed with a code (busy, silent, bad frame) lost the call; it is not the
  // Runtime's answer to it.
  it('a change whose connection was closed with a code is sent again as a retry, not answered with that code', async () => {
    const rt = fakeRuntime({ answer: (_s, conn) => (conn === 1 ? { dropWith: 'RUNTIME_BUSY' } : { status: 200, body: { id: 'job_1' }, replayed: true }) })
    const { link } = fastLink(rt)
    expect(await link.call('jobs-run', { id: 'job_1' }, { request: 'req-9' })).toEqual({ status: 200, body: { id: 'job_1' }, replayed: true })
    expect(rt.sent.map((x) => x.o)).toEqual([{ request: 'req-9' }, { request: 'req-9', retry: true }])
  })

  it('a revocation that closes the connection mid-call is final', async () => {
    const rt = fakeRuntime({ answer: () => ({ dropWith: 'RUNTIME_AUTH_FAILED' }) })
    const { link } = fastLink(rt)
    expect(await link.call('jobs-run', { id: 'job_1' }, { request: 'req-10' })).toMatchObject({ code: 'RUNTIME_AUTH_FAILED' })
    expect(rt.conns()).toBe(1)
  })

  // Final review I1: the reconnect window starts at the loss, not at the call.
  it('a long call that drops late still gets its whole reconnect window', async () => {
    let h!: ReturnType<typeof fastLink>
    const rt = fakeRuntime({
      connectFails: (n) => (n === 2 ? Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }) : null),
      answer: (_s, conn) => {
        if (conn === 1) {
          h.advance(10 * 60_000)
          return 'drop'
        }
        return { status: 200, body: { merged: true } }
      }
    })
    h = fastLink(rt)
    expect(await h.link.call('run-merge', { run: 'r' }, { request: 'req-11' })).toEqual({ status: 200, body: { merged: true } })
  })

  // Final review I3: a Runtime that is not there says so at once, and a hung connect does not hang the call.
  it('a fresh call to a Runtime that cannot be reached is RUNTIME_OFFLINE at once, with no backoff', async () => {
    const rt = fakeRuntime({ connectFails: () => Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }) })
    const { link, sleeps } = fastLink(rt)
    expect(await link.call('jobs-list', {})).toMatchObject({ code: 'RUNTIME_OFFLINE' })
    expect(sleeps).toEqual([])
    expect(rt.conns()).toBe(1)
  })

  it('a connect that never completes is RUNTIME_OFFLINE after the connect timeout', async () => {
    const rt = fakeRuntime({ connectHangs: () => true })
    const { link } = fastLink(rt, { connectTimeoutMs: 20 })
    expect(await link.call('jobs-list', {})).toMatchObject({ code: 'RUNTIME_OFFLINE' })
  })

  // Second pass RR-8: one slow call closed the shared connection, resetting every terminal stream on it. A connection
  // that is really gone is the heartbeat's to find (client.ts: 45 s of silence).
  it('a reply timeout keeps the connection: the next call goes on the same one', async () => {
    let first = true
    const rt = fakeRuntime({
      answer: () => {
        if (first) {
          first = false
          return 'hang'
        }
        return { status: 200, body: [] }
      }
    })
    const { link } = fastLink(rt)
    expect(await link.call('runs-diff', {}, { timeoutMs: 20 })).toMatchObject({ code: 'REMOTE_TIMEOUT' })
    expect(await link.call('jobs-list', {})).toEqual({ status: 200, body: [] })
    expect(rt.conns()).toBe(1)
  })

  // Second pass RR-6: the sign-in had no deadline, so a Host that never answered `auth` held every call forever.
  it('a sign-in that never answers is RUNTIME_OFFLINE after the connect timeout', async () => {
    const rt = fakeRuntime({ authHangs: true })
    const { link } = fastLink(rt, { connectTimeoutMs: 20 })
    expect(await link.call('jobs-list', {})).toMatchObject({ code: 'RUNTIME_OFFLINE' })
  })

  // A retry that finds its own first attempt still running (409 with its request id) asks again until it is done.
  it('a retry answered "already running" waits and asks again, and gets the replay', async () => {
    let asks = 0
    const rt = fakeRuntime({
      answer: (_s, conn) => {
        if (conn === 1) return 'drop'
        asks++
        return asks < 3 ? { status: 409, body: { error: 'request req-12 is already running', requestId: 'req-12' } } : { status: 200, body: { id: 'job_1' }, replayed: true }
      }
    })
    const { link, sleeps } = fastLink(rt)
    expect(await link.call('run-merge', { run: 'r' }, { request: 'req-12' })).toEqual({ status: 200, body: { id: 'job_1' }, replayed: true })
    expect(sleeps.length).toBe(2)
    expect(rt.sent.slice(1).every((x) => x.o?.retry === true)).toBe(true)
  })

  // Phase 4 review M1: a change that never left (its connection was already gone) is sent as a first attempt again,
  // not as a retry the Runtime would answer with RUNTIME_OUTCOME_UNKNOWN.
  it('a change that was never written goes again as a first attempt', async () => {
    const rt = fakeRuntime({ answer: (_s, conn) => (conn === 1 ? 'unsent' : { status: 200, body: { id: 'job_1' } }) })
    const { link } = fastLink(rt)
    expect(await link.call('jobs-run', { id: 'job_1' }, { request: 'req-13' })).toEqual({ status: 200, body: { id: 'job_1' } })
    expect(rt.sent.map((x) => x.o)).toEqual([{ request: 'req-13' }, { request: 'req-13' }])
  })
})

describe('an SSH route on the target (managed SSH design §4)', () => {
  const profile = (over: Partial<RuntimeProfile> = {}): RuntimeProfile => ({
    runtimeId: 'rt_a', name: 'build-box', address: '127.0.0.1', port: 47831, fingerprint: 'F'.repeat(43),
    permission: 'full-control', createdAt: 'T', lastSeenAt: null, ...over
  })
  it("targetOf carries the route and Astera's known_hosts file", () => {
    const t = targetOf(profile({ ssh: { destination: 'build-box', remoteCommand: '/opt/a', hostKey: 'SHA256:k' } }), 'tok', '/p')
    expect(t).toEqual({
      runtimeId: 'rt_a', address: '127.0.0.1', port: 47831, fingerprint: 'F'.repeat(43), token: 'tok',
      ssh: { destination: 'build-box', remoteCommand: '/opt/a', hostKey: 'SHA256:k', knownHostsFile: path.join('/p', 'runtimes', 'ssh_known_hosts') }
    })
    expect(sshKnownHostsFile('/p')).toBe(path.join('/p', 'runtimes', 'ssh_known_hosts'))
  })
  it('targetOf leaves a direct profile without a route, and keeps an unreadable route as null', () => {
    expect('ssh' in targetOf(profile(), 'tok', '/p')).toBe(false)
    expect(targetOf(profile({ ssh: null }), 'tok', '/p').ssh).toBeNull()
  })
  it('a target whose route is null is refused without dialling', async () => {
    const rt = fakeRuntime({})
    const { link } = fastLink(rt, { target: { ...target, ssh: null } })
    const r = await link.call('jobs-list', {})
    expect(r).toBeInstanceOf(RemoteError)
    expect((r as RemoteError).code).toBe('RUNTIME_NOT_FOUND')
    expect((r as RemoteError).message).toContain('pair it again')
    expect(rt.conns()).toBe(0)
  })
  it('a target with a route passes it to connect', async () => {
    const seen: unknown[] = []
    const rt = fakeRuntime({})
    const ssh = { destination: 'build-box', knownHostsFile: '/p/runtimes/ssh_known_hosts' }
    const { link } = fastLink(rt, {
      target: { ...target, ssh },
      connect: ((o: unknown) => (seen.push(o), rt.connect())) as never
    })
    expect(await link.call('jobs-list', {})).toEqual({ status: 200, body: { ok: true } })
    expect(seen).toEqual([{ host: '10.0.0.2', port: 47831, pin: 'F'.repeat(43), ssh }])
  })
})

describe('SSH failures in the link (managed SSH design §4)', () => {
  it('a forward refused by the server is final, not retried', async () => {
    const refused = new RemoteError('RUNTIME_PERMISSION_DENIED', 'build-box does not allow TCP forwarding', { reason: 'ssh-forwarding-refused' })
    const rt = fakeRuntime({ connectFails: () => refused })
    const { link } = fastLink(rt)
    const r = await link.call('jobs-list', {})
    expect(r).toMatchObject({ code: 'RUNTIME_PERMISSION_DENIED', reason: 'ssh-forwarding-refused' })
    expect(rt.conns()).toBe(1)
  })
  it('a login refused over SSH is final too, and keeps its reason', async () => {
    const rt = fakeRuntime({ connectFails: () => new RemoteError('RUNTIME_AUTH_FAILED', 'build-box refused the SSH login', { reason: 'ssh-auth' }) })
    const { link } = fastLink(rt)
    expect(await link.call('jobs-list', {})).toMatchObject({ code: 'RUNTIME_AUTH_FAILED', reason: 'ssh-auth' })
    expect(rt.conns()).toBe(1)
  })
})

// Final review M3 (remote status design §7.8: nothing on this computer dials a Runtime it disconnected from). The CLI
// and the MCP server check the mark when a command starts; a call already in flight then lost its connection and
// dialled again for up to its whole reconnect window. The link asks before every dial.
describe('a link whose Runtime this computer disconnects from meanwhile', () => {
  const CUT = new RemoteError('RUNTIME_DISCONNECTED', 'Office is disconnected on this computer.')

  it('asks before each dial, not before each call', async () => {
    const rt = fakeRuntime({})
    let asked = 0
    const { link } = fastLink(rt, { mayDial: async () => (asked++, null) })
    await link.call('jobs-list', {})
    await link.call('jobs-list', {})
    expect([asked, rt.conns()]).toEqual([1, 1])
  })

  it('a read whose connection dropped does not dial again, and answers that the Runtime is disconnected', async () => {
    let cut = false
    const rt = fakeRuntime({ answer: (_s, conn) => (conn === 1 ? ((cut = true), 'drop') : { status: 200, body: {} }) })
    const { link, sleeps } = fastLink(rt, { mayDial: async () => (cut ? CUT : null) })
    const r = await link.call('jobs-wait', {})
    expect(r).toBeInstanceOf(RemoteError)
    expect((r as RemoteError).code).toBe('RUNTIME_DISCONNECTED')
    expect(rt.conns()).toBe(1)
    expect(sleeps).toEqual([])
  })

  it('a change that was sent keeps its request id for the person: its outcome is unknown, and nothing dials', async () => {
    let cut = false
    const rt = fakeRuntime({ hello: hello({ capabilities: ['remote.retry'] }), answer: (_s, conn) => (conn === 1 ? ((cut = true), 'drop') : { status: 200, body: {} }) })
    const { link } = fastLink(rt, { mayDial: async () => (cut ? CUT : null) })
    const r = await link.call('jobs-create', {}, { request: 'req-1' })
    expect((r as RemoteError).code).toBe('RUNTIME_OUTCOME_UNKNOWN')
    expect((r as RemoteError).message).toContain('Office is disconnected on this computer.')
    expect(rt.conns()).toBe(1)
  })

  it('a later call on the same link is refused without a dial', async () => {
    let cut = false
    const rt = fakeRuntime({})
    const { link } = fastLink(rt, { idleMs: 20, mayDial: async () => (cut ? CUT : null) })
    await link.call('jobs-list', {})
    await new Promise((r) => setTimeout(r, 80))
    cut = true
    expect(((await link.call('jobs-list', {})) as RemoteError).code).toBe('RUNTIME_DISCONNECTED')
    expect(rt.conns()).toBe(1)
  })

  it('a check that throws stops nothing', async () => {
    const rt = fakeRuntime({})
    const { link } = fastLink(rt, {
      mayDial: async () => {
        throw new Error('EBUSY')
      }
    })
    expect(await link.call('jobs-list', {})).toEqual({ status: 200, body: { ok: true } })
  })
})
