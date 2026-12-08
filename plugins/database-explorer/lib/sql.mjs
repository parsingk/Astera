// @ts-check
// Reading SQL (PE-05 stage 1): the schema, read from information_schema (and pg_indexes) with the names as parameters,
// never joined into the SQL; a statement and its time limit checked before it runs; the plan's text in each dialect.
// For PostgreSQL the "databases" level lists the connected database's schemas.
import { withoutTrailingSemicolons } from './drivers/common.mjs'

export const STATEMENT_MAX = 1_000_000
export const TIMEOUT_DEFAULT_S = 30
export const TIMEOUT_MAX_S = 300
const SCHEMA_TIMEOUT_MS = 10_000
const MAX_ROWS = 5001

const QUERIES = {
  mysql: {
    databases: { sql: 'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME', params: 0 },
    tables: { sql: 'SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME', params: 1 },
    columns: {
      sql: 'SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION',
      params: 2
    },
    indexes: {
      sql: 'SELECT INDEX_NAME, NON_UNIQUE, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS COLUMNS FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? GROUP BY INDEX_NAME, NON_UNIQUE ORDER BY INDEX_NAME',
      params: 2
    }
  },
  postgres: {
    databases: {
      sql: "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('pg_catalog', 'information_schema') AND schema_name NOT LIKE 'pg\\_toast%' AND schema_name NOT LIKE 'pg\\_temp%' ORDER BY schema_name",
      params: 0
    },
    tables: { sql: 'SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name', params: 1 },
    columns: {
      sql: 'SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position',
      params: 2
    },
    indexes: { sql: 'SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname', params: 2 }
  }
}

/**
 * One level of the schema.
 * @param {{ kind: 'mysql' | 'postgres', run(sql: string, o: { readOnly: boolean, timeoutMs: number, maxRows: number, values?: unknown[] }): Promise<import('./results.mjs').SqlResult> }} conn
 * @param {{ level: unknown, database?: unknown, table?: unknown }} o
 */
export async function schema(conn, o) {
  const dialect = QUERIES[conn.kind]
  if (typeof o.level !== 'string' || !Object.hasOwn(dialect, o.level)) throw new Error('the schema level is databases, tables, columns or indexes')
  const q = dialect[/** @type {keyof typeof dialect} */ (o.level)]
  /** @type {string[]} */
  const values = []
  if (q.params >= 1) {
    if (typeof o.database !== 'string' || o.database === '') throw new Error('a database (a schema for PostgreSQL) is needed for this level')
    values.push(o.database)
  }
  if (q.params === 2) {
    if (typeof o.table !== 'string' || o.table === '') throw new Error('a table is needed for this level')
    values.push(o.table)
  }
  return conn.run(q.sql, { readOnly: true, timeoutMs: SCHEMA_TIMEOUT_MS, maxRows: MAX_ROWS, ...(values.length > 0 ? { values } : {}) })
}

/**
 * The statement as it runs (trimmed) and its time limit, or why not.
 * @param {unknown} sql
 * @param {unknown} timeoutS
 * @returns {{ ok: true, sql: string, timeoutMs: number } | { ok: false, detail: string }}
 */
export function checkStatement(sql, timeoutS) {
  if (typeof sql !== 'string' || sql.trim() === '' || sql.length > STATEMENT_MAX) return { ok: false, detail: `a statement is text of 1 to ${STATEMENT_MAX} characters` }
  const t = timeoutS === undefined || timeoutS === null ? TIMEOUT_DEFAULT_S : timeoutS
  if (typeof t !== 'number' || !Number.isInteger(t) || t < 1 || t > TIMEOUT_MAX_S) return { ok: false, detail: `the time limit is 1 to ${TIMEOUT_MAX_S} seconds` }
  return { ok: true, sql: sql.trim(), timeoutMs: t * 1000 }
}

/**
 * The plan's statement: EXPLAIN shows it without running; EXPLAIN ANALYZE runs the statement (in read mode's read-only
 * transaction, rolled back after).
 * @param {'mysql' | 'postgres'} kind
 * @param {'plan' | 'analyze'} how
 * @param {string} sql
 */
export function explainText(kind, how, sql) {
  const s = withoutTrailingSemicolons(sql)
  if (kind === 'mysql') return how === 'analyze' ? `EXPLAIN ANALYZE ${s}` : `EXPLAIN ${s}`
  return how === 'analyze' ? `EXPLAIN (ANALYZE, FORMAT TEXT) ${s}` : `EXPLAIN (FORMAT TEXT) ${s}`
}
