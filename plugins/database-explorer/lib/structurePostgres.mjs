// @ts-check
// A PostgreSQL table for the structure editor (structure editor design). Read from the catalog in one transaction under
// the search_path the changes run under (the table's schema and `public`), so a name shown without its schema means the
// same when it runs. An index or a key is put together from its columns and compared with the server's own definition
// (pg_get_indexdef, pg_get_constraintdef): one that says anything more is locked, for it would be lost if made again.
// Planning touches no database; the statements run in one transaction, all of them or none. Each read's first line names
// it (`-- structure: <key>`), which the tests answer by.
import { createHash } from 'node:crypto'
import { quoteName } from './sqlClassify.mjs'
import { Refused, isSystem, safeText } from './structureChanges.mjs'

/**
 * @typedef {import('./structureChanges.mjs').Table} Table
 * @typedef {import('./structureChanges.mjs').Target} Target
 * @typedef {import('./structureChanges.mjs').TargetIndex} TargetIndex
 * @typedef {import('./structureChanges.mjs').TargetForeign} TargetForeign
 * @typedef {import('./structureChanges.mjs').TargetColumn} TargetColumn
 * @typedef {import('./structureChanges.mjs').Warning} Warning
 * @typedef {import('./structureChanges.mjs').Plan} Plan
 * @typedef {{ found: boolean, same: boolean, assigns: boolean, string: boolean, collates: boolean }} TypeFacts what the server says of a type
 *   the person typed: whether it knows it, whether it is the column's own (but for its length), whether it takes the
 *   column's values by itself, whether it is a text type, and whether it has collations
 * @typedef {{ server: string, begin(): Promise<void>, rollback(): Promise<unknown>, run(sql: string, o: { readOnly: boolean, timeoutMs: number, maxRows: number, values?: unknown[] }): Promise<{ rows: any[][] }> }} Conn
 */

const ROWS = 5000
/** @param {string} name */
const q = (name) => quoteName('postgres', name)
/** A string as a literal (standard_conforming_strings is on while the statements run). @param {string} s */
const literal = (s) => `'${s.split("'").join("''")}'`
/** @param {string} server 170012 for 17.12 */
export const versionOf = (server) => {
  const m = /(\d+)(?:\.(\d+))?/.exec(server)
  return m === null ? 0 : Number(m[1]) * 10_000 + Number(m[2] ?? 0)
}
/** The columns of the table `rel` numbered in the array `keys`, in its order. @param {string} keys @param {string} rel */
const columnsOf = (keys, rel) => `ARRAY(SELECT a.attname::text FROM unnest(${keys}) WITH ORDINALITY u(n, o) JOIN pg_attribute a ON a.attrelid = ${rel} AND a.attnum = u.n ORDER BY u.o)`

