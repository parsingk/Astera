// @ts-check
// Watched projects and proposals (batch D design §4). A watch belongs to the Astera project whose panel added it: a Jira
// connection, a project key and structured filters (labels, assignee, issue types, status categories, open ones when none
// are picked), and how often to look. Each watch is polled on its own timer while the Host runs: /search/jql with the JQL
// the plugin builds, updated since two minutes before the checkpoint (read in the account's own zone, as JQL reads dates),
// at most 10 pages, stopping when Jira hands back a page token it gave before. An issue this watch has not seen becomes a
// proposal once; the seen set (5,000 issue ids, oldest out) keeps an edited issue from coming back, and a project never
// lists the same issue twice. The first poll of a new watch proposes the newest 50; the checkpoint is always a time Jira
// gave, never this computer's clock. A proposal goes when the person hides it, the issue is done, leaves the filter or is
// gone, or a Job from it exists. A refused token pauses its connection until the token changes or the person asks for a
// poll; a rate limit waits as long as Jira asks, at most 10 minutes.
//
// A poll asks Jira first and then commits what it found in one step; every write to the watches, their state and the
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
export const PAGE_SIZE = 100
/** The checkpoint is read back this far, as JQL dates are to the minute. */
export const OVERLAP_MS = 120_000
/** How far before the checkpoint a poll reads when the account names no zone JQL dates could be written in: the widest
 *  gap between UTC and a zone (UTC-12 to UTC+14) is covered, and the seen set makes reading more harmless. */
export const UNKNOWN_ZONE_MS = 14 * 60 * 60 * 1000
/** At most this many watches in all, so the seen sets and the proposals stay well inside the plugin's 5 MiB store. */
export const WATCHES_MAX = 20
const TITLE_MAX = 300
const LABEL_MAX = 100
const LIST_MAX = 10
const OPEN = ['To Do', 'In Progress']
const ASSIGNEES = ['me', 'unassigned', 'anyone']
const FIELDS = 'summary,status,labels,updated,created,issuetype,assignee'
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

/** A Jira time (`2026-12-07T10:05:00.000+0900`) in milliseconds, NaN when it is none. @param {unknown} t */
export function jiraTime(t) {
  return typeof t === 'string' ? Date.parse(t.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : NaN
}

/** @typedef {'me' | 'unassigned' | 'anyone'} Assignee */
/** @typedef {{ id: string, projectRoot: string, projectKey: string, connectionId: string, jiraProject: string, labels: string[], assignee: Assignee, types: string[], statusCategories: string[], intervalMinutes: number }} Watch */
/** @typedef {{ kind: string, at: string, status?: number }} WatchError */
/** @typedef {{ checkpoint?: string, seen: string[], error?: WatchError, lastPollAt?: string }} WatchState */
/** @typedef {{ id: string, watchId: string, issueId: string, key: string, title: string, url: string, createdAt: string }} Proposal */
/** @typedef {{ get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<void>, delete?(key: string): Promise<void> }} Storage */
/** @typedef {{ status: number, headers: Record<string, string>, text: string, json?: unknown }} Answer */
/** @typedef {{ id: string, site: string, account?: { timeZone: string } }} Conn */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {unknown} x @returns {string[]} */
const strings = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === 'string') : [])

/** A failed answer, as the watch row tells it. */
class Refused extends Error {
  /** @param {{ kind: string, waitMs?: number }} c @param {number} status */
  constructor(c, status) {
    super(`Jira answered ${status}`)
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
 *   onCount: (total: number) => void,
 *   post: (message: unknown) => void,
 *   now: () => number,
 *   setTimeout: (fn: () => void, ms: number) => unknown,
 *   clearTimeout: (t: unknown) => void,
 *   newId: () => string,
 *   log: (line: string) => void
 * }} d
 */
