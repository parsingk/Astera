// @ts-check
// GitLab issues as a job source (batch C design §5). Astera asks it when the person searches for a ticket in the Jobs
// view: the open issues of the watched GitLab projects (any label), newest first, 20 a page, one project after another.
// An item is `<connection>:<project id>#<iid>`, the numeric project id so an id stays within the job sources' 200
// characters. An issue's description is someone else's text: it goes to Astera as evidence, which Astera quotes as data,
// and the objective is the issue's title.
import { loadUi } from './ui.mjs'

const PER_PAGE = 20
const BODY_MAX = 20_000
const ITEM = /^([A-Za-z0-9_-]{1,64}):(\d{1,12})#(\d{1,12})$/

/** @typedef {{ id: string, origin: string, basePath: string }} Conn */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown }} Answer */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/** `s` within `max` characters, `…` included, never halving a code point. @param {string} s @param {number} max */
function cut(s, max) {
  if (s.length <= max) return s
  const chars = Array.from(s)
  if (chars.length <= max) return s
  return chars.slice(0, max - 1).join('') + '…'
}

/** @param {unknown} v @returns {string} */
const names = (v) => (Array.isArray(v) ? v.map((x) => (isObject(x) && typeof x.username === 'string' ? x.username : typeof x === 'string' ? x : '')).filter((x) => x !== '').join(', ') : '')

/**
 * @param {{
 *   watched: () => Promise<{ connectionId: string, projectPath: string }[]>,
 *   connections: { get(id: string): Promise<Conn | undefined>, request(c: Conn, r: { method: string, path: string, query?: Record<string, unknown> }): Promise<Answer> }
 * }} d
 */
