// @ts-check
// GitLab Integration's agent tools (batch C design §8). Every tool works only through a connection with "allow AI agents"
// on, and answers GitLab's data as data. Reads go straight to GitLab; `create_merge_request` and `comment_merge_request`
// wait for the person's Send on a card in the panel showing the exact request, until Astera's approval ends
// (`call.approveBy`), and the same call asked again waits on the same card, so nothing is posted twice. What agents asked
// is recorded by Astera itself, which the panel reads with `window.astera.agentCalls()`.
import { loadUi } from './ui.mjs'

/** The most of a job's log a tool answers, in bytes: its end, where a failure is. */
export const LOG_MAX = 16_384
const TEXT_MAX = 20_000
const COMMENT_MAX = 10_000
const PER_PAGE = 20
const APPROVAL_MS = 600_000

/** @typedef {{ id: string, origin: string, basePath: string, label: string }} Conn */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown }} Answer */
/** @typedef {import('@astera-app/plugin-sdk').AgentToolCall} Call */
/** @typedef {import('@astera-app/plugin-sdk').AgentToolResult} Result */
/**
 * A card the panel shows: what will be sent, to where, for whom.
 * @typedef {{ id: string, callId: string, tool: string, connection: string, project: string, method: string, url: string, body: string,
 *   agent: { name: string, vendor: string } | null, projectName: string | null, expiresAt: number }} Card
 */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {string} problem @param {string} detail @returns {Result} */
const refuse = (problem, detail) => ({ refused: { problem, detail } })
/** @param {unknown} v */
const user = (v) => (isObject(v) && typeof v.username === 'string' ? v.username : null)
/** @param {unknown} v */
const users = (v) => (Array.isArray(v) ? v.map(user).filter((x) => x !== null) : [])
/** @param {unknown} v @param {number} max */
const cutText = (v, max) => {
  const s = typeof v === 'string' ? v : ''
  if (s.length <= max) return s
  return Array.from(s).slice(0, max - 1).join('') + '…'
}

/** GitLab's job log markers (`section_start:<time>:<name>`) and terminal escapes (colours, line clears), which say nothing
 *  to an agent. */
