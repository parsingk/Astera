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

  /**
   * What Copy puts on the clipboard (plugin panel theme design): the body as it came, never the pretty-printed text; or
   * why not: a binary body, a body Astera cut at 20 MiB, no body (a history entry kept without it), or a body whose
   * clipboard call ({ text } as JSON, as the bridge measures it) would pass `maxChars`.
   * @param {{ body?: unknown, bodyEncoding?: string, truncated?: boolean } | null} res
   * @param {number} maxChars
   */
  function copyTextOf(res, maxChars) {
    if (res === null || typeof res !== 'object' || typeof res.body !== 'string') return { ok: false, why: 'none' }
    if (res.bodyEncoding === 'base64') return { ok: false, why: 'binary' }
    if (res.truncated === true) return { ok: false, why: 'truncated' }
    if (JSON.stringify({ text: res.body }).length > maxChars) return { ok: false, why: 'tooLarge' }
    return { ok: true, text: res.body }
  }

  /** The longest JSON body shown coloured: past it, one span a token would be hundreds of thousands of elements. */
  const COLOUR_MAX = 200_000
  const BACKSLASH = String.fromCharCode(92)
  const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/
  const LITERAL = /^(?:true|false|null)/

  /**
   * Pretty JSON split for colouring (plugin panel theme design): a key, a string, a number, a literal (true, false, null),
   * or anything else (punctuation, spaces), in order, so their texts joined are the text. The page puts each in a text
   * node of its own; no HTML is made from the body.
   * @param {string} text
   * @returns {Array<{ kind: 'key' | 'string' | 'number' | 'literal' | 'other', text: string }>}
   */
  function jsonTokens(text) {
    /** @type {Array<{ kind: 'key' | 'string' | 'number' | 'literal' | 'other', text: string }>} */
    const out = []
    const other = (ch) => {
      const prev = out[out.length - 1]
      if (prev !== undefined && prev.kind === 'other') prev.text += ch
      else out.push({ kind: 'other', text: ch })
    }
    let i = 0
    while (i < text.length) {
      const ch = text[i]
      if (ch === '"') {
        let j = i + 1
        while (j < text.length && text[j] !== '"') j += text[j] === BACKSLASH ? 2 : 1
        const str = text.slice(i, j + 1)
        let k = j + 1
        while (k < text.length && (text[k] === ' ' || text[k] === '\n' || text[k] === '\r' || text[k] === '\t')) k++
        out.push({ kind: text[k] === ':' ? 'key' : 'string', text: str })
        i = j + 1
        continue
      }
      const rest = text.slice(i, i + 64)
      const num = ch === '-' || (ch >= '0' && ch <= '9') ? NUMBER.exec(rest) : null
      if (num !== null) {
        out.push({ kind: 'number', text: num[0] })
        i += num[0].length
        continue
      }
      const lit = ch === 't' || ch === 'f' || ch === 'n' ? LITERAL.exec(rest) : null
      if (lit !== null) {
        out.push({ kind: 'literal', text: lit[0] })
        i += lit[0].length
        continue
      }
      other(ch)
      i++
    }
    return out
  }

  /** Characters that read as nothing or turn text around (bidi controls, zero-width marks, control characters but a tab
   *  and a line break): an agent's request on a card shows each by its code, so what the person reads is what goes. */
  const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g
  const visibleText = (text) =>
    String(text).replace(HIDDEN, (c) => `\u27e8U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}\u27e9`)

  ;(globalThis.httpClient ??= {}).response = { viewOf, formatBytes, formatMs, copyTextOf, jsonTokens, visibleText, COLOUR_MAX }
})()
