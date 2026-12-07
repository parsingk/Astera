// @ts-check
// Label watches and proposals (batch C design §4). A watch belongs to the Astera project whose panel added it, as Database
// Explorer's profiles do: a GitLab project, the label the person picked and how often to look. Each watch is polled on its
// own timer while the Host runs: open issues carrying the label, updated since the checkpoint (one second of overlap), at
// most 10 pages. An issue whose iid this watch has not seen becomes a proposal once; the seen set (5,000 iids, oldest out)
// is what keeps an edited issue from coming back. The first poll of a new watch proposes the newest 50. A proposal goes
// when the person hides it, the issue closes or loses the label, or a Job from it exists. The status bar says how many
// proposals there are in all projects. A refused token pauses its connection until the token changes or the person asks
// for a poll; a rate limit waits as long as GitLab asks, at most 10 minutes.
import { loadUi } from './ui.mjs'

export const WATCHES_KEY = 'watch:list'
/** @param {string} id */
export const stateKey = (id) => `watch:state:${id}`
/** @param {string} key */
export const proposalsKey = (key) => `proposals:${key}`
export const SEEN_MAX = 5000
export const PROPOSALS_MAX = 200
export const FIRST_POLL_MAX = 50
export const PAGES_MAX = 10
export const WATCHES_MAX = 50
const TITLE_MAX = 300
const LABEL_MAX = 100
const PATH_MAX = 255
const STATUS_ITEM = 'proposals'

/** The key a project's data is kept under: FNV-1a (32 bits) of its folder, as the other official plugins key theirs. @param {string} root */
export function projectKeyOf(root) {
  let h = 0x811c9dc5
  for (let i = 0; i < root.length; i++) {
    h ^= root.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** @typedef {{ id: string, projectRoot: string, projectKey: string, connectionId: string, projectPath: string, label: string, intervalMinutes: number }} Watch */
/** @typedef {{ kind: string, at: string, status?: number }} WatchError */
/** @typedef {{ checkpoint?: string, seen: number[], projectId?: number, error?: WatchError, lastPollAt?: string }} WatchState */
/** @typedef {{ id: string, watchId: string, iid: number, title: string, webUrl: string, createdAt: string }} Proposal */
/** @typedef {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void> }} Storage */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown }} Answer */
/** @typedef {{ id: string, origin: string, basePath: string }} Conn */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)

/** A failed answer, as the watch row tells it. */
class Refused extends Error {
  /** @param {{ kind: string, waitMs?: number }} c @param {number} status */
  constructor(c, status) {
    super(`GitLab answered ${status}`)
    this.kind = c.kind
    this.waitMs = c.waitMs
    this.status = status
  }
}

/**
 * @param {{
 *   storage: Storage,
 *   connections: { get(id: string): Promise<Conn | undefined>, request(c: Conn, r: { method: string, path: string, query?: Record<string, unknown> }): Promise<Answer> },
 *   jobs: { itemsWithJobs(): Promise<Set<string>> },
 *   statusBar: { set(id: string, text: string): Promise<void> },
 *   post: (message: unknown) => void,
 *   now: () => number,
 *   setTimeout: (fn: () => void, ms: number) => unknown,
 *   clearTimeout: (t: unknown) => void,
 *   newId: () => string,
 *   log: (line: string) => void
 * }} d
 */
