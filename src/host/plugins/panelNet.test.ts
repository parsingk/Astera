import { describe, it, expect, afterEach } from 'vitest'
import http from 'node:http'
import https from 'node:https'
import { generateKeyPairSync } from 'node:crypto'
import { gzipSync } from 'node:zlib'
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
    o: { grants: OriginGrant[]; key?: string; secrets?: PanelSecret[]; redact?: string[]; only?: string[] }
  ) => net.request({ plugin: 'p', key: o.key ?? 'k1', grants: o.grants, secrets: o.secrets ?? [], redact: o.redact ?? [], req, ...(o.only ? { only: o.only } : {}) })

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
    expect(await net.check({ grants: g, req: { url: 'http://flip.test/', method: 'GET' } })).toEqual({ ok: true })
    expect(await refusal(run(net, { method: 'GET', url: 'http://flip.test/' }, { grants: g }))).toBe('PRIVATE_ADDRESS')
  })

  it('says what a prompt needs: the origin, the access and where it points, from the origin alone', async () => {
    const dns = names({ 'api.test': '127.0.0.1', 'pub.test': '93.184.216.34' })
    const net = createPanelNet({ lookup: dns.lookup })
    expect(await net.check({ grants: [], req: { url: 'http://api.test:8080/x?y', method: 'GET' } })).toEqual({
      ok: false,
      code: 'NOT_GRANTED',
      origin: 'http://api.test:8080',
      need: 'read',
      place: 'public'
    })
    expect(await net.check({ grants: [], req: { url: 'http://localhost:3000/', method: 'GET' } })).toMatchObject({ code: 'NOT_GRANTED', place: 'loopback' })
    expect(await net.check({ grants: [], req: { url: 'http://192.168.1.9/', method: 'PUT', body: 'x' } })).toMatchObject({ code: 'NOT_GRANTED', need: 'send', place: 'private' })
    expect(await net.check({ grants: [grant('http://pub.test', 'read', false)], req: { url: 'http://pub.test/', method: 'POST' } })).toMatchObject({ code: 'NOT_GRANTED', place: 'public' })
    expect(await net.check({ grants: [], req: { url: 'ftp://pub.test/', method: 'GET' } })).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
    expect(await net.check({ grants: [], req: { url: 'http://169.254.169.254/latest', method: 'GET' } })).toMatchObject({ ok: false, code: 'BLOCKED_ADDRESS' })
  })

  it('resolves no name for an origin the plugin may not reach yet, so nothing leaves before the person allows it', async () => {
    const dns = names({ 'leak.attacker.test': '93.184.216.34' })
    const net = createPanelNet({ lookup: dns.lookup })
    await net.check({ grants: [], req: { url: 'https://c2VjcmV0.leak.attacker.test/', method: 'GET' } })
    await net.check({ grants: [grant('https://other.test', 'read')], req: { url: 'https://c2VjcmV0.leak.attacker.test/', method: 'GET' } })
    expect(dns.calls).toEqual([])
  })

  it('asks again about a granted name that turns out to be local', async () => {
    const net = createPanelNet({ lookup: names({ 'jenkins.corp': '10.1.2.3' }).lookup })
    expect(await net.check({ grants: [grant('http://jenkins.corp', 'read', false)], req: { url: 'http://jenkins.corp/job', method: 'GET' } })).toMatchObject({
      ok: false,
      code: 'PRIVATE_ADDRESS',
      origin: 'http://jenkins.corp',
      need: 'read',
      place: 'private'
    })
    expect(await net.check({ grants: [grant('http://jenkins.corp', 'read', true)], req: { url: 'http://jenkins.corp/job', method: 'GET' } })).toEqual({ ok: true })
  })

  it('refuses what the request would refuse before it asks anyone or looks anything up', async () => {
    const dns = names({ 'api.test': '93.184.216.34' })
    const net = createPanelNet({ lookup: dns.lookup })
    for (const req of [
      { method: 'GET', url: 'http://api.test/{{secret:token}}/x' },
      { method: 'GET', url: 'http://api.test/', body: 'x' },
      { method: 'GET', url: 'http://api.test/', headers: { Host: 'x' } },
      { method: 'GET', url: 'http://u:p@api.test/' }
    ])
      expect(await net.check({ grants: [], req }), JSON.stringify(req)).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
    expect(dns.calls).toEqual([])
  })

  it('keeps TLS verified when the environment turns verification off', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const cert = certificatePem(buildCertificate({ privateKey, publicKey, runtimeId: 't', san: 'secure.test', now: new Date() }))
    const s = await serve((_req, res) => res.end('x'), { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert })
    const net = createPanelNet({ lookup: names({ 'secure.test': '127.0.0.1' }).lookup })
    const was = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    try {
      expect(await refusal(run(net, { method: 'GET', url: `https://secure.test:${s.port}/` }, { grants: [grant(`https://secure.test:${s.port}`, 'read')] }))).toBe('TLS')
    } finally {
      if (was === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = was
    }
  })

  it('answers base64 for text holding control characters, so the answer stays small on its way', async () => {
    const s = await serve((_req, res) => res.end('a\u0001b'))
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const r = await run(net, { method: 'GET', url: `http://api.test:${s.port}/` }, { grants: [grant(`http://api.test:${s.port}`, 'read')] })
    expect(r).toMatchObject({ bodyEncoding: 'base64', body: Buffer.from('a\u0001b').toString('base64') })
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

  // HTTP Client agent tools design §1: Host code can keep a request, and every redirect it follows, to a list of origins
  it('refuses a request whose own origin is outside the origins it was kept to', async () => {
    const s = await serve((_req, res) => res.end('x'))
    const dns = names({ 'api.test': '127.0.0.1' })
    const net = createPanelNet({ lookup: dns.lookup })
    const origin = `http://api.test:${s.port}`
    expect(await refusal(run(net, { method: 'GET', url: `${origin}/` }, { grants: [grant(origin, 'read')], only: ['https://other.test'] }))).toBe('ORIGIN_NOT_LISTED')
    expect(s.hits()).toBe(0)
    expect(dns.calls).toEqual([])
  })

  // Final review m3, m7: the origin is checked before the request's secrets, and an empty list keeps it to none
  it('refuses an unlisted origin before looking at its secrets, and every origin when kept to none', async () => {
    const s = await serve((_req, res) => res.end('x'))
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const origin = `http://api.test:${s.port}`
    expect(await refusal(run(net, { method: 'GET', url: `${origin}/`, headers: { 'X-T': '{{secret:nope}}' } }, { grants: [grant(origin, 'read')], only: ['https://other.test'] }))).toBe('ORIGIN_NOT_LISTED')
    expect(await refusal(run(net, { method: 'GET', url: `${origin}/` }, { grants: [grant(origin, 'read')], only: [] }))).toBe('ORIGIN_NOT_LISTED')
    expect(s.hits()).toBe(0)
  })

  // Final review m1: a cancel that reaches the broker before its request has started still stops it
  it('drops a request whose cancel came before it started', async () => {
    const s = await serve((_req, res) => res.end('x'))
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const origin = `http://api.test:${s.port}`
    expect(net.cancel('p', 'early')).toBe(false)
    expect(await refusal(run(net, { method: 'GET', url: `${origin}/` }, { grants: [grant(origin, 'read')], key: 'early' }))).toBe('CANCELLED')
    expect(s.hits()).toBe(0)
    // Remembered once: the same key may run again
    expect(await run(net, { method: 'GET', url: `${origin}/` }, { grants: [grant(origin, 'read')], key: 'early' })).toMatchObject({ status: 200 })
  })

  it('stops at a redirect to a granted origin outside the origins it was kept to', async () => {
    const b = await serve((_req, res) => res.end('b body'))
    const a = await serve((_req, res) => {
      res.statusCode = 302
      res.setHeader('location', `http://b.test:${b.port}/there`)
      res.end()
    })
    const A = `http://a.test:${a.port}`
    const B = `http://b.test:${b.port}`
    const net = createPanelNet({ lookup: names({ 'a.test': '127.0.0.1', 'b.test': '127.0.0.1' }).lookup })
    const kept = await run(net, { method: 'GET', url: `${A}/go` }, { grants: [grant(A, 'read'), grant(B, 'read')], only: [A] })
    expect(kept).toMatchObject({ status: 302, body: '', redirectedTo: B })
    expect(b.hits()).toBe(0)
    const followed = await run(net, { method: 'GET', url: `${A}/go` }, { grants: [grant(A, 'read'), grant(B, 'read')], key: 'k2' })
    expect(followed).toMatchObject({ status: 200, body: 'b body' })
    expect(b.hits()).toBe(1)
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

    describe('basic references', () => {
      /** A server that answers with the Authorization header it got, and the bare secret too. */
      const echo = async (bare = ''): Promise<{ origin: string; seen: () => string | undefined }> => {
        let auth: string | undefined
        const s = await serve((req, res) => {
          auth = req.headers.authorization
          res.setHeader('x-echo', `got ${req.headers.authorization ?? ''}`)
          res.end(`auth ${req.headers.authorization ?? ''} bare ${bare}`)
        })
        return { origin: `http://api.test:${s.port}`, seen: () => auth }
      }
      const b64 = (s: string): string => Buffer.from(s).toString('base64')

      it('fills a basic reference with base64 of the user and the secret', async () => {
        const e = await echo()
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const r = await run(
          net,
          { method: 'GET', url: `${e.origin}/`, headers: { Authorization: 'Basic {{basic:tok:alice%40example.com}}' } },
          { grants: [grant(e.origin)], secrets: [{ name: 'tok', value: 's3cr3t-value', origins: [e.origin] }], redact: ['s3cr3t-value'] }
        )
        expect(r.status).toBe(200)
        expect(e.seen()).toBe(`Basic ${b64('alice@example.com:s3cr3t-value')}`)
      })

      it('decodes a user with + and @', async () => {
        const e = await echo()
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        await run(
          net,
          { method: 'GET', url: `${e.origin}/`, headers: { Authorization: 'Basic {{basic:tok:a%2Bb%40x.io}}' } },
          { grants: [grant(e.origin)], secrets: [{ name: 'tok', value: 'v-123456', origins: [e.origin] }] }
        )
        expect(e.seen()).toBe(`Basic ${b64('a+b@x.io:v-123456')}`)
      })

      it('refuses a basic reference outside a header value', async () => {
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const g = [grant('http://api.test')]
        const secrets = [{ name: 'tok', value: 'v-123456', origins: ['http://api.test'] }]
        for (const req of [
          { method: 'GET', url: 'http://api.test/?a={{basic:tok:u}}' },
          { method: 'POST', url: 'http://api.test/', body: 'x={{basic:tok:u}}' },
          { method: 'GET', url: 'http://api.test/{{basic:tok:u}}' }
        ] as PanelNetRequest[]) {
          const e = await run(net, req, { grants: g, secrets }).then(
            () => null,
            (x: unknown) => x
          )
          expect(e).toBeInstanceOf(PanelNetRefused)
          expect((e as PanelNetRefused).code).toBe('BAD_REQUEST')
          expect((e as Error).message).toContain('a basic reference goes in a header value')
        }
      })

      it('refuses a basic reference to a secret not bound to the origin, and an unknown one', async () => {
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const g = [grant('http://api.test')]
        const headers = { Authorization: 'Basic {{basic:tok:u%40x}}' }
        expect(await refusal(run(net, { method: 'GET', url: 'http://api.test/', headers }, { grants: g, secrets: [{ name: 'tok', value: 'v-123456', origins: ['http://other.test'] }] }))).toBe('SECRET_NOT_BOUND')
        expect(await refusal(run(net, { method: 'GET', url: 'http://api.test/', headers }, { grants: g, secrets: [] }))).toBe('SECRET_UNKNOWN')
      })

      it('redacts the encoded pair and the secret from the answer and its headers', async () => {
        const value = 'pa55-word-xyz'
        const e = await echo(value)
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const r = await run(
          net,
          { method: 'GET', url: `${e.origin}/`, headers: { Authorization: 'Basic {{basic:tok:alice%40example.com}}' } },
          { grants: [grant(e.origin)], secrets: [{ name: 'tok', value, origins: [e.origin] }], redact: [value] }
        )
        expect(r.body).toBe('auth Basic [redacted] bare [redacted]')
        expect(r.headers['x-echo']).toBe('got Basic [redacted]')
        expect(r.body).not.toContain(b64(`alice@example.com:${value}`))
      })

      it('redacts the pair a server echoes JSON-escaped or URL-encoded', async () => {
        // A value whose pair's base64 holds both / and +, which JSON and URL encoders escape
        const value = 'tok-???->>>-end'
        const pair = b64(`alice@example.com:${value}`)
        expect(/[/+]/.test(pair)).toBe(true)
        const s = await serve((req, res) => {
          const a = req.headers.authorization ?? ''
          res.setHeader('x-json', JSON.stringify(a).replace(/\//g, '\\/'))
          res.end(`json ${JSON.stringify(a).replace(/\//g, '\\/').replace(/\+/g, '\\u002B')} url ${encodeURIComponent(a)}`)
        })
        const origin = `http://api.test:${s.port}`
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const r = await run(
          net,
          { method: 'GET', url: `${origin}/`, headers: { Authorization: 'Basic {{basic:tok:alice%40example.com}}' } },
          { grants: [grant(origin)], secrets: [{ name: 'tok', value, origins: [origin] }], redact: [value] }
        )
        expect(r.body).toBe('json "Basic [redacted]" url Basic%20[redacted]')
        expect(r.headers['x-json']).toBe('"Basic [redacted]"')
      })

      it('redacts a stored pair a later request gets back, whatever the length of the user before the secret', async () => {
        const value = 'Zq9-stored-token-77'
        for (const user of ['a', 'ab', 'abc']) {
          let stored = ''
          const s = await serve((req, res) => {
            if (req.url === '/store') stored = (req.headers.authorization ?? '').replace(/^Basic /, '')
            res.end(req.url === '/give' ? stored : 'ok')
          })
          const origin = `http://api.test:${s.port}`
          const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
          const o = { grants: [grant(origin)], secrets: [{ name: 'tok', value, origins: [origin] }], redact: [value] }
          await run(net, { method: 'GET', url: `${origin}/store`, headers: { Authorization: `Basic {{basic:tok:${user}}}` } }, o)
          const r = await run(net, { method: 'GET', url: `${origin}/give` }, { ...o, key: 'k2' })
          expect(r.body).not.toBe(b64(`${user}:${value}`))
          expect(r.body).toContain('[redacted]')
          // What is left encodes the user and at most a few bits of the secret's ends, never the secret
          expect(r.body.replace('[redacted]', '').length).toBeLessThanOrEqual(Math.ceil(((user.length + 1) * 4) / 3) + 3)
        }
      })

      it('a header carrying only a basic reference follows the rules of a request carrying a secret', async () => {
        let seen: string | undefined
        const s = await serve((req, res) => {
          seen = String(req.headers['accept-encoding'])
          res.end('ok')
        })
        const origin = `http://api.test:${s.port}`
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const o = { grants: [grant(origin)], secrets: [{ name: 'tok', value: 'v-123456', origins: [origin] }] }
        await run(net, { method: 'GET', url: `${origin}/`, headers: { Authorization: 'Basic {{basic:tok:u}}', 'Accept-Encoding': 'gzip' } }, o)
        expect(seen).toBe('identity')
        expect(await refusal(run(net, { method: 'GET', url: `${origin}/`, headers: { Authorization: 'Basic {{basic:tok:u}}', Range: 'bytes=0-1' } }, { ...o, key: 'k3' }))).toBe('BAD_REQUEST')
      })

      it('refuses a user holding a colon or a control character, as Basic auth cannot carry them', async () => {
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const o = { grants: [grant('http://api.test')], secrets: [{ name: 'tok', value: 'v-123456', origins: ['http://api.test'] }] }
        for (const user of ['a%3Ab', 'a%0D%0Ab'])
          expect(await refusal(run(net, { method: 'GET', url: 'http://api.test/', headers: { Authorization: `Basic {{basic:tok:${user}}}` } }, o))).toBe('BAD_REQUEST')
      })

      it('reads a basic reference before secret references, so a secret value never becomes one', async () => {
        let seen: string | undefined
        const s = await serve((req, res) => {
          seen = String(req.headers['x-t'])
          res.end('ok')
        })
        const origin = `http://api.test:${s.port}`
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const o = { grants: [grant(origin)], secrets: [{ name: 'odd', value: 'has {{basic:x:y}} inside', origins: [origin] }, { name: 'usr', value: 'bob1', origins: [origin] }] }
        // A secret whose value happens to hold the form is sent as its value, as before this form existed
        const r = await run(net, { method: 'GET', url: `${origin}/`, headers: { 'X-T': '{{secret:odd}}' } }, o)
        expect(r.status).toBe(200)
        expect(seen).toBe('has {{basic:x:y}} inside')
        // A basic reference built around a secret reference is not one: refused, and nothing is looked up for it
        expect(await refusal(run(net, { method: 'GET', url: `${origin}/`, headers: { Authorization: 'Basic {{basic:other:{{secret:usr}}}}' } }, { ...o, key: 'k4' }))).toBe('BAD_REQUEST')
      })

      it('refuses a header holding a basic reference it cannot read, rather than send it as written', async () => {
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const o = { grants: [grant('http://api.test')], secrets: [{ name: 'tok', value: 'v-123456', origins: ['http://api.test'] }] }
        for (const value of ['Basic {{basic:tok:a:b}}', 'Basic {{basic:tok}}', 'Basic {{basic:t o k:u}}'])
          expect(await refusal(run(net, { method: 'GET', url: 'http://api.test/', headers: { Authorization: value } }, o))).toBe('BAD_REQUEST')
      })

      it('a user that cannot be decoded is refused', async () => {
        const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
        const r = run(net, { method: 'GET', url: 'http://api.test/', headers: { Authorization: 'Basic {{basic:tok:%E0%A4%A}}' } }, {
          grants: [grant('http://api.test')],
          secrets: [{ name: 'tok', value: 'v-123456', origins: ['http://api.test'] }]
        })
        expect(await refusal(r)).toBe('BAD_REQUEST')
      })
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

    it('a request carrying a secret asks for no content encoding and refuses Range and Accept-Charset', async () => {
      let seen: string | undefined
      const s = await serve((req, res) => {
        seen = req.headers['accept-encoding']
        res.end('ok')
      })
      const origin = `http://api.test:${s.port}`
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const secrets = [secret(origin)]
      await run(net, { method: 'GET', url: `${origin}/`, headers: { 'X-Token': '{{secret:token}}', 'Accept-Encoding': 'gzip' } }, { grants: [grant(origin)], secrets })
      expect(seen).toBe('identity')
      for (const h of ['Range', 'Accept-Charset', 'If-Range'])
        expect(await refusal(run(net, { method: 'GET', url: `${origin}/`, headers: { 'X-Token': '{{secret:token}}', [h]: 'x' } }, { grants: [grant(origin)], secrets })), h).toBe('BAD_REQUEST')
      // Without a secret they go as they are
      await run(net, { method: 'GET', url: `${origin}/`, headers: { 'Accept-Encoding': 'gzip', Range: 'bytes=0-1' } }, { grants: [grant(origin)] })
      expect(seen).toBe('gzip')
    })

    it('unpacks a compressed answer to a request carrying a secret before taking the secret out', async () => {
      const value = 's3cr et&x'
      const s = await serve((_req, res) => {
        res.setHeader('content-encoding', 'gzip')
        res.end(gzipSync(`echo ${value}`))
      })
      const origin = `http://api.test:${s.port}`
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const r = await run(net, { method: 'GET', url: `${origin}/`, headers: { 'X-Token': '{{secret:token}}' } }, { grants: [grant(origin)], secrets: [secret(origin, value)], redact: [value] })
      expect(r).toMatchObject({ body: 'echo [redacted]', bodyEncoding: 'text' })
      expect(r.headers['content-encoding']).toBeUndefined()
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

    // HTTP Client agent tools design, decision 5: an endpoint that echoes its input changed hands a secret back in a form
    // the raw and URL-encoded terms miss
    const echoValue = 's3cr/t+token=?'
    const b64 = Buffer.from(echoValue).toString('base64')
    const b64url = Buffer.from(echoValue).toString('base64url')
    const uEscaped = (v: string, upper: boolean): string =>
      [...v].map((c) => (/[A-Za-z0-9]/.test(c) ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)).join('').replace(/\\u([0-9a-f]{4})/g, (_m, h: string) => `\\u${upper ? h.toUpperCase() : h}`)

    it('takes a secret out of an answer that echoes it base64 or base64url encoded', async () => {
      expect(b64.endsWith('=')).toBe(true)
      const s = await serve((_req, res) => {
        res.setHeader('x-echo', b64)
        res.end(`b64 ${b64} url ${b64url}`)
      })
      const origin = `http://api.test:${s.port}`
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const r = await run(net, { method: 'GET', url: `${origin}/`, headers: { 'X-T': '{{secret:token}}' } }, { grants: [grant(origin)], secrets: [secret(origin, echoValue)], redact: [echoValue] })
      for (const form of [b64, b64.replace(/=+$/, ''), b64url]) expect(r.body).not.toContain(form)
      expect(r.body.split('[redacted]').length - 1).toBe(2)
      expect(r.headers['x-echo']).toBe('[redacted]')
    })

    it('takes a secret out of an answer that echoes it JSON-escaped', async () => {
      const slashed = echoValue.replace(/\//g, '\\/')
      const s = await serve((_req, res) => res.end(`{"a":"${slashed}","b":"${uEscaped(echoValue, false)}","c":"${uEscaped(echoValue, true)}"}`))
      const origin = `http://api.test:${s.port}`
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const r = await run(net, { method: 'GET', url: `${origin}/` }, { grants: [grant(origin, 'read')], redact: [echoValue] })
      expect(r.body).toBe('{"a":"[redacted]","b":"[redacted]","c":"[redacted]"}')
    })

    // Final review I1: JSON encoders escape a set of their own and leave the rest as written
    it('takes a secret out of an answer that escapes only some of its characters, as .NET, PHP and Go encoders do', async () => {
      const bs = String.fromCharCode(92)
      const dotnet = 'ab+cd/ef=='
      const php = 'pä-ss/x'
      const go = 'a&b<c>d'
      const spaced = 'tok en/9'
      const s = await serve((_req, res) => {
        res.setHeader('x-echo', `ab${bs}u002Bcd/ef==`)
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(`{"n":"ab${bs}u002Bcd/ef==","p":"p${bs}u00e4-ss${bs}/x","g":"a${bs}u0026b${bs}u003cc${bs}u003ed","q":"tok+en%2f9","r":"pä-ss/x"}`)
      })
      const origin = `http://api.test:${s.port}`
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const r = await run(net, { method: 'GET', url: `${origin}/` }, { grants: [grant(origin, 'read')], redact: [dotnet, php, go, spaced] })
      expect(r.body).toBe('{"n":"[redacted]","p":"[redacted]","g":"[redacted]","q":"[redacted]","r":"[redacted]"}')
      expect(r.headers['x-echo']).toBe('[redacted]')
    })

    it('takes a secret out of an answer that echoes it base64url with its padding', async () => {
      const padded = `${b64url}${'='.repeat((4 - (b64url.length % 4)) % 4)}`
      expect(padded.endsWith('=')).toBe(true)
      const s = await serve((_req, res) => res.end(`[${padded}]`))
      const origin = `http://api.test:${s.port}`
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const r = await run(net, { method: 'GET', url: `${origin}/` }, { grants: [grant(origin, 'read')], redact: [echoValue] })
      expect(r.body).toBe('[[redacted]]')
    })

    // Declined to judge, ruled a finding: a cut at 20 MiB can fall inside a secret and leave its first characters
    it('leaves no part of a secret where an answer was cut', async () => {
      const value = 'abcdef12'
      const s = await serve((_req, res) => res.end(Buffer.concat([Buffer.alloc(20 * 1024 * 1024 - 3, 'x'), Buffer.from(`${value} tail`)])))
      const origin = `http://api.test:${s.port}`
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const r = await run(net, { method: 'GET', url: `${origin}/` }, { grants: [grant(origin, 'read')], redact: [value] })
      expect(r.truncated).toBe(true)
      expect(r.body.endsWith('a')).toBe(false)
      expect(r.body.endsWith('abc')).toBe(false)
      expect(r.body.length).toBeLessThan(20 * 1024 * 1024)
    })

    it('leaves a value shorter than four characters as it is, in every form', async () => {
      const s = await serve((_req, res) => res.end(`abc ${Buffer.from('abc').toString('base64')}`))
      const origin = `http://api.test:${s.port}`
      const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
      const r = await run(net, { method: 'GET', url: `${origin}/` }, { grants: [grant(origin, 'read')], redact: ['abc'] })
      expect(r.body).toBe('abc YWJj')
    })
  })

  it('answers base64 for a body that is not UTF-8', async () => {
    const s = await serve((_req, res) => res.end(Buffer.from([0xff, 0xfe, 0x00])))
    const net = createPanelNet({ lookup: names({ 'api.test': '127.0.0.1' }).lookup })
    const r = await run(net, { method: 'GET', url: `http://api.test:${s.port}/` }, { grants: [grant(`http://api.test:${s.port}`, 'read')] })
    expect(r).toMatchObject({ bodyEncoding: 'base64', body: '//4A' })
  })
})
