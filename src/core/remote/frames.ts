// The remote protocol's frames and their schemas (remote runtime design §3.1 to §3.3). Valid JSON is not a valid
// command: every decoded frame is checked here, field by field, before anything acts on it. A parser builds a new
// object from the fields it knows, so a field a sender added (a `role`, `permission`, `session` or `principal`)
// never travels further (D2.1).

import type { PhoneGrant } from './phoneGrant'
import type { ProtocolRange } from './phoneText'

export const FRAME_CAP = 1 << 20
export const STRING_CAP = 64 * 1024
export const GATEWAY_PROTOCOL = 1

export type Surface = 'desktop' | 'cli' | 'mcp'
export interface ClientInfo {
  name?: string
  version?: string
  surface?: Surface
  /** Whether the controller runs inside an agent session (remote governance design §7.1). Absent means it did not say,
   *  which the Runtime reads as an agent (core/host/controllerGate.ts `controllerKind`). */
  agent?: boolean
}

/** What a phone sends before it is signed in (Mobile M1 design §6, §7); its calls are a controller's. */
export type PhoneFrame =
  | { t: 'phone-pair'; offer: string; key: string; name: string; platform?: 'ios' | 'android'; signature: string; protocol: ProtocolRange }
  | { t: 'phone-hello'; device: string; protocol: ProtocolRange }
  | { t: 'phone-proof'; signature: string; client: { version?: string } }
/** A signed-in phone goes off the screen and stays connected, or comes back (Mobile M4 design §4): the Gateway pings one at
 *  rest seldom and waits longer for it. Not the Host's to know. */
export interface PhoneRest {
  t: 'phone-rest'
  on: boolean
}

/** Why a phone was refused, or its connection closed. `PHONE_OFF` is the switch, not an end of the pairing: the phone keeps
 *  its key and tries again. `PHONE_GRANT_CHANGED` too: it signs in again and learns the new one. `PHONE_FAILED` at a sign-in:
 *  this computer cannot read its paired phones just now, or the signature came too late, and the phone tries again.
 *  `PHONE_SIGNED_IN_AGAIN`: it has a newer connection, and only that one is heard. */
export type PhoneRefusal =
  | 'PHONE_OFF'
  | 'PHONE_NOT_PAIRED'
  | 'PHONE_GRANT_CHANGED'
  | 'PHONE_PROTOCOL'
  | 'PHONE_OFFER_USED'
  | 'PHONE_OFFER_ENDED'
  | 'PHONE_KEY'
  | 'PHONE_REFUSED'
  | 'PHONE_FAILED'
  | 'PHONE_SIGNED_IN_AGAIN'

/** What a phone is sent before it is signed in, and as it is. */
export type PhoneServerFrame =
  /** The person at this computer is asked, for so long. */
  | { t: 'phone-waiting'; ms: number; displayName: string; platform: string }
  | { t: 'phone-paired'; device: string; runtimeId: string; displayName: string; grant: PhoneGrant }
  | { t: 'phone-challenge'; nonce: string; protocol: number }
  | {
      t: 'phone-ready'
      protocol: number
      runtimeId: string
      displayName: string
      version: string
      bootId: string
      platform: string
      serverTime: string
      device: { id: string; name: string }
      grant: PhoneGrant
      /** Every address phones connect at, here or not at this moment: the phone keeps them for when this one does not answer. */
      addresses: string[]
    }
  | { t: 'phone-refused'; code: PhoneRefusal; protocol?: ProtocolRange }

/** Controller to Gateway. */
export type ControllerFrame =
  | PhoneFrame
  | PhoneRest
  | { t: 'auth'; token: string; client: ClientInfo }
  | { t: 'redeem'; code: string; name: string; client: ClientInfo }
  | { t: 'call'; id: string; cmd: string; args: Record<string, unknown>; request?: string; retry?: true }
  | { t: 'ping' }
  | { t: 'pong' }
  /** A pty's output from `fromSeq` on (§3.7); without it, or from another boot, a checkpoint first. */
  | { t: 'subscribe'; sub: string; pty: string; fromSeq?: number; bootId?: string }
  | { t: 'unsubscribe'; sub: string }

/** A pty event as it travels (host/ptyRing.ts PtyEvent). */
export type RemotePtyEvent =
  | { seq: number; kind: 'data'; data: string }
  | { seq: number; kind: 'resize'; cols: number; rows: number }
  | { seq: number; kind: 'exit'; code: number | null }

