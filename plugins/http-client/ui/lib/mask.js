// The HTTP API client's masking (PE-02 and the design's anti-goal: no secret, token or masked value in plain text in
// storage, an export, a snapshot or a log). Before anything is kept, exported or written: Authorization, Cookie,
// Set-Cookie, X-Api-Key, and any header, query parameter or JSON field whose name holds token, secret, password, key
// or auth, have their values masked. A {{secret:…}} reference holds no value and stays as it is. A classic script with
// no DOM: tested in Node (test/mask.test.ts).
'use strict'
;(() => {
  const MASK = '••••'
  const NAMED = new Set(['authorization', 'cookie', 'set-cookie', 'x-api-key'])
  const PART = /token|secret|password|key|auth/i
  const SECRET_REF = /(\{\{secret:[A-Za-z0-9_.-]{1,73}\}\})/
  const SCHEME = /^(\s*(?:Basic|Bearer|Digest|Token)\s+)/i

  /** Whether a header, query parameter or JSON field of this name holds a credential. Matched by substring, so some
   *  harmless names are masked too: masking too much is the safe side. */
  const isSensitive = (name) => NAMED.has(String(name).toLowerCase()) || PART.test(String(name))

  /** The span holding anything but spaces, masked, its surrounding spaces kept. */
  const maskSpan = (text) => text.replace(/\S(?:[\s\S]*\S)?/, MASK)

  /** A credential's value masked: its {{secret:…}} references and a leading auth scheme word kept. */
  function maskValue(value) {
    const parts = String(value).split(SECRET_REF)
    return parts
      .map((part, i) => {
        if (i % 2 === 1) return part
        if (i === 0) {
          const scheme = SCHEME.exec(part)
          if (scheme !== null) return scheme[1] + maskSpan(part.slice(scheme[1].length))
        }
        return maskSpan(part)
      })
      .join('')
  }

  const maskRows = (rows) => rows.map((r) => (isSensitive(r.name) ? { ...r, value: maskValue(r.value) } : { ...r }))

  function maskHeaderObject(headers) {
    const out = {}
    for (const [name, value] of Object.entries(headers ?? {})) out[name] = isSensitive(name) ? maskValue(value) : value
    return out
  }

  const decodedName = (raw) => {
    try {
      return decodeURIComponent(raw.replace(/\+/g, ' '))
    } catch {
      return raw
    }
  }

  /** The URL with each sensitive query parameter's value masked, everything else kept as written. */
  function maskUrl(url) {
    const hash = url.indexOf('#')
    const whole = hash >= 0 ? url.slice(0, hash) : url
    const tail = hash >= 0 ? url.slice(hash) : ''
    const q = whole.indexOf('?')
    if (q < 0) return url
    const query = whole
      .slice(q + 1)
      .split('&')
      .map((pair) => {
        const eq = pair.indexOf('=')
        if (eq < 0 || !isSensitive(decodedName(pair.slice(0, eq)))) return pair
        return `${pair.slice(0, eq)}=${maskValue(pair.slice(eq + 1))}`
      })
      .join('&')
    return `${whole.slice(0, q + 1)}${query}${tail}`
  }

  /** JSON with every sensitive field masked (a string through maskValue, anything else as MASK), at any depth, pretty
   *  printed; text that is not JSON as it is. */
  function maskJson(text) {
    let value
    try {
      value = JSON.parse(text)
    } catch {
      return text
    }
    const walk = (v) => {
      if (Array.isArray(v)) return v.map(walk)
      if (v === null || typeof v !== 'object') return v
      const out = {}
      for (const [k, x] of Object.entries(v)) out[k] = isSensitive(k) ? (typeof x === 'string' ? maskValue(x) : MASK) : walk(x)
      return out
    }
    return JSON.stringify(walk(value), null, 2)
  }

  /** A draft as it may be kept: its URL, params and headers masked, a JSON body masked, a text body as it is (nothing in
   *  it can be read for names). */
  const maskDraft = (draft) => ({
    ...draft,
    url: maskUrl(draft.url),
    params: maskRows(draft.params),
    headers: maskRows(draft.headers),
    body: draft.bodyKind === 'json' ? maskJson(draft.body) : draft.body
  })

  ;(globalThis.httpClient ??= {}).mask = { MASK, isSensitive, maskValue, maskRows, maskHeaderObject, maskUrl, maskJson, maskDraft }
})()
