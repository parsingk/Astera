// @ts-check
// What the structure editor asks to change (structure editor design, "Applying"). The panel names only what is new,
// changed or dropped, by its name as it was read; the Host code puts that on the table it read itself, so a statement is
// made of nothing the panel merely said was there. A column is followed through a rename into the indexes and keys that
// use it, and a dropped one takes them along (marked `gone`: the card names them). What the editor could not read whole is
// locked: it may be dropped, a column renamed, and nothing else of it changed.
import { dollarTag } from './sqlSplit.mjs'

/**
 * @typedef {{ name: string, length: number | null, desc: boolean }} Part
 * @typedef {{ name: string, type: string, notNull: boolean, default: string | null, comment: string, collation: string | null, generated: { expression: string, stored: boolean } | null, locked: boolean, text: string,
 *   unsigned?: boolean, zerofill?: boolean, charset?: string | null, auto?: boolean, onUpdate?: string | null, extras?: string[], noDefault?: boolean, identity?: 'always' | 'default' | null, typeLocked?: boolean, uses?: string[] }} Column
 * @typedef {'index' | 'unique' | 'fulltext' | 'spatial' | 'constraint'} IndexKind
 * @typedef {{ name: string, kind: IndexKind, method?: string, columns: Part[], uses: string[], locked: boolean, text: string }} Index
 * @typedef {{ name: string, columns: string[], database: string | null, table: string, references: string[], onDelete: string, onUpdate: string, locked: boolean, text: string }} Foreign
 * @typedef {{ kind: 'mysql' | 'postgres', database: string, name: string, server: string, comment: string, charset?: string | null, collation?: string | null, encoding?: string | null, engine?: string | null, rows: number | null,
 *   readOnly: string | null, columns: Column[], primary: { name: string | null, columns: Part[], locked: boolean, text: string } | null, indexes: Index[], foreign: Foreign[],
 *   checks: Array<{ name: string, columns: string[], text: string }>, triggers: string[], views: string[] | null }} Table
 * @typedef {Column & { was: Column | null, drop: boolean, changed: string[] }} TargetColumn
 * @typedef {Index & { was: Index | null, drop: boolean, gone: boolean, changed: string[] }} TargetIndex
 * @typedef {Foreign & { was: Foreign | null, drop: boolean, gone: boolean, changed: string[], self: boolean }} TargetForeign `self` when it points at
 *   its own table, whose `table` is then the name before a rename and `references` the columns' names after
 * @typedef {{ create: boolean, name: string, comment: string, charset: string | null, collation: string | null, changed: string[], columns: TargetColumn[],
 *   primary: { name: string | null, columns: Part[] } | null, primaryChanged: boolean, indexes: TargetIndex[], foreign: TargetForeign[] }} Target
 * @typedef {{ code: string, [k: string]: unknown }} Warning
 * @typedef {{ statements: string[], warnings: Warning[], after?: After[] }} Plan `after` where each statement is kept by itself: one for each
 * @typedef {{ table: string, left: Record<string, unknown> | null }} After the table's name once the statement is done, and the changes it leaves to be made
 */

/** A change that is not made, and why: `problem` is one the panel has words for. */
export class Refused extends Error {
  /** @param {string} problem @param {string} detail */
  constructor(problem, detail) {
    super(detail)
    this.problem = problem
  }
}
/** @param {string} detail @returns {never} */
const bad = (detail) => {
  throw new Refused('bad-input', detail)
}

const SYSTEM = new Set(['information_schema', 'mysql', 'performance_schema', 'sys'])
/** A database (a schema on PostgreSQL) of the server's own. @param {'mysql' | 'postgres'} kind @param {string} database */
export const isSystem = (kind, database) => (kind === 'mysql' ? SYSTEM.has(database.toLowerCase()) : /^pg_|^information_schema$/.test(database))

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {unknown} x */
const isText = (x) => typeof x === 'string'
/** @param {unknown} x */
const isTextOrNull = (x) => x === null || typeof x === 'string'
/** @param {unknown} x */
const isBool = (x) => typeof x === 'boolean'

