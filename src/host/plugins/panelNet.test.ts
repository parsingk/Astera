import { describe, it, expect, afterEach } from 'vitest'
import http from 'node:http'
import https from 'node:https'
import { generateKeyPairSync } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { createPanelNet, PanelNetRefused, type PanelNetRequest, type PanelSecret } from './panelNet'
import type { OriginGrant } from '../../core/plugins/broker'
import { buildCertificate, certificatePem } from '../../core/remote/cert'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of closers.splice(0)) await c()
})

/** A server on 127.0.0.1 that counts what reaches it; answers with `handler`. */
async function serve(handler: http.RequestListener, tls?: { key: string; cert: string }): Promise<{ port: number; hits: () => number }> {
  let hits = 0
  const counted: http.RequestListener = (req, res) => {
    hits += 1
    handler(req, res)
  }
  const server = tls ? https.createServer(tls, counted) : http.createServer(counted)
  const sockets = new Set<import('node:net').Socket>()
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  closers.push(
    () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy()
        server.close(() => r())
      })
  )
  return { port: (server.address() as AddressInfo).port, hits: () => hits }
}

const grant = (origin: string, access: 'read' | 'send' = 'send', priv = true): OriginGrant => ({ origin, access, private: priv, at: 1, by: 'prompt' })

/** A DNS that knows only the names given; each answer may be a list to step through. */
function names(map: Record<string, string | string[]>) {
  const calls: string[] = []
  const seen = new Map<string, number>()
  return {
    calls,
    lookup: async (host: string) => {
      calls.push(host)
      const v = map[host]
      if (v === undefined) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
      const i = seen.get(host) ?? 0
      seen.set(host, i + 1)
      const address = Array.isArray(v) ? v[Math.min(i, v.length - 1)] : v
      return [{ address, family: (address.includes(':') ? 6 : 4) as 4 | 6 }]
    }
  }
}

const refusal = async (p: Promise<unknown>): Promise<string> => {
  const e = await p.then(
    () => null,
    (x: unknown) => x
  )
  expect(e).toBeInstanceOf(PanelNetRefused)
  return (e as PanelNetRefused).code
}

const hang: http.RequestListener = () => {}

