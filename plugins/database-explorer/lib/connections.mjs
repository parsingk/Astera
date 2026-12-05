// @ts-check
// Connections (PE-05): one per profile, opened with the password the plugin's secret store keeps for it, reused while
// the profile is the same, opened again when it changed (its fingerprint), closed after IDLE_MS unused (never while a
// statement or a transaction holds it) and all of them when the plugin stops. A connection goes only to its profile's
// host and port. A failed open is not kept.
import { fingerprint, secretName } from './profile.mjs'
import { scrub } from './drivers/common.mjs'

export const IDLE_MS = 300_000
const SWEEP_MS = 60_000
const OPEN_TIMEOUT_MS = 10_000

/** @typedef {import('./profile.mjs').Profile} Profile */
/** @typedef {{ close(): Promise<void>, [k: string]: any }} Conn */
/** @typedef {{ open(profile: Profile, password: string | undefined, o: { timeoutMs: number }): Promise<Conn> }} Driver */
/** @typedef {{ fp: string, conn: Promise<Conn>, lastUsed: number, held: number }} Entry */

/**
 * @param {{ drivers: Record<string, Driver>, secrets: { get(name: string): Promise<string | undefined> }, now(): number, setInterval: typeof setInterval, clearInterval: typeof clearInterval, log?: { warn(m: string): void } }} deps
 */
export function createConnections(deps) {
  /** @type {Map<string, Entry>} */
  const entries = new Map()
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null

  /** @param {Entry} e */
  const closeEntry = (e) => {
    void e.conn.then((c) => c.close()).catch(() => {})
  }

  const sweep = () => {
    const t = deps.now()
    for (const [id, e] of entries)
      if (e.held === 0 && t - e.lastUsed > IDLE_MS) {
        entries.delete(id)
        closeEntry(e)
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
    if (known !== undefined && known.fp === fp) {
      known.lastUsed = deps.now()
      return known
    }
    if (known !== undefined) {
      entries.delete(profile.id)
      closeEntry(known)
    }
    const conn = (async () => {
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
        if (typeof v === 'function')
          wrapped[k] = async (/** @type {unknown[]} */ ...args) => {
            try {
              return await v.apply(opened, args)
            } catch (e) {
              throw clean(e)
            }
          }
      return wrapped
    })()
    /** @type {Entry} */
    const entry = { fp, conn, lastUsed: deps.now(), held: 0 }
    entries.set(profile.id, entry)
    conn.catch(() => {
      if (entries.get(profile.id) === entry) entries.delete(profile.id)
    })
    if (timer === null) timer = deps.setInterval(sweep, SWEEP_MS)
    return entry
  }

  return {
    /**
     * The profile's connection, for a quick call (a schema read, a connect test).
     * @param {Profile} profile
     */
    get(profile) {
      return entryOf(profile).conn
    },

    /**
     * The profile's connection, held until `release` (a statement, an open transaction): the idle sweep leaves it.
     * @param {Profile} profile
     * @returns {Promise<{ conn: Conn, release(): void }>}
     */
    async acquire(profile) {
      const entry = entryOf(profile)
      const conn = await entry.conn
      entry.held++
      let released = false
      return {
        conn,
        release() {
          if (released) return
          released = true
          entry.held--
          entry.lastUsed = deps.now()
        }
      }
    },

    /** @param {string} profileId */
    async drop(profileId) {
      const e = entries.get(profileId)
      if (e === undefined) return
      entries.delete(profileId)
      await e.conn.then((c) => c.close()).catch(() => {})
    },

    async dropAll() {
      const all = [...entries.values()]
      entries.clear()
      if (timer !== null) deps.clearInterval(timer)
      timer = null
      await Promise.all(all.map((e) => e.conn.then((c) => c.close()).catch(() => {})))
    }
  }
}
