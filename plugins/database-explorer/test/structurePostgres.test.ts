// A PostgreSQL table read from the catalog and changed in one transaction (structure editor design, "Statements, measured
// on PostgreSQL 17"). The rows below are what PostgreSQL 17.12 answered for a table with one of each.
import { describe, it, expect } from 'vitest'

const { applyChanges } = await import('../lib/structureChanges.mjs')
const { planPostgres, readPostgres, sameType, settingsPostgres, typesOf, widens } = await import('../lib/structurePostgres.mjs')

const ROWS: Record<string, unknown[][]> = {
  table: [['16582', 'r', false, false, null, "every 'kind'", 'st."All ""Kinds"', 'UTF8', 'en_US.utf8']],
  columns: [
    ['id', 'bigint', true, null, 'a', '', null, null, false, [], 'id'],
    ['serial_no', 'integer', true, 'nextval(\'"All ""Kinds_serial_no_seq"\'::regclass)', '', '', null, null, false, [], 'serial_no'],
    ['parent_id', 'bigint', false, null, '', '', null, null, false, [], 'parent_id'],
    ['Price', 'numeric(10,2)', true, '0.00', '', '', null, 'a \\ price', false, [], '"Price"'],
    ['status', 'mood', true, "'ok'::mood", '', '', null, null, false, [], 'status'],
    ['note', 'character varying(50)', false, "'x'::character varying", '', '', '"C"', null, false, [], 'note'],
    ['body', 'text', false, null, '', '', null, null, false, [], 'body'],
    ['made', 'timestamp with time zone', true, 'now()', '', '', null, null, false, [], 'made'],
    ['twice', 'numeric', false, '("Price" * (2)::numeric)', '', 's', null, null, false, ['Price'], 'twice'],
    ['big', 'text', false, null, '', '', null, null, true, [], 'big'],
    ['a', 'integer', false, null, '', '', null, null, false, [], 'a'],
    ['b', 'integer', false, null, '', '', null, null, false, [], 'b']
  ],
  constraints: [
    ['all_pk', 'p', 'PRIMARY KEY (id, serial_no)', ['id', 'serial_no'], null, null, [], ' ', ' ', null, false, []],
    ['ck', 'c', 'CHECK ((("Price" >= (0)::numeric) AND (serial_no > 0)))', ['Price', 'serial_no'], null, null, [], ' ', ' ', null, false, []],
    ['fk_parent', 'f', 'FOREIGN KEY (parent_id) REFERENCES parent(id) ON UPDATE CASCADE ON DELETE SET NULL', ['parent_id'], 'st', 'parent', ['id'], 'n', 'c', 'parent', false, ['id']],
    ['fk_two', 'f', 'FOREIGN KEY (a, b) REFERENCES parent(a, b) MATCH FULL', ['a', 'b'], 'st', 'parent', ['a', 'b'], 'a', 'a', 'parent', false, ['a', 'b']],
    ['uq_late', 'u', 'UNIQUE (made) DEFERRABLE INITIALLY DEFERRED', ['made'], null, null, [], ' ', ' ', null, false, []],
    ['uq_note', 'u', 'UNIQUE (note)', ['note'], null, null, [], ' ', ' ', null, false, []]
  ],
  indexes: [
    ['all_pk', 'CREATE UNIQUE INDEX all_pk ON st."All ""Kinds" USING btree (id, serial_no)', 'btree', true, 'p', ['id', 'serial_no'], [false, false], false, [], 'all_pk', 'all_pk'],
    ['i_com', 'CREATE INDEX i_com ON st."All ""Kinds" USING btree (b)', 'btree', false, null, ['b'], [false], true, ['b'], 'i_com', null],
    ['i_fn', 'CREATE INDEX i_fn ON st."All ""Kinds" USING btree (lower(body))', 'btree', false, null, [null], [false], false, ['body'], 'i_fn', null],
    ['i_incl', 'CREATE INDEX i_incl ON st."All ""Kinds" USING btree (made) INCLUDE (body)', 'btree', false, null, ['made'], [false], false, ['body', 'made'], 'i_incl', null],
    ['i_nulls', 'CREATE INDEX i_nulls ON st."All ""Kinds" USING btree (made DESC NULLS LAST)', 'btree', false, null, ['made'], [true], false, ['made'], 'i_nulls', null],
    ['i_part', 'CREATE INDEX i_part ON st."All ""Kinds" USING btree (made) WHERE (note IS NOT NULL)', 'btree', false, null, ['made'], [false], false, ['made', 'note'], 'i_part', null],
    ['i_two', 'CREATE INDEX i_two ON st."All ""Kinds" USING btree (status, note DESC)', 'btree', false, null, ['status', 'note'], [false, true], false, ['note', 'status'], 'i_two', null],
    ['i_uniq', 'CREATE UNIQUE INDEX i_uniq ON st."All ""Kinds" USING btree (body)', 'btree', true, null, ['body'], [false], false, ['body'], 'i_uniq', null],
    ['uq_late', 'CREATE UNIQUE INDEX uq_late ON st."All ""Kinds" USING btree (made)', 'btree', true, 'u', ['made'], [false], false, [], 'uq_late', 'uq_late'],
    ['uq_note', 'CREATE UNIQUE INDEX uq_note ON st."All ""Kinds" USING btree (note)', 'btree', true, 'u', ['note'], [false], false, [], 'uq_note', 'uq_note']
  ]
}
type Answer = Record<string, unknown[][]>
function connection(rows: Answer = ROWS, version = '17.12') {
  const sent: string[] = []
  const what: string[] = []
  return {
    sent,
    what,
    server: `PostgreSQL ${version}`,
    begin: async () => void what.push('begin'),
    rollback: async () => (what.push('rollback'), {}),
    run: async (sql: string, o: { values?: unknown[] }) => {
      sent.push(sql)
      const key = /^-- structure: (\w+)/.exec(sql)?.[1] ?? ''
      const answer = rows[key]
      if (answer instanceof Error) throw answer
      return { rows: key === 'types' ? (o.values?.[0] as string[]).map((t) => types(t)) : (answer ?? []) }
    }
  }
}
/** What PostgreSQL says of each type: known, the column's own, taken by an assignment cast, a text type, collatable. */
const types = (t: string): boolean[] => {
  if (/^nope/.test(t)) return [false, false, false, false, false]
  const text = /^(varchar|text|character)/.test(t)
  return [true, /^numeric/.test(t), !/^(bool|date|int|mood)/.test(t) && !text, text, text]
}
const read = async (o: { rows?: Answer; version?: string; database?: string } = {}) => readPostgres(connection({ ...ROWS, ...o.rows }, o.version) as never, { database: o.database ?? 'st', table: 'All "Kinds', timeoutMs: () => 1000 })
async function planOf(changes: object, o: { version?: string } = {}) {
  const { table } = await read(o)
  const target = applyChanges(table, changes)
  return planPostgres(table, target, await typesOf(connection(ROWS, o.version) as never, table, target, () => 1000))
}
const T = '"st"."All ""Kinds"'
const find = (list: Array<{ name: string }>, name: string): any => list.find((x) => x.name === name)
const part = (name: string, desc = false) => ({ name, length: null, desc })

