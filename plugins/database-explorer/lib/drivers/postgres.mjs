// @ts-check
// PostgreSQL through pg (MIT), loaded on first use. A statement goes by the extended protocol, which refuses a second
// one; in read mode inside BEGIN READ ONLY with a local statement_timeout, rolled back after whatever happened. A query
// (SELECT, WITH, VALUES, TABLE) is read through a cursor, 5,001 rows at most, so a huge result never reaches this
// process (pg's `rows` option only sizes the batches it fetches). Cancel by pg_cancel_backend from a second connection.
import { tlsOptions } from '../profile.mjs'
import { cursorable, cutRows, failure, withoutTrailingSemicolons } from './common.mjs'

/** @param {string} name */
const defaultLoad = (name) => import(name)
const CURSOR = 'astera_cursor'
/** date, time, timestamp, timestamptz, interval, timetz and their arrays: kept as the server wrote them (pg would make a
 *  date a local-time Date, printed in UTC the day before east of UTC, and an interval an object). */
const AS_WRITTEN = new Set([1082, 1083, 1114, 1184, 1186, 1266, 1182, 1183, 1115, 1185, 1187, 1270])

/**
 * @param {import('../profile.mjs').Profile} profile
 * @param {string | undefined} password
 * @param {{ timeoutMs: number, load?: (name: string) => Promise<any> }} o
 */
export async function open(profile, password, o) {
  const lib = await (o.load ?? defaultLoad)('pg')
  const pg = lib.default ?? lib
  const tls = tlsOptions(profile)
  const config = {
    host: profile.host.replace(/^\[|\]$/g, ''),
    port: profile.port,
    ...(profile.user !== '' ? { user: profile.user } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(profile.database !== '' ? { database: String(profile.database) } : {}),
    ssl: tls ?? false,
    connectionTimeoutMillis: o.timeoutMs,
    types: {
      /** @param {number} oid @param {string} [format] */
      getTypeParser: (oid, format) => (AS_WRITTEN.has(oid) ? (/** @type {string} */ v) => v : pg.types.getTypeParser(oid, format))
    }
  }
  /** @param {any} client */
  const connect = async (client) => {
    // A dropped connection emits 'error' on the client: without a listener Node would end the plugin's process
    client.on?.('error', () => {})
    try {
      await client.connect()
    } catch (e) {
      throw failure(e, password)
    }
  }
  const client = new pg.Client(config)
  await connect(client)
  /** @param {string | Record<string, unknown>} q */
  const query = async (q) => {
    try {
      return await client.query(q)
    } catch (e) {
      throw failure(e, password)
    }
  }
  /** One statement, by the extended protocol, rows as arrays, its parameters bound. @param {string} text @param {unknown[]} [values] */
  const statement = (text, values) => query({ text, rowMode: 'array', queryMode: 'extended', ...(values !== undefined ? { values } : {}) })
  let server = 'PostgreSQL'
  try {
    const r = await query({ text: 'SHOW server_version', rowMode: 'array' })
    server = `PostgreSQL ${r.rows[0][0]}`
  } catch (e) {
    await client.end().catch(() => {})
    throw e
  }

  /** @param {any} r @param {number} maxRows */
  const shape = (r, maxRows) => {
    const fields = Array.isArray(r?.fields) ? r.fields : []
    if (fields.length === 0) return { columns: [], rows: [], affectedRows: typeof r?.rowCount === 'number' ? r.rowCount : null, cut: false }
    const kept = cutRows(Array.isArray(r.rows) ? r.rows : [], maxRows)
    return { columns: fields.map((/** @type {any} */ f) => String(f.name)), rows: kept.rows, affectedRows: null, cut: kept.cut }
  }

  return {
    kind: /** @type {const} */ ('postgres'),
    server,
    tls: /** @type {'verified' | 'off'} */ (tls !== null ? 'verified' : 'off'),
    /**
     * @param {string} sql
     * @param {{ readOnly: boolean, timeoutMs: number, maxRows: number, values?: unknown[] }} ro
     */
    async run(sql, ro) {
      const limit = `SET LOCAL statement_timeout = ${Math.max(1, Math.floor(ro.timeoutMs))}`
      if (!ro.readOnly) {
        // Inside the write flow's transaction; a query through a cursor here too, so no huge result reaches this process
        await query(limit)
        if (!cursorable(sql) || ro.values !== undefined) return shape(await statement(sql, ro.values), ro.maxRows)
        await statement(`DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${withoutTrailingSemicolons(sql)}`)
        const r = shape(await statement(`FETCH FORWARD ${ro.maxRows} FROM ${CURSOR}`), ro.maxRows)
        await query(`CLOSE ${CURSOR}`)
        return r
      }
      await query('BEGIN READ ONLY')
      try {
        await query(limit)
        // A statement with parameters (the schema's) runs as it is: its results are small
        if (!cursorable(sql) || ro.values !== undefined) return shape(await statement(sql, ro.values), ro.maxRows)
        await statement(`DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${withoutTrailingSemicolons(sql)}`)
        return shape(await statement(`FETCH FORWARD ${ro.maxRows} FROM ${CURSOR}`), ro.maxRows)
      } finally {
        await query('ROLLBACK').catch(() => {})
      }
    },
    async begin() {
      await query('BEGIN')
    },
    async commit() {
      await query('COMMIT')
    },
    async rollback() {
      await query('ROLLBACK')
      return {}
    },
    /** Whether pg can still send on this connection: false once its socket failed or it is ending. */
    alive() {
      return client._queryable !== false && !client._ending
    },
    async ping() {
      await query('SELECT 1')
    },
    async cancel() {
      const side = new pg.Client(config)
      try {
        await connect(side)
        await side.query({ text: 'SELECT pg_cancel_backend($1)', values: [client.processID] })
      } catch (e) {
        throw failure(e, password)
      } finally {
        await side.end().catch(() => {})
      }
    },
    async close() {
      await client.end().catch(() => {})
    }
  }
}