/** A pty checkpoint as it travels (host/liveTerminal.ts PtyCheckpoint): write `state`, then `pending`, then the events
 *  after `watermark`. */
export interface RemoteCheckpoint {
  watermark: number
  cols: number
  rows: number
  state: string
  pending: string
  exitCode?: number | null
}

/** What a subscription is sent (§3.7), on both hops: the Host's frames carry `conn`, the Gateway's do not. An
 *  `output-gap` ends the stream (an overflow): the controller subscribes again from its last seq. A gap at subscribe
 *  time travels in the checkpoint instead. */
export type SubscriptionFrame =
  | { t: 'subscribed'; sub: string; pty: string; bootId: string }
  | { t: 'pty-out'; sub: string; events: RemotePtyEvent[] }
  | { t: 'checkpoint'; sub: string; checkpoint: RemoteCheckpoint; gap: { firstSeq: number; lastSeq: number } }
  | { t: 'output-gap'; sub: string; firstSeq: number; lastSeq: number; code: 'OUTPUT_GAP' }
  | { t: 'sub-error'; sub: string; code: string; message: string }

export interface HelloFrame {
  t: 'hello'
  runtimeId: string
  displayName: string
  asteraVersion: string
  hostProtocol: number
  gatewayProtocol: number
  bootId: string
  platform: string
  pathStyle: 'posix' | 'windows'
  permission: 'read-only' | 'full-control'
  capabilities: string[]
}

/** Gateway to controller. */
export type ServerFrame =
  | HelloFrame
  | { t: 'result'; id: string; status: number; body: unknown; replayed?: true; observed?: true }
  | { t: 'error'; code: string; message: string; id?: string }
  | { t: 'paired'; clientId: string; token: string }
  | { t: 'chunk'; ref: string; i: number; n: number; data: string }
  | { t: 'closing'; code: string }
  | { t: 'ping' }
  | { t: 'pong' }
  | SubscriptionFrame
  | PhoneServerFrame

/** Gateway to Host, over the link. */
export type GatewayLinkFrame =
  | { t: 'gateway-ready'; port: number; address: string; fingerprint: string }
  | { t: 'gateway-failed'; code: string; message: string }
  /** The same of each of the phones' own addresses (Mobile M1 design §5); the two above are the computers'. A Gateway that
   *  listens anywhere goes on, and tries again where it could not. */
  | { t: 'gateway-phones-ready'; port: number; address: string; fingerprint: string }
  | { t: 'gateway-phones-failed'; address: string; code: string; message: string }
  /** `client` is what the controller's own auth frame said (remote governance design §7.2), checked again here. */
  | { t: 'auth'; conn: string; tokenHash: string; client?: ClientInfo }
  | { t: 'redeem'; conn: string; code: string; name: string }
  | { t: 'call'; conn: string; id: string; cmd: string; args: Record<string, unknown>; request?: string; retry?: true }
  | { t: 'conn-closed'; conn: string }
  | { t: 'subscribe'; conn: string; sub: string; pty: string; fromSeq?: number; bootId?: string }
  | { t: 'unsubscribe'; conn: string; sub: string }
  | (PhoneFrame & { conn: string })

/** Host to Gateway, over the link. */
export type HostLinkFrame =
  /** `code` RUNTIME_BUSY: the pairing is fine but already holds as many connections as it may (security audit SEC-2).
   *  RUNTIME_OFFLINE: Remote is off for computers and the Gateway runs for phones (Mobile M1 design §5). */
  | { t: 'authed'; conn: string; ok: boolean; hello?: HelloFrame; code?: 'RUNTIME_BUSY' | 'RUNTIME_OFFLINE' }
  | { t: 'redeemed'; conn: string; ok: boolean; clientId?: string; token?: string; reason?: string }
  | { t: 'result'; conn: string; id: string; status: number; body: unknown; replayed?: true; observed?: true }
  | { t: 'close-conn'; conn: string; code: string }
  /** A piece of a result too large for one link line (§3.1): the Gateway puts the pieces together. */
  | { t: 'chunk'; conn: string; ref: string; i: number; n: number; data: string }
  | (SubscriptionFrame & { conn: string })
  /** A frame for a phone, and what becomes of its connection: it waits for the person, for the phone's proof, is signed in,
   *  or is closed. */
  | { t: 'phone'; conn: string; then: 'wait' | 'prove' | 'ready' | 'close'; frame: PhoneServerFrame }

