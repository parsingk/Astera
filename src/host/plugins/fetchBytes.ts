// Bytes from an https address for the plugin catalog (Phase 4 final review m1, m2; moved out of catalogStore.ts for
// PE-C so the registry tools fetch the same way). Each redirect is followed by hand, must stay https, and may lead only
// where redirectRefusal allows (PE-D part 2a); the answer may take `startMs` to start, then must keep coming (`idleMs`
// with nothing is too long); more than `max` bytes is refused while it is read.
import { addressClass } from '../../core/plugins/broker'

/** How long an answer may take to start, and then how long it may go without sending anything: a large package on a slow
 *  link is fine as long as it keeps coming (final review m2). */
const FETCH_TIMEOUT_MS = 20_000
const IDLE_MS = 30_000
const MAX_REDIRECTS = 5

/** Where a redirect may lead besides the host a download started from (PE-D part 2a, spec §5.1 "redirect allowlist"):
 *  the hosts GitHub serves release files from (a release asset answers from github.com with a redirect to
 *  release-assets.githubusercontent.com, checked 2026-12-03; objects.githubusercontent.com is the host it used before),
 *  and Astera's own domain, so a custom domain later set on the catalog's GitHub Pages site does not cut every shipped
 *  Astera off from its catalog. */
export const PLUGIN_FILE_HOSTS: readonly string[] = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'astera.run']

/** Why a download that started at `start` may not follow a redirect to `next`, or null. The redirect goes to the same
 *  host (and port), or to one of PLUGIN_FILE_HOSTS, and never to localhost or a loopback or private address, not even
 *  on the same host: the files are pinned by their sha256, so this limit is about where Astera connects. */
export function redirectRefusal(start: string, next: string, at: string = start): string | null {
  const from = new URL(start)
  const to = new URL(next)
  const name = to.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '')
  const place = addressClass(name)
  // `at` is the hop that redirected, which a longer chain names rather than the first address (final review minor 7)
  if (name === 'localhost' || name.endsWith('.localhost') || place === 'loopback' || place === 'private' || place === 'blocked')
    return `${at} redirects to ${next}, a local or private address Astera does not fetch plugin files from`
  if (to.host.toLowerCase() === from.host.toLowerCase()) return null
  if (to.port === '' && PLUGIN_FILE_HOSTS.includes(name)) return null
  return `${at} redirects to ${next}, which is neither ${from.host.toLowerCase()} nor a host Astera accepts plugin files from`
}

export const isHttpsUrl = (v: string): boolean => {
  try {
    return new URL(v).protocol === 'https:'
  } catch {
    return false
  }
}

/** A person's cancel and a running count of the bytes (PE-E part 1). */
export interface FetchWatch {
  signal?: AbortSignal
  onBytes?: (got: number) => void
}

export function createFetcher(d: {
  fetch?: typeof fetch
  startMs?: number
  idleMs?: number
}): (url: string, max: number, what: string, o?: FetchWatch) => Promise<Buffer> {
  const doFetch = d.fetch ?? fetch
  const idleMs = d.idleMs ?? IDLE_MS
  const startMs = d.startMs ?? FETCH_TIMEOUT_MS

  /** One request whose answer must start within `startMs`. The time limit ends once the answer has started: fetch cuts
   *  the body too when its signal fires, so a signal that still fired later would end a download that is still coming
   *  (AbortSignal.timeout did, at 20 s in all). The body's own limit is the idle wait below. A person's cancel ends the
   *  wait too. */
  async function fetchStarted(at: string, cancel?: AbortSignal): Promise<Response> {
    const started = new AbortController()
    const timer = setTimeout(() => started.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), startMs)
    const onCancel = (): void => started.abort(cancel?.reason)
    cancel?.addEventListener('abort', onCancel, { once: true })
    try {
      return await doFetch(at, { signal: started.signal, redirect: 'manual' })
    } finally {
      clearTimeout(timer)
      cancel?.removeEventListener('abort', onCancel)
    }
  }

  return async function fetchBytes(url: string, max: number, what: string, o: FetchWatch = {}): Promise<Buffer> {
    const cancel = o.signal
    if (cancel?.aborted) throw cancel.reason
    let at = url
    let res: Response | null = null
    for (let hop = 0; ; hop++) {
      res = await fetchStarted(at, cancel)
      if (res.status < 300 || res.status >= 400) break
      const location = res.headers.get('location')
      if (location === null) throw new Error(`${what} answered ${res.status} with no address to go to`)
      const next = new URL(location, at).href
      if (!isHttpsUrl(next)) throw new Error(`${at} redirects to ${next}, not an https address`)
      const refused = redirectRefusal(url, next, at)
      if (refused !== null) throw new Error(refused)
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
      // A person's cancel ends the read at once (PE-E part 1)
      let onCancel: (() => void) | undefined
      const cancelled = new Promise<'cancelled'>((resolve) => {
        if (!cancel) return
        if (cancel.aborted) return resolve('cancelled')
        onCancel = () => resolve('cancelled')
        cancel.addEventListener('abort', onCancel, { once: true })
      })
      const next = await Promise.race([reader.read(), idle, cancelled]).finally(() => {
        clearTimeout(timer)
        if (onCancel) cancel?.removeEventListener('abort', onCancel)
      })
      if (next === 'cancelled') {
        await reader.cancel().catch(() => {})
        throw cancel?.reason
      }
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
      o.onBytes?.(size)
    }
    return Buffer.concat(parts)
  }
}
