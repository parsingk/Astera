// The HTTP API client's snapshot (PE-02: "only the selected redacted snapshot goes to the Context Bridge"): one request
// and its response as Markdown, masked (lib/mask.js), each body cut at 64 KiB, for a file the person names in the
// project. That file is how an agent gets it: nothing is sent anywhere by it. A classic script with no DOM, using
// httpClient.mask and httpClient.response: tested in Node (test/snapshot.test.ts).
'use strict'
;(() => {
  const SNAPSHOT_BODY_MAX = 65536
  const mask = () => globalThis.httpClient.mask
  const response = () => globalThis.httpClient.response

  const two = (n) => String(n).padStart(2, '0')
  const stamp = (at) => {
    const d = new Date(at)
    return { file: `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}-${two(d.getUTCHours())}${two(d.getUTCMinutes())}`, text: `${d.toISOString().slice(0, 10)} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}` }
  }

  /** The suggested file name: the method, the host and the time in UTC. */
  function snapshotName(draft, now) {
    let host = 'request'
    try {
      host = new URL(draft.url).hostname || 'request'
    } catch {
      host = 'request'
    }
    const safe = (s) => s.replace(/[^A-Za-z0-9.-]/g, '-')
    return `request-${safe(draft.method)}-${safe(host)}-${stamp(now).file}.md`
  }

  /** `text` in a fenced block whose fence is longer than any backtick run inside it. */
  function fenced(text, lang) {
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
    const fence = '`'.repeat(Math.max(3, longest + 1))
    return `${fence}${lang}\n${text}\n${fence}`
  }

  /** `text` cut at SNAPSHOT_BODY_MAX UTF-8 bytes, and how many bytes were left out. */
  function cut(text) {
    const bytes = new TextEncoder().encode(text)
    if (bytes.length <= SNAPSHOT_BODY_MAX) return { text, left: 0 }
    const kept = new TextDecoder().decode(bytes.slice(0, SNAPSHOT_BODY_MAX)).replace(/\uFFFD+$/, '')
    return { text: kept, left: bytes.length - new TextEncoder().encode(kept).length }
  }

  const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ')
  function table(head, rows) {
    if (rows.length === 0) return []
    return [`| ${head[0]} | ${head[1]} |`, '|---|---|', ...rows.map(([a, b]) => `| ${cell(a)} | ${cell(b)} |`), '']
  }

  function body(text, lang) {
    const c = cut(text)
    const out = [fenced(c.text, lang), '']
    if (c.left > 0) out.push(`(Cut at 64 KiB: ${c.left.toLocaleString('en-US')} bytes were left out.)`, '')
    return out
  }

  /** The request and its response as Markdown, every credential masked. */
  function snapshotMarkdown(d) {
    const draft = mask().maskDraft(d.draft)
    const lines = [`# HTTP request, ${stamp(d.at).text} UTC`, '', '## Request', '', fenced(`${draft.method} ${draft.url}`, 'text'), '']
    lines.push(...table(['Query', 'Value'], draft.params.filter((p) => p.on && p.name !== '').map((p) => [p.name, p.value])))
    lines.push(...table(['Header', 'Value'], draft.headers.filter((h) => h.on && h.name !== '').map((h) => [h.name, h.value])))
    if (draft.bodyKind !== 'none' && draft.body !== '') lines.push(...body(draft.body, draft.bodyKind === 'json' ? 'json' : ''))
    lines.push('## Response', '')
    const res = d.response
    if (res === null) {
      lines.push('No answer: the request did not complete.', '')
      return lines.join('\n')
    }
    const view = response().viewOf(res)
    lines.push(`Status ${res.status}, ${response().formatMs(res.ms)}, ${response().formatBytes(view.bytes)}.`, '')
    if (view.truncated) lines.push('Astera cut the body at 20 MiB.', '')
    if (view.redirectedTo !== null) lines.push(`The request stopped at a redirect to ${mask().maskUrl(view.redirectedTo)}, which this plugin may not reach.`, '')
    lines.push(...table(['Header', 'Value'], Object.entries(mask().maskHeaderObject(res.headers))))
    // Masked whatever the content type says: a token answer can come as text/plain, with no type, or form-encoded
    if (view.kind === 'binary') lines.push(`The body is binary, ${response().formatBytes(view.bytes)}, and is not written here.`, '')
    else if (view.text !== '') lines.push(...body(mask().maskText(view.text), view.kind === 'json' ? 'json' : ''))
    return lines.join('\n')
  }

  ;(globalThis.httpClient ??= {}).snapshot = { SNAPSHOT_BODY_MAX, snapshotName, snapshotMarkdown }
})()
