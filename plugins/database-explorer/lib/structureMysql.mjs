// @ts-check
// A MySQL table for the structure editor (structure editor design). Read from SHOW CREATE TABLE, which is the only place
// that says everything a column has: MODIFY drops whatever it does not repeat, so a changed column is written from what
// was read with only the changed fields replaced, and one with a clause not known here is locked. Planning touches no
// database: the table read and the one wanted give one ALTER TABLE and what the approval card must say. What MySQL
// refuses in that statement takes one of its own: before it, a foreign key to the table itself dropped with the index or
// column it points at (1553); after it, a foreign key made again under its own name (1826), and the default of NULL that
// MODIFY gives a column taken off again (1054). Each is kept as it finishes, so a plan says what every one leaves to do.
import { createHash } from 'node:crypto'
import { quoteName } from './sqlClassify.mjs'
import { Refused, isSystem, safeText } from './structureChanges.mjs'

/**
 * @typedef {import('./structureChanges.mjs').Table} Table
 * @typedef {import('./structureChanges.mjs').Target} Target
 * @typedef {import('./structureChanges.mjs').TargetIndex} TargetIndex
 * @typedef {import('./structureChanges.mjs').TargetForeign} TargetForeign
 * @typedef {import('./structureChanges.mjs').Column} Column
 * @typedef {import('./structureChanges.mjs').Part} Part
 * @typedef {import('./structureChanges.mjs').Warning} Warning
 * @typedef {import('./structureChanges.mjs').Plan} Plan
 * @typedef {import('./structureChanges.mjs').TargetColumn} TargetColumn
 * @typedef {{ text: string, base: string, args: string[], unsigned: boolean, zerofill: boolean }} Type
 * @typedef {{ server: string, run(sql: string, o: { readOnly: boolean, timeoutMs: number, maxRows: number, values?: unknown[] }): Promise<{ columns: string[], rows: unknown[][], cut: boolean }> }} Conn
 */

const ROWS = 5000
/** @param {string} name */
const q = (name) => quoteName('mysql', name)
/** A string as a literal, whatever its characters: the session reads a backslash as an escape. @param {string} s */
const literal = (s) => `'${s.split('\\').join('\\\\').split("'").join("''")}'`

/** The server's version as 80411 for 8.4.11. @param {string} server */
export const versionOf = (server) => {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(server)
  return m === null ? 0 : Number(m[1]) * 10_000 + Number(m[2]) * 100 + Number(m[3] ?? 0)
}

// ---- Types

const INTS = ['tinyint', 'smallint', 'mediumint', 'int', 'bigint']
const TEXTS = ['tinytext', 'text', 'mediumtext', 'longtext']
const BLOBS = ['tinyblob', 'blob', 'mediumblob', 'longblob']
/** What a text or blob of each size holds, in bytes. */
const HOLDS = [255, 65_535, 16_777_215, 4_294_967_295]
const SPATIAL = ['geometry', 'point', 'linestring', 'polygon', 'multipoint', 'multilinestring', 'multipolygon', 'geometrycollection', 'geomcollection']
/** @type {Record<string, string>} */
const SAME_AS = { integer: 'int', dec: 'decimal', numeric: 'decimal', fixed: 'decimal', real: 'double', 'double precision': 'double', bool: 'tinyint', boolean: 'tinyint', geomcollection: 'geometrycollection' }
/** @param {string[]} names @param {[number, number]} range @returns {Record<string, [number, number]>} */
const each = (names, range) => Object.fromEntries(names.map((t) => [t, range]))
/** How many numbers each type takes in brackets, at least and at most. @type {Record<string, [number, number]>} */
const NUMBERS = {
  ...each([...INTS, 'integer', 'bit', 'char', 'binary', 'text', 'blob', 'time', 'datetime', 'timestamp', 'year', 'vector'], [0, 1]),
  ...each(['decimal', 'dec', 'numeric', 'fixed', 'float', 'double', 'double precision', 'real'], [0, 2]),
  ...each(['varchar', 'varbinary'], [1, 1]),
  ...each(['bool', 'boolean', 'date', 'json', 'tinytext', 'mediumtext', 'longtext', 'tinyblob', 'mediumblob', 'longblob', ...SPATIAL], [0, 0])
}
/** @param {string} base */
const standard = (base) => SAME_AS[base] ?? base
/** @param {Type} t */
export const isNumber = (t) => INTS.includes(standard(t.base)) || ['decimal', 'float', 'double'].includes(standard(t.base))
/** @param {Type} t */
export const isString = (t) => ['char', 'varchar', 'enum', 'set'].includes(t.base) || TEXTS.includes(t.base)
/** A type whose default MySQL takes only as an expression (8.0.13). @param {Type} t */
const takesExpression = (t) => TEXTS.includes(t.base) || BLOBS.includes(t.base) || t.base === 'json' || SPATIAL.includes(t.base)

/**
 * A type as a person or MySQL writes one, or null for anything that is not just a type.
 * @param {string} text
 * @returns {Type | null}
 */
