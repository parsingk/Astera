// The Host's network requests for a plugin's panels (Plugin Ecosystem PE-B part 1, design "Network"): only to origins the
// plugin holds a grant for, with the access the method needs; every address of the host checked and the connection
// made to the address that was checked (no second lookup, so a name cannot turn into an internal address between the
// check and the connect); redirects followed by hand, each hop checked again; TLS always verified; the panel's secrets
// substituted by reference and every secret value taken out of what comes back. Node's own http, https and dns only.
import http from 'node:http'
import https from 'node:https'
import { promises as dnsPromises, type LookupAddress, type LookupOptions } from 'node:dns'
import type { IncomingMessage, IncomingHttpHeaders } from 'node:http'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'
import {
  BROKER_LIMITS,
  BROKER_METHODS,
  SECRET_REF,
  accessFor,
  addressClass,
  headerRefusal,
  holdsGrant,
  originOf,
  redirectMethod,
  type AddressClass,
  type OriginAccess,
  type OriginGrant
} from '../../core/plugins/broker'

export interface PanelNetRequest {
  method: string
  url: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
}

export interface PanelNetResult {
  status: number
  headers: Record<string, string>
  body: string
  bodyEncoding: 'text' | 'base64'
  ms: number
  /** The body went past BROKER_LIMITS.responseBodyBytes and was cut there. */
  truncated?: true
  /** The request stopped at a redirect to this origin, which it may not follow. */
  redirectedTo?: string
}

/** A request the Host would not make, or one that failed, with the code the panel sees first. */
export class PanelNetRefused extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

/** What a request may do before it goes. NOT_GRANTED is said from the origin alone, no name resolved: nothing reaches a
 *  name server for an origin the person has not allowed. PRIVATE_ADDRESS is a granted name that resolved to this
 *  computer or the local network, which the person is asked about again. */
export type PanelNetCheck =
  | { ok: true }
  | { ok: false; code: 'NOT_GRANTED'; origin: string; need: OriginAccess; place: 'public' | 'loopback' | 'private' }
  | { ok: false; code: 'PRIVATE_ADDRESS'; origin: string; need: OriginAccess; place: 'loopback' | 'private'; message: string }
  | { ok: false; code: 'BLOCKED_ADDRESS' | 'BAD_REQUEST' | 'NETWORK'; message: string }

/** A secret the person entered for the plugin's panels, with the origins it may be sent to. */
export interface PanelSecret {
  name: string
  value: string
  origins: readonly string[]
}

type Address = { address: string; family: 4 | 6 }

const REDIRECTS = new Set([301, 302, 303, 307, 308])
const TLS_ERROR = /^(CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|HOSTNAME_MISMATCH)/
const RANK: Record<AddressClass, number> = { public: 0, loopback: 1, private: 2, blocked: 3 }
const REDACTED = '[redacted]'

const refused = (code: string, message: string): PanelNetRefused => new PanelNetRefused(code, message)
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const bare = (host: string): string => (host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host)

/** A lookup that answers only the address that was checked. */
const pinned =
  (a: Address) =>
  (_host: string, options: LookupOptions, cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void): void => {
    if (options.all) cb(null, [{ address: a.address, family: a.family }])
    else cb(null, a.address, a.family)
  }

/** What the panel asked for, checked, its secrets substituted. */
interface Prepared {
  url: URL
  method: string
  headers: Record<string, string>
  body: string | undefined
  timeoutMs: number
  carriesSecret: boolean
}

/** A request as the panel wrote it, checked for what it may carry: everything but its secrets. */
interface Shape {
  method: string
  headersIn: Record<string, string>
  body: string | undefined
  timeoutMs: number
  before: string
  query: string
  origin: string
  hostname: string
}

/** Headers that would let a panel read a secret back in a form redaction cannot see: a range of bytes, another charset. */
const SECRET_UNSAFE_HEADERS = new Set(['range', 'if-range', 'accept-charset'])
/** Response bytes a request carrying a secret is unpacked from before its secrets are taken out. */
const UNPACK: Record<string, (b: Buffer, o: { maxOutputLength: number }) => Buffer> = {
  gzip: gunzipSync,
  'x-gzip': gunzipSync,
  deflate: inflateSync,
  br: brotliDecompressSync
}
/** C0 controls but tab and the two line ends: text holding them goes as base64, which JSON does not grow sixfold. */
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/

