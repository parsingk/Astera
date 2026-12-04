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

  /** How a response is shown. */
  function viewOf(res) {
    const truncated = res.truncated === true
    const redirectedTo = typeof res.redirectedTo === 'string' ? res.redirectedTo : null
    if (res.bodyEncoding === 'base64') return { kind: 'binary', text: null, bytes: base64Bytes(res.body), truncated, redirectedTo }
    const bytes = new TextEncoder().encode(res.body).length
    if (namesJson(contentType(res.headers))) {
      try {
        return { kind: 'json', text: JSON.stringify(JSON.parse(res.body), null, 2), bytes, truncated, redirectedTo }
      } catch {
        // A body that says it is JSON and is not: shown as the text it is
      }
    }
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