const ITEMS_MAX = 2000
const TEXT_MAX = 20_000
const ACTIONS = new Set(['RESTRICT', 'CASCADE', 'SET NULL', 'NO ACTION', 'SET DEFAULT'])
const INDEX_KINDS = { mysql: new Set(['index', 'unique', 'fulltext', 'spatial']), postgres: new Set(['index', 'unique', 'constraint']) }

/**
 * A name the server takes: 64 characters on MySQL, 63 bytes on PostgreSQL (which would cut a longer one without a word).
 * @param {'mysql' | 'postgres'} kind
 * @param {string} name
 */
export function checkName(kind, name) {
  const long = kind === 'mysql' ? [...name].length > 64 : Buffer.byteLength(name) > 63
  if (name === '' || long || name.includes('\0') || (kind === 'mysql' && name.endsWith(' '))) throw new Refused('bad-name', name.slice(0, 80))
}

/**
 * Refuses a type, default or expression that is not one closed piece of SQL: a quote or bracket left open, a `;`, a
 * comment, or a comma outside brackets (which would start the statement's next clause).
 * @param {'mysql' | 'postgres'} kind
 * @param {string} text
 */
export function safeText(kind, text) {
  const no = () => {
    throw new Refused('bad-text', text.slice(0, 200))
  }
  if (text.trim() === '' || text.length > TEXT_MAX || text.includes('\0')) no()
  const mysql = kind === 'mysql'
  /** @type {string[]} */
  const open = []
  const n = text.length
  let i = 0
  while (i < n) {
    const c = text[i]
    if (c === "'" || c === '"' || (mysql && c === '`')) {
      const backslash = mysql ? c !== '`' : c === "'" && /[eE]/.test(text[i - 1] ?? '') && !/[A-Za-z0-9_$]/.test(text[i - 2] ?? '')
      let j = i + 1
      for (;;) {
        if (j >= n) no()
        if (backslash && text[j] === '\\') j += 2
        else if (text[j] === c) {
          if (text[j + 1] !== c) break
          j += 2
        } else j++
      }
      i = j + 1
      continue
    }
    if (!mysql && c === '$' && !/[A-Za-z0-9_$]/.test(text[i - 1] ?? '')) {
      const tag = dollarTag(text, i)
      if (tag !== null) {
        const end = text.indexOf(tag, i + tag.length)
        if (end < 0) no()
        i = end + tag.length
        continue
      }
    }
    if (c === ';' || (mysql && c === '#') || text.startsWith('--', i) || text.startsWith('/*', i) || text.startsWith('*/', i) || (c === ',' && open.length === 0)) no()
    if (c === '(' || c === '[') open.push(c)
    if (c === ')' && open.pop() !== '(') no()
    if (c === ']' && open.pop() !== '[') no()
    i++
  }
  if (open.length > 0) no()
}

/** The same value, told apart by what it holds. @param {unknown} a @param {unknown} b */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** @param {unknown} g */
const isGenerated = (g) => g === null || (isObject(g) && isText(g.expression) && isBool(g.stored) && Object.keys(g).length === 2)
/** @type {Record<string, (x: unknown) => boolean>} */
const BOTH = { name: isText, type: isText, notNull: isBool, default: isTextOrNull, comment: isText, collation: isTextOrNull, generated: isGenerated }
/** @type {Record<'mysql' | 'postgres', Record<string, (x: unknown) => boolean>>} */
const COLUMN = {
  mysql: { ...BOTH, unsigned: isBool, zerofill: isBool, charset: isTextOrNull, auto: isBool, onUpdate: isTextOrNull },
  postgres: { ...BOTH, identity: (x) => x === null || x === 'always' || x === 'default' }
}
const FRESH = {
  mysql: { notNull: false, default: null, comment: '', collation: null, generated: null, unsigned: false, zerofill: false, charset: null, auto: false, onUpdate: null, extras: [], locked: false, text: '' },
  postgres: { notNull: false, default: null, comment: '', collation: null, generated: null, identity: null, typeLocked: false, locked: false, text: '' }
}

