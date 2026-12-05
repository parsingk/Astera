// @ts-check
// MySQL through mysql2 (MIT), loaded on first use. One statement per run (multipleStatements off); in read mode inside
// START TRANSACTION READ ONLY, rolled back after whatever happened; at most 5,000 rows of a SELECT (the session's
// sql_select_limit); cancel by KILL QUERY from a second connection.
import { tlsOptions } from '../profile.mjs'
import { cutRows, failure } from './common.mjs'

/** @param {string} name */
const defaultLoad = (name) => import(name)

/**
 * @param {import('../profile.mjs').Profile} profile
 * @param {string | undefined} password
 * @param {{ timeoutMs: number, load?: (name: string) => Promise<any> }} o
 */
export async function open(profile, password, o) {
  const lib = await (o.load ?? defaultLoad)('mysql2/promise')
  const mysql = lib.default ?? lib
  const tls = tlsOptions(profile)
  const config = {
    host: profile.host.replace(/^\[|\]$/g, ''),
    port: profile.port,
    ...(profile.user !== '' ? { user: profile.user } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(profile.database !== '' ? { database: String(profile.database) } : {}),
    multipleStatements: false,
    rowsAsArray: true,
    connectTimeout: o.timeoutMs,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    // mysql2 checks the certificate's host name only when asked (verifyIdentity); pg and node-redis leave Node's check on
    ...(tls !== null ? { ssl: { ...tls, verifyIdentity: true } } : {})
  }
  /** @type {any} */
  let conn
  try {
    conn = await mysql.createConnection(config)
  } catch (e) {
    throw failure(e, password)
  }
  /** @param {string | { sql: string, rowsAsArray?: boolean, values?: unknown[] }} q */
  const query = async (q) => {
    try {
      return await conn.query(q)
    } catch (e) {
      throw failure(e, password)
    }
  }
  let server = 'MySQL'
  try {
    const [r] = await query('SELECT VERSION()')
    server = `MySQL ${r[0][0]}`
    await query('SET SESSION sql_select_limit = 5001')
  } catch (e) {
    await Promise.resolve(conn.end()).catch(() => conn.destroy?.())
    throw e
  }

  /** @param {any} res @param {any} fields @param {number} maxRows */
  const shape = (res, fields, maxRows) => {
    if (!Array.isArray(res)) return { columns: [], rows: [], affectedRows: typeof res?.affectedRows === 'number' ? res.affectedRows : null, cut: false }
    const kept = cutRows(res, maxRows)
    return { columns: Array.isArray(fields) ? fields.map((f) => String(f.name)) : [], rows: kept.rows, affectedRows: null, cut: kept.cut }
  }

  return {
    kind: /** @type {const} */ ('mysql'),
    server,
    tls: /** @type {'verified' | 'off'} */ (tls !== null ? 'verified' : 'off'),
    /**
     * @param {string} sql
     * @param {{ readOnly: boolean, timeoutMs: number, maxRows: number, values?: unknown[] }} ro
     */
    async run(sql, ro) {
      // The limit is set before each statement, in both modes: a connection may come from another statement's run
      const limit = `SET SESSION max_execution_time = ${Math.max(1, Math.floor(ro.timeoutMs))}`
      /** The statement alone, timed: MySQL's own limit stops SLEEP and SLEEP then answers 1, as if it had finished. */
      const timed = async () => {
        const started = Date.now()
        const [res, fields] = await query({ sql, rowsAsArray: true, ...(ro.values !== undefined ? { values: ro.values } : {}) })
        if (Date.now() - started >= ro.timeoutMs) throw new Error('the statement ran to its time limit and was stopped')
        return shape(res, fields, ro.maxRows)
      }
      if (!ro.readOnly) {
        await query(limit)
        return timed()
      }
      await query('START TRANSACTION READ ONLY')
      try {
        await query(limit)
        return await timed()
      } finally {
        await query('ROLLBACK').catch(() => {})
      }
    },
    async begin() {
      await query('START TRANSACTION')
    },
    async commit() {
      await query('COMMIT')
    },
    /** A rollback, and whether a non-transactional table (MyISAM, MEMORY) kept its change: MySQL warns 1196 only. */
    async rollback() {
      const [res] = await query('ROLLBACK')
      if (res && typeof res === 'object' && Number(/** @type {any} */ (res).warningStatus) > 0) {
        const [warnings] = await query('SHOW WARNINGS').catch(() => [[]])
        if (Array.isArray(warnings) && warnings.some((w) => Number(Array.isArray(w) ? w[1] : w?.Code) === 1196)) return { partial: true }
      }
      return {}
    },
    /** Whether mysql2 still holds this connection open: false once the server dropped it or it is closing. */
    alive() {
      return !conn.connection?._fatalError && !conn.connection?._closing
    },
    async ping() {
      try {
        await conn.ping()
      } catch (e) {
        throw failure(e, password)
      }
    },
    async cancel() {
      /** @type {any} */
      let side
      try {
        side = await mysql.createConnection(config)
        await side.query(`KILL QUERY ${Number(conn.threadId)}`)
      } catch (e) {
        throw failure(e, password)
      } finally {
        if (side) await Promise.resolve(side.end()).catch(() => side.destroy?.())
      }
    },
    async close() {
      await Promise.resolve(conn.end()).catch(() => conn.destroy?.())
    }
  }
}
