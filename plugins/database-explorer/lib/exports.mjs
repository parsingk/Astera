// @ts-check
// Exporting a structure (schema export and import design, "Export"). The statements are built in the Host code
// (exportMysql.mjs, exportPostgres.mjs) as a job its view holds, on a connection of its own discarded after (it ran USE,
// or a read-only transaction with an empty search_path), within EXPORT_MAX_MS. The file is kept for its view, one per
// view and KEPT_MAX in all, and the panel fetches it in pieces for the preview, Copy and Save; one over EXPORT_MAX_BYTES
// is refused, since neither Copy nor Save takes more.
import { exportMysql } from './exportMysql.mjs'
import { exportPostgres } from './exportPostgres.mjs'
import { textPiece } from './results.mjs'

export const EXPORT_MAX_BYTES = 10 * 1024 * 1024
export const EXPORT_MAX_MS = 120_000
const KEPT_MAX = 3
const GRACE_MS = 1000
const NAME_MAX = 128
const TABLES_MAX = 5000
/** The most names of each left-out kind a job's end carries: the file's header names them all. */
const NAMES_SHOWN = 20

/** @param {{ newId(): string }} deps */
export function createExports(deps) {
  /** @type {Map<string, { view: string, text: string }>} kept in the order they were made */
  const kept = new Map()
  return {
    /** @param {string} view @param {string} text */
    keep(view, text) {
      for (const [id, x] of kept) if (x.view === view) kept.delete(id)
      while (kept.size >= KEPT_MAX) kept.delete(/** @type {string} */ (kept.keys().next().value))
      const id = deps.newId()
      kept.set(id, { view, text })
      return id
    },
    /** @param {unknown} id @param {unknown} offset */
    piece(id, offset) {
      const x = typeof id === 'string' ? kept.get(id) : undefined
      return x === undefined ? null : textPiece(x.text, offset)
    },
    /** @param {string} view */
    drop(view) {
      for (const [id, x] of kept) if (x.view === view) kept.delete(id)
    }
  }
}

/**
 * What an export message asks for, checked.
 * @param {unknown} scope
 * @param {unknown} include
 * @returns {{ ok: true, database: string, tables: string[] | null, include: { views: boolean, routines: boolean, triggers: boolean } } | { ok: false, detail: string }}
 */
export function checkExport(scope, include) {
  const s = scope !== null && typeof scope === 'object' ? /** @type {Record<string, unknown>} */ (scope) : {}
  const name = (/** @type {unknown} */ x) => typeof x === 'string' && x !== '' && x.length <= NAME_MAX
  if (!name(s.database)) return { ok: false, detail: `the database (the schema for PostgreSQL) is a name of 1 to ${NAME_MAX} characters` }
  if (s.tables !== undefined && !(Array.isArray(s.tables) && s.tables.length <= TABLES_MAX && s.tables.every(name)))
    return { ok: false, detail: `tables are at most ${TABLES_MAX} names of 1 to ${NAME_MAX} characters` }
  const i = include !== null && typeof include === 'object' ? /** @type {Record<string, unknown>} */ (include) : null
  if (i === null || !['views', 'routines', 'triggers'].every((k) => typeof i[k] === 'boolean')) return { ok: false, detail: 'say whether views, routines and triggers are included' }
  return {
    ok: true,
    database: /** @type {string} */ (s.database),
    tables: s.tables === undefined ? null : /** @type {string[]} */ (s.tables),
    include: { views: i.views === true, routines: i.routines === true, triggers: i.triggers === true }
  }
}

/**
 * Starts an export as a job and answers its id; its end carries the kept file's id, or why there is none.
 * @param {{ connections: ReturnType<typeof import('./connections.mjs').createConnections>, jobs: ReturnType<typeof import('./jobs.mjs').createJobs>,
 *   exports: ReturnType<typeof createExports>, now(): number, setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }} deps
 * @param {{ view: string, profile: import('./profile.mjs').Profile, database: string, tables: string[] | null, include: { views: boolean, routines: boolean, triggers: boolean } }} o
 */
export function startExport(deps, o) {
  /** @type {{ conn: any, release(): void, discard(): void } | null} */
  let held = null
  let timedOut = false
  const jobId = deps.jobs.start({
    view: o.view,
    kind: 'export',
    stop: async () => {
      if (held !== null) await held.conn.cancel().catch(() => {})
    }
  })
  const stopped = () => {
    const job = deps.jobs.get(jobId)
    return job === undefined || job.stoppedFor !== null
  }
  void (async () => {
    const started = deps.now()
    /** @type {ReturnType<typeof setTimeout> | null} */
    let guard = null
    try {
      held = await deps.connections.acquire(o.profile)
      if (stopped()) return
      const conn = held.conn
      guard = deps.setTimeout(() => {
        timedOut = true
        void conn.cancel().catch(() => {})
      }, EXPORT_MAX_MS + GRACE_MS)
      const at = `${new Date(started).toISOString().slice(0, 16).replace('T', ' ')} UTC`
      const timeoutMs = () => EXPORT_MAX_MS - (deps.now() - started)
      const common = { tables: o.tables, include: o.include, server: String(conn.server), at, timeoutMs }
      const r = o.profile.kind === 'mysql' ? await exportMysql(conn, { database: o.database, ...common }) : await exportPostgres(conn, { schema: o.database, ...common })
      if (stopped()) return
      const bytes = Buffer.byteLength(r.text)
      if (bytes > EXPORT_MAX_BYTES) {
        deps.jobs.finish(jobId, { failure: 'too-large', detail: `the file would be ${bytes} bytes, more than the ${EXPORT_MAX_BYTES} Copy and Save take` })
        return
      }
      const exportId = deps.exports.keep(o.view, r.text)
      deps.jobs.finish(jobId, {
        exportId,
        bytes,
        counts: r.counts,
        leftOut: r.leftOut.map((x) => ({ what: x.what, names: x.names.slice(0, NAMES_SHOWN), count: x.names.length })),
        references: r.references.slice(0, NAMES_SHOWN * 5)
      })
    } catch (e) {
      if (stopped()) return
      const detail = e instanceof Error ? e.message : String(e)
      deps.jobs.finish(jobId, { failure: timedOut || /** @type {any} */ (e)?.timeout === true ? 'timeout' : 'failed', detail })
    } finally {
      if (guard !== null) deps.clearTimeout(guard)
      // Closed, never reused: it ran USE, or set its transaction's search_path
      held?.discard()
    }
  })()
  return jobId
}