/** @param {unknown} p @returns {p is Part} */
const isPart = (p) => isObject(p) && isText(p.name) && (p.length === null || (Number.isInteger(p.length) && Number(p.length) > 0)) && isBool(p.desc) && Object.keys(p).length === 3
/** @param {unknown} x */
const isNames = (x) => Array.isArray(x) && x.length > 0 && x.length <= 64 && x.every(isText) && new Set(x).size === x.length
/** @type {Record<string, (x: unknown) => boolean>} */
const INDEX = { name: isText, kind: isText, columns: (x) => Array.isArray(x) && x.length > 0 && x.length <= 64 && x.every(isPart) && new Set(x.map((p) => p.name)).size === x.length }
/** @type {Record<string, (x: unknown) => boolean>} */
const FOREIGN = { name: isText, columns: isNames, database: isTextOrNull, table: (x) => isText(x) && x !== '', references: isNames, onDelete: (x) => ACTIONS.has(/** @type {string} */ (x)), onUpdate: (x) => ACTIONS.has(/** @type {string} */ (x)) }

/** Its fields, each one known and of its shape. @param {unknown} set @param {Record<string, (x: unknown) => boolean>} shape @param {string} what */
function fields(set, shape, what) {
  if (!isObject(set)) return bad(`${what}: its fields are not an object`)
  for (const [k, v] of Object.entries(set)) if (!Object.hasOwn(shape, k) || !shape[k](v)) bad(`${what}: ${k} cannot be read`)
  return set
}

/**
 * The changes of a list, each checked: the ones of items there (`was`), by name, and the new ones.
 * @param {unknown} list
 * @param {Array<{ name: string }>} items
 * @param {Record<string, (x: unknown) => boolean>} shape
 * @param {string} what
 * @param {string[]} [more] other keys a new one may have
 */
function readChanges(list, items, shape, what, more = []) {
  /** @type {Map<string, { drop: boolean, set: Record<string, unknown> }>} */
  const byName = new Map()
  /** @type {Array<Record<string, any>>} */
  const added = []
  if (list === undefined) return { byName, added }
  if (!Array.isArray(list) || list.length > ITEMS_MAX) return bad(`${what} changes are not a list`)
  for (const c of list) {
    if (!isObject(c)) return bad(`a ${what} change is not an object`)
    const keys = Object.keys(c)
    if (c.add !== undefined && keys.every((k) => k === 'add' || more.includes(k))) {
      added.push({ ...c, add: fields(c.add, shape, `the new ${what}`) })
      continue
    }
    const was = c.was
    if (typeof was !== 'string' || keys.length !== 2 || !items.some((x) => x.name === was) || byName.has(was)) return bad(`${what} ${String(was)}: no such one, or named twice`)
    if (c.drop === true) byName.set(was, { drop: true, set: {} })
    else if (c.set !== undefined) byName.set(was, { drop: false, set: fields(c.set, shape, `${what} ${was}`) })
    else return bad(`${what} ${was}: what to do with it is not said`)
  }
  return { byName, added }
}

/** @param {'mysql' | 'postgres'} kind @param {string[]} names */
function noTwice(kind, names) {
  const seen = new Set()
  for (const name of names) {
    const key = kind === 'mysql' ? name.toLowerCase() : name
    if (seen.has(key)) throw new Refused('name-taken', name)
    seen.add(key)
  }
}

/**
 * The table `changes` give, from the table read: each item with the one it `was` (null for a new one), whether it is
 * dropped, and the fields that differ.
 * @param {Table} table
 * @param {unknown} changes
 * @returns {Target}
 */
