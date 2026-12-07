// @ts-check
// Jira Integration's agent tools (batch D design §8). Every tool works only through a connection with "allow AI agents"
// on, and answers Jira's data as data. Reads go straight to Jira, with JQL the plugin builds (there is no free JQL);
// `comment_issue` and `transition_issue` wait for the person's Send on a card in the panel showing the exact comment or
// the transition's name, until Astera's approval ends (`call.approveBy`), and the same call asked again waits on the same
// card, so nothing is posted twice. A connection Astera does not let the plugin send to is refused before any card. What
// agents asked is recorded by Astera itself, which the panel reads with `window.astera.agentCalls()`.
import { loadUi } from './ui.mjs'

const TEXT_MAX = 20_000
const COMMENT_TEXT_MAX = 5_000
const COMMENT_MAX = 10_000
const COMMENTS = 10
/** What the comments of one issue answer take in all, newest first, so the answer stays within the 48,000 characters
 *  Astera keeps of a tool's data with a description of up to TEXT_MAX. */
const COMMENTS_TOTAL_MAX = 20_000
const PER_PAGE = 20
const PAGE_SIZE = 100
const LIST_MAX = 10
const APPROVAL_MS = 600_000
const CATEGORIES = ['To Do', 'In Progress', 'Done']
const ASSIGNEES = ['me', 'unassigned', 'anyone']
const ISSUE = /^(?:[A-Z][A-Z0-9_]{1,29}-\d{1,12}|\d{1,18})$/
const FIELDS = 'summary,status,issuetype,labels,assignee,updated'
const DETAIL_FIELDS = 'summary,status,issuetype,labels,assignee,reporter,description,updated'
/** The broker's refusals that come before anything is sent: a change refused so never reached Jira. */
const BEFORE_SENDING = new Set(['NOT_GRANTED', 'PRIVATE_ADDRESS', 'BLOCKED_ADDRESS', 'ORIGIN_NOT_LISTED', 'SECRET_UNKNOWN', 'SECRET_NOT_BOUND', 'BAD_REQUEST', 'TOO_MANY_REQUESTS', 'TLS'])
/** The code of a broker refusal (`CODE: sentence`), or null. @param {unknown} e */
const codeOf = (e) => /^([A-Z_]+): /.exec(e instanceof Error ? e.message : String(e))?.[1] ?? null

/** @typedef {{ id: string, label: string, site: string, scoped: boolean, cloudId?: string }} Conn */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown }} Answer */
/** @typedef {import('@astera-app/plugin-sdk').AgentToolCall} Call */
/** @typedef {import('@astera-app/plugin-sdk').AgentToolResult} Result */
/**
 * A card the panel shows: what will be sent, to where, for whom.
 * @typedef {{ id: string, callId: string, tool: string, connection: string, issue: string, method: string, url: string, body: string,
 *   agent: { name: string, vendor: string } | null, projectName: string | null, expiresAt: number }} Card
 */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {unknown} x @param {string} key @returns {string} */
const textAt = (x, key) => (isObject(x) && typeof x[key] === 'string' ? x[key] : '')
/** @param {string} problem @param {string} detail @returns {Result} */
const refuse = (problem, detail) => ({ refused: { problem, detail } })

/**
 * @param {{
 *   connections: { get(id: string): Promise<Conn | undefined>, allowedForAgents(): Promise<Conn[]>, canSend(c: Conn): Promise<boolean>, request(c: Conn, r: { method: string, path: string, query?: Record<string, unknown>, body?: unknown }, signal?: AbortSignal): Promise<Answer> },
 *   post(message: object): Promise<void>,
 *   now(): number,
 *   newId(): string,
 *   setTimeout: typeof setTimeout,
 *   clearTimeout: typeof clearTimeout
 * }} d
 */
