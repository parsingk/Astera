// @ts-check
// A PostgreSQL schema's structure assembled from the catalog (schema export and import design, "Export", PostgreSQL, and
// the plan's calls 5 and 6): no pg_dump is needed. The reads run in one read-only transaction with an empty search_path,
// so every name the server's own pg_get_*def functions and format('%I') write comes qualified and quoted as pg_dump
// writes it. The file: the schema (CREATE SCHEMA IF NOT EXISTS) and check_function_bodies off; enums, domains and
// composite types; sequences no identity column owns; functions that depend on no table or view of the schema (a
// column default may call one); the domains' checks (one may call those functions); tables with their columns,
// primary key, unique, check and exclusion constraints;
// ALTER SEQUENCE … OWNED BY; foreign keys after every table (one to a table not exported written as a comment);
// indexes; views, materialized views (WITH NO DATA) and the remaining functions in the order they depend on each other;
// materialized views' indexes; triggers; comments. What the catalog holds that this does not export is named in the
// header. Each read's first line names it (`-- export: <key>`), which the tests answer by.
import { sqlFile } from './importPlan.mjs'
import { byName } from './exportMysql.mjs'

const ROWS = 100_001
/** An object an extension made is the extension's: never exported. @param {string} cls @param {string} oid */
const notExtension = (cls, oid) => `NOT EXISTS (SELECT 1 FROM pg_depend x WHERE x.classid = '${cls}'::regclass AND x.objid = ${oid} AND x.deptype = 'e')`
/** A COMMENT ON statement, or NULL when the object has none. @param {string} what @param {string} name SQL giving the quoted name @param {string} description SQL giving the comment */
const commentOn = (what, name, description) => `CASE WHEN ${description} IS NOT NULL THEN format('COMMENT ON ${what} %s IS %L', ${name}, ${description}) END`
const SEQ_OPTIONS = "format('INCREMENT BY %s MINVALUE %s MAXVALUE %s START WITH %s CACHE %s', s.seqincrement, s.seqmin, s.seqmax, s.seqstart, s.seqcache) || CASE WHEN s.seqcycle THEN ' CYCLE' ELSE ' NO CYCLE' END"
/** A COLLATE clause when the collation is not the type's own. @param {string} col @param {string} typ */
const COLLATE = (col, typ) => `CASE WHEN ${col} <> 0 AND ${col} <> ${typ} THEN format(' COLLATE %I.%I', cn.nspname, co.collname) ELSE '' END`

