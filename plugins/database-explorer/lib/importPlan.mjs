// @ts-check
// An import's plan (schema export and import design, "Import", calls 1, 2 and 5). The file is split and each statement
// classified; the plan counts what runs by kind, what is skipped and why, the DEFINER clauses taken out, what is refused
// (Run is offered only when nothing is), the existing tables the file drops with their rows, and the other databases or
// schemas it names. The existing tables are read by the caller (lib/imports.mjs) for the schemas `dropTargets` names.
// `sqlFile` writes statements back as a file `mysql` and `psql` run: the statements an import will run, or those a
// failed MySQL import did not. Pure: no driver, no clock.
import { classify, classifyMeta } from './sqlClassify.mjs'
import { splitSql } from './sqlSplit.mjs'
import { STATEMENT_MAX } from './sql.mjs'

export const IMPORT_STATEMENTS_MAX = 10_000
const REFUSED_SHOWN = 50
const DROPS_SHOWN = 100
const OTHERS_SHOWN = 20
const HEAD = 120
/** The longest name the plan carries (a database's or a table's is at most 64): a file may give any length. */
const NAME_SHOWN = 128
/** @param {string} name */
const short = (name) => (name.length > NAME_SHOWN ? `${name.slice(0, NAME_SHOWN - 1)}…` : name)
/** Control characters (a line break in a quoted name), which a header comment must not hold. */
const CONTROL = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]+`, 'g')

/**
 * @typedef {import('./sqlClassify.mjs').Drop} Drop
 * @typedef {{ line: number, action: 'run' | 'skip' | 'refuse', kind: string, why: string | null, text: string, delimiter: string, definerRemoved: boolean, drops: Drop[], object: { schema: string | null, name: string } | null, schema: string | null }} Entry
 * @typedef {{ entries: Entry[], problems: Array<{ line: number, why: string }>, tooMany: boolean }} Prepared
 * @typedef {{ database?: string, schema?: string }} Target
 * @typedef {{ schema: string, table: string, what: string, column?: string, partition?: string, rows: number | null, cascade: boolean }} PlanDrop
 * @typedef {{ id: string, kind: 'mysql' | 'postgres', fileName: string, profileName: string, target: Target, total: number, counts: Array<[string, number]>, skipped: Array<[string, number]>, definers: number, refused: Array<{ line: number, head: string, why: string }>, refusedCount: number, drops: PlanDrop[], dropTables: number, others: string[], tooMany: boolean, runnable: boolean }} Plan
 */

/**
 * @param {'mysql' | 'postgres'} kind
 * @param {string} text
 * @param {{ mysqlVersion?: number }} [o] the MySQL server's version (80413 for 8.4.13), so the file is read as that
 *   server reads it (which executable comments it runs)
 * @returns {Prepared}
 */
export function prepareImport(kind, text, o = {}) {
  // Reading stops one statement past the limit: a file of millions of tiny statements is refused without holding them
  const split = splitSql(kind, text, { max: IMPORT_STATEMENTS_MAX + 1, ...(o.mysqlVersion !== undefined ? { mysqlVersion: o.mysqlVersion } : {}) })
  /** @type {Array<{ line: number, why: string }>} */
  const problems = [...split.problems]
  /** @type {Array<Entry & { searchPath?: string | null }>} */
  const raw = []
  for (const s of split.statements) {
    if (s.text.length > STATEMENT_MAX) {
      problems.push({ line: s.line, why: 'too-long' })
      continue
    }
    const c = classify(kind, s.text, o.mysqlVersion !== undefined ? { mysqlVersion: o.mysqlVersion } : {})
    raw.push({ line: s.line, action: c.action, kind: c.kind, why: c.why, text: c.text, delimiter: s.delimiter, definerRemoved: c.definerRemoved, drops: c.drops, object: c.object, schema: null, ...(c.searchPath !== undefined ? { searchPath: c.searchPath } : {}) })
  }
  for (const m of split.metas) {
    const c = classifyMeta(m.text)
    raw.push({ line: m.line, action: c.action, kind: c.kind, why: c.why, text: m.text, delimiter: ';', definerRemoved: false, drops: [], object: null, schema: null })
  }
  raw.sort((a, b) => a.line - b.line)
  // Where an unqualified name lands, as far as the file says: the search_path its statements set before it
  /** @type {string | null} */
  let current = null
  /** @type {Entry[]} */
  const entries = raw.map(({ searchPath, ...e }) => {
    const entry = { ...e, schema: current }
    if (searchPath !== undefined) current = searchPath
    return entry
  })
  problems.sort((a, b) => a.line - b.line)
  return { entries, problems, tooMany: split.statements.length > IMPORT_STATEMENTS_MAX }
}

/**
 * @param {'mysql' | 'postgres'} kind
 * @param {Entry} entry
 * @param {Drop} drop
 * @param {Target} target
 */
const schemaOf = (kind, entry, drop, target) => drop.schema ?? entry.schema ?? (kind === 'mysql' ? target.database : target.schema) ?? ''

/**
 * The schema and table each drop resolves to; a dropped schema is `{ schema, name: '*' }`.
 * @param {'mysql' | 'postgres'} kind
 * @param {Prepared} prepared
 * @param {Target} target
 * @returns {Array<{ schema: string, name: string }>}
 */
export function dropTargets(kind, prepared, target) {
  /** @type {Array<{ schema: string, name: string }>} */
  const out = []
  for (const e of prepared.entries)
    if (e.action === 'run') for (const d of e.drops) out.push(d.what === 'schema' ? { schema: d.name, name: '*' } : { schema: schemaOf(kind, e, d, target), name: d.name })
  return out
}

/** @param {Map<string, number>} m @returns {Array<[string, number]>} */
const sorted = (m) => [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
/** @param {Map<string, number>} m @param {string} k */
const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1)

/**
 * @param {{ id: string, kind: 'mysql' | 'postgres', fileName: string, profileName: string, target: Target, prepared: Prepared, existing: Array<{ schema: string, name: string, rows: number | null }>, foldCase: boolean }} o
 * @returns {Plan}
 */
export function buildPlan(o) {
  const { kind, prepared, target } = o
  const fold = (/** @type {string} */ s) => (o.foldCase ? s.toLowerCase() : s)
  const key = (/** @type {string} */ schema, /** @type {string} */ name) => `${fold(schema)}\u0000${fold(name)}`
  const existing = new Map(o.existing.map((x) => [key(x.schema, x.name), x]))
  const runs = prepared.entries.filter((e) => e.action === 'run')
  const counts = new Map()
  for (const e of runs) bump(counts, e.kind)
  const skipped = new Map()
  for (const e of prepared.entries) if (e.action === 'skip') bump(skipped, e.why ?? 'other')
  /** @type {Array<{ line: number, head: string, why: string }>} */
  const refusedAll = [
    ...prepared.entries.filter((e) => e.action === 'refuse').map((e) => ({ line: e.line, head: e.text.replace(/\s+/g, ' ').trim().slice(0, HEAD), why: e.why ?? 'unknown' })),
    ...prepared.problems.map((p) => ({ line: p.line, head: '', why: p.why }))
  ].sort((a, b) => a.line - b.line)

  /** @type {PlanDrop[]} */
  const drops = []
  const seen = new Set()
  const whole = new Set()
  /** @param {PlanDrop} d @param {string} k */
  const addDrop = (d, k) => {
    if (seen.has(k)) return
    seen.add(k)
    drops.push(d)
    if (d.what === 'table') whole.add(key(d.schema, d.table))
  }
  for (const e of runs)
    for (const d of e.drops) {
      if (d.what === 'schema') {
        for (const x of o.existing)
          if (fold(x.schema) === fold(d.name)) addDrop({ schema: x.schema, table: x.name, what: 'table', rows: x.rows, cascade: d.cascade }, `t:${key(x.schema, x.name)}`)
        continue
      }
      const x = existing.get(key(schemaOf(kind, e, d, target), d.name))
      if (x === undefined) continue
      const k = key(x.schema, x.name)
      if (d.what === 'table' || d.what === 'matview') addDrop({ schema: x.schema, table: x.name, what: 'table', rows: x.rows, cascade: d.cascade }, `t:${k}`)
      else if (d.what === 'column' && d.column !== undefined) addDrop({ schema: x.schema, table: x.name, what: 'column', column: short(d.column), rows: x.rows, cascade: d.cascade }, `c:${k}\u0000${fold(d.column)}`)
      else if (d.what === 'partition' && d.partition !== undefined) addDrop({ schema: x.schema, table: x.name, what: 'partition', partition: short(d.partition), rows: x.rows, cascade: d.cascade }, `p:${k}\u0000${fold(d.partition)}`)
    }

  const mine = kind === 'mysql' ? target.database : target.schema
  /** @type {string[]} */
  const others = []
  /** @param {string | null | undefined} s */
  const other = (s) => {
    if (s === null || s === undefined || s === '' || (mine !== undefined && fold(s) === fold(mine))) return
    if (!others.some((x) => fold(x) === fold(short(s)))) others.push(short(s))
  }
  for (const e of runs) {
    if (e.kind.endsWith(' SCHEMA') && e.object !== null) other(e.object.name)
    else if (e.object !== null) other(e.object.schema ?? e.schema)
    for (const d of e.drops) other(d.what === 'schema' ? d.name : schemaOf(kind, e, d, target))
  }

  return {
    id: o.id,
    kind,
    fileName: o.fileName,
    profileName: o.profileName,
    target,
    total: runs.length,
    counts: sorted(counts),
    skipped: sorted(skipped),
    definers: runs.filter((e) => e.definerRemoved).length,
    refused: refusedAll.slice(0, REFUSED_SHOWN),
    refusedCount: refusedAll.length,
    drops: drops.slice(0, DROPS_SHOWN),
    dropTables: whole.size,
    others: others.slice(0, OTHERS_SHOWN),
    tooMany: prepared.tooMany,
    runnable: runs.length > 0 && refusedAll.length === 0 && !prepared.tooMany
  }
}

const MYSQL_BODIES = /^(?:CREATE|ALTER) (?:PROCEDURE|FUNCTION|TRIGGER|EVENT)$/

/**
 * Statements as a file `mysql` or `psql` runs: the header as comments, then each statement and its terminator. A MySQL
 * routine, trigger or event (or any statement holding a `;`) goes between DELIMITER lines, with a delimiter its text
 * does not hold; a terminator after a line comment goes on a line of its own.
 * @param {'mysql' | 'postgres'} kind
 * @param {Array<{ text: string, delimiter: string, kind: string }>} entries
 * @param {string[]} header
 */
export function sqlFile(kind, entries, header) {
  // A name may hold a line break (both servers allow it quoted): every header line stays one comment line
  const out = header.map((h) => `-- ${h.replace(CONTROL, ' ')}`)
  if (out.length > 0) out.push('')
  /** @param {string} text @param {string} end */
  const ended = (text, end) => {
    const last = text.slice(text.lastIndexOf('\n') + 1)
    return last.includes('--') || (kind === 'mysql' && last.includes('#')) ? `${text}\n${end}` : `${text}${end}`
  }
  entries.forEach((e, i) => {
    // A blank line between statements, so a person reading the file sees where each ends
    if (i > 0) out.push('')
    if (kind === 'mysql' && (e.delimiter !== ';' || e.text.includes(';') || MYSQL_BODIES.test(e.kind))) {
      const d = [';;', '$$', '//', '$$$', ';;;'].find((x) => !e.text.includes(x)) ?? ';;'
      out.push(`DELIMITER ${d}`, ended(e.text, d), 'DELIMITER ;')
    } else out.push(ended(e.text, ';'))
  })
  return `${out.join('\n')}\n`
}
