// GitLab Integration's requests to the GitLab REST API v4 (batch C design §3): the address of a GitLab (gitlab.com or a
// server of your own, at its root or under a path), a project path as one encoded id, the next page only on the same
// GitLab, and what an answer's status means. Shared by the panel and the Host code (lib/ui.mjs). The token is never here:
// requests carry `PRIVATE-TOKEN: {{secret:<name>}}`, which Astera's broker fills in for the address it is bound to. A
// classic script with no DOM: tested in Node (test/gitlab.test.ts).
'use strict'
;(() => {
  const TOKEN_HEADER = 'PRIVATE-TOKEN'
  const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])
  /** The longest a rate limit is waited out, and the wait when GitLab says nothing. */
  const RATE_MAX_MS = 10 * 60 * 1000
  const RATE_DEFAULT_MS = 60 * 1000

  /**
   * A GitLab's address as the person typed it: https, or http on this computer only, with no user or password, query or
   * hash. Answers its origin and the path it is served under, without a trailing slash.
   */
  function normalizeBase(input) {
    let u
    try {
      u = new URL(String(input).trim())
    } catch {
      return { ok: false, problem: 'not-a-url' }
    }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) return { ok: false, problem: 'not-https' }
    if (u.username !== '' || u.password !== '') return { ok: false, problem: 'credentials' }
    if (u.search !== '' || u.hash !== '' || String(input).includes('?') || String(input).includes('#')) return { ok: false, problem: 'query-or-hash' }
    // An address pasted with GitLab's API path is the GitLab under it
    return { ok: true, origin: u.origin, basePath: u.pathname.replace(/\/+$/, '').replace(/\/api\/v4$/, '') }
  }

  /** A project's path (group/name, nested groups allowed) or numeric id, as one path segment. */
  const projectId = (project) => (typeof project === 'number' || /^\d+$/.test(String(project)) ? String(project) : encodeURIComponent(String(project)))

  /** The URL of an API path on a connection, with its query: a list as `key[]=value`, undefined left out. */
  function apiUrl(conn, path, query) {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined || v === null) continue
      if (Array.isArray(v)) for (const x of v) q.append(`${k}[]`, String(x))
      else q.append(k, String(v))
    }
    const s = q.toString()
    return `${conn.origin}${conn.basePath}/api/v4${path}${s === '' ? '' : `?${s}`}`
  }

  const header = (headers, name) => {
    for (const [k, v] of Object.entries(headers ?? {})) if (k.toLowerCase() === name) return String(v)
    return undefined
  }

  /**
   * The next page of a list GitLab answered: `x-next-page` on the request that was sent, else a `Link rel="next"` only
   * when it is on the same origin and under the same base path (a token is never sent anywhere else), else null.
   */
  function nextPage(headers, conn, url) {
    const next = header(headers, 'x-next-page')
    if (next !== undefined) {
      if (!/^\d+$/.test(next)) return null
      const u = new URL(url)
      u.searchParams.set('page', next)
      return u.toString()
    }
    const link = header(headers, 'link')
    if (link === undefined) return null
    for (const part of link.split(',')) {
      const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part)
      if (!m) continue
      let u
      try {
        u = new URL(m[1])
      } catch {
        return null
      }
      if (u.origin !== conn.origin || !(u.pathname === `${conn.basePath}/api/v4` || u.pathname.startsWith(`${conn.basePath}/api/v4/`))) return null
      return u.toString()
    }
    return null
  }

  /** What an answer's status means for the plugin; a rate limit's wait from `Retry-After` or `RateLimit-Reset`. */
  function classify(status, headers, now) {
    if (status >= 200 && status < 300) return { kind: 'ok' }
    if (status === 401) return { kind: 'auth' }
    if (status === 403) return { kind: 'forbidden' }
    if (status === 404) return { kind: 'not-found' }
    if (status === 429) {
      const after = Number(header(headers, 'retry-after'))
      const reset = Number(header(headers, 'ratelimit-reset'))
      const ms = Number.isFinite(after) && header(headers, 'retry-after') !== undefined ? after * 1000 : Number.isFinite(reset) && header(headers, 'ratelimit-reset') !== undefined ? reset * 1000 - now : RATE_DEFAULT_MS
      return { kind: 'rate', waitMs: Math.min(RATE_MAX_MS, Math.max(1000, Math.round(ms))) }
    }
    if (status >= 500) return { kind: 'server' }
    return { kind: 'other' }
  }

  ;(globalThis.gitlab ??= {}).api = { TOKEN_HEADER, normalizeBase, projectId, apiUrl, nextPage, classify }
})()