export function createWatches(d) {
  const jira = loadUi()
  /** @type {Map<string, unknown>} */
  const timers = new Map()
  /** @type {Set<string>} */
  const inFlight = new Set()
  /** Connections whose token Jira refused: not asked again until the token changes or the person asks for a poll. */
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

  /** @param {unknown} x @returns {Watch | null} */
  function watchOf(x) {
    if (!isObject(x)) return null
    if (typeof x.id !== 'string' || typeof x.projectRoot !== 'string' || typeof x.projectKey !== 'string' || typeof x.connectionId !== 'string' || typeof x.jiraProject !== 'string')
      return null
    if (typeof x.intervalMinutes !== 'number') return null
    const assignee = /** @type {Assignee} */ (ASSIGNEES.includes(String(x.assignee)) ? x.assignee : 'anyone')
    return {
      id: x.id,
      projectRoot: x.projectRoot,
      projectKey: x.projectKey,
      connectionId: x.connectionId,
      jiraProject: x.jiraProject,
      labels: strings(x.labels),
      assignee,
      types: strings(x.types),
      statusCategories: strings(x.statusCategories),
      intervalMinutes: x.intervalMinutes
    }
  }

  /** @returns {Promise<Watch[]>} */
  async function readWatches() {
    const v = await d.storage.get(WATCHES_KEY)
    if (!Array.isArray(v)) return []
    /** @type {Watch[]} */
    const out = []
    for (const x of v) {
      const w = watchOf(x)
      if (w !== null) out.push(w)
    }
    return out
  }

  /** @param {string} id @returns {Promise<WatchState>} */
  async function readState(id) {
    const v = await d.storage.get(stateKey(id))
    if (!isObject(v)) return { seen: [] }
    return {
      seen: strings(v.seen),
      ...(typeof v.checkpoint === 'string' ? { checkpoint: v.checkpoint } : {}),
      ...(isObject(v.error) && typeof v.error.kind === 'string' && typeof v.error.at === 'string'
        ? { error: { kind: v.error.kind, at: v.error.at, ...(typeof v.error.status === 'number' ? { status: v.error.status } : {}) } }
        : {}),
      ...(typeof v.lastPollAt === 'string' ? { lastPollAt: v.lastPollAt } : {})
    }
  }

  /** @param {string} key @returns {Promise<Proposal[]>} */
  async function readProposals(key) {
    const v = await d.storage.get(proposalsKey(key))
    return Array.isArray(v) ? v.filter((x) => isObject(x) && typeof x.id === 'string' && typeof x.issueId === 'string' && typeof x.watchId === 'string') : []
  }

  /** The source items Jobs were made from, read at most every few seconds. */
  async function withJobs() {
    if (jobsCache && d.now() - jobsCache.at < JOBS_CACHE_MS) return jobsCache.items
    const items = await d.jobs.itemsWithJobs().catch(() => /** @type {Set<string>} */ (new Set()))
    jobsCache = { at: d.now(), items }
    return items
  }

  /** The count of proposals in all projects, without those a Job was made from; said only when it changes, and then an
   *  open panel reads its proposals again (a Job made in Astera's window takes one away). */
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
    d.onCount(total)
    if (before !== null) d.post({ t: 'proposals' })
  }

  /** @param {Conn} c @param {{ method: string, path: string, query?: Record<string, unknown> }} r */
  async function ask(c, r) {
    const a = await d.connections.request(c, r)
    const k = jira.classify(a.status, a.headers, d.now())
    if (k.kind !== 'ok') throw new Refused(k, a.status)
    return a
  }

  /** The JQL filters of a watch: open issues when it picked no status category. @param {Watch} w */
  const filtersOf = (w) => ({
    project: w.jiraProject,
    labels: w.labels,
    assignee: w.assignee,
    types: w.types,
    statusCategories: w.statusCategories.length > 0 ? w.statusCategories : OPEN
  })

  /** @param {Answer} a @returns {any[]} */
  const issuesOf = (a) => (isObject(a.json) && Array.isArray(a.json.issues) ? a.json.issues.filter((i) => isObject(i) && typeof i.id === 'string') : [])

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
        const base = filtersOf(w)
        /** @type {any[]} */
        const found = []
        if (st.checkpoint === undefined) {
          const a = await ask(conn, { method: 'GET', path: '/search/jql', query: { jql: jira.buildJql(base), fields: FIELDS, maxResults: FIRST_POLL_MAX } })
          found.push(...issuesOf(a))
        } else {
          const zone = conn.account?.timeZone
          const known = jira.knownZone(zone)
          const since = jira.jqlDate(Date.parse(st.checkpoint) - (known ? OVERLAP_MS : UNKNOWN_ZONE_MS), known ? String(zone) : 'UTC')
          const jql = jira.buildJql({ ...base, updatedSince: since })
          /** @type {Set<string>} */
          const tokens = new Set()
          /** @type {string | undefined} */
          let token
          for (let page = 0; page < PAGES_MAX; page++) {
            const a = await ask(conn, { method: 'GET', path: '/search/jql', query: { jql, fields: FIELDS, maxResults: PAGE_SIZE, ...(token !== undefined ? { nextPageToken: token } : {}) } })
            found.push(...issuesOf(a))
            const j = isObject(a.json) ? a.json : {}
            const next = j.nextPageToken
            // A token Jira gave before would start over (a reported bug of /search/jql): what came so far is kept
            if (typeof next !== 'string' || next === '' || j.isLast === true || tokens.has(next)) break
            tokens.add(next)
            token = next
          }
        }
        // What it found, against what it saw: the checkpoint is Jira's newest update time, never this computer's clock
        const seen = new Set(st.seen)
        const newSeen = [...st.seen]
        /** @type {Proposal[]} */
        const fresh = []
        let checkpointMs = st.checkpoint !== undefined ? Date.parse(st.checkpoint) : NaN
        for (const i of found) {
          const f = isObject(i.fields) ? i.fields : {}
          const updated = jiraTime(f.updated)
          if (Number.isFinite(updated) && !(updated <= checkpointMs)) checkpointMs = updated
          if (seen.has(i.id)) continue
          seen.add(i.id)
          newSeen.push(i.id)
          const key = typeof i.key === 'string' ? i.key : i.id
          const created = jiraTime(f.created)
          fresh.push({
            id: `${conn.id}:${i.id}`,
            watchId: id,
            issueId: i.id,
            key,
            title: typeof f.summary === 'string' ? f.summary.slice(0, TITLE_MAX) : key,
            url: `${conn.site}/browse/${encodeURIComponent(key)}`,
            createdAt: new Date(Number.isFinite(created) ? created : d.now()).toISOString()
          })
        }
        fresh.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || Number(b.issueId) - Number(a.issueId))
        // What the proposals already listed are now: done, out of the filter or gone go. A recheck that fails keeps them,
        // and the watch's row says so.
        const mine = (await readProposals(w.projectKey)).filter((p) => p.watchId === id)
        /** @type {{ asked: Set<string>, still: Set<string> } | null} */
        let rechecked = null
        let recheckFailed = false
        if (mine.length > 0) {
          /** @param {string[]} batch */
          const search = (batch) => ask(conn, { method: 'GET', path: '/search/jql', query: { jql: jira.buildJql({ ...base, ids: batch }), fields: 'status', maxResults: PAGE_SIZE } })
          try {
            /** @type {Set<string>} */
            const still = new Set()
            for (let at = 0; at < mine.length; at += PAGE_SIZE) {
              const batch = mine.slice(at, at + PAGE_SIZE).map((p) => p.issueId)
              /** @type {Answer | null} */
              let a
              try {
                a = await search(batch)
              } catch (e) {
                // Jira's id field refuses a whole search that names an issue deleted or out of the token's sight: each is
                // read on its own, and those still there are searched again
                if (!(e instanceof Refused && e.status === 400)) throw e
                /** @type {string[]} */
                const there = []
                for (const issueId of batch) {
                  try {
                    await ask(conn, { method: 'GET', path: `/issue/${issueId}`, query: { fields: 'status' } })
                    there.push(issueId)
                  } catch (gone) {
                    if (!(gone instanceof Refused && (gone.kind === 'not-found' || gone.kind === 'forbidden'))) throw gone
                  }
                }
                a = there.length > 0 ? await search(there) : null
              }
              if (a) for (const i of issuesOf(a)) still.add(i.id)
            }
            rechecked = { asked: new Set(mine.map((p) => p.issueId)), still }
          } catch (e) {
            recheckFailed = true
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
            list = list.filter((p) => p.watchId !== id || !r.asked.has(p.issueId) || r.still.has(p.issueId))
          }
          const have = new Set(list.map((p) => p.id))
          const hidden = new Set(strings(await d.storage.get(hiddenKey(watch.projectKey))))
          list = [...fresh.filter((p) => !have.has(p.id) && !hidden.has(p.id)), ...list].filter((p) => !made.has(p.id)).slice(0, PROPOSALS_MAX)
          if (JSON.stringify(list) !== JSON.stringify(before)) await d.storage.set(proposalsKey(watch.projectKey), list)
          /** @type {WatchState} */
          const next = {
            seen: newSeen.slice(-SEEN_MAX),
            lastPollAt: new Date(d.now()).toISOString(),
            ...(Number.isFinite(checkpointMs) ? { checkpoint: new Date(checkpointMs).toISOString() } : {}),
            ...(recheckFailed ? { error: { kind: 'recheck', at: new Date(d.now()).toISOString() } } : {})
          }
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
        d.log(`watch ${w.jiraProject}: ${e instanceof Error ? e.message : String(e)}`)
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

  /** The count again now and then, so a Job made from a proposal takes it off the bar before the next poll. */
  function scheduleStatus() {
    if (!running) return
    statusTimer = d.setTimeout(() => {
      void updateStatus()
        .catch(say)
        .finally(scheduleStatus)
    }, STATUS_EVERY_MS)
  }

  /** A list of short texts from the panel: each 1 to `max` characters with no line break, at most LIST_MAX. @param {unknown} x @param {number} max */
  function textList(x, max) {
    if (x === undefined) return []
    if (!Array.isArray(x) || x.length > LIST_MAX) return null
    const out = []
    for (const s of x) {
      const t = typeof s === 'string' ? s.trim() : ''
      if (t === '' || t.length > max || /[\r\n]/.test(t)) return null
      out.push(t)
    }
    return out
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

    /** The count now. */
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
     * @param {{ projectRoot: unknown, connectionId: unknown, jiraProject: unknown, labels?: unknown, assignee?: unknown, types?: unknown, statusCategories?: unknown, intervalMinutes?: unknown }} input
     * @returns {Promise<Watch | { problem: string }>}
     */
    async add(input) {
      if (typeof input.projectRoot !== 'string' || input.projectRoot === '') return { problem: 'pNoProject' }
      const owner = typeof input.connectionId === 'string' ? await d.connections.get(input.connectionId) : undefined
      if (!owner) return { problem: 'pNoConnection' }
      // A watch polls through a connection a check passed: its account's zone is what JQL dates are read in
      if (!owner.account) return { problem: 'pNotChecked' }
      const project = typeof input.jiraProject === 'string' ? input.jiraProject.trim() : ''
      if (!jira.goodProjectKey(project)) return { problem: 'pBadProject' }
      const labels = textList(input.labels, LABEL_MAX)
      if (labels === null || labels.some((l) => /\s/.test(l))) return { problem: 'pBadLabel' }
      const types = textList(input.types, LABEL_MAX)
      const categories = textList(input.statusCategories, 20)
      const assignee = input.assignee === undefined ? 'anyone' : input.assignee
      if (types === null || categories === null || !categories.every((c) => OPEN.includes(c)) || typeof assignee !== 'string' || !ASSIGNEES.includes(assignee))
        return { problem: 'pBadFilter' }
      const minutes = input.intervalMinutes === undefined ? 5 : input.intervalMinutes
      if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 60) return { problem: 'pBadInterval' }
      const root = input.projectRoot
      const connectionId = owner.id
      /** @param {{ jiraProject: string, labels: string[], assignee: string, types: string[], statusCategories: string[] }} x */
      const same = (x) => JSON.stringify([x.jiraProject, [...x.labels].map((l) => l.toLowerCase()).sort(), x.assignee, [...x.types].map((t) => t.toLowerCase()).sort(), [...x.statusCategories].sort()])
      const mine = same({ jiraProject: project, labels, assignee, types, statusCategories: categories })
      return serial(async () => {
        const list = await readWatches()
        const key = projectKeyOf(root)
        if (list.some((x) => x.projectKey === key && x.connectionId === connectionId && same(x) === mine)) return { problem: 'pExists' }
        if (list.length >= WATCHES_MAX) return { problem: 'pTooMany' }
        /** @type {Watch} */
        const w = {
          id: d.newId(),
          projectRoot: root,
          projectKey: key,
          connectionId,
          jiraProject: project,
          labels,
          assignee: /** @type {Assignee} */ (assignee),
          types,
          statusCategories: categories,
          intervalMinutes: minutes
        }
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
        const hidden = strings(await d.storage.get(hiddenKey(key)))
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

    /** The watches the job source lists issues of: each connection and Jira project once. */
    async watched() {
      const out = new Map()
      for (const w of await readWatches()) out.set(`${w.connectionId} ${w.jiraProject}`, { connectionId: w.connectionId, jiraProject: w.jiraProject })
      return [...out.values()]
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
