// @ts-check
// The tools HTTP API Client offers agents (HTTP Client agent tools design §4), answered for Astera's `call_plugin_tool`
// and `astera plugins call`: the origins agents may reach, the project's saved requests and environments, a GET or HEAD
// to an allowed origin, and (lib/agentRequests.mjs) a request that changes something, held for the person's Send. A
// request is composed as the panel composes one (lib/request.js): variables from the project's environment, secret
// references left for Astera's broker to fill in. In a request the agent composes, a secret may stand only in a header
// value (decision 5): an endpoint that echoes a query or a body back changed could hand the value to the agent. A saved
// request the person wrote keeps its references where they put them. What the broker refuses before sending is a
// refusal the agent reads; what fails once a request may have gone is thrown, and Astera tells the agent the call failed.
import { allowedNow, readAllowed } from './agentOrigins.mjs'
import { agentAnswer } from './agentAnswer.mjs'

/** @typedef {import('@astera-app/plugin-sdk').PluginNet} Net */
/** @typedef {import('@astera-app/plugin-sdk').PluginStorage} Storage */
/** @typedef {import('@astera-app/plugin-sdk').AgentToolCall} Call */
/** @typedef {import('@astera-app/plugin-sdk').AgentToolResult} Result */
/** @typedef {{ refused: { problem: string, detail: string } }} Refused */
/** @typedef {import('./agentAnswer.mjs').SentRequest & { timeoutMs?: number, id?: string }} Req */
/**
 * A request ready for the broker, or why not. `saved` names the saved request it came from; `environment` the one used.
 * @typedef {{ ok: true, req: Req, origin: string, saved: string | null, environment: string | null } | { ok: false, refusal: Refused }} Composed
 */

export const GET_METHODS = ['GET', 'HEAD']
export const SEND_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
/** The most a request to send may carry as composed: the card shows it whole, and a panel message holds 64 KiB. */
export const SEND_BODY_MAX = 20_000
const APPROVAL_MS = 600_000
const GET_TIMEOUT_MAX = 25
const GET_TIMEOUT_DEFAULT = 20
const SEND_TIMEOUT_DEFAULT = 30
const SECRET_REF = /\{\{secret:[A-Za-z0-9_.-]{1,73}\}\}/
const SECRET_NAMES = /\{\{secret:([A-Za-z0-9_.-]{1,73})\}\}/g
/** The broker's header rules (core/plugins/broker.ts headerRefusal, panelNet.ts SECRET_UNSAFE_HEADERS), so a card only
 *  ever offers a request that can go out (the final review). */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const HOST_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'keep-alive'])
const SECRET_UNSAFE_HEADERS = new Set(['range', 'if-range', 'accept-charset'])
/** The most a card's request may take as JSON, in bytes: it goes to the panels in a message of at most 64 KiB. */
export const CARD_MAX = 40_000
const NO_NETWORK = 'HTTP API Client was not granted network.request'

/** The broker's refusals that come before anything is sent, as the agent hears them. */
export const BEFORE_SENDING = /** @type {Record<string, string>} */ ({
  NOT_GRANTED: 'not-allowed',
  PRIVATE_ADDRESS: 'not-allowed',
  BLOCKED_ADDRESS: 'not-allowed',
  ORIGIN_NOT_LISTED: 'not-allowed',
  SECRET_UNKNOWN: 'secret',
  SECRET_NOT_BOUND: 'secret',
  BAD_REQUEST: 'bad-request',
  TOO_MANY_REQUESTS: 'busy',
  TLS: 'tls'
})

/** The code of a broker refusal (`CODE: sentence`), or null. @param {unknown} e */
export const codeOf = (e) => /^([A-Z_]+): /.exec(e instanceof Error ? e.message : String(e))?.[1] ?? null

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {string} problem @param {string} detail @returns {Refused} */
export const refused = (problem, detail) => ({ refused: { problem, detail } })
/** @param {string} origin */
export const notAllowed = (origin) =>
  `${origin} is not an address agents may reach: in HTTP API Client, turn on Allow AI agents for it (an allowance ends when its grant changes)`
