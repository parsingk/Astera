import { isIP } from 'node:net'

export type EndpointRefusal =
  | 'bad-url' | 'scheme' | 'userinfo' | 'unspecified' | 'link-local' | 'metadata' | 'multicast' | 'broadcast'
  | 'private' | 'not-allowed' | 'unresolved'

type Verdict = { ok: true } | { ok: false; reason: EndpointRefusal }
type AddrClass = 'unspecified' | 'link-local' | 'metadata' | 'multicast' | 'broadcast' | 'loopback' | 'private' | 'public'

interface Shape { url: URL; host: string; origin: string }

const stripBrackets = (h: string): string => (h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h)

/** `scheme://host:port` with the scheme's default port filled in and the host in lower case. */
function originOf(u: URL): string {
  const port = u.port || (u.protocol === 'https:' ? '443' : '80')
  return `${u.protocol}//${u.hostname.toLowerCase()}:${port}`
}

function shapeOf(baseUrl: string): { ok: true; shape: Shape } | { ok: false; reason: EndpointRefusal } {
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    return { ok: false, reason: 'bad-url' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'scheme' }
  if (url.username || url.password) return { ok: false, reason: 'userinfo' }
  return { ok: true, shape: { url, host: stripBrackets(url.hostname.toLowerCase()), origin: originOf(url) } }
}

function parseV4(s: string): number[] | null {
  const parts = s.split('.')
  if (parts.length !== 4) return null
  const out: number[] = []
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null
    const n = Number(p)
    if (n > 255) return null
    out.push(n)
  }
  return out
}

/** The 16 bytes of an IPv6 address, or null. Handles `::` and a trailing dotted IPv4. */
function parseV6(input: string): number[] | null {
  const s = input.split('%')[0]
  const halves = s.split('::')
  if (halves.length > 2) return null
  const toGroups = (part: string): number[] | null => {
    if (part === '') return []
    const groups: number[] = []
    const items = part.split(':')
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      if (i === items.length - 1 && item.includes('.')) {
        const v4 = parseV4(item)
        if (!v4) return null
        groups.push(v4[0] * 256 + v4[1], v4[2] * 256 + v4[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(item)) return null
        groups.push(parseInt(item, 16))
      }
    }
    return groups
  }
  const head = toGroups(halves[0])
  if (!head) return null
  let groups: number[]
  if (halves.length === 2) {
    const tail = toGroups(halves[1])
    if (!tail || head.length + tail.length > 7) return null
    groups = [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail]
  } else {
    groups = head
  }
  if (groups.length !== 8) return null
  return groups.flatMap((g) => [g >> 8, g & 255])
}

function classifyV4(b: readonly number[]): AddrClass {
  const [a, c] = b
  if (a === 0) return 'unspecified'
  if (a === 169 && c === 254) return 'link-local'
  if (a === 100 && c === 100 && b[2] === 100 && b[3] === 200) return 'metadata'
  if (a >= 224 && a <= 239) return 'multicast'
  if (b.every((x) => x === 255)) return 'broadcast'
  if (a === 127) return 'loopback'
  if (a === 10 || (a === 172 && c >= 16 && c <= 31) || (a === 192 && c === 168) || (a === 100 && c >= 64 && c <= 127)) return 'private'
  return 'public'
}

function classifyV6(b: readonly number[]): AddrClass {
  if (b.slice(0, 10).every((x) => x === 0) && b[10] === 255 && b[11] === 255) return classifyV4(b.slice(12))
  if (b.every((x) => x === 0)) return 'unspecified'
  if (b[0] === 0xff) return 'multicast'
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return 'link-local'
  // fd00:ec2::254 is the AWS metadata address; it lies inside fc00::/7, so it is judged before the private range.
  if (b[0] === 0xfd && b[1] === 0x00 && b[2] === 0x0e && b[3] === 0xc2 && b.slice(4, 14).every((x) => x === 0) && b[14] === 0x02 && b[15] === 0x54) {
    return 'metadata'
  }
  if (b.slice(0, 15).every((x) => x === 0) && b[15] === 1) return 'loopback'
  // IPv4-compatible (::/96) and NAT64 (64:ff9b::/96) addresses carry an IPv4 address in the last four bytes.
  if (b.slice(0, 12).every((x) => x === 0)) return classifyV4(b.slice(12))
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every((x) => x === 0)) return classifyV4(b.slice(12))
  if ((b[0] & 0xfe) === 0xfc) return 'private'
  return 'public'
}

function classify(address: string): AddrClass | null {
  const a = stripBrackets(address.trim())
  const kind = isIP(a.split('%')[0])
  if (kind === 4) {
    const b = parseV4(a)
    return b ? classifyV4(b) : null
  }
  if (kind === 6) {
    const b = parseV6(a)
    return b ? classifyV6(b) : null
  }
  return null
}

const ALWAYS_REFUSED: readonly AddrClass[] = ['unspecified', 'link-local', 'metadata', 'multicast', 'broadcast']

function isAllowedOrigin(origin: string, allowed: readonly string[]): boolean {
  return allowed.some((entry) => {
    try {
      const u = new URL(entry.trim())
      return (u.protocol === 'http:' || u.protocol === 'https:') && originOf(u) === origin
    } catch {
      return false
    }
  })
}

/** Judges an endpoint and the addresses its host resolves to. Every address must pass. Unspecified, link-local, metadata,
 *  multicast and broadcast addresses are refused even when the origin is allowed. */
export function endpointVerdict(
  baseUrl: string,
  addresses: readonly string[],
  o: { allowed: readonly string[]; provider: string }
): Verdict {
  const s = shapeOf(baseUrl)
  if (!s.ok) return s
  if (addresses.length === 0) return { ok: false, reason: 'unresolved' }
  const classes: AddrClass[] = []
  for (const a of addresses) {
    const c = classify(a)
    if (!c) return { ok: false, reason: 'unresolved' }
    classes.push(c)
  }
  for (const c of classes) {
    if ((ALWAYS_REFUSED as readonly string[]).includes(c)) return { ok: false, reason: c as EndpointRefusal }
  }
  const allowed = isAllowedOrigin(s.shape.origin, o.allowed)
  for (const c of classes) {
    if (c === 'loopback' && o.provider === 'ollama') continue
    if (allowed) continue
    return { ok: false, reason: c === 'private' ? 'private' : 'not-allowed' }
  }
  return { ok: true }
}

/** Resolves the host (a literal IP is not looked up) and judges it with `endpointVerdict`. */
export async function checkEndpoint(
  baseUrl: string,
  o: { allowed: readonly string[]; provider: string; lookup: (host: string) => Promise<string[]> }
): Promise<Verdict> {
  const s = shapeOf(baseUrl)
  if (!s.ok) return s
  let addresses: string[]
  if (isIP(s.shape.host)) {
    addresses = [s.shape.host]
  } else {
    try {
      addresses = await o.lookup(s.shape.host)
    } catch {
      return { ok: false, reason: 'unresolved' }
    }
  }
  return endpointVerdict(baseUrl, addresses, o)
}