function shapeOf(req: PanelNetRequest): Shape {
  if (typeof req !== 'object' || req === null) throw refused('BAD_REQUEST', 'a request is { method, url, headers?, body?, timeoutMs? }')
  const method = req.method
  if (typeof method !== 'string' || !(BROKER_METHODS as readonly string[]).includes(method))
    throw refused('BAD_REQUEST', `the method ${String(method)} is not one a panel may use (${BROKER_METHODS.join(', ')})`)
  if (typeof req.url !== 'string') throw refused('BAD_REQUEST', 'a request needs a url')
  const headersIn = req.headers ?? {}
  if (typeof headersIn !== 'object' || headersIn === null || Array.isArray(headersIn) || !Object.values(headersIn).every((v) => typeof v === 'string'))
    throw refused('BAD_REQUEST', 'headers are names and text values')
  if (req.body !== undefined && typeof req.body !== 'string') throw refused('BAD_REQUEST', 'a body is text')
  if ((method === 'GET' || method === 'HEAD') && req.body !== undefined) throw refused('BAD_REQUEST', `a ${method} request has no body`)
  const timeoutMs = req.timeoutMs ?? BROKER_LIMITS.timeoutMs
  if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > BROKER_LIMITS.timeoutMaxMs)
    throw refused('BAD_REQUEST', `timeoutMs is a whole number of milliseconds up to ${BROKER_LIMITS.timeoutMaxMs}`)
  for (const [name, value] of Object.entries(headersIn)) {
    const why = headerRefusal(name, value)
    if (why !== null) throw refused('BAD_REQUEST', why)
  }

  // A reference goes in a header value, a query value or the body: anywhere else in the URL it could choose the host
  const raw = req.url
  const hashAt = raw.indexOf('#')
  const queryAt = raw.indexOf('?')
  const end = hashAt >= 0 ? hashAt : raw.length
  const before = queryAt >= 0 && queryAt < end ? raw.slice(0, queryAt) : raw.slice(0, end)
  const query = queryAt >= 0 && queryAt < end ? raw.slice(queryAt, end) : ''
  const hash = hashAt >= 0 ? raw.slice(hashAt) : ''
  if (before.includes('{{secret:') || hash.includes('{{secret:'))
    throw refused('BAD_REQUEST', 'a secret reference goes in a header value, a query value or the body')

  let probe: URL
  try {
    probe = new URL(before + query)
  } catch {
    throw refused('BAD_REQUEST', `${raw.slice(0, 200)} is not a URL`)
  }
  if (probe.protocol !== 'https:' && probe.protocol !== 'http:') throw refused('BAD_REQUEST', 'a panel requests https:// or http:// only')
  if (probe.username !== '' || probe.password !== '') throw refused('BAD_REQUEST', 'a URL carries no user name or password: set a header with a secret reference')
  return { method, headersIn, body: req.body, timeoutMs, before, query, origin: probe.origin, hostname: probe.hostname }
}

