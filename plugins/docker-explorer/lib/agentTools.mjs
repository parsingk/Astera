// @ts-check
// The tools Docker Explorer offers agents (plugin agent tools design §7), answered for Astera's `call_plugin_tool` and
// `astera plugins call`. Each names a Docker context (the current one when it names none) that the person allowed for
// agents in the panel; an allowance holds the context's endpoint as the person saw it, and ends when the endpoint
// changes (Review Focus 5). Reads run pinned to that context (`--context`), as the panel reads: containers, images, a
// container's inspect masked as the panel masks it, and its last log lines. An action is planned as the panel plans one,
// shown on the panel's card (lib/agentRequests.mjs), and runs once the person runs it; the agent hears how it ended.
// What Docker fails with is thrown, and Astera tells the agent the call failed with its words.
import { composeProjects, containers, images, inspect, problemOf, status } from './docker.mjs'

/** The contexts allowed for agents, in the plugin's storage (the panel's store): `{ name, endpoint }` each. */
export const AGENTS_KEY = 'agents:contexts'
export const ANSWER_MAX = 40_000
export const TAIL_MAX = 500
export const TAIL_DEFAULT = 200
/** Within Astera's 30 seconds for a read tool, after the status read (12 s at most) that finds the context. */
const LOGS_TIMEOUT_MS = 15_000
const LOGS_BYTES = 8 * 1024 * 1024
/** How much of an action's output the agent hears, its end. */
const OUTPUT_KEPT = 4000
const APPROVAL_MS = 600_000
const ACTIONS = ['start', 'stop', 'restart', 'up', 'down']
const CONTAINER_ID = /^[0-9a-f]{12,64}$/
const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/
/** What `docker logs --since` takes: a duration (10m, 2h, 30s) or a moment (2026-12-06, 2026-12-06T10:00:00Z). */
const SINCE = /^(?:\d{1,10}(?:\.\d+)?[smh]?|\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?)$/

