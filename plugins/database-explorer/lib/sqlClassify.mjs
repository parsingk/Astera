// @ts-check
// Which statements an import runs (schema export and import design, "Schema statements only" and call 1). A statement
// is read by its words past comments (MySQL's executable comments /*!NNNNN … */ read into as the server of the version
// given runs them, one for a later version a comment, MariaDB's /*M! … */ always one): schema
// statements run; statements tied to the source server's users (grants, ownership, MySQL's GTID and binary log settings)
// are skipped and counted; anything else is refused, the safe side for a statement the table does not name. A MySQL
// DEFINER clause is taken out of the statement, so a view, routine, trigger or event runs for whoever imports it. What
// a statement drops and the object it names are read too, for the approval card. Words are read only to decide and to
// say; the server reads the statement itself. Wherever the server's reading depends on state this reading cannot follow
// (a setting that changes how strings are read, a SET that evaluates something), the statement is refused rather than
// run (the final review).
import { dollarTag, runsComment } from './sqlSplit.mjs'

/**
 * @typedef {'data' | 'database' | 'use' | 'users' | 'lock' | 'call' | 'transaction' | 'concurrently' | 'not-in-transaction' | 'global-set' | 'unknown' | 'grant' | 'owner' | 'default-privileges' | 'gtid' | 'binlog' | 'event' | 'string-mode' | 'set-expression' | 'owner-mixed'} Why
 * @typedef {{ what: 'table' | 'matview' | 'schema' | 'column' | 'partition', schema: string | null, name: string, column?: string, partition?: string, cascade: boolean }} Drop
 * @typedef {{ action: 'run' | 'skip' | 'refuse', kind: string, why: Why | null, text: string, definerRemoved: boolean, drops: Drop[], object: { schema: string | null, name: string } | null, searchPath?: string | null }} Classified
 * @typedef {{ t: 'word' | 'ident' | 'str' | 'num' | 'punct' | 'exec-open' | 'exec-close', v: string, s: number, e: number, depth: number }} Token
 */

/** A character that can be part of a name: letters, digits, _ and $, and anything past ASCII. @param {string | undefined} c */
const isName = (c) => c !== undefined && (/[A-Za-z0-9_$]/.test(c) || c.charCodeAt(0) >= 0x80)
/** @param {string | undefined} c */
const isNameStart = (c) => c !== undefined && (/[A-Za-z_]/.test(c) || c.charCodeAt(0) >= 0x80)

/**
 * The statement's tokens, comments left out; MySQL's executable comment openers and their ends are kept as markers.
 * @param {'mysql' | 'postgres'} kind
 * @param {string} text
 * @param {number | undefined} mysqlVersion which executable comments MySQL runs (runsComment)
 * @returns {Token[]}
 */
