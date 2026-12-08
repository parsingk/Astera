// @ts-check
// What Jira Integration's panel asks its Host code (batch D design §7), through `window.astera.host.send`: the
// connections, the watches, proposals and report cards of the panel's project, a connection checked, a scoped
// connection's own sending, report cards sent or dismissed, and the agent cards. Every answer is
// `{ v: 1, ok: true, ... }` or `{ v: 1, ok: false, problem, detail }`.
import { projectKeyOf } from './watches.mjs'

/** The most the waiting cards a panel is answered take as JSON, under a panel message's 64 KiB. */
const PENDING_MAX = 48_000
/** The most a project's state takes as JSON, under the same limit. */
const STATE_MAX = 48_000

/** The items of `list` that fit in `budget` bytes of JSON, in order, and the bytes they take. @template T @param {T[]} list @param {number} budget */
function fitting(list, budget) {
  /** @type {T[]} */
  const fit = []
  let used = 0
  for (const x of list) {
    const n = Buffer.byteLength(JSON.stringify(x)) + 1
    if (used + n > budget) break
    fit.push(x)
    used += n
  }
  return { fit, used }
}

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {Record<string, unknown>} body */
const reply = (body) => ({ v: 1, ok: true, ...body })
/** @param {string} problem @param {string} detail */
const no = (problem, detail) => ({ v: 1, ok: false, problem, detail })

/**
 * @param {{
 *   connections: ReturnType<typeof import('./connections.mjs').createConnections>,
 *   watches: ReturnType<typeof import('./watches.mjs').createWatches>,
 *   reports: ReturnType<typeof import('./reports.mjs').createReports>,
 *   tools: ReturnType<typeof import('./agentTools.mjs').createAgentTools>,
 *   log: (line: string) => void
 * }} d
 */
export function createServer(d) {
  /** A project's state, within STATE_MAX: the proposals take up to half of what is left after the connections and
   *  watches, the report cards the rest, and proposals any room the cards left; what did not fit is counted.
   *  @param {string} root */
  async function stateOf(root) {
    const key = projectKeyOf(root)
    const [connections, watches] = await Promise.all([d.connections.list(), d.watches.list()])
    const { proposals, elsewhere } = await d.watches.proposalsFor(key)
    const reports = await d.reports.cardsFor(key)
    const head = { connections, watches: watches.filter((w) => w.projectKey === key), elsewhere }
    const room = STATE_MAX - Buffer.byteLength(JSON.stringify(head)) - 200
    const first = fitting(proposals, Math.floor(room / 2))
    const cards = fitting(reports, room - first.used)
    const all = fitting(proposals, room - cards.used)
    return {
      ...head,
      proposals: all.fit,
      reports: cards.fit,
      ...(all.fit.length < proposals.length ? { moreProposals: proposals.length - all.fit.length } : {}),
      ...(cards.fit.length < reports.length ? { moreReports: reports.length - cards.fit.length } : {})
    }
  }

  /**
   * A panel's message.
   * @param {unknown} message
   */
  async function handle(message) {
    if (!isObject(message) || message.v !== 1 || typeof message.type !== 'string') return no('bad-message', 'a message is { v: 1, type }')
    const m = message
    const root = typeof m.projectRoot === 'string' ? m.projectRoot : ''
    try {
      switch (m.type) {
        case 'state':
          return reply(await stateOf(root))
        case 'connection.add': {
          const r = await d.connections.add({ site: m.site, email: m.email, label: m.label, scoped: m.scoped, tokenSecret: m.tokenSecret })
          return 'problem' in r ? no(r.problem, 'the connection was not added') : reply({ connection: r })
        }
        case 'connection.check': {
          const id = String(m.id)
          const check = await d.connections.check(id)
          // A good check is the token working: its watches, paused by a refusal, are asked again
          if (check.ok) d.watches.onTokenChanged(id)
          return reply({ check })
        }
        case 'connection.remove': {
          const id = String(m.id)
          await d.watches.removeByConnection(id)
          await d.reports.removeByConnection(id)
          await d.connections.remove(id)
          return reply({})
        }
        case 'connection.agents': {
          if (typeof m.on !== 'boolean') return no('bad-message', 'connection.agents takes { id, on }')
          const r = await d.connections.setAgents(String(m.id), m.on)
          return 'problem' in r ? no(r.problem, 'the switch did not change') : reply({})
        }
        case 'connection.mayWrite': {
          if (typeof m.on !== 'boolean') return no('bad-message', 'connection.mayWrite takes { id, on }')
          const r = await d.connections.setMayWrite(String(m.id), m.on)
          return 'problem' in r ? no(r.problem, 'the switch did not change') : reply({})
        }
        case 'connection.tokenChanged':
          d.watches.onTokenChanged(String(m.id))
          return reply({})
        case 'watch.add': {
          const r = await d.watches.add({
            projectRoot: root,
            connectionId: m.connectionId,
            jiraProject: m.jiraProject,
            labels: m.labels,
            assignee: m.assignee,
            types: m.types,
            statusCategories: m.statusCategories,
            intervalMinutes: m.intervalMinutes
          })
          return 'problem' in r ? no(r.problem, 'the watch was not added') : reply({ watch: r })
        }
        case 'watch.remove':
          await d.watches.remove(String(m.id))
          return reply({})
        case 'watch.poll':
          void d.watches.pollNow(String(m.id)).catch((e) => d.log(`a poll failed: ${e instanceof Error ? e.message : String(e)}`))
          return reply({})
        case 'proposal.hide':
          await d.watches.hide(projectKeyOf(root), String(m.id))
          return reply({})
        case 'report.refresh':
          await d.reports.refresh()
          return reply({})
        case 'report.transitions':
          return reply({ transitions: await d.reports.transitions(String(m.id)) })
        case 'report.send': {
          const r = await d.reports.send(String(m.id), { comment: m.comment, ...(m.transitionId !== undefined ? { transitionId: m.transitionId } : {}) })
          return r.ok ? reply({}) : no(r.problem, 'detail' in r && typeof r.detail === 'string' ? r.detail : 'the report was not sent')
        }
        case 'report.dismiss':
          await d.reports.dismiss(String(m.id))
          return reply({})
        case 'agent.pending': {
          const all = d.tools.pending()
          const { fit } = fitting(all, PENDING_MAX - 200)
          return reply({ requests: fit, more: all.length - fit.length })
        }
        case 'agent.send': {
          const sent = d.tools.approve(m.id)
          if (!sent.claimed) return no('gone', 'that request is no longer waiting')
          void sent.done.catch((e) => d.log(`an agent's request could not be sent: ${e instanceof Error ? e.message : String(e)}`))
          return reply({ sending: true })
        }
        case 'agent.decline':
          return reply({ declined: d.tools.decline(m.id) })
        default:
          return no('bad-message', `no message ${String(m.type).slice(0, 60)}`)
      }
    } catch (e) {
      return no('failed', e instanceof Error ? e.message : String(e))
    }
  }

  return { handle }
}