describe('reading the catalog', () => {
  it('reads each column in PostgreSQL’s own terms', async () => {
    const { table: t, dirty } = await read()
    expect(dirty).toBe(false)
    expect(t).toMatchObject({ kind: 'postgres', database: 'st', comment: "every 'kind'", rows: null, encoding: 'UTF8', collation: 'en_US.utf8', readOnly: null, views: null })
    expect(find(t.columns, 'id')).toMatchObject({ type: 'bigint', notNull: true, identity: 'always', default: null })
    expect(find(t.columns, 'serial_no')).toMatchObject({ identity: null, default: 'nextval(\'"All ""Kinds_serial_no_seq"\'::regclass)' })
    expect(find(t.columns, 'Price')).toMatchObject({ type: 'numeric(10,2)', default: '0.00', comment: 'a \\ price' })
    expect(find(t.columns, 'note')).toMatchObject({ collation: '"C"' })
    expect(find(t.columns, 'twice')).toMatchObject({ generated: { expression: '("Price" * (2)::numeric)', stored: true }, default: null, uses: ['Price'] })
    expect(t.columns.filter((c: { typeLocked: boolean }) => c.typeLocked).map((c: { name: string }) => c.name)).toEqual(['big'])
  })

  it('tells a unique constraint from a unique index, and locks what its columns do not say whole', async () => {
    const { table: t } = await read()
    expect(t.primary).toEqual({ name: 'all_pk', columns: [part('id'), part('serial_no')], locked: false, text: 'PRIMARY KEY (id, serial_no)' })
    expect(t.indexes.map((i: { name: string; kind: string; locked: boolean }) => [i.name, i.kind, i.locked])).toEqual([['i_com', 'index', true], ['i_fn', 'index', true], ['i_incl', 'index', true], ['i_nulls', 'index', true], ['i_part', 'index', true], ['i_two', 'index', false], ['i_uniq', 'unique', false], ['uq_late', 'constraint', true], ['uq_note', 'constraint', false]])
    expect(find(t.indexes, 'i_two').columns).toEqual([part('status'), part('note', true)])
    expect(find(t.indexes, 'i_part').uses).toEqual(['made', 'note'])
    expect(find(t.foreign, 'fk_parent')).toMatchObject({ database: null, table: 'parent', references: ['id'], onDelete: 'SET NULL', onUpdate: 'CASCADE', locked: false })
    expect(find(t.foreign, 'fk_two').locked).toBe(true)
    expect(t.checks).toEqual([{ name: 'ck', columns: ['Price', 'serial_no'], text: 'CHECK ((("Price" >= (0)::numeric) AND (serial_no > 0)))' }])
  })

  it('reads under the path the changes run under, in a transaction it always ends', async () => {
    const c = connection()
    await readPostgres(c as never, { database: 'st', table: 'x', timeoutMs: () => 1 })
    expect(c.sent.slice(0, 3)).toEqual(['SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY', 'SET LOCAL standard_conforming_strings TO on', 'SET LOCAL search_path TO "st", "public"'])
    expect(c.what).toEqual(['begin', 'rollback'])
    expect(settingsPostgres('public').at(-1)).toBe('SET LOCAL search_path TO "public"')
    const gone = connection({ ...ROWS, table: [] })
    await expect(readPostgres(gone as never, { database: 'st', table: 'x', timeoutMs: () => 1 })).rejects.toMatchObject({ problem: 'no-table' })
    expect(gone.what).toEqual(['begin', 'rollback'])
  })

  it('only reads what a change would reach past: a partitioned table, a partition, a parent or child, a system schema', async () => {
    const facts = (kind: string, partition = false, inherits = false) => ({ table: [['1', kind, partition, inherits, '5', null, 't', 'UTF8', 'C']] })
    expect((await read({ rows: facts('p', false, true) })).table.readOnly).toBe('partitioned')
    expect((await read({ rows: facts('r', true, true) })).table.readOnly).toBe('partition')
    expect((await read({ rows: facts('r', false, true) })).table.readOnly).toBe('inherited')
    expect((await read({ database: 'pg_catalog' })).table.readOnly).toBe('system')
    await expect(read({ rows: facts('v') })).rejects.toMatchObject({ problem: 'not-table' })
  })

  it('has one revision for one definition, whatever rows there are', async () => {
    const a = await read()
    const rows = (n: string) => ({ table: [['16582', 'r', false, false, n, "every 'kind'", 'st."All ""Kinds"', 'UTF8', 'en_US.utf8']] })
    expect((await read({ rows: rows('5') })).revision).toBe((await read({ rows: rows('50') })).revision)
    expect((await read({ rows: { columns: ROWS.columns.slice(1) } })).revision).not.toBe(a.revision)
  })
})