const Q = {
  schema: `-- export: schema
SELECT quote_ident(n.nspname), ${commentOn('SCHEMA', 'quote_ident(n.nspname)', "obj_description(n.oid, 'pg_namespace')")}
FROM pg_namespace n WHERE n.nspname = $1`,
  extensions: `-- export: extensions
SELECT format('CREATE EXTENSION IF NOT EXISTS %I WITH SCHEMA %I', e.extname, n.nspname)
FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname <> 'plpgsql' AND $1::text IS NOT NULL ORDER BY e.extname`,
  enums: `-- export: enums
SELECT t.typname, format('CREATE TYPE %I.%I AS ENUM (%s)', n.nspname, t.typname, string_agg(quote_literal(e.enumlabel), ', ' ORDER BY e.enumsortorder)),
  ${commentOn('TYPE', "format('%I.%I', n.nspname, t.typname)", "obj_description(t.oid, 'pg_type')")}
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_enum e ON e.enumtypid = t.oid
WHERE n.nspname = $1 AND ${notExtension('pg_type', 't.oid')}
GROUP BY n.nspname, t.typname, t.oid ORDER BY t.typname`,
  domains: `-- export: domains
SELECT t.typname, format('CREATE DOMAIN %I.%I AS %s', n.nspname, t.typname, format_type(t.typbasetype, t.typtypmod))
  || ${COLLATE('t.typcollation', '(SELECT b.typcollation FROM pg_type b WHERE b.oid = t.typbasetype)')}
  || CASE WHEN t.typdefaultbin IS NOT NULL THEN ' DEFAULT ' || pg_get_expr(t.typdefaultbin, 0) ELSE '' END
  || CASE WHEN t.typnotnull THEN ' NOT NULL' ELSE '' END,
  ${commentOn('DOMAIN', "format('%I.%I', n.nspname, t.typname)", "obj_description(t.oid, 'pg_type')")},
  ARRAY(SELECT format('ALTER DOMAIN %I.%I ADD CONSTRAINT %I %s', n.nspname, t.typname, k.conname, pg_get_constraintdef(k.oid))
    FROM pg_constraint k WHERE k.contypid = t.oid AND k.contype = 'c' ORDER BY k.conname)
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace LEFT JOIN pg_collation co ON co.oid = t.typcollation LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace
WHERE n.nspname = $1 AND t.typtype = 'd' AND ${notExtension('pg_type', 't.oid')} ORDER BY t.typname`,
  composites: `-- export: composites
SELECT t.typname, format('CREATE TYPE %I.%I AS (%s)', n.nspname, t.typname, COALESCE((
    SELECT string_agg(format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod)) || ${COLLATE('a.attcollation', 'at.typcollation')}, ', ' ORDER BY a.attnum)
    FROM pg_attribute a JOIN pg_type at ON at.oid = a.atttypid LEFT JOIN pg_collation co ON co.oid = a.attcollation LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace
    WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped), '')),
  ${commentOn('TYPE', "format('%I.%I', n.nspname, t.typname)", "obj_description(t.oid, 'pg_type')")}
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_class c ON c.oid = t.typrelid
WHERE n.nspname = $1 AND t.typtype = 'c' AND c.relkind = 'c' AND ${notExtension('pg_type', 't.oid')} ORDER BY t.typname`,
  sequences: `-- export: sequences
SELECT c.relname, format('CREATE SEQUENCE %I.%I AS %s ', n.nspname, c.relname, format_type(s.seqtypid, NULL)) || ${SEQ_OPTIONS},
  (SELECT format('ALTER SEQUENCE %I.%I OWNED BY %I.%I.%I', n.nspname, c.relname, tn.nspname, tc.relname, a.attname)
     FROM pg_depend d JOIN pg_class tc ON tc.oid = d.refobjid JOIN pg_namespace tn ON tn.oid = tc.relnamespace JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
     WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'a' LIMIT 1),
  (SELECT tc.relname::text FROM pg_depend d JOIN pg_class tc ON tc.oid = d.refobjid
     WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'a' AND tc.relnamespace = n.oid LIMIT 1),
  ARRAY(SELECT DISTINCT rc.relname::text FROM pg_depend d JOIN pg_attrdef ad ON ad.oid = d.objid JOIN pg_class rc ON rc.oid = ad.adrelid
     WHERE d.classid = 'pg_attrdef'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid = c.oid AND rc.relnamespace = n.oid)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_sequence s ON s.seqrelid = c.oid
WHERE n.nspname = $1 AND c.relkind = 'S'
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('i', 'e'))
ORDER BY c.relname`,
  functions: `-- export: functions
SELECT p.oid::text, p.proname, pg_get_functiondef(p.oid), p.prokind,
  EXISTS (SELECT 1 FROM pg_depend d LEFT JOIN pg_type rt ON d.refclassid = 'pg_type'::regclass AND rt.oid = d.refobjid
    JOIN pg_class r ON r.oid = CASE WHEN d.refclassid = 'pg_class'::regclass THEN d.refobjid ELSE rt.typrelid END
    WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND r.relnamespace = n.oid AND r.relkind IN ('r', 'p', 'v', 'm', 'f')),
  ${commentOn("' || CASE p.prokind WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END || '", "format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))", "obj_description(p.oid, 'pg_proc')")}
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = $1 AND p.prokind IN ('f', 'p', 'w') AND ${notExtension('pg_proc', 'p.oid')}
ORDER BY p.proname, pg_get_function_identity_arguments(p.oid)`,
  tables: `-- export: tables
SELECT c.oid::text, c.relname, format('%I.%I', n.nspname, c.relname), c.relkind, c.relpersistence, c.relispartition,
  EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid), c.reltablespace <> 0, c.relrowsecurity,
  ${commentOn("' || CASE c.relkind WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END || '", "format('%I.%I', n.nspname, c.relname)", "obj_description(c.oid, 'pg_class')")}
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'f') AND ${notExtension('pg_class', 'c.oid')} ORDER BY c.relname`,
  columns: `-- export: columns
SELECT c.relname, format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod))
  || ${COLLATE('a.attcollation', 't.typcollation')}
  || CASE a.attgenerated WHEN 's' THEN ' GENERATED ALWAYS AS (' || pg_get_expr(ad.adbin, ad.adrelid) || ') STORED'
       WHEN 'v' THEN ' GENERATED ALWAYS AS (' || pg_get_expr(ad.adbin, ad.adrelid) || ') VIRTUAL' ELSE '' END
  || CASE WHEN a.attidentity IN ('a', 'd') THEN ' GENERATED ' || CASE a.attidentity WHEN 'a' THEN 'ALWAYS' ELSE 'BY DEFAULT' END || ' AS IDENTITY'
       || COALESCE((SELECT ' (' || ${SEQ_OPTIONS} || ')' FROM pg_depend d JOIN pg_sequence s ON s.seqrelid = d.objid
          WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid = c.oid AND d.refobjsubid = a.attnum AND d.deptype = 'i' LIMIT 1), '')
     ELSE '' END
  || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
  || CASE WHEN ad.adbin IS NOT NULL AND a.attgenerated = '' THEN ' DEFAULT ' || pg_get_expr(ad.adbin, ad.adrelid) ELSE '' END,
  ${commentOn('COLUMN', "format('%I.%I.%I', n.nspname, c.relname, a.attname)", 'col_description(c.oid, a.attnum)')}
FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_type t ON t.oid = a.atttypid
  LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
  LEFT JOIN pg_collation co ON co.oid = a.attcollation LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace
WHERE n.nspname = $1 AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped ORDER BY c.relname, a.attnum`,
  constraints: `-- export: constraints
SELECT c.relname, format('%I', k.conname), k.contype, pg_get_constraintdef(k.oid), rn.nspname::text, rc.relname::text
FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_class rc ON rc.oid = k.confrelid LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
WHERE n.nspname = $1 AND c.relkind = 'r' AND k.contype IN ('p', 'u', 'c', 'x', 'f') AND k.conislocal ORDER BY c.relname, k.conname`,
  indexes: `-- export: indexes
SELECT c.relname, pg_get_indexdef(i.indexrelid), c.relkind
FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relkind IN ('r', 'm')
  AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid AND k.contype IN ('p', 'u', 'x'))
ORDER BY c.relname, ic.relname`,
  views: `-- export: views
SELECT c.oid::text, c.relname, format('%I.%I', n.nspname, c.relname), c.relkind, pg_get_viewdef(c.oid), c.reloptions::text[],
  ${commentOn("' || CASE c.relkind WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END || '", "format('%I.%I', n.nspname, c.relname)", "obj_description(c.oid, 'pg_class')")}
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relkind IN ('v', 'm') AND ${notExtension('pg_class', 'c.oid')} ORDER BY c.relname`,
  deps: `-- export: deps
SELECT DISTINCT 'r' || r.ev_class::text, CASE WHEN d.refclassid = 'pg_class'::regclass THEN 'r' ELSE 'p' END || d.refobjid::text
FROM pg_rewrite r JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
  JOIN pg_class v ON v.oid = r.ev_class JOIN pg_namespace n ON n.oid = v.relnamespace
WHERE n.nspname = $1 AND v.relkind IN ('v', 'm') AND d.refobjid <> r.ev_class AND d.refclassid IN ('pg_class'::regclass, 'pg_proc'::regclass)
UNION
SELECT DISTINCT 'p' || p.oid::text, 'r' || (CASE WHEN d.refclassid = 'pg_class'::regclass THEN d.refobjid ELSE rt.typrelid END)::text
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_depend d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid
  LEFT JOIN pg_type rt ON d.refclassid = 'pg_type'::regclass AND rt.oid = d.refobjid
WHERE n.nspname = $1 AND (d.refclassid = 'pg_class'::regclass OR (d.refclassid = 'pg_type'::regclass AND rt.typrelid <> 0))`,
  triggers: `-- export: triggers
SELECT c.relname, pg_get_triggerdef(t.oid), t.tgfoid::text
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND NOT t.tgisinternal ORDER BY c.relname, t.tgname`,
  left: `-- export: left
SELECT
  (SELECT array_agg(p.proname::text ORDER BY p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.prokind = 'a' AND ${notExtension('pg_proc', 'p.oid')}),
  (SELECT array_agg(t.typname::text ORDER BY t.typname) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1 AND t.typtype = 'r' AND ${notExtension('pg_type', 't.oid')}),
  (SELECT array_agg(t.typname::text ORDER BY t.typname) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1 AND t.typtype = 'b' AND t.typcategory <> 'A' AND ${notExtension('pg_type', 't.oid')}),
  (SELECT array_agg(x ORDER BY x) FROM (
     SELECT pol.polname || ' on ' || c.relname AS x FROM pg_policy pol JOIN pg_class c ON c.oid = pol.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1
     UNION SELECT 'row security on ' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relrowsecurity AND NOT EXISTS (SELECT 1 FROM pg_policy pol WHERE pol.polrelid = c.oid)) q),
  (SELECT array_agg(s.stxname::text ORDER BY s.stxname) FROM pg_statistic_ext s JOIN pg_namespace n ON n.oid = s.stxnamespace WHERE n.nspname = $1),
  (SELECT array_agg(e.evtname::text ORDER BY e.evtname) FROM pg_event_trigger e),
  (SELECT array_agg(DISTINCT p.pubname::text) FROM pg_publication p WHERE p.puballtables OR EXISTS (
     SELECT 1 FROM pg_publication_rel pr JOIN pg_class c ON c.oid = pr.prrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE pr.prpubid = p.oid AND n.nspname = $1))`
}

