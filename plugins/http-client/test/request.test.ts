// Composing a request (PE-02): a draft, its environment's variables and its enabled rows become the request the panel
// broker takes. Secrets are never filled in here: a {{secret:name}} reference reaches the broker as written, which
// fills it in only for the origins the secret is bound to.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { request } = loadUi(['lib/request.js'])
const draft = (over: Record<string, unknown> = {}) => ({ ...request.emptyDraft(), ...over })
const row = (name: string, value: string, on = true) => ({ name, value, on })

describe('composing a request', () => {
  it('starts from an empty GET', () => {
    expect(request.emptyDraft()).toEqual({ method: 'GET', url: '', params: [], headers: [], bodyKind: 'none', body: '', timeoutS: 30 })
    expect([...request.METHODS]).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
  })

  it('splits a pasted URL into its base and query rows', () => {
    expect(request.splitUrl('https://a.example/x?q=1&tag=a%20b#frag')).toEqual({ base: 'https://a.example/x', params: [row('q', '1'), row('tag', 'a b')] })
    expect(request.splitUrl('https://a.example/x')).toEqual({ base: 'https://a.example/x', params: [] })
    expect(request.splitUrl('{{base}}/u?k={{secret:key}}')).toEqual({ base: '{{base}}/u', params: [row('k', '{{secret:key}}')] })
  })

  // Review Focus 2
  it('substitutes variables and leaves secret references alone', () => {
    expect(request.substitute('{{base}}/u?k={{secret:key}}', { base: 'https://a.example' })).toEqual({ text: 'https://a.example/u?k={{secret:key}}', missing: [] })
    expect(request.substitute('{{auth}}', { auth: 'Bearer {{secret:tok}}' })).toEqual({ text: 'Bearer {{secret:tok}}', missing: [] })
    expect(request.substitute('{{a}} {{b}} {{a}}', {})).toEqual({ text: '{{a}} {{b}} {{a}}', missing: ['a', 'b'] })
  })

  it('composes the request the broker takes', () => {
    const d = draft({
      method: 'POST',
      url: 'https://a.example/x',
      params: [row('q', 'a b')],
      headers: [row('X-Off', '1', false)],
      bodyKind: 'json',
      body: '{"t":"{{secret:tok}}"}'
    })
    expect(request.compose(d, {}, 'r1')).toEqual({
      ok: true,
      req: { method: 'POST', url: 'https://a.example/x?q=a%20b', headers: { 'Content-Type': 'application/json' }, body: '{"t":"{{secret:tok}}"}', timeoutMs: 30000, id: 'r1' },
      origin: 'https://a.example'
    })
    const own = request.compose({ ...d, headers: [row('content-type', 'application/vnd.x+json')] }, {}, 'r2')
    expect(own.req.headers).toEqual({ 'content-type': 'application/vnd.x+json' })
  })

  // The broker finds a reference in the query as written: encoded braces would never be filled in
  it('keeps a secret reference in a query value as written, and encodes the rest', () => {
    const r = request.compose(draft({ url: '{{base}}/u', params: [row('k', '{{secret:key}}'), row('n&m', 'a=b c')] }), { base: 'https://a.example' }, 'r1')
    expect(r.req.url).toBe('https://a.example/u?k={{secret:key}}&n%26m=a%3Db%20c')
    expect(request.compose(draft({ url: 'https://a.example/u?x=1', params: [row('y', '2')] }), {}, 'r1').req.url).toBe('https://a.example/u?x=1&y=2')
  })

  it('drops the body of GET and HEAD', () => {
    for (const method of ['GET', 'HEAD']) {
      const r = request.compose(draft({ method, url: 'https://a.example/', bodyKind: 'text', body: 'x' }), {}, 'r1')
      expect(r.ok).toBe(true)
      expect(r.req.body).toBeUndefined()
    }
    expect(request.takesBody('GET')).toBe(false)
    expect(request.takesBody('OPTIONS')).toBe(true)
  })

  it('refuses what the broker would', () => {
    expect(request.compose(draft({ url: 'https://{{host}}/x' }), {}, 'r1')).toEqual({ ok: false, reason: 'missing', names: ['host'] })
    expect(request.compose(draft({ url: 'ftp://x.example/' }), {}, 'r1')).toMatchObject({ ok: false, reason: 'scheme' })
    expect(request.compose(draft({ url: 'https://u:p@a.example/' }), {}, 'r1')).toMatchObject({ ok: false, reason: 'userinfo' })
    expect(request.compose(draft({ url: 'not a url' }), {}, 'r1')).toMatchObject({ ok: false, reason: 'url' })
    expect(request.compose(draft({ method: 'POST', url: 'https://a.example/', bodyKind: 'json', body: '{x' }), {}, 'r1')).toMatchObject({ ok: false, reason: 'json' })
    const big = 'x'.repeat(10 * 1024 * 1024 + 1)
    expect(request.compose(draft({ method: 'POST', url: 'https://a.example/', bodyKind: 'text', body: big }), {}, 'r1')).toMatchObject({ ok: false, reason: 'body-size' })
    // UTF-8 bytes, not characters: 3.5 million three-byte characters pass 10 MiB
    expect(request.compose(draft({ method: 'POST', url: 'https://a.example/', bodyKind: 'text', body: '한'.repeat(3_500_000) }), {}, 'r1')).toMatchObject({ ok: false, reason: 'body-size' })
    expect(request.compose(draft({ url: 'https://a.example/', timeoutS: 0 }), {}, 'r1')).toMatchObject({ ok: false, reason: 'timeout' })
    expect(request.compose(draft({ url: 'https://a.example/', timeoutS: 121 }), {}, 'r1')).toMatchObject({ ok: false, reason: 'timeout' })
  })

  it('asks first for methods that change something', () => {
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(request.asksFirst(m), m).toBe(true)
    for (const m of ['GET', 'HEAD', 'OPTIONS']) expect(request.asksFirst(m), m).toBe(false)
  })

  it('names the origin of a URL', () => {
    expect(request.originOf('https://A.example:443/x?y')).toBe('https://a.example')
    expect(request.originOf('http://127.0.0.1:8080/')).toBe('http://127.0.0.1:8080')
    expect(request.originOf('nope')).toBeNull()
  })
})
