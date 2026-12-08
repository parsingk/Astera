// The panel broker's rules (Plugin Ecosystem PE-B part 1, docs/superpowers/specs/2026-12-02-plugin-panel-broker-design.md):
// what an origin is, which addresses a panel's request may reach, which headers it may set, how a redirect changes its
// method, and the limits. Node-free, so main, the Host and the renderer read the same rules.

/** The spec's numbers, in one place. */
export const BROKER_LIMITS = {
  requestBodyBytes: 10 * 1024 * 1024,
  responseBodyBytes: 20 * 1024 * 1024,
  timeoutMs: 30_000,
  timeoutMaxMs: 120_000,
  inFlightPerPlugin: 6,
  redirectsMax: 5,
  gestureMs: 5_000,
  payloadDefault: 64 * 1024,
  payloadLarge: 10 * 1024 * 1024,
  fileReadBytes: 5 * 1024 * 1024,
  storageBytes: 5 * 1024 * 1024,
  storageKeyMax: 128,
  hostMessageBytes: 64 * 1024,
  hostMessagesPerSecond: 20,
  declaredOriginsMax: 20,
  fileTypesMax: 20,
  secretLabelMax: 120,
  redactMin: 4
} as const

export type OriginAccess = 'read' | 'send'

/** One origin a plugin may reach (the plugin's record in plugins.json): granted with the install for an origin its
 *  manifest declares, or by the person answering a prompt. `private` lets it reach loopback and private addresses. */
export interface OriginGrant {
  origin: string
  access: OriginAccess
  private: boolean
  at: number
  by: 'install' | 'prompt'
}

/** `scheme://host[:port]` as URL writes it (scheme `https` or `http`, the default port dropped, the host lower-cased),
 *  or null for anything with userinfo, a path, a query, a fragment or a wildcard. */
export function originOf(input: unknown): string | null {
  if (typeof input !== 'string' || input === '' || input.includes('*')) return null
  let u: URL
  try {
    u = new URL(input)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '' || u.pathname !== '/') return null
  // A trailing `?` or `#` with nothing after it leaves search and hash empty: the text decides
  if (/[?#]/.test(input)) return null
  return u.origin
}

/** GET and HEAD read; every other method sends. */
export const accessFor = (method: string): OriginAccess => (method === 'GET' || method === 'HEAD' ? 'read' : 'send')

export const BROKER_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const

/** The headers the Host sets itself, which a panel may not. */
const HOST_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'keep-alive'])
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

/** Why a panel may not send this header, or null. */
export function headerRefusal(name: string, value: string): string | null {
  if (!TOKEN.test(name)) return `${JSON.stringify(name)} is not a header name`
  const lower = name.toLowerCase()
  if (HOST_HEADERS.has(lower) || lower.startsWith('proxy-')) return `${name} is set by Astera, not by a panel`
  if (/[\r\n\0]/.test(value)) return `the ${name} header holds a line break or NUL`
  return null
}

/** The method a redirect is followed with, as fetch does: a 303 becomes GET (HEAD stays HEAD), a 301 or 302 POST becomes
 *  GET, and the rest keep theirs. */
export function redirectMethod(status: number, method: string): string {
  if (status === 303) return method === 'HEAD' ? 'HEAD' : 'GET'
  if ((status === 301 || status === 302) && method === 'POST') return 'GET'
  return method
}

export type AddressClass = 'blocked' | 'loopback' | 'private' | 'public'

/** An IPv4 address as its four bytes, or null. */
function v4Bytes(ip: string): number[] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const bytes = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN))
  return bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255) ? bytes : null
}

/** An IPv6 address as its eight words, an embedded IPv4 tail read too, or null. */
function v6Words(ip: string): number[] | null {
  let s = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip
  const zone = s.indexOf('%')
  if (zone >= 0) s = s.slice(0, zone)
  if (!s.includes(':')) return null
  // A dotted IPv4 tail (`::ffff:1.2.3.4`) is two words, read apart from the rest
  let tail: number[] = []
  const lastColon = s.lastIndexOf(':')
  if (s.slice(lastColon + 1).includes('.')) {
    const b = v4Bytes(s.slice(lastColon + 1))
    if (!b) return null
    tail = [(b[0] << 8) | b[1], (b[2] << 8) | b[3]]
    s = s.slice(0, lastColon + 1)
    if (!s.endsWith('::')) s = s.slice(0, -1)
  }
  const want = 8 - tail.length
  const halves = s.split('::')
  if (halves.length > 2) return null
  const read = (part: string): number[] | null => {
    if (part === '') return []
    const out: number[] = []
    for (const h of part.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(h)) return null
      out.push(parseInt(h, 16))
    }
    return out
  }
  const head = read(halves[0])
  const rest = halves.length === 2 ? read(halves[1]) : []
  if (!head || !rest) return null
  if (halves.length === 1) return head.length === want ? [...head, ...tail] : null
  const fill = want - head.length - rest.length
  if (fill < 1) return null
  return [...head, ...Array<number>(fill).fill(0), ...rest, ...tail]
}

const inV4 = (b: number[], net: [number, number, number, number], bits: number): boolean => {
  const n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0
  const m = ((net[0] << 24) | (net[1] << 16) | (net[2] << 8) | net[3]) >>> 0
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  return (n & mask) === (m & mask)
}