function prepare(req: PanelNetRequest, secrets: readonly PanelSecret[]): Prepared {
  const { method, headersIn, timeoutMs, before, query, origin } = shapeOf(req)

  // The secrets named, each bound to this origin
  const named = new Set<string>()
  const scan = (text: string): void => {
    for (const m of text.matchAll(new RegExp(SECRET_REF.source, 'g'))) named.add(m[1].toLowerCase())
  }
  for (const v of Object.values(headersIn)) scan(v)
  scan(query)
  if (req.body !== undefined) scan(req.body)
  const valueOf = new Map<string, string>()
  for (const name of named) {
    const s = secrets.find((x) => x.name.toLowerCase() === name)
    if (!s) throw refused('SECRET_UNKNOWN', `the panel has no secret ${name}; ask the person for it with secrets.request`)
    if (!s.origins.includes(origin)) throw refused('SECRET_NOT_BOUND', `the secret ${name} may not be sent to ${origin}`)
    valueOf.set(name, s.value)
  }
  const put = (text: string, encode: boolean): string =>
    text.replace(new RegExp(SECRET_REF.source, 'g'), (_m, n: string) => {
      const v = valueOf.get(n.toLowerCase()) as string
      return encode ? encodeURIComponent(v) : v
    })
  const carriesSecret = named.size > 0
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(headersIn)) {
    const lower = name.toLowerCase()
    if (carriesSecret && SECRET_UNSAFE_HEADERS.has(lower)) throw refused('BAD_REQUEST', `a request carrying a secret sets no ${name} header`)
    // A request carrying a secret asks for its answer as it is: redaction reads the bytes that come back
    if (carriesSecret && lower === 'accept-encoding') continue
    const v = put(value, false)
    const why = headerRefusal(name, v)
    if (why !== null) throw refused('BAD_REQUEST', why)
    headers[name] = v
  }
  if (carriesSecret) headers['accept-encoding'] = 'identity'
  const body = req.body !== undefined ? put(req.body, false) : undefined
  if (body !== undefined && Buffer.byteLength(body) > BROKER_LIMITS.requestBodyBytes)
    throw refused('BAD_REQUEST', `a request body is at most ${BROKER_LIMITS.requestBodyBytes / 1024 / 1024} MiB`)
  return { url: new URL(before + put(query, true)), method, headers, body, timeoutMs, carriesSecret }
}

/** `text` with each character `escape` picks written as `\uXXXX`, its hex digits in the case asked for. */
const uEscape = (text: string, escape: (c: string) => boolean, upper: boolean): string =>
  [...text]
    .map((c) => {
      if (!escape(c)) return c
      let out = ''
      for (let i = 0; i < c.length; i++) {
        const hex = c.charCodeAt(i).toString(16).padStart(4, '0')
        out += `\\u${upper ? hex.toUpperCase() : hex}`
      }
      return out
    })
    .join('')
/** What Go's encoder escapes in a JSON string beyond JSON itself. */
const GO_ESCAPED = new Set(['<', '>', '&', ' ', ' '])

/** The values to take out of a response, longest first: each as it is and URL-encoded; as a JSON string holds it, also
 *  with `/` as `\/` (PHP), with `<`, `>`, `&` and the two line separators as `\u` escapes (Go), and with every character
 *  but a letter or digit as a `\u` escape in either case; and base64 and base64url, with and without padding. An endpoint
 *  that echoes a value another way (split, hashed, cut down) still hands it back (HTTP Client agent tools design,
 *  decision 5). */
function redactionTerms(values: readonly string[]): string[] {
  const out = new Set<string>()
  for (const v of values) {
    if (v.length < BROKER_LIMITS.redactMin) continue
    const json = JSON.stringify(v).slice(1, -1)
    const bytes = Buffer.from(v)
    const b64 = bytes.toString('base64')
    const b64url = bytes.toString('base64url')
    for (const form of [
      v,
      encodeURIComponent(v),
      json,
      json.replace(/\//g, '\\/'),
      uEscape(json, (c) => GO_ESCAPED.has(c), false),
      uEscape(v, (c) => !/^[A-Za-z0-9]$/.test(c), false),
      uEscape(v, (c) => !/^[A-Za-z0-9]$/.test(c), true),
      b64,
      b64.replace(/=+$/, ''),
      b64url,
      `${b64url}${'='.repeat((4 - (b64url.length % 4)) % 4)}`
    ])
      out.add(form)
  }
  return [...out].sort((a, b) => b.length - a.length)
}

const redactText = (s: string, terms: readonly string[]): string => terms.reduce((acc, t) => acc.split(t).join(REDACTED), s)

function redactBytes(buf: Buffer, terms: readonly string[]): Buffer {
  let out = buf
  const mark = Buffer.from(REDACTED)
  for (const t of terms) {
    const needle = Buffer.from(t)
    let at = out.indexOf(needle)
    if (at < 0) continue
    const parts: Buffer[] = []
    let from = 0
    while (at >= 0) {
      parts.push(out.subarray(from, at), mark)
      from = at + needle.length
      at = out.indexOf(needle, from)
    }
    parts.push(out.subarray(from))
    out = Buffer.concat(parts)
  }
  return out
}

function headersOf(h: IncomingHttpHeaders, terms: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, v] of Object.entries(h)) {
    if (v === undefined) continue
    const text = Array.isArray(v) ? v.join(name === 'set-cookie' ? '\n' : ', ') : v
    out[name] = redactText(text, terms)
  }
  return out
}

