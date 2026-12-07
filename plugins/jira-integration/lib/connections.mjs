// @ts-check
// Jira Cloud connections (batch D design §3), kept in the plugin's storage for the whole plugin, as its grants and secrets
// are the plugin's: a site, an email, the name of the panel secret holding the API token, whether the token has scopes
// (its requests then go to api.atlassian.com by the site's cloud id), a "may send" flag for such a token, and an "allow
// AI agents" switch. Every request goes through Astera's broker to the connection's own origin only, with
// `Authorization: Basic {{basic:<secret>:<email>}}`, which the broker turns into Basic auth; this code never sees the token.
//
// Every scoped connection sends to the one address api.atlassian.com, whose grant the broker keeps once for the plugin,
// so a scoped connection also needs its own "may send" flag, turned on by that connection's own press. The agents switch
// is tied to the site's grant (a grant removed and given again, or one that now reaches this computer or the local network
// when it did not, switches it off, as HTTP Client's allowance does), never to api.atlassian.com's grant, whose time
// changes at every plugin update.
import { loadUi } from './ui.mjs'

export const CONNECTIONS_KEY = 'conn:list'
export const CONNECTIONS_MAX = 10
export const ATLASSIAN_API = 'https://api.atlassian.com'
const LABEL_MAX = 60
/** A panel secret's name, as the broker takes it. */
const SECRET_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,72}$/
const EMAIL = /^[^\s@\x00-\x1f\x7f:]+@[^\s@\x00-\x1f\x7f:]+$/

/** @typedef {{ origin: string, access: 'read' | 'send', private: boolean, grantedAt: number }} Held */
/** @typedef {{ on: boolean, grantedAt?: number, private?: boolean }} Agents */
/** @typedef {{ accountId: string, displayName: string, timeZone: string }} Account */
/** @typedef {{ id: string, label: string, site: string, email: string, scoped: boolean, cloudId?: string, tokenSecret: string, mayWrite: boolean, agents: Agents, account?: Account }} Connection */
/** @typedef {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void> }} Storage */
/** @typedef {Pick<import('@astera-app/plugin-sdk').PluginNet, 'request' | 'origins'>} Net */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown, truncated?: true }} Answer */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/** @param {unknown} x @returns {Account | undefined} */
function accountOf(x) {
  if (!isObject(x) || typeof x.accountId !== 'string') return undefined
  // No zone is kept as none: reading JQL dates as UTC for it would skip hours of issues west of UTC
  return { accountId: x.accountId, displayName: typeof x.displayName === 'string' ? x.displayName : '', timeZone: typeof x.timeZone === 'string' ? x.timeZone : '' }
}

/** @param {unknown} x @returns {Connection | null} */
function connectionOf(x) {
  if (!isObject(x)) return null
  if (typeof x.id !== 'string' || typeof x.site !== 'string' || typeof x.email !== 'string' || typeof x.tokenSecret !== 'string' || typeof x.label !== 'string')
    return null
  const a = isObject(x.agents) ? x.agents : {}
  /** @type {Agents} */
  const agents =
    a.on === true && typeof a.grantedAt === 'number' && typeof a.private === 'boolean' ? { on: true, grantedAt: a.grantedAt, private: a.private } : { on: false }
  const account = accountOf(x.account)
  return {
    id: x.id,
    label: x.label,
    site: x.site,
    email: x.email,
    scoped: x.scoped === true,
    ...(typeof x.cloudId === 'string' ? { cloudId: x.cloudId } : {}),
    tokenSecret: x.tokenSecret,
    mayWrite: x.mayWrite === true,
    agents,
    ...(account ? { account } : {})
  }
}

/** The origin a connection's API requests go to. @param {{ scoped: boolean, site: string }} c */
export const requestOrigin = (c) => (c.scoped ? ATLASSIAN_API : c.site)

/** Whether a connection's agent switch still holds under the site's grant held now (and a check passed). @param {Connection} c @param {Held[]} grants */
function agentsHold(c, grants) {
  if (!c.agents.on || c.account === undefined) return false
  if (c.scoped && !c.mayWrite) return false
  const g = grants.find((x) => x.origin === c.site)
  return g !== undefined && g.grantedAt === c.agents.grantedAt && !(g.private && !c.agents.private)
}

