// PE-D part 2a: a plugin download follows redirects only to the host it started from or to the hosts GitHub serves
// release files from, and never to localhost or a loopback or private address.
import { describe, it, expect, vi } from 'vitest'
import { PLUGIN_FILE_HOSTS, createFetcher, redirectRefusal } from './fetchBytes'

/** A fetch that answers each address in `hops` with a redirect to the next, and the last with `bytes`. */
const chain = (hops: string[], bytes = 'ok'): typeof fetch =>
  (async (input: string | URL | Request) => {
    const at = String(input)
    const i = hops.indexOf(at)
    if (i >= 0 && i < hops.length - 1) return new Response(null, { status: 302, headers: { location: hops[i + 1] } })
    return new Response(bytes, { status: 200 })
  }) as typeof fetch

const get = (hops: string[]): Promise<Buffer> => createFetcher({ fetch: chain(hops) })(hops[0], 1024, 'the package')

describe('a download and its redirects', () => {
  it('follows a redirect to the same host and to a GitHub release file host', async () => {
    expect((await get(['https://example.com/a.tgz', 'https://example.com/b.tgz'])).toString()).toBe('ok')
    expect((await get(['https://github.com/o/r/releases/download/v1/x.tgz', 'https://release-assets.githubusercontent.com/x'])).toString()).toBe('ok')
  })

  it('refuses a redirect to another host, naming both', async () => {
    await expect(get(['https://example.com/a.tgz', 'https://evil.example.net/a.tgz'])).rejects.toThrow(
      'https://example.com/a.tgz redirects to https://evil.example.net/a.tgz, which is neither example.com nor a host Astera accepts plugin files from'
    )
  })

  // Review Focus 4: the person chose "always refused" for localhost and private addresses, the same host included
  it('refuses a redirect to localhost or a loopback or private address, even on the same host', async () => {
    for (const hops of [
      ['https://localhost:8443/i.json', 'https://localhost:8443/j.json'],
      ['https://example.com/a', 'https://127.0.0.1/a'],
      ['https://example.com/a', 'https://10.0.0.5/a'],
      ['https://example.com/a', 'https://[::1]/a']
    ])
      await expect(get(hops), hops[1]).rejects.toThrow(/redirects to/)
  })
})

// PE-D part 2a final review: the refusal names the hop that redirected, and every spelling of localhost is local
describe('a refused redirect on a longer chain', () => {
  it('names the address that redirected, not the first one', async () => {
    await expect(get(['https://example.com/a', 'https://example.com/b', 'https://evil.example.net/c'])).rejects.toThrow(
      'https://example.com/b redirects to https://evil.example.net/c, which is neither example.com nor a host Astera accepts plugin files from'
    )
  })

  it('takes localhost with a trailing dot and any name under localhost as local', () => {
    for (const next of ['https://localhost./a', 'https://api.localhost/a', 'https://LOCALHOST/a'])
      expect(redirectRefusal('https://example.com/a', next), next).toMatch(/a local or private address/)
  })
})

describe('redirectRefusal', () => {
  it('counts another port as another host, and ignores case', () => {
    expect(redirectRefusal('https://example.com/a', 'https://example.com:8443/a')).not.toBeNull()
    expect(redirectRefusal('https://Example.com/a', 'https://example.COM/b')).toBeNull()
  })

  it('takes each built-in host', () => {
    for (const host of PLUGIN_FILE_HOSTS) expect(redirectRefusal('https://example.com/a', `https://${host}/x`), host).toBeNull()
  })
})

// PE-E part 1: a person's cancel ends a download at once, and the bytes so far are reported as they come
describe('a cancelled download', () => {
  it('an aborted signal ends a download and reports the bytes so far', async () => {
    let pulls = 0
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulls++
        if (pulls === 1) return void c.enqueue(new Uint8Array(10))
        return new Promise<void>(() => {})
      }
    })
    const f = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch
    const ctl = new AbortController()
    const seen: number[] = []
    const reading = createFetcher({ fetch: f, idleMs: 60_000 })('https://x.example/a.tgz', 1024, 'the package', { signal: ctl.signal, onBytes: (n) => void seen.push(n) })
    await vi.waitFor(() => expect(seen).toEqual([10]))
    ctl.abort(new Error('a: cancelled'))
    await expect(reading).rejects.toThrow('a: cancelled')
  })
})