type Fail = { error: string }
const fail = (error: string): Fail => ({ error })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max = STRING_CAP): v is string => typeof v === 'string' && v.length <= max
const CMD = /^[a-z][a-z0-9-]{0,63}$/
const ID_MAX = 128

const client = (v: unknown): ClientInfo | null => {
  if (v === undefined) return {}
  if (!isObj(v)) return null
  const out: ClientInfo = {}
  if (v.name !== undefined) {
    if (!str(v.name, 128)) return null
    out.name = v.name
  }
  if (v.version !== undefined) {
    if (!str(v.version, 64)) return null
    out.version = v.version
  }
  if (v.surface !== undefined) {
    if (v.surface !== 'desktop' && v.surface !== 'cli' && v.surface !== 'mcp') return null
    out.surface = v.surface
  }
  if (v.agent !== undefined) {
    if (typeof v.agent !== 'boolean') return null
    out.agent = v.agent
  }
  return out
}

/** A call's own fields, the same on both hops. */
const call = (v: Record<string, unknown>): Omit<Extract<ControllerFrame, { t: 'call' }>, 't'> | Fail => {
  if (!str(v.id, ID_MAX) || v.id === '') return fail('call needs an id')
  if (!str(v.cmd) || !CMD.test(v.cmd)) return fail('call needs a command name')
  if (!isObj(v.args)) return fail('call args must be an object')
  if (v.request !== undefined && (!str(v.request, ID_MAX) || v.request === '')) return fail('request must be a short string')
  if (v.retry !== undefined && v.retry !== true) return fail('retry must be true when given')
  return {
    id: v.id,
    cmd: v.cmd,
    args: v.args,
    ...(v.request !== undefined ? { request: v.request as string } : {}),
    ...(v.retry === true ? { retry: true as const } : {})
  }
}

const versions = (v: unknown): ProtocolRange | null =>
  isObj(v) && protocolOk(v.min) && protocolOk(v.max) && v.min >= 1 && v.max >= v.min ? { min: v.min, max: v.max } : null

/** A phone's own frames, the same on both hops. */
const phone = (v: Record<string, unknown>): PhoneFrame | Fail => {
  if (v.t === 'phone-proof') {
    const c = client(v.client)
    if (!str(v.signature, 200) || v.signature === '' || !c) return fail('phone-proof needs a signature')
    return { t: 'phone-proof', signature: v.signature, client: c.version !== undefined ? { version: c.version } : {} }
  }
  const protocol = versions(v.protocol)
  if (!protocol) return fail(`${String(v.t)} needs the protocols the phone knows`)
  if (v.t === 'phone-hello') {
    if (!str(v.device, 64) || v.device === '') return fail('phone-hello needs a device')
    return { t: 'phone-hello', device: v.device, protocol }
  }
  if (!str(v.offer, 64) || v.offer === '' || !str(v.key, 200) || v.key === '' || !str(v.name, 128) || !str(v.signature, 200) || v.signature === '')
    return fail('phone-pair needs an offer, a key, a name and a signature')
  if (v.platform !== undefined && v.platform !== 'ios' && v.platform !== 'android') return fail('a phone is ios or android')
  return { t: 'phone-pair', offer: v.offer, key: v.key, name: v.name, ...(v.platform !== undefined ? { platform: v.platform } : {}), signature: v.signature, protocol }
}

const PHONE_SERVER_FRAMES = new Set(['phone-waiting', 'phone-paired', 'phone-challenge', 'phone-ready', 'phone-refused'])
const PHONE_NEXT = new Set(['wait', 'prove', 'ready', 'close'])

const seqOk = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1
const sizeOk = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 10_000

/** A subscription's own fields, the same on both hops. */
const subscribe = (v: Record<string, unknown>): { sub: string; pty: string; fromSeq?: number; bootId?: string } | Fail => {
  if (!str(v.sub, ID_MAX) || v.sub === '') return fail('subscribe needs a sub id')
  if (!str(v.pty, ID_MAX) || v.pty === '') return fail('subscribe needs a pty')
  if (v.fromSeq !== undefined && !seqOk(v.fromSeq)) return fail('fromSeq is a whole number from 1')
  if (v.bootId !== undefined && (!str(v.bootId, ID_MAX) || v.bootId === '')) return fail('bootId must be a short string')
  return { sub: v.sub, pty: v.pty, ...(v.fromSeq !== undefined ? { fromSeq: v.fromSeq as number } : {}), ...(v.bootId !== undefined ? { bootId: v.bootId as string } : {}) }
}