/** @param {{ storage: Storage, net: Net, newId: () => string, now?: () => number }} d */
export function createConnections(d) {
  const jira = loadUi()

  /** @returns {Promise<Connection[]>} */
  async function read() {
    const v = await d.storage.get(CONNECTIONS_KEY)
    if (!Array.isArray(v)) return []
    /** @type {Connection[]} */
    const out = []
    for (const x of v) {
      const c = connectionOf(x)
      if (c !== null) out.push(c)
    }
    return out
  }

  /** @param {Connection[]} list */
  const write = (list) => d.storage.set(CONNECTIONS_KEY, list)

  /** Every write goes through one queue: two checks at once, or a check ending after Remove, never lose a write or
   *  bring a connection back. */
  /** @type {Promise<unknown>} */
  let chain = Promise.resolve()
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const serial = (fn) => {
    const r = chain.then(fn)
    chain = r.catch(() => {})
    return r
  }

  /** A change to a connection still there. @param {string} id @param {(c: Connection) => void} change @returns {Promise<Connection | null>} */
  const update = (id, change) =>
    serial(async () => {
      const list = await read()
      const c = list.find((x) => x.id === id)
      if (!c) return null
      change(c)
      await write(list)
      return c
    })

  /** @param {Connection} c @returns {Promise<'read' | 'send' | null>} */
  async function access(c) {
    return (await d.net.origins()).find((g) => g.origin === requestOrigin(c))?.access ?? null
  }

  /**
   * A request to the connection's Jira, through the broker, to its origin only. A JSON answer is parsed into `json`.
   * The broker's refusals (an address not granted, the network, TLS, the time limit) are thrown as it threw them.
   * @param {Connection} c
   * @param {{ method: string, path: string, query?: Record<string, unknown>, body?: unknown }} r
   * @param {AbortSignal} [signal]
   * @returns {Promise<Answer>}
   */
  async function request(c, r, signal) {
    if (c.scoped && c.cloudId === undefined) throw new Error('the connection has no cloud id yet: check it again')
    /** @type {Record<string, string>} */
    const headers = { Authorization: `Basic {{basic:${c.tokenSecret}:${encodeURIComponent(c.email)}}}`, Accept: 'application/json' }
    if (r.body !== undefined) headers['Content-Type'] = 'application/json'
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(r.query ?? {})) if (v !== undefined && v !== null) q.set(k, String(v))
    const url = `${jira.apiBase(c)}${r.path}${q.size > 0 ? `?${q}` : ''}`
    const a = await d.net.request(
      { method: r.method, url, headers, ...(r.body !== undefined ? { body: JSON.stringify(r.body) } : {}) },
      { ...(signal ? { signal } : {}), origins: [requestOrigin(c)] }
    )
    return answerOf(a)
  }

  /** @param {{ status: number, headers?: Record<string, string>, body: string, bodyEncoding: string, truncated?: boolean }} a @returns {Answer} */
  function answerOf(a) {
    // The broker hands text holding control characters over as base64: still text
    const text = a.bodyEncoding === 'text' ? a.body : Buffer.from(a.body, 'base64').toString('utf8')
    const type = Object.entries(a.headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''
    /** @type {unknown} */
    let json
    if (/json/i.test(type) && text !== '') {
      try {
        json = JSON.parse(text)
      } catch {
        json = undefined
      }
    }
    return { status: a.status, headers: a.headers ?? {}, text, ...(json !== undefined ? { json } : {}), ...(a.truncated ? { truncated: true } : {}) }
  }

  return {
    /** Every connection, its switch shown as it holds now, `agentsDropped` when one was on that no longer holds, the
     *  access granted where its requests go, and whether it may send. */
    async list() {
      const [list, grants] = await Promise.all([read(), d.net.origins()])
      return list.map((c) => {
        const holds = agentsHold(c, grants)
        const a = grants.find((g) => g.origin === requestOrigin(c))?.access ?? null
        return { ...c, agents: holds ? c.agents : { on: false }, agentsDropped: c.agents.on && !holds, access: a, canSend: a === 'send' && (!c.scoped || c.mayWrite) }
      })
    },

    access,

    /** Whether the plugin may send to a connection now: the address's send grant, and for a scoped one its own flag. @param {Connection} c */
    async canSend(c) {
      return (await access(c)) === 'send' && (!c.scoped || c.mayWrite)
    },

    /** @param {string} id @returns {Promise<Connection | undefined>} */
    async get(id) {
      return (await read()).find((c) => c.id === id)
    },

    /**
     * A connection the panel set up: it asked Astera for the site first and then for the token, bound to where requests go.
     * @param {{ site: unknown, email: unknown, label?: unknown, scoped: unknown, tokenSecret: unknown }} input
     * @returns {Promise<Connection | { problem: string }>}
     */
    async add(input) {
      const site = jira.normalizeSite(input.site)
      if (!site.ok) return { problem: site.problem }
      const email = typeof input.email === 'string' ? input.email.trim() : ''
      if (email.length > 254 || !EMAIL.test(email)) return { problem: 'pBadEmail' }
      // The broker's Basic reference carries a user of at most 320 characters, percent-encoded
      if (encodeURIComponent(email).length > 320) return { problem: 'pEmailTooLong' }
      const typed = typeof input.label === 'string' ? input.label.trim() : ''
      const label = typed === '' ? new URL(site.site).host : typed
      if (label.length > LABEL_MAX) return { problem: 'pBadLabel' }
      if (typeof input.tokenSecret !== 'string' || !SECRET_NAME.test(input.tokenSecret)) return { problem: 'pBadSecret' }
      const secret = input.tokenSecret
      return serial(async () => {
        const list = await read()
        if (list.length >= CONNECTIONS_MAX) return { problem: 'pTooMany' }
        /** @type {Connection} */
        const c = { id: d.newId(), label, site: site.site, email, scoped: input.scoped === true, tokenSecret: secret, mayWrite: false, agents: { on: false } }
        await write([...list, c])
        return c
      })
    },

    /**
     * Who the token is and whether the site is Jira Cloud; a scoped connection first reads its cloud id from the site.
     * The account (its time zone is what JQL dates are read in) and the cloud id are kept.
     * @param {string} id
     * @returns {Promise<{ ok: true, account: Account, deploymentType: string } | { ok: false, problem: string, detail?: string }>}
     */
    async check(id) {
      const c = (await read()).find((x) => x.id === id)
      if (!c) return { ok: false, problem: 'pNoConnection' }
      try {
        if (c.scoped) {
          const t = answerOf(await d.net.request({ method: 'GET', url: `${c.site}/_edge/tenant_info`, headers: { Accept: 'application/json' } }, { origins: [c.site] }))
          const cloudId = isObject(t.json) && typeof t.json.cloudId === 'string' ? t.json.cloudId : null
          if (t.status !== 200 || cloudId === null) return { ok: false, problem: 'pNoCloudId' }
          c.cloudId = cloudId
          if (!(await update(id, (x) => (x.cloudId = cloudId)))) return { ok: false, problem: 'pNoConnection' }
        }
        const me = await request(c, { method: 'GET', path: '/myself' })
        if (me.status === 401 || me.status === 403)
          return { ok: false, problem: c.scoped || new URL(c.site).hostname.endsWith('.atlassian.net') ? 'pAuth' : 'pCustomDomain' }
        const account = accountOf(me.json)
        if (me.status !== 200 || account === undefined) return { ok: false, problem: 'pUnexpected', detail: `GET /myself answered ${me.status}` }
        const info = await request(c, { method: 'GET', path: '/serverInfo' })
        const deploymentType = isObject(info.json) && typeof info.json.deploymentType === 'string' ? info.json.deploymentType : ''
        if (deploymentType !== 'Cloud') return { ok: false, problem: 'pNotCloud' }
        if (!(await update(id, (x) => (x.account = account)))) return { ok: false, problem: 'pNoConnection' }
        return { ok: true, account, deploymentType }
      } catch (e) {
        return { ok: false, problem: 'pUnreachable', detail: e instanceof Error ? e.message : String(e) }
      }
    },

    /** @param {string} id */
    async remove(id) {
      await serial(async () => write((await read()).filter((c) => c.id !== id)))
    },

    /**
     * A scoped connection's own "may send" flag; turning it off also turns its agents switch off.
     * @param {string} id @param {boolean} on @returns {Promise<Connection | { problem: string }>}
     */
    async setMayWrite(id, on) {
      const c = await update(id, (x) => {
        x.mayWrite = on
        if (!on) x.agents = { on: false }
      })
      return c ?? { problem: 'pNoConnection' }
    },

    /**
     * Turns a connection's agent switch on, under the site's grant held now, or off.
     * @param {string} id @param {boolean} on @returns {Promise<Connection | { problem: string }>}
     */
    async setAgents(id, on) {
      const grants = on ? await d.net.origins() : []
      return serial(async () => {
        const list = await read()
        const c = list.find((x) => x.id === id)
        if (!c) return { problem: 'pNoConnection' }
        if (on) {
          // Agents use a connection a check passed, and a scoped one only with its own "may send" on
          if (c.account === undefined) return { problem: 'pNotChecked' }
          if (c.scoped && !c.mayWrite) return { problem: 'pAgentsNeedSending' }
          const g = grants.find((x) => x.origin === c.site)
          if (!g) return { problem: 'pNotGranted' }
          c.agents = { on: true, grantedAt: g.grantedAt, private: g.private }
        } else c.agents = { on: false }
        await write(list)
        return c
      })
    },

    /** The connections agents may use now. @returns {Promise<Connection[]>} */
    async allowedForAgents() {
      const [list, grants] = await Promise.all([read(), d.net.origins()])
      return list.filter((c) => agentsHold(c, grants))
    },

    request
  }
}
