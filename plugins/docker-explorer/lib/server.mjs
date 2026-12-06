// @ts-check
// The Host code's answers to the panel (PE-04). The panel sends `{ v: 1, type, ... }` through
// `window.astera.host.send`; Astera hands it to `onPanelMessage`, which must settle within 15 seconds and answer at most
// 64 KiB of JSON. Every answer is `{ v: 1, ok: true, ... }` or `{ v: 1, ok: false, problem, detail }`, never more than
// ANSWER_MAX bytes: a message this server cannot read is an answer saying so, never a throw. Reads are made inside the
// call; logs and every action are runs (runs.mjs), reported by posts. Agents call the tools of lib/agentTools.mjs
// (`callTool`) on the contexts the person allowed (`agents.allow`, `agents.allowed`); an action they ask for waits on the
// panel's card (`agent.pending`, `agent.decline`, and `plan` naming the request when the person runs it).
import { ACTION_TIMEOUT_MS, createPlanner } from './actions.mjs'
import { createAgentRequests } from './agentRequests.mjs'
import { AGENTS_KEY, allowedContexts, createAgentTools } from './agentTools.mjs'
import { composeFilesIn, markProjects } from './compose.mjs'
import { composeProjects, containers, images, inspect, stats, status } from './docker.mjs'
import { createRuns } from './runs.mjs'

/** No answer is larger, as JSON: Astera's limit is 64 KiB. */
export const ANSWER_MAX = 60_000
/** The items of a list a page carries, as JSON. */
const PAGE_MAX = 48_000
/** How long a listed page stays the one later pages are cut from, and how many such lists are kept at once. */
const LIST_KEPT_MS = 30_000
const LISTS_KEPT = 8
const LOG_TAIL = '500'
const LOGS_TIMEOUT_MS = 60_000
const FOLLOW_TIMEOUT_MS = 24 * 60 * 60 * 1000
const VIEW = /^[A-Za-z0-9_-]{8,64}$/
const CONTAINER_ID = /^[0-9a-f]{12,64}$/
const RENEW_MAX = 50

/**
 * @typedef {object} ServerDeps
 * @property {string} version the plugin's version, as installed
 * @property {string} hostname this computer's name, which the panel shows: the plugin acts on the computer its Host runs on
 * @property {string} platform `process.platform`
 * @property {(message: object) => Promise<void>} post `ctx.panels.post`
 * @property {() => number} now
 * @property {{ warn(message: string): void }} [log]
 * @property {import('./process.mjs').Runner} runner
 * @property {{ realpath(p: string): Promise<string>, stat(p: string): Promise<{ isFile(): boolean, isDirectory(): boolean }> }} fs
 * @property {NodeJS.ProcessEnv} env
 * @property {() => string} newId
 * @property {() => Promise<string>} emptyDir an empty folder of the plugin's own, for a Compose command with no file
 * @property {typeof setInterval} setInterval
 * @property {typeof clearInterval} clearInterval
 * @property {typeof setTimeout} [setTimeout]
 * @property {typeof clearTimeout} [clearTimeout]
 * @property {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void> }} [storage] `ctx.storage`, the
 *   panel's own store: the contexts allowed for agents
 */

/**
 * @param {string} problem
 * @param {string} detail
 */
const refuse = (problem, detail) => ({ v: 1, ok: false, problem, detail })

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {object} answer */
const sizeOf = (answer) => Buffer.byteLength(JSON.stringify(answer))

