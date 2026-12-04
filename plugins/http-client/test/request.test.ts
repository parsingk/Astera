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

  // Final review M9: the bridge measures the whole request as JSON, where each quote and line end takes two characters
  it('measures the body as the bridge does, escaped as JSON', () => {
    const quotes = '"'.repeat(6 * 1024 * 1024)
    expect(request.compose(draft({ method: 'POST', url: 'https://a.example/', bodyKind: 'text', body: quotes }), {}, 'r1')).toMatchObject({ ok: false, reason: 'body-size' })
    expect(request.compose(draft({ method: 'POST', url: 'https://a.example/', bodyKind: 'text', body: 'x'.repeat(6 * 1024 * 1024) }), {}, 'r1')).toMatchObject({ ok: true })
  })

  // Final review I1: a request reopened from history or a collection holds •••• where a credential was; sent, it failed
  // with "the server could not be reached" or a 401
  it('refuses a value kept as •••• where it would be sent', () => {
    const base = { url: 'https://a.example/x' }
    expect(request.compose(draft({ ...base, headers: [row('Authorization', 'Bearer ••••')] }), {}, 'r1')).toEqual({ ok: false, reason: 'masked' })
    expect(request.compose(draft({ url: 'https://a.example/x?api_key=••••' }), {}, 'r1')).toEqual({ ok: false, reason: 'masked' })
    expect(request.compose(draft({ ...base, params: [row('key', '••••')] }), {}, 'r1')).toEqual({ ok: false, reason: 'masked' })
    expect(request.compose(draft({ ...base, method: 'POST', bodyKind: 'json', body: '{"token": "••••"}' }), {}, 'r1')).toEqual({ ok: false, reason: 'masked' })
    expect(request.compose(draft({ ...base, headers: [row('Authorization', 'Bearer ••••', false)] }), {}, 'r1')).toMatchObject({ ok: true })
  })

  // Final review M4: a fragment before the query rows sent x#top?q=1, whose query the broker dropped
  it('leaves the fragment out, so the query rows are sent', () => {
    const c = request.compose(draft({ url: 'https://a.example/x#top', params: [row('q', '1')] }), {}, 'r1')
    expect(c.req.url).toBe('https://a.example/x?q=1')
    expect(request.compose(draft({ url: 'https://a.example/x?a=1#top' }), {}, 'r1').req.url).toBe('https://a.example/x?a=1')
  })

  // Final review M4: {{ tenant }} or a malformed placeholder went out as written, with no word
  it('takes a variable written with spaces and refuses a placeholder that is neither a variable nor a secret', () => {
    expect(request.compose(draft({ url: 'https://{{ host }}/x' }), { host: 'a.example' }, 'r1').req.url).toBe('https://a.example/x')
    expect(request.compose(draft({ url: 'https://a.example/{{ten ant}}' }), {}, 'r1')).toEqual({ ok: false, reason: 'placeholder', names: ['{{ten ant}}'] })
    const spaced = draft({ url: 'https://a.example/', headers: [row('Authorization', 'Bearer {{ secret:tok }}')] })
    expect(request.compose(spaced, {}, 'r1')).toEqual({ ok: false, reason: 'placeholder', names: ['{{ secret:tok }}'] })
    expect(request.compose(draft({ url: 'https://a.example/', headers: [row('Authorization', 'Bearer {{secret:tok}}')] }), {}, 'r1')).toMatchObject({ ok: true })
  })

  // Final review M7: the "Set" button's secret came from parsing Astera's English sentence
  it('names the secrets a request refers to', () => {
    const c = request.compose(draft({ method: 'POST', url: 'https://a.example/x', params: [row('k', '{{secret:qk}}')], headers: [row('Authorization', 'Bearer {{secret:tok}}')], bodyKind: 'json', body: '{"a":"{{secret:tok}}","b":"{{secret:bk}}"}' }), {}, 'r1')
    expect([...request.secretRefs(c.req)]).toEqual(['qk', 'tok', 'bk'])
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
