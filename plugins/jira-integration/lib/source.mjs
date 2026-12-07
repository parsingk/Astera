// @ts-check
// Jira issues as a job source (batch D design §5). Astera asks it when the person searches for a ticket in the Jobs view:
// the open issues of the watched Jira projects (any filter of the watch), newest updated first, 20 a page, one project
// after another, a text search quoted into the JQL. An item is `<connection>:<issue id>`, Jira's numeric id, which stays
// the same when an issue moves to another project. An issue's description and comments are someone else's text: they go
// to Astera as evidence, which Astera quotes as data, and the objective is the issue's summary.
import { loadUi } from './ui.mjs'

const PER_PAGE = 20
const BODY_MAX = 20_000
const COMMENT_MAX = 5_000
const COMMENTS = 5
const CURSOR_MAX = 1900
const OPEN = ['To Do', 'In Progress']
const ITEM = /^([A-Za-z0-9_-]{1,64}):(\d{1,18})$/
const FIELDS = 'summary,status,issuetype,labels'
const DETAIL_FIELDS = 'summary,status,issuetype,labels,project,assignee,reporter,description'

/** @typedef {{ id: string, site: string, label: string }} Conn */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown }} Answer */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {unknown} x @param {string} key @returns {string} */
const textAt = (x, key) => (isObject(x) && typeof x[key] === 'string' ? x[key] : '')
/** @param {unknown} v @returns {string[]} */
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])

/**
 * @param {{
 *   watched: () => Promise<{ connectionId: string, jiraProject: string }[]>,
 *   connections: { get(id: string): Promise<Conn | undefined>, request(c: Conn, r: { method: string, path: string, query?: Record<string, unknown> }): Promise<Answer> }
 * }} d
 */