export function mysqlType(text) {
  const m = /^\s*(double\s+precision|[A-Za-z]+)\s*(?:\(([^]*)\))?\s*((?:unsigned|zerofill|signed|\s)*)$/i.exec(text)
  if (m === null) return null
  const base = m[1].toLowerCase().replace(/\s+/, ' ')
  const flags = m[3].toLowerCase().split(/\s+/).filter((x) => x !== '')
  /** @type {string[]} */
  let args = []
  if (base === 'enum' || base === 'set') {
    let rest = m[2] ?? ''
    for (;;) {
      const one = /^\s*('(?:[^'\\]|''|\\[^])*')\s*(,|$)/.exec(rest)
      if (one === null) return null
      args.push(one[1])
      if (one[2] === '') break
      rest = rest.slice(one[0].length)
    }
  } else {
    if (!Object.hasOwn(NUMBERS, base)) return null
    args = m[2] === undefined ? [] : m[2].split(',').map((x) => x.trim())
    const [least, most] = NUMBERS[base]
    if (args.length < least || args.length > most || !args.every((x) => /^\d{1,10}$/.test(x))) return null
  }
  const type = { text: base + (args.length > 0 ? `(${args.join(',')})` : ''), base, args, unsigned: flags.includes('unsigned') || flags.includes('zerofill'), zerofill: flags.includes('zerofill') }
  return flags.length > 0 && !isNumber(type) ? null : type
}

/** @param {Type} a @param {Type} b */
const same = (a, b) => standard(a.base) === standard(b.base) && a.args.join() === b.args.join() && a.unsigned === b.unsigned

/**
 * Whether every value of `a` stays as it is in `b`. Strict mode stops a text too long and a number out of range, but a
 * decimal is rounded and a time dropped without a word, so only what is known to widen counts.
 * @param {Type} a
 * @param {Type} b
 */
export function widens(a, b) {
  const from = standard(a.base)
  const to = standard(b.base)
  /** @param {Type} t @param {number} i @param {number} otherwise */
  const n = (t, i, otherwise) => (t.args[i] === undefined ? otherwise : Number(t.args[i]))
  if (a.unsigned !== b.unsigned) return false
  if (INTS.includes(from) && INTS.includes(to)) return INTS.indexOf(to) >= INTS.indexOf(from)
  if (from === 'decimal' && to === 'decimal') return n(b, 1, 0) >= n(a, 1, 0) && n(b, 0, 10) - n(b, 1, 0) >= n(a, 0, 10) - n(a, 1, 0)
  if (from === 'float' && to === 'double') return b.args.length === 0
  if (from === 'bit' && to === 'bit') return n(b, 0, 1) >= n(a, 0, 1)
  for (const [short, long, list, unit] of /** @type {Array<[string, string, string[], number]>} */ ([['char', 'varchar', TEXTS, 4], ['binary', 'varbinary', BLOBS, 1]])) {
    const short_ = from === short || from === long
    // A binary is filled with zeros to its length
    if (from === 'binary' && to === 'binary') return n(b, 0, 1) === n(a, 0, 1)
    if ((from === short && to === short) || (short_ && to === long)) return n(b, 0, 1) >= n(a, 0, 1)
    if (short_ && list.includes(to)) return n(a, 0, 1) * unit <= HOLDS[list.indexOf(to)]
    if (list.includes(from) && list.includes(to)) return list.indexOf(to) >= list.indexOf(from)
  }
  if (from === to && ['datetime', 'timestamp', 'time'].includes(from)) return n(b, 0, 0) >= n(a, 0, 0)
  if (from === 'date' && to === 'datetime') return true
  if (from === to && (from === 'enum' || from === 'set')) return a.args.every((v, i) => b.args[i] === v)
  return same(a, b)
}

// ---- Reading

/** Where the quoted run or bracket group opening at `i` ends (past its close), or -1. @param {string} text @param {number} i @returns {number} */
function closing(text, i) {
  const c = text[i]
  let j = i + 1
  if (c === '(') {
    while (j < text.length) {
      if (text[j] === ')') return j + 1
      const past = '\'"`('.includes(text[j]) ? closing(text, j) : j + 1
      if (past < 0) return -1
      j = past
    }
    return -1
  }
  while (j < text.length) {
    if (c !== '`' && text[j] === '\\') j += 2
    else if (text[j] === c) {
      if (text[j + 1] !== c) return j + 1
      j += 2
    } else j++
  }
  return -1
}
/** @type {Record<string, string>} */
const ESCAPED = { n: '\n', r: '\r', t: '\t', 0: '\0', Z: String.fromCharCode(26) }
/** What a quoted run holds. @param {string} raw */
const unquoted = (raw) => {
  const inner = raw.slice(1, -1).split(raw[0] + raw[0]).join(raw[0])
  return raw[0] === '`' ? inner : inner.replace(/\\([^])/g, (_, c) => ESCAPED[c] ?? c)
}
/** The backtick-quoted names in `text`, outside its strings, each once. @param {string} text */
function namesIn(text) {
  /** @type {Set<string>} */
  const names = new Set()
  for (let i = 0; i < text.length; ) {
    const end = '\'"`'.includes(text[i]) ? closing(text, i) : i + 1
    if (end < 0) break
    if (text[i] === '`') names.add(unquoted(text.slice(i, end)))
    i = end
  }
  return [...names]
}

