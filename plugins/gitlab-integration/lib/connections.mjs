// @ts-check
// GitLab connections (batch C design §3), kept in the plugin's storage for the whole plugin, as its grants and secrets are
// the plugin's: an address (origin and the path GitLab is served under), a name, the name of the panel secret holding its
// token, and an "allow AI agents" switch. The switch keeps the grant it was turned on under (its `private` and when it was
// granted): a grant removed and given again, or one that now reaches this computer or the local network when it did not,
// switches it off, as HTTP Client's allowance does. Every request goes through Astera's broker to the connection's own
// origin only, with `PRIVATE-TOKEN: {{secret:<name>}}`, which the broker fills in; this code never sees the token.
import { loadUi } from './ui.mjs'

export const CONNECTIONS_KEY = 'conn:list'
const LABEL_MAX = 60
/** A panel secret's name, as the broker takes it. */
const SECRET_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,72}$/

/** @typedef {{ origin: string, access: 'read' | 'send', private: boolean, grantedAt: number }} Held */
/** @typedef {{ on: boolean, grantedAt?: number, private?: boolean }} Agents */
/** @typedef {{ id: string, origin: string, basePath: string, tokenSecret: string, label: string, agents: Agents }} Connection */
/** @typedef {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void> }} Storage */
/** @typedef {Pick<import('@astera-app/plugin-sdk').PluginNet, 'request' | 'origins'>} Net */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown, truncated?: true }} Answer */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/** @param {unknown} x @returns {Connection | null} */
function connectionOf(x) {
  if (!isObject(x) || typeof x.id !== 'string' || typeof x.origin !== 'string' || typeof x.basePath !== 'string' || typeof x.tokenSecret !== 'string' || typeof x.label !== 'string')
    return null
  const a = isObject(x.agents) ? x.agents : {}
  /** @type {Agents} */
  const agents =
    a.on === true && typeof a.grantedAt === 'number' && typeof a.private === 'boolean' ? { on: true, grantedAt: a.grantedAt, private: a.private } : { on: false }
  return { id: x.id, origin: x.origin, basePath: x.basePath, tokenSecret: x.tokenSecret, label: x.label, agents }
}

/** Whether a connection's agent switch still holds under the grant held now (none: the grant is gone). @param {Connection} c @param {Held[]} grants */
function agentsHold(c, grants) {
  if (!c.agents.on) return false
  const g = grants.find((x) => x.origin === c.origin)
  return g !== undefined && g.grantedAt === c.agents.grantedAt && !(g.private && !c.agents.private)
}

/** @param {{ storage: Storage, net: Net, newId: () => string }} d */
export function createConnections(d) {
  const { api } = loadUi()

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

  return {
    /** Every connection, its switch shown as it holds now, and `agentsDropped` when one was on that its grant no longer matches. */
    async list() {
      const [list, grants] = await Promise.all([read(), d.net.origins()])
      return list.map((c) => {
        const holds = agentsHold(c, grants)
        return { ...c, agents: holds ? c.agents : { on: false }, agentsDropped: c.agents.on && !holds, access: grants.find((g) => g.origin === c.origin)?.access ?? null }
      })
    },

    /** What Astera lets the plugin do at a connection's address now: send, read, or nothing. @param {{ origin: string }} c */
    async access(c) {
      return (await d.net.origins()).find((g) => g.origin === c.origin)?.access ?? null
    },

    /** @param {string} id @returns {Promise<Connection | undefined>} */
    async get(id) {
      return (await read()).find((c) => c.id === id)
    },

    /**
     * A connection the panel set up: it asked Astera for the address first and then for the token, bound to it.
     * @param {{ url: unknown, label: unknown, tokenSecret: unknown }} input
     * @returns {Promise<Connection | { problem: string }>}
     */
    async add(input) {
      const base = api.normalizeBase(input.url)
      if (!base.ok) return { problem: base.problem }
      const label = typeof input.label === 'string' ? input.label.trim() : ''
      if (label === '' || label.length > LABEL_MAX) return { problem: 'bad-label' }
      if (typeof input.tokenSecret !== 'string' || !SECRET_NAME.test(input.tokenSecret)) return { problem: 'bad-secret' }
      /** @type {Connection} */
      const c = { id: d.newId(), origin: base.origin, basePath: base.basePath, tokenSecret: input.tokenSecret, label, agents: { on: false } }
      await write([...(await read()), c])
      return c
    },

    /** @param {string} id */
    async remove(id) {
      await write((await read()).filter((c) => c.id !== id))
    },

    /**
     * Turns a connection's agent switch on, under the grant held for its origin now, or off.
     * @param {string} id @param {boolean} on @returns {Promise<Connection | { problem: string }>}
     */
    async setAgents(id, on) {
      const list = await read()
      const c = list.find((x) => x.id === id)
      if (!c) return { problem: 'no-connection' }
      if (on) {
        const g = (await d.net.origins()).find((x) => x.origin === c.origin)
        if (!g) return { problem: 'not-granted' }
        c.agents = { on: true, grantedAt: g.grantedAt, private: g.private }
      } else c.agents = { on: false }
      await write(list)
      return c
    },

    /** The connections agents may use now. @returns {Promise<Connection[]>} */
    async allowedForAgents() {
      const [list, grants] = await Promise.all([read(), d.net.origins()])
      return list.filter((c) => agentsHold(c, grants))
    },

    /**
     * A request to the connection's GitLab, through the broker, to its origin only. A JSON answer is parsed into `json`.
     * The broker's refusals (an address not granted, the network, TLS, the time limit) are thrown as it threw them.
     * @param {Connection} c
     * @param {{ method: string, path: string, query?: Record<string, unknown>, body?: unknown }} r
     * @param {AbortSignal} [signal]
     * @returns {Promise<Answer>}
     */
    async request(c, r, signal) {
      /** @type {Record<string, string>} */
      const headers = { [api.TOKEN_HEADER]: `{{secret:${c.tokenSecret}}}` }
      if (r.body !== undefined) headers['Content-Type'] = 'application/json'
      const a = await d.net.request(
        { method: r.method, url: api.apiUrl(c, r.path, r.query), headers, ...(r.body !== undefined ? { body: JSON.stringify(r.body) } : {}) },
        { ...(signal ? { signal } : {}), origins: [c.origin] }
      )
      // The broker hands text holding control characters (a CI log's terminal escapes) over as base64: still text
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
  }
}