export function createSource(d) {
  const jira = loadUi()

  /** @param {Conn} c @param {{ method: string, path: string, query?: Record<string, unknown> }} r */
  async function ask(c, r) {
    const a = await d.connections.request(c, r)
    const k = jira.classify(a.status, a.headers, Date.now())
    if (k.kind === 'auth') throw new Error(`Jira refused the token of ${c.label}: change it in Jira Integration's panel`)
    if (k.kind === 'forbidden' || k.kind === 'not-found') throw new Error(`Jira answered ${a.status}: the project or issue is not there, or the token cannot see it`)
    if (k.kind !== 'ok') throw new Error(`Jira answered ${a.status}`)
    return a
  }

  /** @param {string} connectionId */
  async function connection(connectionId) {
    const c = await d.connections.get(connectionId)
    if (!c) throw new Error(`no Jira connection ${connectionId}: it was removed from Jira Integration`)
    return c
  }

  /** @param {Conn} c @param {string} key */
  const browse = (c, key) => `${c.site}/browse/${encodeURIComponent(key)}`

  /** @param {string} id */
  async function itemOf(id) {
    const m = ITEM.exec(id)
    if (!m) throw new Error(`${id} is not a Jira item`)
    const c = await connection(m[1])
    const a = await ask(c, { method: 'GET', path: `/issue/${m[2]}`, query: { fields: DETAIL_FIELDS } })
    if (!isObject(a.json) || !isObject(a.json.fields)) throw new Error(`Jira sent no issue for ${id}`)
    const f = a.json.fields
    const key = typeof a.json.key === 'string' ? a.json.key : m[2]
    return { c, issueId: m[2], key, f }
  }

  return {
    /** @param {{ query?: string, cursor?: string }} input */
    async listItems(input) {
      /** @type {{ w: number, t: string | null }} */
      let at = { w: 0, t: null }
      if (input.cursor !== undefined) {
        try {
          const c = JSON.parse(input.cursor)
          if (!isObject(c) || !Number.isInteger(c.w) || Number(c.w) < 0 || (c.t !== null && typeof c.t !== 'string')) throw new Error('shape')
          at = { w: Number(c.w), t: /** @type {string | null} */ (c.t) }
        } catch {
          throw new Error('the cursor is not one Jira Integration gave')
        }
      }
      const list = await d.watched()
      const proj = list[at.w]
      if (!proj) return { items: [] }
      const c = await connection(proj.connectionId)
      const query = input.query?.trim()
      const a = await ask(c, {
        method: 'GET',
        path: '/search/jql',
        query: { jql: jira.buildJql({ project: proj.jiraProject, statusCategories: OPEN, ...(query ? { text: query } : {}) }), fields: FIELDS, maxResults: PER_PAGE, ...(at.t !== null ? { nextPageToken: at.t } : {}) }
      })
      const j = isObject(a.json) ? a.json : {}
      const items = (Array.isArray(j.issues) ? j.issues : [])
        .filter((i) => isObject(i) && typeof i.id === 'string')
        .map((i) => {
          const f = isObject(i.fields) ? i.fields : {}
          const key = typeof i.key === 'string' ? i.key : i.id
          const labels = strings(f.labels)
          const type = textAt(f.issuetype, 'name')
          return {
            id: `${c.id}:${i.id}`,
            key,
            title: typeof f.summary === 'string' ? f.summary : key,
            status: textAt(f.status, 'name') || 'open',
            url: browse(c, key),
            summary: [key, ...(type !== '' ? [type] : []), ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ')
          }
        })
      const token = typeof j.nextPageToken === 'string' && j.nextPageToken !== '' && j.isLast !== true && j.nextPageToken.length <= CURSOR_MAX ? j.nextPageToken : null
      const next = token !== null ? { w: at.w, t: token } : at.w + 1 < list.length ? { w: at.w + 1, t: null } : null
      return { items, ...(next ? { nextCursor: JSON.stringify(next) } : {}) }
    },

    /** @param {string} id */
    async getItem(id) {
      const { c, key, f } = await itemOf(id)
      const fields = {
        Project: textAt(f.project, 'name') || textAt(f.project, 'key'),
        Type: textAt(f.issuetype, 'name'),
        Status: textAt(f.status, 'name'),
        Labels: strings(f.labels).join(', '),
        Assignee: textAt(f.assignee, 'displayName'),
        Reporter: textAt(f.reporter, 'displayName')
      }
      return {
        id,
        key,
        title: typeof f.summary === 'string' ? f.summary : key,
        status: fields.Status || 'open',
        url: browse(c, key),
        body: jira.adfToText(f.description, BODY_MAX),
        fields: Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== ''))
      }
    },

    /** @param {string} id */
    async buildJobContext(id) {
      const { c, issueId, key, f } = await itemOf(id)
      const description = jira.adfToText(f.description, BODY_MAX)
      const a = await ask(c, { method: 'GET', path: `/issue/${issueId}/comment`, query: { orderBy: '-created', maxResults: COMMENTS } })
      const comments = isObject(a.json) && Array.isArray(a.json.comments) ? a.json.comments.filter(isObject).slice(0, COMMENTS) : []
      const labels = strings(f.labels).join(', ')
      const type = textAt(f.issuetype, 'name')
      const status = textAt(f.status, 'name')
      return {
        objective: typeof f.summary === 'string' ? f.summary : key,
        sourceLabel: `Jira ${key}`,
        sourceUrl: browse(c, key),
        evidence: [
          ...(description !== '' ? [{ label: 'Issue description', content: description }] : []),
          ...comments
            .map((x) => ({ label: `Comment by ${textAt(x.author, 'displayName') || 'someone'}, ${textAt(x, 'created')}`, content: jira.adfToText(x.body, COMMENT_MAX) }))
            .filter((e) => e.content !== '')
        ],
        metadata: { ...(labels !== '' ? { labels } : {}), ...(type !== '' ? { type } : {}), ...(status !== '' ? { status } : {}) }
      }
    }
  }
}
