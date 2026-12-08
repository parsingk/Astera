// @ts-check
// Connections (PE-05). Each statement, schema read, Redis read and transaction holds a connection of its own until it
// releases it: two never share one, so a read during an open transaction never runs inside it, and two reads never
// interleave their read-only transactions. A profile has at most PER_PROFILE; one more holder waits for a release. A
// released connection is reused while the profile is the same (its fingerprint) and its driver says it is alive; a
// write's is discarded (closed), so nothing it changed in its session reaches a later statement, and so is one whose
// statement failed or was cancelled (the server may have dropped it, or a cancel on its way may land on the next one). Opened with the password the plugin's secret store keeps
// for the profile, to the profile's host and port only; closed after IDLE_MS unused (never while held), when the
// profile changed (once free), and all of them when the plugin stops. A failed open is not kept.
import { fingerprint, secretName } from './profile.mjs'
import { scrub } from './drivers/common.mjs'

export const IDLE_MS = 300_000
/** The most connections a profile has open at once. */
export const PER_PROFILE = 4
const SWEEP_MS = 60_000
const OPEN_TIMEOUT_MS = 10_000

/** @typedef {import('./profile.mjs').Profile} Profile */
/** @typedef {{ close(): Promise<void>, [k: string]: any }} Conn */
/** @typedef {{ open(profile: Profile, password: string | undefined, o: { timeoutMs: number }): Promise<Conn> }} Driver */
/** @typedef {{ conn: Conn, release(): void, discard(): void }} Held */
/**
 * @typedef {object} Entry
 * @property {string} fp the profile's fingerprint
 * @property {Array<{ conn: Conn, lastUsed: number }>} idle released connections, ready for the next holder
 * @property {number} live connections open or opening, held or idle
 * @property {Array<() => void>} waiting holders past PER_PROFILE, woken one at a time
 * @property {boolean} retired the profile changed or was dropped: its connections close once free
 */

/**
 * @param {{ drivers: Record<string, Driver>, secrets: { get(name: string): Promise<string | undefined> }, now(): number, setInterval: typeof setInterval, clearInterval: typeof clearInterval }} deps
 */
export function createConnections(deps) {
  /** @type {Map<string, Entry>} */
  const entries = new Map()
  /** Every connection held now, so stopping closes them too. @type {Set<Conn>} */
  const inUse = new Set()
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null

  /** @param {Conn} conn */
  const close = (conn) => {
    void Promise.resolve()
      .then(() => conn.close())
      .catch(() => {})
  }

  /** @param {Entry} e */
  const wakeOne = (e) => e.waiting.shift()?.()

  /** @param {Entry} e */
  const retire = (e) => {
    e.retired = true
    for (const x of e.idle.splice(0)) {
      e.live--
      close(x.conn)
    }
    for (const w of e.waiting.splice(0)) w()
  }

  const sweep = () => {
    const t = deps.now()
    for (const [id, e] of entries) {
      e.idle = e.idle.filter((x) => {
        if (t - x.lastUsed <= IDLE_MS) return true
        e.live--
        close(x.conn)
        return false
      })
      if (e.live === 0 && e.waiting.length === 0) entries.delete(id)
    }
    if (entries.size === 0 && timer !== null) {
      deps.clearInterval(timer)
      timer = null
    }
  }

  /** @param {Profile} profile @returns {Entry} */
  const entryOf = (profile) => {
    const fp = fingerprint(profile)
    const known = entries.get(profile.id)
    if (known !== undefined && known.fp === fp) return known
    if (known !== undefined) retire(known)
    /** @type {Entry} */
    const entry = { fp, idle: [], live: 0, waiting: [], retired: false }
    entries.set(profile.id, entry)
    if (timer === null) timer = deps.setInterval(sweep, SWEEP_MS)
    return entry
  }

  /** @param {Profile} profile @returns {Promise<Conn>} */
  const openConn = async (profile) => {
    const password = await deps.secrets.get(secretName(profile.id))
    /** @param {unknown} e */
    const clean = (e) => new Error(scrub(e instanceof Error ? e.message : String(e), password))
    /** @type {Conn} */
    let opened
    try {
      opened = await deps.drivers[profile.kind].open(profile, password, { timeoutMs: OPEN_TIMEOUT_MS })
    } catch (e) {
      throw clean(e)
    }
    // Every call's error without the password too, whatever the driver let through
    /** @type {Conn} */
    const wrapped = { ...opened }
    for (const [k, v] of Object.entries(opened))
      if (k === 'alive' && typeof v === 'function') wrapped[k] = v.bind(opened)
      else if (typeof v === 'function')
        wrapped[k] = async (/** @type {unknown[]} */ ...args) => {
          try {
            return await v.apply(opened, args)
          } catch (e) {
            throw clean(e)
          }
        }
    return wrapped
  }

  /**
   * A profile's connection for one holder alone, until it releases (back for reuse) or discards (closed) it.
   * @param {Profile} profile
   * @returns {Promise<Held>}
   */
  async function acquire(profile) {
    for (;;) {
      const entry = entryOf(profile)
      /** @type {Conn} */
      let conn
      const ready = entry.idle.pop()
      // One its driver knows the server dropped (a restart, a sleep, an idle timeout) is closed, never handed out
      if (ready !== undefined && typeof ready.conn.alive === 'function' && !ready.conn.alive()) {
        entry.live--
        close(ready.conn)
        continue
      }
      if (ready !== undefined) conn = ready.conn
      else if (entry.live < PER_PROFILE) {
        entry.live++
        try {
          conn = await openConn(profile)
        } catch (e) {
          entry.live--
          wakeOne(entry)
          if (entry.live === 0 && entry.waiting.length === 0 && entries.get(profile.id) === entry) entries.delete(profile.id)
          throw e
        }
      } else {
        await new Promise((resolve) => entry.waiting.push(() => resolve(undefined)))
        continue
      }
      inUse.add(conn)
      let done = false
      /** @param {boolean} keep */
      const end = (keep) => {
        if (done) return
        done = true
        inUse.delete(conn)
        if (keep && !entry.retired) entry.idle.push({ conn, lastUsed: deps.now() })
        else {
          entry.live--
          close(conn)
        }
        wakeOne(entry)
      }
      return { conn, release: () => end(true), discard: () => end(false) }
    }
  }

  return {
    acquire,

    /**
     * A profile's connection for a quick look at what it is (its server, its TLS): held and released at once.
     * @param {Profile} profile
     */
    async get(profile) {
      const h = await acquire(profile)
      h.release()
      return h.conn
    },

    /**
     * Closes the profile's free connections now and the held ones when they are released.
     * @param {string} profileId
     */
    async drop(profileId) {
      const e = entries.get(profileId)
      if (e === undefined) return
      entries.delete(profileId)
      retire(e)
    },

    /** Closes every connection, the held ones too: the plugin is stopping. */
    async dropAll() {
      for (const e of entries.values()) retire(e)
      entries.clear()
      for (const conn of inUse) close(conn)
      inUse.clear()
      if (timer !== null) deps.clearInterval(timer)
      timer = null
    }
  }
}
