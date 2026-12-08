// A fake Jira for the watch tests: /search/jql over a list of issues, reading the JQL the plugin built (project, labels,
// status categories, id in, updated >= in UTC) and paging by nextPageToken.
import { createWatches } from '../lib/watches.mjs'

export type Issue = { id: string; key: string; summary: string; category: 'new' | 'indeterminate' | 'done'; labels: string[]; updated: string; created: string }
export type Req = { method: string; path: string; query?: Record<string, unknown> }

export const T0 = Date.parse('2026-12-07T10:00:00Z')
/** Jira's own time format, with a +0000 zone. */
export const jt = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString().replace('Z', '+0000')
export const issue = (n: number, minutes: number, over: Partial<Issue> = {}): Issue => ({
  id: String(10000 + n),
  key: `ENG-${n}`,
  summary: `Issue ${n}`,
  category: 'new',
  labels: ['astera'],
  updated: jt(minutes),
  created: jt(minutes),
  ...over
})

/** Jira's fixed status category ids, as the plugin writes them. */
const CATEGORY: Record<string, Issue['category']> = { '2': 'new', '4': 'indeterminate', '3': 'done' }

/** The issues a JQL the plugin built selects. */
function select(all: Issue[], jql: string): Issue[] {
  let list = all
  const labels = /labels in \(([^)]*)\)/.exec(jql)
  if (labels) {
    const want = [...labels[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1])
    list = list.filter((i) => i.labels.some((l) => want.includes(l)))
  }
  const cats = /statusCategory in \(([^)]*)\)/.exec(jql)
  if (cats) {
    const want = cats[1].split(',').map((s) => CATEGORY[s.trim()])
    list = list.filter((i) => want.includes(i.category))
  }
  const ids = /id in \(([^)]*)\)/.exec(jql)
  if (ids) {
    const want = ids[1].split(',').map((s) => s.trim())
    list = list.filter((i) => want.includes(i.id))
  }
  const since = /updated >= "([^"]*)"/.exec(jql)
  if (since) {
    const at = Date.parse(`${since[1].replace(' ', 'T')}:00Z`)
    list = list.filter((i) => Date.parse(i.updated.replace('+0000', 'Z')) >= at)
  }
  return [...list].sort((a, b) => Date.parse(b.updated.replace('+0000', 'Z')) - Date.parse(a.updated.replace('+0000', 'Z')))
}

export function rig(o: { issues?: Issue[]; conns?: string[]; repeatToken?: boolean; strictIds?: boolean } = {}) {
  const store = new Map<string, unknown>()
  let issues: Issue[] = o.issues ?? []
  const asked: Req[] = []
  const counts: number[] = []
  const posts: unknown[] = []
  const withJobs = new Set<string>()
  let clock = T0
  const fail = new Map<string, { status: number; headers?: Record<string, string> }>()
  let hold: Promise<void> | null = null
  const conns = new Map(
    (o.conns ?? ['c1']).map((id) => [id, { id, label: id, site: 'https://acme.atlassian.net', email: 'k@a.io', scoped: false, tokenSecret: 's', mayWrite: false, agents: { on: false }, account: { accountId: 'acc-1', displayName: 'Kim', timeZone: 'UTC' } }])
  )
  const answer = (r: Req) => {
    const jql = String(r.query?.jql ?? '')
    const f = fail.get(/id in \(/.test(jql) ? 'recheck' : 'search')
    if (f) return { status: f.status, headers: f.headers ?? {}, text: '' }
    // One issue read by its id: there or not
    const one = /^\/issue\/(\d+)$/.exec(r.path)
    if (one) {
      const i = issues.find((x) => x.id === one[1])
      return i ? { status: 200, headers: {}, text: '', json: { id: i.id, key: i.key, fields: { status: { name: i.category } } } } : { status: 404, headers: {}, text: '' }
    }
    if (r.path !== '/search/jql') return { status: 404, headers: {}, text: '' }
    // As Jira's issue key field does, a listed id that is not there (deleted, or not visible) fails the whole search
    const listed = /id in \(([^)]*)\)/.exec(jql)
    if (o.strictIds && listed && listed[1].split(',').some((x) => !issues.some((i) => i.id === x.trim())))
      return { status: 400, headers: {}, text: '', json: { errorMessages: ['An issue with key does not exist for field id.'] } }
    const list = select(issues, jql)
    const max = Number(r.query?.maxResults ?? 50)
    const at = Number(r.query?.nextPageToken ?? 0)
    const page = list.slice(at, at + max)
    const more = list.length > at + max
    const json = {
      issues: page.map((i) => ({ id: i.id, key: i.key, fields: { summary: i.summary, labels: i.labels, updated: i.updated, created: i.created, status: { name: i.category, statusCategory: { key: i.category } }, issuetype: { name: 'Task' } } })),
      ...(o.repeatToken ? { nextPageToken: 'same' } : more ? { nextPageToken: String(at + max) } : {}),
      isLast: o.repeatToken ? false : !more
    }
    return { status: 200, headers: {}, text: '', json }
  }
  const w = createWatches({
    storage: { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => void store.set(k, v), delete: async (k: string) => void store.delete(k) },
    connections: {
      get: async (id: string) => conns.get(id),
      request: async (_c: unknown, r: Req) => {
        asked.push(r)
        if (hold) await hold
        return answer(r)
      }
    },
    jobs: { itemsWithJobs: async () => withJobs },
    onCount: (n: number) => void counts.push(n),
    post: (m: unknown) => void posts.push(m),
    now: () => clock,
    setTimeout: () => 0,
    clearTimeout: () => {},
    newId: (() => {
      let n = 0
      return () => `w${++n}`
    })(),
    log: () => {}
  })
  return {
    w,
    store,
    asked,
    counts,
    posts,
    withJobs,
    fail,
    conns,
    setIssues: (x: Issue[]) => void (issues = x),
    advance: (ms: number) => void (clock += ms),
    /** Holds every request until the returned function is called. */
    holdRequests: () => {
      let release = () => {}
      hold = new Promise<void>((r) => (release = r))
      return () => {
        hold = null
        release()
      }
    }
  }
}

export const ROOT_A = 'F:\\work\\web-app'
export const ROOT_B = 'F:\\work\\api'
export const watchOf = (over: Record<string, unknown> = {}) => ({ projectRoot: ROOT_A, connectionId: 'c1', jiraProject: 'ENG', labels: ['astera'], ...over })
