// The HTTP API client's requests (PE-02): a draft, the chosen environment's variables and the enabled rows become the
// request the panel broker takes (window.astera.net.request). Secrets are never filled in here: a {{secret:name}}
// reference reaches the broker as written, in a header value, a query value or the body, and the broker fills it in
// only for the origins the secret is bound to. A classic script with no DOM: tested in Node (test/request.test.ts).
'use strict'
;(() => {
  const METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
  const BODY_MAX = 10 * 1024 * 1024
  /** {{name}}: a variable. {{secret:name}} has a colon, so it is never one. */
  const VARIABLE = /\{\{([A-Za-z_][A-Za-z0-9_.-]*)\}\}/g
  const SECRET_REF = /(\{\{secret:[A-Za-z0-9_.-]{1,73}\}\})/

  const emptyDraft = () => ({ method: 'GET', url: '', params: [], headers: [], bodyKind: 'none', body: '', timeoutS: 30 })
  /** POST, PUT, PATCH and DELETE change something: the panel asks before it sends one. */
  const asksFirst = (method) => method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE'
  /** The broker refuses a body on GET and HEAD. */
  const takesBody = (method) => method !== 'GET' && method !== 'HEAD'

  const decode = (s) => {
    try {
      return decodeURIComponent(s.replace(/\+/g, ' '))
    } catch {
      return s
    }
  }

  /** A pasted URL's query moved into rows (decoded), its fragment dropped. Read by hand: a URL with {{variables}} is not
   *  one the URL parser takes yet. */
  function splitUrl(url) {
    const hash = url.indexOf('#')
    const whole = hash >= 0 ? url.slice(0, hash) : url
    const q = whole.indexOf('?')
    if (q < 0) return { base: whole, params: [] }
    const params = whole
      .slice(q + 1)
      .split('&')
      .filter((pair) => pair !== '')
      .map((pair) => {
        const eq = pair.indexOf('=')
        return { name: decode(eq >= 0 ? pair.slice(0, eq) : pair), value: eq >= 0 ? decode(pair.slice(eq + 1)) : '', on: true }
      })
    return { base: whole.slice(0, q), params }
  }

  /** `text` with each {{name}} from `vars`; the names it has no value for, each once. A value is put in as it is, so a
   *  value holding a {{secret:…}} reference passes it on. */
  function substitute(text, vars) {
    const missing = []
    const out = text.replace(VARIABLE, (all, name) => {
      if (Object.prototype.hasOwnProperty.call(vars, name)) return String(vars[name])
      if (!missing.includes(name)) missing.push(name)
      return all
    })
    return { text: out, missing }
  }

  /** A query component encoded, each {{secret:…}} reference left as written: the broker finds it there. */
  const encodeQueryValue = (s) =>
    s
      .split(SECRET_REF)
      .map((part, i) => (i % 2 === 1 ? part : encodeURIComponent(part)))
      .join('')

  /** UTF-8 bytes of `s`, counting no further than `limit + 1`. */
  function utf8Bytes(s, limit) {
    let n = 0
    for (let i = 0; i < s.length && n <= limit; i++) {
      const c = s.charCodeAt(i)
      if (c < 0x80) n += 1
      else if (c < 0x800) n += 2
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        n += 4
        i++
      } else n += 3
    }
    return n
  }

  function originOf(url) {
    try {
      return new URL(url).origin
    } catch {
      return null
    }
  }

  /** The request the broker takes, or why not: what the broker itself would refuse is said here, before a send. */
  function compose(draft, vars, id) {
    if (!Number.isFinite(draft.timeoutS) || draft.timeoutS < 1 || draft.timeoutS > 120) return { ok: false, reason: 'timeout' }
    const missing = []
    const sub = (text) => {
      const r = substitute(text, vars)
      for (const m of r.missing) if (!missing.includes(m)) missing.push(m)
      return r.text
    }
    const base = sub(draft.url.trim())
    const params = draft.params.filter((p) => p.on && p.name !== '').map((p) => `${encodeQueryValue(sub(p.name))}=${encodeQueryValue(sub(p.value))}`)
    const headers = {}
    for (const h of draft.headers) if (h.on && h.name.trim() !== '') headers[sub(h.name.trim())] = sub(h.value)
    const sendsBody = takesBody(draft.method) && draft.bodyKind !== 'none'
    const body = sendsBody ? sub(draft.body) : undefined
    if (missing.length > 0) return { ok: false, reason: 'missing', names: missing }
    const url = params.length === 0 ? base : `${base}${base.includes('?') ? '&' : '?'}${params.join('&')}`
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      return { ok: false, reason: 'url' }
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { ok: false, reason: 'scheme' }
    if (parsed.username !== '' || parsed.password !== '') return { ok: false, reason: 'userinfo' }
    if (sendsBody) {
      if (utf8Bytes(body, BODY_MAX) > BODY_MAX) return { ok: false, reason: 'body-size' }
      if (draft.bodyKind === 'json') {
        try {
          JSON.parse(body)
        } catch {
          return { ok: false, reason: 'json' }
        }
        if (!Object.keys(headers).some((n) => n.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json'
      }
    }
    const req = { method: draft.method, url, headers, timeoutMs: Math.round(draft.timeoutS * 1000), id }
    if (sendsBody) req.body = body
    return { ok: true, req, origin: parsed.origin }
  }

  ;(globalThis.httpClient ??= {}).request = { METHODS, BODY_MAX, emptyDraft, asksFirst, takesBody, splitUrl, substitute, compose, originOf }
})()