function classV4(b: number[]): AddressClass {
  if (inV4(b, [169, 254, 0, 0], 16) || inV4(b, [0, 0, 0, 0], 8) || inV4(b, [224, 0, 0, 0], 4)) return 'blocked'
  if (b.join('.') === '100.100.100.200' || b.join('.') === '255.255.255.255') return 'blocked'
  if (inV4(b, [127, 0, 0, 0], 8)) return 'loopback'
  if (inV4(b, [10, 0, 0, 0], 8) || inV4(b, [172, 16, 0, 0], 12) || inV4(b, [192, 168, 0, 0], 16) || inV4(b, [100, 64, 0, 0], 10)) return 'private'
  return 'public'
}

/** Whether an address may be reached, and what a grant needs for it: `blocked` never (link-local, cloud metadata,
 *  unspecified, multicast, broadcast), `loopback` and `private` only with a private grant. Null when `ip` is not an
 *  address. An IPv4-mapped IPv6 address is read as its IPv4. */
export function addressClass(ip: string): AddressClass | null {
  const b4 = v4Bytes(ip)
  if (b4) return classV4(b4)
  const w = v6Words(ip)
  if (!w) return null
  // ::ffff:a.b.c.d
  if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return classV4([w[6] >> 8, w[6] & 0xff, w[7] >> 8, w[7] & 0xff])
  if (w.every((x) => x === 0)) return 'blocked'
  if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return 'loopback'
  // An IPv4 address carried inside: IPv4-compatible (::a.b.c.d), SIIT (::ffff:0:a.b.c.d), NAT64 (64:ff9b::/96) and 6to4
  // (2002::/16) reach that IPv4 address, so they are read by it
  const v4 = (hi: number, lo: number): AddressClass => classV4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff])
  if (w.slice(0, 6).every((x) => x === 0)) return v4(w[6], w[7])
  if (w.slice(0, 4).every((x) => x === 0) && w[4] === 0xffff && w[5] === 0) return v4(w[6], w[7])
  if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0)) return v4(w[6], w[7])
  if (w[0] === 0x2002) return v4(w[1], w[2])
  if ((w[0] & 0xffc0) === 0xfe80 || (w[0] & 0xff00) === 0xff00) return 'blocked'
  if (w[0] === 0xfd00 && w[1] === 0x0ec2 && w.slice(2, 7).every((x) => x === 0) && w[7] === 0x254) return 'blocked'
  if ((w[0] & 0xfe00) === 0xfc00) return 'private'
  return 'public'
}

/** Whether an origin's host is `localhost` or an address that is loopback or private: a declared origin granted at
 *  install reaches it as the person saw it named. */
export function isPrivateLiteral(origin: string): boolean {
  let host: string
  try {
    host = new URL(origin).hostname
  } catch {
    return false
  }
  if (host === 'localhost') return true
  const c = addressClass(host)
  return c === 'loopback' || c === 'private'
}

/** A reference to a panel-entered secret in a header value, a query value or a body. */
export const SECRET_REF = /\{\{secret:([A-Za-z0-9_.-]{1,73})\}\}/g

/** Basic auth built from a secret, in a header value only (batch D 1): `{{basic:<secret>:<user>}}`, the user
 *  percent-encoded and not secret, sent as `base64(user + ":" + secret)`. */
export const BASIC_REF = /\{\{basic:([A-Za-z0-9_.-]{1,73}):([^{}:\s]{1,320})\}\}/g

export function secretNamesIn(text: string): string[] {
  return [...text.matchAll(new RegExp(SECRET_REF.source, 'g')), ...text.matchAll(new RegExp(BASIC_REF.source, 'g'))].map((m) => m[1])
}

/** The grant that lets a request reach `origin` with `need`, or null: a send grant covers reading. */
export function holdsGrant(grants: readonly OriginGrant[], origin: string, need: OriginAccess): OriginGrant | null {
  return grants.find((g) => g.origin === origin && (need === 'read' || g.access === 'send')) ?? null
}

/** What main asks the person for a panel (main/plugins/panelAsk.ts sends it, the window shows it): a new origin, a
 *  secret, a file to pick or to name, and whether an open editor tab takes a panel's save. */
export type PanelAsk =
  | { kind: 'origin'; pluginName: string; origin: string; place: 'public' | 'loopback' | 'private'; need: OriginAccess }
  | { kind: 'secret'; pluginName: string; name: string; label: string; origins: string[] }
  | { kind: 'pick'; pluginName: string; panelTitle: string; root: string; extensions: string[] }
  | { kind: 'create'; pluginName: string; panelTitle: string; root: string; suggestedName: string; extensions: string[] }
  | { kind: 'editorSave'; path: string; text: string }

/** The window's answer to a PanelAsk, by its kind. */
export type PanelAnswer =
  /** `refuse` is a click on Refuse, held for this run; `later` is a prompt closed with no answer (Escape, outside it). */
  | { origin: 'read' | 'send' | 'refuse' | 'later' }
  /** No window took the ask. */
  | { noWindow: true }
  | { secret: { value: string; origins: string[] } | null }
  | { path: string | null }
  | { editor: 'absent' | 'dirty' | 'saved' | 'failed' }
