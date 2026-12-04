// The HTTP API client's responses (PE-02): JSON pretty-printed, anything else as text (HTML is never rendered: it is
// shown as text), a binary body as its size, and what the broker says about a body it cut or a redirect it stopped at.
// A classic script with no DOM: tested in Node (test/response.test.ts).
'use strict'
;(() => {
  const contentType = (headers) => {
    for (const [name, value] of Object.entries(headers ?? {})) if (name.toLowerCase() === 'content-type') return String(value).toLowerCase()
    return ''
  }
  const namesJson = (type) => /(^|[\s;/+])json(\s*(;|$))/.test(type) || type.startsWith('application/json')

  /** The decoded size of a base64 body. */
  function base64Bytes(b64) {
    const s = b64.replace(/\s/g, '')
    const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0
    return Math.max(0, Math.floor((s.length * 3) / 4) - pad)
  }

  const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r'

  /** JSON indented by two spaces as JSON.stringify would, but with every string, number and literal as written: parsing
   *  would round a 64-bit ID (9007199254740993) or drop a trailing zero (1.10). null when the text is not JSON. */
  function prettyJson(text) {
    try {
      JSON.parse(text)
    } catch {
      return null
    }
    const out = []
    let depth = 0
    const line = () => `\n${'  '.repeat(depth)}`
    for (let i = 0; i < text.length; i++) {
      const c = text[i]
      if (isSpace(c)) continue
      if (c === '"') {
        let j = i + 1
        while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1
        out.push(text.slice(i, j + 1))
        i = j
      } else if (c === '{' || c === '[') {
        let j = i + 1
        while (isSpace(text[j])) j++
        if (text[j] === (c === '{' ? '}' : ']')) {
          out.push(c + text[j])
          i = j
        } else {
          depth++
          out.push(c + line())
        }
      } else if (c === '}' || c === ']') {
        depth--
        out.push(line() + c)
      } else if (c === ',') out.push(`,${line()}`)
      else if (c === ':') out.push(': ')
      else {
        let j = i
        while (j < text.length && !isSpace(text[j]) && !',:]}'.includes(text[j])) j++
        out.push(text.slice(i, j))
        i = j - 1
      }
    }
    return out.join('')
  }

  /** How a response is shown. */
  function viewOf(res) {
    const truncated = res.truncated === true
    const redirectedTo = typeof res.redirectedTo === 'string' ? res.redirectedTo : null
    if (res.bodyEncoding === 'base64') return { kind: 'binary', text: null, bytes: base64Bytes(res.body), truncated, redirectedTo }
    const bytes = new TextEncoder().encode(res.body).length
    // A body that says it is JSON and is not is shown as the text it is
    const pretty = namesJson(contentType(res.headers)) ? prettyJson(res.body) : null
    if (pretty !== null) return { kind: 'json', text: pretty, bytes, truncated, redirectedTo }
    return { kind: 'text', text: res.body, bytes, truncated, redirectedTo }
  }

  function formatBytes(n) {
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`
    return `${(n / 1024 / 1024).toFixed(1)} MiB`
  }

  const formatMs = (n) => (n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`)

  ;(globalThis.httpClient ??= {}).response = { viewOf, formatBytes, formatMs }
})()