/** @param {ServerDeps} deps */
export function createServer(deps) {
  const runs = createRuns({ post: deps.post, now: deps.now, newId: deps.newId, setInterval: deps.setInterval, clearInterval: deps.clearInterval })
  const planner = createPlanner({ runner: deps.runner, env: deps.env, fs: deps.fs, platform: deps.platform, now: deps.now, newId: deps.newId, emptyDir: deps.emptyDir })
  const requests = createAgentRequests({
    post: deps.post,
    now: deps.now,
    newId: deps.newId,
    setTimeout: deps.setTimeout ?? setTimeout,
    clearTimeout: deps.clearTimeout ?? clearTimeout
  })
  /** @type {Map<string, unknown>} */
  const memory = new Map()
  const storage = deps.storage ?? { get: async (/** @type {string} */ k) => memory.get(k), set: async (/** @type {string} */ k, /** @type {unknown} */ v) => void memory.set(k, v) }
  const agentTools = createAgentTools({ storage, runner: deps.runner, env: deps.env, planner, requests, now: deps.now })
  /** @type {Map<string, { at: number, items: object[] }>} full lists by the snapshot id their first page was sent with */
  const lists = new Map()

  /** @param {unknown} root */
  const rootOf = (root) => (typeof root === 'string' && root !== '' ? root : null)

  /**
   * @param {string} root
   * @returns {Promise<boolean>}
   */
  const isFolder = async (root) => {
    try {
      return (await deps.fs.stat(root)).isDirectory()
    } catch {
      return false
    }
  }

  /**
   * The full list a page is cut from: the one its first page was sent with (`snapshot`), so two views of the panel never
   * cut one view's pages from the other's read (final review M4); a first page, or one whose list is gone, reads it
   * again under a new snapshot and starts at 0.
   * @param {string} what
   * @param {number} offset
   * @param {unknown} snapshot
   * @param {string | null} root
   * @returns {Promise<{ ok: true, items: object[], snapshot: string, offset: number } | { ok: false, problem: string, detail: string }>}
   */
  const listOf = async (what, offset, snapshot, root) => {
    const t = deps.now()
    for (const [id, l] of lists) if (t - l.at >= LIST_KEPT_MS) lists.delete(id)
    const kept = typeof snapshot === 'string' ? lists.get(`${what}:${snapshot}`) : undefined
    if (offset > 0 && kept !== undefined) return { ok: true, items: kept.items, snapshot: /** @type {string} */ (snapshot), offset }
    /** @type {{ ok: true, items: object[] } | { ok: false, problem: string, detail: string }} */
    let r
    if (what === 'containers') r = await containers(deps.runner)
    else if (what === 'images') r = await images(deps.runner)
    else {
      const p = await composeProjects(deps.runner)
      r = p.ok ? { ok: true, items: await markProjects(p.items, root, deps.fs, deps.platform) } : p
    }
    if (!r.ok) return r
    const id = deps.newId()
    lists.set(`${what}:${id}`, { at: t, items: r.items })
    while (lists.size > LISTS_KEPT) lists.delete(/** @type {string} */ (lists.keys().next().value))
    return { ok: true, items: r.items, snapshot: id, offset: 0 }
  }

  /** @param {unknown} view */
  const badView = (view) => (typeof view !== 'string' || !VIEW.test(view) ? refuse('bad-message', 'a view id is 8 to 64 letters, digits, - or _') : null)
  /** @param {unknown} id */
  const badId = (id) => (typeof id !== 'string' || !CONTAINER_ID.test(id) ? refuse('bad-input', 'a container is named by its id: 12 to 64 lowercase hex digits') : null)

  /** @type {Record<string, (m: Record<string, unknown>) => Promise<object> | object>} */
  const handlers = {
    hello: () => ({ v: 1, ok: true, version: deps.version, hostname: deps.hostname, platform: deps.platform }),

    async status(m) {
      const root = rootOf(m.root)
      const s = await status(deps.runner, deps.env)
      const projectHere = root === null ? null : await isFolder(root)
      const composeFiles = root !== null && projectHere ? await composeFilesIn(root, deps.fs, deps.platform) : []
      if (!s.ok) return { v: 1, ok: false, problem: s.problem, detail: s.detail, hostname: deps.hostname, projectHere, composeFiles }
      return { v: 1, ...s, hostname: deps.hostname, projectHere, composeFiles }
    },

    async list(m) {
      const what = m.what
      if (what !== 'containers' && what !== 'images' && what !== 'projects') return refuse('bad-message', 'a list is of containers, images or projects')
      const asked = typeof m.offset === 'number' && Number.isInteger(m.offset) && m.offset >= 0 ? m.offset : 0
      const r = await listOf(what, asked, m.snapshot, rootOf(m.root))
      if (!r.ok) return { v: 1, ...r }
      const offset = r.offset
      /** @type {object[]} */
      const items = []
      let bytes = 2
      for (let i = offset; i < r.items.length; i++) {
        const n = sizeOf(r.items[i]) + 1
        if (items.length > 0 && bytes + n > PAGE_MAX) break
        items.push(r.items[i])
        bytes += n
      }
      const end = offset + items.length
      return { v: 1, ok: true, items, total: r.items.length, offset, snapshot: r.snapshot, next: end < r.items.length ? end : null }
    },

    async inspect(m) {
      const bad = badId(m.id)
      if (bad) return bad
      return { v: 1, ...(await inspect(deps.runner, /** @type {string} */ (m.id))) }
    },

    async stats(m) {
      if (m.id !== undefined && m.id !== null) {
        const bad = badId(m.id)
        if (bad) return bad
      }
      return { v: 1, ...(await stats(deps.runner, typeof m.id === 'string' ? m.id : null)) }
    },

    logs(m) {
      const bad = badView(m.view) ?? badId(m.id)
      if (bad) return bad
      const follow = m.follow === true
      const args = ['logs', '--tail', LOG_TAIL, '--timestamps', ...(follow ? ['--follow'] : []), /** @type {string} */ (m.id)]
      const timeoutMs = follow ? FOLLOW_TIMEOUT_MS : LOGS_TIMEOUT_MS
      const runId = runs.start({ view: /** @type {string} */ (m.view), kind: 'logs', begin: (onOutput) => deps.runner.stream(args, { timeoutMs, onOutput: (text) => onOutput(text) }) })
      return { v: 1, ok: true, runId }
    },

    async plan(m) {
      // An agent's request: its action planned again on its context, still allowed, to the command its card showed
      if (m.agentRequest !== undefined) {
        const req = requests.claim(m.agentRequest)
        if (req === null) return refuse('no-request', 'that agent request is no longer waiting: it ran, was declined or ran out of time')
        /** @type {Awaited<ReturnType<typeof agentTools.replan>>} */
        let again
        try {
          again = await agentTools.replan(req)
        } catch (e) {
          // Docker could not be read to plan it again: nothing ran
          const detail = e instanceof Error ? e.message : String(e)
          requests.settle(req.id, { state: 'not-run', detail: `Docker could not be read to run it: ${detail}` })
          return refuse('failed', detail)
        }
        if (!again.ok) {
          requests.settle(req.id, { state: again.problem === 'not-allowed' ? 'not-allowed' : 'not-run', detail: again.detail })
          return refuse(again.problem, again.detail)
        }
        const p = again.plan
        p.agentRequest = req.id
        return { v: 1, ok: true, plan: { id: p.id, command: p.command, context: p.context, remote: p.remote, effect: p.action, agentRequest: req.id } }
      }
      const r = await planner.plan({ action: m.action, target: m.target, root: m.root })
      if (!r.ok) return { v: 1, ...r }
      const p = r.plan
      return { v: 1, ok: true, plan: { id: p.id, command: p.command, context: p.context, remote: p.remote, effect: p.action } }
    },

    async act(m) {
      const bad = badView(m.view)
      if (bad) return bad
      const r = await planner.take(m.planId)
      if (!r.ok) {
        const { agentRequest, ...answer } = r
        if (agentRequest !== undefined) requests.settle(agentRequest, { state: 'not-run', detail: r.detail })
        return { v: 1, ...answer }
      }
      const { args, action, cwd, agentRequest } = r.plan
      if (agentRequest !== undefined) requests.started(agentRequest)
      let output = ''
      const runId = runs.start({
        view: /** @type {string} */ (m.view),
        kind: 'action',
        begin: (onOutput) => {
          const h = deps.runner.stream(args, {
            timeoutMs: ACTION_TIMEOUT_MS[action],
            ...(cwd !== undefined ? { cwd } : {}),
            onOutput: (text) => {
              onOutput(text)
              if (agentRequest !== undefined) output = (output + text).slice(-8000)
            }
          })
          // An agent's action tells its request how it ended
          if (agentRequest !== undefined)
            h.done.then(
              (res) => requests.settle(agentRequest, agentTools.outcomeOf(res, output)),
              (e) => requests.settle(agentRequest, { state: 'failed', detail: e instanceof Error ? e.message : String(e) })
            )
          return h
        }
      })
      return { v: 1, ok: true, runId }
    },

    cancel(m) {
      return { v: 1, ok: true, cancelled: typeof m.runId === 'string' && runs.cancel(m.runId) }
    },

    // The contexts allowed for agents: one is kept with the endpoint the person saw, refused when it is no longer that
    async 'agents.allowed'() {
      return { v: 1, ok: true, contexts: await allowedContexts(storage) }
    },
    async 'agents.allow'(m) {
      if (typeof m.context !== 'string' || m.context === '' || m.context.length > 200 || typeof m.endpoint !== 'string' || m.endpoint.length > 2000 || typeof m.on !== 'boolean')
        return refuse('bad-message', 'agents.allow is { context, endpoint, on }')
      const kept = (await allowedContexts(storage)).filter((a) => a.name !== m.context)
      if (m.on) {
        const s = await status(deps.runner, deps.env)
        if (!s.ok) return { v: 1, ok: false, problem: s.problem, detail: s.detail }
        const c = s.contexts.find((x) => x.name === m.context)
        if (c === undefined || c.endpoint !== m.endpoint)
          return refuse('context-changed', c === undefined ? `there is no Docker context ${m.context}` : `${m.context} now points at ${c.endpoint}`)
        kept.push({ name: c.name, endpoint: c.endpoint })
      }
      await storage.set(AGENTS_KEY, kept)
      return { v: 1, ok: true }
    },
    'agent.pending'() {
      return { v: 1, ok: true, requests: requests.pending() }
    },
    'agent.decline'(m) {
      return { v: 1, ok: true, declined: requests.decline(m.id) }
    },

    renew(m) {
      const bad = badView(m.view)
      if (bad) return bad
      if (!Array.isArray(m.runIds) || m.runIds.length > RENEW_MAX || !m.runIds.every((x) => typeof x === 'string'))
        return refuse('bad-message', `renew names at most ${RENEW_MAX} run ids`)
      return { v: 1, ok: true, alive: runs.renew(/** @type {string} */ (m.view), /** @type {string[]} */ (m.runIds), m.hidden === true) }
    }
  }

  return {
    /**
     * @param {unknown} message
     * @param {{ panel: string }} _from
     * @returns {Promise<object>}
     */
    async handle(message, _from) {
      if (!isObject(message) || message.v !== 1 || typeof message.type !== 'string' || message.type === '')
        return refuse('bad-message', 'a message is { v: 1, type, ... }')
      const handler = Object.hasOwn(handlers, message.type) ? handlers[message.type] : undefined
      if (handler === undefined) return refuse('unknown-type', `no message of type ${JSON.stringify(message.type).slice(0, 80)}`)
      try {
        const answer = await handler(message)
        return sizeOf(answer) > ANSWER_MAX ? refuse('failed', 'the answer was too large for one message') : answer
      } catch (e) {
        deps.log?.warn(`${message.type} failed: ${e instanceof Error ? e.message : String(e)}`)
        return refuse('failed', e instanceof Error ? e.message : String(e))
      }
    },
    /**
     * An agent's call of one of the plugin's tools.
     * @param {string} name
     * @param {Record<string, unknown>} input
     * @param {import('./agentTools.mjs').Call} call
     */
    callTool(name, input, call) {
      return agentTools.call(name, input, call)
    },
    stop() {
      requests.stopAll()
      runs.stopAll()
    }
  }
}
