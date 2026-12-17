// What the structure editor asks to change (structure editor design, "Applying"): the panel names only the items that are
// new, changed or dropped, by their old name, and the Host code makes the table they give from the one it read itself. A
// piece of SQL in them (a type, a default, an expression) stays one piece: it can neither end nor join another.
import { describe, it, expect } from 'vitest'

const { Refused, applyChanges, checkName, safeText } = await import('../lib/structureChanges.mjs')

const col = (name: string, o: Record<string, unknown> = {}) => ({ name, type: 'int', unsigned: false, zerofill: false, notNull: false, charset: null, collation: null, auto: false, default: null, onUpdate: null, generated: null, comment: '', extras: [], locked: false, text: '', ...o })
const part = (name: string, o: Record<string, unknown> = {}) => ({ name, length: null, desc: false, ...o })
const index = (name: string, columns: object[], o: Record<string, unknown> = {}) => ({ name, kind: 'index', columns, uses: [], locked: false, text: '', ...o })
const fk = (name: string, columns: string[], o: Record<string, unknown> = {}) => ({ name, columns, database: null, table: 'customers', references: ['id'], onDelete: 'RESTRICT', onUpdate: 'CASCADE', locked: false, text: '', ...o })
const table = (o: Record<string, unknown> = {}) => ({
  kind: 'mysql', database: 'shop', name: 'orders', comment: '', charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', readOnly: null,
  columns: [col('id', { notNull: true, auto: true }), col('customer_id'), col('status', { type: 'varchar(32)' }), col('memo')],
  primary: { name: null, columns: [part('id')], locked: false, text: '' },
  indexes: [index('idx_customer', [part('customer_id')]), index('idx_status', [part('status', { length: 8 }), part('memo')])],
  foreign: [fk('fk_customer', ['customer_id'])],
  checks: [], triggers: [], views: [], ...o
})
const refusal = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    if (e instanceof Refused) return [(e as { problem: string }).problem, (e as Error).message]
    throw e
  }
  return null
}
const names = (t: { columns: Array<{ name: string; drop: boolean }> }) => t.columns.filter((c) => !c.drop).map((c) => c.name)