const LOG_NOISE = /section_(?:start|end):\d+:[^\r\n]*\r?(?:\u001b\[0K)?\n?|\u001b\[[0-9;?]*[A-Za-z]/g
/** @param {string} log */
const plainLog = (log) => log.replace(LOG_NOISE, '').replace(/\r(?=\n)/g, '')

/** The last `max` bytes of a log, never halving a character. @param {string} text @param {number} max */
function tail(text, max) {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= max) return { log: text, cut: false }
  let start = bytes.length - max
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++
  return { log: new TextDecoder().decode(bytes.subarray(start)), cut: true }
}

/**
 * @param {{
 *   connections: { get(id: string): Promise<Conn | undefined>, allowedForAgents(): Promise<Conn[]>, request(c: Conn, r: { method: string, path: string, query?: Record<string, unknown>, body?: unknown }): Promise<Answer> },
 *   post(message: object): Promise<void>,
 *   now(): number,
 *   newId(): string,
 *   setTimeout: typeof setTimeout,
 *   clearTimeout: typeof clearTimeout
 * }} d
 */
export function createAgentTools(d) {
  const { api } = loadUi()
  /** Cards waiting, by card id. @type {Map<string, { card: Card, send: () => Promise<Result>, resolve(r: Result): void, timer: unknown, claimed: boolean }>} */
  const open = new Map()
  /** A change call's answer, by call id: the same call again waits on it. @type {Map<string, Promise<Result>>} */
  const byCall = new Map()

  /** @param {unknown} v @param {string} name @returns {string} */
  const str = (v, name) => {
    if (typeof v !== 'string' || v.trim() === '') throw new BadInput(`${name} is needed`)
    return v.trim()
  }
  /** @param {unknown} v @param {string} name @returns {number} */
  const int = (v, name) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new BadInput(`${name} is a whole number from 1`)
    return v
  }

  /** The connection a tool names, when agents may use it. @param {unknown} id */
  async function allowed(id) {
    const list = await d.connections.allowedForAgents()
    const c = list.find((x) => x.id === id)
    if (!c) throw new Refusal('not-allowed', `Allow AI agents is off for GitLab connection ${String(id).slice(0, 64)} in GitLab Integration, or it does not exist: call connections, or ask the person to turn it on`)
    return c
  }

  /** @param {Conn} c @param {{ method: string, path: string, query?: Record<string, unknown>, body?: unknown }} r */
  async function ask(c, r) {
    const a = await d.connections.request(c, r)
    const k = api.classify(a.status, a.headers, d.now())
    if (k.kind === 'ok') return a
    if (k.kind === 'auth') throw new Refusal('token-refused', `GitLab refused the token of ${c.label}: the person can change it in GitLab Integration`)
    if (k.kind === 'forbidden') throw new Refusal('forbidden', `GitLab answered 403: the token cannot do this (merge requests need the api scope)`)
    if (k.kind === 'not-found') throw new Refusal('not-found', `GitLab answered 404 for ${r.path}: it is not there, or the token cannot see it`)
    if (k.kind === 'rate') throw new Refusal('rate-limited', `GitLab asks to wait ${Math.ceil((k.waitMs ?? 60_000) / 1000)} seconds before asking again`)
    throw new Refusal('failed', `GitLab answered ${a.status}`)
  }

  /** @param {Record<string, unknown>} i */
  const project = (i) => api.projectId(str(i.project, 'project'))

  /** @type {Record<string, (c: Conn, i: Record<string, unknown>) => Promise<Result>>} */
  const READS = {
    async issues(c, i) {
      const a = await ask(c, {
        method: 'GET',
        path: `/projects/${project(i)}/issues`,
        query: { state: i.state ?? 'opened', labels: i.labels, search: i.search, page: i.page ?? 1, per_page: PER_PAGE, order_by: 'updated_at', sort: 'desc' }
      })
      const data = (Array.isArray(a.json) ? a.json : []).filter(isObject).map((x) => ({
        iid: x.iid,
        title: x.title,
        state: x.state,
        labels: Array.isArray(x.labels) ? x.labels : [],
        author: user(x.author),
        assignees: users(x.assignees),
        updatedAt: x.updated_at,
        url: x.web_url
      }))
      return { summary: `${data.length} issues`, data }
    },
    async issue(c, i) {
      const a = await ask(c, { method: 'GET', path: `/projects/${project(i)}/issues/${int(i.iid, 'iid')}` })
      const x = isObject(a.json) ? a.json : {}
      return {
        summary: `issue #${String(x.iid)}: ${cutText(x.title, 200)}`,
        data: {
          iid: x.iid,
          title: x.title,
          description: cutText(x.description, TEXT_MAX),
          state: x.state,
          labels: Array.isArray(x.labels) ? x.labels : [],
          author: user(x.author),
          assignees: users(x.assignees),
          milestone: isObject(x.milestone) ? x.milestone.title : null,
          url: x.web_url
        }
      }
    },
    async merge_requests(c, i) {
      const a = await ask(c, {
        method: 'GET',
        path: `/projects/${project(i)}/merge_requests`,
        query: { state: i.state ?? 'opened', source_branch: i.source_branch, page: i.page ?? 1, per_page: PER_PAGE, order_by: 'updated_at', sort: 'desc' }
      })
      const data = (Array.isArray(a.json) ? a.json : []).filter(isObject).map((x) => ({
        iid: x.iid,
        title: x.title,
        state: x.state,
        source: x.source_branch,
        target: x.target_branch,
        head: x.sha,
        draft: x.draft === true,
        author: user(x.author),
        url: x.web_url
      }))
      return { summary: `${data.length} merge requests`, data }
    },
    async merge_request(c, i) {
      const a = await ask(c, { method: 'GET', path: `/projects/${project(i)}/merge_requests/${int(i.iid, 'iid')}` })
      const x = isObject(a.json) ? a.json : {}
      const p = isObject(x.head_pipeline) ? x.head_pipeline : null
      return {
        summary: `merge request !${String(x.iid)}: ${cutText(x.title, 200)}`,
        data: {
          iid: x.iid,
          title: x.title,
          description: cutText(x.description, TEXT_MAX),
          state: x.state,
          source: x.source_branch,
          target: x.target_branch,
          head: x.sha,
          pipeline: p ? { id: p.id, status: p.status, commit: p.sha, url: p.web_url } : null,
          mergeStatus: x.detailed_merge_status ?? x.merge_status ?? null,
          url: x.web_url
        }
      }
    },
    async pipelines(c, i) {
      const a = await ask(c, { method: 'GET', path: `/projects/${project(i)}/pipelines`, query: { sha: i.sha, ref: i.ref, page: i.page ?? 1, per_page: PER_PAGE, order_by: 'id', sort: 'desc' } })
      const data = (Array.isArray(a.json) ? a.json : []).filter(isObject).map((x) => ({ id: x.id, status: x.status, commit: x.sha, ref: x.ref, createdAt: x.created_at, url: x.web_url }))
      return { summary: `${data.length} pipelines`, data }
    },
    async pipeline_jobs(c, i) {
      const a = await ask(c, { method: 'GET', path: `/projects/${project(i)}/pipelines/${int(i.pipeline, 'pipeline')}/jobs`, query: { per_page: 100 } })
      const data = (Array.isArray(a.json) ? a.json : [])
        .filter(isObject)
        .map((x) => ({ id: x.id, name: x.name, stage: x.stage, status: x.status, allowFailure: x.allow_failure === true, seconds: x.duration ?? null, url: x.web_url }))
      return { summary: `${data.length} jobs`, data }
    },
    async job_log(c, i) {
      const job = int(i.job, 'job')
      const a = await ask(c, { method: 'GET', path: `/projects/${project(i)}/jobs/${job}/trace` })
      const t = tail(plainLog(a.text), LOG_MAX)
      return { summary: `the last ${t.cut ? '16 KB' : 'part'} of job ${job}'s log`, data: t }
    }
  }

  /**
   * A card for a change, waiting for the person: resolves with what the send answered, or why nothing went out.
   * @param {Omit<Card, 'id' | 'expiresAt'>} card @param {() => Promise<Result>} send @param {Call} call @returns {Promise<Result>}
   */
  function waitForPerson(card, send, call) {
    const expiresAt = call.approveBy !== null && !Number.isNaN(Date.parse(call.approveBy)) ? Date.parse(call.approveBy) : d.now() + APPROVAL_MS
    /** @type {Card} */
    const full = { id: d.newId(), ...card, expiresAt }
    return new Promise((resolve) => {
      const o = {
        card: full,
        send,
        resolve,
        claimed: false,
        timer: d.setTimeout(() => {
          if (!o.claimed) end(full.id, refuse('not-approved', 'nobody pressed Send in GitLab Integration in time'))
        }, Math.max(0, expiresAt - d.now()))
      }
      open.set(full.id, o)
      void d.post({ v: 1, type: 'agent.request', request: full }).catch(() => {})
    })
  }

  /** @param {string} id @param {Result} r */
  function end(id, r) {
    const o = open.get(id)
    if (!o) return
    open.delete(id)
    d.clearTimeout(/** @type {any} */ (o.timer))
    void d.post({ v: 1, type: 'agent.request-end', id }).catch(() => {})
    o.resolve(r)
  }

  /** @type {Record<string, (c: Conn, i: Record<string, unknown>, call: Call) => Promise<Result>>} */
  const CHANGES = {
    async create_merge_request(c, i, call) {
      const p = project(i)
      const source = str(i.source_branch, 'source_branch')
      const target = str(i.target_branch, 'target_branch')
      const title = str(i.title, 'title')
      const description = typeof i.description === 'string' ? i.description : ''
      if (description.length > COMMENT_MAX) throw new BadInput('description is at most 10,000 characters')
      const existing = async () => {
        const a = await ask(c, { method: 'GET', path: `/projects/${p}/merge_requests`, query: { state: 'opened', source_branch: source, target_branch: target, per_page: 1 } })
        const x = Array.isArray(a.json) ? a.json.find(isObject) : undefined
        return x ? { summary: `an open merge request !${String(x.iid)} from ${source} into ${target} exists: ${String(x.web_url)}`, data: { iid: x.iid, url: x.web_url, existed: true } } : null
      }
      const found = await existing()
      if (found) return found
      const payload = { source_branch: source, target_branch: target, title, ...(description !== '' ? { description } : {}) }
      return waitForPerson(
        {
          callId: call.id,
          tool: 'create_merge_request',
          connection: c.label,
          project: String(i.project),
          method: 'POST',
          url: api.apiUrl(c, `/projects/${p}/merge_requests`),
          body: `${source} → ${target}\n${title}${description !== '' ? `\n\n${description}` : ''}`,
          agent: call.agent ? { name: call.agent.name, vendor: call.agent.vendor } : null,
          projectName: call.project?.name ?? null
        },
        async () => {
          const a = await d.connections.request(c, { method: 'POST', path: `/projects/${p}/merge_requests`, body: payload })
          if (a.status === 409) return (await existing()) ?? refuse('failed', 'GitLab says a merge request from that branch exists, and none is open')
          const k = api.classify(a.status, a.headers, d.now())
          if (k.kind !== 'ok') return refuse('failed', `GitLab answered ${a.status} to the merge request`)
          const x = isObject(a.json) ? a.json : {}
          return { summary: `opened merge request !${String(x.iid)}: ${String(x.web_url)}`, data: { iid: x.iid, url: x.web_url } }
        },
        call
      )
    },
    async comment_merge_request(c, i, call) {
      const p = project(i)
      const iid = int(i.iid, 'iid')
      if (typeof i.body !== 'string' || i.body.trim() === '') throw new BadInput('body is needed')
      if (i.body.length > COMMENT_MAX) throw new BadInput('body is at most 10,000 characters')
      const body = i.body
      return waitForPerson(
        {
          callId: call.id,
          tool: 'comment_merge_request',
          connection: c.label,
          project: String(i.project),
          method: 'POST',
          url: api.apiUrl(c, `/projects/${p}/merge_requests/${iid}/notes`),
          body,
          agent: call.agent ? { name: call.agent.name, vendor: call.agent.vendor } : null,
          projectName: call.project?.name ?? null
        },
        async () => {
          const a = await d.connections.request(c, { method: 'POST', path: `/projects/${p}/merge_requests/${iid}/notes`, body: { body } })
          const k = api.classify(a.status, a.headers, d.now())
          if (k.kind !== 'ok') return refuse('failed', `GitLab answered ${a.status} to the comment`)
          const x = isObject(a.json) ? a.json : {}
          return { summary: `posted the comment on merge request !${iid}`, data: { id: x.id ?? null } }
        },
        call
      )
    }
  }

  return {
    /**
     * @param {string} name @param {Record<string, unknown>} input @param {Call} call @returns {Promise<Result>}
     */
    async callTool(name, input, call) {
      try {
        if (name === 'connections') {
          const list = await d.connections.allowedForAgents()
          return { summary: `${list.length} GitLab connections`, data: list.map((c) => ({ id: c.id, label: c.label, address: `${c.origin}${c.basePath}` })) }
        }
        const read = READS[name]
        if (read) return await read(await allowed(input.connection), input)
        const change = CHANGES[name]
        if (!change) return refuse('unknown-tool', `GitLab Integration has no tool ${name.slice(0, 60)}`)
        const known = byCall.get(call.id)
        if (known) return await known
        // Registered before anything is awaited, so the same call arriving meanwhile waits on this one
        const answer = (async () => change(await allowed(input.connection), input, call))()
        byCall.set(call.id, answer)
        void answer.finally(() => byCall.delete(call.id)).catch(() => {})
        return await answer
      } catch (e) {
        if (e instanceof Refusal) return refuse(e.problem, e.message)
        if (e instanceof BadInput) return refuse('bad-input', e.message)
        return refuse('failed', `GitLab could not be asked: ${e instanceof Error ? e.message : String(e)}`)
      }
    },

    /** The cards waiting, oldest first. */
    pending() {
      return [...open.values()].filter((o) => !o.claimed).map((o) => o.card)
    },

    /** The person's Send: the card's request goes out once. @param {unknown} id */
    approve(id) {
      const o = typeof id === 'string' ? open.get(id) : undefined
      if (!o || o.claimed) return { claimed: false, done: Promise.resolve() }
      o.claimed = true
      const done = o
        .send()
        .catch((e) => refuse('failed', `the request may not have reached GitLab: ${e instanceof Error ? e.message : String(e)}`))
        .then((r) => end(o.card.id, r))
      return { claimed: true, done }
    },

    /** The person's Decline. @param {unknown} id */
    decline(id) {
      const o = typeof id === 'string' ? open.get(id) : undefined
      if (!o || o.claimed) return false
      end(o.card.id, refuse('declined', 'the person declined it in GitLab Integration'))
      return true
    },

    /** The plugin stopping: every card still waiting ends with nothing sent. */
    stopAll() {
      for (const [id, o] of [...open]) if (!o.claimed) end(id, refuse('not-run', 'GitLab Integration stopped before it was sent'))
    }
  }
}

class Refusal extends Error {
  /** @param {string} problem @param {string} detail */
  constructor(problem, detail) {
    super(detail)
    this.problem = problem
  }
}

class BadInput extends Error {}