const ptyEvent = (v: unknown): RemotePtyEvent | null => {
  if (!isObj(v) || !seqOk(v.seq)) return null
  if (v.kind === 'data' && str(v.data)) return { seq: v.seq, kind: 'data', data: v.data }
  if (v.kind === 'resize' && sizeOk(v.cols) && sizeOk(v.rows)) return { seq: v.seq, kind: 'resize', cols: v.cols, rows: v.rows }
  if (v.kind === 'exit' && (v.code === null || Number.isInteger(v.code))) return { seq: v.seq, kind: 'exit', code: v.code as number | null }
  return null
}

const checkpoint = (v: unknown): RemoteCheckpoint | null => {
  if (!isObj(v) || !Number.isInteger(v.watermark) || (v.watermark as number) < 0 || !sizeOk(v.cols) || !sizeOk(v.rows)) return null
  // The state is sent in chunks when it is large (§3.1), so it is bounded by the reassembly, not by a string field.
  if (typeof v.state !== 'string' || !str(v.pending)) return null
  return {
    watermark: v.watermark as number,
    cols: v.cols,
    rows: v.rows,
    state: v.state,
    pending: v.pending,
    ...(v.exitCode !== undefined && (v.exitCode === null || Number.isInteger(v.exitCode)) ? { exitCode: v.exitCode as number | null } : {})
  }
}

/** The Host's subscription frames, read by the Gateway (the controller library reads the same shapes). */
export function parseSubscriptionFrame(v: Record<string, unknown>): SubscriptionFrame | Fail {
  if (!str(v.sub, ID_MAX) || v.sub === '') return fail(`${String(v.t)} needs a sub id`)
  const sub = v.sub
  switch (v.t) {
    case 'subscribed':
      if (!str(v.pty, ID_MAX) || !str(v.bootId, ID_MAX)) return fail('bad subscribed')
      return { t: 'subscribed', sub, pty: v.pty, bootId: v.bootId }
    case 'pty-out': {
      if (!Array.isArray(v.events) || v.events.length > 4096) return fail('bad pty-out')
      const events: RemotePtyEvent[] = []
      for (const e of v.events) {
        const ok = ptyEvent(e)
        if (!ok) return fail('bad pty event')
        events.push(ok)
      }
      return { t: 'pty-out', sub, events }
    }
    case 'checkpoint': {
      const cp = checkpoint(v.checkpoint)
      const gap = v.gap
      if (!cp || !isObj(gap) || !Number.isInteger(gap.firstSeq) || !Number.isInteger(gap.lastSeq)) return fail('bad checkpoint')
      return { t: 'checkpoint', sub, checkpoint: cp, gap: { firstSeq: gap.firstSeq as number, lastSeq: gap.lastSeq as number } }
    }
    case 'output-gap':
      if (!Number.isInteger(v.firstSeq) || !Number.isInteger(v.lastSeq)) return fail('bad output-gap')
      return { t: 'output-gap', sub, firstSeq: v.firstSeq as number, lastSeq: v.lastSeq as number, code: 'OUTPUT_GAP' }
    case 'sub-error':
      if (!str(v.code, 64) || !str(v.message, 1024)) return fail('bad sub-error')
      return { t: 'sub-error', sub, code: v.code, message: v.message }
    default:
      return fail('not a subscription frame')
  }
}

const SUBSCRIPTION_FRAMES = new Set(['subscribed', 'pty-out', 'checkpoint', 'output-gap', 'sub-error'])

/** A runtime id names a file on the controller (core/runtimes/registry.ts `isRuntimeId`): the same rule. */
const RUNTIME_ID = /^[a-z0-9_-]{1,64}$/
const protocolOk = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000

/** What a Runtime says about itself, checked on the controller before anything reads it (security audit SEC-4): a
 *  hostile Runtime's capabilities that were not a list ended a CLI or MCP process later, in the link. */
