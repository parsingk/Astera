// The Host's end of the link to its Remote Gateway (remote runtime design §2.4, §3.3). The Gateway is the Host's own
// child, but it faces the network, so nothing it says is believed beyond what it can know: a connection id, a token
// hash, a pairing code, a call. Who a connection is comes from this Host's bindings and client records alone (X1-08),
// and every call runs through `createHostOrch(...).call` as a `controller`, behind the controller gate.
//
// It is not a socket client: idle exit never counts it, it holds nothing, receives no `orch-act`, no yields and no
// broadcast, and it has no route to `state-put`, `retire`, `pty-*`, `proc-*` or any app-only call (§2.4).
//
// **Pty subscriptions (§3.7, Phase 8).** A bound connection may subscribe to a pty's output, read only: it gets the
// events from its seq, or a checkpoint (carrying the gap) and the events after its watermark, then live output, each
// on the link's stream lane under a per-stream and a total budget. Past either, the stream ends with `output-gap` and
// the controller subscribes again. It can never pause or resume a pty: there is no such frame (N2).
import type { Readable, Writable } from 'node:stream'
import { createLineReader } from './framing'
import type { ControllerRegistry } from './controllers'
import type { PhoneAsked, PhoneRegistry } from './phones'
import type { ControllerPrincipal, OrchCall } from '../core/host/orchProtocol'
import { PHONE_COMMANDS } from '../core/host/phoneGate'
import { createLaneWriter } from '../core/remote/lanes'
import { shellOwnerOf } from '../core/remote/serverShells'
import { FRAME_CAP, parseLinkFrame, type GatewayLinkFrame, type HelloFrame, type HostLinkFrame, type PhoneRefusal, type PhoneServerFrame } from '../core/remote/frames'
import { PHONE_PROTOCOL, pickProtocol } from '../core/remote/phoneText'
import { CHUNK_THRESHOLD, CONTROL_FRAME_MAX, REASSEMBLED_CAP, chunksOf } from '../core/remote/chunks'
import type { PtyRegistry } from './registry'
import type { PtyEvent } from './ptyRing'

/** The control lane's hard cap (§3.1, DC-2): past it the Gateway is not reading, and it is killed. */
export const LINK_HARD_CAP = 8 << 20
/** Connections one paired client may have signed in at once (security audit SEC-2): the app, an MCP server per agent
 *  session using it (an idle link closes after two minutes, link.ts DEFAULT_IDLE_MS) and a few commands (final review
 *  I-3); past it, one client cannot take every slot the Gateway has. */
export const CONNS_PER_CLIENT = 12
/** The answer in place of a result the replies' budget refused (final review I-2): a call that carried a request id is
 *  a change that ran, and RUNTIME_BUSY would read as "not done" and be sent again as a new one; it is told the outcome is
 *  unknown, and asking again with the same request id replays it. A read is just busy. */
export const refusedAnswer = (asked: boolean): { error: string; code: string } =>
  asked
    ? {
        error: 'the Runtime ran this but could not send its answer now (too many large replies at once); ask again with the same request id to read it',
        code: 'RUNTIME_OUTCOME_UNKNOWN'
      }
    : { error: 'the Runtime is sending too many large replies at once; ask again shortly', code: 'RUNTIME_BUSY' }

/** Subscriptions one connection may hold (§3.1). */
export const SUBS_PER_CONN = 64
/** How long a controller that stopped watching a pty keeps its size: past a reconnect's backoff (1, 2, 5, 10 s). */
export const RELEASE_GRACE_MS = 15_000
/** Output one pty stream may have waiting on the link (§3.1, N2). */
export const LINK_STREAM_MAX = 4 << 20
/** Output every stream together may have waiting on the link (§3.1). */
export const LINK_OUTPUT_MAX = 32 << 20
/** Large replies together may have waiting on the link, in their pieces (security audit SEC-1): two of the largest a
 *  reply may be, as base64. Past it a result is answered RUNTIME_BUSY, and the link stays up. */
export const LINK_REPLY_MAX = 128 << 20

