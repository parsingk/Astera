// @ts-check
// Label watches and proposals (batch C design §4). A watch belongs to the Astera project whose panel added it, as Database
// Explorer's profiles do: a GitLab project, the label the person picked and how often to look. Each watch is polled on its
// own timer while the Host runs: open issues carrying the label, updated since the checkpoint (one second of overlap), at
// most 10 pages. An issue whose iid this watch has not seen becomes a proposal once; the seen set (5,000 iids, oldest out)
// is what keeps an edited issue from coming back, and a project never lists the same issue twice. The first poll of a new
// watch proposes the newest 50; the checkpoint is always a time GitLab gave, never this computer's clock. A proposal goes
// when the person hides it, the issue closes or loses the label, or a Job from it exists. The status bar says how many
// proposals there are in all projects. A refused token pauses its connection until the token changes or the person asks
// for a poll; a rate limit waits as long as GitLab asks, at most 10 minutes.
//
// A poll asks GitLab first and then commits what it found in one step; every write to the watches, their state and the
// proposals goes through one queue, so two polls, a poll and a Hide, or a poll and a removal never undo each other.
import { loadUi } from './ui.mjs'

export const WATCHES_KEY = 'watch:list'
/** @param {string} id */
export const stateKey = (id) => `watch:state:${id}`
/** @param {string} key */
export const proposalsKey = (key) => `proposals:${key}`
/** The proposals the person hid in a project, by id: never proposed there again, by any watch. @param {string} key */
export const hiddenKey = (key) => `hidden:${key}`
export const SEEN_MAX = 5000
export const PROPOSALS_MAX = 200
export const FIRST_POLL_MAX = 50
export const PAGES_MAX = 10
/** At most this many watches in all, so the seen sets and the proposals stay well inside the plugin's 5 MiB store. */
export const WATCHES_MAX = 20
const TITLE_MAX = 300
const LABEL_MAX = 100
const PATH_MAX = 255
const STATUS_ITEM = 'proposals'
const JOBS_CACHE_MS = 5000
/** How often the count is read again: a Job made in Astera's window from a proposal tells this code nothing. */
const STATUS_EVERY_MS = 15_000

/** A folder as one key: one separator, no trailing one, a Windows drive's path in lower case (it ignores case). @param {string} root */
function normalRoot(root) {
  let s = String(root).replace(/\\/g, '/')
  if (s.length > 1) s = s.replace(/\/+$/, '')
  return /^[A-Za-z]:/.test(s) ? s.toLowerCase() : s
}

