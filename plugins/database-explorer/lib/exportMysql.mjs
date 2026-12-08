// @ts-check
// A MySQL database's structure as a file `mysql` runs as it is (schema export and import design, "Export", MySQL). The
// statements are the server's own (SHOW CREATE …), read on the export's connection after `USE` of the database, so a
// view's body names its tables without the database (and the qualifier left naming the source database, on a routine
// call or a three-part name, is taken out, so the file builds into any database). A table loses its AUTO_INCREMENT
// counter (the data's state); a view, routine or trigger loses its DEFINER (so it runs for whoever imports it).
// FOREIGN_KEY_CHECKS is off while the tables are made, so they come in name order whatever their keys reference.
// Routines come before views (MySQL checks the functions a view calls when it is made; a routine's body is not
// checked), views in the order they read each other, triggers last; each routine and trigger is made under the sql_mode
// it was made under, the session's coming back after each. No CREATE DATABASE and no USE in the file. Events are not
// exported, and are named as left out.
import { sqlFile } from './importPlan.mjs'
import { classify, quoteName } from './sqlClassify.mjs'

const ROWS = 100_001

/**
 * @typedef {{ tables: number, views: number, routines: number, triggers: number }} Counts
 * @typedef {{ text: string, counts: Counts, leftOut: Array<{ what: string, names: string[] }>, references: string[] }} Exported
 * @typedef {{ run(sql: string, o: { readOnly: boolean, timeoutMs: number, maxRows: number, values?: unknown[] }): Promise<{ columns: string[], rows: unknown[][], cut: boolean }> }} Conn
 */

/** Names in code-unit order, so the same structure gives the same file whatever the server's collation. @param {string} a @param {string} b */
export const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * `text` without a backtick-quoted `db` qualifier (`` `shop`. ``) outside strings, where it can only name the database:
 * before a routine call (`` `shop`.`f`( ``) or a three-part name (`` `shop`.`t`.`c` ``). A two-part `` `shop`.`id` `` is a
 * table named as the database and its column, and stays (after USE, MySQL names tables without the database).
 * @param {string} text
 * @param {string} db
 */
export function withoutQualifier(text, db) {
  let out = ''
  let i = 0
  const n = text.length
  /** Where the backtick-quoted name opening at `at` ends (its closing backtick). @param {number} at */
  const closing = (at) => {
    let j = at + 1
    while (j < n && !(text[j] === '`' && text[j + 1] !== '`')) j += text[j] === '`' ? 2 : 1
    return j
  }
  /** Whether a quoted name opening at `at` is followed by `(` (after white space) or by `.`. @param {number} at */
  const callOrPart = (at) => {
    if (text[at] !== '`') return false
    let j = closing(at) + 1
    if (text[j] === '.') return true
    while (j < n && /\s/.test(text[j])) j++
    return text[j] === '('
  }
  while (i < n) {
    const c = text[i]
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n) {
        if (text[j] === '\\') j += 2
        else if (text[j] === c) {
          if (text[j + 1] === c) j += 2
          else break
        } else j++
      }
      out += text.slice(i, j + 1)
      i = j + 1
      continue
    }
    if (c === '`') {
      const j = closing(i)
      const name = text.slice(i + 1, j).split('``').join('`')
      if (name === db && text[j + 1] === '.' && callOrPart(j + 2)) {
        i = j + 2
        continue
      }
      out += text.slice(i, j + 1)
      i = j + 1
      continue
    }
    out += c
    i++
  }
  return out
}

/**
 * @param {Conn} conn a connection of the export's own (the caller discards it after: it ran USE)
 * @param {{ database: string, tables: string[] | null, include: { views: boolean, routines: boolean, triggers: boolean }, server: string, at: string, timeoutMs(): number }} o
 * @returns {Promise<Exported>}
 */