/** The Host's log line for a change a phone asked for (Mobile M1 design §8), or null for a read: who, what, on which target and
 *  what came of it. Never a text, which the names an answer and a refusal carry could be. */
const phoneChangeLine = (p: ControllerPrincipal, cmd: string, args: Record<string, unknown>, r: { status: number; body: unknown; replayed?: unknown }): string | null => {
  if (!p.phone || !Object.hasOwn(PHONE_COMMANDS, cmd) || PHONE_COMMANDS[cmd].action === 'see') return null
  const name = (v: unknown): string => JSON.stringify(String(v ?? '').slice(0, 80))
  const code = r.status === 200 ? undefined : (r.body as { code?: unknown } | null)?.code
  const target = args.id ?? args.project
  return `phones: ${name(p.name)} (${p.clientId}) sent ${cmd}${target === undefined ? '' : ` for ${name(target)}`}: ${r.status}${typeof code === 'string' ? ` ${code}` : ''}${r.replayed ? ', from its receipt' : ''}`
}

/** What a phone is told when its pairing ended without it. */
const ASKED_REFUSAL: Record<Exclude<PhoneAsked, { ok: true }>['reason'], PhoneRefusal> = {
  unknown: 'PHONE_OFFER_ENDED',
  expired: 'PHONE_OFFER_ENDED',
  used: 'PHONE_OFFER_USED',
  key: 'PHONE_KEY',
  refused: 'PHONE_REFUSED',
  left: 'PHONE_REFUSED',
  failed: 'PHONE_FAILED'
}

export interface GatewayLinkHandle {
  /** Sends `close-conn` for the connections of this link's generation (revocation, §3.3). Others are ignored. `code` is
   *  what the other side is told; a paired computer is told its sign-in is no longer good. */
  closeConns(conns: Array<{ linkGen: number; conn: string }>, code?: string): void
  /** This link is gone: every binding it held goes (§3.3, link generations). */
  detach(): void
}

