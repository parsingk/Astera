// Jira Integration's shared Jira helpers (batch D design §2 to §5): a site's address, the REST v3 base (the site, or
// api.atlassian.com for a token with scopes), JQL the plugin builds and quotes itself (nobody types JQL), the dates JQL
// reads in the account's zone, and Atlassian Document Format both ways. Shared by the panel and the Host code
// (lib/ui.mjs). The token is never here: requests carry `Authorization: Basic {{basic:<secret>:<email>}}`, which Astera's
// broker fills in for the address the secret is bound to. A classic script with no DOM: tested in Node (test/jira.test.ts).
'use strict'
;(() => {
  const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
  const CONTROLS = /[\x00-\x1f\x7f]/g

  /** A site's address as the person typed it: https, or http on this computer only, with no user, password, query or
   *  hash; answers its origin (a Jira Cloud site is served at its root). */
  function normalizeSite(input) {
    let u
    try {
      u = new URL(String(input).trim())
    } catch {
      return { ok: false, problem: 'pNotAUrl' }
    }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) return { ok: false, problem: 'pNotHttps' }
    if (u.username !== '' || u.password !== '') return { ok: false, problem: 'pCredentials' }
    if (u.search !== '' || u.hash !== '') return { ok: false, problem: 'pQueryOrHash' }
    return { ok: true, site: u.origin }
  }

  /** Where a connection's REST v3 calls go: its site, or api.atlassian.com by its cloud id for a token with scopes. */
  function apiBase(c) {
    return c.scoped ? `https://api.atlassian.com/ex/jira/${c.cloudId}/rest/api/3` : `${c.site}/rest/api/3`
  }

  /** A Jira project key: an upper-case letter, then letters, digits or underscores, 2 to 30 in all. */
  const goodProjectKey = (k) => typeof k === 'string' && /^[A-Z][A-Z0-9_]{1,29}$/.test(k)

  /** One JQL string literal of anything: control characters and line ends become spaces, backslashes and quotes are
   *  escaped. No value the plugin puts in JQL is ever written any other way. */
  function quote(v) {
    return `"${String(v).replace(CONTROLS, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  }

  const list = (xs) => `(${xs.map(quote).join(', ')})`

  /** The JQL of a watch, a search or a job source page, from structured filters only, newest updated first. */
  /** Jira's status categories by their fixed ids, the same on a site in any language (a name may be translated). */
  const CATEGORY_IDS = { 'To Do': 2, 'In Progress': 4, Done: 3 }
  /** Lucene's syntax characters: Jira reads the inside of a text search as Lucene, and answers 400 on a stray one. */
  const LUCENE = /[+\-&|!(){}[\]^"~*?:\\/]/g

  function buildJql(f) {
    const parts = [`project = ${quote(f.project)}`]
    if (Array.isArray(f.labels) && f.labels.length > 0) parts.push(`labels in ${list(f.labels)}`)
    if (f.assignee === 'me') parts.push('assignee = currentUser()')
    else if (f.assignee === 'unassigned') parts.push('assignee is EMPTY')
    if (Array.isArray(f.types) && f.types.length > 0) parts.push(`issuetype in ${list(f.types)}`)
    if (Array.isArray(f.statusCategories) && f.statusCategories.length > 0)
      parts.push(`statusCategory in (${f.statusCategories.map((c) => CATEGORY_IDS[c] ?? quote(c)).join(', ')})`)
    if (Array.isArray(f.ids) && f.ids.length > 0) {
      if (!f.ids.every((x) => /^\d{1,18}$/.test(String(x)))) throw new Error('an issue id is a number')
      parts.push(`id in (${f.ids.join(', ')})`)
    }
    if (typeof f.updatedSince === 'string' && f.updatedSince !== '') parts.push(`updated >= ${quote(f.updatedSince)}`)
    const words = typeof f.text === 'string' ? f.text.replace(LUCENE, ' ').replace(/\s+/g, ' ').trim() : ''
    if (words !== '') parts.push(`text ~ ${quote(words)}`)
    return `${parts.join(' AND ')} ORDER BY updated DESC`
  }

  /** The longest a rate limit is waited out, and the wait when Jira says nothing. */
  const RATE_MAX_MS = 10 * 60 * 1000
  const RATE_DEFAULT_MS = 60 * 1000

  /** What an answer's status means: ok, a refused token, no access, not there, a rate limit (with how long to wait, from
   *  `Retry-After` in seconds), Jira failing, or anything else. */
  function classify(status, headers, _now) {
    if (status >= 200 && status < 300) return { kind: 'ok' }
    if (status === 401) return { kind: 'auth' }
    if (status === 403) return { kind: 'forbidden' }
    if (status === 404) return { kind: 'not-found' }
    if (status === 429) {
      const raw = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === 'retry-after')?.[1]
      const s = Number(raw)
      const ms = raw !== undefined && Number.isFinite(s) && s >= 0 ? s * 1000 : RATE_DEFAULT_MS
      return { kind: 'rate', waitMs: Math.min(RATE_MAX_MS, Math.max(1000, Math.round(ms))) }
    }
    if (status >= 500) return { kind: 'server' }
    return { kind: 'other' }
  }

  /** `ms` as JQL reads a date, `yyyy-MM-dd HH:mm`, in the account's time zone (JQL reads dates in the user's own zone);
   *  UTC for a zone this runtime does not know. */
  function jqlDate(ms, timeZone) {
    const parts = (zone) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms))
    let p
    try {
      p = parts(timeZone || 'UTC')
    } catch {
      p = parts('UTC')
    }
    const get = (t) => p.find((x) => x.type === t)?.value ?? '00'
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
  }

  /** Whether this runtime can write a date in `zone`. */
  function knownZone(zone) {
    if (typeof zone !== 'string' || zone === '') return false
    try {
      new Intl.DateTimeFormat('en-CA', { timeZone: zone })
      return true
    } catch {
      return false
    }
  }

  /** The text of an inline node: a link's address after its words, a mention's name, a card's address. */
  function inlineText(n) {
    if (!n || typeof n !== 'object') return ''
    if (n.type === 'text') {
      const text = typeof n.text === 'string' ? n.text : ''
      const link = Array.isArray(n.marks) ? n.marks.find((m) => m && m.type === 'link' && m.attrs && typeof m.attrs.href === 'string') : undefined
      return link && link.attrs.href !== text ? `${text} (${link.attrs.href})` : text
    }
    if (n.type === 'hardBreak') return '\n'
    if (n.type === 'mention') return String(n.attrs?.text ?? `@${n.attrs?.id ?? ''}`)
    if (n.type === 'emoji') return String(n.attrs?.text ?? n.attrs?.shortName ?? '')
    if (n.type === 'inlineCard') return String(n.attrs?.url ?? '')
    if (n.type === 'date') return String(n.attrs?.timestamp ?? '')
    if (n.type === 'status') return String(n.attrs?.text ?? '')
    return Array.isArray(n.content) ? n.content.map(inlineText).join('') : ''
  }

  /** The lines of block nodes; list items carry their marker, nested lists an indent. */
  function blockLines(nodes, indent) {
    const out = []
    for (const n of Array.isArray(nodes) ? nodes : []) {
      if (!n || typeof n !== 'object') continue
      if (n.type === 'bulletList' || n.type === 'orderedList') {
        ;(Array.isArray(n.content) ? n.content : []).forEach((item, i) => {
          const marker = n.type === 'orderedList' ? `${i + 1}. ` : '- '
          const inner = blockLines(item?.content, `${indent}  `)
          if (inner.length === 0) return
          out.push(`${indent}${marker}${inner[0].trimStart()}`, ...inner.slice(1))
        })
      } else if (n.type === 'table') {
        for (const row of Array.isArray(n.content) ? n.content : []) {
          const cells = (Array.isArray(row?.content) ? row.content : []).map((cell) => blockLines(cell?.content, '').join(' '))
          out.push(`${indent}${cells.join(' | ')}`)
        }
      } else if (n.type === 'blockCard' || n.type === 'embedCard') {
        if (n.attrs?.url) out.push(`${indent}${n.attrs.url}`)
      } else if (n.type === 'rule') {
        out.push(`${indent}---`)
      } else if (['blockquote', 'panel', 'expand', 'nestedExpand', 'layoutSection', 'layoutColumn', 'doc', 'listItem', 'tableCell', 'tableHeader'].includes(n.type)) {
        out.push(...blockLines(n.content, indent))
      } else {
        // paragraph, heading, codeBlock and anything else holding inline content: one text, its own breaks kept
        const text = (Array.isArray(n.content) ? n.content : []).map(inlineText).join('')
        if (text !== '') for (const line of text.split('\n')) out.push(`${indent}${line}`)
      }
    }
    return out
  }

  /** An issue's description or a comment, given in Atlassian Document Format, as plain text, cut at `max`. */
  function adfToText(doc, max = 20000) {
    if (!doc || typeof doc !== 'object') return ''
    return blockLines(doc.type === 'doc' ? doc.content : [doc], '').join('\n').slice(0, max)
  }

  const URL_RUN = /https?:\/\/[^\s<>"]+/g

  /** One line as inline nodes: text, and links for the addresses in it (trailing punctuation left out of the link). */
  function inlineOf(line) {
    const out = []
    let at = 0
    for (const m of line.matchAll(URL_RUN)) {
      const href = m[0].replace(/[.,;:!?)\]]+$/, '')
      const start = m.index ?? 0
      if (start > at) out.push({ type: 'text', text: line.slice(at, start) })
      out.push({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] })
      at = start + href.length
    }
    if (at < line.length) out.push({ type: 'text', text: line.slice(at) })
    return out
  }

  /** Plain text as Atlassian Document Format: a paragraph per block of lines (blocks parted by a blank line), a hard
   *  break between the lines of a block, addresses as links. */
  function textToAdf(text) {
    const blocks = String(text).replace(/\r\n?/g, '\n').split(/\n\s*\n/).filter((b) => b.trim() !== '')
    if (blocks.length === 0) return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [] }] }
    return {
      type: 'doc',
      version: 1,
      content: blocks.map((b) => {
        const content = []
        b.split('\n').forEach((line, i) => {
          if (i > 0) content.push({ type: 'hardBreak' })
          content.push(...inlineOf(line))
        })
        return { type: 'paragraph', content }
      })
    }
  }

  /** A transition as a person reads it: its name, and the status it moves to when that is another word ("Done" moves
   *  to Done; "Start progress" moves to In Progress). */
  function transitionLabel(x) {
    const name = String(x.name)
    const to = String(x.to ?? '')
    return to === '' || to === name ? name : `${name} → ${to}`
  }

  Object.assign((globalThis.jira ??= {}), { normalizeSite, apiBase, goodProjectKey, quote, buildJql, classify, jqlDate, adfToText, textToAdf, transitionLabel, knownZone })
})()