/** @typedef {import('./docker.mjs').Ctx} Ctx */
/** @typedef {{ id: string, effect: 'read' | 'change', approveBy: string | null, project: { root: string, name: string } | null, agent: { session: string, name: string, vendor: string } | null }} Call */
/** @typedef {{ refused: { problem: string, detail: string } }} Refused */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {string} problem @param {string} detail @returns {Refused} */
const refused = (problem, detail) => ({ refused: { problem, detail } })
/** @param {number} n @param {string} one */
const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`
/** @param {string} name */
const notAllowed = (name) =>
  `context ${name} is not one agents may use: in Docker Explorer, turn on Allow AI agents for it (an allowance ends when its endpoint changes)`

/**
 * The contexts allowed for agents.
 * @param {{ get(key: string): Promise<unknown> }} storage
 * @returns {Promise<Array<{ name: string, endpoint: string }>>}
 */
export async function allowedContexts(storage) {
  const v = await storage.get(AGENTS_KEY)
  return Array.isArray(v) ? v.filter((x) => isObject(x) && typeof x.name === 'string' && typeof x.endpoint === 'string').map((x) => ({ name: /** @type {string} */ (x.name), endpoint: /** @type {string} */ (x.endpoint) })) : []
}

/** Items while they fit an answer, and whether some were left out. @template T @param {T[]} items */
function fit(items) {
  /** @type {T[]} */
  const out = []
  let size = 300
  for (const item of items) {
    const n = JSON.stringify(item).length + 1
    if (size + n > ANSWER_MAX) return { items: out, cut: true }
    out.push(item)
    size += n
  }
  return { items: out, cut: false }
}

/** The end of a text whose JSON is at most `budget` characters. @param {string} text @param {number} budget */
function endOf(text, budget) {
  if (JSON.stringify(text).length <= budget) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (JSON.stringify(text.slice(mid)).length <= budget) hi = mid
    else lo = mid + 1
  }
  const first = text.charCodeAt(lo)
  return text.slice(first >= 0xdc00 && first <= 0xdfff ? lo + 1 : lo)
}

/** The start of a text whose JSON is at most `budget` characters, never ending inside a surrogate pair. @param {string} text @param {number} budget */
function startOf(text, budget) {
  if (JSON.stringify(text).length <= budget) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (JSON.stringify(text.slice(0, mid)).length <= budget) lo = mid
    else hi = mid - 1
  }
  const last = text.charCodeAt(lo - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? lo - 1 : lo)
}

/**
 * @param {{ storage: { get(key: string): Promise<unknown> }, runner: import('./process.mjs').Runner, env: NodeJS.ProcessEnv,
 *   planner: ReturnType<typeof import('./actions.mjs').createPlanner>, requests: ReturnType<typeof import('./agentRequests.mjs').createAgentRequests>, now(): number }} deps
 */
export function createAgentTools(deps) {
  /**
   * The context a call names, the current one when it names none, if it is allowed with the endpoint it has now; reads
   * of it are pinned to it.
   * @param {unknown} name
   * @returns {Promise<{ ctx: Ctx, reader: Pick<import('./process.mjs').Runner, 'run'> } | Refused>}
   */
  const contextFor = async (name) => {
    if (name !== undefined && (typeof name !== 'string' || name === '')) return refused('bad-input', 'context is the name of a Docker context')
    const s = await status(deps.runner, deps.env)
    if (!s.ok) throw new Error(s.detail)
    const wanted = typeof name === 'string' ? name : s.context.name
    const found = s.contexts.find((c) => c.name === wanted)
    if (found === undefined) return refused('no-context', `there is no Docker context ${wanted}`)
    const ctx = { name: found.name, endpoint: found.endpoint, local: found.local }
    if (!(await allowedContexts(deps.storage)).some((a) => a.name === ctx.name && a.endpoint === ctx.endpoint)) return refused('not-allowed', notAllowed(ctx.name))
    return { ctx, reader: { run: (args, o) => deps.runner.run(['--context', ctx.name, ...args], o) } }
  }

  /**
   * What an action is done to, checked and looked up in the context: a container by its id, a Compose project by its name.
   * @param {Record<string, unknown>} input
   * @param {Pick<import('./process.mjs').Runner, 'run'>} reader
   * @returns {Promise<{ target: import('./actions.mjs').Target, name: string, input: { action: string, container?: string, project?: string } } | Refused>}
   */
  const targetFor = async (input, reader) => {
    const action = input.action
    if (typeof action !== 'string' || !ACTIONS.includes(action)) return refused('bad-input', `action is ${ACTIONS.join(', ')}`)
    if (action === 'start' || action === 'stop' || action === 'restart') {
      if (typeof input.container !== 'string' || !CONTAINER_ID.test(input.container)) return refused('bad-input', `${action} names a container by its id (12 to 64 lowercase hex digits)`)
      const id = input.container
      const list = await containers(reader)
      if (!list.ok) throw new Error(list.detail)
      const c = list.items.find((x) => x.id === id || x.id.startsWith(id))
      if (c === undefined) return refused('no-container', `there is no container ${id} in this context`)
      return { target: { kind: 'container', id: c.id, name: c.name }, name: c.name, input: { action, container: c.id } }
    }
    if (typeof input.project !== 'string' || !PROJECT_NAME.test(input.project)) return refused('bad-input', `${action} names a Compose project (lowercase letters, digits, - and _)`)
    const project = input.project
    const list = await composeProjects(reader)
    if (!list.ok) throw new Error(list.detail)
    const p = list.items.find((x) => x.name === project)
    if (p === undefined && action === 'up') return refused('no-project', `there is no Compose project ${project} in this context`)
    return { target: { kind: 'project', name: project, configFiles: p?.configFiles ?? [] }, name: project, input: { action, project } }
  }

  /**
   * The action planned as the panel plans one, pinned to the context.
   * @param {Record<string, unknown>} input
   * @param {Call} call
   * @param {unknown} context
   */
  const planned = async (input, call, context) => {
    const c = await contextFor(context)
    if ('refused' in c) return c
    const t = await targetFor(input, c.reader)
    if ('refused' in t) return t
    const p = await deps.planner.plan({ action: t.input.action, target: t.target, root: call.project?.root ?? null, context: c.ctx.name })
    if (!p.ok) return refused(p.problem, p.detail)
    return { ctx: c.ctx, target: t, plan: p.plan }
  }

  /** @type {Record<string, (input: Record<string, unknown>, call: Call) => Promise<object>>} */
  const tools = {
    async containers(input) {
      const c = await contextFor(input.context)
      if ('refused' in c) return c
      const r = await containers(c.reader)
      if (!r.ok) throw new Error(r.detail)
      const f = fit(r.items.map((x) => ({ id: x.id, name: x.name, image: x.image, state: x.state, status: x.status, ports: x.ports, project: x.project })))
      return { summary: `${c.ctx.name}: ${count(f.items.length, 'container')}${f.cut ? ', more not shown' : ''}`, data: { context: c.ctx.name, containers: f.items, cut: f.cut } }
    },

    async images(input) {
      const c = await contextFor(input.context)
      if ('refused' in c) return c
      const r = await images(c.reader)
      if (!r.ok) throw new Error(r.detail)
      const f = fit(r.items.map((x) => ({ id: x.id, repository: x.repository, tag: x.tag, size: x.size })))
      return { summary: `${c.ctx.name}: ${count(f.items.length, 'image')}${f.cut ? ', more not shown' : ''}`, data: { context: c.ctx.name, images: f.items, cut: f.cut } }
    },

    async inspect(input) {
      if (typeof input.container !== 'string' || !CONTAINER_ID.test(input.container)) return refused('bad-input', 'container is a container id (12 to 64 lowercase hex digits)')
      const c = await contextFor(input.context)
      if ('refused' in c) return c
      const r = await inspect(c.reader, input.container)
      if (!r.ok) throw new Error(r.detail)
      const text = startOf(r.text, ANSWER_MAX - 300)
      const name = /"Name": "\/?([^"]+)"/.exec(text)?.[1] ?? input.container.slice(0, 12)
      return { summary: `inspect ${name} on ${c.ctx.name}`, data: { context: c.ctx.name, text, truncated: r.truncated || text.length < r.text.length } }
    },

    async logs(input) {
      if (typeof input.container !== 'string' || !CONTAINER_ID.test(input.container)) return refused('bad-input', 'container is a container id (12 to 64 lowercase hex digits)')
      const tail = input.tail === undefined ? TAIL_DEFAULT : input.tail
      if (typeof tail !== 'number' || !Number.isInteger(tail) || tail < 1 || tail > TAIL_MAX) return refused('bad-input', `tail is 1 to ${TAIL_MAX} lines`)
      if (input.since !== undefined && (typeof input.since !== 'string' || !SINCE.test(input.since))) return refused('bad-input', 'since is a duration such as 10m or 2h, or a time such as 2026-12-06T10:00:00Z')
      const c = await contextFor(input.context)
      if ('refused' in c) return c
      const args = ['logs', '--tail', String(tail), '--timestamps', ...(typeof input.since === 'string' ? ['--since', input.since] : []), input.container]
      const r = await c.reader.run(args, { timeoutMs: LOGS_TIMEOUT_MS, maxBytes: LOGS_BYTES })
      const p = problemOf(r)
      if (p !== null) throw new Error(p.detail)
      // The ends are what an agent reads a log for: stderr gets at most a quarter of the room
      const room = ANSWER_MAX - 400
      const stderr = endOf(r.stderr ?? '', Math.floor(room / 4))
      const stdout = endOf(r.stdout ?? '', room - JSON.stringify(stderr).length)
      const cut = stdout.length < (r.stdout ?? '').length || stderr.length < (r.stderr ?? '').length
      const lines = (stdout.match(/\n/g) ?? []).length + (stderr.match(/\n/g) ?? []).length
      return { summary: `logs of ${input.container.slice(0, 12)} on ${c.ctx.name}: ${count(lines, 'line')}${cut ? ', cut' : ''}`, data: { context: c.ctx.name, container: input.container, stdout, stderr, cut } }
    },

    async action(input, call) {
      const p = await planned(input, call, input.context)
      if ('refused' in p) return p
      const approveBy = typeof call.approveBy === 'string' ? Date.parse(call.approveBy) : Number.NaN
      const outcome = await deps.requests.add({
        kind: 'action',
        action: p.target.input.action,
        target: p.target.name,
        command: p.plan.command,
        context: p.ctx.name,
        endpoint: p.ctx.endpoint,
        remote: p.plan.remote,
        agent: call.agent !== null ? { name: call.agent.name, vendor: call.agent.vendor } : null,
        projectName: call.project?.name ?? null,
        root: call.project?.root ?? null,
        input: p.target.input,
        expiresAt: Number.isNaN(approveBy) ? deps.now() + APPROVAL_MS : approveBy
      })
      // It ran and failed, or may have run part way: a failure, never "refused", which says nothing ran
      if (outcome.state === 'failed') throw new Error(outcome.detail)
      if (outcome.state !== 'done') return refused(outcome.state, outcome.detail)
      return { summary: `${p.plan.command}: done`, data: { outcome: 'done', command: p.plan.command, output: outcome.output } }
    }
  }

  return {
    /**
     * @param {string} name
     * @param {Record<string, unknown>} input
     * @param {Call} call
     */
    call(name, input, call) {
      const tool = Object.hasOwn(tools, name) ? tools[name] : undefined
      if (tool === undefined) return Promise.resolve(refused('unknown-tool', `Docker Explorer has no tool ${name}`))
      return tool(input ?? {}, call)
    },

    /**
     * The person's Run of a request: its action planned again on its context, which must still be allowed with the
     * endpoint the card showed, to the same command.
     * @param {import('./agentRequests.mjs').Request} r
     * @returns {Promise<{ ok: true, plan: import('./actions.mjs').Plan } | { ok: false, problem: string, detail: string }>}
     */
    async replan(r) {
      const p = await planned(r.input, { id: r.id, effect: 'change', approveBy: null, project: r.root === null ? null : { root: r.root, name: r.projectName ?? '' }, agent: null }, r.context)
      if ('refused' in p) return { ok: false, ...p.refused }
      if (p.ctx.endpoint !== r.endpoint) return { ok: false, problem: 'not-allowed', detail: `${r.context} now points at ${p.ctx.endpoint}: the action did not run` }
      if (p.plan.command !== r.command) return { ok: false, problem: 'failed', detail: `what it would run changed since it was asked (now ${p.plan.command}): it did not run` }
      return { ok: true, plan: p.plan }
    },

    /**
     * How an approved action's run ended, for its request.
     * @param {{ code: number | null, failure?: string, detail?: string }} r
     * @param {string} output
     * @returns {import('./agentRequests.mjs').Outcome}
     */
    outcomeOf(r, output) {
      const kept = output.slice(-OUTPUT_KEPT)
      if (r.failure === undefined && r.code === 0) return { state: 'done', output: kept }
      if (r.failure === 'cancelled') return { state: 'failed', detail: 'it was stopped in Docker Explorer before it finished, and may have run part way' }
      if (r.failure === 'timeout') return { state: 'failed', detail: 'it ran past its time limit and was stopped' }
      const last = kept.trim().split(/\r?\n/).at(-1) ?? ''
      return { state: 'failed', detail: r.failure !== undefined ? (r.detail ?? r.failure) : `docker exited with ${r.code}${last !== '' ? `: ${last}` : ''}` }
    }
  }
}