/** @type {Record<string, string>} */
const LEFT_WORDS = {
  partitioned: 'partitioned tables',
  partition: 'partitions',
  inherited: 'tables that inherit from another',
  foreign: 'foreign tables',
  aggregate: 'aggregates',
  'range-type': 'range types',
  'base-type': 'base types',
  policy: 'row security policies',
  statistics: 'statistics objects',
  tablespace: 'tablespaces (these tables are made in the default one)',
  'event-trigger': 'event triggers',
  publication: 'publications'
}

/**
 * @param {{ begin(): Promise<void>, rollback(): Promise<unknown>, run(sql: string, o: { readOnly: boolean, timeoutMs: number, maxRows: number, values?: unknown[] }): Promise<{ rows: unknown[][], cut: boolean }> }} conn
 *   a connection of the export's own
 * @param {{ schema: string, tables: string[] | null, include: { views: boolean, routines: boolean, triggers: boolean }, server: string, at: string, timeoutMs(): number }} o
 * @returns {Promise<import('./exportMysql.mjs').Exported>}
 */
export async function exportPostgres(conn, o) {
  const left = () => {
    const t = o.timeoutMs()
    if (t <= 0) throw Object.assign(new Error('reading the structure took longer than its time limit'), { timeout: true })
    return t
  }
  /** @param {string} sql */
  const set = (sql) => conn.run(sql, { readOnly: false, timeoutMs: left(), maxRows: 2 })
  /** @param {keyof typeof Q} key */
  const read = async (key) => {
    const r = await conn.run(Q[key], { readOnly: false, timeoutMs: left(), maxRows: ROWS, values: [o.schema] })
    if (r.cut) throw new Error('the schema has more objects than an export reads')
    return r.rows
  }
  await conn.begin()
  try {
    await set('SET TRANSACTION READ ONLY')
    await set("SET LOCAL search_path = ''")
    return await assemble(read, o)
  } finally {
    await conn.rollback().catch(() => {})
  }
}

