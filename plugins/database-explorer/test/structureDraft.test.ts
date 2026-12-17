// The structure tab's draft (structure editor design, "The tab"): what each tick means and when it can be ticked, what
// changed and how it is told to the Host code, and the draft put back after a restart. No DOM.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { structure: S } = loadUi(['lib/structure.js'], { TextEncoder })
const { applyChanges } = await import('../lib/structureChanges.mjs')
/** Objects of the page's own realm compared as the JSON they are sent as. */
const plain = (x: unknown) => JSON.parse(JSON.stringify(x ?? null))

const part = (name: string, length: number | null = null, desc = false) => ({ name, length, desc })
const col = (name: string, type: string, more: object = {}) => ({ name, type, unsigned: false, zerofill: false, notNull: false, charset: null, collation: null, auto: false, default: null, onUpdate: null, generated: null, comment: '', extras: [], locked: false, text: '', ...more })
const MY = {
  kind: 'mysql', database: 'shop', name: 'orders', server: 'MySQL 8.4.11', comment: '주문', charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', engine: 'InnoDB', rows: 240, readOnly: null,
  columns: [
    col('id', 'bigint', { notNull: true, auto: true }),
    col('customer_id', 'bigint', { notNull: true }),
    col('status', 'varchar(32)', { notNull: true, charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', default: "'new'" }),
    col('total', 'decimal(10,2)', { notNull: true }),
    col('memo', 'text', { charset: 'utf8mb4', collation: 'utf8mb4_bin' }),
    col('twice', 'int', { generated: { expression: '`total` * 2', stored: true } })
  ],
  primary: { name: null, columns: [part('id')], locked: false, text: '' },
  indexes: [
    { name: 'idx_c', kind: 'index', columns: [part('customer_id'), part('status', 10, true)], uses: [], locked: false, text: '' },
    { name: 'status_UNIQUE', kind: 'unique', columns: [part('status')], uses: [], locked: false, text: '' },
    { name: 'k_fn', kind: 'index', columns: [], uses: ['memo'], locked: true, text: 'KEY `k_fn` (lower(`memo`))' }
  ],
  foreign: [{ name: 'fk_c', columns: ['customer_id'], database: null, table: 'customers', references: ['id'], onDelete: 'NO ACTION', onUpdate: 'NO ACTION', locked: false, text: '' }],
  checks: [], triggers: [], views: []
}
const pcol = (name: string, type: string, more: object = {}) => ({ name, type, notNull: false, default: null, identity: null, generated: null, collation: null, comment: '', typeLocked: false, locked: false, uses: [], text: '', ...more })
const PG = {
  ...MY, kind: 'postgres', database: 'public', server: 'PostgreSQL 17.12', charset: undefined, encoding: 'UTF8', engine: undefined,
  columns: [pcol('id', 'bigint', { notNull: true, identity: 'always' }), pcol('email', 'character varying(80)'), pcol('n', 'integer', { default: '5' }), pcol('g', 'integer', { generated: { expression: '(n * 2)', stored: true } })],
  indexes: [{ name: 'orders_email_key', kind: 'constraint', columns: [part('email')], uses: [], locked: false, text: '' }], foreign: []
}
const CHOICES = { charsets: [{ name: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci' }, { name: 'latin1', collation: 'latin1_swedish_ci' }], collations: [], types: ['mood'], version: 80411, defaults: { charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci' } }
const my = () => S.open(MY, 'rev1')
const pg = () => S.open(PG, 'rev1')
const by = (d: any, name: string) => d.columns.find((c: any) => c.name === name)
const ix = (d: any, name: string) => d.indexes.find((i: any) => i.name === name)
const flag = (d: any, name: string, f: string) => S.flag(d, by(d, name), f)
const changes = (d: any) => plain(S.changes(d))

describe('a tick', () => {
  it('says what the column is, and cannot be where it means nothing', () => {
    const d = my()
    expect(S.FLAGS.mysql).toEqual(['PK', 'NN', 'UQ', 'B', 'UN', 'ZF', 'AI', 'G'])
    expect(S.FLAGS.postgres).toEqual(['PK', 'NN', 'UQ', 'ID', 'G'])
    expect(plain(S.FLAGS.mysql.map((f: string) => flag(d, 'id', f)))).toEqual([{ on: true, off: false }, { on: true, off: true }, { on: false, off: false }, { on: false, off: true }, { on: false, off: false }, { on: false, off: false }, { on: true, off: false }, { on: false, off: true }])
    expect(plain(flag(d, 'status', 'UQ'))).toEqual({ on: true, off: false })
    expect(plain(flag(d, 'memo', 'B'))).toEqual({ on: true, off: false })
    expect(plain(flag(d, 'status', 'UN'))).toEqual({ on: false, off: true })
    // Another column's counter needs a key of its own
    expect(flag(d, 'total', 'AI').off).toBe(true)
    expect(flag(d, 'customer_id', 'AI').off).toBe(false)
    // MySQL keeps a stored column's values when it stops being generated, PostgreSQL from 13
    expect(plain(flag(d, 'twice', 'G'))).toEqual({ on: true, off: false })
    expect(flag(S.open({ ...PG, server: 'PostgreSQL 12.4' }, 'r'), 'g', 'G').off).toBe(true)
    expect(flag(S.open({ ...MY, readOnly: 'system' }, 'r'), 'id', 'PK').off).toBe(true)
  })

  it('brings along what goes with it', () => {
    const d = my()
    S.setFlag(d, by(d, 'total'), 'ZF', true, CHOICES)
    expect(by(d, 'total')).toMatchObject({ zerofill: true, unsigned: true })
    expect(plain(flag(d, 'total', 'UN'))).toEqual({ on: true, off: true })
    S.setFlag(d, by(d, 'customer_id'), 'AI', true, CHOICES)
    expect(by(d, 'id').auto).toBe(false)
    expect(by(d, 'customer_id')).toMatchObject({ auto: true, notNull: true })
    S.setFlag(d, by(d, 'memo'), 'PK', true, CHOICES)
    expect(by(d, 'memo').notNull).toBe(true)
    expect(changes(d).primary).toEqual(['id', 'memo'])
    S.setFlag(d, by(d, 'status'), 'B', true, CHOICES)
    expect(by(d, 'status').collation).toBe('utf8mb4_bin')
    S.setFlag(d, by(d, 'memo'), 'B', false, CHOICES)
    expect(by(d, 'memo').collation).toBe('utf8mb4_0900_ai_ci')
  })

  it('gives back what it wrote over when it is taken off again', () => {
    const toggled = (d: any, name: string, f: string) => {
      const on = flag(d, name, f).on
      S.setFlag(d, by(d, name), f, !on, CHOICES)
      S.setFlag(d, by(d, name), f, on, CHOICES)
      return S.changes(d)
    }
    const two = () => S.open({ ...MY, primary: { ...MY.primary, columns: [part('id'), part('customer_id')] } }, 'rev1')
    const loose = () => S.open({ ...MY, columns: MY.columns.map((c) => (c.name === 'customer_id' ? { ...c, default: '7', notNull: false } : c)) }, 'rev1')
    for (const f of ['PK', 'AI']) expect(toggled(loose(), 'customer_id', f), f).toBe(null)
    for (const [name, f] of [['id', 'PK'], ['memo', 'PK'], ['status', 'PK'], ['memo', 'NN'], ['status', 'UQ'], ['total', 'UQ'], ['memo', 'B'], ['status', 'B'], ['total', 'UN'], ['total', 'ZF'], ['id', 'AI'], ['customer_id', 'AI'], ['twice', 'G']]) expect(toggled(two(), name, f), `${f} of ${name}`).toBe(null)
    const serial = () => S.open({ ...PG, columns: PG.columns.map((c) => (c.name === 'n' ? { ...c, notNull: true, default: "nextval('n_seq'::regclass)" } : c)) }, 'rev1')
    for (const [name, f] of [['id', 'PK'], ['id', 'ID'], ['n', 'ID'], ['email', 'PK'], ['g', 'G']]) expect(toggled(serial(), name, f), `${f} of ${name}`).toBe(null)
    // The key's columns keep their order, whichever went first
    const d = two()
    S.setFlag(d, by(d, 'id'), 'PK', false, CHOICES)
    S.setFlag(d, by(d, 'memo'), 'PK', true, CHOICES)
    S.setFlag(d, by(d, 'id'), 'PK', true, CHOICES)
    expect(changes(d).primary).toEqual(['id', 'customer_id', 'memo'])
    // What another tick still needs stays
    const e = loose()
    S.setFlag(e, by(e, 'customer_id'), 'PK', true, CHOICES)
    S.setFlag(e, by(e, 'customer_id'), 'AI', true, CHOICES)
    S.setFlag(e, by(e, 'customer_id'), 'PK', false, CHOICES)
    expect(by(e, 'customer_id').notNull).toBe(true)
    // As it was before the tick, not as it was read
    const h = my()
    S.setFlag(h, by(h, 'total'), 'UN', true, CHOICES)
    S.setFlag(h, by(h, 'total'), 'ZF', true, CHOICES)
    S.setFlag(h, by(h, 'total'), 'ZF', false, CHOICES)
    expect(by(h, 'total')).toMatchObject({ unsigned: true, zerofill: false })
    const c = S.addColumn(h, null)
    S.setType(h, c, 'int')
    S.setDefault(h, c, '5')
    S.setFlag(h, c, 'G', true, CHOICES)
    S.setFlag(h, c, 'G', false, CHOICES)
    expect(c.default).toBe('5')
    // A draft put back after a restart knows only what was read
    const k = S.put(MY, 'rev1', { columns: [{ was: 'total', set: { unsigned: true, zerofill: true } }] }).draft
    S.setFlag(k, by(k, 'total'), 'ZF', false, CHOICES)
    expect(S.changes(k)).toBe(null)
  })

  it('makes a unique index by the server’s own name, takes it back, and drops the one there', () => {
    const d = my()
    const total = by(d, 'total')
    S.setFlag(d, total, 'UQ', true, CHOICES)
    expect(plain(ix(d, 'total_UNIQUE'))).toMatchObject({ kind: 'unique', was: null })
    // Its name follows the column while nobody named it
    S.rename(d, total, 'sum')
    expect(ix(d, 'sum_UNIQUE')).toBeTruthy()
    S.setFlag(d, total, 'UQ', false, CHOICES)
    expect(d.indexes).toHaveLength(3)
    S.setFlag(d, by(d, 'status'), 'UQ', false, CHOICES)
    expect(ix(d, 'status_UNIQUE').drop).toBe(true)
    expect(changes(d).indexes).toEqual([{ was: 'status_UNIQUE', drop: true }])
    S.setFlag(d, by(d, 'status'), 'UQ', true, CHOICES)
    expect(changes(d).indexes).toBe(undefined)
    const p = pg()
    S.setFlag(p, by(p, 'n'), 'UQ', true, CHOICES)
    expect(plain(ix(p, 'orders_n_key'))).toMatchObject({ kind: 'constraint' })
    S.rename(p, by(p, 'n'), '가'.repeat(21))
    expect(new TextEncoder().encode(p.indexes.at(-1).name).length).toBeLessThanOrEqual(63)
  })

  it('gives PostgreSQL an identity, and a generated column its expression in place of a default', () => {
    const d = pg()
    S.setFlag(d, by(d, 'n'), 'ID', true, CHOICES)
    expect(by(d, 'n')).toMatchObject({ identity: 'default', default: '', notNull: true })
    expect(flag(d, 'email', 'ID').off).toBe(true)
    const c = S.addColumn(d, null)
    S.setType(d, c, 'int')
    S.setFlag(d, c, 'G', true, CHOICES)
    expect(plain(c.generated)).toEqual({ expression: '', stored: true })
    expect(S.flag(d, c, 'ID').off).toBe(true)
    S.setDefault(d, c, 'n + 1')
    expect(c.generated.expression).toBe('n + 1')
    expect(flag(d, 'n', 'G').off).toBe(true)
  })
})

describe('a type and a default as typed', () => {
  it('takes the words after a MySQL type as its ticks, and lets go what the new type cannot have', () => {
    const d = my()
    const c = by(d, 'customer_id')
    S.setType(d, c, ' INT(11) unsigned ')
    expect(c).toMatchObject({ type: 'INT(11)', unsigned: true })
    S.setType(d, c, 'varchar(20)')
    expect(c).toMatchObject({ unsigned: false, zerofill: false, auto: false })
    const m = by(d, 'memo')
    S.setType(d, m, 'int')
    expect(m).toMatchObject({ charset: null, collation: null })
    S.setType(d, m, 'longtext')
    expect(m).toMatchObject({ charset: 'utf8mb4', collation: 'utf8mb4_bin' })
  })
  it('puts quotes round a bare word where the type takes text, where the person sees them', () => {
    const d = my()
    const set = (name: string, text: string) => (S.setDefault(d, by(d, name), text), by(d, name).default)
    expect(set('status', 'paid')).toBe("'paid'")
    expect(set('status', "it's")).toBe("it's")
    expect(set('status', "'x'")).toBe("'x'")
    expect(set('status', '7')).toBe("'7'")
    expect(set('status', ' NULL ')).toBe('')
    expect(set('total', '1.5')).toBe('1.5')
    S.setType(d, by(d, 'memo'), 'datetime')
    expect(set('memo', 'CURRENT_TIMESTAMP')).toBe('CURRENT_TIMESTAMP')
    expect(set('memo', '2026-01-02 03:04')).toBe("'2026-01-02 03:04'")
    expect(set('memo', 'now()')).toBe('now()')
    const p = pg()
    S.setType(p, by(p, 'email'), 'mood')
    S.setDefault(p, by(p, 'email'), 'ok')
    expect(by(p, 'email').default).toBe("'ok'")
    S.setType(p, by(p, 'n'), 'boolean')
    S.setDefault(p, by(p, 'n'), 'true')
    expect(by(p, 'n').default).toBe('true')
  })
})

describe('what is told to the Host code', () => {
  it('is nothing until something differs, and nothing again when it is put back', () => {
    const d = my()
    expect(S.changes(d)).toBe(null)
    expect(plain(S.counts(d))).toEqual({ table: 0, columns: 0, indexes: 0, foreign: 0, total: 0 })
    const c = by(d, 'status')
    c.comment = 'x'
    S.rename(d, c, 'state')
    expect(S.state(d, c)).toBe('changed')
    S.rename(d, c, 'status')
    c.comment = ''
    expect(S.state(d, c)).toBe('')
    expect(S.changes(d)).toBe(null)
  })

  it('names what changed by the name it had, and everything in it by the names after', () => {
    const d = my()
    d.name = 'orders2'
    d.comment = '새'
    S.rename(d, by(d, 'customer_id'), 'buyer_id')
    S.setType(d, by(d, 'total'), 'decimal(12,2)')
    S.setDefault(d, by(d, 'status'), '')
    const added = S.addColumn(d, by(d, 'buyer_id').id)
    S.rename(d, added, 'shipped_at')
    S.setType(d, added, 'datetime')
    const i = S.addIndex(d)
    S.setParts(d, i, [{ col: by(d, 'buyer_id').id, length: null, desc: false }, { col: added.id, length: null, desc: true }])
    const f = S.addForeign(d)
    Object.assign(f, { columns: [added.id], table: 'days', references: ['d'], onDelete: 'CASCADE' })
    S.nameForeign(d, f)
    S.remove(d, 'indexes', ix(d, 'k_fn'))
    const c = changes(d)
    expect(c).toEqual({
      table: { name: 'orders2', comment: '새' },
      columns: [
        { was: 'customer_id', set: { name: 'buyer_id' } },
        { add: { name: 'shipped_at', type: 'datetime', notNull: false, default: null, comment: '', collation: null, generated: null, unsigned: false, zerofill: false, charset: null, auto: false, onUpdate: null }, after: 'buyer_id' },
        { was: 'status', set: { default: null } },
        { was: 'total', set: { type: 'decimal(12,2)' } }
      ],
      indexes: [{ was: 'k_fn', drop: true }, { add: { name: 'idx_orders2_buyer_id_shipped_at', kind: 'index', columns: [part('buyer_id'), part('shipped_at', null, true)] } }],
      foreign: [{ add: { name: 'fk_orders2_shipped_at', columns: ['shipped_at'], database: null, table: 'days', references: ['d'], onDelete: 'CASCADE', onUpdate: 'NO ACTION' } }]
    })
    expect(plain(S.counts(d))).toEqual({ table: 1, columns: 4, indexes: 2, foreign: 1, total: 8 })
    // The Host code takes it as it is
    expect(applyChanges(MY as never, c).columns.map((x: { name: string }) => x.name)).toEqual(['id', 'buyer_id', 'shipped_at', 'status', 'total', 'memo', 'twice'])
  })

  it('takes the indexes and keys of a dropped column along, and gives them back with it', () => {
    const d = my()
    S.remove(d, 'columns', by(d, 'customer_id'))
    expect([S.state(d, by(d, 'customer_id')), S.state(d, ix(d, 'idx_c')), S.state(d, d.foreign[0])]).toEqual(['dropped', 'dropped', 'dropped'])
    expect(S.gone(d, ix(d, 'idx_c'))).toBe(true)
    S.remove(d, 'columns', by(d, 'memo'))
    expect(S.gone(d, ix(d, 'k_fn'))).toBe(true)
    // Only the columns are named: the Host code drops the rest and says so on the card
    expect(changes(d)).toEqual({ columns: [{ was: 'customer_id', drop: true }, { was: 'memo', drop: true }] })
    expect(S.counts(d).total).toBe(5)
    S.restore(d, by(d, 'customer_id'))
    S.restore(d, by(d, 'memo'))
    expect(S.changes(d)).toBe(null)
    // A new column is just taken out
    const c = S.addColumn(d, null)
    S.remove(d, 'columns', c)
    expect(S.changes(d)).toBe(null)
    expect(d.columns).toHaveLength(6)
  })

  it('places a new column where it stands: MySQL first, between or last, PostgreSQL always last', () => {
    const d = my()
    const a = S.addColumn(d, null)
    S.rename(d, a, 'a')
    S.setType(d, a, 'int')
    expect(changes(d).columns[0]).not.toHaveProperty('after')
    expect([S.canMove(d, a, -1), S.canMove(d, a, 1), S.canMove(d, by(d, 'id'), 1)]).toEqual([true, false, false])
    for (let i = 0; i < 6; i++) S.move(d, a, -1)
    expect(changes(d).columns[0].after).toBe(null)
    S.move(d, a, 1)
    expect(changes(d).columns[0].after).toBe('id')
    const p = pg()
    const b = S.addColumn(p, by(p, 'id').id)
    S.rename(p, b, 'b')
    expect(p.columns.at(-1)).toBe(b)
    expect(S.canMove(p, b, -1)).toBe(false)
    expect(changes(p).columns[0]).not.toHaveProperty('after')
  })

  it('starts a new table with an id, and tells all of it', () => {
    const d = S.blank('mysql', { database: 'shop', server: 'MySQL 8.4.11', defaults: CHOICES.defaults })
    expect(plain([d.columns.length, d.columns[0].name, S.flag(d, d.columns[0], 'PK').on, S.flag(d, d.columns[0], 'AI').on])).toEqual([1, 'id', true, true])
    d.name = 'reviews'
    const c = S.addColumn(d, null)
    S.rename(d, c, 'body')
    S.setType(d, c, 'text')
    S.setFlag(d, c, 'UQ', true, CHOICES)
    S.move(d, c, -1)
    expect(changes(d)).toMatchObject({ create: true, table: { name: 'reviews', charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci' }, columns: [{ add: { name: 'body', type: 'text' } }, { add: { name: 'id', type: 'bigint', auto: true, notNull: true } }], primary: ['id'], indexes: [{ add: { name: 'body_UNIQUE' } }] })
    const p = S.blank('postgres', { database: 'public', server: 'PostgreSQL 17.12', defaults: {} })
    expect(p.columns[0]).toMatchObject({ name: 'id', type: 'bigint', identity: 'always', notNull: true })
    p.name = 'r'
    expect(changes(p)).toMatchObject({ create: true, table: { name: 'r' }, primary: ['id'] })
    expect(changes(p).table).not.toHaveProperty('charset')
  })

  it('sets every text column with the table’s new character set when asked to', () => {
    const d = my()
    S.setCharset(d, 'latin1', 'latin1_swedish_ci', true)
    expect(plain([by(d, 'status').charset, by(d, 'memo').collation, by(d, 'total').charset])).toEqual(['latin1', 'latin1_swedish_ci', null])
    expect(changes(d)).toMatchObject({ table: { charset: 'latin1', collation: 'latin1_swedish_ci' }, columns: [{ was: 'status', set: { charset: 'latin1', collation: 'latin1_swedish_ci' } }, { was: 'memo', set: { charset: 'latin1', collation: 'latin1_swedish_ci' } }] })
    const e = my()
    S.setCharset(e, 'latin1', 'latin1_swedish_ci', false)
    expect(changes(e)).toEqual({ table: { charset: 'latin1', collation: 'latin1_swedish_ci' } })
  })
})

describe('the text columns beside their table', () => {
  it('go along when asked, and back to their own when not', () => {
    const d = my()
    expect(S.converted(d)).toBe(false)
    S.setCharset(d, 'latin1', 'latin1_swedish_ci', false)
    S.convert(d, true)
    expect(S.converted(d)).toBe(true)
    expect(by(d, 'memo').collation).toBe('latin1_swedish_ci')
    S.convert(d, false)
    expect(changes(d)).toEqual({ table: { charset: 'latin1', collation: 'latin1_swedish_ci' } })
    // Nothing to ask about a table with no text in it
    for (const name of ['status', 'memo']) S.remove(d, 'columns', by(d, name))
    expect(S.converted(d)).toBe(null)
  })
})

describe('after a change that stopped part-way', () => {
  it('keeps what the Host code says is left, but for the keys that are there after all', () => {
    const key = { add: { name: 'fk_c', columns: ['customer_id'], database: null, table: 'customers', references: ['id'], onDelete: 'CASCADE', onUpdate: 'NO ACTION' } }
    const left = { table: { comment: 'x' }, foreign: [key] }
    const now = { ...MY, foreign: [] }
    expect(S.leftover(left, now)).toEqual(left)
    expect(changes(S.put(now, 'rev2', S.leftover(left, now)).draft)).toEqual(left)
    // The connection went as it was made
    expect(plain(S.leftover(left, MY))).toEqual({ table: { comment: 'x' } })
    expect(S.leftover({ foreign: [key] }, MY)).toBe(null)
  })
})

describe('a key to its own table', () => {
  const TREE = { ...MY, foreign: [{ ...MY.foreign[0], name: 'fk_up', table: 'orders', references: ['id'] }, MY.foreign[0]] }
  const tree = () => S.open(TREE, 'rev1')
  it('follows the columns it points at, a rename of the table beside it', () => {
    const d = tree()
    expect(plain(d.foreign.map((f: any) => [f.self, S.refNames(d, f)]))).toEqual([[true, ['id']], [false, ['id']]])
    S.renameTable(d, 'orders2')
    S.rename(d, by(d, 'id'), 'no')
    expect(plain(d.foreign.map((f: any) => S.refNames(d, f)))).toEqual([['no'], ['id']])
    expect(S.state(d, d.foreign[0])).toBe('')
    expect(changes(d)).not.toHaveProperty('foreign')
    S.pointAt(d, d.foreign[1], 'orders')
    expect(plain([d.foreign[1].self, S.refNames(d, d.foreign[1])])).toEqual([true, ['']])
    d.foreign[1].references = [by(d, 'no').id]
    S.rename(d, by(d, 'no'), 'nr')
    expect(changes(d).foreign).toEqual([{ was: 'fk_c', set: { table: 'orders', references: ['nr'] } }])
    expect(applyChanges(TREE as never, changes(d)).foreign.map((f: { self: boolean; references: string[] }) => [f.self, f.references])).toEqual([[true, ['nr']], [true, ['nr']]])
    const kept = plain(S.changes(d))
    const back = S.put(TREE, 'rev1', kept)
    expect(back.lost).toBe(0)
    expect(changes(back.draft)).toEqual(kept)
    S.rename(back.draft, by(back.draft, 'nr'), 'n')
    expect(changes(back.draft).foreign[0].set.references).toEqual(['n'])
    // Pointed at another table again
    S.pointAt(d, d.foreign[0], 'customers')
    d.foreign[0].references = ['id']
    expect(changes(d).foreign[0]).toEqual({ was: 'fk_up', set: { table: 'customers' } })
    const other = S.put(TREE, 'rev1', plain(S.changes(d))).draft
    expect(plain([other.foreign[0].self, other.foreign[0].references])).toEqual([false, ['id']])
  })
  it('goes with the column it points at', () => {
    const d = tree()
    S.remove(d, 'columns', by(d, 'id'))
    expect(d.foreign.map((f: any) => S.state(d, f))).toEqual(['dropped', ''])
    expect(changes(d)).toEqual({ columns: [{ was: 'id', drop: true }] })
    S.restore(d, by(d, 'id'))
    expect(S.changes(d)).toBe(null)
  })
  it('is one in a new table too, by whatever name it gets', () => {
    const d = S.blank('mysql', { database: 'shop', server: 'MySQL 8.4.11', defaults: CHOICES.defaults })
    S.renameTable(d, 'tree')
    const up = S.addColumn(d, null)
    S.rename(d, up, 'up')
    S.setType(d, up, 'bigint')
    const f = S.addForeign(d)
    f.columns = [up.id]
    S.pointAt(d, f, 'tree')
    f.references = [d.columns[0].id]
    S.nameForeign(d, f)
    S.renameTable(d, 'trees')
    expect(changes(d).foreign).toEqual([{ add: { name: 'fk_trees_up', columns: ['up'], database: null, table: 'trees', references: ['id'], onDelete: 'NO ACTION', onUpdate: 'NO ACTION' } }])
    expect(S.missing(d)).toBe(null)
    const back = S.putNew('mysql', { database: 'shop', server: 'MySQL 8.4.11', defaults: CHOICES.defaults }, plain(S.changes(d)))
    expect(back.foreign[0].self).toBe(true)
    // The column it points at is taken out: it has to be picked again
    const c = S.addColumn(d, null)
    S.rename(d, c, 'c')
    S.setType(d, c, 'int')
    f.references = [c.id]
    S.remove(d, 'columns', c)
    expect(plain(S.missing(d))).toMatchObject({ code: 'needTarget' })
  })
})

describe('what is missing', () => {
  it('is said before anything is asked of the server', () => {
    const d = my()
    expect(S.missing(d)).toBe(null)
    const c = S.addColumn(d, null)
    expect(plain(S.missing(d))).toEqual({ code: 'needName', part: 'columns' })
    S.rename(d, c, 'x')
    expect(plain(S.missing(d))).toEqual({ code: 'needType', part: 'columns', name: 'x' })
    S.setType(d, c, 'int')
    S.setFlag(d, c, 'G', true, CHOICES)
    expect(plain(S.missing(d))).toMatchObject({ code: 'needExpression', name: 'x' })
    S.setDefault(d, c, '1')
    S.rename(d, c, 'STATUS')
    expect(plain(S.missing(d))).toMatchObject({ code: 'twice', name: 'STATUS' })
    S.rename(d, c, 'x')
    const i = S.addIndex(d)
    expect(plain(S.missing(d))).toMatchObject({ code: 'needColumns', part: 'indexes' })
    S.setParts(d, i, [{ col: c.id, length: null, desc: false }])
    const f = S.addForeign(d)
    expect(plain(S.missing(d))).toMatchObject({ code: 'needTarget', part: 'foreign' })
    S.remove(d, 'foreign', f)
    // A prefix that is no number is said, not taken for the whole column
    S.setParts(d, i, [{ col: c.id, length: '1O', desc: false }])
    expect(plain(S.missing(d))).toEqual({ code: 'badLength', part: 'indexes', name: i.name })
    S.setParts(d, i, [{ col: c.id, length: 10, desc: false }])
    // A pair whose column is taken out goes whole
    const x = S.addColumn(d, null)
    const g = S.addForeign(d)
    Object.assign(g, { name: 'g', columns: [x.id, c.id], table: 'days', references: ['a', 'b'] })
    S.remove(d, 'columns', x)
    expect(plain([g.columns, g.references])).toEqual([[c.id], ['b']])
    S.remove(d, 'foreign', g)
    d.name = ' '
    expect(plain(S.missing(d))).toEqual({ code: 'needName', part: 'table' })
  })
})

describe('a draft kept with the tab', () => {
  it('is put back as it was', () => {
    const d = my()
    S.rename(d, by(d, 'customer_id'), 'buyer_id')
    S.setFlag(d, by(d, 'buyer_id'), 'PK', true, CHOICES)
    const c = S.addColumn(d, by(d, 'id').id)
    S.rename(d, c, 'x')
    S.setType(d, c, 'int')
    S.remove(d, 'columns', by(d, 'memo'))
    S.setParts(d, ix(d, 'idx_c'), [{ col: c.id, length: null, desc: true }])
    const f = S.addForeign(d)
    Object.assign(f, { name: 'fk_x', columns: [c.id], table: 't', references: ['id'] })
    d.foreign[0].onDelete = 'CASCADE'
    d.comment = 'c'
    const kept = plain(S.changes(d))
    const back = S.put(MY, 'rev1', kept)
    expect(back.lost).toBe(0)
    expect(changes(back.draft)).toEqual(kept)
  })
  it('puts back what still fits on a table that changed since, and counts what does not', () => {
    const d = my()
    S.rename(d, by(d, 'total'), 'sum')
    by(d, 'status').comment = 's'
    S.setParts(d, ix(d, 'idx_c'), [{ col: by(d, 'sum').id, length: null, desc: false }])
    const kept = plain(S.changes(d))
    const back = S.put({ ...MY, columns: MY.columns.filter((c) => c.name !== 'total') }, 'rev2', kept)
    expect(back.lost).toBe(2)
    expect(changes(back.draft)).toEqual({ columns: [{ was: 'status', set: { comment: 's' } }] })
  })
  it('puts back a new table, its nameless columns too', () => {
    const d = S.blank('mysql', { database: 'shop', server: 'MySQL 8.4.11', defaults: CHOICES.defaults })
    S.addColumn(d, null)
    const kept = plain(S.changes(d))
    const back = S.putNew('mysql', { database: 'shop', server: 'MySQL 8.4.11', defaults: CHOICES.defaults }, kept)
    expect(changes(back)).toEqual(kept)
  })
})

describe('the types offered', () => {
  it('are the server’s, its own made ones, and those that match what is typed', () => {
    expect(S.typesFor('mysql', '', [])).toContain('bigint')
    expect(plain(S.typesFor('mysql', 'varc', []))).toEqual(['varchar(255)'])
    expect(plain(S.typesFor('postgres', 'moo', ['mood']))).toEqual(['mood'])
    expect(S.typesFor('postgres', '', ['mood'])).toContain('mood')
    // Opened on a whole type, the list is not only that one
    expect(S.typesFor('mysql', 'bigint', []).length).toBeGreaterThan(5)
  })
})

describe('the server’s own databases', () => {
  it('are told apart as the Host code tells them', async () => {
    const { isSystem } = await import('../lib/structureChanges.mjs')
    for (const [kind, name] of [['mysql', 'MySQL'], ['mysql', 'sys'], ['mysql', 'shop'], ['mysql', 'pg_x'], ['postgres', 'pg_catalog'], ['postgres', 'information_schema'], ['postgres', 'mysql'], ['postgres', 'public']] as const) expect(S.isSystem(kind, name), `${kind} ${name}`).toBe(isSystem(kind, name))
  })
})