export function createPanelNet(d: {
  lookup?: (host: string) => Promise<Address[]>
  /** Tests only: an extra trusted CA. */
  ca?: string
  now?: () => number
} = {}): {
  check(a: { grants: readonly OriginGrant[]; req: PanelNetRequest }): Promise<PanelNetCheck>
  /** `only`: the origins this request may reach, its own and every redirect hop (each still needing its grant); a hop
   *  outside them stops the request with `redirectedTo`, as an ungranted one does (HTTP Client agent tools design §1). */
  request(a: { plugin: string; key: string; grants: readonly OriginGrant[]; secrets: readonly PanelSecret[]; redact: readonly string[]; req: PanelNetRequest; only?: readonly string[] }): Promise<PanelNetResult>
  cancel(plugin: string, key: string): boolean
  cancelAll(plugin?: string): number
} {
  const lookup =
    d.lookup ??
    (async (host: string): Promise<Address[]> =>
      (await dnsPromises.lookup(host, { all: true, verbatim: true })).map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 })))
  const now = d.now ?? Date.now
  /** Each plugin's requests in flight, by main's key. */
  const inflight = new Map<string, Map<string, (why: 'TIMEOUT' | 'CANCELLED') => void>>()

  /** Every address the host names: an address itself, or what DNS answers. */
  async function addressesOf(hostname: string): Promise<Address[]> {
    const host = bare(hostname)
    if (addressClass(host) !== null) return [{ address: host, family: host.includes(':') ? 6 : 4 }]
    let list: Address[]
    try {
      list = await lookup(host)
    } catch (e) {
      throw refused('NETWORK', `${host} could not be resolved: ${messageOf(e)}`)
    }
    if (list.length === 0) throw refused('NETWORK', `${host} has no address`)
    return list
  }

  /** The worst class among the addresses: what the request must be allowed to reach. */
  const worst = (list: Address[]): AddressClass =>
    list.map((a) => addressClass(a.address) ?? 'blocked').reduce((w, c) => (RANK[c] > RANK[w] ? c : w), 'public' as AddressClass)

  /** The addresses of a hop the grant lets it reach, or why not. */
  async function reachable(url: URL, g: OriginGrant): Promise<Address> {
    const list = await addressesOf(url.hostname)
    const place = worst(list)
    if (place === 'blocked') throw refused('BLOCKED_ADDRESS', `${bare(url.hostname)} points at an address no panel may reach`)
    if (place !== 'public' && !g.private) throw refused('PRIVATE_ADDRESS', `${bare(url.hostname)} points at this computer or the local network, which ${url.origin} was not allowed`)
    return list[0]
  }

  function send(url: URL, method: string, headers: Record<string, string>, body: string | undefined, at: Address, signal: AbortSignal): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const tls = url.protocol === 'https:'
      const options: https.RequestOptions = {
        method,
        headers: { ...headers, ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}) },
        agent: false,
        signal,
        // Not left to the environment: NODE_TLS_REJECT_UNAUTHORIZED=0 must not turn it off for a panel
        rejectUnauthorized: true,
        lookup: pinned(at) as never,
        ...(tls && d.ca !== undefined ? { ca: d.ca } : {})
      }
      const r = (tls ? https : http).request(url, options, resolve)
      r.on('error', reject)
      r.end(body)
    })
  }

  async function readBody(res: IncomingMessage): Promise<{ bytes: Buffer; truncated: boolean }> {
    const chunks: Buffer[] = []
    let size = 0
    let truncated = false
    await new Promise<void>((resolve, reject) => {
      res.on('data', (c: Buffer) => {
        if (truncated) return
        const room = BROKER_LIMITS.responseBodyBytes - size
        if (c.length > room) {
          chunks.push(c.subarray(0, room))
          size += room
          truncated = true
          res.destroy()
          return resolve()
        }
        chunks.push(c)
        size += c.length
      })
      res.on('end', resolve)
      res.on('error', (e) => (truncated ? resolve() : reject(e)))
    })
    return { bytes: Buffer.concat(chunks), truncated }
  }

  async function follow(p: Prepared, grants: readonly OriginGrant[], terms: readonly string[], signal: AbortSignal, started: number, only: readonly string[] | undefined): Promise<PanelNetResult> {
    let url = p.url
    let method = p.method
    let headers = { ...p.headers }
    let body = p.body
    for (let hop = 0; ; hop++) {
      const origin = url.origin
      const g = holdsGrant(grants, origin, accessFor(method))
      if (!g) throw refused('NOT_GRANTED', `${origin} was not allowed to be ${accessFor(method) === 'read' ? 'read' : 'sent to'} by this plugin`)
      const at = await reachable(url, g)
      const res = await send(url, method, headers, body, at, signal)
      const status = res.statusCode ?? 0
      const location = res.headers.location
      if (!REDIRECTS.has(status) || typeof location !== 'string') {
        const read = await readBody(res)
        let bytes = read.bytes
        let truncated = read.truncated
        const headers = headersOf(res.headers, terms)
        // A request carrying a secret asked for no encoding; a server that sent one anyway is unpacked here, so the secret
        // is found and taken out
        const encoding = (res.headers['content-encoding'] ?? 'identity').toLowerCase().trim()
        if (p.carriesSecret && encoding !== 'identity' && encoding !== '') {
          const unpack = UNPACK[encoding]
          if (!unpack || truncated) throw refused('ENCODING', `the answer came ${truncated ? 'too large to read' : `as ${encoding}`}, which Astera cannot check for the secret`)
          try {
            bytes = unpack(bytes, { maxOutputLength: BROKER_LIMITS.responseBodyBytes })
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ERR_BUFFER_TOO_LARGE') throw refused('ENCODING', `the ${encoding} answer could not be read`)
            truncated = true
            bytes = Buffer.alloc(0)
          }
          delete headers['content-encoding']
          delete headers['content-length']
        }
        const clean = redactBytes(bytes, terms)
        let text: string | null
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(clean)
          if (CONTROLS.test(text)) text = null
        } catch {
          text = null
        }
        return {
          status,
          headers,
          body: text ?? clean.toString('base64'),
          bodyEncoding: text !== null ? 'text' : 'base64',
          ms: now() - started,
          ...(truncated ? { truncated: true as const } : {})
        }
      }
      res.resume()
      if (hop === BROKER_LIMITS.redirectsMax) throw refused('REDIRECT_LIMIT', `more than ${BROKER_LIMITS.redirectsMax} redirects`)
      const stopAt = (to: string): PanelNetResult => ({ status, headers: headersOf(res.headers, terms), body: '', bodyEncoding: 'text', ms: now() - started, redirectedTo: to })
      let next: URL
      try {
        next = new URL(location, url)
      } catch {
        return stopAt('')
      }
      const nextOrigin = originOf(next.origin)
      if (nextOrigin === null) return stopAt(`${next.protocol}//${next.host}`)
      const cross = nextOrigin !== origin
      // A credential never follows to another server, which could echo it back transformed (design, secrets)
      if (cross && p.carriesSecret) return stopAt(nextOrigin)
      const nextMethod = redirectMethod(status, method)
      if (!holdsGrant(grants, nextOrigin, accessFor(nextMethod)) || (only !== undefined && !only.includes(nextOrigin))) return stopAt(nextOrigin)
      if (nextMethod !== method) {
        body = undefined
        headers = Object.fromEntries(Object.entries(headers).filter(([n]) => n.toLowerCase() !== 'content-type'))
      }
      if (cross) headers = Object.fromEntries(Object.entries(headers).filter(([n]) => !['authorization', 'cookie'].includes(n.toLowerCase())))
      url = next
      method = nextMethod
    }
  }

  return {
    async check({ grants, req }) {
      try {
        // Everything the request itself would be refused for, first: nobody is asked about a request that cannot go
        const shape = shapeOf(req)
        const need = accessFor(shape.method)
        const host = bare(shape.hostname)
        const literal = addressClass(host)
        if (literal === 'blocked') throw refused('BLOCKED_ADDRESS', `${host} is an address no panel may reach`)
        const g = holdsGrant(grants, shape.origin, need)
        if (!g) {
          // From the origin alone: a name is resolved only once the person allowed it, so no name server hears of it before
          const place = host === 'localhost' || host.endsWith('.localhost') ? 'loopback' : literal === 'loopback' || literal === 'private' ? literal : 'public'
          return { ok: false, code: 'NOT_GRANTED', origin: shape.origin, need, place }
        }
        const place = worst(await addressesOf(shape.hostname))
        if (place === 'blocked') throw refused('BLOCKED_ADDRESS', `${host} points at an address no panel may reach`)
        if (place !== 'public' && !g.private)
          return { ok: false, code: 'PRIVATE_ADDRESS', origin: shape.origin, need, place, message: `${host} points at this computer or the local network` }
        return { ok: true }
      } catch (e) {
        const r = e instanceof PanelNetRefused ? e : refused('NETWORK', messageOf(e))
        return { ok: false, code: r.code as 'BLOCKED_ADDRESS' | 'BAD_REQUEST' | 'NETWORK', message: r.message }
      }
    },

    async request(a) {
      const p = prepare(a.req, a.secrets)
      const own = originOf(p.url.origin)
      if (a.only !== undefined && (own === null || !a.only.includes(own)))
        throw refused('ORIGIN_NOT_LISTED', `${p.url.origin} is not one of the origins this request was kept to`)
      let mine = inflight.get(a.plugin)
      if (!mine) inflight.set(a.plugin, (mine = new Map()))
      if (mine.has(a.key)) throw refused('BAD_REQUEST', 'a request with this id is in flight')
      if (mine.size >= BROKER_LIMITS.inFlightPerPlugin) throw refused('TOO_MANY_REQUESTS', `at most ${BROKER_LIMITS.inFlightPerPlugin} requests at once`)
      const ctl = new AbortController()
      let why: 'TIMEOUT' | 'CANCELLED' | null = null
      const stop = (w: 'TIMEOUT' | 'CANCELLED'): void => {
        if (why !== null) return
        why = w
        ctl.abort()
      }
      mine.set(a.key, stop)
      const timer = setTimeout(() => stop('TIMEOUT'), p.timeoutMs)
      const started = now()
      try {
        return await follow(p, a.grants, redactionTerms(a.redact), ctl.signal, started, a.only)
      } catch (e) {
        if (why === 'TIMEOUT') throw refused('TIMEOUT', `no answer within ${p.timeoutMs / 1000} s`)
        if (why === 'CANCELLED') throw refused('CANCELLED', 'the request was cancelled')
        if (e instanceof PanelNetRefused) throw e
        const code = (e as NodeJS.ErrnoException).code ?? ''
        if (TLS_ERROR.test(code)) throw refused('TLS', `the server's certificate was refused: ${messageOf(e)}`)
        throw refused('NETWORK', redactText(messageOf(e), redactionTerms(a.redact)))
      } finally {
        clearTimeout(timer)
        mine.delete(a.key)
        if (mine.size === 0 && inflight.get(a.plugin) === mine) inflight.delete(a.plugin)
      }
    },

    cancel(plugin, key) {
      const stop = inflight.get(plugin)?.get(key)
      if (!stop) return false
      stop('CANCELLED')
      return true
    },

    cancelAll(plugin) {
      let n = 0
      for (const [p, mine] of inflight) {
        if (plugin !== undefined && p !== plugin) continue
        for (const stop of mine.values()) {
          stop('CANCELLED')
          n += 1
        }
      }
      return n
    }
  }
}