export function parseHelloFrame(v: unknown): HelloFrame | Fail {
  if (!isObj(v) || v.t !== 'hello') return fail('not a hello')
  if (!str(v.runtimeId) || !RUNTIME_ID.test(v.runtimeId)) return fail('hello needs a runtime id')
  if (!str(v.displayName, 256) || !str(v.asteraVersion, 64) || !str(v.bootId, ID_MAX) || !str(v.platform, 64)) return fail('hello needs its names')
  if (!protocolOk(v.hostProtocol) || !protocolOk(v.gatewayProtocol)) return fail('hello needs its protocols')
  if (v.pathStyle !== 'posix' && v.pathStyle !== 'windows') return fail('hello needs a path style')
  if (v.permission !== 'read-only' && v.permission !== 'full-control') return fail('hello needs a permission it knows')
  if (!Array.isArray(v.capabilities) || v.capabilities.length > 256 || !v.capabilities.every((c) => str(c, 128))) return fail('hello needs a list of capabilities')
  return {
    t: 'hello',
    runtimeId: v.runtimeId,
    displayName: v.displayName,
    asteraVersion: v.asteraVersion,
    hostProtocol: v.hostProtocol,
    gatewayProtocol: v.gatewayProtocol,
    bootId: v.bootId,
    platform: v.platform,
    pathStyle: v.pathStyle,
    permission: v.permission,
    capabilities: [...(v.capabilities as string[])]
  }
}

/** A pairing's answer, checked as a hello is (security audit SEC-4). */
export function parsePairedFrame(v: unknown): { clientId: string; token: string } | Fail {
  if (!isObj(v) || v.t !== 'paired') return fail('not a pairing answer')
  if (!str(v.clientId, ID_MAX) || v.clientId === '' || !str(v.token, 256) || v.token === '') return fail('a pairing answer needs a client id and a token')
  return { clientId: v.clientId, token: v.token }
}

export function parseControllerFrame(v: unknown): ControllerFrame | Fail {
  if (!isObj(v)) return fail('a frame is an object')
  switch (v.t) {
    case 'auth': {
      const c = client(v.client)
      if (!str(v.token, 256) || v.token === '' || !c) return fail('auth needs a token')
      return { t: 'auth', token: v.token, client: c }
    }
    case 'redeem': {
      const c = client(v.client)
      if (!str(v.code, 64) || !str(v.name, 128) || !c) return fail('redeem needs a code and a name')
      return { t: 'redeem', code: v.code, name: v.name, client: c }
    }
    case 'call': {
      const c = call(v)
      return 'error' in c ? c : { t: 'call', ...c }
    }
    case 'ping':
    case 'pong':
      return { t: v.t }
    case 'subscribe': {
      const sub = subscribe(v)
      return 'error' in sub ? sub : { t: 'subscribe', ...sub }
    }
    case 'unsubscribe':
      if (!str(v.sub, ID_MAX) || v.sub === '') return fail('unsubscribe needs a sub id')
      return { t: 'unsubscribe', sub: v.sub }
    case 'phone-pair':
    case 'phone-hello':
    case 'phone-proof':
      return phone(v)
    case 'phone-rest':
      return typeof v.on === 'boolean' ? { t: 'phone-rest', on: v.on } : fail('phone-rest says on or off')
    default:
      return fail(`unknown frame type ${JSON.stringify(String(v.t)).slice(0, 40)}`)
  }
}