describe('the table the changes give', () => {
  it('is the one read when nothing changed', () => {
    const t = applyChanges(table(), {})
    expect(names(t)).toEqual(['id', 'customer_id', 'status', 'memo'])
    expect(t.columns.every((c: { was: object | null; changed: string[] }) => c.was !== null && c.changed.length === 0)).toBe(true)
    expect(t.primaryChanged).toBe(false)
    expect(t.indexes.some((i: { drop: boolean; changed: string[] }) => i.drop || i.changed.length > 0)).toBe(false)
  })

  it('takes what a changed item says and keeps the rest', () => {
    const t = applyChanges(table(), { columns: [{ was: 'status', set: { type: 'varchar(64)', notNull: true } }] })
    const c = t.columns[2]
    expect(c).toMatchObject({ name: 'status', type: 'varchar(64)', notNull: true, default: null, drop: false })
    expect(c.changed).toEqual(['type', 'notNull'])
    // The same value again is no change
    expect(applyChanges(table(), { columns: [{ was: 'status', set: { type: 'varchar(32)' } }] }).columns[2].changed).toEqual([])
  })

  it('puts a new column after the one it names, by its new name, at the top or at the end', () => {
    const add = (name: string, after?: string | null) => ({ add: { name, type: 'int' }, ...(after === undefined ? {} : { after }) })
    const t = applyChanges(table(), { columns: [{ was: 'status', set: { name: 'state' } }, add('a', 'state'), add('b', 'a'), add('top', null), add('end')] })
    expect(names(t)).toEqual(['top', 'id', 'customer_id', 'state', 'a', 'b', 'memo', 'end'])
    expect(t.columns[4]).toMatchObject({ was: null, name: 'a', notNull: false, default: null, comment: '' })
    expect(refusal(() => applyChanges(table(), { columns: [add('a', 'status2')] }))?.[0]).toBe('bad-input')
  })

  it('follows a renamed column in the indexes and keys that use it, which are not made again for it', () => {
    const t = applyChanges(table(), { columns: [{ was: 'customer_id', set: { name: 'buyer_id' } }, { was: 'id', set: { name: 'no' } }] })
    expect(t.indexes[0]).toMatchObject({ drop: false, changed: [] })
    expect(t.indexes[0].columns.map((c: { name: string }) => c.name)).toEqual(['buyer_id'])
    expect(t.foreign[0]).toMatchObject({ columns: ['buyer_id'], drop: false, changed: [] })
    expect(t.primary.columns.map((c: { name: string }) => c.name)).toEqual(['no'])
    expect(t.primaryChanged).toBe(false)
  })

  it('drops with a column the indexes and keys that use it, and takes it out of the primary key', () => {
    const two = table({ primary: { name: null, columns: [part('id'), part('memo', { length: 4 })], locked: false, text: '' } })
    const t = applyChanges(two, { columns: [{ was: 'memo', drop: true }, { was: 'customer_id', drop: true }] })
    expect(t.indexes.map((i: { drop: boolean; gone: boolean }) => [i.drop, i.gone])).toEqual([[true, true], [true, true]])
    expect(t.foreign[0]).toMatchObject({ drop: true, gone: true })
    expect(t.primary.columns).toEqual([part('id')])
    expect(t.primaryChanged).toBe(true)
    // An index changed so it no longer uses the column stays
    const kept = applyChanges(table(), { columns: [{ was: 'memo', drop: true }], indexes: [{ was: 'idx_status', set: { columns: [part('status')] } }] })
    expect(kept.indexes[1]).toMatchObject({ drop: false, changed: ['columns'] })
  })

  it('keeps an index and a key whose dropped column another one takes the name of', () => {
    // What they are on then reads the same as before, and the server would drop them with the old column
    const swap = { columns: [{ was: 'customer_id', drop: true }, { was: 'memo', set: { name: 'customer_id' } }] }
    const t = applyChanges(table(), { ...swap, indexes: [{ was: 'idx_customer', set: { columns: [part('customer_id')] } }], foreign: [{ was: 'fk_customer', set: { columns: ['customer_id'] } }] })
    expect(t.indexes[0]).toMatchObject({ drop: false, gone: false, changed: ['columns'], columns: [part('customer_id')] })
    expect(t.foreign[0]).toMatchObject({ drop: false, gone: false, changed: ['columns'], columns: ['customer_id'] })
    // Nothing said of them: they go with their column
    const lost = applyChanges(table(), swap)
    expect([lost.indexes[0].gone, lost.foreign[0].gone]).toEqual([true, true])
  })

  it('follows a key that points at its own table through a rename, and drops it with the column it points at', () => {
    const tree = table({ foreign: [fk('fk_up', ['memo'], { table: 'orders' }), fk('fk_customer', ['customer_id'])] })
    const t = applyChanges(tree, { table: { name: 'orders2' }, columns: [{ was: 'id', set: { name: 'no' } }], foreign: [{ was: 'fk_up', set: { onDelete: 'CASCADE' } }] })
    expect(t.foreign[0]).toMatchObject({ self: true, references: ['no'], changed: ['onDelete'] })
    expect(t.foreign[1]).toMatchObject({ self: false, references: ['id'], changed: [] })
    expect(applyChanges(tree, { columns: [{ was: 'id', set: { name: 'no' } }] }).foreign[0]).toMatchObject({ references: ['no'], changed: [] })
    const lost = applyChanges(tree, { columns: [{ was: 'id', drop: true }] })
    expect(lost.foreign.map((f: { gone: boolean }) => f.gone)).toEqual([true, false])
    // Pointed at another column, or another table, it stays
    const other = { columns: [{ was: 'id', drop: true }], foreign: [{ was: 'fk_up', set: { references: ['status'] } }] }
    expect(applyChanges(tree, other).foreign[0]).toMatchObject({ gone: false, changed: ['references'] })
    expect(applyChanges(tree, { columns: [{ was: 'id', drop: true }], foreign: [{ was: 'fk_up', set: { table: 'customers' } }] }).foreign[0]).toMatchObject({ self: false, gone: false, references: ['id'] })
    expect(refusal(() => applyChanges(tree, { foreign: [{ was: 'fk_up', set: { references: ['nope'] } }] }))?.[0]).toBe('bad-input')
    // A new table's own name
    const made = applyChanges(table({ name: '', columns: [], primary: null, indexes: [], foreign: [] }), { create: true, table: { name: 'tree' }, columns: [{ add: { name: 'id', type: 'int' } }, { add: { name: 'up', type: 'int' } }], foreign: [{ add: { name: 'f', columns: ['up'], table: 'tree', references: ['id'], onDelete: 'CASCADE', onUpdate: 'CASCADE' } }] })
    expect(made.foreign[0].self).toBe(true)
  })

  it('keeps the primary key’s order and prefix lengths, adding at its end', () => {
    const two = table({ primary: { name: null, columns: [part('memo', { length: 4 }), part('id')], locked: false, text: '' } })
    const t = applyChanges(two, { primary: ['memo', 'id', 'status'] })
    expect(t.primary.columns).toEqual([part('memo', { length: 4 }), part('id'), part('status')])
    expect(t.primaryChanged).toBe(true)
    // In the key a column holds no NULL
    expect(t.columns.map((c: { notNull: boolean }) => c.notNull)).toEqual([true, false, true, true])
    expect(applyChanges(two, { primary: ['memo', 'id'] }).primaryChanged).toBe(false)
    expect(applyChanges(table(), { primary: [] })).toMatchObject({ primary: null, primaryChanged: true })
  })

  it('makes a table of nothing', () => {
    const t = applyChanges(table({ name: 'reviews', columns: [], primary: null, indexes: [], foreign: [] }), { create: true, columns: [{ add: { name: 'id', type: 'bigint', auto: true } }], primary: ['id'], indexes: [{ add: { name: 'i', kind: 'index', columns: [part('id')] } }], foreign: [{ add: { name: 'f', columns: ['id'], table: 'customers', references: ['id'], onDelete: 'CASCADE', onUpdate: 'CASCADE' } }] })
    expect(t).toMatchObject({ create: true, name: 'reviews' })
    expect(t.columns[0]).toMatchObject({ notNull: true, auto: true })
    expect(t.indexes).toHaveLength(1)
    expect(t.foreign[0]).toMatchObject({ was: null, database: null })
  })
})