export function createSource(d) {
  const { api } = loadUi()

  /** @param {Conn} c @param {{ method: string, path: string, query?: Record<string, unknown> }} r */
  async function ask(c, r) {
    const a = await d.connections.request(c, r)
    const k = api.classify(a.status, a.headers, Date.now())
    if (k.kind === 'auth') throw new Error(`GitLab refused the token of ${c.id}: change it in GitLab Integration's panel`)
    if (k.kind === 'forbidden' || k.kind === 'not-found') throw new Error(`GitLab answered ${a.status}: the project or issue is not there, or the token cannot see it`)
    if (k.kind !== 'ok') throw new Error(`GitLab answered ${a.status}`)
    return a
  }

  /** The watched projects, each once. */
  async function projects() {
    /** @type {{ connectionId: string, projectPath: string }[]} */
    const out = []
    for (const p of await d.watched()) if (!out.some((x) => x.connectionId === p.connectionId && x.projectPath === p.projectPath)) out.push(p)
    return out
  }

  /** @param {string} id */
  async function itemOf(id) {
    const m = ITEM.exec(id)
    if (!m) throw new Error(`${id} is not a GitLab item`)
    const c = await d.connections.get(m[1])
    if (!c) throw new Error(`no GitLab connection ${m[1]}: it was removed from GitLab Integration`)
    const a = await ask(c, { method: 'GET', path: `/projects/${m[2]}/issues/${m[3]}` })
    if (!isObject(a.json)) throw new Error(`GitLab sent no issue for ${id}`)
    return { id, issue: a.json }
  }

  return {
    /** @param {{ query?: string, cursor?: string }} input */
    async listItems(input) {
      let at = { w: 0, p: 1 }
      if (input.cursor !== undefined) {
        try {
          const c = JSON.parse(input.cursor)
          if (!isObject(c) || !Number.isInteger(c.w) || !Number.isInteger(c.p) || Number(c.w) < 0 || Number(c.p) < 1) throw new Error('shape')
          at = { w: Number(c.w), p: Number(c.p) }
        } catch {
          throw new Error('the cursor is not one GitLab Integration gave')
        }
      }
      const list = await projects()
      const proj = list[at.w]
      if (!proj) return { items: [] }
      const c = await d.connections.get(proj.connectionId)
      if (!c) throw new Error(`no GitLab connection ${proj.connectionId}: it was removed from GitLab Integration`)
      const p = await ask(c, { method: 'GET', path: `/projects/${api.projectId(proj.projectPath)}` })
      const pid = isObject(p.json) && typeof p.json.id === 'number' ? p.json.id : null
      if (pid === null) throw new Error(`GitLab sent no project for ${proj.projectPath}`)
      const query = input.query?.trim()
      const a = await ask(c, {
        method: 'GET',
        path: `/projects/${pid}/issues`,
        query: { state: 'opened', order_by: 'created_at', sort: 'desc', per_page: PER_PAGE, page: at.p, ...(query ? { search: query } : {}) }
      })
      const items = (Array.isArray(a.json) ? a.json : [])
        .filter((i) => isObject(i) && typeof i.iid === 'number')
        .map((i) => {
          const labels = Array.isArray(i.labels) ? i.labels.filter((/** @type {unknown} */ x) => typeof x === 'string') : []
          return {
            id: `${c.id}:${pid}#${i.iid}`,
            key: `${proj.projectPath}#${i.iid}`,
            title: typeof i.title === 'string' ? i.title : `#${i.iid}`,
            status: typeof i.state === 'string' ? i.state : 'opened',
            ...(typeof i.web_url === 'string' ? { url: i.web_url } : {}),
            summary: [`${proj.projectPath}#${i.iid}`, ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ')
          }
        })
      const more = api.nextPage(a.headers, c, 'https://x/') !== null
      const next = more ? { w: at.w, p: at.p + 1 } : at.w + 1 < list.length ? { w: at.w + 1, p: 1 } : null
      return { items, ...(next ? { nextCursor: JSON.stringify(next) } : {}) }
    },

    /** @param {string} id */
    async getItem(id) {
      const { issue } = await itemOf(id)
      const project = isObject(issue.references) && typeof issue.references.full === 'string' ? issue.references.full.replace(/#\d+$/, '') : ''
      const labels = Array.isArray(issue.labels) ? issue.labels.filter((x) => typeof x === 'string').join(', ') : ''
      const author = isObject(issue.author) && typeof issue.author.username === 'string' ? issue.author.username : ''
      const assignees = names(issue.assignees)
      return {
        id,
        key: isObject(issue.references) && typeof issue.references.full === 'string' ? issue.references.full : `#${issue.iid}`,
        title: typeof issue.title === 'string' ? issue.title : id,
        status: typeof issue.state === 'string' ? issue.state : 'opened',
        ...(typeof issue.web_url === 'string' ? { url: issue.web_url } : {}),
        body: cut(typeof issue.description === 'string' ? issue.description : '', BODY_MAX),
        fields: {
          ...(project !== '' ? { Project: project } : {}),
          ...(labels !== '' ? { Labels: labels } : {}),
          ...(author !== '' ? { Author: author } : {}),
          ...(assignees !== '' ? { Assignees: assignees } : {})
        }
      }
    },

    /** @param {string} id */
    async buildJobContext(id) {
      const { issue } = await itemOf(id)
      const ref = isObject(issue.references) && typeof issue.references.full === 'string' ? issue.references.full : id
      const description = cut(typeof issue.description === 'string' ? issue.description : '', BODY_MAX)
      const labels = Array.isArray(issue.labels) ? issue.labels.filter((x) => typeof x === 'string').join(', ') : ''
      const author = isObject(issue.author) && typeof issue.author.username === 'string' ? issue.author.username : ''
      return {
        objective: typeof issue.title === 'string' ? issue.title : ref,
        sourceLabel: `GitLab ${ref}`,
        ...(typeof issue.web_url === 'string' ? { sourceUrl: issue.web_url } : {}),
        ...(description !== '' ? { evidence: [{ label: 'Issue description', content: description }] } : {}),
        metadata: { ...(labels !== '' ? { labels } : {}), ...(author !== '' ? { author } : {}) }
      }
    }
  }
}