/**
 * @param {(key: keyof typeof Q) => Promise<unknown[][]>} read
 * @param {{ schema: string, tables: string[] | null, include: { views: boolean, routines: boolean, triggers: boolean }, server: string, at: string }} o
 * @returns {Promise<import('./exportMysql.mjs').Exported>}
 */
async function assemble(read, o) {
  /** @param {unknown} v */
  const str = (v) => (v === null || v === undefined ? null : String(v))
  /** @param {unknown} v @returns {string[]} */
  const list = (v) => (Array.isArray(v) ? v.map(String) : [])
  const schemaRow = (await read('schema'))[0]
  if (schemaRow === undefined) throw new Error(`there is no schema ${o.schema}`)
  const qschema = String(schemaRow[0])
  const extensions = (await read('extensions')).map((r) => String(r[0]))

  /** @type {Array<{ text: string, delimiter: string, kind: string }>} */
  const entries = [
    { text: `CREATE SCHEMA IF NOT EXISTS ${qschema}`, delimiter: ';', kind: 'CREATE SCHEMA' },
    { text: 'SET check_function_bodies = false', delimiter: ';', kind: 'SET' }
  ]
  /** @param {string} text @param {string} kind */
  const add = (text, kind) => entries.push({ text, delimiter: ';', kind })
  /** @type {string[]} comments, in the order the file gives them */
  const comments = []
  /** @type {string[]} ALTER SEQUENCE … OWNED BY, once the tables exist */
  const sequencesOwned = []
  /** @type {Array<[string, string]>} each column's comment, by its table */
  const columnComments = []
  /** @param {unknown} c */
  const comment = (c) => {
    if (c !== null && c !== undefined) comments.push(String(c))
  }
  comment(schemaRow[1])
  /** @type {Array<{ what: string, names: string[] }>} */
  const leftOut = []
  /** @param {string} what @param {string[]} names */
  const leave = (what, names) => {
    if (names.length > 0) leftOut.push({ what, names })
  }

  // Tables first in what is read, since the rest follows them
  const tableRows = (await read('tables')).map((r) => ({
    oid: String(r[0]),
    name: String(r[1]),
    qname: String(r[2]),
    relkind: String(r[3]),
    unlogged: r[4] === 'u',
    partition: r[5] === true,
    inherits: r[6] === true,
    tablespace: r[7] === true,
    comment: r[9]
  }))
  const plain = tableRows.filter((t) => t.relkind === 'r' && !t.partition && !t.inherits)
  const wanted = o.tables === null ? null : new Set(o.tables)
  const tables = plain.filter((t) => wanted === null || wanted.has(t.name)).sort((a, b) => byName(a.name, b.name))
  const chosen = new Set(tables.map((t) => t.name))
  const chosenOids = new Set(tables.map((t) => `r${t.oid}`))
  if (wanted === null) {
    leave('partitioned', tableRows.filter((t) => t.relkind === 'p').map((t) => t.name))
    leave('partition', tableRows.filter((t) => t.partition).map((t) => t.name))
    leave('inherited', tableRows.filter((t) => t.relkind === 'r' && t.inherits && !t.partition).map((t) => t.name))
    leave('foreign', tableRows.filter((t) => t.relkind === 'f').map((t) => t.name))
  }

  /** A domain's checks, added once the functions they may call are made. @type {string[]} */
  const domainChecks = []
  for (const key of /** @type {const} */ (['enums', 'domains', 'composites']))
    for (const r of await read(key)) {
      add(String(r[1]), key === 'domains' ? 'CREATE DOMAIN' : 'CREATE TYPE')
      comment(r[2])
      if (key === 'domains') domainChecks.push(...list(r[3]))
    }

  for (const r of await read('sequences')) {
    const owner = str(r[3])
    const usedBy = list(r[4])
    if (wanted !== null && !(owner !== null && chosen.has(owner)) && !usedBy.some((t) => chosen.has(t))) continue
    add(String(r[1]), 'CREATE SEQUENCE')
    if (r[2] !== null && owner !== null && chosen.has(owner)) sequencesOwned.push(String(r[2]))
  }

  // Triggers decide which functions go even with routines unchecked: the functions they run
  const triggerRows = o.include.triggers ? (await read('triggers')).filter((r) => chosen.has(String(r[0]))) : []
  const viewRows = o.include.views ? (await read('views')).map((r) => ({ oid: `r${String(r[0])}`, name: String(r[1]), qname: String(r[2]), relkind: String(r[3]), body: String(r[4]), options: list(r[5]), comment: r[6] })) : []
  const deps = (await read('deps')).map((r) => [String(r[0]), String(r[1])])
  /** @type {Map<string, string[]>} */
  const needs = new Map()
  for (const [a, b] of deps) needs.set(a, [...(needs.get(a) ?? []), b])
  const runFns = new Set(triggerRows.map((r) => `p${String(r[2])}`))
  const fnRows = (await read('functions'))
    .map((r) => ({ oid: `p${String(r[0])}`, name: String(r[1]), def: String(r[2]).trim(), kind: String(r[3]), onRelation: r[4] === true, comment: r[5] }))
    .filter((f) => o.include.routines || runFns.has(f.oid))

  const early = fnRows.filter((f) => !f.onRelation)
  for (const f of early) add(f.def, f.kind === 'p' ? 'CREATE PROCEDURE' : 'CREATE FUNCTION')
  for (const c of domainChecks) add(c, 'ALTER DOMAIN')

  // Columns and constraints, by table
  /** @type {Map<string, string[]>} */
  const columns = new Map()
  for (const r of await read('columns')) {
    const t = String(r[0])
    if (!chosen.has(t)) continue
    columns.set(t, [...(columns.get(t) ?? []), String(r[1])])
    if (r[2] !== null && r[2] !== undefined) columnComments.push([t, String(r[2])])
  }
  /** @type {Map<string, string[]>} */
  const inside = new Map()
  /** @type {Array<{ table: string, text: string, away: string | null }>} */
  const foreign = []
  /** @type {Set<string>} */
  const refs = new Set()
  const constraints = (await read('constraints')).filter((r) => chosen.has(String(r[0])))
  // The primary key first, the rest in name order
  constraints.sort((a, b) => Number(b[2] === 'p') - Number(a[2] === 'p'))
  for (const r of constraints) {
    const t = String(r[0])
    const def = `CONSTRAINT ${String(r[1])} ${String(r[3])}`
    if (r[2] !== 'f') {
      inside.set(t, [...(inside.get(t) ?? []), def])
      continue
    }
    const refSchema = str(r[4])
    const refTable = str(r[5])
    const away = refSchema !== o.schema || refTable === null || !chosen.has(refTable) ? (refSchema === o.schema ? refTable : `${refSchema}.${refTable}`) : null
    if (away !== null) refs.add(away)
    foreign.push({ table: t, text: `ALTER TABLE ${tables.find((x) => x.name === t)?.qname} ADD ${def}`, away })
  }
  for (const t of tables) {
    const lines = [...(columns.get(t.name) ?? []), ...(inside.get(t.name) ?? [])]
    add(`CREATE ${t.unlogged ? 'UNLOGGED ' : ''}TABLE ${t.qname} (\n${lines.map((l) => `    ${l}`).join(',\n')}\n)`, 'CREATE TABLE')
    comment(t.comment)
    for (const [ct, c] of columnComments) if (ct === t.name) comment(c)
  }
  if (wanted === null) leave('tablespace', tables.filter((t) => t.tablespace).map((t) => t.name))
  for (const s of sequencesOwned) add(s, 'ALTER SEQUENCE')
  /** @type {string[]} */
  const commentedKeys = []
  for (const f of foreign)
    if (f.away === null) add(f.text, 'ALTER TABLE')
    else commentedKeys.push(`${f.text};`)

  const indexRows = await read('indexes')
  for (const r of indexRows) if (r[2] === 'r' && chosen.has(String(r[0]))) add(String(r[1]), 'CREATE INDEX')

  // Views, materialized views and the remaining functions, each after what it depends on
  const views = viewRows.filter((v) => {
    if (wanted === null) return true
    const reads = (needs.get(v.oid) ?? []).filter((x) => x.startsWith('r'))
    return reads.length > 0 && reads.every((x) => chosenOids.has(x))
  })
  /** @type {Array<{ id: string, rank: number, name: string, emit(): void }>} */
  const late = [
    ...fnRows.filter((f) => f.onRelation).map((f) => ({ id: f.oid, rank: 0, name: f.name, emit: () => add(f.def, f.kind === 'p' ? 'CREATE PROCEDURE' : 'CREATE FUNCTION') })),
    ...views.map((v) => ({
      id: v.oid,
      rank: v.relkind === 'm' ? 2 : 1,
      name: v.name,
      emit: () => {
        const body = v.body.trim().replace(/;\s*$/, '')
        const check = v.options.find((x) => x.startsWith('check_option='))
        const opts = v.options.filter((x) => !x.startsWith('check_option='))
        const withOpts = opts.length > 0 ? ` WITH (${opts.join(', ')})` : ''
        if (v.relkind === 'm') add(`CREATE MATERIALIZED VIEW ${v.qname}${withOpts} AS ${body} WITH NO DATA`, 'CREATE MATERIALIZED VIEW')
        else add(`CREATE VIEW ${v.qname}${withOpts} AS ${body}${check !== undefined ? ` WITH ${check.slice('check_option='.length).toUpperCase()} CHECK OPTION` : ''}`, 'CREATE VIEW')
      }
    }))
  ]
  const pending = new Map(late.map((x) => [x.id, x]))
  while (pending.size > 0) {
    const ready = [...pending.values()].filter((x) => (needs.get(x.id) ?? []).every((d) => d === x.id || !pending.has(d)))
    const next = (ready.length > 0 ? ready : [...pending.values()]).sort((a, b) => a.rank - b.rank || byName(a.name, b.name))
    for (const x of ready.length > 0 ? next : next.slice(0, 1)) {
      x.emit()
      pending.delete(x.id)
    }
  }
  const viewNames = new Set(views.map((v) => v.name))
  for (const r of indexRows) if (r[2] === 'm' && viewNames.has(String(r[0]))) add(String(r[1]), 'CREATE INDEX')
  for (const r of triggerRows) add(String(r[1]), 'CREATE TRIGGER')

  for (const v of views) comment(v.comment)
  for (const f of fnRows) comment(f.comment)
  for (const c of comments) add(c, 'COMMENT ON')

  const l = (await read('left'))[0] ?? []
  leave('aggregate', list(l[0]))
  leave('range-type', list(l[1]))
  leave('base-type', list(l[2]))
  leave('policy', list(l[3]).filter((x) => wanted === null || chosen.has(x.slice(x.lastIndexOf(' on ') + 4))))
  leave('statistics', list(l[4]))
  leave('event-trigger', list(l[5]))
  leave('publication', list(l[6]))
  const order = Object.keys(LEFT_WORDS)
  leftOut.sort((a, b) => order.indexOf(a.what) - order.indexOf(b.what))

  const references = [...refs].sort(byName)
  const includes = [o.include.views ? 'views' : '', o.include.routines ? 'routines' : '', o.include.triggers ? 'triggers' : ''].filter(Boolean)
  const header = [
    `Astera Database Explorer: structure of schema ${o.schema} on ${o.server}`,
    `${o.at}. No rows.`,
    wanted === null ? 'Scope: the whole schema.' : `Scope: tables ${tables.map((t) => t.name).join(', ')}.`,
    includes.length === 0 ? 'Includes: tables only.' : `Includes: tables, ${includes.join(', ')}.`,
    'Not included: users, roles, grants, ownership.',
    ...(leftOut.length > 0 ? [`Left out: ${leftOut.map((x) => `${LEFT_WORDS[x.what] ?? x.what} (${x.names.join(', ')})`).join('; ')}.`] : []),
    ...(references.length > 0 ? [`References tables not in this file: ${references.join(', ')} (their foreign keys are written as comments).`] : []),
    ...(extensions.length > 0 ? ['Extensions this database has; create the ones the target lacks before running this file:', ...extensions.map((e) => `${e};`)] : [])
  ]
  let text = sqlFile('postgres', entries, header)
  if (commentedKeys.length > 0) text += `\n-- Foreign keys to tables not in this file, to add once those tables exist:\n${commentedKeys.map((k) => k.split('\n').map((x) => `-- ${x}`).join('\n')).join('\n')}\n`
  return {
    text,
    counts: {
      tables: tables.length,
      views: views.length,
      routines: fnRows.length,
      triggers: triggerRows.length
    },
    leftOut,
    references
  }
}
