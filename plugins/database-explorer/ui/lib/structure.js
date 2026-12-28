// The structure tab's draft (structure editor design, "The tab"): the table as it was read and as the person wants it,
// what each tick means and when it can be ticked, what changed, and that told to the Host code by the names things had,
// with everything inside by the names they will have. A draft's indexes and keys point at its columns by id (a key to the
// table itself on both sides), so a rename reaches them; one whose column is dropped goes with it and comes back with it. A classic script with no DOM: tested in
// Node.
'use strict'
;(() => {
  const FLAGS = { mysql: ['PK', 'NN', 'UQ', 'B', 'UN', 'ZF', 'AI', 'G'], postgres: ['PK', 'NN', 'UQ', 'ID', 'G'] }
  /** The fields of a column the Host code takes, by kind. */
  const COLUMN = {
    mysql: ['name', 'type', 'notNull', 'default', 'comment', 'collation', 'generated', 'unsigned', 'zerofill', 'charset', 'auto', 'onUpdate'],
    postgres: ['name', 'type', 'notNull', 'default', 'comment', 'collation', 'generated', 'identity']
  }
  const FRESH = {
    mysql: { name: '', type: '', notNull: false, default: '', comment: '', collation: null, generated: null, unsigned: false, zerofill: false, charset: null, auto: false, onUpdate: null },
    postgres: { name: '', type: '', notNull: false, default: '', comment: '', collation: null, generated: null, identity: null }
  }
  const TYPES = {
    mysql: ['bigint', 'int', 'smallint', 'tinyint', 'tinyint(1)', 'decimal(10,2)', 'double', 'float', 'varchar(255)', 'char(36)', 'text', 'mediumtext', 'longtext', 'date', 'datetime', 'datetime(6)', 'timestamp', 'time', 'year', 'json', "enum('a','b')", 'bit(1)', 'binary(16)', 'varbinary(255)', 'blob', 'mediumblob', 'longblob', 'point'],
    postgres: ['bigint', 'integer', 'smallint', 'numeric(12,2)', 'numeric', 'real', 'double precision', 'boolean', 'text', 'varchar(255)', 'char(1)', 'uuid', 'date', 'timestamptz', 'timestamp', 'time', 'interval', 'jsonb', 'json', 'bytea', 'inet', 'text[]', 'integer[]']
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const bytes = (s) => new TextEncoder().encode(s).length

  /** What a type holds, as far as the ticks and a default need to know. */
  function family(kind, type) {
    const t = type.trim().toLowerCase()
    if (/\]$/.test(t) || t === '') return 'other'
    const base = /^[a-z_0-9]+/.exec(t)?.[0] ?? ''
    if (/^(tinyint|smallint|mediumint|int|integer|bigint|int2|int4|int8)$/.test(base)) return 'int'
    if (/^(decimal|dec|numeric|fixed|float|float4|float8|double|real|money|bit)$/.test(base)) return 'num'
    if (/^(bool|boolean)$/.test(base)) return 'bool'
    if (/^(char|varchar|character|bpchar|text|tinytext|mediumtext|longtext|enum|set|citext)$/.test(base)) return 'text'
    if (/^(date|datetime|timestamp|timestamptz|time|timetz|interval)$/.test(base)) return 'date'
    if (/^(json|jsonb)$/.test(base)) return 'json'
    if (/^(year|binary|varbinary|blob|tinyblob|mediumblob|longblob|bytea|uuid|inet|cidr|macaddr|point|geometry|linestring|polygon|multi\w+|geometrycollection|vector|xml|tsvector|tsquery)$/.test(base)) return 'other'
    return kind === 'postgres' ? 'own' : 'other'
  }

  const SYSTEM = ['information_schema', 'mysql', 'performance_schema', 'sys']
  /** A database (a schema on PostgreSQL) of the server's own, as the Host code tells them. */
  const isSystem = (kind, database) => (kind === 'mysql' ? SYSTEM.includes(database.toLowerCase()) : /^pg_|^information_schema$/.test(database))

  // ---- A draft

  const versionOf = (server) => {
    const m = /(\d+)(?:\.(\d+))?/.exec(String(server))
    return m === null ? 0 : Number(m[1]) * 100 + Number(m[2] ?? 0)
  }
  const start = (kind, base, o) => ({ kind, create: base === null, base, revision: o.revision ?? null, version: versionOf(o.server), readOnly: base?.readOnly ?? null, database: o.database, name: '', comment: '', charset: null, collation: null, columns: [], primary: [], indexes: [], foreign: [], next: 1 })

  /** The draft of a table as it was read, with nothing changed. */
  function open(table, revision) {
    const d = start(table.kind, table, { revision, server: table.server, database: table.database })
    Object.assign(d, { name: table.name, comment: table.comment, charset: table.charset ?? null, collation: table.collation ?? null })
    d.columns = table.columns.map((was) => {
      const c = { id: d.next++, was, drop: false, locked: was.locked, typeLocked: was.typeLocked === true, text: was.text }
      for (const f of COLUMN[d.kind]) c[f] = was[f] ?? null
      c.default = was.default ?? ''
      return c
    })
    const idOf = (name) => d.columns.find((c) => c.was?.name === name)?.id
    d.primary = (table.primary?.columns ?? []).map((p) => idOf(p.name))
    d.indexes = table.indexes.map((was) => ({ id: d.next++, was, drop: false, auto: null, name: was.name, kind: was.kind, method: was.method, columns: was.columns.map((p) => ({ col: idOf(p.name), length: p.length, desc: p.desc })), uses: was.uses, locked: was.locked, text: was.text }))
    const self = (was) => was.database === null && was.table === table.name
    d.foreign = table.foreign.map((was) => ({ id: d.next++, was, drop: false, auto: false, name: was.name, columns: was.columns.map(idOf), database: was.database, table: was.table, self: self(was), references: self(was) ? was.references.map(idOf) : was.references, onDelete: was.onDelete, onUpdate: was.onUpdate, locked: was.locked, text: was.text }))
    return d
  }
  const empty = (kind, o) => {
    const d = start(kind, null, o)
    if (kind === 'mysql') Object.assign(d, { charset: o.defaults?.charset ?? null, collation: o.defaults?.collation ?? null })
    return d
  }
  /** A new table's draft: an id that counts up, and nothing else. */
  function blank(kind, o) {
    const d = empty(kind, o)
    const c = addColumn(d, null)
    Object.assign(c, { name: 'id', type: 'bigint', notNull: true }, kind === 'mysql' ? { auto: true } : { identity: 'always' })
    d.primary = [c.id]
    return d
  }

  const columnOf = (d, id) => d.columns.find((c) => c.id === id)
  // ---- A key's other side: another table's columns by name, its own by id

  /** The table's own name, as a key says it: the one it has on the server. */
  const ownName = (d) => (d.create ? d.name : d.base.name)
  const targetTable = (d, f) => (f.self ? ownName(d) : f.table)
  const refNames = (d, f) => f.references.map((r) => (typeof r === 'number' ? (columnOf(d, r)?.name ?? '') : r))
  /** Points a key at a table of this database, its columns still to be picked. */
  function pointAt(d, f, table) {
    Object.assign(f, { database: null, table, self: table !== '' && table === ownName(d), references: f.columns.map(() => '') })
  }

  /** Whether an index or a key goes because a column it is on, or points at here, does. */
  function gone(d, row) {
    const ids = [...row.columns.map((p) => (typeof p === 'object' ? p.col : p)), ...(row.self === true ? row.references : [])]
    return ids.some((id) => columnOf(d, id)?.drop === true) || (row.uses ?? []).some((n) => d.columns.some((c) => c.drop && c.was?.name === n))
  }
  const named = (d, parts) => parts.map((p) => ({ name: columnOf(d, p.col)?.name ?? '', length: p.length, desc: p.desc }))
  const heldParts = (d, row) => row.was.columns.map((p) => ({ col: d.columns.find((c) => c.was?.name === p.name)?.id, length: p.length, desc: p.desc }))
  const partsMoved = (d, row) => !same(row.columns, heldParts(d, row))
  const idsHeld = (d, names) => names.map((n) => d.columns.find((c) => c.was?.name === n)?.id)
  const keysMoved = (d, row) => !same(row.columns, idsHeld(d, row.was.columns))
  const refsMoved = (d, row) => (row.self && row.was.database === null && row.was.table === d.base.name ? !same(row.references, idsHeld(d, row.was.references)) : !same(refNames(d, row), row.was.references))

  /** The fields of a row that differ from what was read, as the Host code takes them. */
  function setOf(d, row) {
    const set = {}
    if (d.columns.includes(row)) {
      for (const f of COLUMN[d.kind]) {
        const v = told(row, f)
        if (!same(v, row.was[f] ?? null)) set[f] = v
      }
    } else if (d.indexes.includes(row)) {
      for (const f of ['name', 'kind']) if (row[f] !== row.was[f]) set[f] = row[f]
      if (partsMoved(d, row)) set.columns = named(d, row.columns)
    } else {
      for (const f of ['name', 'database', 'onDelete', 'onUpdate']) if (row[f] !== row.was[f]) set[f] = row[f]
      if (targetTable(d, row) !== row.was.table) set.table = targetTable(d, row)
      if (refsMoved(d, row)) set.references = refNames(d, row)
      if (keysMoved(d, row)) set.columns = row.columns.map((id) => columnOf(d, id)?.name ?? '')
    }
    return set
  }
  /** A column's field as it is told: a default left empty is none. */
  const told = (c, f) => ((f === 'default' || f === 'onUpdate' || f === 'collation' || f === 'charset') && (c[f] === '' || c[f] === undefined) ? null : c[f])
  const isEmpty = (o) => Object.keys(o).length === 0
  const heldPrimary = (d) => (d.base?.primary?.columns ?? []).map((p) => d.columns.find((c) => c.was?.name === p.name)?.id)
  const keptPrimary = (d) => d.primary.filter((id) => columnOf(d, id)?.drop === false)

  /** A row's mark: `new`, `changed`, `dropped` or none. */
  function state(d, row) {
    const isColumn = d.columns.includes(row)
    if (row.drop || (!isColumn && gone(d, row))) return 'dropped'
    if (row.was === null) return 'new'
    if (isColumn && d.primary.includes(row.id) !== heldPrimary(d).includes(row.id)) return 'changed'
    return isEmpty(setOf(d, row)) ? '' : 'changed'
  }

  // ---- The ticks

  /** The indexes that make this column alone unique. */
  const uniques = (d, c) => d.indexes.filter((i) => (i.kind === 'unique' || i.kind === 'constraint') && i.columns.length === 1 && i.columns[0].col === c.id)
  const ownCollation = (d, c) => c.collation ?? d.collation ?? ''
  /** Whether a tick is on, and whether it is closed to the person here. */
  function flag(d, c, name) {
    const what = family(d.kind, c.type)
    const pk = d.primary.includes(c.id)
    const number = what === 'int' || (what === 'num' && !/^\s*bit\b/i.test(c.type))
    const closed = d.readOnly !== null || c.drop
    const shut = closed || c.locked
    switch (name) {
      case 'PK':
        return { on: pk, off: closed || d.base?.primary?.locked === true }
      case 'NN':
        return { on: c.notNull || pk, off: shut || pk || c.auto === true || (c.identity ?? null) !== null }
      case 'UQ': {
        const there = uniques(d, c)
        return { on: there.some((i) => !i.drop), off: closed || there.some((i) => i.locked) }
      }
      case 'B':
        return { on: what === 'text' && /_bin$/.test(ownCollation(d, c)), off: shut || what !== 'text' }
      case 'UN':
        return { on: c.unsigned || c.zerofill, off: shut || !number || c.zerofill }
      case 'ZF':
        return { on: c.zerofill, off: shut || !number }
      case 'AI': {
        const leads = d.primary[0] === c.id || d.indexes.some((i) => !i.drop && !gone(d, i) && i.columns[0]?.col === c.id)
        return { on: c.auto, off: shut || what !== 'int' || c.generated !== null || (!leads && !c.auto) }
      }
      case 'ID':
        return { on: c.identity !== null, off: shut || c.typeLocked || what !== 'int' || c.generated !== null }
      default: {
        // On an existing column its values would be overwritten; it can stop being one where the server keeps them
        const stops = c.was?.generated != null && (d.kind === 'mysql' ? c.was.generated.stored : d.version >= 1300)
        return { on: c.generated !== null, off: shut || (c.was !== null && !stops) }
      }
    }
  }
  /** The fields a tick writes over, which taking it off again gives back. */
  const UNDER = { PK: ['notNull'], B: ['charset', 'collation'], ZF: ['unsigned'], AI: ['notNull', 'default'], ID: ['notNull', 'default'], G: ['default', 'auto', 'onUpdate', 'identity'] }
  const counting = (d) => d.columns.find((c) => c.auto === true)
  function setFlag(d, c, name, on, choices) {
    const fields = (UNDER[name] ?? []).filter((f) => f in c)
    // As they were before the tick; in a draft put back, whose ticks are not kept, as they were read
    const under = c.under?.[name] ?? (c.was === null ? {} : { ...Object.fromEntries(fields.map((f) => [f, f === 'default' ? (c.was.default ?? '') : (c.was[f] ?? null)])), counted: d.columns.find((x) => x.was?.auto === true)?.id })
    if (on) c.under = { ...c.under, [name]: { ...Object.fromEntries(fields.map((f) => [f, c[f]])), counted: counting(d)?.id } }
    const back = () => Object.assign(c, Object.fromEntries(fields.filter((f) => f in under).map((f) => [f, under[f]])))
    if (name === 'PK') {
      setPrimary(d, c, on)
      if (on) c.notNull = true
      else back()
    } else if (name === 'NN') c.notNull = on
    else if (name === 'UQ') setUnique(d, c, on)
    else if (name === 'B') setBinary(d, c, on, under, choices)
    else if (name === 'UN') c.unsigned = on
    else if (name === 'ZF') {
      c.zerofill = on
      if (on) c.unsigned = true
      else back()
    } else if (name === 'AI') {
      // One column counts: the one that did does again when this one stops
      const before = columnOf(d, under.counted)
      for (const x of d.columns) x.auto = false
      c.auto = on
      if (on) Object.assign(c, { notNull: true, default: '' })
      else {
        back()
        if (before !== undefined && before !== c && !before.drop && family(d.kind, before.type) === 'int' && before.generated === null) before.auto = true
      }
    } else if (name === 'ID') {
      // One that has rows may take a value given to it, as it did; a new one counts by itself
      c.identity = on ? c.was?.identity ?? (c.was === null ? 'always' : 'default') : null
      if (on) Object.assign(c, { notNull: true, default: '' })
      else back()
    } else {
      c.generated = on ? c.was?.generated ?? { expression: c.default, stored: d.kind === 'postgres' } : null
      if (on) Object.assign(c, { default: '' }, d.kind === 'mysql' ? { auto: false, onUpdate: null } : { identity: null })
      else back()
    }
    // What another tick needs stays
    if (d.primary.includes(c.id) || c.auto === true || (c.identity ?? null) !== null) c.notNull = true
  }
  /** Ticked again, a column of the key takes the place it had in it; another goes to its end. */
  function setPrimary(d, c, on) {
    d.primary = d.primary.filter((id) => id !== c.id)
    if (!on) return
    const held = heldPrimary(d)
    const after = held.includes(c.id) ? held.slice(held.indexOf(c.id) + 1) : []
    const at = d.primary.findIndex((id) => after.includes(id))
    d.primary.splice(at < 0 ? d.primary.length : at, 0, c.id)
  }
  function setBinary(d, c, on, under, choices) {
    const charset = c.charset ?? d.charset ?? 'utf8mb4'
    const isBin = (collation) => /_bin$/.test(collation ?? d.collation ?? '')
    // Back to a collation of the same character set only, the table's own included
    const fits = (x) => x !== null && x !== undefined && 'collation' in x && (x.charset ?? d.charset ?? 'utf8mb4') === charset && isBin(x.collation) === on
    const from = [under, c.was].find(fits)
    if (from !== undefined) Object.assign(c, { charset: from.charset ?? null, collation: from.collation ?? null })
    else Object.assign(c, { charset, collation: on ? `${charset}_bin` : (choices?.charsets?.find((x) => x.name === charset)?.collation ?? null) })
  }
  function setUnique(d, c, on) {
    const there = uniques(d, c)
    if (!on) {
      for (const i of there) remove(d, 'indexes', i)
      return
    }
    if (there.length > 0) {
      there[0].drop = false
      return
    }
    const row = addIndex(d)
    Object.assign(row, { kind: d.kind === 'mysql' ? 'unique' : 'constraint', auto: 'uq' })
    setParts(d, row, [{ col: c.id, length: null, desc: false }])
  }

  /** A type as typed: the words after a MySQL one are ticks of their own, and what the new type cannot have is let go. */
  function setType(d, c, text) {
    let type = text.trim()
    if (d.kind === 'mysql') {
      const m = /^(.*?)((?:\s+(?:unsigned|zerofill|signed))+)$/i.exec(type)
      if (m !== null) {
        type = m[1]
        c.unsigned = /unsigned|zerofill/i.test(m[2])
        c.zerofill = /zerofill/i.test(m[2])
      }
    }
    c.type = type
    const what = family(d.kind, type)
    if (d.kind === 'mysql') {
      if (what !== 'int' && (what !== 'num' || /^bit\b/i.test(type))) Object.assign(c, { unsigned: false, zerofill: false })
      if (what !== 'int') c.auto = false
      if (what !== 'text') Object.assign(c, { charset: null, collation: null })
      else if (c.charset === null && c.was?.charset) Object.assign(c, { charset: c.was.charset, collation: c.was.collation })
      if (c.onUpdate !== null && !/^(datetime|timestamp)\b/i.test(type)) c.onUpdate = null
    } else {
      if (what !== 'int') c.identity = null
      if (what !== 'text' && what !== 'own') c.collation = null
      else if (c.collation === null && c.was?.collation) c.collation = c.was.collation
    }
  }
  const WORDS = /^(?:true|false|default|current_\w+|localtime\w*|now|user|session_user)$/i
  /** A default as typed, or a generated column's expression. A bare word where the type takes text gets its quotes here,
   *  in view, instead of failing at the server as the name of a column. */
  function setDefault(d, c, text) {
    const t = text.trim()
    if (c.generated !== null) {
      c.generated = { ...c.generated, expression: t }
      return
    }
    const quotes = ['text', 'date', 'own'].includes(family(d.kind, c.type)) && /^[\p{L}\p{N}_ .:/@-]+$/u.test(t) && !WORDS.test(t)
    c.default = /^null$/i.test(t) ? '' : quotes ? `'${t}'` : t
  }
  const textColumns = (d) => d.columns.filter((c) => !c.drop && !c.locked && family(d.kind, c.type) === 'text')
  /** The table's own character set; with `columns`, every text column's too. */
  function setCharset(d, charset, collation, columns) {
    Object.assign(d, { charset, collation })
    if (columns) convert(d, true)
  }
  /** Every text column with the table's character set, or each back with its own. */
  function convert(d, on) {
    for (const c of textColumns(d)) Object.assign(c, on ? { charset: d.charset, collation: d.collation } : { charset: c.was?.charset ?? null, collation: c.was?.collation ?? null })
  }
  /** Whether every text column has the table's; null with none. */
  function converted(d) {
    const list = textColumns(d)
    return list.length === 0 ? null : list.every((c) => c.charset === d.charset && c.collation === d.collation)
  }

  // ---- Rows

  function addColumn(d, afterId) {
    const c = { ...JSON.parse(JSON.stringify(FRESH[d.kind])), id: d.next++, was: null, drop: false, locked: false, typeLocked: false, text: '' }
    const at = afterId === null || (d.kind === 'postgres' && !d.create) ? -1 : d.columns.findIndex((x) => x.id === afterId)
    d.columns.splice(at < 0 ? d.columns.length : at + 1, 0, c)
    return c
  }
  /** Only a new column moves: an existing one would be rewritten for its place alone, and PostgreSQL adds at the end. */
  function canMove(d, c, by) {
    const to = d.columns.indexOf(c) + by
    return c.was === null && d.readOnly === null && (d.create || d.kind === 'mysql') && to >= 0 && to < d.columns.length
  }
  function move(d, c, by) {
    if (!canMove(d, c, by)) return
    const at = d.columns.indexOf(c)
    d.columns.splice(at, 1)
    d.columns.splice(at + by, 0, c)
  }
  const addRow = (d, part, row) => {
    d[part].push(row)
    return row
  }
  const addIndex = (d) => addRow(d, 'indexes', { id: d.next++, was: null, drop: false, auto: 'ix', name: '', kind: 'index', method: undefined, columns: [], uses: [], locked: false, text: '' })
  const addForeign = (d) => addRow(d, 'foreign', { id: d.next++, was: null, drop: false, auto: true, name: '', columns: [], database: null, table: '', self: false, references: [], onDelete: 'NO ACTION', onUpdate: 'NO ACTION', locked: false, text: '' })
  /** Takes a row out: a new one is gone, one that is there is marked. */
  function remove(d, part, row) {
    if (row.was !== null) {
      row.drop = true
      return
    }
    d[part] = d[part].filter((x) => x !== row)
    if (part !== 'columns') return
    d.primary = d.primary.filter((id) => id !== row.id)
    for (const i of d.indexes) if (i.columns.some((p) => p.col === row.id)) setParts(d, i, i.columns.filter((p) => p.col !== row.id))
    for (const f of d.foreign) {
      f.references = f.references.filter((_, i) => f.columns[i] !== row.id).map((r) => (r === row.id ? '' : r))
      f.columns = f.columns.filter((id) => id !== row.id)
    }
    d.indexes = d.indexes.filter((i) => i.was !== null || i.auto !== 'uq' || i.columns.length > 0)
  }
  const restore = (_d, row) => {
    row.drop = false
  }
  function setParts(d, row, parts) {
    row.columns = parts
    nameIndex(d, row)
  }

  // ---- Names made here, kept in step until the person gives one

  function fit(d, stem, end, taken) {
    for (let n = 1; ; n++) {
      const tail = n === 1 ? end : `_${n}${end}`
      const chars = [...stem]
      while (chars.length > 0 && (d.kind === 'mysql' ? chars.length + tail.length > 64 : bytes(chars.join('') + tail) > 63)) chars.pop()
      const name = chars.join('') + tail
      if (!taken.some((x) => x.toLowerCase() === name.toLowerCase())) return name
    }
  }
  function nameIndex(d, row) {
    if (row.was !== null || row.auto === null) return
    const cols = row.columns.map((p) => columnOf(d, p.col)?.name ?? '').join('_')
    const taken = d.indexes.filter((i) => i !== row).map((i) => i.name)
    if (cols === '') row.name = ''
    else if (d.kind === 'mysql') row.name = row.auto === 'uq' ? fit(d, cols, '_UNIQUE', taken) : fit(d, `idx_${d.name}_${cols}`, '', taken)
    else row.name = fit(d, `${d.name}_${cols}`, row.kind === 'constraint' ? '_key' : '_idx', taken)
  }
  function nameForeign(d, row) {
    if (row.was !== null || !row.auto) return
    const cols = row.columns.map((id) => columnOf(d, id)?.name ?? '').join('_')
    const taken = d.foreign.filter((f) => f !== row).map((f) => f.name)
    row.name = cols === '' ? '' : d.kind === 'mysql' ? fit(d, `fk_${d.name}_${cols}`, '', taken) : fit(d, `${d.name}_${cols}`, '_fkey', taken)
  }
  function renamed(d) {
    for (const i of d.indexes) nameIndex(d, i)
    for (const f of d.foreign) nameForeign(d, f)
  }
  function rename(d, c, name) {
    c.name = name
    renamed(d)
  }
  function renameTable(d, name) {
    d.name = name
    renamed(d)
  }

  // ---- What changed

  const wholeForeign = (d, row) => ({ name: row.name, columns: row.columns.map((id) => columnOf(d, id)?.name ?? ''), database: row.database, table: targetTable(d, row), references: refNames(d, row), onDelete: row.onDelete, onUpdate: row.onUpdate })
  /** What the Host code says a change that stopped part-way (MySQL, where each statement is kept) left to be made, but for
   *  a key that is there: the connection may have gone as it was made. Null with nothing. */
  function leftover(left, table) {
    const { foreign = [], ...rest } = left
    const still = foreign.filter((c) => c.add === undefined || !table.foreign.some((x) => x.name === c.add.name))
    const out = still.length === 0 ? rest : { ...rest, foreign: still }
    return isEmpty(out) ? null : out
  }
  function changes(d) {
    const out = {}
    if (d.create) {
      out.create = true
      out.table = { name: d.name, comment: d.comment, ...(d.kind === 'mysql' && d.charset !== null ? { charset: d.charset, ...(d.collation !== null ? { collation: d.collation } : {}) } : {}) }
    } else {
      const set = {}
      for (const f of ['name', 'comment', ...(d.kind === 'mysql' ? ['charset', 'collation'] : [])]) if (!same(d[f], d.base[f] ?? null)) set[f] = d[f]
      if (!isEmpty(set)) out.table = set
    }
    const columns = []
    d.columns.forEach((c, at) => {
      if (c.was !== null) {
        const set = c.drop ? null : setOf(d, c)
        if (c.drop) columns.push({ was: c.was.name, drop: true })
        else if (!isEmpty(set)) columns.push({ was: c.was.name, set })
        return
      }
      const add = Object.fromEntries(COLUMN[d.kind].map((f) => [f, told(c, f)]))
      const last = d.columns.slice(at + 1).every((x) => x.drop || x.was === null)
      const before = d.columns.slice(0, at).filter((x) => !x.drop).at(-1)
      columns.push({ add, ...(d.create || last ? {} : { after: before === undefined ? null : before.name }) })
    })
    if (columns.length > 0) out.columns = columns
    const primary = keptPrimary(d)
    if (!same(primary, heldPrimary(d).filter((id) => columnOf(d, id)?.drop === false))) out.primary = primary.map((id) => columnOf(d, id).name)
    for (const part of ['indexes', 'foreign']) {
      const list = []
      for (const row of d[part]) {
        const lost = gone(d, row)
        if (row.was === null) {
          if (!lost) list.push({ add: part === 'indexes' ? { name: row.name, kind: row.kind, columns: named(d, row.columns) } : wholeForeign(d, row) })
          continue
        }
        // One whose column goes is dropped by the Host code, which names it on the card; unless its columns were changed here
        const moved = part === 'indexes' ? partsMoved(d, row) : keysMoved(d, row) || refsMoved(d, row) || targetTable(d, row) !== row.was.table
        if (row.drop || (lost && moved)) list.push({ was: row.was.name, drop: true })
        else if (!lost) {
          const set = setOf(d, row)
          if (!isEmpty(set)) list.push({ was: row.was.name, set })
        }
      }
      if (list.length > 0) out[part] = list
    }
    return isEmpty(out) ? null : out
  }
  /** How many things of each part differ. */
  function counts(d) {
    const n = (part) => d[part].filter((row) => state(d, row) !== '').length
    const c = { table: d.create || changes(d)?.table === undefined ? 0 : 1, columns: n('columns'), indexes: n('indexes'), foreign: n('foreign') }
    return { ...c, total: c.table + c.columns + c.indexes + c.foreign }
  }

  /** The first thing still to be filled in, or null. */
  function missing(d) {
    if (d.name.trim() === '') return { code: 'needName', part: 'table' }
    const twice = (rows) => {
      const seen = new Set()
      for (const r of rows) {
        const key = d.kind === 'mysql' ? r.name.toLowerCase() : r.name
        if (seen.has(key)) return r
        seen.add(key)
      }
      return null
    }
    const columns = d.columns.filter((c) => !c.drop)
    for (const c of columns) {
      if (c.name.trim() === '') return { code: 'needName', part: 'columns' }
      if (c.type.trim() === '') return { code: 'needType', part: 'columns', name: c.name }
      if (c.generated !== null && c.generated.expression.trim() === '') return { code: 'needExpression', part: 'columns', name: c.name }
    }
    const indexes = d.indexes.filter((i) => state(d, i) !== 'dropped')
    for (const i of indexes) {
      if (i.columns.length === 0 && !i.locked) return { code: 'needColumns', part: 'indexes', name: i.name }
      if (i.name.trim() === '') return { code: 'needName', part: 'indexes' }
      if (i.columns.some((p) => p.length !== null && !Number.isInteger(p.length))) return { code: 'badLength', part: 'indexes', name: i.name }
    }
    const foreign = d.foreign.filter((f) => state(d, f) !== 'dropped')
    for (const f of foreign) {
      if (f.columns.length === 0 || targetTable(d, f) === '' || f.references.length !== f.columns.length || refNames(d, f).includes('') || f.columns.some((id) => columnOf(d, id) === undefined)) return { code: 'needTarget', part: 'foreign', name: f.name }
      if (f.name.trim() === '') return { code: 'needName', part: 'foreign' }
    }
    for (const [part, rows] of [['columns', columns], ['indexes', indexes], ['foreign', foreign]]) {
      const r = twice(rows)
      if (r !== null) return { code: 'twice', part, name: r.name }
    }
    return null
  }

  // ---- A draft kept with the tab: the changes, put on the table read now

  function putOn(d, kept) {
    let lost = 0
    Object.assign(d, kept.table ?? {})
    const take = (row, set) => {
      Object.assign(row, set)
      if (set.default === null) row.default = ''
    }
    /** The column that has this name now. A new one still without a name is found by that too. */
    const idOf = (name) => d.columns.find((c) => !c.drop && c.name === name)?.id
    for (const c of kept.columns ?? []) {
      if (c.add !== undefined) {
        const row = addColumn(d, null)
        take(row, c.add)
        if (c.after === undefined) continue
        d.columns.pop()
        d.columns.splice(c.after === null ? 0 : d.columns.findIndex((x) => x.id === idOf(c.after)) + 1 || d.columns.length, 0, row)
        continue
      }
      const row = d.columns.find((x) => x.was?.name === c.was)
      if (row === undefined) lost++
      else if (c.drop) row.drop = true
      else take(row, c.set)
    }
    if (kept.primary !== undefined) {
      const ids = kept.primary.map(idOf)
      lost += ids.filter((x) => x === undefined).length
      d.primary = ids.filter((x) => x !== undefined)
    }
    for (const part of ['indexes', 'foreign'])
      for (const c of kept[part] ?? []) {
        const set = { ...(c.add ?? c.set ?? {}) }
        if (set.columns !== undefined) set.columns = part === 'indexes' ? set.columns.map((p) => ({ col: idOf(p.name), length: p.length, desc: p.desc })) : set.columns.map(idOf)
        const broken = (set.columns ?? []).some((x) => (part === 'indexes' ? x.col : x) === undefined)
        const row = c.add !== undefined ? undefined : d[part].find((x) => x.was?.name === c.was)
        if (part === 'foreign' && !broken && (c.add !== undefined || (row !== undefined && !c.drop))) lost += pointed(d, row, set, idOf)
        if (broken || (c.add === undefined && row === undefined)) lost++
        else if (c.add !== undefined) Object.assign(part === 'indexes' ? addIndex(d) : addForeign(d), set, { auto: part === 'indexes' ? null : false })
        else if (c.drop) row.drop = true
        else Object.assign(row, set)
      }
    return lost
  }
  /** The other side of a kept key, in `set`: its own table's columns by id. How many of them are not there any more. */
  function pointed(d, row, set, idOf) {
    const next = { database: null, table: '', ...row?.was, ...set }
    const self = next.database === null && next.table !== '' && next.table === ownName(d)
    const names = set.references ?? (row !== undefined && row.self !== self ? row.was.references : undefined)
    set.self = self
    if (names === undefined) return 0
    set.references = self ? names.map((n) => idOf(n) ?? '') : names
    return self ? names.filter((n) => n !== '' && idOf(n) === undefined).length : 0
  }
  function put(table, revision, kept) {
    const draft = open(table, revision)
    return { lost: putOn(draft, kept), draft }
  }
  function putNew(kind, o, kept) {
    const d = empty(kind, o)
    putOn(d, kept)
    return d
  }

  /** The types offered for what is typed: all of them on an empty field or a whole type. */
  function typesFor(kind, typed, own) {
    const all = [...own, ...TYPES[kind]]
    const t = typed.trim().toLowerCase()
    if (t === '' || /[(\s]/.test(t) || all.some((x) => x.toLowerCase() === t)) return all
    const starts = all.filter((x) => x.toLowerCase().startsWith(t))
    return [...starts, ...all.filter((x) => !starts.includes(x) && x.toLowerCase().includes(t))]
  }

  ;(globalThis.databaseExplorer ??= {}).structure = { FLAGS, family, isSystem, open, blank, put, putNew, flag, setFlag, setType, setDefault, setCharset, convert, converted, leftover, ownName, targetTable, refNames, pointAt, addColumn, addIndex, addForeign, canMove, move, remove, restore, gone, setParts, nameIndex, nameForeign, rename, renameTable, state, changes, counts, missing, typesFor, columnOf }
})()