describe('a type', () => {
  it('is the same however it is written', () => {
    for (const [a, b] of [['varchar(50)', 'character varying(50)'], ['int', 'integer'], ['INT8', 'bigint'], ['timestamptz', 'timestamp with time zone'], ['decimal(10, 2)', 'numeric(10,2)'], ['timestamp(3) with time zone', 'timestamptz(3)']]) expect(sameType(a, b), a).toBe(true)
    for (const [a, b] of [['varchar(50)', 'varchar(51)'], ['timestamp', 'timestamptz'], ['text', 'text[]']]) expect(sameType(a, b), a).toBe(false)
  })
  it('widens only where every value stays as it is', () => {
    for (const [a, b] of [['integer', 'bigint'], ['smallint', 'numeric'], ['character varying(50)', 'varchar(80)'], ['character varying(50)', 'text'], ['text', 'varchar'], ['numeric(10,2)', 'numeric(12,4)'], ['numeric(10,2)', 'numeric'], ['real', 'float8'], ['date', 'timestamp'], ['timestamp(3) with time zone', 'timestamptz']]) expect(widens(a, b), `${a} to ${b}`).toBe(true)
    for (const [a, b] of [['bigint', 'integer'], ['integer', 'numeric(3,0)'], ['text', 'varchar(5)'], ['character varying(50)', 'varchar(20)'], ['numeric', 'numeric(10,2)'], ['numeric(10,4)', 'numeric(10,2)'], ['timestamp with time zone', 'date'], ['timestamp with time zone', 'timestamp'], ['timestamp with time zone', 'timestamptz(0)'], ['text[]', 'varchar(5)[]']]) expect(widens(a, b), `${a} to ${b}`).toBe(false)
  })
})