/** The key a project's data is kept under: FNV-1a (32 bits) of its folder, normalised. @param {string} root */
export function projectKeyOf(root) {
  const s = normalRoot(root)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** A GitLab project path: segments of at least one character, none `.` or `..`. @param {string} p */
export const goodProjectPath = (p) => p !== '' && p.length <= PATH_MAX && !/\s/.test(p) && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..')

/** @typedef {{ id: string, projectRoot: string, projectKey: string, connectionId: string, projectPath: string, label: string, intervalMinutes: number }} Watch */
/** @typedef {{ kind: string, at: string, status?: number }} WatchError */
/** @typedef {{ checkpoint?: string, seen: number[], projectId?: number, error?: WatchError, lastPollAt?: string }} WatchState */
/** @typedef {{ id: string, watchId: string, iid: number, title: string, webUrl: string, createdAt: string }} Proposal */
/** @typedef {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void>, delete?(key: string): Promise<void> }} Storage */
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
  /** When each connection's token last changed, on a counter polls also take at their start: a refusal from a poll begun
   *  under an older token pauses nothing. */
  let seq = 0
  /** @type {Map<string, number>} */
  const changedAt = new Map()
  let running = false
  /** @type {number | null} */
  let shownTotal = null
  /** @type {unknown} */
  let statusTimer = null
  /** @type {{ at: number, items: Set<string> } | null} */
  let jobsCache = null
  /** Every write goes through here, one at a time. */
  /** @type {Promise<unknown>} */
  let chain = Promise.resolve()
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const serial = (fn) => {
    const r = chain.then(fn)
    chain = r.catch(() => {})
    return r
  }
  const say = (/** @type {unknown} */ e) => d.log(`watches: ${e instanceof Error ? e.message : String(e)}`)
  /** @param {string} key */
  const drop = (key) => (d.storage.delete ? d.storage.delete(key) : d.storage.set(key, null))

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

  /** The source items Jobs were made from, read at most every few seconds. */
  async function withJobs() {
    if (jobsCache && d.now() - jobsCache.at < JOBS_CACHE_MS) return jobsCache.items
    const items = await d.jobs.itemsWithJobs().catch(() => /** @type {Set<string>} */ (new Set()))
    jobsCache = { at: d.now(), items }
    return items
  }

  /** The status bar's count of proposals in all projects, without those a Job was made from; said only when it changes. */
  async function updateStatus() {
    const keys = new Set((await readWatches()).map((w) => w.projectKey))
    const made = await withJobs()
    let total = 0
    for (const k of keys) total += (await readProposals(k)).filter((p) => !made.has(p.id)).length
    if (total === shownTotal || (shownTotal === null && total === 0)) {
      shownTotal = total
      return
    }
    const before = shownTotal
    shownTotal = total
    await d.statusBar.set(STATUS_ITEM, total > 0 ? `GitLab ${total}` : '').catch(say)
    // An open panel reads its proposals again: a Job made in Astera's window takes one away
    if (before !== null) d.post({ t: 'proposals' })
  }

  /** @param {Conn} c @param {{ method: string, path: string, query?: Record<string, unknown> }} r */
  async function ask(c, r) {
    const a = await d.connections.request(c, r)
    const k = api.classify(a.status, a.headers, d.now())
    if (k.kind !== 'ok') throw new Refused(k, a.status)
    return a
  }

  /** Writes a watch's error, keeping what it saw, when the watch is still there. @param {string} id @param {WatchError} error */
  const commitError = (id, error) =>
    serial(async () => {
      if (!(await readWatches()).some((x) => x.id === id)) return
      await d.storage.set(stateKey(id), { ...(await readState(id)), error })
    })

  /** @param {string} id */
  async function poll(id) {
    if (inFlight.has(id)) return
    inFlight.add(id)
    const began = ++seq
    /** @type {Watch | undefined} */
    let w
    try {
      w = (await readWatches()).find((x) => x.id === id)
      if (!w) return
      const conn = await d.connections.get(w.connectionId)
      if (!conn) {
        await commitError(id, { kind: 'no-connection', at: new Date(d.now()).toISOString() })
        return
      }
      if (paused.has(conn.id) || (waitUntil.get(conn.id) ?? 0) > d.now()) return
      try {
        const st = await readState(id)
        let pid = st.projectId
        if (pid === undefined) {
          const p = await ask(conn, { method: 'GET', path: `/projects/${api.projectId(w.projectPath)}` })
          const found = isObject(p.json) && typeof p.json.id === 'number' ? p.json.id : null
          if (found === null) throw new Refused({ kind: 'other' }, p.status)
          pid = found
        }
        const base = `/projects/${pid}/issues`
        /** @type {any[]} */
        const found = []
        if (st.checkpoint === undefined) {
          const a = await ask(conn, { method: 'GET', path: base, query: { state: 'opened', labels: w.label, order_by: 'updated_at', sort: 'desc', per_page: FIRST_POLL_MAX } })
          if (Array.isArray(a.json)) found.push(...a.json)
        } else {
          const after = new Date(Date.parse(st.checkpoint) - 1000).toISOString()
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
        // What it found, against what it saw: the checkpoint is GitLab's newest update time, never this computer's clock
        const seen = new Set(st.seen)
        const newSeen = [...st.seen]
        /** @type {Proposal[]} */
        const fresh = []
        let checkpoint = st.checkpoint
        for (const i of found) {
          if (!isObject(i) || typeof i.iid !== 'number') continue
          if (typeof i.updated_at === 'string' && (checkpoint === undefined || Date.parse(i.updated_at) > Date.parse(checkpoint))) checkpoint = i.updated_at
          if (seen.has(i.iid)) continue
          seen.add(i.iid)
          newSeen.push(i.iid)
          fresh.push({
            id: `${conn.id}:${pid}#${i.iid}`,
            watchId: id,
            iid: i.iid,
            title: typeof i.title === 'string' ? i.title.slice(0, TITLE_MAX) : `#${i.iid}`,
            webUrl: typeof i.web_url === 'string' ? i.web_url.slice(0, 2048) : '',
            createdAt: typeof i.created_at === 'string' ? i.created_at : new Date(d.now()).toISOString()
          })
        }
        fresh.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.iid - a.iid)
        // What the proposals already listed are now: closed or without the label go. A recheck that fails keeps them.
        const mine = (await readProposals(w.projectKey)).filter((p) => p.watchId === id)
        /** @type {{ asked: Set<number>, still: Set<number> } | null} */
        let rechecked = null
        if (mine.length > 0) {
          try {
            const still = new Set()
            for (let at = 0; at < mine.length; at += 100) {
              const a = await ask(conn, { method: 'GET', path: base, query: { iids: mine.slice(at, at + 100).map((p) => p.iid), state: 'all', per_page: 100 } })
              for (const i of Array.isArray(a.json) ? a.json : [])
                if (isObject(i) && i.state === 'opened' && Array.isArray(i.labels) && i.labels.includes(w.label)) still.add(i.iid)
            }
            rechecked = { asked: new Set(mine.map((p) => p.iid)), still }
          } catch (e) {
            say(e)
          }
        }
        const made = await withJobs()
        const watch = w
        await serial(async () => {
          if (!(await readWatches()).some((x) => x.id === id)) return
          const before = await readProposals(watch.projectKey)
          let list = before
          if (rechecked) {
            const r = rechecked
            list = list.filter((p) => p.watchId !== id || !r.asked.has(p.iid) || r.still.has(p.iid))
          }
          const have = new Set(list.map((p) => p.id))
          const kept = await d.storage.get(hiddenKey(watch.projectKey))
          const hidden = new Set(Array.isArray(kept) ? kept.filter((x) => typeof x === 'string') : [])
          list = [...fresh.filter((p) => !have.has(p.id) && !hidden.has(p.id)), ...list].filter((p) => !made.has(p.id)).slice(0, PROPOSALS_MAX)
          if (JSON.stringify(list) !== JSON.stringify(before)) await d.storage.set(proposalsKey(watch.projectKey), list)
          /** @type {WatchState} */
          const next = { seen: newSeen.slice(-SEEN_MAX), projectId: /** @type {number} */ (pid), lastPollAt: new Date(d.now()).toISOString(), ...(checkpoint !== undefined ? { checkpoint } : {}) }
          await d.storage.set(stateKey(id), next)
        })
      } catch (e) {
        const at = new Date(d.now()).toISOString()
        if (e instanceof Refused) {
          if (e.kind === 'auth' && (changedAt.get(conn.id) ?? 0) > began) return
          if (e.kind === 'auth') paused.add(conn.id)
          if (e.kind === 'rate' && e.waitMs !== undefined) waitUntil.set(conn.id, d.now() + e.waitMs)
          await commitError(id, { kind: e.kind, at, status: e.status })
        } else await commitError(id, { kind: 'network', at })
        d.log(`watch ${w.projectPath}: ${e instanceof Error ? e.message : String(e)}`)
      }
    } catch (e) {
      say(e)
    } finally {
      inFlight.delete(id)
      if (w) {
        await updateStatus().catch(say)
        d.post({ t: 'proposals', projectKey: w.projectKey })
      }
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
        void poll(w.id)
          .catch(say)
          .finally(() => {
            if (running && timers.has(w.id)) schedule(w, w.intervalMinutes * 60_000)
          })
      }, delay)
    )
  }

  /** The status count again now and then, so a Job made from a proposal takes it off the bar before the next poll. */
  function scheduleStatus() {
    if (!running) return
    statusTimer = d.setTimeout(() => {
      void updateStatus()
        .catch(say)
        .finally(scheduleStatus)
    }, STATUS_EVERY_MS)
  }

  return {
    poll,

    /** Polls each watch now and then at its interval, and says the count kept from before. */
    async start() {
      running = true
      for (const w of await readWatches()) schedule(w, 1000)
      scheduleStatus()
      await updateStatus()
    },

    stop() {
      running = false
      for (const t of timers.values()) d.clearTimeout(t)
      timers.clear()
      if (statusTimer !== null) d.clearTimeout(statusTimer)
      statusTimer = null
    },

    /** The status bar count now. */
    refreshStatus: () => updateStatus(),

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
      if (!goodProjectPath(path)) return { problem: 'bad-project' }
      const label = input.label === undefined ? 'astera' : typeof input.label === 'string' ? input.label.trim() : ''
      if (label === '' || label.length > LABEL_MAX || label.includes(',')) return { problem: 'bad-label' }
      const minutes = input.intervalMinutes === undefined ? 5 : input.intervalMinutes
      if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) return { problem: 'bad-interval' }
      const root = input.projectRoot
      const connectionId = input.connectionId
      return serial(async () => {
        const list = await readWatches()
        const key = projectKeyOf(root)
        if (list.some((x) => x.projectKey === key && x.connectionId === connectionId && x.projectPath.toLowerCase() === path.toLowerCase() && x.label.toLowerCase() === label.toLowerCase()))
          return { problem: 'exists' }
        if (list.length >= WATCHES_MAX) return { problem: 'too-many' }
        /** @type {Watch} */
        const w = { id: d.newId(), projectRoot: root, projectKey: key, connectionId, projectPath: path, label, intervalMinutes: minutes }
        await d.storage.set(WATCHES_KEY, [...list, w])
        schedule(w, 1000)
        return w
      })
    },

    /** A watch removed, with its state and its proposals. @param {string} id */
    async remove(id) {
      const key = await serial(async () => {
        const list = await readWatches()
        const w = list.find((x) => x.id === id)
        if (!w) return null
        const t = timers.get(id)
        if (t !== undefined) d.clearTimeout(t)
        timers.delete(id)
        await d.storage.set(WATCHES_KEY, list.filter((x) => x.id !== id))
        await drop(stateKey(id))
        await d.storage.set(proposalsKey(w.projectKey), (await readProposals(w.projectKey)).filter((p) => p.watchId !== id))
        return w.projectKey
      })
      if (key === null) return
      await updateStatus().catch(say)
      d.post({ t: 'proposals', projectKey: key })
    },

    /** Every watch of a connection removed (the connection went). @param {string} connectionId */
    async removeByConnection(connectionId) {
      for (const w of await readWatches()) if (w.connectionId === connectionId) await this.remove(w.id)
    },

    /** A proposal the person hid: it goes, and its issue stays seen. @param {string} key @param {string} proposalId */
    async hide(key, proposalId) {
      await serial(async () => {
        await d.storage.set(proposalsKey(key), (await readProposals(key)).filter((p) => p.id !== proposalId))
        // No watch of the project proposes it again, one added later included
        const kept = await d.storage.get(hiddenKey(key))
        const hidden = Array.isArray(kept) ? kept.filter((x) => typeof x === 'string') : []
        if (!hidden.includes(proposalId)) await d.storage.set(hiddenKey(key), [...hidden, proposalId].slice(-SEEN_MAX))
      })
      await updateStatus().catch(say)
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

    /** The proposals of a project, newest first, without those a Job was made from, and the other projects that have some. @param {string} key */
    async proposalsFor(key) {
      const watches = await readWatches()
      const made = await withJobs()
      const proposals = (await readProposals(key)).filter((p) => !made.has(p.id))
      /** @type {{ projectRoot: string, count: number }[]} */
      const elsewhere = []
      for (const k of new Set(watches.map((w) => w.projectKey))) {
        if (k === key) continue
        const n = (await readProposals(k)).filter((p) => !made.has(p.id)).length
        if (n > 0) elsewhere.push({ projectRoot: /** @type {Watch} */ (watches.find((w) => w.projectKey === k)).projectRoot, count: n })
      }
      return { proposals, elsewhere }
    },

    /** The token of a connection changed, or a check found it good again: its watches are asked again. @param {string} connectionId */
    onTokenChanged(connectionId) {
      changedAt.set(connectionId, ++seq)
      paused.delete(connectionId)
      waitUntil.delete(connectionId)
      void readWatches()
        .then((list) => {
          for (const w of list) if (w.connectionId === connectionId) schedule(w, 0)
        })
        .catch(say)
    }
  }
}