/** @param {number} n @param {string} one */
const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`
/** @param {string} a @param {string} b */
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Why the broker would refuse the request's headers, or null. @param {Req} req */
function headersRefusal(req) {
  const carriesSecret = [req.url, ...Object.values(req.headers), req.body ?? ''].some((t) => SECRET_REF.test(t))
  for (const [name, value] of Object.entries(req.headers)) {
    if (!HEADER_NAME.test(name)) return `${JSON.stringify(name).slice(0, 80)} is not a header name`
    const lower = name.toLowerCase()
    if (HOST_HEADERS.has(lower) || lower.startsWith('proxy-')) return `${name} is set by Astera, not by a request`
    if (/[\r\n\0]/.test(value)) return `the ${name} header holds a line break or NUL`
    if (carriesSecret && SECRET_UNSAFE_HEADERS.has(lower)) return `a request carrying a secret sets no ${name} header`
  }
  return null
}

/** The names of the secrets a request refers to, each once, lower-cased. @param {Req} req */
const secretNames = (req) => {
  const names = new Set()
  for (const text of [req.url, ...Object.values(req.headers), req.body ?? '']) for (const m of text.matchAll(SECRET_NAMES)) names.add(m[1].toLowerCase())
  return [...names]
}

/** What lib/request.js says it cannot compose, as the agent reads it. */
const COMPOSE_REASONS = /** @type {Record<string, string>} */ ({
  timeout: 'timeoutS is 1 to 120',
  url: 'the URL is not one',
  scheme: 'a request goes to an http:// or https:// URL',
  userinfo: 'a URL carries no user name or password: set a header with a secret reference',
  'body-size': 'the body is past 10 MiB',
  json: 'the body is not JSON: give bodyKind text for another body'
})

/**
 * @param {{ net: Net | undefined, storage: Storage, ui: import('./ui.mjs').Ui, newId(): string,
 *   requests: ReturnType<typeof import('./agentRequests.mjs').createAgentRequests>, post(m: object): Promise<void> }} deps
 */
export function createAgentTools(deps) {
  const { ui, storage } = deps

  /** The storage keys of the call's project. @param {Call} call */
  const keysOf = (call) => ui.store.keys(ui.store.projectKey(/** @type {{ root: string }} */ (call.project).root))

  /** @param {Call} call @returns {Promise<Array<{ name: string, vars: Array<{ name: string, value: string }> }>>} */
  async function environments(call) {
    const list = ui.store.readList(await storage.get(keysOf(call).environments), (/** @type {unknown} */ x) => isObject(x) && typeof x.name === 'string' && Array.isArray(x.vars))
    return list.map((/** @type {any} */ e) => ({ name: e.name, vars: e.vars.filter((/** @type {unknown} */ v) => isObject(v) && typeof v.name === 'string' && typeof v.value === 'string') }))
  }

  /** The project's saved requests, each with its collection's name. @param {Call} call */
  async function savedRequests(call) {
    const K = keysOf(call)
    const list = ui.store.readList(await storage.get(K.collections), (/** @type {unknown} */ x) => isObject(x) && typeof x.id === 'string' && typeof x.name === 'string')
    /** @type {Array<{ collection: string, requests: Array<{ name: string, draft: any }> }>} */
    const out = []
    for (const c of list) {
      const v = await storage.get(K.collection(c.id))
      const requests = isObject(v) && Array.isArray(v.requests) ? v.requests : []
      /** @type {Array<{ name: string, draft: any }>} */
      const kept = []
      for (const r of requests) {
        const draft = isObject(r) && typeof r.name === 'string' ? ui.store.readDraft(r.draft) : null
        if (draft !== null) kept.push({ name: /** @type {string} */ (/** @type {Record<string, unknown>} */ (r).name), draft })
      }
      out.push({ collection: c.name, requests: kept })
    }
    return out
  }

  /** @param {any} draft @param {Record<string, string>} vars @param {string} id */
  function compose(draft, vars, id) {
    const c = ui.request.compose(draft, vars, id)
    if (c.ok) {
      const req = /** @type {Req} */ (JSON.parse(JSON.stringify(c.req)))
      // The URL as the broker will read it (tabs and line breaks dropped, dot segments resolved): what a card shows and
      // what is sent are one string (the final review)
      const url = new URL(req.url)
      req.url = url.href
      return { ok: /** @type {const} */ (true), req, origin: url.origin }
    }
    if (c.reason === 'missing') return { ok: /** @type {const} */ (false), refusal: refused('missing-variables', `no value for ${c.names.map((/** @type {string} */ n) => `{{${n}}}`).join(', ')}: name an environment that has them`) }
    if (c.reason === 'masked')
      return { ok: /** @type {const} */ (false), refusal: refused('masked-value', 'the saved request holds a value kept as ••••, which was not kept: the person must type it again in HTTP API Client') }
    if (c.reason === 'placeholder') return { ok: /** @type {const} */ (false), refusal: refused('bad-request', `${c.names.join(', ')} are neither variables nor secret references`) }
    return { ok: /** @type {const} */ (false), refusal: refused('bad-request', COMPOSE_REASONS[c.reason] ?? `the request cannot be composed (${c.reason})`) }
  }

  /**
   * The request an agent asked for, composed, or why not.
   * @param {Record<string, unknown>} input @param {Call} call @param {string[]} methods
   * @returns {Promise<Composed>}
   */
  async function composeFor(input, call, methods) {
    const sending = methods === SEND_METHODS
    const named = input.collection !== undefined || input.request !== undefined
    if (named && input.url !== undefined) return { ok: false, refusal: refused('bad-input', 'name a saved request (collection and request) or give url, not both') }
    if (named && (input.method !== undefined || input.query !== undefined || input.headers !== undefined))
      return { ok: false, refusal: refused('bad-input', 'a saved request brings its own method, query and headers') }
    if (!named && typeof input.url !== 'string') return { ok: false, refusal: refused('bad-input', 'give url, or a saved request by collection and request') }
    if ((named || input.environment !== undefined) && call.project === null)
      return { ok: false, refusal: refused('no-project', 'saved requests and environments are a project’s: call from a session in the project, or name it with --project') }
    /** @type {Record<string, string>} */
    let vars = {}
    let environment = null
    if (typeof input.environment === 'string') {
      const wanted = input.environment
      const env = (await environments(call)).find((e) => sameName(e.name, wanted))
      if (env === undefined) return { ok: false, refusal: refused('unknown-environment', `this project has no environment ${wanted.slice(0, 100)}: the saved tool lists them`) }
      vars = Object.fromEntries(env.vars.map((v) => [v.name, v.value]))
      environment = env.name
    }
    /** @type {any} */
    let draft
    let saved = null
    if (named) {
      if (typeof input.collection !== 'string' || typeof input.request !== 'string') return { ok: false, refusal: refused('bad-input', 'a saved request is named by collection and request') }
      const { collection, request } = input
      const found = (await savedRequests(call)).find((c) => sameName(c.collection, collection))?.requests.find((r) => sameName(r.name, request))
      if (found === undefined) return { ok: false, refusal: refused('unknown-request', `this project has no saved request ${request.slice(0, 200)} in ${collection.slice(0, 200)}: the saved tool lists them`) }
      if (!methods.includes(found.draft.method))
        return { ok: false, refusal: refused('wrong-method', `${found.name} is a ${found.draft.method} request: use ${sending ? 'get' : 'send'} for it`) }
      if (sending && (input.body !== undefined || input.bodyKind !== undefined)) return { ok: false, refusal: refused('bad-input', 'a saved request brings its own body') }
      const max = sending ? 120 : GET_TIMEOUT_MAX
      draft = { ...found.draft, timeoutS: typeof input.timeoutS === 'number' ? input.timeoutS : Math.min(found.draft.timeoutS, max) }
      saved = `${collection} › ${found.name}`
    } else {
      const method = typeof input.method === 'string' ? input.method : sending ? null : 'GET'
      if (method === null || !methods.includes(method)) return { ok: false, refusal: refused('bad-input', `${sending ? 'send' : 'get'} takes method ${methods.join(', ')}`) }
      const headers = []
      for (const line of Array.isArray(input.headers) ? input.headers : []) {
        const at = typeof line === 'string' ? line.indexOf(':') : -1
        if (at <= 0) return { ok: false, refusal: refused('bad-input', `a header is Name: value, not ${String(line).slice(0, 100)}`) }
        headers.push({ name: line.slice(0, at).trim(), value: line.slice(at + 1).replace(/^ /, ''), on: true })
      }
      const params = (Array.isArray(input.query) ? input.query : []).map((q) => {
        const text = String(q)
        const eq = text.indexOf('=')
        return eq < 0 ? { name: text, value: '', on: true } : { name: text.slice(0, eq), value: text.slice(eq + 1), on: true }
      })
      const hasBody = sending && typeof input.body === 'string'
      draft = {
        method,
        url: input.url,
        params,
        headers,
        bodyKind: hasBody ? (input.bodyKind === 'text' ? 'text' : 'json') : 'none',
        body: hasBody ? input.body : '',
        timeoutS: typeof input.timeoutS === 'number' ? input.timeoutS : sending ? SEND_TIMEOUT_DEFAULT : GET_TIMEOUT_DEFAULT
      }
    }
    const c = compose(draft, vars, deps.newId())
    if (!c.ok) return c
    const why = headersRefusal(c.req)
    if (why !== null) return { ok: false, refusal: refused('bad-request', why) }
    // Decision 5: in a request the agent composed, a secret stands only in a header value (variables filled in first)
    if (saved === null) {
      const q = c.req.url.indexOf('?')
      if ((q >= 0 && SECRET_REF.test(c.req.url.slice(q))) || (c.req.body !== undefined && SECRET_REF.test(c.req.body)))
        return {
          ok: false,
          refusal: refused('secret-place', 'in a request you compose, a secret goes only in a header value; a saved request the person wrote can carry one in its query or body')
        }
    }
    return { ok: true, req: c.req, origin: c.origin, saved, environment }
  }

  /** The origins agents may reach now, and what the plugin holds. @param {Net} net */
  async function allowed(net) {
    const grants = await net.origins()
    return { grants, allowed: allowedNow(await readAllowed(storage), grants) }
  }

  /** @param {Call} call @param {Record<string, unknown>} input @param {Net} net @returns {Promise<Result>} */
  async function savedTool(call, input, net) {
    if (call.project === null) return refused('no-project', 'saved requests and environments are a project’s: call from a session in the project, or name it with --project')
    const envs = await environments(call)
    /** @type {Record<string, string>} */
    let vars = {}
    if (typeof input.environment === 'string') {
      const wanted = input.environment
      const env = envs.find((e) => sameName(e.name, wanted))
      if (env === undefined) return refused('unknown-environment', `this project has no environment ${wanted.slice(0, 100)}`)
      vars = Object.fromEntries(env.vars.map((v) => [v.name, v.value]))
    }
    const { allowed: open } = await allowed(net)
    let left = 0
    let total = 0
    const collections = []
    for (const c of await savedRequests(call)) {
      const requests = []
      for (const r of c.requests) {
        const composed = compose(r.draft, vars, 'x')
        if (!composed.ok || !open.includes(composed.origin)) {
          left += 1
          continue
        }
        const on = (/** @type {any[]} */ rows) => rows.filter((x) => x.on && x.name.trim() !== '')
        requests.push({
          name: r.name,
          method: r.draft.method,
          url: String(ui.mask.maskUrl(r.draft.url)),
          query: on(ui.mask.maskRows(r.draft.params)).map((p) => `${p.name}=${p.value}`),
          headers: on(ui.mask.maskRows(r.draft.headers)).map((h) => `${h.name}: ${h.value}`),
          body: r.draft.bodyKind !== 'none' && ui.request.takesBody(r.draft.method)
        })
      }
      total += requests.length
      if (requests.length > 0) collections.push({ name: c.collection, requests })
    }
    return {
      summary: `${count(total, 'saved request')}, ${count(envs.length, 'environment')}`,
      data: { collections, left, environments: envs.map((e) => ({ name: e.name, variables: e.vars.map((v) => v.name) })) }
    }
  }

  /**
   * @param {string} name @param {Record<string, unknown>} input @param {Call} call @param {AbortSignal} signal
   * @returns {Promise<Result>}
   */
  async function callTool(name, input, call, signal) {
    const net = deps.net
    if (!['origins', 'saved', 'get', 'send'].includes(name)) return refused('unknown-tool', `HTTP API Client has no tool ${name}`)
    if (net === undefined) return refused('no-network', NO_NETWORK)
    if (name === 'origins') {
      const { grants, allowed: open } = await allowed(net)
      const secrets = await net.secrets()
      const origins = grants
        .filter((g) => open.includes(g.origin))
        .map((g) => ({ origin: g.origin, access: g.access, local: g.private, secrets: secrets.filter((s) => s.origins.includes(g.origin)).map((s) => s.name) }))
      return { summary: count(origins.length, 'origin'), data: { origins } }
    }
    if (name === 'saved') return savedTool(call, input, net)
    if (name === 'send') return sendTool(input, call, net)
    const c = await composeFor(input, call, GET_METHODS)
    if (!c.ok) return c.refusal
    const { allowed: open } = await allowed(net)
    if (!open.includes(c.origin)) return refused('not-allowed', notAllowed(c.origin))
    let res
    try {
      res = await net.request(c.req, { signal, origins: open })
    } catch (e) {
      const code = codeOf(e)
      const problem = code === null ? undefined : BEFORE_SENDING[code]
      if (problem !== undefined) return refused(problem, e instanceof Error ? e.message : String(e))
      throw e instanceof Error ? e : new Error(String(e))
    }
    return agentAnswer(c.req, res, ui.mask)
  }

  /**
   * A request that changes something: shown on the panel's card, sent once the person presses Send.
   * @param {Record<string, unknown>} input @param {Call} call @param {Net} net @returns {Promise<Result>}
   */
  async function sendTool(input, call, net) {
    const c = await composeFor(input, call, SEND_METHODS)
    if (!c.ok) return c.refusal
    if ((c.req.body ?? '').length > SEND_BODY_MAX)
      return refused('bad-request', `the body is past ${SEND_BODY_MAX.toLocaleString('en')} characters: send it from HTTP API Client yourself`)
    if (Buffer.byteLength(JSON.stringify({ method: c.req.method, url: c.req.url, headers: c.req.headers, body: c.req.body ?? null })) > CARD_MAX)
      return refused('bad-request', `the request is past ${CARD_MAX.toLocaleString('en')} bytes as its card would show it: send it from HTTP API Client yourself`)
    const { grants, allowed: open } = await allowed(net)
    if (!open.includes(c.origin)) return refused('not-allowed', notAllowed(c.origin))
    // What the broker would refuse at Send is refused now, so a card only ever offers a request that can go out
    if (grants.find((g) => g.origin === c.origin)?.access !== 'send')
      return refused('read-only', `HTTP API Client may only read ${c.origin}: the person sends one such request from the panel first, which asks them for send access`)
    const held = await net.secrets()
    for (const name of secretNames(c.req)) {
      const s = held.find((x) => x.name.toLowerCase() === name)
      if (s === undefined) return refused('secret', `HTTP API Client has no secret ${name}: the origins tool names the ones bound to each address`)
      if (!s.origins.includes(c.origin)) return refused('secret', `the secret ${name} may not be sent to ${c.origin}`)
    }
    const at = call.approveBy === null ? Number.NaN : Date.parse(call.approveBy)
    const outcome = await deps.requests.add({
      method: c.req.method,
      url: c.req.url,
      headers: c.req.headers,
      ...(c.req.body !== undefined ? { body: c.req.body } : {}),
      bodyKind: c.req.body === undefined ? 'none' : /^application\/json/i.test(Object.entries(c.req.headers).find(([n]) => n.toLowerCase() === 'content-type')?.[1] ?? '') ? 'json' : 'text',
      origin: c.origin,
      environment: c.environment,
      saved: c.saved,
      agent: call.agent === null ? null : { name: call.agent.name, vendor: call.agent.vendor },
      projectName: call.project?.name ?? null,
      req: c.req,
      expiresAt: Number.isFinite(at) ? at : Date.now() + APPROVAL_MS
    })
    if (outcome.state === 'done') return /** @type {Result} */ (outcome.answer)
    if (outcome.state === 'failed') throw new Error(outcome.detail)
    return refused(outcome.state, outcome.detail)
  }

  /**
   * The person's Send: claims the request, once, and sends it now, to its own origin only, if agents may still reach it.
   * `done` settles when the send has ended (the panel's reply does not wait for it: a panel message is answered in 15 s).
   * @param {unknown} id
   */
  function approve(id) {
    const r = deps.requests.claim(id)
    if (r === null) return { claimed: false, done: Promise.resolve() }
    const done = (async () => {
      /** @type {import('./agentRequests.mjs').Outcome} */
      let outcome
      /** @type {Record<string, unknown>} */
      let shown = {}
      const net = deps.net
      if (net === undefined) outcome = { state: 'not-run', detail: NO_NETWORK }
      else if (!(await allowed(net)).allowed.includes(r.origin)) outcome = { state: 'not-allowed', detail: notAllowed(r.origin) }
      else {
        try {
          const res = await net.request(r.req, { origins: [r.origin] })
          outcome = { state: 'done', answer: agentAnswer(r.req, res, ui.mask) }
          shown = { status: res.status, ms: res.ms }
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e)
          const code = codeOf(e)
          outcome =
            code !== null && BEFORE_SENDING[code] !== undefined
              ? { state: 'not-run', detail: message }
              : { state: 'failed', detail: `the request may have reached the server: ${message}` }
        }
      }
      deps.requests.settle(r.id, outcome)
      void deps.post({ v: 1, type: 'agent.request-outcome', id: r.id, state: outcome.state, ...shown, ...(outcome.state === 'done' ? {} : { detail: outcome.detail }) }).catch(() => {})
    })()
    return { claimed: true, done }
  }

  /** The person's Decline. @param {unknown} id */
  const decline = (id) => deps.requests.decline(id)

  return { callTool, composeFor, allowed, approve, decline }
}