describe('the Host fetching for a panel', () => {
  const run = (
    net: ReturnType<typeof createPanelNet>,
    req: PanelNetRequest,
    o: { grants: OriginGrant[]; key?: string; secrets?: PanelSecret[]; redact?: string[] }
  ) => net.request({ plugin: 'p', key: o.key ?? 'k1', grants: o.grants, secrets: o.secrets ?? [], redact: o.redact ?? [], req })

  it('fetches a granted origin and pins the checked address', async () => {
    const s = await serve((_req, res) => {
      res.setHeader('x-a', '1')
      res.end('hello')
    })
    const dns = names({ 'api.test': '127.0.0.1' })
    const net = createPanelNet({ lookup: dns.lookup })
    const r = await run(net, { method: 'GET', url: `http://api.test:${s.port}/v1?q=1` }, { grants: [grant(`http://api.test:${s.port}`, 'read')] })
    expect(r).toMatchObject({ status: 200, body: 'hello', bodyEncoding: 'text', headers: expect.objectContaining({ 'x-a': '1' }) })
    expect(r.truncated).toBeUndefined()
    // api.test is in no real DNS: a second lookup would have failed
    expect(dns.calls).toEqual(['api.test'])
  })

  it('refuses POST with a read grant', async () => {
    const s = await serve((_req, res) => res.end('x'))
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    expect(await refusal(run(net, { method: 'POST', url: `http://api.test:${s.port}/`, body: 'a' }, { grants: [grant(`http://api.test:${s.port}`, 'read')] }))).toBe('NOT_GRANTED')
    expect(s.hits()).toBe(0)
  })

  it('refuses a private address for a grant without private', async () => {
    const s = await serve((_req, res) => res.end('x'))
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    expect(await refusal(run(net, { method: 'GET', url: `http://api.test:${s.port}/` }, { grants: [grant(`http://api.test:${s.port}`, 'read', false)] }))).toBe('PRIVATE_ADDRESS')
    expect(s.hits()).toBe(0)
  })

  it('refuses a metadata address even when granted', async () => {
    const net = createPanelNet({ lookup: names({ 'meta.test': '169.254.169.254' }).lookup })
    expect(await refusal(run(net, { method: 'GET', url: 'http://meta.test/latest' }, { grants: [grant('http://meta.test')] }))).toBe('BLOCKED_ADDRESS')
    expect(await refusal(run(net, { method: 'GET', url: 'http://169.254.169.254/latest' }, { grants: [grant('http://169.254.169.254')] }))).toBe('BLOCKED_ADDRESS')
  })

  it('refuses a name that now resolves to a private address', async () => {
    const net = createPanelNet({ lookup: names({ 'flip.test': ['93.184.216.34', '10.0.0.5'] }).lookup })
    const g = [grant('http://flip.test', 'read', false)]
    expect(await net.check({ grants: g, url: 'http://flip.test/', method: 'GET' })).toEqual({ ok: true })
    expect(await refusal(run(net, { method: 'GET', url: 'http://flip.test/' }, { grants: g }))).toBe('PRIVATE_ADDRESS')
  })

  it('says what a prompt needs: the origin, the access and where it points', async () => {
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1', 'lan.test': '192.168.1.9', 'pub.test': '93.184.216.34' }).lookup })
    expect(await net.check({ grants: [], url: 'http://api.test:8080/x?y', method: 'GET' })).toEqual({
      ok: false,
      code: 'NOT_GRANTED',
      origin: 'http://api.test:8080',
      need: 'read',
      place: 'loopback'
    })
    expect(await net.check({ grants: [], url: 'http://lan.test/', method: 'PUT' })).toMatchObject({ code: 'NOT_GRANTED', need: 'send', place: 'private' })
    expect(await net.check({ grants: [grant('http://pub.test', 'read', false)], url: 'http://pub.test/', method: 'POST' })).toMatchObject({ code: 'NOT_GRANTED', place: 'public' })
    expect(await net.check({ grants: [], url: 'ftp://pub.test/', method: 'GET' })).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
  })

  it('stops at a redirect to an ungranted origin with redirectedTo', async () => {
    const s = await serve((_req, res) => {
      res.statusCode = 302
      res.setHeader('location', 'http://other.test:9/secret/path?x=1')
      res.end('moved body')
    })
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1', 'other.test': '127.0.0.1' }).lookup })
    const r = await run(net, { method: 'GET', url: `http://api.test:${s.port}/go` }, { grants: [grant(`http://api.test:${s.port}`, 'read')] })
    expect(r).toMatchObject({ status: 302, body: '', redirectedTo: 'http://other.test:9' })
  })

  it('refuses an https to http redirect unless the http origin is granted', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const cert = certificatePem(buildCertificate({ privateKey, publicKey, runtimeId: 't', san: 'secure.test', now: new Date() }))
    const plain = await serve((_req, res) => res.end('plain'))
    const s = await serve(
      (_req, res) => {
        res.statusCode = 301
        res.setHeader('location', `http://secure.test:${plain.port}/`)
        res.end()
      },
      { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert }
    )
    const net = createPanelNet({ lookup: names({ 'secure.test': '127.0.0.1' }).lookup, ca: cert })
    const from = `https://secure.test:${s.port}`
    const stopped = await run(net, { method: 'GET', url: `${from}/` }, { grants: [grant(from, 'read')] })
    expect(stopped).toMatchObject({ status: 301, redirectedTo: `http://secure.test:${plain.port}` })
    expect(plain.hits()).toBe(0)
    const followed = await run(net, { method: 'GET', url: `${from}/` }, { grants: [grant(from, 'read'), grant(`http://secure.test:${plain.port}`, 'read')] })
    expect(followed).toMatchObject({ status: 200, body: 'plain' })
  })

  it('stops after five redirects', async () => {
    const s = await serve((req, res) => {
      res.statusCode = 302
      res.setHeader('location', `${req.url}x`)
      res.end()
    })
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    expect(await refusal(run(net, { method: 'GET', url: `http://api.test:${s.port}/a` }, { grants: [grant(`http://api.test:${s.port}`, 'read')] }))).toBe('REDIRECT_LIMIT')
    expect(s.hits()).toBe(6)
  })

  it('drops Authorization and Cookie on a cross-origin redirect, keeps them on the same origin', async () => {
    let seen: Record<string, string | undefined> = {}
    const b = await serve((req, res) => {
      seen = { auth: req.headers.authorization, cookie: req.headers.cookie }
      res.end('b')
    })
    const a = await serve((req, res) => {
      if (req.url === '/same') {
        seen = { auth: req.headers.authorization, cookie: req.headers.cookie }
        return void res.end('a')
      }
      res.statusCode = 307
      res.setHeader('location', req.url === '/cross' ? `http://b.test:${b.port}/` : '/same')
      res.end()
    })
    const net = createPanelNet({ lookup: names({ 'a.test': '127.0.0.1', 'b.test': '127.0.0.1' }).lookup })
    const grants = [grant(`http://a.test:${a.port}`), grant(`http://b.test:${b.port}`)]
    const headers = { Authorization: 'Bearer t0k', Cookie: 'sid=1' }
    await run(net, { method: 'GET', url: `http://a.test:${a.port}/cross`, headers }, { grants })
    expect(seen).toEqual({ auth: undefined, cookie: undefined })
    await run(net, { method: 'GET', url: `http://a.test:${a.port}/stay`, headers }, { grants })
    expect(seen).toEqual({ auth: 'Bearer t0k', cookie: 'sid=1' })
  })

  it('surfaces a TLS failure', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const cert = certificatePem(buildCertificate({ privateKey, publicKey, runtimeId: 't', san: 'secure.test', now: new Date() }))
    const s = await serve((_req, res) => res.end('x'), { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert })
    const net = createPanelNet({ lookup: names({ 'secure.test': '127.0.0.1' }).lookup })
    expect(await refusal(run(net, { method: 'GET', url: `https://secure.test:${s.port}/` }, { grants: [grant(`https://secure.test:${s.port}`, 'read')] }))).toBe('TLS')
    expect(s.hits()).toBe(0)
  })

  it('fetches over https with the test CA', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const cert = certificatePem(buildCertificate({ privateKey, publicKey, runtimeId: 't', san: 'secure.test', now: new Date() }))
    const s = await serve((_req, res) => res.end('safe'), { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert })
    const net = createPanelNet({ lookup: names({ 'secure.test': '127.0.0.1' }).lookup, ca: cert })
    expect(await run(net, { method: 'GET', url: `https://secure.test:${s.port}/` }, { grants: [grant(`https://secure.test:${s.port}`, 'read')] })).toMatchObject({
      status: 200,
      body: 'safe'
    })
  })

  it('cuts a response past 20 MiB and says so', async () => {
    const chunk = Buffer.alloc(1024 * 1024, 0x61)
    const s = await serve((_req, res) => {
      let n = 0
      const more = (): void => {
        while (n < 22) {
          n += 1
          if (!res.write(chunk)) return void res.once('drain', more)
        }
        res.end()
      }
      more()
    })
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const r = await run(net, { method: 'GET', url: `http://api.test:${s.port}/` }, { grants: [grant(`http://api.test:${s.port}`, 'read')] })
    expect(r.truncated).toBe(true)
    expect(r.body.length).toBe(20 * 1024 * 1024)
  })

  it('times out and cancels', async () => {
    const s = await serve(hang)
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const g = [grant(`http://api.test:${s.port}`, 'read')]
    expect(await refusal(run(net, { method: 'GET', url: `http://api.test:${s.port}/`, timeoutMs: 200 }, { grants: g }))).toBe('TIMEOUT')
    const going = run(net, { method: 'GET', url: `http://api.test:${s.port}/` }, { grants: g, key: 'k2' })
    await new Promise((r) => setTimeout(r, 100))
    expect(net.cancel('p', 'k2')).toBe(true)
    expect(await refusal(going)).toBe('CANCELLED')
    expect(net.cancel('p', 'k2')).toBe(false)
  })

  it('refuses a seventh request in flight, and cancelAll cancels every request of the plugin', async () => {
    const s = await serve(hang)
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const g = [grant(`http://api.test:${s.port}`, 'read')]
    const six = Array.from({ length: 6 }, (_, i) => run(net, { method: 'GET', url: `http://api.test:${s.port}/${i}` }, { grants: g, key: `k${i}` }))
    expect(await refusal(run(net, { method: 'GET', url: `http://api.test:${s.port}/7` }, { grants: g, key: 'k7' }))).toBe('TOO_MANY_REQUESTS')
    expect(net.cancelAll('p')).toBe(6)
    for (const p of six) expect(await refusal(p)).toBe('CANCELLED')
  })

  it('refuses a key already in flight', async () => {
    const s = await serve(hang)
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const g = [grant(`http://api.test:${s.port}`, 'read')]
    const first = run(net, { method: 'GET', url: `http://api.test:${s.port}/` }, { grants: g, key: 'same' })
    expect(await refusal(run(net, { method: 'GET', url: `http://api.test:${s.port}/` }, { grants: g, key: 'same' }))).toBe('BAD_REQUEST')
    net.cancelAll('p')
    await refusal(first)
  })

  it('refuses what it will not send: credentials in the URL, Host owned headers, a line break, a long timeout, a GET body', async () => {
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const g = [grant('http://api.test', 'send')]
    for (const req of [
      { method: 'GET', url: 'http://u:p@api.test/' },
      { method: 'GET', url: 'http://api.test/', headers: { Host: 'x' } },
      { method: 'GET', url: 'http://api.test/', headers: { 'X-A': 'a\r\nb' } },
      { method: 'GET', url: 'http://api.test/', timeoutMs: 200_000 },
      { method: 'GET', url: 'http://api.test/', body: 'x' },
      { method: 'TRACE', url: 'http://api.test/' },
      { method: 'GET', url: 'not a url' }
    ] as PanelNetRequest[])
      expect(await refusal(run(net, req, { grants: g })), JSON.stringify(req)).toBe('BAD_REQUEST')
  })

  describe('secrets by reference', () => {
    const secret = (origin: string, value = 's3cr et&x'): PanelSecret => ({ name: 'token', value, origins: [origin] })

    it('substitutes a secret in a header, the query and the body', async () => {
      let seen: Record<string, unknown> = {}
      const s = await serve((req, res) => {
        let body = ''
        req.on('data', (c: Buffer) => (body += c.toString()))
        req.on('end', () => {
          seen = { token: req.headers['x-token'], url: req.url, body }
          res.end('ok')
        })
      })
      const origin = `http://api.test:${s.port}`
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const r = await run(
        net,
        { method: 'POST', url: `${origin}/q?k={{secret:token}}&z=1`, headers: { 'X-Token': 'Bearer {{secret:token}}' }, body: 'v={{secret:token}}' },
        { grants: [grant(origin)], secrets: [secret(origin)] }
      )
      expect(r.status).toBe(200)
      expect(seen).toEqual({ token: 'Bearer s3cr et&x', url: '/q?k=s3cr%20et%26x&z=1', body: 'v=s3cr et&x' })
    })

    it('refuses an unknown secret and one not bound to the origin', async () => {
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const g = [grant('http://api.test'), grant('http://other.test')]
      expect(await refusal(run(net, { method: 'GET', url: 'http://api.test/', headers: { 'X-T': '{{secret:nope}}' } }, { grants: g, secrets: [secret('http://api.test')] }))).toBe(
        'SECRET_UNKNOWN'
      )
      expect(await refusal(run(net, { method: 'GET', url: 'http://api.test/?t={{secret:token}}' }, { grants: g, secrets: [secret('http://other.test')] }))).toBe(
        'SECRET_NOT_BOUND'
      )
    })

    it('a secret reference outside query, header or body is refused', async () => {
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const g = [grant('http://api.test')]
      const secrets = [secret('http://api.test')]
      expect(await refusal(run(net, { method: 'GET', url: 'http://api.test/{{secret:token}}/x' }, { grants: g, secrets }))).toBe('BAD_REQUEST')
      expect(await refusal(run(net, { method: 'GET', url: 'http://{{secret:token}}.api.test/' }, { grants: g, secrets }))).toBe('BAD_REQUEST')
      expect(await refusal(run(net, { method: 'GET', url: 'http://api.test/#{{secret:token}}' }, { grants: g, secrets }))).toBe('BAD_REQUEST')
    })

    it('does not follow a cross-origin redirect while carrying a secret', async () => {
      const b = await serve((_req, res) => res.end('b'))
      const a = await serve((_req, res) => {
        res.statusCode = 302
        res.setHeader('location', `http://b.test:${b.port}/`)
        res.end()
      })
      const net = createPanelNet({ lookup: names({ 'a.test': '127.0.0.1', 'b.test': '127.0.0.1' }).lookup })
      const from = `http://a.test:${a.port}`
      const r = await run(net, { method: 'GET', url: `${from}/`, headers: { Authorization: 'Bearer {{secret:token}}' } }, {
        grants: [grant(from), grant(`http://b.test:${b.port}`)],
        secrets: [{ name: 'token', value: 'abcdef', origins: [from, `http://b.test:${b.port}`] }]
      })
      expect(r).toMatchObject({ status: 302, redirectedTo: `http://b.test:${b.port}` })
      expect(b.hits()).toBe(0)
    })

    it('redacts every secret value echoed in the headers and body', async () => {
      const value = 'tok en/9'
      const s = await serve((_req, res) => {
        res.setHeader('x-echo', `got ${value}`)
        res.end(`raw ${value} encoded ${encodeURIComponent(value)} short ab`)
      })
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const r = await run(net, { method: 'GET', url: `http://api.test:${s.port}/` }, { grants: [grant(`http://api.test:${s.port}`, 'read')], redact: [value, 'ab'] })
      expect(r.headers['x-echo']).toBe('got [redacted]')
      expect(r.body).toBe('raw [redacted] encoded [redacted] short ab')
    })
  })

  it('answers base64 for a body that is not UTF-8', async () => {
    const s = await serve((_req, res) => res.end(Buffer.from([0xff, 0xfe, 0x00])))
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const r = await run(net, { method: 'GET', url: `http://api.test:${s.port}/` }, { grants: [grant(`http://api.test:${s.port}`, 'read')] })
    expect(r).toMatchObject({ bodyEncoding: 'base64', body: '//4A' })
  })
})