export function tokenize(kind, text, mysqlVersion) {
  const mysql = kind === 'mysql'
  /** @type {Token[]} */
  const out = []
  const n = text.length
  let i = 0
  let depth = 0
  let inExec = false
  /** @param {Token['t']} t @param {string} v @param {number} s @param {number} e */
  const add = (t, v, s, e) => out.push({ t, v, s, e, depth })
  /** The end of a quoted run opening at `at` (past its closing quote), or n. @param {number} at @param {string} q @param {boolean} backslash */
  const close = (at, q, backslash) => {
    let j = at + 1
    while (j < n) {
      if (backslash && text[j] === '\\') j += 2
      else if (text[j] === q) {
        if (text[j + 1] === q) j += 2
        else return j + 1
      } else j++
    }
    return n
  }
  /** @param {string} raw @param {string} q */
  const unquote = (raw, q) => raw.slice(1, raw.endsWith(q) && raw.length > 1 ? -1 : undefined).split(q + q).join(q)
  while (i < n) {
    const c = text[i]
    if (/\s/.test(c)) {
      i++
      continue
    }
    // eslint-disable-next-line no-control-regex
    if ((c === '-' && text[i + 1] === '-' && (!mysql || i + 2 >= n || /[\s\x00-\x1f]/.test(text[i + 2]))) || (mysql && c === '#')) {
      // A line comment ends at a line feed or a carriage return, as the servers read it (a lone \r ends it too)
      while (i < n && text[i] !== '\n' && text[i] !== '\r') i++
      continue
    }
    if (mysql && inExec && c === '*' && text[i + 1] === '/') {
      add('exec-close', '*/', i, i + 2)
      inExec = false
      i += 2
      continue
    }
    if (c === '/' && text[i + 1] === '*') {
      // MySQL runs /*! … */ up to its own version; MariaDB's /*M! and a higher version are comments to it
      if (mysql && !inExec && runsComment(text, i, mysqlVersion)) {
        let j = i + 3
        while (j < n && /[0-9]/.test(text[j])) j++
        add('exec-open', text.slice(i, j), i, j)
        inExec = true
        i = j
        continue
      }
      let d = 0
      let j = i
      while (j < n) {
        if (text.startsWith('/*', j)) {
          d = mysql ? 1 : d + 1
          j += 2
        } else if (text.startsWith('*/', j)) {
          d--
          j += 2
          if (d === 0) break
        } else j++
      }
      i = j
      continue
    }
    if (c === "'" || (mysql && c === '"')) {
      const e = close(i, c, mysql)
      add('str', unquote(text.slice(i, e), c), i, e)
      i = e
      continue
    }
    if (c === '`' && mysql) {
      const e = close(i, '`', false)
      add('ident', unquote(text.slice(i, e), '`'), i, e)
      i = e
      continue
    }
    if (c === '"' && !mysql) {
      const e = close(i, '"', false)
      add('ident', unquote(text.slice(i, e), '"'), i, e)
      i = e
      continue
    }
    if (!mysql && (c === 'E' || c === 'e') && text[i + 1] === "'" && !isName(text[i - 1])) {
      const e = close(i + 1, "'", true)
      add('str', text.slice(i + 2, e - 1), i, e)
      i = e
      continue
    }
    if (!mysql && c === '$' && !isName(text[i - 1])) {
      const tag = dollarTag(text, i)
      if (tag !== null) {
        const end = text.indexOf(tag, i + tag.length)
        const e = end < 0 ? n : end + tag.length
        add('str', text.slice(i + tag.length, end < 0 ? n : end), i, e)
        i = e
        continue
      }
    }
    if (isNameStart(c)) {
      let j = i + 1
      while (j < n && isName(text[j])) j++
      add('word', text.slice(i, j), i, j)
      i = j
      continue
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1
      while (j < n && /[0-9.]/.test(text[j])) j++
      add('num', text.slice(i, j), i, j)
      i = j
      continue
    }
    if (c === ')') depth--
    add('punct', c, i, i + 1)
    if (c === '(') depth++
    i++
  }
  return out
}

/** @param {Token | undefined} tk */
const up = (tk) => (tk !== undefined && tk.t === 'word' ? tk.v.toUpperCase() : '')
/** @param {Token | undefined} tk @param {string} p */
const isPunct = (tk, p) => tk !== undefined && tk.t === 'punct' && tk.v === p

/**
 * @param {'mysql' | 'postgres'} kind
 * @param {Token | undefined} tk
 * @returns {string | null} the name a word or a quoted identifier gives (PostgreSQL folds an unquoted one to lower case)
 */
function nameOf(kind, tk) {
  if (tk === undefined) return null
  if (tk.t === 'ident') return tk.v
  if (tk.t === 'word') return kind === 'postgres' ? tk.v.toLowerCase() : tk.v
  return null
}

/**
 * A name at `k`, qualified or not, and the index after it.
 * @param {'mysql' | 'postgres'} kind
 * @param {Token[]} T
 * @param {number} k
 * @returns {{ schema: string | null, name: string, next: number } | null}
 */
function qualified(kind, T, k) {
  const first = nameOf(kind, T[k])
  if (first === null) return null
  if (isPunct(T[k + 1], '.')) {
    const second = nameOf(kind, T[k + 2])
    if (second !== null) {
      // PostgreSQL's db.schema.name: the last two parts
      if (isPunct(T[k + 3], '.') && nameOf(kind, T[k + 4]) !== null) return { schema: second, name: /** @type {string} */ (nameOf(kind, T[k + 4])), next: k + 5 }
      return { schema: first, name: second, next: k + 3 }
    }
  }
  return { schema: null, name: first, next: k + 1 }
}

/** Skips IF [NOT] EXISTS at `k`. @param {Token[]} T @param {number} k */
function pastIfExists(T, k) {
  if (up(T[k]) !== 'IF') return k
  if (up(T[k + 1]) === 'NOT' && up(T[k + 2]) === 'EXISTS') return k + 3
  if (up(T[k + 1]) === 'EXISTS') return k + 2
  return k
}