export function attachGatewayLink(o: {
  linkGen: number
  input: Readable
  output: Writable
  controllers: ControllerRegistry
  /** The paired phones, whether phones may connect now, and at which addresses. Absent: no phone may. */
  phones?: { registry: PhoneRegistry; on(): boolean; listen(): string[] }
  /** Whether paired computers may connect now: with only phones let in, the Gateway runs and refuses them. Absent: they may. */
  computersOn?(): boolean
  orch: Pick<OrchCall, 'call'>
  hello(): Omit<HelloFrame, 't' | 'permission'>
  log(message: string): void
  onReady(f: Extract<GatewayLinkFrame, { t: 'gateway-ready' }>): void
  onFailed(f: Extract<GatewayLinkFrame, { t: 'gateway-failed' }>): void
  onPhones(f: Extract<GatewayLinkFrame, { t: 'gateway-phones-ready' | 'gateway-phones-failed' }>): void
  onHardCap(): void
  hardCap?: number
  /** The pty registry, for subscriptions (§3.7). Absent: a subscription is refused as a missing capability. */
  ptys?: Pick<PtyRegistry, 'replayFrom' | 'onEvent' | 'bootId' | 'metaOf'> & Partial<Pick<PtyRegistry, 'release'>>
  /** How long a controller that stopped watching a pty keeps its size, so a reconnect does not drop it (tests). */
  releaseGraceMs?: number
  /** The stream budgets, for tests; LINK_STREAM_MAX and LINK_OUTPUT_MAX otherwise. */
  streamPerKey?: number
  streamTotal?: number
  /** The replies' budget, for tests; LINK_REPLY_MAX otherwise. */
  replyMax?: number
}): GatewayLinkHandle {
  let detached = false
  let capped = false
  const hardCap = (): void => {
    if (capped) return
    capped = true
    o.onHardCap()
  }
  /** One subscription: which connection and pty, whether its replay is done, events that came during the replay, and
   *  the last seq handed to the stream (nothing at or below it is sent again). */
  type Sub = { key: string; conn: string; sub: string; pty: string; live: boolean; held: PtyEvent[]; heldBytes: number; last: number; clientId?: string }
  const subs = new Map<string, Sub>()
  /** A controller that stops watching a pty gives its size back (registry `release`, tmux's `latest` working the size
   *  out again when a client goes), after a grace in which a reconnect or a resubscribe keeps it. Keyed client + pty. */
  const releases = new Map<string, ReturnType<typeof setTimeout>>()
  const releaseKey = (clientId: string, pty: string): string => `${clientId}\u0000${pty}`
  const releaseLater = (clientId: string, pty: string): void => {
    if ([...subs.values()].some((x) => x.clientId === clientId && x.pty === pty)) return
    const k = releaseKey(clientId, pty)
    clearTimeout(releases.get(k))
    releases.set(
      k,
      setTimeout(() => {
        releases.delete(k)
        if (detached || [...subs.values()].some((x) => x.clientId === clientId && x.pty === pty)) return
        o.ptys?.release?.(pty, `controller:${clientId}`)
      }, o.releaseGraceMs ?? RELEASE_GRACE_MS)
    )
  }
  const keyOf = (conn: string, sub: string): string => `${conn}\u0000${sub}`
  const out = createLaneWriter(o.output, {
    hardCap: o.hardCap ?? LINK_HARD_CAP,
    onHardCap: hardCap,
    streamPerKey: o.streamPerKey ?? LINK_STREAM_MAX,
    streamTotal: o.streamTotal ?? LINK_OUTPUT_MAX,
    replyCap: o.replyMax ?? LINK_REPLY_MAX,
    // The stream is ended, not trimmed: a controller that applied later events after a hole would show a wrong screen.
    onStreamOverflow: (key, lost) => {
      const s = subs.get(key)
      if (!s) return
      subs.delete(key)
      o.log(`remote: a pty stream fell behind its budget and was ended (pty ${s.pty})`)
      send({ t: 'output-gap', conn: s.conn, sub: s.sub, firstSeq: lost.firstSeq, lastSeq: lost.lastSeq, code: 'OUTPUT_GAP' })
    }
  })
  const push = (s: Sub, e: PtyEvent): void => {
    if (e.seq <= s.last) return
    s.last = e.seq
    out.stream(s.key, `${JSON.stringify({ t: 'pty-out', conn: s.conn, sub: s.sub, events: [e] })}\n`, e.seq)
  }
  const perStream = o.streamPerKey ?? LINK_STREAM_MAX
  const stopEvents = o.ptys?.onEvent((id, e) => {
    for (const s of [...subs.values()]) {
      if (s.pty !== id) continue
      if (s.live) {
        push(s, e)
        continue
      }
      // Held while the replay is computed, within the stream's budget (review M6): past it the stream ends with a gap.
      s.held.push(e)
      s.heldBytes += e.kind === 'data' ? e.data.length * 2 : 64
      if (s.heldBytes > perStream) {
        subs.delete(s.key)
        send({ t: 'output-gap', conn: s.conn, sub: s.sub, firstSeq: s.held[0].seq, lastSeq: e.seq, code: 'OUTPUT_GAP' })
      }
    }
  })
  const dropSub = (key: string): void => {
    const s = subs.get(key)
    subs.delete(key)
    out.dropStream(key)
    if (s?.clientId !== undefined) releaseLater(s.clientId, s.pty)
  }
  let ref = 0
  /** One frame, or a large one in pieces (§3.1): a link line over the Gateway's cap would stop its reader for good.
   *  Results, whole or in pieces, go on the replies' lane, not control (security audit SEC-1): a few MiB of them there,
   *  one large state or the 32 replies a connection may have in flight, passed the hard cap, and one read-only
   *  controller got the Gateway killed for everyone. Past the replies' budget a result is refused with a small one. */
  const send = (f: HostLinkFrame): void => {
    if (detached) return
    const line = JSON.stringify(f)
    const bytes = Buffer.byteLength(line)
    if (f.t === 'result' && bytes > REASSEMBLED_CAP)
      return send({
        t: 'result',
        conn: f.conn,
        id: f.id,
        status: 500,
        body: { error: `the reply is ${bytes} bytes, over the 64 MiB a remote reply may be`, code: 'REMOTE_REPLY_TOO_LARGE' }
      })
    const lines = bytes <= CHUNK_THRESHOLD ? [`${line}\n`] : chunksOf(`h${++ref}`, line).map((c) => `${JSON.stringify({ ...c, conn: f.conn })}\n`)
    if (f.t !== 'result' && bytes <= CONTROL_FRAME_MAX) return out.control(lines[0])
    const asked = f.t === 'result' && requested.delete(keyOf(f.conn, f.id))
    if (out.reply(lines)) return
    if (f.t === 'result') return out.control(`${JSON.stringify({ t: 'result', conn: f.conn, id: f.id, status: 503, body: refusedAnswer(asked) })}\n`)
    o.log(`remote: a ${bytes}-byte ${f.t} frame was dropped, over the large replies' budget`)
  }

  const closeConns = (conns: Array<{ linkGen: number; conn: string }>, code = 'RUNTIME_AUTH_FAILED'): void => {
    for (const c of conns) {
      if (c.linkGen !== o.linkGen) continue
      // Its streams stop now, not when the Gateway reports the connection closed (review M9).
      for (const sub of [...subs.values()]) if (sub.conn === c.conn) dropSub(sub.key)
      send({ t: 'close-conn', conn: c.conn, code })
    }
  }

  /** Calls that carried a request id, by connection and call id, until their result is sent: a change whose answer is
   *  refused for the budget ran, and is told so (final review I-2). */
  const requested = new Set<string>()
  /** Who a connection is: one of the two registries bound it, never both. */
  const principalOf = (conn: string): ControllerPrincipal | null => o.controllers.principalFor(o.linkGen, conn) ?? o.phones?.registry.principalFor(o.linkGen, conn) ?? null
  const stillBound = (conn: string, p: ControllerPrincipal): boolean => (p.phone ? o.phones?.registry : o.controllers)?.stillBound(o.linkGen, conn, p.clientId) ?? false
  const computersOn = (): boolean => o.computersOn?.() ?? true
  const toPhone = (conn: string, then: 'wait' | 'prove' | 'ready' | 'close', frame: PhoneServerFrame): void => send({ t: 'phone', conn, then, frame })
  const refusePhone = (conn: string, code: PhoneRefusal): void => toPhone(conn, 'close', { t: 'phone-refused', code, ...(code === 'PHONE_PROTOCOL' ? { protocol: PHONE_PROTOCOL } : {}) })
  /** The protocol each phone's challenge was given under. */
  const agreed = new Map<string, number>()

  /** Connections with a pairing being saved, and those of them that closed meanwhile. */
  const redeeming = new Set<string>()
  const closedConns = new Set<string>()
  const onFrame = async (f: GatewayLinkFrame): Promise<void> => {
    switch (f.t) {
      case 'gateway-ready':
        return o.onReady(f)
      case 'gateway-failed':
        return o.onFailed(f)
      case 'gateway-phones-ready':
      case 'gateway-phones-failed':
        return o.onPhones(f)
      case 'auth': {
        // Not before the paired clients are read (second pass RR-7): a refusal here is final for the controller.
        const l = o.controllers.loading()
        if (l) await l
        // Off, not unpaired: a computer told that its token is no good would stop trying for good
        if (!computersOn()) return send({ t: 'authed', conn: f.conn, ok: false, code: 'RUNTIME_OFFLINE' })
        const r = o.controllers.authenticate(f.tokenHash, f.client)
        if (!r) return send({ t: 'authed', conn: f.conn, ok: false })
        if (o.controllers.boundCount(o.linkGen, r.clientId) >= CONNS_PER_CLIENT) return send({ t: 'authed', conn: f.conn, ok: false, code: 'RUNTIME_BUSY' })
        o.controllers.bind(o.linkGen, f.conn, r.clientId, f.client)
        return send({ t: 'authed', conn: f.conn, ok: true, hello: { t: 'hello', ...o.hello(), permission: r.permission } })
      }
      case 'redeem': {
        if (!computersOn()) return send({ t: 'redeemed', conn: f.conn, ok: false, reason: 'off' })
        redeeming.add(f.conn)
        // Neither the code nor the token is logged, here or anywhere (§4.7).
        const r = await o.controllers.redeem(f.code, f.name).catch((e: unknown) => {
          o.log(`remote: a pairing could not be saved: ${e instanceof Error ? e.message : String(e)}`)
          return { ok: false as const, reason: 'unsaved' as const }
        })
        redeeming.delete(f.conn)
        if (!r.ok) closedConns.delete(f.conn)
        if (r.ok) {
          // The connection closed while this was saved (Phase 3 minor): nobody can receive the token, so the record it
          // would unlock is taken back rather than left as a pairing nobody holds.
          if (closedConns.has(f.conn)) {
            closedConns.delete(f.conn)
            await o.controllers.revoke(r.clientId).catch(() => undefined)
            o.log(`remote: a pairing finished after its connection closed and was taken back (client ${r.clientId})`)
            return
          }
          o.log(`remote: paired client ${r.clientId}`)
          return send({ t: 'redeemed', conn: f.conn, ok: true, clientId: r.clientId, token: r.token })
        }
        return send({ t: 'redeemed', conn: f.conn, ok: false, reason: r.reason })
      }
      case 'phone-pair': {
        const phones = o.phones
        if (!phones?.on()) return refusePhone(f.conn, 'PHONE_OFF')
        if (pickProtocol(PHONE_PROTOCOL, f.protocol) === null) return refusePhone(f.conn, 'PHONE_PROTOCOL')
        const { t: _t, protocol: _protocol, ...asked } = f
        const { runtimeId, displayName, platform } = o.hello()
        const r = await phones.registry.ask({ linkGen: o.linkGen, ...asked, waiting: (ms) => toPhone(f.conn, 'wait', { t: 'phone-waiting', ms, displayName, platform }) })
        if (!r.ok) return r.reason === 'left' ? undefined : refusePhone(f.conn, ASKED_REFUSAL[r.reason])
        o.log(`remote: paired phone ${r.phone.id}`)
        return toPhone(f.conn, 'close', { t: 'phone-paired', device: r.phone.id, runtimeId, displayName, grant: r.phone.grant })
      }
      case 'phone-hello': {
        const phones = o.phones
        if (!phones?.on()) return refusePhone(f.conn, 'PHONE_OFF')
        const protocol = pickProtocol(PHONE_PROTOCOL, f.protocol)
        if (protocol === null) return refusePhone(f.conn, 'PHONE_PROTOCOL')
        // Not before the paired phones are read: to be told it is not paired is final for a phone
        await phones.registry.loading()
        if (phones.registry.unread() !== null) return refusePhone(f.conn, 'PHONE_FAILED')
        agreed.set(f.conn, protocol)
        return toPhone(f.conn, 'prove', { t: 'phone-challenge', nonce: phones.registry.challenge(o.linkGen, f.conn, f.device), protocol })
      }
      case 'phone-proof': {
        const phones = o.phones
        const protocol = agreed.get(f.conn)
        agreed.delete(f.conn)
        if (!phones?.on()) return refusePhone(f.conn, 'PHONE_OFF')
        const r = phones.registry.prove(o.linkGen, f.conn, f.signature, f.client)
        // To be told it is not paired is final here too
        if (r === 'again' || protocol === undefined) return refusePhone(f.conn, 'PHONE_FAILED')
        if (!r) return refusePhone(f.conn, 'PHONE_NOT_PAIRED')
        closeConns(r.conns, 'PHONE_SIGNED_IN_AGAIN')
        const { phone } = r
        const { runtimeId, displayName, asteraVersion, bootId, platform } = o.hello()
        return toPhone(f.conn, 'ready', {
          t: 'phone-ready', protocol, runtimeId, displayName, version: asteraVersion, bootId, platform,
          serverTime: new Date().toISOString(), device: { id: phone.id, name: phone.name }, grant: phone.grant,
          addresses: phones.listen()
        })
      }
      case 'call': {
        if (f.request !== undefined) requested.add(keyOf(f.conn, f.id))
        const principal = principalOf(f.conn)
        if (!principal)
          return send({ t: 'result', conn: f.conn, id: f.id, status: 401, body: { error: 'this connection is not authenticated', code: 'RUNTIME_AUTH_FAILED' } })
        const r = await o.orch.call({
          cmd: f.cmd,
          args: f.args,
          sessionId: '',
          from: { role: 'controller', principal, toOthers: () => {} },
          ...(f.request !== undefined ? { request: f.request } : {}),
          ...(f.retry ? { retry: true as const } : {})
        })
        const line = phoneChangeLine(principal, f.cmd, f.args, r)
        if (line !== null) o.log(line)
        // Revoked or closed while it ran: the work may have happened, but this connection gets no reply (§3.3).
        if (!stillBound(f.conn, principal)) return
        return send({
          t: 'result',
          conn: f.conn,
          id: f.id,
          status: r.status,
          body: r.body,
          ...(r.replayed ? { replayed: true as const } : {}),
          ...(r.observed ? { observed: true as const } : {})
        })
      }
      case 'conn-closed':
        // Only a connection with a pairing in flight is remembered, and only until that pairing ends.
        if (redeeming.has(f.conn)) closedConns.add(f.conn)
        for (const s of [...subs.values()]) if (s.conn === f.conn) dropSub(s.key)
        agreed.delete(f.conn)
        o.phones?.registry.unbind(o.linkGen, f.conn)
        return o.controllers.unbind(o.linkGen, f.conn)
      case 'subscribe': {
        const refuse = (code: string, message: string): void => send({ t: 'sub-error', conn: f.conn, sub: f.sub, code, message })
        const principal = principalOf(f.conn)
        if (!principal) return refuse('RUNTIME_AUTH_FAILED', 'this connection is not authenticated')
        // A phone reads a session as its conversation, in the projects it was given (Mobile M1 design §8). A stream passes no
        // command table and says every project's output, so to a phone no terminal exists
        if (principal.phone) return refuse('RUNTIME_NOT_FOUND', `no pty ${f.pty} on this Runtime (or its output is no longer kept)`)
        if (!o.ptys) return refuse('RUNTIME_CAPABILITY_MISSING', 'this Runtime does not stream pty output')
        // Sessions only (security audit SEC-7, §4.8): the person's own shell tabs, Run consoles and checks are not a
        // controller's to read, and are answered as a pty that does not exist. And a server shell (server terminal design
        // 1.1), to the computer that opened it alone, while it is a person there with full control: to any other, the
        // same computer at read-only or as an agent included, it does not exist either. And a server run (server runs
        // design §5.5): the runs this server started for its paired computers are theirs to watch, any person paired with
        // it at any permission, the way the Run tab is shared; an agent's controller still gets none, and the app's own
        // runs and checks (`run`) stay out of reach.
        const meta = o.ptys.metaOf(f.pty)
        const shellOfCaller =
          meta?.kind === 'shell' && shellOwnerOf(meta) === principal.clientId && principal.kind === 'person' && principal.permission === 'full-control'
        const serverRunForPerson = meta?.kind === 'server-run' && principal.kind === 'person'
        if (meta?.kind !== 'session' && !shellOfCaller && !serverRunForPerson) return refuse('RUNTIME_NOT_FOUND', `no pty ${f.pty} on this Runtime (or its output is no longer kept)`)
        const key = keyOf(f.conn, f.sub)
        // The same id again replaces the old subscription (a resubscribe after a gap).
        if (subs.has(key)) dropSub(key)
        if ([...subs.values()].filter((x) => x.conn === f.conn).length >= SUBS_PER_CONN)
          return refuse('RUNTIME_BUSY', `at most ${SUBS_PER_CONN} subscriptions per connection`)
        // Registered before the replay is computed, so an event in between is held, not lost (§3.7: nothing lost or
        // repeated), and sent after the replay in seq order.
        const clientId = o.controllers.principalFor(o.linkGen, f.conn)?.clientId
        const s: Sub = { key, conn: f.conn, sub: f.sub, pty: f.pty, live: false, held: [], heldBytes: 0, last: 0, ...(clientId !== undefined ? { clientId } : {}) }
        subs.set(key, s)
        if (clientId !== undefined) {
          clearTimeout(releases.get(releaseKey(clientId, f.pty)))
          releases.delete(releaseKey(clientId, f.pty))
        }
        const r = await o.ptys.replayFrom(f.pty, { ...(f.fromSeq !== undefined ? { fromSeq: f.fromSeq } : {}), ...(f.bootId !== undefined ? { bootId: f.bootId } : {}) })
        if (subs.get(key) !== s) return
        if (r === 'behind') {
          // The terminal could not catch up with the output (review M5): not "no such pty". The stream ends with a gap
          // and the controller asks again.
          subs.delete(key)
          return send({ t: 'output-gap', conn: f.conn, sub: f.sub, firstSeq: f.fromSeq ?? 1, lastSeq: f.fromSeq ?? 1, code: 'OUTPUT_GAP' })
        }
        if (!r) {
          subs.delete(key)
          return refuse('RUNTIME_NOT_FOUND', `no pty ${f.pty} on this Runtime (or its output is no longer kept)`)
        }
        send({ t: 'subscribed', conn: f.conn, sub: f.sub, pty: f.pty, bootId: o.ptys.bootId })
        if (r.checkpoint && r.gap) {
          // Stream output, not control (Phase 8 review I3): a checkpoint of a thousand rows is hundreds of KB, and on
          // the control lane a few of them would trip the link's hard cap. Admitted whole on its stream, in chunks
          // when it is large; the Gateway puts them together.
          const line = JSON.stringify({ t: 'checkpoint', conn: f.conn, sub: f.sub, checkpoint: r.checkpoint, gap: r.gap })
          const parts = Buffer.byteLength(line) <= CHUNK_THRESHOLD ? [line] : chunksOf(`h${++ref}`, line).map((c) => JSON.stringify({ ...c, conn: f.conn }))
          for (const part of parts) out.stream(key, `${part}${String.fromCharCode(10)}`, r.checkpoint.watermark, { admit: true })
          s.last = r.checkpoint.watermark
        } else s.last = (f.fromSeq ?? 1) - 1
        for (const e of [...r.events, ...s.held]) push(s, e)
        s.held = []
        s.live = true
        return
      }
      case 'unsubscribe':
        return dropSub(keyOf(f.conn, f.sub))
    }
  }

  o.input.setEncoding('utf8')
  o.input.on(
    'data',
    createLineReader({
      maxLine: FRAME_CAP + 1024,
      onMessage: (v) => {
        if (detached) return
        const f = parseLinkFrame(v, 'gateway')
        if ('error' in f) {
          o.log(`remote: refused a link frame from the Gateway (${f.error})`)
          return
        }
        void onFrame(f).catch((e: unknown) => o.log(`remote: a link frame failed: ${e instanceof Error ? e.name : 'error'}`))
      },
      onBadLine: () => o.log('remote: the Gateway sent a line that is not JSON'),
      onHandlerError: () => o.log('remote: a link frame could not be handled'),
      onOverflow: () => {
        o.log('remote: the Gateway sent a line over the link cap; stopping it')
        hardCap()
      }
    })
  )

  return {
    closeConns,
    detach: () => {
      detached = true
      stopEvents?.()
      // A Gateway restart is not a controller leaving: its controllers come back on the next link, so nothing is released.
      for (const t of releases.values()) clearTimeout(t)
      releases.clear()
      subs.clear()
      out.destroy()
      o.controllers.dropLink(o.linkGen)
      o.phones?.registry.dropLink(o.linkGen)
    }
  }
}
