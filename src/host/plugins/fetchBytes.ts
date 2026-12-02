// Bytes from an https address for the plugin catalog (Phase 4 final review m1, m2; moved out of catalogStore.ts for
// PE-C so the registry tools fetch the same way). Each redirect is followed by hand and must stay https; the answer
// may take `startMs` to start, then must keep coming (`idleMs` with nothing is too long); more than `max` bytes is
// refused while it is read.

/** How long an answer may take to start, and then how long it may go without sending anything: a large package on a slow
 *  link is fine as long as it keeps coming (final review m2). */
const FETCH_TIMEOUT_MS = 20_000
const IDLE_MS = 30_000
const MAX_REDIRECTS = 5

export const isHttpsUrl = (v: string): boolean => {
  try {
    return new URL(v).protocol === 'https:'
  } catch {
    return false
  }
}

export function createFetcher(d: { fetch?: typeof fetch; startMs?: number; idleMs?: number }): (url: string, max: number, what: string) => Promise<Buffer> {
  const doFetch = d.fetch ?? fetch
  const idleMs = d.idleMs ?? IDLE_MS
  const startMs = d.startMs ?? FETCH_TIMEOUT_MS

  /** One request whose answer must start within `startMs`. The time limit ends once the answer has started: fetch cuts
   *  the body too when its signal fires, so a signal that still fired later would end a download that is still coming
   *  (AbortSignal.timeout did, at 20 s in all). The body's own limit is the idle wait below. */
  async function fetchStarted(at: string): Promise<Response> {
    const started = new AbortController()
    const timer = setTimeout(() => started.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), startMs)
    try {
      return await doFetch(at, { signal: started.signal, redirect: 'manual' })
    } finally {
      clearTimeout(timer)
    }
  }

  return async function fetchBytes(url: string, max: number, what: string): Promise<Buffer> {
    let at = url
    let res: Response | null = null
    for (let hop = 0; ; hop++) {
      res = await fetchStarted(at)
      if (res.status < 300 || res.status >= 400) break
      const location = res.headers.get('location')
      if (location === null) throw new Error(`${what} answered ${res.status} with no address to go to`)
      const next = new URL(location, at).href
      if (!isHttpsUrl(next)) throw new Error(`${at} redirects to ${next}, not an https address`)
      if (hop >= MAX_REDIRECTS) throw new Error(`${what} redirects more than ${MAX_REDIRECTS} times`)
      at = next
    }
    if (res.url && !isHttpsUrl(res.url)) throw new Error(`${what} was answered from ${res.url}, not an https address`)
    if (!res.ok) throw new Error(`${what} answered ${res.status}`)
    if (!res.body) return Buffer.alloc(0)
    const reader = res.body.getReader()
    const parts: Buffer[] = []
    let size = 0
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const idle = new Promise<'idle'>((resolve) => {
        timer = setTimeout(() => resolve('idle'), idleMs)
      })
      const next = await Promise.race([reader.read(), idle]).finally(() => clearTimeout(timer))
      if (next === 'idle') {
        await reader.cancel().catch(() => {})
        throw new Error(`${what} stopped sending for ${idleMs} ms`)
      }
      const { done, value } = next
      if (done) break
      size += value.byteLength
      if (size > max) {
        await reader.cancel().catch(() => {})
        throw new Error(`${what} is larger than the ${max} bytes the catalog names`)
      }
      parts.push(Buffer.from(value))
    }
    return Buffer.concat(parts)
  }
}