describe('what is refused', () => {
  it('an item that is not there, named twice, or with a field it does not have', () => {
    for (const changes of [
      { columns: [{ was: 'nope', drop: true }] },
      { columns: [{ was: 'memo', drop: true }, { was: 'memo', set: { type: 'int' } }] },
      { columns: [{ was: 'memo', set: { type: 7 } }] },
      { columns: [{ was: 'memo', set: { sql: 'x' } }] },
      { columns: [{ add: { name: 'x' } }] },
      { indexes: [{ was: 'idx_status', set: { columns: [part('gone')] } }] },
      { indexes: [{ was: 'idx_status', set: { columns: [] } }] },
      { indexes: [{ was: 'idx_status', set: { kind: 'bitmap' } }] },
      { indexes: [{ was: 'idx_status', set: { columns: [part('status', { length: '1) , (' })] } }] },
      { foreign: [{ add: { name: 'f', columns: ['id'], table: 'customers', references: ['id', 'x'], onDelete: 'CASCADE', onUpdate: 'CASCADE' } }] },
      { foreign: [{ was: 'fk_customer', set: { onDelete: 'DROP' } }] },
      { primary: ['id', 'id'] },
      { primary: ['gone'] },
      { table: { engine: 'x' } },
      { nonsense: 1 },
      null,
      []
    ])
      expect(refusal(() => applyChanges(table(), changes))?.[0], JSON.stringify(changes)).toBe('bad-input')
  })

  it('a name there already, case aside on MySQL, and a table with no column left', () => {
    expect(refusal(() => applyChanges(table(), { columns: [{ was: 'memo', set: { name: 'Status' } }] }))).toEqual(['name-taken', 'Status'])
    expect(refusal(() => applyChanges(table(), { columns: [{ was: 'memo', set: { name: 'status' } }, { was: 'status', drop: true }] }))).toBe(null)
    expect(refusal(() => applyChanges({ ...table(), kind: 'postgres' }, { columns: [{ was: 'memo', set: { name: 'Status' } }] }))).toBe(null)
    expect(refusal(() => applyChanges(table(), { indexes: [{ was: 'idx_status', set: { name: 'IDX_CUSTOMER' } }] }))?.[0]).toBe('name-taken')
    expect(refusal(() => applyChanges(table(), { columns: ['id', 'customer_id', 'status', 'memo'].map((was) => ({ was, drop: true })) }))?.[0]).toBe('no-column')
  })

  it('a locked item changed past its name, and any change of a table that is only read', () => {
    const t = table({ columns: [col('id'), col('geo', { locked: true })], primary: { name: null, columns: [part('id')], locked: true, text: 'x' }, indexes: [index('f', [], { locked: true, uses: ['geo'] })], foreign: [] })
    expect(refusal(() => applyChanges(t, { columns: [{ was: 'geo', set: { name: 'place' } }] }))).toBe(null)
    for (const changes of [{ columns: [{ was: 'geo', set: { notNull: true } }] }, { primary: ['id', 'geo'] }, { columns: [{ was: 'id', drop: true }] }, { indexes: [{ was: 'f', set: { name: 'g' } }] }]) expect(refusal(() => applyChanges(t, changes))?.[0], JSON.stringify(changes)).toBe('locked')
    expect(applyChanges(t, { columns: [{ was: 'geo', drop: true }] }).indexes[0]).toMatchObject({ drop: true, gone: true })
    expect(refusal(() => applyChanges(table({ readOnly: 'system' }), { columns: [{ was: 'memo', drop: true }] }))?.[0]).toBe('read-only')
  })

  it('an existing column made generated, or its generated kind changed', () => {
    expect(refusal(() => applyChanges(table(), { columns: [{ was: 'memo', set: { generated: { expression: 'id + 1', stored: true } } }] }))?.[0]).toBe('generated')
    const g = table({ columns: [col('id'), col('twice', { generated: { expression: '`id` * 2', stored: true } })], primary: null, indexes: [], foreign: [] })
    expect(refusal(() => applyChanges(g, { columns: [{ was: 'twice', set: { generated: { expression: '`id` * 2', stored: false } } }] }))?.[0]).toBe('generated')
    expect(applyChanges(g, { columns: [{ was: 'twice', set: { generated: { expression: '`id` * 3', stored: true } } }] }).columns[1].changed).toEqual(['generated'])
    expect(applyChanges(g, { columns: [{ was: 'twice', set: { generated: null } }] }).columns[1].changed).toEqual(['generated'])
  })
})