/** A reader over one piece of a definition. @param {string} text */
function reader(text) {
  let at = 0
  return {
    rest: () => text.slice(at),
    /** @param {string} s */
    sees: (s) => text.startsWith(s, at),
    /** The match of `re` here, or null. @param {RegExp} re */
    take(re) {
      const here = new RegExp(re.source, 'y')
      here.lastIndex = at
      const m = here.exec(text)
      if (m !== null) at = here.lastIndex
      return m
    },
    /** The quoted run or bracket group here, or null. */
    group() {
      const end = at < text.length && '\'"`('.includes(text[at]) ? closing(text, at) : -1
      if (end < 0) return null
      const g = text.slice(at, end)
      at = end
      return g
    },
    /** The quoted name here, or "" when there is none. */
    name() {
      return text[at] === '`' ? unquoted(this.group() ?? '``') : ''
    }
  }
}

const NOW = /^(?:current_timestamp|now|localtime|localtimestamp)(?:\(\d?\))?$/i
/** @param {string} line @returns {Column} */
function readColumn(line) {
  const r = reader(line)
  const name = r.name()
  r.take(/ /)
  /** @type {Column & { extras: string[] }} */
  const c = { name, type: '', unsigned: false, zerofill: false, notNull: false, charset: null, collation: null, auto: false, default: null, onUpdate: null, generated: null, comment: '', extras: [], locked: false, text: r.rest() }
  const base = r.take(/[a-z]+(?: precision)?/)?.[0] ?? ''
  const written = base + (r.group() ?? '')
  const type = mysqlType(written + (r.take(/(?: unsigned)?(?: zerofill)?/)?.[0] ?? ''))
  if (type === null) return { ...c, type: c.text, locked: true }
  Object.assign(c, { type: written, unsigned: type.unsigned, zerofill: type.zerofill })
  let said = false
  while (r.rest() !== '') {
    /** @type {RegExpExecArray | null} */
    let m
    if ((m = r.take(/ CHARACTER SET (\w+)/)) !== null) c.charset = m[1]
    else if ((m = r.take(/ COLLATE (\w+)/)) !== null) c.collation = m[1]
    else if (r.take(/ GENERATED ALWAYS AS (?=\()/) !== null) {
      const g = r.group()
      const kind = r.take(/ (STORED|VIRTUAL)/)
      if (g === null || kind === null) return { ...c, locked: true }
      c.generated = { expression: g.slice(1, -1), stored: kind[1] === 'STORED' }
    } else if (r.take(/ NOT NULL/) !== null) c.notNull = true
    else if (r.take(/ NULL/) !== null) c.notNull = false
    else if (r.take(/ DEFAULT /) !== null) {
      said = true
      const prefix = r.take(/[bx](?=')/)?.[0] ?? ''
      const g = r.group()
      if (g === null) {
        const bare = r.take(/[A-Za-z_]+(?:\(\d*\))?|-?[\d.]+(?:[eE][-+]?\d+)?/)
        if (bare === null) return { ...c, locked: true }
        c.default = bare[0] === 'NULL' ? null : bare[0]
      // In its brackets a now() is an expression, whatever the column's precision
      } else if (g[0] === '(') c.default = NOW.test(g.slice(1, -1)) ? g : g.slice(1, -1)
      // A number is written as a string: shown, and written back, as the number it is
      else c.default = prefix === '' && isNumber(type) && /^'-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?'$/.test(g) ? g.slice(1, -1) : prefix + g
    } else if ((m = r.take(/ ON UPDATE (CURRENT_TIMESTAMP(?:\(\d\))?)/)) !== null) c.onUpdate = m[1]
    else if (r.take(/ AUTO_INCREMENT/) !== null) c.auto = true
    else if (r.take(/ COMMENT (?=')/) !== null) c.comment = unquoted(r.group() ?? "''")
    else if ((m = r.take(/ (\/\*!80003 SRID \d+ \*\/|\/\*!80023 INVISIBLE \*\/)/)) !== null) c.extras.push(m[1])
    else return { ...c, locked: true }
  }
  // Of a text or a blob the server never says it
  if (!said && !c.notNull && c.generated === null && ![...TEXTS, ...BLOBS].includes(type.base)) c.noDefault = true
  return c
}

/** The columns of a key, or null when one of them is not a plain column. @param {string | null} group @returns {Part[] | null} */
function readParts(group) {
  if (group === null) return null
  const r = reader(group.slice(1, -1))
  /** @type {Part[]} */
  const parts = []
  do {
    const name = r.name()
    if (name === '') return null
    const length = r.take(/\((\d+)\)/)
    parts.push({ name, length: length === null ? null : Number(length[1]), desc: r.take(/ DESC/) !== null })
  } while (r.take(/,/) !== null)
  return r.rest() === '' ? parts : null
}
const ON = '(CASCADE|SET NULL|RESTRICT|NO ACTION|SET DEFAULT)'
/** @type {Record<string, import('./structureChanges.mjs').IndexKind>} */
const KEY_KINDS = { UNIQUE: 'unique', FULLTEXT: 'fulltext', SPATIAL: 'spatial' }

/**
 * The table a SHOW CREATE TABLE describes, with the character sets and collations the statement says (a column that takes
 * the table's says none).
 * @param {string} sql
 */
export function parseCreate(sql) {
  const open = sql.indexOf(' (\n') + 1
  const end = open > 0 ? closing(sql, open) : -1
  if (end < 0) throw new Error('the server’s CREATE TABLE could not be read')
  const body = sql.slice(open + 1, end - 1)
  /** @type {string[]} */
  const lines = []
  for (let i = 0, from = 0; i <= body.length; ) {
    if (i === body.length || body[i] === ',') {
      lines.push(body.slice(from, i).trim())
      from = ++i
    } else i = '\'"`('.includes(body[i]) ? Math.max(closing(body, i), i + 1) : i + 1
  }
  const t = {
    engine: /** @type {string | null} */ (null),
    charset: /** @type {string | null} */ (null),
    collation: /** @type {string | null} */ (null),
    comment: '',
    columns: /** @type {Column[]} */ ([]),
    primary: /** @type {Table['primary']} */ (null),
    indexes: /** @type {Table['indexes']} */ ([]),
    foreign: /** @type {Table['foreign']} */ ([]),
    checks: /** @type {Table['checks']} */ ([])
  }
  for (const line of lines) {
    if (line.startsWith('`')) {
      t.columns.push(readColumn(line))
      continue
    }
    const r = reader(line)
    const key = r.take(/(?:(PRIMARY|UNIQUE|FULLTEXT|SPATIAL) )?KEY /)
    if (key !== null) {
      const name = r.name()
      r.take(/ /)
      const group = r.group()
      const parts = readParts(group)
      const method = r.take(/ USING (BTREE|HASH)/)?.[1]
      const locked = parts === null || r.rest() !== ''
      if (key[1] === 'PRIMARY') t.primary = { name: null, columns: parts ?? [], locked: locked || method !== undefined, text: line }
      else t.indexes.push({ name, kind: KEY_KINDS[key[1] ?? ''] ?? 'index', ...(method !== undefined ? { method } : {}), columns: parts ?? [], uses: parts === null ? namesIn(group ?? '') : [], locked, text: line })
      continue
    }
    if (r.take(/CONSTRAINT /) === null) continue
    const name = r.name()
    if (r.take(/ CHECK /) !== null) {
      t.checks.push({ name, columns: namesIn(r.rest()), text: line })
      continue
    }
    if (r.take(/ FOREIGN KEY /) === null) continue
    const columns = readParts(r.group())?.map((p) => p.name) ?? []
    r.take(/ REFERENCES /)
    let table = r.name()
    /** @type {string | null} */
    let database = null
    if (r.take(/\./) !== null) {
      database = table
      table = r.name()
    }
    r.take(/ /)
    const references = readParts(r.group())?.map((p) => p.name) ?? []
    const onDelete = r.take(new RegExp(` ON DELETE ${ON}`))?.[1] ?? 'NO ACTION'
    const onUpdate = r.take(new RegExp(` ON UPDATE ${ON}`))?.[1] ?? 'NO ACTION'
    t.foreign.push({ name, columns, database, table, references, onDelete, onUpdate, locked: r.rest() !== '' || table === '' || columns.length === 0 || references.length !== columns.length, text: line })
  }
  const r = reader(sql.slice(end))
  for (let m; (m = r.take(/\s+(DEFAULT CHARSET|[A-Z_]+)=| \/\*!\d+ [^]*?\*\//)) !== null; ) {
    // A tablespace or an encryption, which the editor leaves as it is
    if (m[1] === undefined) continue
    const value = r.sees("'") ? unquoted(r.group() ?? "''") : (r.take(/\S+/)?.[0] ?? '')
    if (m[1] === 'ENGINE') t.engine = value
    else if (m[1] === 'DEFAULT CHARSET') t.charset = value
    else if (m[1] === 'COLLATE') t.collation = value
    else if (m[1] === 'COMMENT') t.comment = value
  }
  return t
}

/**
 * A table as it is now. `dirty` says the connection's session was changed to read it (a server that quotes names with "
 * or takes a backslash as itself), so it is closed after and not given to another statement. With the table `locked`
 * nothing is read in a transaction, which would let the lock go.
 * @param {Conn} conn
 * @param {{ database: string, table: string, timeoutMs(): number, locked?: boolean }} o
 * @returns {Promise<{ table: Table, revision: string, dirty: boolean }>}
 */
export async function readMysql(conn, o) {
  /** @param {string} sql @param {unknown[]} [values] */
  const read = async (sql, values) => (await conn.run(sql, { readOnly: o.locked !== true, timeoutMs: o.timeoutMs(), maxRows: ROWS, ...(values !== undefined ? { values } : {}) })).rows
  const at = [o.database, o.table]
  const session = await sessionOf(conn, o.timeoutMs(), o.locked !== true)
  if (session.odd) await conn.run(`SET SESSION sql_mode = ${literal(session.modes.join(','))}, sql_quote_show_create = 1`, { readOnly: false, timeoutMs: o.timeoutMs(), maxRows: 2 })

  const [facts] = await read('SELECT ENGINE, TABLE_ROWS, TABLE_COLLATION, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', at)
  if (facts === undefined) throw new Refused('no-table', o.table)
  if (!/BASE TABLE/i.test(String(facts[3]))) throw new Refused('not-table', o.table)
  const create = String((await read(`SHOW CREATE TABLE ${q(o.database)}.${q(o.table)}`))[0]?.[1] ?? '')
  const t = parseCreate(create)
  const sets = new Map(
    (await read('SELECT COLUMN_NAME, CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND CHARACTER_SET_NAME IS NOT NULL', at)).map((r) => [String(r[0]), [String(r[1]), String(r[2])]])
  )
  for (const c of t.columns) {
    const type = mysqlType(c.type)
    const own = type !== null && isString(type) ? sets.get(c.name) : undefined
    c.charset = own?.[0] ?? null
    c.collation = own?.[1] ?? null
  }
  const triggers = (await read('SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE EVENT_OBJECT_SCHEMA = ? AND EVENT_OBJECT_TABLE = ? ORDER BY TRIGGER_NAME', at)).map((r) => String(r[0]))
  const views =
    versionOf(conn.server) < 80_013
      ? null
      : (await read('SELECT DISTINCT VIEW_SCHEMA, VIEW_NAME FROM information_schema.VIEW_TABLE_USAGE WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY VIEW_SCHEMA, VIEW_NAME', at)).map((r) => (String(r[0]) === o.database ? String(r[1]) : `${r[0]}.${r[1]}`))
  const collation = t.collation ?? (facts[2] === null || facts[2] === undefined ? null : String(facts[2]))
  /** @type {Table} */
  const table = { kind: 'mysql', database: o.database, name: o.table, server: conn.server, ...t, collation, rows: facts[1] === null || facts[1] === undefined ? null : Number(facts[1]), readOnly: isSystem('mysql', o.database) ? 'system' : null, triggers, views }
  // Every insert moves the counter: it is the rows' state, not the definition's
  const definition = create.replace(/^(\) [^\n]*?) AUTO_INCREMENT=\d+\b/m, '$1')
  return { table, revision: createHash('sha256').update(JSON.stringify([definition, collation, [...sets]])).digest('hex').slice(0, 32), dirty: session.odd }
}

/** The session's SQL modes but for those that change how names and strings are written; `odd` when there were some.
 *  @param {Conn} conn @param {number} timeoutMs @param {boolean} readOnly */
async function sessionOf(conn, timeoutMs, readOnly) {
  const [row] = (await conn.run('SELECT @@SESSION.sql_mode, @@SESSION.sql_quote_show_create', { readOnly, timeoutMs, maxRows: 2 })).rows
  const all = String(row?.[0] ?? '').split(',').filter((m) => m !== '')
  const modes = all.filter((m) => !['ANSI', 'ANSI_QUOTES', 'NO_BACKSLASH_ESCAPES', 'NO_FIELD_OPTIONS', 'NO_KEY_OPTIONS', 'NO_TABLE_OPTIONS'].includes(m))
  return { modes, odd: modes.length !== all.length || String(row?.[1] ?? '1') === '0' }
}

/**
 * The session a change runs in: names and strings written as the statements write them, a text too long or a number out
 * of range failing the statement instead of being cut, a 0 kept when its column becomes AUTO_INCREMENT, and ten seconds
 * for a lock (the default is a year, and a waiting ALTER holds up every later reader).
 * @param {Conn} conn
 * @param {number} timeoutMs
 */
export async function prepareMysql(conn, timeoutMs) {
  const { modes } = await sessionOf(conn, timeoutMs, true)
  const wanted = [...new Set([...modes, 'STRICT_ALL_TABLES', 'NO_AUTO_VALUE_ON_ZERO'])].join(',')
  await conn.run(`SET SESSION sql_mode = ${literal(wanted)}, sql_quote_show_create = 1, lock_wait_timeout = 10`, { readOnly: false, timeoutMs, maxRows: 2 })
  await plainTimestamps(conn, timeoutMs)
}

/**
 * Sees to it that a NOT NULL timestamp with no default gets none: MySQL 5.7 gives it the current time, and its own ON
 * UPDATE, unless its session says not to, which not every user may set. `plain` says it gets none, `set` that the session
 * was changed for it.
 * @param {Conn} conn
 * @param {number} timeoutMs
 */
export async function plainTimestamps(conn, timeoutMs) {
  const [row] = (await conn.run("SHOW VARIABLES LIKE 'explicit_defaults_for_timestamp'", { readOnly: true, timeoutMs, maxRows: 2 })).rows
  if (String(row?.[1]) === 'ON') return { plain: true, set: false }
  if (row === undefined) return { plain: false, set: false }
  try {
    await conn.run('SET SESSION explicit_defaults_for_timestamp = 1', { readOnly: false, timeoutMs, maxRows: 2 })
    return { plain: true, set: true }
  } catch {
    return { plain: false, set: false }
  }
}

/**
 * The character sets and collations there are, and the database's own.
 * @param {Conn} conn
 * @param {{ database: string, timeoutMs(): number }} o
 */
export async function choicesMysql(conn, o) {
  /** @param {string} sql @param {unknown[]} [values] */
  const read = async (sql, values) => (await conn.run(sql, { readOnly: true, timeoutMs: o.timeoutMs(), maxRows: ROWS, ...(values !== undefined ? { values } : {}) })).rows
  const charsets = (await read('SELECT CHARACTER_SET_NAME, DEFAULT_COLLATE_NAME FROM information_schema.CHARACTER_SETS ORDER BY CHARACTER_SET_NAME')).map((r) => ({ name: String(r[0]), collation: String(r[1]) }))
    // It makes a text type a binary one
    .filter((c) => c.name !== 'binary')
  const collations = (await read('SELECT COLLATION_NAME, CHARACTER_SET_NAME FROM information_schema.COLLATIONS WHERE CHARACTER_SET_NAME IS NOT NULL ORDER BY COLLATION_NAME')).map((r) => ({ name: String(r[0]), charset: String(r[1]) }))
  const [own] = await read('SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [o.database])
  return { version: versionOf(conn.server), charsets, collations, types: /** @type {string[]} */ ([]), defaults: { charset: own === undefined ? null : String(own[0]), collation: own === undefined ? null : String(own[1]), encoding: null } }
}

// ---- Planning

/** A character set or collation, whose names are words. @param {string | null | undefined} name @param {string} what */
const word = (name, what) => {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(name)) throw new Refused('bad-input', `${what} is not a name a server has: ${String(name).slice(0, 80)}`)
  return name
}
/** @param {Column} c */
const hasDefault = (c) => c.default !== null && c.default.trim() !== '' && !/^null$/i.test(c.default.trim())

/** A default as the statement takes it: a plain value as it is, anything else in brackets. @param {string} text @param {Type} type */
function defaultOf(text, type) {
  safeText('mysql', text)
  const t = text.trim()
  const whole = '\'"('.includes(t[0]) && closing(t, 0) === t.length
  if (t[0] === '(' && whole) return t
  const plain = /^[-+]?\d+(?:\.\d*)?(?:[eE][-+]?\d+)?$|^(?:true|false)$|^0x[0-9a-f]+$/i.test(t) || whole || (/^[bx]'/i.test(t) && closing(t, 1) === t.length)
  if (plain && !takesExpression(type)) return t
  if (NOW.test(t) && (type.base === 'datetime' || type.base === 'timestamp')) return t
  return `(${t})`
}

/** A column's whole definition, all of it said: what MODIFY leaves out is lost. @param {Column} c */
function definition(c) {
  const type = mysqlType(c.type)
  const zerofill = c.zerofill === true || type?.zerofill === true
  const unsigned = c.unsigned === true || type?.unsigned === true || zerofill
  if (type === null || (unsigned && !isNumber(type))) throw new Refused('bad-type', `${c.name}: ${c.type.slice(0, 200)}`)
  const out = [type.text + (unsigned ? ' unsigned' : '') + (zerofill ? ' zerofill' : '')]
  if (isString(type)) {
    if (c.charset) out.push(`CHARACTER SET ${word(c.charset, 'the character set')}`)
    if (c.collation) out.push(`COLLATE ${word(c.collation, 'the collation')}`)
  }
  if (c.generated !== null) {
    safeText('mysql', c.generated.expression)
    out.push(`GENERATED ALWAYS AS (${c.generated.expression.trim()}) ${c.generated.stored ? 'STORED' : 'VIRTUAL'}`)
  }
  out.push(c.notNull ? 'NOT NULL' : 'NULL', ...(c.extras ?? []))
  if (c.generated === null && hasDefault(c)) out.push(`DEFAULT ${defaultOf(/** @type {string} */ (c.default), type)}`)
  if (c.onUpdate) {
    if (!NOW.test(c.onUpdate.trim())) throw new Refused('bad-text', c.onUpdate.slice(0, 200))
    out.push(`ON UPDATE ${c.onUpdate.trim()}`)
  }
  if (c.auto) out.push('AUTO_INCREMENT')
  if (c.comment !== '') out.push(`COMMENT ${literal(c.comment)}`)
  return out.join(' ')
}

/** @param {Part[]} parts */
const keyParts = (parts) => parts.map((p) => q(p.name) + (p.length !== null ? `(${p.length})` : '') + (p.desc ? ' DESC' : '')).join(', ')
/** @type {Record<string, string>} */
const KIND_WORDS = { index: '', unique: 'UNIQUE ', fulltext: 'FULLTEXT ', spatial: 'SPATIAL ' }
/** @param {TargetIndex} i */
const indexText = (i) => `${KIND_WORDS[i.kind]}INDEX ${q(i.name)} (${keyParts(i.columns)})${i.method !== undefined && (i.kind === 'index' || i.kind === 'unique') ? ` USING ${i.method}` : ''}`
/** @param {TargetForeign} f @param {string} here the table's name when the statement runs */
const foreignText = (f, here) =>
  `CONSTRAINT ${q(f.name)} FOREIGN KEY (${f.columns.map(q).join(', ')}) REFERENCES ${f.database !== null ? `${q(f.database)}.` : ''}${q(f.self ? here : f.table)} (${f.references.map(q).join(', ')}) ON DELETE ${f.onDelete} ON UPDATE ${f.onUpdate}`
/** A type as a person reads it, its flags with it. @param {Column} c */
const typeText = (c) => `${c.type}${c.unsigned ? ' unsigned' : ''}${c.zerofill ? ' zerofill' : ''}`

/** Whether a changed column is written whole, or only told its new name. @param {Table} table @param {TargetColumn} c */
const rewritten = (table, c) => c.was !== null && c.changed.length > 0 && !(c.changed.length === 1 && c.changed[0] === 'name' && versionOf(table.server) >= 80_003)

/** The timestamps a statement writes as NOT NULL with no default (plainTimestamps). @param {Table} table @param {Target} target */
export const bareTimestamps = (table, target) =>
  target.columns.filter((c) => !c.drop && (c.was === null || rewritten(table, c)) && mysqlType(c.type)?.base === 'timestamp' && c.notNull && c.generated === null && !hasDefault(c))

/**
 * @param {Table} table as read
 * @param {Target} target
 * @param {{ changes: unknown, implicit: boolean }} o what the target was made of, and whether the server gives a bare timestamp a default
 * @returns {Plan & { after?: import('./structureChanges.mjs').After[] }}
 */
export function planMysql(table, target, o) {
  const kept = target.columns.filter((c) => !c.drop)
  for (const c of kept) {
    const type = mysqlType(c.type)
    if ((c.was === null || c.changed.length > 0) && type !== null && isString(type) && (c.charset ?? target.charset) === 'binary') throw new Refused('bad-type', `${c.name}: ${c.type} CHARACTER SET binary`)
  }
  /** @type {Warning[]} */
  const stamps = o.implicit ? bareTimestamps(table, target).map((c) => ({ code: 'timestamp', column: c.name })) : []
  const autos = kept.filter((c) => c.auto)
  if (autos.length > 1) throw new Refused('two-auto', autos.map((c) => c.name).join(', '))
  /** @param {string} name */
  const at = (name) => `${q(table.database)}.${q(name)}`
  const sets = () => `${target.charset !== null ? ` CHARACTER SET = ${word(target.charset, 'the character set')}` : ''}${target.collation !== null ? ` COLLATE = ${word(target.collation, 'the collation')}` : ''}`
  if (target.create) {
    const lines = [
      ...kept.map((c) => `${q(c.name)} ${definition(c)}`),
      ...(target.primary !== null ? [`PRIMARY KEY (${keyParts(target.primary.columns)})`] : []),
      ...target.indexes.map(indexText),
      ...target.foreign.map((f) => foreignText(f, target.name))
    ]
    const tail = `${sets() === '' ? '' : ` DEFAULT${sets()}`}${target.comment === '' ? '' : ` COMMENT = ${literal(target.comment)}`}`
    return { statements: [`CREATE TABLE ${at(target.name)} (\n${lines.map((l) => `  ${l}`).join(',\n')}\n)${tail}`], warnings: stamps }
  }

  /** @type {string[]} */
  const clauses = []
  /** @type {string[]} */
  const later = []
  const goneKeys = target.foreign.flatMap((f) => (f.was !== null && (f.drop || f.changed.length > 0) ? [f.was] : []))
  // One to the table itself holds on to what it points at until its own statement is done
  const moves = target.primaryChanged || target.columns.some((c) => c.drop) || target.indexes.some((i) => i.was !== null && (i.drop || i.changed.some((k) => k !== 'name')))
  const first = goneKeys.filter((f) => moves && f.database === null && f.table === table.name)
  for (const f of goneKeys) if (!first.includes(f)) clauses.push(`DROP FOREIGN KEY ${q(f.name)}`)
  const madeKeys = target.foreign.filter((f) => !f.drop && (f.was === null || f.changed.length > 0))
  /** @param {TargetForeign} f @param {Array<{ name: string }>} list */
  const among = (f, list) => list.some((x) => x.name.toLowerCase() === f.name.toLowerCase())

  if (target.primaryChanged && table.primary !== null) clauses.push('DROP PRIMARY KEY')
  /** Only its name differs. @param {TargetIndex} i */
  const renamed = (i) => i.was !== null && !i.drop && i.changed.length === 1 && i.changed[0] === 'name'
  const madeIndexes = target.indexes.filter((i) => !i.drop && (i.was === null || (i.changed.length > 0 && !renamed(i))))
  for (const i of target.indexes) if (i.was !== null && (i.drop || madeIndexes.includes(i))) clauses.push(`DROP INDEX ${q(i.was.name)}`)

  for (const c of target.columns) if (c.drop) clauses.push(`DROP COLUMN ${q(c.name)}`)
  target.columns.forEach((c, i) => {
    if (c.drop) return
    if (c.was === null) {
      const before = target.columns.slice(0, i).filter((x) => !x.drop).at(-1)
      const last = target.columns.slice(i + 1).every((x) => x.drop || x.was === null)
      clauses.push(`ADD COLUMN ${q(c.name)} ${definition(c)}${before === undefined ? ' FIRST' : last ? '' : ` AFTER ${q(before.name)}`}`)
      return
    }
    if (c.changed.length === 0) return
    if (c.was.generated !== null && c.generated === null && !c.was.generated.stored) throw new Refused('generated', c.was.name)
    if (!rewritten(table, c)) {
      clauses.push(`RENAME COLUMN ${q(c.was.name)} TO ${q(c.name)}`)
      return
    }
    // One not read whole says no character set when it has the table's: it would take the new one
    if (c.locked && (target.changed.includes('charset') || target.changed.includes('collation'))) throw new Refused('locked', c.was.name)
    const whole = c.locked ? c.was.text : definition(c)
    clauses.push(c.name !== c.was.name ? `CHANGE COLUMN ${q(c.was.name)} ${q(c.name)} ${whole}` : `MODIFY COLUMN ${q(c.name)} ${whole}`)
    if (c.was.noDefault === true && !c.notNull && c.generated === null && !hasDefault(c)) later.push(`ALTER COLUMN ${q(c.name)} DROP DEFAULT`)
  })

  if (target.primaryChanged && target.primary !== null) clauses.push(`ADD PRIMARY KEY (${keyParts(target.primary.columns)})`)
  for (const i of target.indexes) if (i.was !== null && renamed(i)) clauses.push(`RENAME INDEX ${q(i.was.name)} TO ${q(i.name)}`)
  for (const i of madeIndexes) clauses.push(`ADD ${indexText(i)}`)
  // Not in this statement: one made again under its own name (1826), and one to the table itself when a column or an index
  // changes too, for MySQL looks for what it points at among the rows as they were before (1452)
  const settled = clauses.every((c) => c.startsWith('DROP FOREIGN KEY'))
  const last = madeKeys.filter((f) => (among(f, goneKeys) && !among(f, first)) || (f.self && !settled))
  for (const f of madeKeys) if (!last.includes(f)) clauses.push(`ADD ${foreignText(f, table.name)}`)
  if (target.changed.includes('comment')) clauses.push(`COMMENT = ${literal(target.comment)}`)
  if (target.changed.includes('charset') || target.changed.includes('collation')) clauses.push(`DEFAULT${sets()}`)
  if (target.changed.includes('name')) clauses.push(`RENAME TO ${at(target.name)}`)
  if (clauses.length === 0) throw new Refused('nothing', table.name)
  /** @param {string} name @param {string[]} list */
  const alter = (name, list) => `ALTER TABLE ${at(name)}\n${list.map((c) => `  ${c}`).join(',\n')}`
  later.push(...last.map((f) => `ADD ${foreignText(f, target.name)}`))
  /** A key still to be made, as a change. @param {TargetForeign} f @param {string} here */
  const add = (f, here) => ({ add: { name: f.name, columns: f.columns, database: f.database, table: f.self ? here : f.table, references: f.references, onDelete: f.onDelete, onUpdate: f.onUpdate } })
  const { foreign: asked = [], ...others } = /** @type {Record<string, any>} */ (o.changes)
  const rest = [...asked.filter((/** @type {any} */ c) => !first.some((f) => f.name === c.was)), ...madeKeys.filter((f) => f.was !== null && first.includes(f.was)).map((f) => add(f, table.name))]
  const steps = [
    ...(first.length > 0 ? [{ sql: alter(table.name, first.map((f) => `DROP FOREIGN KEY ${q(f.name)}`)), after: { table: table.name, left: { ...others, ...(rest.length > 0 ? { foreign: rest } : {}) } } }] : []),
    { sql: alter(table.name, clauses), after: { table: target.name, left: last.length > 0 ? { foreign: last.map((f) => add(f, target.name)) } : null } },
    ...(later.length > 0 ? [{ sql: alter(target.name, later), after: { table: target.name, left: null } }] : [])
  ]
  // Dropped by one statement and made by another
  const apart = madeKeys.filter((f) => (f.was !== null && first.includes(f.was)) || (last.includes(f) && (f.was !== null || among(f, goneKeys))))
  const warnings = warningsOf(table, target, madeIndexes, apart)
  return { statements: steps.map((s) => s.sql), warnings: [...warnings.slice(0, -1), ...stamps, ...warnings.slice(-1)], after: steps.map((s) => s.after) }
}

/**
 * @param {Table} table
 * @param {Target} target
 * @param {TargetIndex[]} madeIndexes
 * @param {TargetForeign[]} again
 * @returns {Warning[]}
 */
function warningsOf(table, target, madeIndexes, again) {
  /** @type {Warning[]} */
  const out = []
  for (const c of target.columns) {
    if (c.was === null) continue
    const name = c.was.name
    if (c.drop) {
      const indexes = target.indexes.filter((i) => i.gone && (i.was?.columns.some((p) => p.name === name) || i.was?.uses.includes(name))).map((i) => i.name)
      const foreign = target.foreign.filter((f) => f.gone && (f.was?.columns.includes(name) || (f.self && f.was?.references.includes(name)))).map((f) => f.name)
      out.push({ code: 'drop-column', column: name, indexes, foreign, checks: table.checks.filter((k) => k.columns.length === 1 && k.columns[0] === name).map((k) => k.name) })
      continue
    }
    const from = mysqlType(typeText(c.was))
    const to = mysqlType(typeText(c))
    if (from !== null && to !== null && !widens(from, to)) out.push({ code: 'type', column: name, from: typeText(c.was), to: typeText(c) })
    if (c.changed.includes('charset') && c.was.charset && c.charset && c.charset !== 'utf8mb4') out.push({ code: 'charset', column: name, from: c.was.charset, to: c.charset })
    if (c.changed.includes('notNull') && c.notNull) out.push({ code: 'not-null', column: name })
  }
  if (target.primaryChanged) out.push({ code: 'primary', from: table.primary?.columns.map((p) => p.name) ?? [], to: target.primary?.columns.map((p) => p.name) ?? [] })
  for (const i of madeIndexes) if (i.kind === 'unique' && (i.was === null || i.changed.includes('kind') || i.changed.includes('columns'))) out.push({ code: 'unique', name: i.name, columns: i.columns.map((p) => p.name) })
  const moved = target.changed.includes('name') || target.columns.some((c) => c.was !== null && (c.drop || c.changed.includes('name')))
  if (moved && ((table.views?.length ?? 0) > 0 || table.triggers.length > 0)) out.push({ code: 'readers', views: table.views ?? [], triggers: table.triggers })
  for (const f of again) out.push({ code: 'foreign-again', name: f.name })
  out.push({ code: 'mysql-commits' })
  return out
}

/**
 * A database's defaults, for tables made after.
 * @param {string} database
 * @param {{ charset: string, collation: string }} o
 * @returns {Plan}
 */
export function planDatabase(database, o) {
  return { statements: [`ALTER DATABASE ${q(database)} CHARACTER SET = ${word(o.charset, 'the character set')} COLLATE = ${word(o.collation, 'the collation')}`], warnings: [{ code: 'database-default' }] }
}