export function applyChanges(table, changes) {
  if (!isObject(changes)) return bad('the changes are not an object')
  for (const k of Object.keys(changes)) if (!['create', 'table', 'columns', 'primary', 'indexes', 'foreign'].includes(k)) bad(`${k} is not something to change`)
  if (table.readOnly !== null) throw new Refused('read-only', table.readOnly)
  const kind = table.kind
  const own = changes.table === undefined ? {} : fields(changes.table, kind === 'mysql' ? { name: isText, comment: isText, charset: isText, collation: isText } : { name: isText, comment: isText }, 'the table')
  const head = { name: table.name, comment: table.comment, charset: table.charset ?? null, collation: table.collation ?? null }
  const target = { ...head, .../** @type {Partial<typeof head>} */ (own) }
  checkName(kind, target.name)

  // Columns
  const cc = readChanges(changes.columns, table.columns, COLUMN[kind], 'column', ['after'])
  /** @type {TargetColumn[]} */
  const columns = table.columns.map((was) => {
    const c = cc.byName.get(was.name)
    const set = c?.set ?? {}
    const changed = Object.keys(set).filter((k) => !same(/** @type {any} */ (was)[k] ?? null, set[k]))
    if (was.locked && changed.some((k) => k !== 'name')) throw new Refused('locked', was.name)
    if (was.typeLocked === true && changed.some((k) => k === 'type' || k === 'collation')) throw new Refused('locked', was.name)
    const next = /** @type {TargetColumn} */ ({ ...was, ...set, was, drop: c?.drop === true, changed })
    // Its values would be overwritten, or the server has no way to change between the two kinds
    if (changed.includes('generated') && next.generated !== null && (was.generated === null || was.generated.stored !== next.generated.stored)) throw new Refused('generated', was.name)
    return next
  })
  for (const { add, after } of cc.added) {
    if (!isText(add.name) || !isText(add.type)) return bad('a new column needs a name and a type')
    const column = /** @type {TargetColumn} */ (/** @type {unknown} */ ({ ...FRESH[kind], ...add, was: null, drop: false, changed: [] }))
    if (after === undefined) columns.push(column)
    else if (after === null) columns.unshift(column)
    else {
      const at = columns.findIndex((c) => !c.drop && c.name === after)
      if (at < 0) return bad(`column ${add.name}: the column it goes after is not there`)
      columns.splice(at + 1, 0, column)
    }
  }
  const kept = columns.filter((c) => !c.drop)
  if (kept.length === 0) throw new Refused('no-column', table.name)
  for (const c of kept) if (c.was === null || c.changed.includes('name')) checkName(kind, c.name)
  noTwice(kind, kept.map((c) => c.name))
  const named = new Set(kept.map((c) => c.name))
  /** The name a column read has now, null once dropped. @param {string} name */
  const now = (name) => {
    const c = columns.find((x) => x.was?.name === name)
    return c === undefined || c.drop ? null : c.name
  }

  // The primary key: its order, prefix lengths and name kept, a column ticked going to its end
  const was = table.primary
  /** @type {Part[]} */
  let parts = (was?.columns ?? []).flatMap((p) => (now(p.name) === null ? [] : [{ ...p, name: /** @type {string} */ (now(p.name)) }]))
  const before = parts
  if (changes.primary !== undefined) {
    const wanted = changes.primary
    if (!Array.isArray(wanted) || !wanted.every(isText) || new Set(wanted).size !== wanted.length || !wanted.every((n) => named.has(n))) return bad('the primary key names its columns, each one there and once')
    parts = wanted.map((name) => before.find((p) => p.name === name) ?? { name, length: null, desc: false })
  }
  const primaryChanged = !same(parts, before) || before.length !== (was?.columns.length ?? 0)
  if (primaryChanged && was?.locked === true) throw new Refused('locked', was.name ?? 'PRIMARY')
  for (const p of parts) for (const c of kept) if (c.name === p.name && !c.notNull) {
    c.notNull = true
    if (c.was !== null && !c.was.notNull) c.changed.push('notNull')
  }

  // Indexes and foreign keys
  const ic = readChanges(changes.indexes, table.indexes, INDEX, 'index')
  /** @type {TargetIndex[]} */
  const indexes = table.indexes.map((was) => {
    const c = ic.byName.get(was.name)
    const mapped = was.columns.map((p) => ({ ...p, name: now(p.name) ?? p.name }))
    // One whose name another column took is gone all the same: the server drops what was on it
    const lost = was.columns.some((p) => now(p.name) === null)
    const set = c?.set ?? {}
    const changed = Object.keys(set).filter((k) => (k === 'columns' && lost) || !same(k === 'columns' ? mapped : /** @type {any} */ (was)[k], set[k]))
    if (was.locked && changed.length > 0) throw new Refused('locked', was.name)
    const next = /** @type {TargetIndex} */ ({ ...was, columns: mapped, ...set, was, drop: c?.drop === true, gone: false, changed })
    const uses = changed.includes('columns') ? [] : [...was.columns.map((p) => p.name), ...was.uses]
    if (!next.drop && uses.some((n) => table.columns.some((x) => x.name === n) && now(n) === null)) next.drop = next.gone = true
    return next
  })
  for (const { add } of ic.added) {
    if (!isText(add.name) || add.kind === undefined || add.columns === undefined) return bad('a new index needs a name, a kind and columns')
    indexes.push(/** @type {TargetIndex} */ (/** @type {unknown} */ ({ uses: [], locked: false, text: '', ...add, was: null, drop: false, gone: false, changed: [] })))
  }
  for (const i of indexes) {
    if (i.drop || (i.was !== null && i.changed.length === 0)) continue
    checkName(kind, i.name)
    if (!INDEX_KINDS[kind].has(i.kind)) return bad(`index ${i.name}: its kind is not one this database has`)
    for (const p of i.columns) if (!named.has(p.name)) return bad(`index ${i.name}: no column ${p.name}`)
  }
  noTwice(kind, indexes.filter((i) => !i.drop).map((i) => i.name))

  const fc = readChanges(changes.foreign, table.foreign, FOREIGN, 'foreign key')
  /** Whether a key points at its own table. @param {{ database: string | null, table: string }} f */
  const pointsHere = (f) => f.database === null && f.table === (changes.create === true ? target.name : table.name)
  /** @type {TargetForeign[]} */
  const foreign = table.foreign.map((was) => {
    const c = fc.byName.get(was.name)
    const set = c?.set ?? {}
    const self = pointsHere({ ...was, ...set })
    /** The names after of the columns it has here, and whether one of them is dropped. @param {string[]} names @param {boolean} here */
    const after = (names, here) => ({ names: here ? names.map((n) => now(n) ?? n) : names, lost: here && names.some((n) => now(n) === null) })
    const sides = { columns: after(was.columns, true), references: after(was.references, self && pointsHere(was)) }
    const held = { ...was, columns: sides.columns.names, references: sides.references.names }
    const changed = Object.keys(set).filter((k) => /** @type {any} */ (sides)[k]?.lost === true || !same(/** @type {any} */ (held)[k], set[k]))
    if (was.locked && changed.length > 0) throw new Refused('locked', was.name)
    const next = /** @type {TargetForeign} */ ({ ...held, ...set, was, drop: c?.drop === true, gone: false, changed, self })
    if (!next.drop && ((sides.columns.lost && !changed.includes('columns')) || (sides.references.lost && !changed.includes('references')))) next.drop = next.gone = true
    return next
  })
  for (const { add } of fc.added) {
    for (const k of ['name', 'columns', 'table', 'references', 'onDelete', 'onUpdate']) if (add[k] === undefined) return bad(`a new foreign key needs its ${k}`)
    const f = /** @type {TargetForeign} */ (/** @type {unknown} */ ({ database: null, locked: false, text: '', ...add, was: null, drop: false, gone: false, changed: [] }))
    foreign.push({ ...f, self: pointsHere(f) })
  }
  for (const f of foreign) {
    if (f.drop || (f.was !== null && f.changed.length === 0)) continue
    checkName(kind, f.name)
    if (f.columns.length !== f.references.length) return bad(`foreign key ${f.name}: as many columns on each side`)
    for (const n of f.self ? [...f.columns, ...f.references] : f.columns) if (!named.has(n)) return bad(`foreign key ${f.name}: no column ${n}`)
  }
  noTwice(kind, foreign.filter((f) => !f.drop).map((f) => f.name))

  return {
    create: changes.create === true,
    ...target,
    changed: Object.keys(own).filter((k) => !same(/** @type {any} */ (head)[k], own[k])),
    columns,
    primary: parts.length === 0 ? null : { name: was?.name ?? null, columns: parts },
    primaryChanged,
    indexes,
    foreign
  }
}