describe('a name', () => {
  it('is 1 to 64 characters on MySQL and 63 bytes on PostgreSQL, with no NUL and no space at its end', () => {
    for (const [kind, name] of [['mysql', 'a'.repeat(64)], ['mysql', '주문 `내역`'], ['postgres', '가'.repeat(21)], ['postgres', 'a"b.c']]) expect(refusal(() => checkName(kind, name)), name).toBe(null)
    for (const [kind, name] of [['mysql', 'a'.repeat(65)], ['mysql', ''], ['mysql', 'a\0'], ['mysql', 'a '], ['postgres', '가'.repeat(22)]]) expect(refusal(() => checkName(kind, name))?.[0], name).toBe('bad-name')
  })
})

describe('a piece of SQL the person typed', () => {
  it('may be an expression of any shape', () => {
    for (const [kind, text] of [['mysql', "concat('a;b', `c--d`, \"x\\\"y\")"], ['mysql', '(`a` + 1) * 2'], ['mysql', "'it''s'"], ['postgres', "now() + interval '1 day'"], ['postgres', "'{\"a\": 1}'::jsonb"], ['postgres', "E'a\\'b' || $x$ ; -- $x$"], ['postgres', 'ARRAY[1, 2]'], ['postgres', "a #>> '{b,c}'"]])
      expect(refusal(() => safeText(kind, text)), text).toBe(null)
  })

  it('never ends the statement, opens a comment, or goes on to a clause after a comma', () => {
    for (const [kind, text] of [['mysql', '1; DROP TABLE x'], ['mysql', '1 -- '], ['mysql', '1 # x'], ['mysql', '1 /* x'], ['mysql', "'open"], ['mysql', '`open'], ['mysql', '(1'], ['mysql', '1)'], ['mysql', '0, DROP COLUMN b'], ['mysql', "'a\\'"], ['mysql', 'a\0'], ['mysql', ''], ['mysql', '  '], ['postgres', "'a\\'; DROP TABLE x; --'"], ['postgres', '$x$ open'], ['postgres', '1 -- '], ['postgres', '[1'], ['postgres', '(1]'], ['postgres', "U&'x' , 2"]])
      expect(refusal(() => safeText(kind, text))?.[0], text).toBe('bad-text')
  })
})