describe('the statements', () => {
  it('changes a type with its default taken off and put back, its collation said again, and casts only where the server cannot', async () => {
    const p = await planOf({ columns: [{ was: 'note', set: { type: 'varchar(20)' } }, { was: 'Price', set: { type: 'numeric(12,2)', default: '1' } }, { was: 'status', set: { type: 'int' } }, { was: 'body', set: { type: 'text' } }] })
    expect(p.statements).toEqual([
      [
        `ALTER TABLE ${T}`,
        '  ALTER COLUMN "Price" DROP DEFAULT,',
        '  ALTER COLUMN "Price" TYPE numeric(12,2),',
        '  ALTER COLUMN "Price" SET DEFAULT 1,',
        '  ALTER COLUMN "status" DROP DEFAULT,',
        '  ALTER COLUMN "status" TYPE int USING "status"::int,',
        "  ALTER COLUMN \"status\" SET DEFAULT ('ok'::mood),",
        '  ALTER COLUMN "note" DROP DEFAULT,',
        '  ALTER COLUMN "note" TYPE varchar(20) COLLATE "C",',
        "  ALTER COLUMN \"note\" SET DEFAULT ('x'::character varying)"
      ].join('\n')
    ])
    expect(p.warnings).toEqual([{ code: 'using', column: 'status', from: 'mood', to: 'int' }, { code: 'type', column: 'note', from: 'character varying(50)', to: 'varchar(20)' }, { code: 'postgres-together' }])
    // The same type written shorter is no change
    await expect(planOf({ columns: [{ was: 'note', set: { type: 'varchar(50)' } }] })).rejects.toMatchObject({ problem: 'nothing' })
  })

  it('goes in order: what is dropped, the new names, the changes, the keys, indexes, comments and the table’s name', async () => {
    const p = await planOf({
      table: { name: 'kinds', comment: "it's" },
      columns: [{ was: 'body', drop: true }, { was: 'a', set: { name: 'b2' } }, { was: 'b', set: { name: 'a', notNull: true, comment: 'x' } }, { add: { name: 'New "one"', type: 'varchar(5)', notNull: true, default: "''", comment: 'n' } }, { add: { name: 'g', type: 'int', generated: { expression: 'b2 + 1', stored: true } } }, { add: { name: 'i', type: 'bigint', identity: 'default', notNull: true } }],
      primary: ['id'],
      indexes: [{ was: 'uq_note', set: { name: 'uq_n' } }, { was: 'i_two', set: { name: 'i_2' } }, { was: 'uq_late', drop: true }, { add: { name: 'uq_new', kind: 'constraint', columns: [part('a'), part('b2')] } }, { add: { name: 'ix', kind: 'unique', columns: [part('made', true)] } }],
      foreign: [{ was: 'fk_parent', set: { onDelete: 'CASCADE' } }, { was: 'fk_two', drop: true }, { add: { name: 'fk3', columns: ['i'], database: 'public', table: 'other', references: ['id'], onDelete: 'NO ACTION', onUpdate: 'NO ACTION' } }]
    }).catch((e) => e)
    // a takes b's name while b still has it
    expect(p.problem).toBe(undefined)
    expect(p.statements).toEqual([
      // A key to the table itself may stand on one of its indexes
      `ALTER TABLE ${T}\n  DROP CONSTRAINT "fk_parent",\n  DROP CONSTRAINT "fk_two"`,
      'DROP INDEX "st"."i_fn"',
      'DROP INDEX "st"."i_incl"',
      'DROP INDEX "st"."i_uniq"',
      `ALTER TABLE ${T}\n  DROP CONSTRAINT "all_pk",\n  DROP CONSTRAINT "uq_late",\n  DROP COLUMN "body"`,
      `ALTER TABLE ${T} RENAME COLUMN "a" TO "b2"`,
      `ALTER TABLE ${T} RENAME COLUMN "b" TO "a"`,
      `ALTER INDEX "st"."i_two" RENAME TO "i_2"`,
      `ALTER TABLE ${T} RENAME CONSTRAINT "uq_note" TO "uq_n"`,
      [
        `ALTER TABLE ${T}`,
        '  ALTER COLUMN "a" SET NOT NULL,',
        `  ADD COLUMN "New ""one""" varchar(5) NOT NULL DEFAULT '',`,
        '  ADD COLUMN "g" int GENERATED ALWAYS AS (b2 + 1) STORED,',
        '  ADD COLUMN "i" bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL,',
        '  ADD CONSTRAINT "all_pk" PRIMARY KEY ("id"),',
        '  ADD CONSTRAINT "uq_new" UNIQUE ("a", "b2")'
      ].join('\n'),
      `CREATE UNIQUE INDEX "ix" ON ${T} USING btree ("made" DESC)`,
      `ALTER TABLE ${T}\n  ADD CONSTRAINT "fk_parent" FOREIGN KEY ("parent_id") REFERENCES "st"."parent" ("id") ON DELETE CASCADE ON UPDATE CASCADE,\n  ADD CONSTRAINT "fk3" FOREIGN KEY ("i") REFERENCES "public"."other" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
      `COMMENT ON TABLE ${T} IS 'it''s'`,
      `COMMENT ON COLUMN ${T}."a" IS 'x'`,
      `COMMENT ON COLUMN ${T}."New ""one""" IS 'n'`,
      `ALTER TABLE ${T} RENAME TO "kinds"`
    ])
    expect(p.warnings).toEqual([
      { code: 'drop-column', column: 'body', indexes: ['i_fn', 'i_incl', 'i_uniq'], foreign: [], checks: [] },
      { code: 'not-null', column: 'b' },
      { code: 'primary', from: ['id', 'serial_no'], to: ['id'] },
      { code: 'unique', name: 'uq_new', columns: ['a', 'b2'] },
      { code: 'unique', name: 'ix', columns: ['made'] },
      { code: 'postgres-together' }
    ])
  })

  it('turns identity on, off and over, its counter set past the rows there', async () => {
    const p = await planOf({ columns: [{ was: 'serial_no', set: { identity: 'default', default: null } }, { was: 'id', set: { identity: 'default' } }] })
    expect(p.statements).toEqual([`ALTER TABLE ${T}\n  ALTER COLUMN "id" SET GENERATED BY DEFAULT,\n  ALTER COLUMN "serial_no" DROP DEFAULT,\n  ALTER COLUMN "serial_no" ADD GENERATED BY DEFAULT AS IDENTITY`, [
      // Its own sequence by name: pg_get_serial_sequence answers the one a serial had
      `SELECT setval(d.objid::regclass, GREATEST((SELECT COALESCE(MAX("serial_no"), 0) FROM ${T}), 0) + 1, false)`,
      'FROM pg_depend d JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid',
      `WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype = 'i' AND d.refobjid = '${T}'::regclass AND a.attname = 'serial_no'`
    ].join('\n')])
    expect((await planOf({ columns: [{ was: 'id', set: { identity: null } }] })).statements).toEqual([`ALTER TABLE ${T}\n  ALTER COLUMN "id" DROP IDENTITY`])
  })

  it('writes a key to its own table by the name it has until the last statement, and drops it with the column it points at', async () => {
    const own = { constraints: [...ROWS.constraints.filter((k) => k[1] !== 'f'), ['fk_up', 'f', 'FOREIGN KEY (a) REFERENCES st."All ""Kinds"(b)', ['a'], 'st', 'All "Kinds', ['b'], 'a', 'a', 'st."All ""Kinds"', false, ['b']]] }
    const { table } = await read({ rows: own })
    expect(table.foreign[0]).toMatchObject({ table: 'All "Kinds', locked: false })
    const plan = (changes: object) => planPostgres(table, applyChanges(table, changes), new Map())
    const p = plan({ table: { name: 'tree' }, columns: [{ was: 'b', set: { name: 'b2' } }], foreign: [{ was: 'fk_up', set: { onDelete: 'CASCADE' } }] })
    expect(p.statements).toEqual([`ALTER TABLE ${T}\n  DROP CONSTRAINT "fk_up"`, `ALTER TABLE ${T} RENAME COLUMN "b" TO "b2"`, `ALTER TABLE ${T}\n  ADD CONSTRAINT "fk_up" FOREIGN KEY ("a") REFERENCES ${T} ("b2") ON DELETE CASCADE ON UPDATE NO ACTION`, `ALTER TABLE ${T} RENAME TO "tree"`])
    const gone = plan({ columns: [{ was: 'b', drop: true }] })
    expect(gone.statements).toEqual([`ALTER TABLE ${T}\n  DROP CONSTRAINT "fk_up"`, 'DROP INDEX "st"."i_com"', `ALTER TABLE ${T}\n  DROP COLUMN "b"`])
    expect(gone.warnings[0]).toMatchObject({ code: 'drop-column', column: 'b', foreign: ['fk_up'] })
  })

  it('changes or takes off an expression where the version can', async () => {
    const other = { columns: [{ was: 'twice', set: { generated: { expression: '"Price" * 3', stored: true } } }] }
    expect((await planOf(other)).statements).toEqual([`ALTER TABLE ${T}\n  ALTER COLUMN "twice" SET EXPRESSION AS ("Price" * 3)`])
    await expect(planOf(other, { version: '16.3' })).rejects.toMatchObject({ problem: 'generated' })
    expect((await planOf({ columns: [{ was: 'twice', set: { generated: null } }] })).statements).toEqual([`ALTER TABLE ${T}\n  ALTER COLUMN "twice" DROP EXPRESSION`])
    const virtual = { columns: [{ add: { name: 'v', type: 'int', generated: { expression: 'a', stored: false } } }] }
    await expect(planOf(virtual)).rejects.toMatchObject({ problem: 'virtual' })
    expect((await planOf(virtual, { version: '18.1' })).statements[0]).toContain('GENERATED ALWAYS AS (a) VIRTUAL')
  })

  it('makes a new table, its indexes and comments', () => {
    const empty = { kind: 'postgres', database: 'st', name: 'reviews', server: 'PostgreSQL 17.12', comment: '', rows: null, readOnly: null, columns: [], primary: null, indexes: [], foreign: [], checks: [], triggers: [], views: null } as never
    const target = applyChanges(empty, { create: true, table: { name: 'reviews', comment: '후기' }, columns: [{ add: { name: 'id', type: 'bigint', identity: 'always' } }, { add: { name: 'product_id', type: 'bigint', notNull: true, comment: 'p' } }], primary: ['id'], indexes: [{ add: { name: 'u', kind: 'constraint', columns: [part('product_id')] } }, { add: { name: 'i', kind: 'index', columns: [part('product_id', true)] } }], foreign: [{ add: { name: 'f', columns: ['product_id'], table: 'products', references: ['id'], onDelete: 'CASCADE', onUpdate: 'NO ACTION' } }] })
    const facts = new Map(target.columns.map((c: object) => [c, { found: true, same: false, assigns: false, string: false, collates: false }]))
    expect(planPostgres(empty, target, facts as never)).toEqual({
      statements: [
        ['CREATE TABLE "st"."reviews" (', '  "id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,', '  "product_id" bigint NOT NULL,', '  PRIMARY KEY ("id"),', '  CONSTRAINT "u" UNIQUE ("product_id"),', '  CONSTRAINT "f" FOREIGN KEY ("product_id") REFERENCES "st"."products" ("id") ON DELETE CASCADE ON UPDATE NO ACTION', ')'].join('\n'),
        'CREATE INDEX "i" ON "st"."reviews" USING btree ("product_id" DESC)',
        `COMMENT ON TABLE "st"."reviews" IS '후기'`,
        `COMMENT ON COLUMN "st"."reviews"."product_id" IS 'p'`
      ],
      warnings: []
    })
  })

  it('refuses what the server has no way to do in one transaction, and what is not one piece', async () => {
    for (const [changes, problem] of [
      [{ columns: [{ was: 'a', set: { name: 'b' } }, { was: 'b', set: { name: 'a' } }] }, 'swap'],
      [{ columns: [{ was: 'Price', drop: true }] }, 'generated-uses'],
      [{ columns: [{ was: 'a', set: { type: 'nope' } }] }, 'bad-type'],
      [{ columns: [{ was: 'a', set: { type: 'int --' } }] }, 'bad-type'],
      [{ columns: [{ was: 'a', set: { type: 'int, DROP COLUMN b' } }] }, 'bad-type'],
      [{ columns: [{ was: 'a', set: { default: '0; DROP TABLE x' } }] }, 'bad-text'],
      [{ columns: [{ was: 'note', set: { collation: '"C" USING 1' } }] }, 'bad-input'],
      [{ columns: [{ was: 'big', set: { type: 'varchar(5)' } }] }, 'locked']
    ] as const)
      await expect(planOf(changes), JSON.stringify(changes)).rejects.toMatchObject({ problem })
    // Dropped together with the column it is built from
    const p = await planOf({ columns: [{ was: 'Price', drop: true }, { was: 'twice', drop: true }] })
    expect(p.warnings[0]).toEqual({ code: 'drop-column', column: 'Price', indexes: [], foreign: [], checks: ['ck'] })
    // The one built on it first: PostgreSQL 15 and later refuse the other way round, in one statement too
    expect(p.statements).toEqual([`ALTER TABLE ${T}\n  DROP COLUMN "twice",\n  DROP COLUMN "Price"`])
    // A default keeps to itself: without the brackets the rest would read as a clause of its own
    expect((await planOf({ columns: [{ add: { name: 'q', type: 'int', default: '0 REFERENCES parent' } }] })).statements[0]).toContain('"q" int DEFAULT (0 REFERENCES parent)')
  })

  it('says a type PostgreSQL before 16 answers with an error', async () => {
    const { table } = await read()
    const target = applyChanges(table, { columns: [{ was: 'a', set: { type: 'int int' } }] })
    const c = connection({ ...ROWS, types: new Error('syntax error at or near "int"') as never })
    await expect(typesOf({ ...c, run: async (sql: string) => { if (sql.startsWith('-- structure: types')) throw new Error('syntax error at or near "int"'); return { rows: [] } } } as never, table, target, () => 1)).rejects.toMatchObject({ problem: 'bad-type' })
    expect(c.what).toEqual(['begin', 'rollback'])
  })
})