export function createAgentTools(d) {
  const jira = loadUi()
  /** Cards waiting, by card id. @type {Map<string, { card: Card, connectionId: string, send: () => Promise<Result>, resolve(r: Result): void, timer: unknown, claimed: boolean }>} */
  const open = new Map()
  /** A change call's answer, by call id: the same call again waits on it. @type {Map<string, Promise<Result>>} */
  const byCall = new Map()

  /** @param {unknown} v @param {string} name @returns {string} */
  const str = (v, name) => {
    if (typeof v !== 'string' || v.trim() === '') throw new BadInput(`${name} is needed`)
    return v.trim()
  }
  /** @param {unknown} v @param {string} name @returns {string} */
  const issueOf = (v, name = 'issue') => {
    const s = str(v, name)
    if (!ISSUE.test(s)) throw new BadInput(`${name} is an issue's key such as ENG-12, or its numeric id`)
    return s
  }
  /** @param {unknown} v @param {string} name @param {string[] | null} only @returns {string[]} */
  const list = (v, name, only) => {
    if (v === undefined) return []
    if (!Array.isArray(v) || v.length > LIST_MAX || !v.every((x) => typeof x === 'string' && x.trim() !== '' && x.length <= 100)) throw new BadInput(`${name} is a list of at most ${LIST_MAX} short texts`)
    if (only && !v.every((x) => only.includes(x))) throw new BadInput(`${name} holds only ${only.join(', ')}`)
    return v.map((x) => x.trim())
  }

  /** The connection a tool names, when agents may use it. @param {unknown} id */
  async function allowed(id) {
    const c = (await d.connections.allowedForAgents()).find((x) => x.id === id)
    if (!c) throw new Refusal('not-allowed', `Allow AI agents is off for Jira connection ${String(id).slice(0, 64)} in Jira Integration, or it does not exist: call connections, or ask the person to turn it on`)
    return c
  }

  /** @param {Conn} c @param {{ method: string, path: string, query?: Record<string, unknown>, body?: unknown }} r @param {AbortSignal} [signal] */
  async function ask(c, r, signal) {
    const a = await d.connections.request(c, r, signal)
    const k = jira.classify(a.status, a.headers, d.now())
    if (k.kind === 'ok') return a
    if (k.kind === 'auth') throw new Refusal('token-refused', `Jira refused the token of ${c.label}: the person can change it in Jira Integration`)
    if (k.kind === 'forbidden') throw new Refusal('forbidden', 'Jira answered 403: the token’s account may not do this')
    if (k.kind === 'not-found') throw new Refusal('not-found', `Jira answered 404 for ${r.path}: it is not there, or the token cannot see it`)
    if (k.kind === 'rate') throw new Refusal('rate-limited', `Jira asks to wait ${Math.ceil((k.waitMs ?? 60_000) / 1000)} seconds before asking again`)
    throw new Refusal('failed', `Jira answered ${a.status}`)
  }

  /** @param {Conn} c @param {string} key */
  const browse = (c, key) => `${c.site}/browse/${encodeURIComponent(key)}`

  /** @param {Conn} c @param {string} issue @param {AbortSignal} [signal] */
  async function transitionsOf(c, issue, signal) {
    const a = await ask(c, { method: 'GET', path: `/issue/${issue}/transitions` }, signal)
    const ts = isObject(a.json) && Array.isArray(a.json.transitions) ? a.json.transitions : []
    return ts.filter((t) => isObject(t) && typeof t.id === 'string').map((t) => ({ id: String(t.id), name: textAt(t, 'name') || String(t.id), to: textAt(t.to, 'name') }))
  }

  /** @type {Record<string, (c: Conn, i: Record<string, unknown>, signal?: AbortSignal) => Promise<Result>>} */
  const READS = {
    async search_issues(c, i, signal) {
      const project = str(i.project, 'project')
      if (!jira.goodProjectKey(project)) throw new BadInput('project is a project key such as ENG')
      const assignee = i.assignee === undefined ? 'anyone' : i.assignee
      if (typeof assignee !== 'string' || !ASSIGNEES.includes(assignee)) throw new BadInput('assignee is me, unassigned or anyone')
      const page = i.page === undefined ? 1 : i.page
      if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 50) throw new BadInput('page is a whole number from 1 to 50')
      const jql = jira.buildJql({
        project,
        labels: list(i.labels, 'labels', null),
        assignee,
        types: list(i.types, 'types', null),
        statusCategories: list(i.statusCategories, 'statusCategories', CATEGORIES),
        ...(typeof i.text === 'string' && i.text.trim() !== '' ? { text: i.text.slice(0, 200) } : {})
      })
      // /search/jql pages by token: read on until the page asked for is in hand
      /** @type {any[]} */
      const found = []
      /** @type {Set<string>} */
      const tokens = new Set()
      /** @type {string | undefined} */
      let token
      while (found.length < page * PER_PAGE) {
        const a = await ask(c, { method: 'GET', path: '/search/jql', query: { jql, fields: FIELDS, maxResults: PAGE_SIZE, ...(token !== undefined ? { nextPageToken: token } : {}) } }, signal)
        const j = isObject(a.json) ? a.json : {}
        found.push(...(Array.isArray(j.issues) ? j.issues.filter((x) => isObject(x) && typeof x.id === 'string') : []))
        const next = j.nextPageToken
        if (typeof next !== 'string' || next === '' || j.isLast === true || tokens.has(next)) break
        tokens.add(next)
        token = next
      }
      const data = found.slice((page - 1) * PER_PAGE, page * PER_PAGE).map((x) => {
        const f = isObject(x.fields) ? x.fields : {}
        const key = typeof x.key === 'string' ? x.key : x.id
        return {
          id: x.id,
          key,
          summary: textAt(f, 'summary'),
          status: textAt(f.status, 'name'),
          type: textAt(f.issuetype, 'name'),
          labels: Array.isArray(f.labels) ? f.labels.filter((/** @type {unknown} */ l) => typeof l === 'string') : [],
          assignee: textAt(f.assignee, 'displayName') || null,
          updated: textAt(f, 'updated'),
          url: browse(c, key)
        }
      })
      return { summary: `${data.length} issues of ${project}, page ${page}`, data }
    },
    async issue(c, i, signal) {
      const issue = issueOf(i.issue)
      const a = await ask(c, { method: 'GET', path: `/issue/${issue}`, query: { fields: DETAIL_FIELDS } }, signal)
      const x = isObject(a.json) ? a.json : {}
      const f = isObject(x.fields) ? x.fields : {}
      const key = typeof x.key === 'string' ? x.key : issue
      const cm = await ask(c, { method: 'GET', path: `/issue/${issue}/comment`, query: { orderBy: '-created', maxResults: COMMENTS } }, signal)
      const comments = isObject(cm.json) && Array.isArray(cm.json.comments) ? cm.json.comments.filter(isObject) : []
      return {
        summary: `${key}: ${textAt(f, 'summary')}`,
        data: {
          id: typeof x.id === 'string' ? x.id : null,
          key,
          summary: textAt(f, 'summary'),
          status: textAt(f.status, 'name'),
          type: textAt(f.issuetype, 'name'),
          labels: Array.isArray(f.labels) ? f.labels.filter((l) => typeof l === 'string') : [],
          assignee: textAt(f.assignee, 'displayName') || null,
          reporter: textAt(f.reporter, 'displayName') || null,
          url: browse(c, key),
          description: jira.adfToText(f.description, TEXT_MAX),
          ...commentsWithin(comments.slice(0, COMMENTS))
        }
      }
    },
    async transitions(c, i, signal) {
      const issue = issueOf(i.issue)
      const data = await transitionsOf(c, issue, signal)
      return { summary: `${data.length} transitions of ${issue}`, data }
    }
  }

  /** An issue's comments, newest first, as long as they fit COMMENTS_TOTAL_MAX, and how many did not. @param {Record<string, any>[]} list */
  function commentsWithin(list) {
    /** @type {{ author: string | null, created: string, text: string }[]} */
    const out = []
    let left = COMMENTS_TOTAL_MAX
    for (const m of list) {
      const text = jira.adfToText(m.body, Math.min(COMMENT_TEXT_MAX, left))
      if (text.length > left || left <= 0) break
      out.push({ author: textAt(m.author, 'displayName') || null, created: textAt(m, 'created'), text })
      left -= text.length
    }
    return { comments: out, ...(out.length < list.length ? { commentsLeftOut: list.length - out.length } : {}) }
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

  /**
   * A card for a change, waiting for the person: resolves with what the send answered, or why nothing went out.
   * @param {Conn} c @param {Omit<Card, 'id' | 'expiresAt'>} card @param {() => Promise<Result>} send @param {Call} call @returns {Promise<Result>}
   */
  async function waitForPerson(c, card, send, call) {
    // Astera lets the plugin only read there, or a scoped connection's own sending is off: a card would offer what cannot go
    if (!(await d.connections.canSend(c)))
      throw new Refusal('read-only', `Jira Integration may only read from ${c.label}: ask the person to allow sending on the connection in Jira Integration's panel`)
    const expiresAt = call.approveBy !== null && !Number.isNaN(Date.parse(call.approveBy)) ? Date.parse(call.approveBy) : d.now() + APPROVAL_MS
    /** @type {Card} */
    const full = { id: d.newId(), ...card, expiresAt }
    return new Promise((resolve) => {
      const o = {
        card: full,
        connectionId: c.id,
        send,
        resolve,
        claimed: false,
        timer: d.setTimeout(() => {
          if (!o.claimed) end(full.id, refuse('not-approved', 'nobody pressed Send in Jira Integration in time'))
        }, Math.max(0, expiresAt - d.now()))
      }
      open.set(full.id, o)
      void d.post({ v: 1, type: 'agent.request', request: full }).catch(() => {})
    })
  }

  /** @param {Call} call */
  const whoOf = (call) => ({ agent: call.agent ? { name: call.agent.name, vendor: call.agent.vendor } : null, projectName: call.project?.name ?? null })

  /** @type {Record<string, (c: Conn, i: Record<string, unknown>, call: Call) => Promise<Result>>} */
  const CHANGES = {
    async comment_issue(c, i, call) {
      const issue = issueOf(i.issue)
      if (typeof i.body !== 'string' || i.body.trim() === '') throw new BadInput('body is needed')
      if (i.body.length > COMMENT_MAX) throw new BadInput('body is at most 10,000 characters')
      const body = i.body
      return waitForPerson(
        c,
        { callId: call.id, tool: 'comment_issue', connection: c.label, issue, method: 'POST', url: `${jira.apiBase(c)}/issue/${issue}/comment`, body, ...whoOf(call) },
        async () => {
          const a = await d.connections.request(c, { method: 'POST', path: `/issue/${issue}/comment`, body: { body: jira.textToAdf(body) } })
          const k = jira.classify(a.status, a.headers, d.now())
          if (k.kind !== 'ok') return refuse('failed', `Jira answered ${a.status} to the comment`)
          return { summary: `posted the comment on ${issue}`, data: { id: isObject(a.json) && typeof a.json.id === 'string' ? a.json.id : null } }
        },
        call
      )
    },
    async transition_issue(c, i, call) {
      const issue = issueOf(i.issue)
      const transition = str(i.transition, 'transition')
      if (!/^\d{1,12}$/.test(transition)) throw new BadInput('transition is a transition id, from transitions')
      // A connection that may not send is refused before Jira is asked anything
      if (!(await d.connections.canSend(c)))
        throw new Refusal('read-only', `Jira Integration may only read from ${c.label}: ask the person to allow sending on the connection in Jira Integration's panel`)
      const t = (await transitionsOf(c, issue)).find((x) => x.id === transition)
      if (!t) throw new BadInput(`Jira does not offer transition ${transition} for ${issue} now: call transitions`)
      return waitForPerson(
        c,
        { callId: call.id, tool: 'transition_issue', connection: c.label, issue, method: 'POST', url: `${jira.apiBase(c)}/issue/${issue}/transitions`, body: jira.transitionLabel(t), ...whoOf(call) },
        async () => {
          const a = await d.connections.request(c, { method: 'POST', path: `/issue/${issue}/transitions`, body: { transition: { id: transition } } })
          const k = jira.classify(a.status, a.headers, d.now())
          if (k.kind !== 'ok') return refuse('failed', `Jira answered ${a.status} to the transition`)
          return { summary: `moved ${issue} through ${t.name}`, data: { transition } }
        },
        call
      )
    }
  }

  return {
    /**
     * @param {string} name @param {Record<string, unknown>} input @param {Call} call @param {AbortSignal} [signal] the call's: Astera stopped waiting
     * @returns {Promise<Result>}
     */
    async callTool(name, input, call, signal) {
      try {
        if (name === 'connections') {
          const data = []
          for (const c of await d.connections.allowedForAgents()) data.push({ id: c.id, label: c.label, site: c.site, canSend: await d.connections.canSend(c) })
          return { summary: `${data.length} Jira connections`, data }
        }
        const read = READS[name]
        if (read) return await read(await allowed(input.connection), input, signal)
        const change = CHANGES[name]
        if (!change) return refuse('unknown-tool', `Jira Integration has no tool ${name.slice(0, 60)}`)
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
        return refuse('failed', `Jira could not be asked: ${e instanceof Error ? e.message : String(e)}`)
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
      const done = (async () => {
        // The agent switch is asked again: one turned off while the card waited sends nothing
        if (!(await d.connections.allowedForAgents()).some((c) => c.id === o.connectionId))
          return refuse('not-allowed', 'Allow AI agents was turned off for this connection before Send: nothing was sent')
        return o.send()
      })()
        .catch((e) =>
          BEFORE_SENDING.has(codeOf(e) ?? '')
            ? refuse('not-sent', `nothing reached Jira: ${e instanceof Error ? e.message : String(e)}`)
            : refuse('failed', `the request may have reached Jira: ${e instanceof Error ? e.message : String(e)}`)
        )
        .then((r) => end(o.card.id, r))
      return { claimed: true, done }
    },

    /** The person's Decline. @param {unknown} id */
    decline(id) {
      const o = typeof id === 'string' ? open.get(id) : undefined
      if (!o || o.claimed) return false
      end(o.card.id, refuse('declined', 'the person declined it in Jira Integration'))
      return true
    },

    /** The plugin stopping: every card still waiting ends with nothing sent. */
    stopAll() {
      for (const [id, o] of [...open]) if (!o.claimed) end(id, refuse('not-run', 'Jira Integration stopped before it was sent'))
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