export function parseLinkFrame(v: unknown, from: 'gateway'): GatewayLinkFrame | Fail
export function parseLinkFrame(v: unknown, from: 'host'): HostLinkFrame | Fail
export function parseLinkFrame(v: unknown, from: 'gateway' | 'host'): GatewayLinkFrame | HostLinkFrame | Fail {
  if (!isObj(v)) return fail('a frame is an object')
  const conn = str(v.conn, ID_MAX) && v.conn !== '' ? v.conn : null
  if (from === 'gateway') {
    switch (v.t) {
      case 'gateway-ready':
      case 'gateway-phones-ready':
        if (typeof v.port !== 'number' || !str(v.address, 256) || !str(v.fingerprint, 128)) return fail(`bad ${v.t}`)
        return { t: v.t, port: v.port, address: v.address, fingerprint: v.fingerprint }
      case 'gateway-failed':
      case 'gateway-phones-failed': {
        if (!str(v.code, 64) || !str(v.message, 1024)) return fail(`bad ${v.t}`)
        const why = { code: v.code, message: v.message }
        if (v.t === 'gateway-failed') return { t: v.t, ...why }
        return str(v.address, 256) ? { t: v.t, address: v.address, ...why } : fail(`bad ${v.t}`)
      }
      case 'auth': {
        const c = client(v.client)
        if (!conn || !str(v.tokenHash, 128) || !c) return fail('bad auth')
        return { t: 'auth', conn, tokenHash: v.tokenHash, ...(v.client !== undefined ? { client: c } : {}) }
      }
      case 'redeem':
        if (!conn || !str(v.code, 64) || !str(v.name, 128)) return fail('bad redeem')
        return { t: 'redeem', conn, code: v.code, name: v.name }
      case 'call': {
        if (!conn) return fail('call needs a conn')
        const c = call(v)
        return 'error' in c ? c : { t: 'call', conn, ...c }
      }
      case 'conn-closed':
        if (!conn) return fail('bad conn-closed')
        return { t: 'conn-closed', conn }
      case 'subscribe': {
        if (!conn) return fail('subscribe needs a conn')
        const sub = subscribe(v)
        return 'error' in sub ? sub : { t: 'subscribe', conn, ...sub }
      }
      case 'unsubscribe':
        if (!conn || !str(v.sub, ID_MAX) || v.sub === '') return fail('bad unsubscribe')
        return { t: 'unsubscribe', conn, sub: v.sub }
      case 'phone-pair':
      case 'phone-hello':
      case 'phone-proof': {
        if (!conn) return fail(`${v.t} needs a conn`)
        const p = phone(v)
        return 'error' in p ? p : { ...p, conn }
      }
      default:
        return fail(`unknown link frame ${JSON.stringify(String(v.t)).slice(0, 40)}`)
    }
  }
  switch (v.t) {
    case 'authed':
      if (!conn || typeof v.ok !== 'boolean') return fail('bad authed')
      return {
        t: 'authed',
        conn,
        ok: v.ok,
        ...(isObj(v.hello) ? { hello: v.hello as unknown as HelloFrame } : {}),
        ...(v.code === 'RUNTIME_BUSY' || v.code === 'RUNTIME_OFFLINE' ? { code: v.code } : {})
      }
    case 'redeemed':
      if (!conn || typeof v.ok !== 'boolean') return fail('bad redeemed')
      return {
        t: 'redeemed',
        conn,
        ok: v.ok,
        ...(str(v.clientId, ID_MAX) ? { clientId: v.clientId } : {}),
        ...(str(v.token, 256) ? { token: v.token } : {}),
        ...(str(v.reason, 64) ? { reason: v.reason } : {})
      }
    case 'result':
      if (!conn || !str(v.id, ID_MAX) || typeof v.status !== 'number') return fail('bad result')
      return {
        t: 'result',
        conn,
        id: v.id,
        status: v.status,
        body: v.body,
        ...(v.replayed === true ? { replayed: true as const } : {}),
        ...(v.observed === true ? { observed: true as const } : {})
      }
    case 'close-conn':
      if (!conn || !str(v.code, 64)) return fail('bad close-conn')
      return { t: 'close-conn', conn, code: v.code }
    case 'phone':
      if (!conn || typeof v.then !== 'string' || !PHONE_NEXT.has(v.then) || !isObj(v.frame) || !PHONE_SERVER_FRAMES.has(String(v.frame.t))) return fail('bad phone')
      return { t: 'phone', conn, then: v.then as 'wait' | 'prove' | 'ready' | 'close', frame: v.frame as unknown as PhoneServerFrame }
    case 'chunk':
      if (!conn || !str(v.ref, ID_MAX) || !Number.isInteger(v.i) || !Number.isInteger(v.n) || !str(v.data, FRAME_CAP)) return fail('bad chunk')
      return { t: 'chunk', conn, ref: v.ref, i: v.i as number, n: v.n as number, data: v.data }
    default:
      if (typeof v.t === 'string' && SUBSCRIPTION_FRAMES.has(v.t)) {
        if (!conn) return fail(`${v.t} needs a conn`)
        const f = parseSubscriptionFrame(v)
        return 'error' in f ? f : { ...f, conn }
      }
      return fail(`unknown link frame ${JSON.stringify(String(v.t)).slice(0, 40)}`)
  }
}