const Q = {
  table: `-- structure: table
SELECT c.oid::text, c.relkind::text, c.relispartition, EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid OR i.inhparent = c.oid),
  CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END, obj_description(c.oid, 'pg_class'), format('%I.%I', n.nspname, c.relname),
  (SELECT pg_encoding_to_char(d.encoding) FROM pg_database d WHERE d.datname = current_database()), (SELECT d.datcollate::text FROM pg_database d WHERE d.datname = current_database())
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`,
  // A type change puts back the type's own storage and compression: a column with another keeps its type. Its statistics
  // target and options stay (measured on 17)
  columns: `-- structure: columns
SELECT a.attname::text, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(ad.adbin, ad.adrelid), a.attidentity::text, a.attgenerated::text,
  (SELECT CASE WHEN pg_collation_is_visible(co.oid) THEN quote_ident(co.collname) ELSE format('%I.%I', cn.nspname, co.collname) END FROM pg_collation co JOIN pg_namespace cn ON cn.oid = co.collnamespace
    WHERE co.oid = a.attcollation AND a.attcollation <> t.typcollation), col_description(a.attrelid, a.attnum),
  (a.attstorage <> t.typstorage OR COALESCE(to_jsonb(a) ->> 'attcompression', '') <> ''),
  ARRAY(SELECT DISTINCT u.attname::text FROM pg_depend d JOIN pg_attribute u ON u.attrelid = d.refobjid AND u.attnum = d.refobjsubid
    WHERE a.attgenerated <> '' AND d.classid = 'pg_attrdef'::regclass AND d.objid = ad.oid AND d.refclassid = 'pg_class'::regclass AND d.refobjid = a.attrelid AND d.refobjsubid NOT IN (0, a.attnum)),
  quote_ident(a.attname)
FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
  constraints: `-- structure: constraints
SELECT k.conname::text, k.contype::text, pg_get_constraintdef(k.oid), ${columnsOf('k.conkey', 'k.conrelid')}, rn.nspname::text, rc.relname::text, ${columnsOf('k.confkey', 'k.confrelid')},
  k.confdeltype::text, k.confupdtype::text, CASE WHEN k.confrelid <> 0 THEN k.confrelid::regclass::text END, obj_description(k.oid, 'pg_constraint') IS NOT NULL,
  ARRAY(SELECT quote_ident(x) FROM unnest(${columnsOf('k.confkey', 'k.confrelid')}) WITH ORDINALITY v(x, o) ORDER BY o)
FROM pg_constraint k LEFT JOIN pg_class rc ON rc.oid = k.confrelid LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
WHERE k.conrelid = $1::oid AND k.contype IN ('p', 'u', 'c', 'x', 'f') ORDER BY k.conname`,
  indexes: `-- structure: indexes
SELECT ic.relname::text, pg_get_indexdef(i.indexrelid), am.amname::text, i.indisunique, k.contype::text,
  ARRAY(SELECT a.attname::text FROM generate_series(0, i.indnkeyatts - 1) g LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[g] ORDER BY g),
  ARRAY(SELECT (i.indoption[g] & 1) = 1 FROM generate_series(0, i.indnkeyatts - 1) g ORDER BY g),
  ic.reltablespace <> 0 OR obj_description(i.indexrelid, 'pg_class') IS NOT NULL OR i.indisclustered OR i.indisreplident OR NOT i.indisvalid
    OR EXISTS (SELECT 1 FROM pg_attribute s WHERE s.attrelid = i.indexrelid AND COALESCE(s.attstattarget, -1) >= 0),
  ARRAY(SELECT DISTINCT a.attname::text FROM pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
    WHERE d.classid = 'pg_class'::regclass AND d.objid = i.indexrelid AND d.refclassid = 'pg_class'::regclass AND d.refobjid = i.indrelid AND d.refobjsubid > 0),
  quote_ident(ic.relname), k.conname::text
FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_am am ON am.oid = ic.relam
  LEFT JOIN pg_constraint k ON k.conindid = i.indexrelid AND k.conrelid = i.indrelid AND k.contype IN ('p', 'u', 'x')
WHERE i.indrelid = $1::oid ORDER BY ic.relname`,
  types: `-- structure: types
SELECT to_regtype(w.t) IS NOT NULL, to_regtype(w.t)::oid = a.atttypid, EXISTS (SELECT 1 FROM pg_cast k WHERE k.castsource = a.atttypid AND k.casttarget = to_regtype(w.t)::oid AND k.castcontext IN ('i', 'a')),
  t.typcategory::text = 'S', COALESCE(t.typcollation, 0) <> 0
FROM unnest($1::text[], $2::text[]) WITH ORDINALITY w(t, c, o) LEFT JOIN pg_type t ON t.oid = to_regtype(w.t)::oid
  LEFT JOIN pg_attribute a ON a.attrelid = to_regclass($3)::oid AND a.attname = w.c AND NOT a.attisdropped ORDER BY w.o`,
  own: `-- structure: own types
SELECT format_type(t.oid, NULL) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace LEFT JOIN pg_class c ON c.oid = t.typrelid
WHERE n.nspname !~ '^pg_|^information_schema$' AND t.typcategory <> 'A' AND t.typtype <> 'p' AND (c.oid IS NULL OR c.relkind = 'c') ORDER BY 1`,
  collations: `-- structure: collations
SELECT DISTINCT CASE WHEN pg_collation_is_visible(c.oid) THEN quote_ident(c.collname) ELSE format('%I.%I', n.nspname, c.collname) END AS name
FROM pg_collation c JOIN pg_namespace n ON n.oid = c.collnamespace JOIN pg_database d ON d.datname = current_database() WHERE c.collencoding IN (-1, d.encoding) AND c.collname <> 'default' ORDER BY name`,
  database: `-- structure: database
SELECT pg_encoding_to_char(d.encoding), d.datcollate::text FROM pg_database d WHERE d.datname = current_database()`
}
/** @type {Record<string, string>} */
const ACTIONS = { a: 'NO ACTION', r: 'RESTRICT', c: 'CASCADE', n: 'SET NULL', d: 'SET DEFAULT' }

/**
 * Reads under the search_path the table's changes run under, in a transaction of its own; in the change's, which has set
 * it already, when that holds the table's lock.
 * @template T
 * @param {Conn} conn
 * @param {{ database: string, timeoutMs(): number, locked?: boolean }} o
 * @param {(read: (sql: string, values: unknown[]) => Promise<any[][]>) => Promise<T>} work
 * @returns {Promise<T>}
 */
async function reading(conn, o, work) {
  /** @param {string} sql @param {unknown[]} values */
  const read = async (sql, values) => (await conn.run(sql, { readOnly: false, timeoutMs: o.timeoutMs(), maxRows: ROWS, values })).rows
  if (o.locked === true) return work(read)
  await conn.begin()
  try {
    await read('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY', [])
    for (const s of settingsPostgres(o.database)) await read(s, [])
    return await work(read)
  } finally {
    await conn.rollback().catch(() => {})
  }
}
/** What a transaction that reads or changes a table of `schema` sets first: strings and names then mean there what they
 *  mean here. @param {string} schema */
export const settingsPostgres = (schema) => ['SET LOCAL standard_conforming_strings TO on', `SET LOCAL search_path TO ${[...new Set([schema, 'public'])].map(q).join(', ')}`]

/**
 * @param {Conn} conn
 * @param {{ database: string, table: string, timeoutMs(): number, locked?: boolean }} o `database` is the schema
 * @returns {Promise<{ table: Table, revision: string, dirty: boolean }>}
 */
export async function readPostgres(conn, o) {
  const read = await reading(conn, o, async (ask) => {
    const [facts] = await ask(Q.table, [o.database, o.table])
    if (facts === undefined) throw new Refused('no-table', o.table)
    if (!['r', 'p'].includes(facts[1])) throw new Refused('not-table', o.table)
    const oid = [facts[0]]
    return { facts, columns: await ask(Q.columns, oid), constraints: await ask(Q.constraints, oid), indexes: await ask(Q.indexes, oid) }
  })
  const { facts } = read
  const quoted = new Map(read.columns.map((r) => [r[0], r[10]]))
  /** The names as the server writes a list of them. @param {string[]} names */
  const list = (names) => names.map((n) => quoted.get(n)).join(', ')
  /** @type {Table['columns']} */
  const columns = read.columns.map((r) => ({
    name: r[0],
    type: r[1],
    notNull: r[2] === true,
    default: r[5] === '' ? (r[3] ?? null) : null,
    identity: r[4] === 'a' ? 'always' : r[4] === 'd' ? 'default' : null,
    generated: r[5] === '' ? null : { expression: String(r[3] ?? ''), stored: r[5] === 's' },
    collation: r[6] ?? null,
    comment: r[7] ?? '',
    typeLocked: r[8] === true,
    uses: r[9] ?? [],
    locked: false,
    text: ''
  }))
  /** @type {Table['primary']} */
  let primary = null
  /** @type {Table['indexes']} */
  const indexes = []
  for (const r of read.indexes) {
    const names = /** @type {Array<string | null>} */ (r[5])
    const desc = /** @type {boolean[]} */ (r[6])
    const whole = names.every((n) => n !== null)
    const parts = whole ? names.map((n, i) => ({ name: /** @type {string} */ (n), length: null, desc: desc[i] })) : []
    const built = `CREATE ${r[3] ? 'UNIQUE ' : ''}INDEX ${r[9]} ON ${facts[6]} USING ${r[2]} (${parts.map((p) => `${quoted.get(p.name)}${p.desc ? ' DESC' : ''}`).join(', ')})`
    const constraint = r[10] === null ? undefined : read.constraints.find((k) => k[0] === r[10])
    const words = r[4] === 'p' ? 'PRIMARY KEY' : r[4] === 'u' ? 'UNIQUE' : ''
    const locked = !whole || r[1] !== built || r[7] === true || (constraint !== undefined && (constraint[2] !== `${words} (${list(parts.map((p) => p.name))})` || constraint[10] === true))
    const text = constraint?.[2] ?? r[1]
    if (r[4] === 'p') primary = { name: r[10], columns: constraint?.[3].map((/** @type {string} */ name) => ({ name, length: null, desc: false })) ?? parts, locked, text }
    else indexes.push({ name: r[10] ?? r[0], kind: r[10] !== null ? 'constraint' : r[3] ? 'unique' : 'index', method: r[2], columns: parts, uses: locked ? [...new Set([...r[8], ...(constraint?.[3] ?? [])])] : [], locked, text })
  }
  /** @type {Table['foreign']} */
  const foreign = read.constraints
    .filter((k) => k[1] === 'f')
    .map((k) => {
      const onDelete = ACTIONS[k[7]] ?? 'NO ACTION'
      const onUpdate = ACTIONS[k[8]] ?? 'NO ACTION'
      const built = `FOREIGN KEY (${list(k[3])}) REFERENCES ${k[9]}(${k[11].join(', ')})${onUpdate === 'NO ACTION' ? '' : ` ON UPDATE ${onUpdate}`}${onDelete === 'NO ACTION' ? '' : ` ON DELETE ${onDelete}`}`
      return { name: k[0], columns: k[3], database: k[4] === o.database ? null : k[4], table: k[5], references: k[6], onDelete, onUpdate, locked: k[2] !== built || k[10] === true, text: k[2] }
    })
  const checks = read.constraints.filter((k) => k[1] === 'c').map((k) => ({ name: k[0], columns: k[3], text: k[2] }))
  const readOnly = isSystem('postgres', o.database) ? 'system' : facts[1] === 'p' ? 'partitioned' : facts[2] === true ? 'partition' : facts[3] === true ? 'inherited' : null
  const shape = { columns, primary, indexes, foreign, checks, comment: facts[5] ?? '' }
  /** @type {Table} */
  const table = { kind: 'postgres', database: o.database, name: o.table, server: conn.server, ...shape, encoding: facts[7] ?? null, collation: facts[8] ?? null, rows: facts[4] === null || facts[4] === undefined ? null : Number(facts[4]), readOnly, triggers: [], views: null }
  // The table's oid too: one dropped and made again alike is another table
  return { table, revision: createHash('sha256').update(JSON.stringify([facts[0], readOnly, shape])).digest('hex').slice(0, 32), dirty: false }
}

/**
 * What the server says of the types the changes name, by the column's place in the target.
 * @param {Conn} conn
 * @param {Table} table
 * @param {Target} target
 * @param {() => number} timeoutMs
 * @returns {Promise<Map<TargetColumn, TypeFacts>>}
 */
export async function typesOf(conn, table, target, timeoutMs) {
  const asked = target.columns.filter((c) => !c.drop && (c.was === null || c.changed.includes('type') || c.changed.includes('collation')))
  // One piece of SQL first: to_regtype reads past a comment, and the statement would not
  for (const c of asked) typeText(c)
  if (asked.length === 0) return new Map()
  const rows = await reading(conn, { database: table.database, timeoutMs }, (ask) =>
    ask(Q.types, [asked.map((c) => c.type.trim()), asked.map((c) => c.was?.name ?? null), `${q(table.database)}.${q(table.name)}`]).catch((e) => {
      // Before 16 a type that cannot be read is an error, not a null
      throw /type|syntax|schema/i.test(String(e?.message)) ? new Refused('bad-type', e.message) : e
    })
  )
  return new Map(asked.map((c, i) => [c, { found: rows[i]?.[0] === true, same: rows[i]?.[1] === true, assigns: rows[i]?.[2] === true, string: rows[i]?.[3] === true, collates: rows[i]?.[4] === true }]))
}

/**
 * The types made in this database, its collations, and its encoding.
 * @param {Conn} conn
 * @param {{ database: string, timeoutMs(): number }} o
 */
export const choicesPostgres = (conn, o) =>
  reading(conn, o, async (ask) => {
    const types = (await ask(Q.own, [])).map((r) => String(r[0]))
    const collations = (await ask(Q.collations, [])).map((r) => ({ name: String(r[0]), charset: null }))
    const [own] = await ask(Q.database, [])
    return { version: versionOf(conn.server), charsets: /** @type {Array<{ name: string, collation: string }>} */ ([]), collations, types, defaults: { charset: null, collation: own?.[1] ?? null, encoding: own?.[0] ?? null } }
  })

// ---- Planning

/** The type as typed, if it is one piece. @param {TargetColumn} c */
function typeText(c) {
  try {
    safeText('postgres', c.type)
  } catch {
    throw new Refused('bad-type', `${c.name}: ${c.type.slice(0, 200)}`)
  }
  return c.type.trim()
}
/** @type {Record<string, string>} */
const SHORT = {
  int: 'integer', int4: 'integer', int2: 'smallint', int8: 'bigint', decimal: 'numeric', float4: 'real', float8: 'double precision', float: 'double precision', bool: 'boolean',
  varchar: 'character varying', char: 'character', bpchar: 'character', varbit: 'bit varying', timestamptz: 'timestamp with time zone', timestamp: 'timestamp without time zone', timetz: 'time with time zone', time: 'time without time zone'
}
/** A type's name and numbers, its short names read as the server writes them. @param {string} text */
function parsed(text) {
  const m = /^([a-z_][a-z0-9_ ]*?)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?(\s+with(?:out)? time zone)?$/i.exec(text.trim())
  if (m === null) return { base: text.trim(), args: /** @type {number[]} */ ([]) }
  const name = m[1].toLowerCase().replace(/\s+/g, ' ') + (m[4]?.toLowerCase().replace(/\s+/g, ' ') ?? '')
  return { base: SHORT[name] ?? name, args: [m[2], m[3]].filter((x) => x !== undefined).map(Number) }
}
/** Whether two types are one, however written. @param {string} a @param {string} b */
export const sameType = (a, b) => JSON.stringify(parsed(a)) === JSON.stringify(parsed(b))
const INTS = ['smallint', 'integer', 'bigint']

/** Whether every value of `a` stays as it is in `b`; a numeric is rounded and a time dropped without an error. @param {string} a @param {string} b */
export function widens(a, b) {
  const from = parsed(a)
  const to = parsed(b)
  if (sameType(a, b)) return true
  if (INTS.includes(from.base)) return INTS.includes(to.base) ? INTS.indexOf(to.base) > INTS.indexOf(from.base) : to.base === 'numeric' && to.args.length === 0
  if (from.base === 'numeric' && to.base === 'numeric') {
    if (to.args.length === 0) return true
    const [p, s = 0] = from.args
    const [p2, s2 = 0] = to.args
    return from.args.length > 0 && s2 >= s && p2 - s2 >= p - s
  }
  if (from.base === 'real' && to.base === 'double precision') return true
  if (from.base === 'character varying' || from.base === 'text') {
    if (to.base === 'text' || (to.base === 'character varying' && to.args.length === 0)) return true
    return from.base === to.base && from.args.length > 0 && to.args[0] >= from.args[0]
  }
  if (from.base === 'date') return to.base === 'timestamp without time zone'
  if (from.base === to.base && /^(?:timestamp|time) with/.test(from.base)) return to.args.length === 0 || (from.args.length > 0 && to.args[0] >= from.args[0])
  return false
}

const IDENT = '(?:"(?:[^"\\0]|"")+"|[a-z_][a-z0-9_$]*)'
const COLLATION = new RegExp(`^${IDENT}(?:\\.${IDENT})?$`)
/** @param {string} c */
const collate = (c) => {
  if (!COLLATION.test(c)) throw new Refused('bad-input', `the collation is not a name a server has: ${c.slice(0, 80)}`)
  return ` COLLATE ${c}`
}
/** A default as the statement takes it: a plain value as it is, anything else in brackets. @param {string} text */
function defaultOf(text) {
  safeText('postgres', text)
  const t = text.trim()
  if (/^[-+]?\d+(?:\.\d*)?(?:[eE][-+]?\d+)?$|^(?:true|false|current_timestamp|current_date)$|^'(?:[^'\\]|'')*'$|^[a-z_]+\(\)$/i.test(t)) return t
  return `(${t})`
}
/** @param {string | null} text */
const hasDefault = (text) => text !== null && text.trim() !== '' && !/^null$/i.test(text.trim())
/** @param {{ expression: string, stored: boolean }} g @param {number} version */
function generated(g, version) {
  safeText('postgres', g.expression)
  if (!g.stored && version < 180_000) throw new Refused('virtual', g.expression.slice(0, 80))
  return ` GENERATED ALWAYS AS (${g.expression.trim()}) ${g.stored ? 'STORED' : 'VIRTUAL'}`
}
/** @param {'always' | 'default'} i */
const identityWords = (i) => `GENERATED ${i === 'always' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`

/**
 * @param {Table} table as read
 * @param {Target} target
 * @param {Map<TargetColumn, TypeFacts>} types of the columns new or changed in type (typesOf)
 * @returns {Plan}
 */
export function planPostgres(table, target, types) {
  const version = versionOf(table.server)
  const at = (/** @type {string} */ name) => `${q(table.database)}.${q(name)}`
  const here = at(table.name)
  /** @type {string[]} */
  const statements = []
  /** @param {string[]} list */
  const alter = (list) => {
    if (list.length > 0) statements.push(`ALTER TABLE ${here}\n${list.map((c) => `  ${c}`).join(',\n')}`)
  }
  const kept = target.columns.filter((c) => !c.drop)
  for (const c of kept) {
    const facts = types.get(c)
    if (facts !== undefined && !facts.found) throw new Refused('bad-type', `${c.name}: ${c.type.slice(0, 200)}`)
    if (c.identity && c.generated !== null) throw new Refused('bad-input', `${c.name}: an identity column has no expression`)
  }
  /** @param {TargetColumn} c */
  const definition = (c) => {
    const g = c.generated === null ? '' : generated(c.generated, version)
    const own = c.generated !== null || c.identity || !hasDefault(c.default) ? '' : ` DEFAULT ${defaultOf(/** @type {string} */ (c.default))}`
    return `${q(c.name)} ${typeText(c)}${c.collation && types.get(c)?.collates ? collate(c.collation) : ''}${g}${c.identity ? ` ${identityWords(c.identity)}` : ''}${c.notNull ? ' NOT NULL' : ''}${own}`
  }
  const columns = (/** @type {string[]} */ names) => names.map(q).join(', ')
  const primaryText = () => {
    const p = /** @type {NonNullable<Target['primary']>} */ (target.primary)
    return `${p.name !== null ? `CONSTRAINT ${q(p.name)} ` : ''}PRIMARY KEY (${columns(p.columns.map((x) => x.name))})`
  }
  const uniqueText = (/** @type {TargetIndex} */ i) => `CONSTRAINT ${q(i.name)} UNIQUE (${columns(i.columns.map((p) => p.name))})`
  const foreignText = (/** @type {TargetForeign} */ f) =>
    `CONSTRAINT ${q(f.name)} FOREIGN KEY (${columns(f.columns)}) REFERENCES ${q(f.database ?? table.database)}.${q(f.table)} (${columns(f.references)}) ON DELETE ${f.onDelete} ON UPDATE ${f.onUpdate}`
  const indexText = (/** @type {TargetIndex} */ i, /** @type {string} */ on) =>
    `CREATE ${i.kind === 'unique' ? 'UNIQUE ' : ''}INDEX ${q(i.name)} ON ${on} USING ${i.method ?? 'btree'} (${i.columns.map((p) => q(p.name) + (p.desc ? ' DESC' : '')).join(', ')})`
  const comments = (/** @type {string} */ on) => {
    if (target.create ? target.comment !== '' : target.changed.includes('comment')) statements.push(`COMMENT ON TABLE ${on} IS ${target.comment === '' ? 'NULL' : literal(target.comment)}`)
    for (const c of kept) if (c.was === null ? c.comment !== '' : c.changed.includes('comment')) statements.push(`COMMENT ON COLUMN ${on}.${q(c.name)} IS ${c.comment === '' ? 'NULL' : literal(c.comment)}`)
  }

  if (target.create) {
    const lines = [...kept.map(definition), ...(target.primary !== null ? [primaryText()] : []), ...target.indexes.filter((i) => i.kind === 'constraint').map(uniqueText), ...target.foreign.map(foreignText)]
    statements.push(`CREATE TABLE ${at(target.name)} (\n${lines.map((l) => `  ${l}`).join(',\n')}\n)`)
    for (const i of target.indexes) if (i.kind !== 'constraint') statements.push(indexText(i, at(target.name)))
    comments(at(target.name))
    return { statements, warnings: [] }
  }

  for (const c of target.columns) if (c.drop) {
    const built = kept.filter((g) => g.was !== null && (g.was.uses ?? []).includes(c.name))
    if (built.length > 0) throw new Refused('generated-uses', `${c.name}: ${built.map((g) => g.was?.name).join(', ')}`)
  }

  // What goes, first: an index made again under its own name needs the name free
  /** @param {TargetIndex} i */
  const renamed = (i) => i.was !== null && !i.drop && i.changed.length === 1 && i.changed[0] === 'name'
  const madeIndexes = target.indexes.filter((i) => !i.drop && (i.was === null || (i.changed.length > 0 && !renamed(i))))
  const goneIndexes = target.indexes.filter((i) => i.was !== null && (i.drop || madeIndexes.includes(i)))
  const onlyName = (/** @type {TargetForeign} */ f) => f.was !== null && !f.drop && f.changed.length === 1 && f.changed[0] === 'name'
  const madeKeys = target.foreign.filter((f) => !f.drop && (f.was === null || (f.changed.length > 0 && !onlyName(f))))
  // Before the indexes: one to the table itself may stand on one
  const goneKeys = target.foreign.flatMap((f) => (f.was !== null && (f.drop || madeKeys.includes(f)) ? [`DROP CONSTRAINT ${q(f.was.name)}`] : []))
  const apart = goneIndexes.filter((i) => i.was?.kind !== 'constraint')
  if (apart.length > 0) alter(goneKeys)
  for (const i of apart) statements.push(`DROP INDEX ${q(table.database)}.${q(/** @type {any} */ (i.was).name)}`)
  alter([
    ...(apart.length > 0 ? [] : goneKeys),
    ...(target.primaryChanged && table.primary !== null ? [`DROP CONSTRAINT ${q(table.primary.name ?? '')}`] : []),
    ...goneIndexes.flatMap((i) => (i.was?.kind === 'constraint' ? [`DROP CONSTRAINT ${q(i.was.name)}`] : [])),
    // A generated column before the ones it is built on
    ...target.columns.filter((c) => c.drop).sort((x, y) => Number(y.generated !== null) - Number(x.generated !== null)).map((c) => `DROP COLUMN ${q(c.name)}`)
  ])

  // Names, one at a time: one onto a name another column still has waits for that one to move
  let waiting = kept.flatMap((c) => (c.was !== null && c.changed.includes('name') ? [{ from: c.was.name, to: c.name }] : []))
  while (waiting.length > 0) {
    const free = waiting.filter((w) => !waiting.some((x) => x.from === w.to))
    if (free.length === 0) throw new Refused('swap', waiting.map((w) => w.from).join(', '))
    for (const w of free) statements.push(`ALTER TABLE ${here} RENAME COLUMN ${q(w.from)} TO ${q(w.to)}`)
    waiting = waiting.filter((w) => !free.includes(w))
  }
  for (const i of target.indexes) if (i.was !== null && renamed(i)) statements.push(i.kind === 'constraint' ? `ALTER TABLE ${here} RENAME CONSTRAINT ${q(i.was.name)} TO ${q(i.name)}` : `ALTER INDEX ${q(table.database)}.${q(i.was.name)} RENAME TO ${q(i.name)}`)
  for (const f of target.foreign) if (f.was !== null && onlyName(f)) statements.push(`ALTER TABLE ${here} RENAME CONSTRAINT ${q(f.was.name)} TO ${q(f.name)}`)

  /** @type {Warning[]} */
  const warnings = []
  /** @type {string[]} */
  const main = []
  /** @type {string[]} */
  const counters = []
  for (const c of kept) {
    if (c.was === null) {
      main.push(`ADD COLUMN ${definition(c)}`)
      continue
    }
    const was = c.was
    const one = `ALTER COLUMN ${q(c.name)} `
    const facts = types.get(c)
    const retyped = (c.changed.includes('type') && !sameType(was.type, c.type)) || c.changed.includes('collation')
    const had = hasDefault(was.default)
    if (was.generated !== null && c.generated === null) main.push(`${one}DROP EXPRESSION`)
    if (was.identity && !c.identity) main.push(`${one}DROP IDENTITY`)
    const again = hasDefault(c.default) && c.generated === null && !c.identity && (retyped || c.changed.includes('default'))
    if (had && (retyped || c.identity || (c.changed.includes('default') && !hasDefault(c.default)))) main.push(`${one}DROP DEFAULT`)
    if (retyped) {
      // The server's own way where it has one: it refuses a value that does not fit, and USING would cut it
      const using = facts !== undefined && !facts.same && !facts.assigns && !facts.string
      main.push(`${one}TYPE ${typeText(c)}${c.collation && facts?.collates ? collate(c.collation) : ''}${using ? ` USING ${q(c.name)}::${typeText(c)}` : ''}`)
      if (using) warnings.push({ code: 'using', column: was.name, from: was.type, to: c.type.trim() })
      else if (!widens(was.type, c.type)) warnings.push({ code: 'type', column: was.name, from: was.type, to: c.type.trim() })
    }
    if (again) main.push(`${one}SET DEFAULT ${defaultOf(/** @type {string} */ (c.default))}`)
    if (c.changed.includes('notNull')) {
      main.push(`${one}${c.notNull ? 'SET' : 'DROP'} NOT NULL`)
      if (c.notNull) warnings.push({ code: 'not-null', column: was.name })
    }
    if (c.identity && c.identity !== was.identity) {
      if (was.identity) main.push(`${one}SET GENERATED ${c.identity === 'always' ? 'ALWAYS' : 'BY DEFAULT'}`)
      else {
        main.push(`${one}ADD ${identityWords(c.identity)}`)
        // Its counter starts at 1: past the highest value there, so the next row does not repeat one. Found as the
        // identity's own: a serial's sequence stays the column's, and pg_get_serial_sequence answers that one
        counters.push(
          [
            `SELECT setval(d.objid::regclass, GREATEST((SELECT COALESCE(MAX(${q(c.name)}), 0) FROM ${here}), 0) + 1, false)`,
            'FROM pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid',
            `WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'i' AND d.refobjid = ${literal(here)}::regclass AND a.attname = ${literal(c.name)}`
          ].join('\n')
        )
      }
    }
    if (c.generated !== null && c.changed.includes('generated')) {
      if (version < 170_000) throw new Refused('generated', was.name)
      safeText('postgres', c.generated.expression)
      main.push(`${one}SET EXPRESSION AS (${c.generated.expression.trim()})`)
    }
  }
  if (target.primaryChanged && target.primary !== null) main.push(`ADD ${primaryText()}`)
  for (const i of madeIndexes) if (i.kind === 'constraint') main.push(`ADD ${uniqueText(i)}`)
  alter(main)
  for (const i of madeIndexes) if (i.kind !== 'constraint') statements.push(indexText(i, here))
  // After the keys and indexes they may point at
  alter(madeKeys.map((f) => `ADD ${foreignText(f)}`))
  statements.push(...counters)
  comments(here)
  if (target.changed.includes('name')) statements.push(`ALTER TABLE ${here} RENAME TO ${q(target.name)}`)
  if (statements.length === 0) throw new Refused('nothing', table.name)

  /** @type {Warning[]} */
  const drops = target.columns.flatMap((c) =>
    c.drop && c.was !== null
      ? [{
          code: 'drop-column',
          column: c.was.name,
          indexes: target.indexes.filter((i) => i.gone && (i.was?.columns.some((p) => p.name === c.was?.name) || i.was?.uses.includes(c.was?.name ?? ''))).map((i) => i.name),
          foreign: target.foreign.filter((f) => f.gone && (f.was?.columns.includes(c.was?.name ?? '') || (f.self && f.was?.references.includes(c.was?.name ?? '')))).map((f) => f.name),
          checks: table.checks.filter((k) => k.columns.includes(c.was?.name ?? '')).map((k) => k.name)
        }]
      : []
  )
  if (target.primaryChanged) warnings.push({ code: 'primary', from: table.primary?.columns.map((p) => p.name) ?? [], to: target.primary?.columns.map((p) => p.name) ?? [] })
  for (const i of madeIndexes) if (i.kind !== 'index' && (i.was === null || i.was.kind === 'index' || i.changed.includes('columns'))) warnings.push({ code: 'unique', name: i.name, columns: i.columns.map((p) => p.name) })
  return { statements, warnings: [...drops, ...warnings, { code: 'postgres-together' }] }
}