/**
 * The end of a MySQL DEFINER clause starting at `k` (DEFINER = user[@host], or CURRENT_USER[()]), as a token index past
 * it; -1 when `k` is not one.
 * @param {Token[]} T
 * @param {number} k
 */
function definerEnd(T, k) {
  if (up(T[k]) !== 'DEFINER' || !isPunct(T[k + 1], '=')) return -1
  let j = k + 2
  if (up(T[j]) === 'CURRENT_USER') {
    j++
    if (isPunct(T[j], '(') && isPunct(T[j + 1], ')')) j += 2
    return j
  }
  if (T[j] === undefined) return -1
  j++
  if (isPunct(T[j], '@') && T[j + 1] !== undefined) j += 2
  return j
}

const MYSQL_OBJECTS = new Set(['TABLE', 'VIEW', 'INDEX', 'PROCEDURE', 'FUNCTION', 'TRIGGER', 'EVENT'])
const PG_OBJECTS = new Set(['TABLE', 'VIEW', 'INDEX', 'SEQUENCE', 'TYPE', 'DOMAIN', 'FUNCTION', 'PROCEDURE', 'TRIGGER', 'SCHEMA', 'EXTENSION'])
const MYSQL_DATA = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'LOAD', 'TRUNCATE', 'SELECT', 'WITH', 'TABLE', 'VALUES', 'HANDLER', 'IMPORT'])
const PG_DATA = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'COPY', 'TRUNCATE', 'SELECT', 'WITH', 'VALUES', 'TABLE', 'REFRESH'])
const MYSQL_TX = new Set(['START', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'XA'])
const PG_TX = new Set(['BEGIN', 'START', 'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'SAVEPOINT', 'RELEASE', 'PREPARE'])
const USERS = new Set(['USER', 'ROLE', 'GROUP'])
/** Words after DROP in an ALTER TABLE action that drop no column. */
const NOT_A_COLUMN = new Set(['CONSTRAINT', 'INDEX', 'KEY', 'FOREIGN', 'PRIMARY', 'CHECK', 'DEFAULT', 'PARTITION', 'SYSTEM'])

/**
 * Where MySQL's CREATE or ALTER names its object, past OR REPLACE, ALGORITHM = x, DEFINER = …, SQL SECURITY x and the
 * like; also the DEFINER clause's token range when there is one.
 * @param {Token[]} T
 * @param {number} k
 */
function mysqlObjectAt(T, k) {
  /** @type {[number, number] | null} */
  let definer = null
  for (;;) {
    const w = up(T[k])
    if (w === 'OR' && up(T[k + 1]) === 'REPLACE') k += 2
    else if (w === 'ALGORITHM' && isPunct(T[k + 1], '=')) k += 3
    else if (w === 'DEFINER') {
      const e = definerEnd(T, k)
      if (e < 0) return { at: k, definer }
      definer = [k, e - 1]
      k = e
    } else if (w === 'SQL' && up(T[k + 1]) === 'SECURITY') k += 3
    else if (['TEMPORARY', 'UNIQUE', 'FULLTEXT', 'SPATIAL', 'AGGREGATE', 'ONLINE', 'OFFLINE', 'IGNORE'].includes(w)) k++
    else return { at: k, definer }
  }
}

/** Where PostgreSQL's CREATE names its object, past OR REPLACE, TEMP, UNLOGGED and the like. @param {Token[]} T @param {number} k */
function pgObjectAt(T, k) {
  for (;;) {
    const w = up(T[k])
    if (w === 'OR' && up(T[k + 1]) === 'REPLACE') k += 2
    else if (['TEMP', 'TEMPORARY', 'UNLOGGED', 'GLOBAL', 'LOCAL', 'UNIQUE', 'RECURSIVE', 'CONSTRAINT', 'TRUSTED', 'PROCEDURAL'].includes(w)) k++
    else return k
  }
}

/**
 * The drops of a DROP of tables, materialized views or schemas whose names start at `k`.
 * @param {'mysql' | 'postgres'} kind
 * @param {Token[]} T
 * @param {number} k
 * @param {Drop['what']} what
 * @returns {Drop[]}
 */
function dropList(kind, T, k, what) {
  /** @type {Array<{ schema: string | null, name: string }>} */
  const names = []
  let j = pastIfExists(T, k)
  for (;;) {
    const q = qualified(kind, T, j)
    if (q === null) break
    names.push(what === 'schema' ? { schema: null, name: q.schema === null ? q.name : `${q.schema}.${q.name}` } : { schema: q.schema, name: q.name })
    j = q.next
    if (!isPunct(T[j], ',')) break
    j++
  }
  const cascade = T.slice(j).some((tk) => up(tk) === 'CASCADE')
  return names.map((x) => ({ what, schema: x.schema, name: x.name, cascade }))
}

/**
 * The column and partition drops of an ALTER TABLE whose table name starts at `k`.
 * @param {'mysql' | 'postgres'} kind
 * @param {Token[]} T
 * @param {number} k
 * @returns {{ drops: Drop[], object: { schema: string | null, name: string } | null }}
 */
function alterTableDrops(kind, T, k) {
  let j = pastIfExists(T, k)
  if (up(T[j]) === 'ONLY') j++
  const table = qualified(kind, T, j)
  if (table === null) return { drops: [], object: null }
  j = table.next
  if (isPunct(T[j], '*')) j++
  /** @type {Token[][]} */
  const actions = [[]]
  const base = T[j]?.depth ?? 0
  for (; j < T.length; j++) {
    if (isPunct(T[j], ',') && T[j].depth === base) actions.push([])
    else actions[actions.length - 1].push(T[j])
  }
  /** @type {Drop[]} */
  const drops = []
  let partitions = false
  const at = { schema: table.schema, name: table.name }
  for (const a of actions) {
    const cascade = a.some((tk) => up(tk) === 'CASCADE')
    if (up(a[0]) !== 'DROP') {
      // MySQL's DROP PARTITION p1, p2: the names after the first come as actions of their own
      const p = partitions && a.length === 1 ? nameOf(kind, a[0]) : null
      if (p !== null) drops.push({ what: 'partition', ...at, partition: p, cascade: false })
      else partitions = false
      continue
    }
    partitions = false
    let x = 1
    if (up(a[x]) === 'PARTITION' && kind === 'mysql') {
      partitions = true
      const p = nameOf(kind, a[x + 1])
      if (p !== null) drops.push({ what: 'partition', ...at, partition: p, cascade: false })
      continue
    }
    if (up(a[x]) === 'COLUMN') x++
    else if (NOT_A_COLUMN.has(up(a[x]))) continue
    x = pastIfExists(a, x)
    const column = nameOf(kind, a[x])
    if (column !== null) drops.push({ what: 'column', ...at, column, cascade })
  }
  return { drops, object: at }
}

/**
 * Whether a CREATE TABLE whose name ends before `k` is made from a query (it copies rows): `AS SELECT …`, `AS TABLE …`,
 * `AS VALUES …` at the statement's own level (a generated column's AS is inside the column list), or for MySQL a query
 * after the name or the column list; PostgreSQL's `… WITH NO DATA` copies none.
 * @param {'mysql' | 'postgres'} kind
 * @param {Token[]} T
 * @param {number} k
 */
function fromQuery(kind, T, k) {
  const QUERY = new Set(['SELECT', 'WITH', 'VALUES', 'TABLE', 'EXECUTE'])
  /** The first word after any opening parentheses from `at`. @param {number} at */
  const pastParens = (at) => {
    let x = at
    while (isPunct(T[x], '(')) x++
    return up(T[x])
  }
  for (let j = k; j < T.length; j++) {
    if (T[j].depth !== 0) continue
    const w = up(T[j])
    // MySQL also takes the query in parentheses, after the name or the column list: CREATE TABLE t (SELECT …)
    const query =
      (w === 'AS' && QUERY.has(pastParens(j + 1))) ||
      (kind === 'mysql' && QUERY.has(w) && w !== 'EXECUTE') ||
      (kind === 'mysql' && isPunct(T[j], '(') && QUERY.has(pastParens(j)) && pastParens(j) !== 'EXECUTE')
    if (!query) continue
    const n = T.length
    const noData = kind === 'postgres' && up(T[n - 3]) === 'WITH' && up(T[n - 2]) === 'NO' && up(T[n - 1]) === 'DATA'
    return !noData
  }
  return false
}

/** The schema search_path's default ("$user", public) lands on when no schema is named for the user. */
const DEFAULT_SCHEMA = 'public'

/**
 * The first schema of a PostgreSQL search_path list (set_config's value: `app, public` or `'"Billing", public'`),
 * "$user" passed over; null for an empty one.
 * @param {string} value
 */
function firstSchema(value) {
  for (const raw of value.split(',')) {
    const e = raw.trim()
    if (e === '') continue
    const name = e.startsWith('"') ? e.slice(1, e.endsWith('"') ? -1 : undefined).split('""').join('"') : e.toLowerCase()
    if (name !== '$user') return name
  }
  return null
}

/**
 * Where unqualified names land after a SET search_path: its first schema, "$user" passed over (a string literal is one
 * name as written, a quoted name as written, a bare word folded); the default path's public for DEFAULT.
 * @param {Token[]} T the SET's tokens, from SET
 * @returns {Classified['searchPath']}
 */
function pgSearchPath(T) {
  let k = 1
  if (up(T[k]) === 'SESSION' || up(T[k]) === 'LOCAL') k++
  if (up(T[k]) !== 'SEARCH_PATH') return undefined
  k++
  if (up(T[k]) === 'TO' || isPunct(T[k], '=')) k++
  if (T[k] === undefined) return null
  if (up(T[k]) === 'DEFAULT') return DEFAULT_SCHEMA
  for (; k < T.length; k++) {
    const v = T[k]
    if (isPunct(v, ',')) continue
    const name = v.t === 'str' || v.t === 'ident' ? v.v : v.t === 'word' ? v.v.toLowerCase() : null
    if (name !== null && name !== '$user') return name
  }
  return null
}

/** Values PostgreSQL reads as true for a boolean setting. */
const PG_TRUE = new Set(['on', 'true', 'yes', '1', 't', 'y'])
/** MySQL sql_mode words that change how strings and quoted names are read (ANSI holds ANSI_QUOTES). */
const STRING_MODES = new Set(['NO_BACKSLASH_ESCAPES', 'ANSI_QUOTES', 'ANSI'])

/**
 * Whether a PostgreSQL SET turns standard_conforming_strings off (backslashes in plain strings then escape, which this
 * reading would not follow).
 * @param {Token[]} T from SET
 */
function pgStringModeOff(T) {
  let k = 1
  if (up(T[k]) === 'SESSION' || up(T[k]) === 'LOCAL') k++
  if (up(T[k]) !== 'STANDARD_CONFORMING_STRINGS') return false
  k++
  if (up(T[k]) === 'TO' || isPunct(T[k], '=')) k++
  const v = T[k]
  if (v === undefined || up(v) === 'DEFAULT') return false
  return !PG_TRUE.has(String(v.v).toLowerCase())
}

/**
 * Whether a MySQL SET puts a mode that changes how strings are read into a string it assigns (sql_mode, or a variable
 * a later SET could copy into it).
 * @param {Token[]} T from SET
 */
function mysqlStringMode(T) {
  return T.some((tk) => tk.t === 'str' && tk.v.split(',').some((m) => STRING_MODES.has(m.trim().toUpperCase())))
}

/**
 * MySQL SET: each top-level assignment's target decides (call 1).
 * @param {Token[]} T from SET
 * @returns {{ action: 'run' | 'skip' | 'refuse', why: Why | null }}
 */
function mysqlSet(T) {
  const first = up(T[1])
  if (first === 'PASSWORD' || first === 'ROLE' || (first === 'DEFAULT' && up(T[2]) === 'ROLE')) return { action: 'refuse', why: 'users' }
  /** @type {Token[][]} */
  const parts = [[]]
  for (let k = 1; k < T.length; k++) {
    if (isPunct(T[k], ',') && T[k].depth === 0) parts.push([])
    else parts[parts.length - 1].push(T[k])
  }
  let global = false
  let gtid = false
  let binlog = false
  for (const p of parts) {
    let k = 0
    let scope = 'session'
    /** @type {string} */
    let variable = ''
    if (isPunct(p[0], '@') && isPunct(p[1], '@')) {
      k = 2
      const s = up(p[k])
      if (['GLOBAL', 'SESSION', 'LOCAL', 'PERSIST', 'PERSIST_ONLY'].includes(s) && isPunct(p[k + 1], '.')) {
        scope = s === 'LOCAL' ? 'session' : s.toLowerCase()
        k += 2
      }
      variable = up(p[k])
    } else if (isPunct(p[0], '@')) continue
    else {
      const s = up(p[0])
      if (['GLOBAL', 'PERSIST', 'PERSIST_ONLY'].includes(s)) {
        scope = 'global'
        k = 1
      } else if (s === 'SESSION' || s === 'LOCAL') k = 1
      variable = up(p[k])
    }
    if (variable === 'GTID_PURGED') gtid = true
    else if (scope !== 'session') global = true
    else if (variable === 'SQL_LOG_BIN') binlog = true
  }
  if (global) return { action: 'refuse', why: 'global-set' }
  if (gtid) return { action: 'skip', why: 'gtid' }
  if (binlog) return { action: 'skip', why: 'binlog' }
  return { action: 'run', why: null }
}

/**
 * The statement without the DEFINER clause between tokens a and b (and an executable comment it leaves empty).
 * @param {string} text
 * @param {Token[]} all every token, markers included
 * @param {Token} from
 * @param {Token} to
 */
function withoutDefiner(text, all, from, to) {
  let cut = from.s
  while (cut > 0 && /\s/.test(text[cut - 1])) cut--
  const removed = to.e - cut
  let out = text.slice(0, cut) + text.slice(to.e)
  // The executable comment that held it, now empty (/*!50017 */): gone too, with the white space before it
  const open = [...all].reverse().find((tk) => tk.t === 'exec-open' && tk.e <= from.s)
  const closeTk = all.find((tk) => tk.t === 'exec-close' && tk.s >= to.e)
  if (open !== undefined && closeTk !== undefined && !all.some((tk) => tk.t === 'exec-close' && tk.s > open.e && tk.s < from.s)) {
    const closeAt = closeTk.s - removed
    if (out.slice(open.e, closeAt).trim() === '') {
      let start = open.s
      while (start > 0 && /\s/.test(out[start - 1])) start--
      out = out.slice(0, start) + out.slice(closeAt + 2)
    }
  }
  return out
}

/**
 * @param {'mysql' | 'postgres'} kind
 * @param {string} text
 * @param {{ mysqlVersion?: number }} [o] the MySQL server's version (80413 for 8.4.13): which executable comments it
 *   runs; with none, every one is read (the export reads the server's own statements)
 * @returns {Classified}
 */
export function classify(kind, text, o = {}) {
  const all = tokenize(kind, text, o.mysqlVersion)
  const T = all.filter((tk) => tk.t !== 'exec-open' && tk.t !== 'exec-close')
  const w0 = up(T[0])
  const w1 = up(T[1])
  /** @type {Classified} */
  const base = { action: 'refuse', kind: [w0, w1].filter(Boolean).join(' ') || text.trim().slice(0, 1), why: 'unknown', text, definerRemoved: false, drops: [], object: null }
  /** @param {Why} why */
  const refuse = (why, k = base.kind) => ({ ...base, kind: k, why })
  /** @param {string} k @param {Partial<Classified>} [more] */
  const run = (k, more = {}) => ({ ...base, action: /** @type {const} */ ('run'), kind: k, why: null, ...more })
  /** @param {string} k @param {Why} why */
  const skip = (k, why) => ({ ...base, action: /** @type {const} */ ('skip'), kind: k, why })

  if (kind === 'mysql') {
    if (MYSQL_DATA.has(w0)) return refuse('data', w0)
    if (w0 === 'USE') return refuse('use', 'USE')
    if (w0 === 'GRANT' || w0 === 'REVOKE') return skip(w0, 'grant')
    if (w0 === 'LOCK' || w0 === 'UNLOCK') return refuse('lock', w0)
    if (w0 === 'CALL') return refuse('call', 'CALL')
    if (MYSQL_TX.has(w0)) return refuse('transaction', w0)
    if (w0 === 'SET') {
      // A SET that evaluates something (a function, a subquery) could change data: mysqldump and the export assign
      // only literals and variables
      if (T.some((tk) => isPunct(tk, '('))) return refuse('set-expression', 'SET')
      if (mysqlStringMode(T)) return refuse('string-mode', 'SET')
      const s = mysqlSet(T)
      return { ...base, kind: 'SET', action: s.action, why: s.why }
    }
    if (w0 === 'RENAME') return w1 === 'TABLE' ? run('RENAME TABLE') : w1 === 'USER' ? refuse('users') : refuse('unknown')
    if (w0 === 'CREATE' || w0 === 'ALTER' || w0 === 'DROP') {
      const { at, definer } = w0 === 'DROP' ? { at: up(T[1]) === 'TEMPORARY' ? 2 : 1, definer: null } : mysqlObjectAt(T, 1)
      const obj = up(T[at])
      if (obj === 'DATABASE' || obj === 'SCHEMA') return refuse('database', `${w0} DATABASE`)
      if (USERS.has(obj)) return refuse('users', `${w0} ${obj}`)
      if (!MYSQL_OBJECTS.has(obj)) return refuse('unknown', `${w0} ${obj}`.trim())
      const label = `${w0} ${obj}`
      // An event runs statements of its own on a schedule, as whoever imported it once its DEFINER is gone: skipped,
      // with the DROP EVENT mysqldump writes before it (so an event the target has is never dropped and not made again)
      if (obj === 'EVENT') return skip(label, 'event')
      if (w0 === 'DROP' && obj === 'TABLE') {
        const drops = dropList(kind, T, at + 1, 'table')
        return run(label, { drops, object: drops[0] ? { schema: drops[0].schema, name: drops[0].name } : null })
      }
      if (w0 === 'ALTER' && obj === 'TABLE') {
        // Actions that empty a partition or move rows between tables and tablespaces change data
        if (T.some((tk, k) => tk.depth === 0 && ['TRUNCATE', 'DISCARD', 'IMPORT', 'EXCHANGE'].includes(up(tk)) && ['PARTITION', 'TABLESPACE'].includes(up(T[k + 1]))))
          return refuse('data', label)
        const r = alterTableDrops(kind, T, at + 1)
        return run(label, r)
      }
      const q = qualified(kind, T, pastIfExists(T, at + 1))
      const object = q === null ? null : { schema: q.schema, name: q.name }
      if (w0 === 'CREATE' && obj === 'TABLE' && q !== null && fromQuery(kind, T, q.next)) return refuse('data', label)
      if (definer !== null && (obj === 'VIEW' || obj === 'PROCEDURE' || obj === 'FUNCTION' || obj === 'TRIGGER' || obj === 'EVENT'))
        return run(label, { object, definerRemoved: true, text: withoutDefiner(text, all, T[definer[0]], T[definer[1]]) })
      return run(label, { object })
    }
    return refuse('unknown')
  }

  // PostgreSQL
  if (w0 === 'SELECT') {
    // Only pg_dump's [pg_catalog.]set_config('name', 'value', bool), and nothing after it
    let k = 1
    if (up(T[k]) === 'PG_CATALOG' && isPunct(T[k + 1], '.')) k += 2
    const ok =
      up(T[k]) === 'SET_CONFIG' &&
      isPunct(T[k + 1], '(') &&
      T[k + 2]?.t === 'str' &&
      isPunct(T[k + 3], ',') &&
      T[k + 4]?.t === 'str' &&
      isPunct(T[k + 5], ',') &&
      ['TRUE', 'FALSE'].includes(up(T[k + 6])) &&
      isPunct(T[k + 7], ')') &&
      T.length === k + 8
    if (!ok) return refuse('data', 'SELECT')
    const name = /** @type {Token} */ (T[k + 2]).v.toLowerCase()
    const value = /** @type {Token} */ (T[k + 4]).v
    if (name === 'standard_conforming_strings' && !PG_TRUE.has(value.trim().toLowerCase())) return refuse('string-mode', 'SET')
    return run('SET', name === 'search_path' ? { searchPath: firstSchema(value) } : {})
  }
  if (PG_DATA.has(w0)) return refuse('data', w0 === 'REFRESH' ? 'REFRESH MATERIALIZED VIEW' : w0)
  if (w0 === 'GRANT' || w0 === 'REVOKE') return skip(w0, 'grant')
  if (w0 === 'CALL') return refuse('call', 'CALL')
  if (PG_TX.has(w0)) return refuse('transaction', w0)
  if (w0 === 'VACUUM' || w0 === 'REINDEX' || w0 === 'CLUSTER') return refuse('not-in-transaction', w0)
  if (w0 === 'COMMENT' && w1 === 'ON') return run('COMMENT ON')
  if (w0 === 'SET' || w0 === 'RESET') {
    const w = w1 === 'SESSION' || w1 === 'LOCAL' ? up(T[2]) : w1
    if (w === 'ROLE' || w === 'AUTHORIZATION' || (w1 === 'SESSION' && up(T[2]) === 'AUTHORIZATION')) return refuse('users', 'SET')
    if (w === 'TRANSACTION' || w === 'CHARACTERISTICS') return refuse('transaction', 'SET')
    if (w0 === 'SET' && pgStringModeOff(T)) return refuse('string-mode', 'SET')
    // RESET search_path and RESET ALL put the default path back, which starts at public
    const sp = w0 === 'SET' ? pgSearchPath(T) : w1 === 'SEARCH_PATH' || w1 === 'ALL' ? DEFAULT_SCHEMA : undefined
    return run('SET', sp === undefined ? {} : { searchPath: sp })
  }
  if (w0 === 'CREATE' || w0 === 'ALTER' || w0 === 'DROP') {
    if (w0 === 'ALTER' && w1 === 'DEFAULT' && up(T[2]) === 'PRIVILEGES') return skip('ALTER DEFAULT PRIVILEGES', 'default-privileges')
    if (w0 === 'ALTER' && w1 === 'SYSTEM') return refuse('not-in-transaction', 'ALTER SYSTEM')
    const at = w0 === 'CREATE' ? pgObjectAt(T, 1) : 1
    let obj = up(T[at])
    let next = at + 1
    if (obj === 'MATERIALIZED' && up(T[at + 1]) === 'VIEW') {
      obj = 'MATERIALIZED VIEW'
      next++
    }
    if (obj === 'DATABASE') return refuse('database', `${w0} DATABASE`)
    if (USERS.has(obj) || (w0 === 'DROP' && obj === 'OWNED')) return refuse('users', `${w0} ${obj}`)
    if (obj === 'TABLESPACE' && w0 !== 'ALTER') return refuse('not-in-transaction', `${w0} TABLESPACE`)
    if (obj !== 'MATERIALIZED VIEW' && !PG_OBJECTS.has(obj)) return refuse('unknown', `${w0} ${obj}`.trim())
    const label = `${w0} ${obj}`
    if (obj === 'INDEX' && up(T[next]) === 'CONCURRENTLY') return refuse('concurrently', label)
    if (w0 === 'ALTER') {
      // OWNER TO as an action of its own, after the object's name (RENAME owner TO, RENAME COLUMN owner TO … rename a
      // column called owner); mixed with other actions it is refused, since skipping it would skip them too
      const NOT_AN_ACTION = new Set(['RENAME', 'COLUMN', 'CONSTRAINT', 'ATTRIBUTE', 'VALUE', 'TO'])
      const owner = T.some((tk, k) => up(tk) === 'OWNER' && up(T[k + 1]) === 'TO' && tk.depth === 0 && !NOT_AN_ACTION.has(up(T[k - 1])))
      if (owner) return T.some((tk) => isPunct(tk, ',') && tk.depth === 0) ? refuse('owner-mixed', label) : skip(label, 'owner')
    }
    if (w0 === 'DROP' && (obj === 'TABLE' || obj === 'MATERIALIZED VIEW' || obj === 'SCHEMA')) {
      const drops = dropList(kind, T, next, obj === 'TABLE' ? 'table' : obj === 'SCHEMA' ? 'schema' : 'matview')
      return run(label, { drops, object: drops[0] ? { schema: drops[0].schema, name: drops[0].name } : null })
    }
    if (w0 === 'ALTER' && obj === 'TABLE') return run(label, alterTableDrops(kind, T, next))
    const q = qualified(kind, T, pastIfExists(T, next))
    if (w0 === 'CREATE' && obj === 'TABLE' && q !== null && fromQuery(kind, T, q.next)) return refuse('data', label)
    return run(label, { object: q === null ? null : { schema: obj === 'SCHEMA' ? null : q.schema, name: q.name } })
  }
  return refuse('unknown')
}

/**
 * A psql backslash command: \restrict and \unrestrict (which current pg_dump writes) are skipped, any other refused.
 * @param {string} text
 * @returns {{ action: 'skip' | 'refuse', kind: string, why: 'meta' }}
 */
export function classifyMeta(text) {
  const word = (/^\\([A-Za-z!?]+)/.exec(text.trim())?.[1] ?? '').toLowerCase()
  const kind = `\\${word}`
  return word === 'restrict' || word === 'unrestrict' ? { action: 'skip', kind, why: 'meta' } : { action: 'refuse', kind, why: 'meta' }
}

/**
 * A name quoted as each dialect quotes one, its quote doubled inside.
 * @param {'mysql' | 'postgres'} kind
 * @param {string} name
 */
export function quoteName(kind, name) {
  const q = kind === 'mysql' ? '`' : '"'
  return q + name.split(q).join(q + q) + q
}