export function createWatches(d) {
  const { api } = loadUi()
  /** @type {Map<string, unknown>} */
  const timers = new Map()
  /** @type {Set<string>} */
  const inFlight = new Set()
  /** Connections whose token GitLab refused: not asked again until the token changes or the person asks for a poll. */
  /** @type {Set<string>} */
  const paused = new Set()
  /** When a rate-limited connection may be asked again. */
  /** @type {Map<string, number>} */
  const waitUntil = new Map()
  let running = false
  /** @type {number | null} */
  let shownTotal = null

  /** @returns {Promise<Watch[]>} */
  async function readWatches() {
    const v = await d.storage.get(WATCHES_KEY)
    if (!Array.isArray(v)) return []
    return v.filter(
      (x) =>
        isObject(x) &&
        typeof x.id === 'string' &&
        typeof x.projectRoot === 'string' &&
        typeof x.projectKey === 'string' &&
        typeof x.connectionId === 'string' &&
        typeof x.projectPath === 'string' &&
        typeof x.label === 'string' &&
        typeof x.intervalMinutes === 'number'
    )
  }

  /** @param {string} id @returns {Promise<WatchState>} */
  async function readState(id) {
    const v = await d.storage.get(stateKey(id))
    if (!isObject(v)) return { seen: [] }
    return {
      seen: Array.isArray(v.seen) ? v.seen.filter((x) => typeof x === 'number') : [],
      ...(typeof v.checkpoint === 'string' ? { checkpoint: v.checkpoint } : {}),
      ...(typeof v.projectId === 'number' ? { projectId: v.projectId } : {}),
      ...(isObject(v.error) && typeof v.error.kind === 'string' && typeof v.error.at === 'string'
        ? { error: { kind: v.error.kind, at: v.error.at, ...(typeof v.error.status === 'number' ? { status: v.error.status } : {}) } }
        : {}),
      ...(typeof v.lastPollAt === 'string' ? { lastPollAt: v.lastPollAt } : {})
    }
  }

  /** @param {string} key @returns {Promise<Proposal[]>} */
  async function readProposals(key) {
    const v = await d.storage.get(proposalsKey(key))
    return Array.isArray(v) ? v.filter((x) => isObject(x) && typeof x.id === 'string' && typeof x.iid === 'number' && typeof x.watchId === 'string') : []
  }

  /** The status bar's count of proposals in all projects, said only when it changes. */
  async function updateStatus() {
    const keys = new Set((await readWatches()).map((w) => w.projectKey))
    let total = 0
    for (const k of keys) total += (await readProposals(k)).length
    if (total === shownTotal || (shownTotal === null && total === 0)) {
      shownTotal = total
      return
    }
    shownTotal = total
    await d.statusBar.set(STATUS_ITEM, total > 0 ? `GitLab ${total}` : '').catch((e) => d.log(`status bar: ${e instanceof Error ? e.message : String(e)}`))
  }

  /** @param {Conn} c @param {{ method: string, path: string, query?: Record<string, unknown> }} r */
  async function ask(c, r) {
    const a = await d.connections.request(c, r)
    const k = api.classify(a.status, a.headers, d.now())
    if (k.kind !== 'ok') throw new Refused(k, a.status)
    return a
  }

  /** @param {string} id */
  async function poll(id) {
    if (inFlight.has(id)) return
    const w = (await readWatches()).find((x) => x.id === id)
    if (!w) return
    inFlight.add(id)
    const st = await readState(id)
    try {
      const conn = await d.connections.get(w.connectionId)
      if (!conn) {
        st.error = { kind: 'no-connection', at: new Date(d.now()).toISOString() }
        return
      }
      if (paused.has(conn.id)) return
      if ((waitUntil.get(conn.id) ?? 0) > d.now()) return
      if (st.projectId === undefined) {
        const p = await ask(conn, { method: 'GET', path: `/projects/${api.projectId(w.projectPath)}` })
        const pid = isObject(p.json) && typeof p.json.id === 'number' ? p.json.id : null
        if (pid === null) throw new Refused({ kind: 'other' }, p.status)
        st.projectId = pid
      }
      const base = `/projects/${st.projectId}/issues`
      const first = st.checkpoint === undefined
      /** @type {any[]} */
      const found = []
      if (first) {
        const a = await ask(conn, { method: 'GET', path: base, query: { state: 'opened', labels: w.label, order_by: 'updated_at', sort: 'desc', per_page: FIRST_POLL_MAX } })
        if (Array.isArray(a.json)) found.push(...a.json)
      } else {
        const after = new Date(Date.parse(/** @type {string} */ (st.checkpoint)) - 1000).toISOString()
        for (let page = 1; page <= PAGES_MAX; page++) {
          const a = await ask(conn, {
            method: 'GET',
            path: base,
            query: { state: 'opened', labels: w.label, updated_after: after, order_by: 'updated_at', sort: 'asc', per_page: 100, page }
          })
          if (Array.isArray(a.json)) found.push(...a.json)
          if (api.nextPage(a.headers, conn, 'https://x/') === null) break
        }
      }
      const seen = new Set(st.seen)
      /** @type {Proposal[]} */
      const fresh = []
      let checkpoint = st.checkpoint ?? new Date(d.now()).toISOString()
      for (const i of found) {
        if (!isObject(i) || typeof i.iid !== 'number') continue
        if (typeof i.updated_at === 'string' && Date.parse(i.updated_at) > Date.parse(checkpoint)) checkpoint = i.updated_at
        if (seen.has(i.iid)) continue
        seen.add(i.iid)
        st.seen.push(i.iid)
        fresh.push({
          id: `${conn.id}:${st.projectId}#${i.iid}`,
          watchId: w.id,
          iid: i.iid,
          title: typeof i.title === 'string' ? i.title.slice(0, TITLE_MAX) : `#${i.iid}`,
          webUrl: typeof i.web_url === 'string' ? i.web_url : '',
          createdAt: typeof i.created_at === 'string' ? i.created_at : new Date(d.now()).toISOString()
        })
      }
      if (st.seen.length > SEEN_MAX) st.seen = st.seen.slice(-SEEN_MAX)
      st.checkpoint = checkpoint
      // What the proposals already listed are now: closed or without the label go
      let list = await readProposals(w.projectKey)
      const mine = list.filter((p) => p.watchId === w.id)
      if (mine.length > 0) {
        const still = new Set()
        for (let at = 0; at < mine.length; at += 100) {
          const a = await ask(conn, { method: 'GET', path: base, query: { iids: mine.slice(at, at + 100).map((p) => p.iid), state: 'all', per_page: 100 } })
          for (const i of Array.isArray(a.json) ? a.json : [])
            if (isObject(i) && i.state === 'opened' && Array.isArray(i.labels) && i.labels.includes(w.label)) still.add(i.iid)
        }
        list = list.filter((p) => p.watchId !== w.id || still.has(p.iid))
      }
      // Newest first; one a Job was made from goes
      const made = await d.jobs.itemsWithJobs().catch(() => new Set())
      fresh.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.iid - a.iid)
      list = [...fresh, ...list].filter((p) => !made.has(p.id)).slice(0, PROPOSALS_MAX)
      await d.storage.set(proposalsKey(w.projectKey), list)
      delete st.error
      st.lastPollAt = new Date(d.now()).toISOString()
    } catch (e) {
      const at = new Date(d.now()).toISOString()
      if (e instanceof Refused) {
        st.error = { kind: e.kind, at, status: e.status }
        const conn = await d.connections.get(w.connectionId)
        if (conn && e.kind === 'auth') paused.add(conn.id)
        if (conn && e.kind === 'rate' && e.waitMs !== undefined) waitUntil.set(conn.id, d.now() + e.waitMs)
      } else st.error = { kind: 'network', at }
      d.log(`watch ${w.projectPath}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      inFlight.delete(id)
      await d.storage.set(stateKey(id), st)
      await updateStatus()
      d.post({ t: 'proposals', projectKey: w.projectKey })
    }
  }

  /** @param {Watch} w @param {number} delay */
  function schedule(w, delay) {
    if (!running) return
    const old = timers.get(w.id)
    if (old !== undefined) d.clearTimeout(old)
    timers.set(
      w.id,
      d.setTimeout(() => {
        void poll(w.id).finally(() => {
          if (running && timers.has(w.id)) schedule(w, w.intervalMinutes * 60_000)
        })
      }, delay)
    )
  }

  return {
    poll,

    /** Polls each watch now and then at its interval, and says the count kept from before. */
    async start() {
      running = true
      for (const w of await readWatches()) schedule(w, 1000)
      await updateStatus()
    },

    stop() {
      running = false
      for (const t of timers.values()) d.clearTimeout(t)
      timers.clear()
    },

    /** Each watch with its last poll, its error and whether its connection is paused. */
    async list() {
      const out = []
      for (const w of await readWatches()) {
        const st = await readState(w.id)
        out.push({ ...w, ...(st.lastPollAt ? { lastPollAt: st.lastPollAt } : {}), ...(st.error ? { error: st.error } : {}), paused: paused.has(w.connectionId) })
      }
      return out
    },

    /**
     * A watch the person added in a project's panel.
     * @param {{ projectRoot: unknown, connectionId: unknown, projectPath: unknown, label?: unknown, intervalMinutes?: unknown }} input
     * @returns {Promise<Watch | { problem: string }>}
     */
    async add(input) {
      if (typeof input.projectRoot !== 'string' || input.projectRoot === '') return { problem: 'no-project' }
      if (typeof input.connectionId !== 'string' || !(await d.connections.get(input.connectionId))) return { problem: 'no-connection' }
      const path = typeof input.projectPath === 'string' ? input.projectPath.trim() : ''
      if (path === '' || path.length > PATH_MAX || path.startsWith('/') || path.endsWith('/') || /\s/.test(path)) return { problem: 'bad-project' }
      const label = input.label === undefined ? 'astera' : typeof input.label === 'string' ? input.label.trim() : ''
      if (label === '' || label.length > LABEL_MAX || label.includes(',')) return { problem: 'bad-label' }
      const minutes = input.intervalMinutes === undefined ? 5 : input.intervalMinutes
      if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) return { problem: 'bad-interval' }
      const list = await readWatches()
      if (list.length >= WATCHES_MAX) return { problem: 'too-many' }
      /** @type {Watch} */
      const w = { id: d.newId(), projectRoot: input.projectRoot, projectKey: projectKeyOf(input.projectRoot), connectionId: input.connectionId, projectPath: path, label, intervalMinutes: minutes }
      await d.storage.set(WATCHES_KEY, [...list, w])
      schedule(w, 1000)
      return w
    },

    /** A watch removed, with its state and its proposals. @param {string} id */
    async remove(id) {
      const list = await readWatches()
      const w = list.find((x) => x.id === id)
      if (!w) return
      const t = timers.get(id)
      if (t !== undefined) d.clearTimeout(t)
      timers.delete(id)
      await d.storage.set(WATCHES_KEY, list.filter((x) => x.id !== id))
      await d.storage.set(stateKey(id), null)
      await d.storage.set(proposalsKey(w.projectKey), (await readProposals(w.projectKey)).filter((p) => p.watchId !== id))
      await updateStatus()
      d.post({ t: 'proposals', projectKey: w.projectKey })
    },

    /** A proposal the person hid: it goes, and its issue stays seen. @param {string} key @param {string} proposalId */
    async hide(key, proposalId) {
      await d.storage.set(proposalsKey(key), (await readProposals(key)).filter((p) => p.id !== proposalId))
      await updateStatus()
      d.post({ t: 'proposals', projectKey: key })
    },

    /** A poll the person asked for: a paused connection is asked again. @param {string} id */
    async pollNow(id) {
      const w = (await readWatches()).find((x) => x.id === id)
      if (!w) return
      paused.delete(w.connectionId)
      waitUntil.delete(w.connectionId)
      await poll(id)
    },

    /** The proposals of a project, newest first, and the other projects that have some. @param {string} key */
    async proposalsFor(key) {
      const watches = await readWatches()
      const proposals = await readProposals(key)
      /** @type {{ projectRoot: string, count: number }[]} */
      const elsewhere = []
      for (const k of new Set(watches.map((w) => w.projectKey))) {
        if (k === key) continue
        const n = (await readProposals(k)).length
        if (n > 0) elsewhere.push({ projectRoot: /** @type {Watch} */ (watches.find((w) => w.projectKey === k)).projectRoot, count: n })
      }
      return { proposals, elsewhere }
    },

    /** The token of a connection changed: its watches are asked again. @param {string} connectionId */
    onTokenChanged(connectionId) {
      paused.delete(connectionId)
      waitUntil.delete(connectionId)
      void readWatches().then((list) => {
        for (const w of list) if (w.connectionId === connectionId) schedule(w, 0)
      })
    }
  }
}