export async function exportMysql(conn, o) {
  const db = o.database
  const left = () => {
    const t = o.timeoutMs()
    if (t <= 0) throw Object.assign(new Error('reading the structure took longer than its time limit'), { timeout: true })
    return t
  }
  /** @param {string} sql @param {unknown[]} [values] */
  const read = async (sql, values) => {
    const r = await conn.run(sql, { readOnly: true, timeoutMs: left(), maxRows: ROWS, ...(values !== undefined ? { values } : {}) })
    if (r.cut) throw new Error('the database has more objects than an export reads')
    return r
  }
  /** One value of a SHOW answer's first row, by its column's name. @param {{ columns: string[], rows: unknown[][] }} r @param {string} column */
  const cell = (r, column) => {
    const i = r.columns.indexOf(column)
    const v = i < 0 ? undefined : r.rows[0]?.[i]
    return v === null || v === undefined ? null : String(v)
  }
  /** @param {string} name */
  const q = (name) => quoteName('mysql', name)
  /** A table's statement without its counter, on the line of its options (the one opening with `) `, partitions after it). @param {string} sql */
  const withoutCounter = (sql) => sql.replace(/^(\) [^\n]*?) AUTO_INCREMENT=\d+\b/m, '$1')

  await conn.run(`USE ${q(db)}`, { readOnly: false, timeoutMs: left(), maxRows: 2 })
  const all = (await read("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME", [db])).rows.map((r) => String(r[0])).sort(byName)
  const wanted = o.tables === null ? null : new Set(o.tables)
  const tables = wanted === null ? all : all.filter((t) => wanted.has(t))
  const chosen = new Set(tables)

  /** @type {Array<{ text: string, delimiter: string, kind: string }>} */
  const entries = [
    { text: 'SET NAMES utf8mb4', delimiter: ';', kind: 'SET' },
    { text: 'SET @OLD_SQL_MODE = @@SESSION.sql_mode', delimiter: ';', kind: 'SET' },
    { text: 'SET FOREIGN_KEY_CHECKS = 0', delimiter: ';', kind: 'SET' }
  ]
  /** @param {string} mode */
  const modeEntry = (mode) => ({ text: `SET SESSION sql_mode = '${mode.split("'").join("''")}'`, delimiter: ';', kind: 'SET' })
  /** After each routine and trigger: what comes next is made under the session's sql_mode again. */
  const modeBack = { text: 'SET SESSION sql_mode = @OLD_SQL_MODE', delimiter: ';', kind: 'SET' }
  /** @type {Counts} */
  const counts = { tables: 0, views: 0, routines: 0, triggers: 0 }
  /** @type {Array<{ what: string, names: string[] }>} */
  const leftOut = []

  for (const t of tables) {
    const create = cell(await read(`SHOW CREATE TABLE ${q(t)}`), 'Create Table')
    if (create === null) continue
    entries.push({ text: withoutCounter(create), delimiter: ';', kind: 'CREATE TABLE' })
    counts.tables++
  }

  if (o.include.routines) {
    const routines = (await read('SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?', [db])).rows
      .map((r) => ({ name: String(r[0]), type: String(r[1]).toUpperCase() === 'FUNCTION' ? 'FUNCTION' : 'PROCEDURE' }))
      .sort((a, b) => byName(a.name, b.name) || byName(a.type, b.type))
    /** @type {string[]} */
    const unreadable = []
    for (const r of routines) {
      const shown = await read(`SHOW CREATE ${r.type} ${q(r.name)}`)
      const create = cell(shown, r.type === 'FUNCTION' ? 'Create Function' : 'Create Procedure')
      // NULL when this account may not read its body
      if (create === null) {
        unreadable.push(r.name)
        continue
      }
      entries.push(modeEntry(cell(shown, 'sql_mode') ?? ''), { text: classify('mysql', create).text, delimiter: ';;', kind: `CREATE ${r.type}` }, modeBack)
      counts.routines++
    }
    if (unreadable.length > 0) leftOut.push({ what: 'unreadable-routine', names: unreadable })
  }

  if (o.include.views) {
    const names = (await read('SELECT TABLE_NAME FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME', [db])).rows.map((r) => String(r[0])).sort(byName)
    const isView = new Set(names)
    /** @type {Map<string, Array<{ schema: string, name: string }>>} */
    const reads = new Map(names.map((n) => [n, []]))
    for (const r of (await read('SELECT VIEW_NAME, TABLE_SCHEMA, TABLE_NAME FROM information_schema.VIEW_TABLE_USAGE WHERE VIEW_SCHEMA = ?', [db])).rows)
      reads.get(String(r[0]))?.push({ schema: String(r[1]), name: String(r[2]) })
    // With chosen tables, a view goes when every table it reads is chosen (and it reads no view)
    const kept = names.filter((v) => wanted === null || ((reads.get(v) ?? []).length > 0 && (reads.get(v) ?? []).every((x) => x.schema === db && chosen.has(x.name) && !isView.has(x.name))))
    // The views a view reads come before it; otherwise name order
    /** @type {string[]} */
    const ordered = []
    const pending = new Set(kept)
    while (pending.size > 0) {
      const ready = [...pending].filter((v) => (reads.get(v) ?? []).every((x) => x.schema !== db || !pending.has(x.name) || x.name === v)).sort(byName)
      const next = ready.length > 0 ? ready : [...pending].sort(byName)
      for (const v of next) {
        ordered.push(v)
        pending.delete(v)
      }
    }
    for (const v of ordered) {
      const create = cell(await read(`SHOW CREATE VIEW ${q(v)}`), 'Create View')
      if (create === null) continue
      entries.push({ text: withoutQualifier(classify('mysql', create).text, db), delimiter: ';', kind: 'CREATE VIEW' })
      counts.views++
    }
  }

  if (o.include.triggers) {
    // MySQL fires a table's triggers for one event in the order they were made: kept within each table, as the server lists them
    const triggers = (await read('SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? ORDER BY EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER', [db])).rows
      .map((r) => ({ name: String(r[0]), table: String(r[1]) }))
      .filter((x) => chosen.has(x.table))
      .sort((a, b) => byName(a.table, b.table))
    for (const t of triggers) {
      const shown = await read(`SHOW CREATE TRIGGER ${q(t.name)}`)
      const create = cell(shown, 'SQL Original Statement')
      if (create === null) continue
      entries.push(modeEntry(cell(shown, 'sql_mode') ?? ''), { text: classify('mysql', create).text, delimiter: ';;', kind: 'CREATE TRIGGER' }, modeBack)
      counts.triggers++
    }
  }

  if (wanted === null) {
    const events = (await read('SELECT EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME', [db])).rows.map((r) => String(r[0])).sort(byName)
    if (events.length > 0) leftOut.push({ what: 'event', names: events })
  }

  /** @type {Set<string>} */
  const refs = new Set()
  for (const r of (await read('SELECT TABLE_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL', [db])).rows) {
    const [table, schema, name] = r.map((x) => String(x))
    if (chosen.has(table) && (schema !== db || !chosen.has(name))) refs.add(schema === db ? name : `${schema}.${name}`)
  }
  const references = [...refs].sort(byName)

  entries.push({ text: 'SET FOREIGN_KEY_CHECKS = 1', delimiter: ';', kind: 'SET' }, { text: 'SET SESSION sql_mode = @OLD_SQL_MODE', delimiter: ';', kind: 'SET' })
  const includes = [o.include.views ? 'views' : '', o.include.routines ? 'routines' : '', o.include.triggers ? 'triggers' : ''].filter(Boolean)
  /** @type {Record<string, string>} */
  const leftWords = { 'unreadable-routine': 'routines this account cannot read', event: 'events' }
  const header = [
    `Astera Database Explorer: structure of database ${db} on ${o.server}`,
    `${o.at}. No rows.`,
    wanted === null ? 'Scope: the whole database.' : `Scope: tables ${tables.join(', ')}.`,
    includes.length === 0 ? 'Includes: tables only.' : `Includes: tables, ${includes.join(', ')}.`,
    'Not included: users, grants.',
    ...(leftOut.length > 0 ? [`Left out: ${leftOut.map((x) => `${leftWords[x.what] ?? x.what} (${x.names.join(', ')})`).join('; ')}.`] : []),
    ...(references.length > 0 ? [`References tables not in this file: ${references.join(', ')}.`] : [])
  ]
  return { text: sqlFile('mysql', entries, header), counts, leftOut, references }
}
