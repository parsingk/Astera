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

  /** Headers with credentials masked; a Location's URL has its sensitive query values masked, since a redirect can
   *  carry a token there. */
  function maskHeaderObject(headers) {
    const out = {}
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (isSensitive(name)) out[name] = maskValue(value)
      else out[name] = /^(content-)?location$/i.test(name) ? maskUrl(String(value)) : value
    }
    return out
  }

  const decodedName = (raw) => {
    try {
      return decodeURIComponent(raw.replace(/\+/g, ' '))
    } catch {
      return raw
    }
  }

  /** name=value pairs joined by & (a query string or a form body), each sensitive value masked. */
  const maskPairs = (query) =>
    query
      .split('&')
      .map((pair) => {
        const eq = pair.indexOf('=')
        if (eq < 0 || !isSensitive(decodedName(pair.slice(0, eq)))) return pair
        return `${pair.slice(0, eq)}=${maskValue(pair.slice(eq + 1))}`
      })
      .join('&')

  /** The URL with each sensitive query parameter's value masked, everything else kept as written. */
  function maskUrl(url) {
    const hash = url.indexOf('#')
    const whole = hash >= 0 ? url.slice(0, hash) : url
    const tail = hash >= 0 ? url.slice(hash) : ''
    const q = whole.indexOf('?')
    if (q < 0) return url
    return `${whole.slice(0, q + 1)}${maskPairs(whole.slice(q + 1))}${tail}`
  }

  const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r'

  /** The index just past the string literal starting at `i` (a quote), or the text's end when it is not closed. */
  function stringEnd(text, i) {
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === '\\') j++
      else if (text[j] === '"') return j + 1
    }
    return text.length
  }

  const decodeString = (literal) => {
    try {
      return String(JSON.parse(literal))
    } catch {
      return literal.slice(1, -1)
    }
  }

  /** The index just past the value starting at `i`: a string, an object or array (to its match), a {{placeholder}}, or
   *  a scalar running to the next comma, bracket or line end. */
  function valueEnd(text, i) {
    if (text[i] === '"') return stringEnd(text, i)
    if (text.startsWith('{{', i)) {
      const close = text.indexOf('}}', i + 2)
      return close < 0 ? text.length : close + 2
    }
    if (text[i] === '{' || text[i] === '[') {
      let depth = 0
      for (let j = i; j < text.length; j++) {
        const c = text[j]
        if (c === '"') j = stringEnd(text, j) - 1
        else if (c === '{' || c === '[') depth++
        else if (c === '}' || c === ']') {
          depth--
          if (depth === 0) return j + 1
        }
      }
      return text.length
    }
    let j = i
    while (j < text.length && !',}]\n\r'.includes(text[j])) j++
    while (j > i && isSpace(text[j - 1])) j--
    return j
  }

  const WHOLE_SECRET_REF = /^\{\{secret:[A-Za-z0-9_.-]{1,73}\}\}$/

  /** A sensitive field's value masked: a string through maskValue (its literal kept when nothing changes), a bare secret
   *  reference kept, anything else (an object, an array, a number, a literal, a {{variable}}) as "••••". */
  function maskedValue(raw) {
    if (raw.startsWith('"')) {
      const decoded = decodeString(raw)
      const masked = maskValue(decoded)
      return masked === decoded ? raw : JSON.stringify(masked)
    }
    return WHOLE_SECRET_REF.test(raw) ? raw : JSON.stringify(MASK)
  }

  /** The value after each "name": whose name is sensitive, masked, at any depth; every other character as written, so
   *  numbers keep their digits, and a body that is JSON only once its {{variables}} are filled in is masked too. */
  function maskFields(text) {
    let out = ''
    let i = 0
    while (i < text.length) {
      const quote = text.indexOf('"', i)
      if (quote < 0) return out + text.slice(i)
      const end = stringEnd(text, quote)
      out += text.slice(i, end)
      i = end
      let j = i
      while (j < text.length && isSpace(text[j])) j++
      if (text[j] !== ':' || !isSensitive(decodeString(text.slice(quote, end)))) continue
      j++
      while (j < text.length && isSpace(text[j])) j++
      const v = valueEnd(text, j)
      out += text.slice(i, j) + maskedValue(text.slice(j, v))
      i = v
    }
    return out
  }

  const FORM = /^[^\s&=]+(=[^\s&]*)?(&[^\s&=]+(=[^\s&]*)?)*$/

  /** A body masked, whatever its kind or type: form fields (name=value&…) as a query string's, and any "name": value
   *  field as JSON's. Everything else is kept as written. */
  function maskText(text) {
    const core = text.trim()
    if (!core.includes('=') || !FORM.test(core)) return maskFields(text)
    const start = text.length - text.trimStart().length
    return text.slice(0, start) + maskPairs(core) + text.slice(start + core.length)
  }

  /** A draft as it may be kept: its URL, params, headers and body masked. */
  const maskDraft = (draft) => ({
    ...draft,
    url: maskUrl(draft.url),
    params: maskRows(draft.params),
    headers: maskRows(draft.headers),
    body: draft.bodyKind === 'none' ? draft.body : maskText(draft.body)
  })

  /** Whether a draft holds a value kept as •••• where it would be sent: that is not the value, which was not kept. */
  const holdsMask = (draft) =>
    draft.url.includes(MASK) ||
    [...draft.params, ...draft.headers].some((r) => r.on && (r.name.includes(MASK) || r.value.includes(MASK))) ||
    (draft.bodyKind !== 'none' && draft.body.includes(MASK))

  ;(globalThis.httpClient ??= {}).mask = { MASK, isSensitive, maskValue, maskRows, maskHeaderObject, maskUrl, maskText, maskDraft, holdsMask }
})()
