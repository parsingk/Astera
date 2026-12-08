// @ts-check
// What GitLab Integration's panel asks its Host code (batch C design §7), through `window.astera.host.send`: the
// connections, watches and proposals of the panel's project, a connection checked (version and token scopes), the merge
// request and pipelines of the project's branch, the project linked to a GitLab project by hand, and the agent cards. Every
// answer is `{ v: 1, ok: true, ... }` or `{ v: 1, ok: false, problem, detail }`.
import { loadUi } from './ui.mjs'
import { displayRemote, matchConnection, parseRemote } from './remote.mjs'
import { projectKeyOf } from './watches.mjs'

export const MAP_PREFIX = 'map:'
/** The most the waiting cards a panel is answered take as JSON, under a panel message's 64 KiB. */
const PENDING_MAX = 48_000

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
 *   tools: ReturnType<typeof import('./agentTools.mjs').createAgentTools>,
 *   storage: { get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void>, delete?(key: string): Promise<void>, keys?(): Promise<string[]> },
 *   git: { remote(root: string): Promise<string | null>, branch(root: string): Promise<string | null>, head(root: string): Promise<string | null> },
 *   log: (line: string) => void
 * }} d
 */
export function createServer(d) {
  const { api } = loadUi()

  /** @param {string} key */
  const drop = (key) => (d.storage.delete ? d.storage.delete(key) : d.storage.set(key, null))

  /** The mapping the person set for a project, or null. @param {string} root */
  async function mapping(root) {
    const v = await d.storage.get(MAP_PREFIX + projectKeyOf(root))
    return isObject(v) && typeof v.connectionId === 'string' && typeof v.projectPath === 'string' ? { connectionId: v.connectionId, projectPath: v.projectPath } : null
  }

  /** @param {string} root */
  async function stateOf(root) {
    const [connections, watches] = await Promise.all([d.connections.list(), d.watches.list()])
    const key = projectKeyOf(root)
    return { connections, watches: watches.filter((w) => w.projectKey === key), ...(await d.watches.proposalsFor(key)), mapping: await mapping(root) }
  }

  /** The merge request and pipelines of a project's branch. @param {string} root */
  async function mrView(root) {
    const remoteUrl = await d.git.remote(root)
    const found = matchConnection(remoteUrl ? parseRemote(remoteUrl) : null, await d.connections.list(), await mapping(root))
    if (!found) return reply({ match: null, remote: remoteUrl === null ? null : displayRemote(remoteUrl) })
    const c = found.connection
    const ask = async (/** @type {{ method: string, path: string, query?: Record<string, unknown> }} */ r) => {
      const a = await d.connections.request(c, r)
      const k = api.classify(a.status, a.headers, Date.now())
      if (k.kind !== 'ok') throw new Error(`GitLab answered ${a.status}`)
      return a.json
    }
    const [branch, head] = await Promise.all([d.git.branch(root), d.git.head(root)])
    const project = await ask({ method: 'GET', path: `/projects/${api.projectId(found.projectPath)}` })
    const pid = isObject(project) ? project.id : null
    if (typeof pid !== 'number') throw new Error(`GitLab sent no project for ${found.projectPath}`)
    const mrs = branch ? await ask({ method: 'GET', path: `/projects/${pid}/merge_requests`, query: { state: 'opened', source_branch: branch, per_page: 1 } }) : []
    const mr = Array.isArray(mrs) && isObject(mrs[0]) ? mrs[0] : null
    let detail = null
    /** @type {Record<string, unknown>[]} */
    let failedJobs = []
    if (mr) {
      const full = await ask({ method: 'GET', path: `/projects/${pid}/merge_requests/${String(mr.iid)}` })
      const p = isObject(full) && isObject(full.head_pipeline) ? full.head_pipeline : null
      detail = { iid: mr.iid, title: mr.title, source: mr.source_branch, target: mr.target_branch, head: mr.sha, url: mr.web_url, pipeline: p ? { id: p.id, status: p.status, url: p.web_url } : null }
      if (p && p.status === 'failed') {
        const jobs = await ask({ method: 'GET', path: `/projects/${pid}/pipelines/${String(p.id)}/jobs`, query: { scope: ['failed'], per_page: 100 } })
        failedJobs = (Array.isArray(jobs) ? jobs : []).filter(isObject).map((j) => ({ id: j.id, name: j.name, stage: j.stage, seconds: j.duration ?? null, url: j.web_url }))
      }
    }
    const list = await ask({ method: 'GET', path: `/projects/${pid}/pipelines`, query: { per_page: 10, order_by: 'id', sort: 'desc' } })
    const pipelines = (Array.isArray(list) ? list : []).filter(isObject).map((x) => ({ id: x.id, status: x.status, sha: x.sha, ref: x.ref, createdAt: x.created_at, url: x.web_url }))
    return reply({ match: { connection: c.label, projectPath: found.projectPath }, branch, head, mr: detail, failedJobs, pipelines })
  }

  /** A connection's GitLab version and token scopes (null where GitLab does not say). @param {string} id */
  async function check(id) {
    const c = await d.connections.get(id)
    if (!c) return no('no-connection', 'that connection was removed')
    const v = await d.connections.request(c, { method: 'GET', path: '/version' })
    const kind = api.classify(v.status, v.headers, Date.now()).kind
    if (kind === 'auth') return reply({ id, tokenRefused: true, version: null, scopes: null })
    const version = isObject(v.json) && typeof v.json.version === 'string' ? v.json.version : null
    const s = await d.connections.request(c, { method: 'GET', path: '/personal_access_tokens/self' }).catch(() => null)
    const scopes = s && s.status === 200 && isObject(s.json) && Array.isArray(s.json.scopes) ? s.json.scopes.filter((x) => typeof x === 'string') : null
    // The token is good: a connection paused by a refused token is asked again
    d.watches.onTokenChanged(id)
    return reply({ id, tokenRefused: false, version, scopes })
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
          const r = await d.connections.add({ url: m.url, label: m.label, tokenSecret: m.tokenSecret })
          return 'problem' in r ? no(r.problem, 'the connection was not added') : reply({ connection: r })
        }
        case 'connection.remove': {
          const id = String(m.id)
          await d.watches.removeByConnection(id)
          // The projects linked to it by hand are linked to nothing now
          for (const k of (await d.storage.keys?.()) ?? []) {
            if (!k.startsWith(MAP_PREFIX)) continue
            const v = await d.storage.get(k)
            if (isObject(v) && v.connectionId === id) await drop(k)
          }
          await d.connections.remove(id)
          return reply({})
        }
        case 'connection.agents': {
          if (typeof m.on !== 'boolean') return no('bad-message', 'connection.agents takes { id, on }')
          const r = await d.connections.setAgents(String(m.id), m.on)
          return 'problem' in r ? no(r.problem, 'the switch did not change') : reply({})
        }
        case 'connection.check':
          return await check(String(m.id))
        case 'connection.tokenChanged':
          d.watches.onTokenChanged(String(m.id))
          return reply({})
        case 'watch.add': {
          const r = await d.watches.add({ projectRoot: root, connectionId: m.connectionId, projectPath: m.projectPath, label: m.label, intervalMinutes: m.intervalMinutes })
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
        case 'mr.view':
          return await mrView(root)
        case 'map.set': {
          if (root === '' || typeof m.connectionId !== 'string' || typeof m.projectPath !== 'string' || m.projectPath.trim() === '') return no('bad-message', 'map.set takes { projectRoot, connectionId, projectPath }')
          await d.storage.set(MAP_PREFIX + projectKeyOf(root), { connectionId: m.connectionId, projectPath: m.projectPath.trim() })
          return reply({})
        }
        case 'map.clear':
          await drop(MAP_PREFIX + projectKeyOf(root))
          return reply({})
        case 'agent.pending': {
          const all = d.tools.pending()
          const fit = []
          let size = 200
          for (const r of all) {
            const n = Buffer.byteLength(JSON.stringify(r)) + 1
            if (size + n > PENDING_MAX) break
            fit.push(r)
            size += n
          }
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

  return { handle, mapping }
}
