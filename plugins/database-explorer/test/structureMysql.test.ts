// A MySQL table read from the server's own SHOW CREATE TABLE and changed by one ALTER TABLE (structure editor design,
// "Statements, measured on MySQL 8.4"). The definition below is what MySQL 8.4.11 wrote for a table with one of each.
import { describe, it, expect } from 'vitest'

const { applyChanges } = await import('../lib/structureChanges.mjs')
const { mysqlType, parseCreate, planDatabase, planMysql, readMysql, widens } = await import('../lib/structureMysql.mjs')

const CREATE = [
  'CREATE TABLE `all ``kinds` (',
  '  `id` bigint unsigned NOT NULL AUTO_INCREMENT,',
  "  `z` int(5) unsigned zerofill NOT NULL DEFAULT '00007',",
  '  `parent_id` bigint unsigned DEFAULT NULL,',
  "  `price` decimal(10,2) NOT NULL DEFAULT '0.00' COMMENT 'it''s a \\\\ price, with, commas\\nand lines',",
  "  `status` enum('a,b','it''s','c)') CHARACTER SET latin1 COLLATE latin1_bin NOT NULL DEFAULT 'a,b',",
  "  `note` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT 'x',",
  '  `body` text COLLATE utf8mb4_unicode_ci,',
  '  `made` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),',
  '  `ts` timestamp NULL DEFAULT NULL,',
  "  `flags` bit(3) DEFAULT b'101',",
  '  `token` char(36) COLLATE utf8mb4_unicode_ci DEFAULT (uuid()),',
  '  `twice` int GENERATED ALWAYS AS ((`z` * 2)) STORED,',
  "  `label` varchar(80) COLLATE utf8mb4_unicode_ci GENERATED ALWAYS AS (concat(`note`,_utf8mb4'; -- , )')) VIRTUAL COMMENT 'made',",
  '  `geo` point NOT NULL /*!80003 SRID 4326 */,',
  "  `hid` int DEFAULT '3' /*!80023 INVISIBLE */,",
  '  `doc` json DEFAULT NULL,',
  '  PRIMARY KEY (`id`,`z`),',
  '  UNIQUE KEY `uq_note` (`note`),',
  '  KEY `k_two` (`status`,`note`(10) DESC),',
  '  KEY `k_hidden` (`made`) /*!80000 INVISIBLE */,',
  "  KEY `k_comment` (`ts`) COMMENT 'why',",
  '  SPATIAL KEY `sp` (`geo`),',
  '  KEY `fk_parent` (`parent_id`),',
  '  KEY `k_fn` (((`z` * 2))),',
  '  FULLTEXT KEY `ft` (`body`),',
  '  KEY `k_using` (`parent_id`) USING BTREE,',
  '  CONSTRAINT `fk_parent` FOREIGN KEY (`parent_id`) REFERENCES `parent` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,',
  '  CONSTRAINT `ck` CHECK (((`z` > 0) and (`price` >= 0))),',
  '  CONSTRAINT `ck_note` CHECK ((`note` <> _utf8mb4\'\')) /*!80016 NOT ENFORCED */',
  ") ENGINE=InnoDB AUTO_INCREMENT=77 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='every ''kind'''"
].join('\n')
const COLLATIONS: Record<string, [string, string]> = { status: ['latin1', 'latin1_bin'], note: ['utf8mb4', 'utf8mb4_bin'], body: ['utf8mb4', 'utf8mb4_unicode_ci'], token: ['utf8mb4', 'utf8mb4_unicode_ci'], label: ['utf8mb4', 'utf8mb4_unicode_ci'] }

/** The table as the Host code reads it, from a connection that answers what MySQL did. */
async function read(create = CREATE, o: { mode?: string; version?: string; type?: string; rows?: string } = {}) {
  const sent: string[] = []
  const conn = {
    server: `MySQL ${o.version ?? '8.4.11'}`,
    run: async (sql: string) => {
      sent.push(sql)
      const rows = /sql_mode, /.test(sql) ? [[o.mode ?? 'STRICT_TRANS_TABLES', '1']]
        : /information_schema.TABLES/.test(sql) ? (o.type === '' ? [] : [['InnoDB', o.rows ?? '240', 'utf8mb4_unicode_ci', o.type ?? 'BASE TABLE']])
        : /^SHOW CREATE/.test(sql) ? [['t', create]]
        : /information_schema.COLUMNS/.test(sql) ? Object.entries(COLLATIONS).map(([n, [a, b]]) => [n, a, b])
        : /TRIGGERS/.test(sql) ? [['t_all']]
        : /VIEW_TABLE_USAGE/.test(sql) ? [['shop', 'v_all'], ['other', 'v2']]
        : []
      return { columns: [], rows, affectedRows: null, cut: false }
    }
  }
  const r = await readMysql(conn as never, { database: 'shop', table: 'all `kinds', timeoutMs: () => 1000 })
  return { ...r, sent }
}
const column = (t: any, name: string) => t.columns.find((c: { name: string }) => c.name === name)
const index = (t: any, name: string) => t.indexes.find((c: { name: string }) => c.name === name)
async function planOf(changes: object, o: { version?: string; create?: string } = {}) {
  const { table } = await read(o.create ?? CREATE, o)
  return planMysql(table, applyChanges(table, changes))
}
const T = '`shop`.`all ``kinds`'

describe('reading SHOW CREATE TABLE', () => {
  it('reads each column’s type, flags, default, expression and comment', async () => {
    const { table: t } = await read()
    expect(t).toMatchObject({ kind: 'mysql', name: 'all `kinds', engine: 'InnoDB', charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci', comment: "every 'kind'", rows: 240, readOnly: null, triggers: ['t_all'], views: ['v_all', 'other.v2'] })
    expect(column(t, 'id')).toMatchObject({ type: 'bigint', unsigned: true, zerofill: false, notNull: true, auto: true, default: null, charset: null })
    expect(column(t, 'z')).toMatchObject({ type: 'int(5)', unsigned: true, zerofill: true, default: '00007' })
    expect(column(t, 'parent_id')).toMatchObject({ notNull: false, default: null })
    expect(column(t, 'price')).toMatchObject({ type: 'decimal(10,2)', default: '0.00', comment: "it's a \\ price, with, commas\nand lines" })
    expect(column(t, 'status')).toMatchObject({ type: "enum('a,b','it''s','c)')", charset: 'latin1', collation: 'latin1_bin', default: "'a,b'" })
    expect(column(t, 'body')).toMatchObject({ type: 'text', charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci' })
    expect(column(t, 'made')).toMatchObject({ type: 'datetime(6)', default: 'CURRENT_TIMESTAMP(6)', onUpdate: 'CURRENT_TIMESTAMP(6)' })
    expect(column(t, 'ts')).toMatchObject({ notNull: false, default: null })
    expect(column(t, 'flags').default).toBe("b'101'")
    expect(column(t, 'token').default).toBe('uuid()')
    expect(column(t, 'twice').generated).toEqual({ expression: '(`z` * 2)', stored: true })
    expect(column(t, 'label')).toMatchObject({ generated: { expression: "concat(`note`,_utf8mb4'; -- , )')", stored: false }, comment: 'made' })
    expect(column(t, 'geo').extras).toEqual(['/*!80003 SRID 4326 */'])
    expect(column(t, 'hid')).toMatchObject({ extras: ['/*!80023 INVISIBLE */'], default: '3' })
    expect(t.columns.some((c: { locked: boolean }) => c.locked)).toBe(false)
  })

  it('reads the keys, and locks what it does not know whole', async () => {
    const { table: t } = await read()
    const part = (name: string, length: number | null = null, desc = false) => ({ name, length, desc })
    expect(t.primary).toMatchObject({ name: null, columns: [part('id'), part('z')], locked: false })
    expect(index(t, 'uq_note')).toMatchObject({ kind: 'unique', columns: [part('note')], locked: false })
    expect(index(t, 'k_two')).toMatchObject({ kind: 'index', columns: [part('status'), part('note', 10, true)] })
    expect(index(t, 'sp').kind).toBe('spatial')
    expect(index(t, 'ft').kind).toBe('fulltext')
    expect(index(t, 'k_using')).toMatchObject({ method: 'BTREE', locked: false })
    expect(t.indexes.filter((i: { locked: boolean }) => i.locked).map((i: { name: string }) => i.name)).toEqual(['k_hidden', 'k_comment', 'k_fn'])
    expect(index(t, 'k_fn')).toMatchObject({ uses: ['z'], text: 'KEY `k_fn` (((`z` * 2)))' })
    expect(t.foreign).toMatchObject([{ name: 'fk_parent', columns: ['parent_id'], database: null, table: 'parent', references: ['id'], onDelete: 'SET NULL', onUpdate: 'CASCADE', locked: false }])
    expect(t.checks.map((c: { name: string; columns: string[] }) => [c.name, c.columns])).toEqual([['ck', ['z', 'price']], ['ck_note', ['note']]])
  })

  it('locks a column with a clause it does not know, and reads a partitioned table', () => {
    const t = parseCreate("CREATE TABLE `p` (\n  `a` int NOT NULL /*!50606 STORAGE DISK */,\n  `b` int DEFAULT NULL\n) ENGINE=InnoDB DEFAULT CHARSET=latin1 COMMENT='x COLLATE=y'\n/*!50100 PARTITION BY HASH (`b`)\nPARTITIONS 4 */")
    expect(t.columns.map((c: { locked: boolean }) => c.locked)).toEqual([true, false])
    expect(t).toMatchObject({ engine: 'InnoDB', charset: 'latin1', collation: null, comment: 'x COLLATE=y' })
  })

  it('reads the options that stand around a versioned comment', () => {
    const options = { engine: 'InnoDB', charset: 'utf8mb4', collation: 'utf8mb4_bin', comment: 'kept' }
    expect(parseCreate("CREATE TABLE `p` (\n  `a` int NOT NULL\n) /*!50100 TABLESPACE `ts` */ ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin /*!80016 ENCRYPTION='N' */ COMMENT='kept'")).toMatchObject(options)
  })
  it('has one revision for one definition, whatever rows came in', async () => {
    const a = await read()
    expect((await read(CREATE.replace('AUTO_INCREMENT=77', 'AUTO_INCREMENT=99'), { rows: '999' })).revision).toBe(a.revision)
    expect((await read(CREATE.replace('int(5)', 'int(6)'))).revision).not.toBe(a.revision)
    expect(a.dirty).toBe(false)
  })

  it('reads under a session that quotes as it expects', async () => {
    const r = await read(CREATE, { mode: 'ANSI_QUOTES,STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES' })
    expect(r.sent).toContain("SET SESSION sql_mode = 'STRICT_TRANS_TABLES', sql_quote_show_create = 1")
    // Its session is another one's no more: the connection is closed after
    expect(r.dirty).toBe(true)
  })

  it('refuses a view and a table that is gone, and only reads a system table', async () => {
    await expect(read(CREATE, { type: 'VIEW' })).rejects.toMatchObject({ problem: 'not-table' })
    await expect(read(CREATE, { type: '' })).rejects.toMatchObject({ problem: 'no-table' })
    const { table } = await readMysql({ server: 'MySQL 8.4.1', run: async (sql: string) => ({ rows: /sql_mode/.test(sql) ? [['', '1']] : /TABLES/.test(sql) ? [['InnoDB', null, 'utf8mb3_bin', 'BASE TABLE']] : /SHOW/.test(sql) ? [['db', 'CREATE TABLE `db` (\n  `Host` int NOT NULL\n) ENGINE=InnoDB']] : [] }) } as never, { database: 'mysql', table: 'db', timeoutMs: () => 1 })
    expect(table).toMatchObject({ readOnly: 'system', rows: null })
  })
})

describe('the type a person typed', () => {
  it('is one MySQL has, its unsigned and zerofill told apart', () => {
    for (const [text, want] of [['INT', { text: 'int' }], ['int unsigned', { text: 'int', unsigned: true }], ['int(5) unsigned zerofill', { text: 'int(5)', unsigned: true, zerofill: true }], [' decimal ( 10 , 2 ) ', { text: 'decimal(10,2)' }], ["ENUM('a', 'it''s')", { text: "enum('a','it''s')" }], ['varchar(255)', { text: 'varchar(255)' }], ['datetime(6)', { text: 'datetime(6)' }], ['double precision', { text: 'double precision' }], ['json', { text: 'json' }], ['bool', { text: 'bool' }]] as const)
      expect(mysqlType(text), text).toMatchObject(want)
    for (const text of ['', 'varchar', 'varchar(0x1)', 'int DEFAULT 1', 'int, b int', 'int; x', 'serial', 'text unsigned', 'enum()', "enum('a", "enum('a' 'b')", 'money', 'int(5', 'int -- x']) expect(mysqlType(text), text).toBe(null)
  })

  it('widens only where every value stays as it is', () => {
    const w = (a: string, b: string) => widens(mysqlType(a)!, mysqlType(b)!)
    for (const [a, b] of [['int', 'bigint'], ['int(11)', 'int'], ['int unsigned', 'bigint unsigned'], ['varchar(10)', 'varchar(20)'], ['varchar(50)', 'text'], ['text', 'longtext'], ['decimal(10,2)', 'decimal(12,4)'], ['datetime', 'datetime(6)'], ['date', 'datetime'], ['float', 'double'], ["enum('a','b')", "enum('a','b','c')"], ['char(5)', 'varchar(5)'], ['bit(3)', 'bit(8)'], ['varbinary(5)', 'blob']]) expect(w(a, b), `${a} to ${b}`).toBe(true)
    for (const [a, b] of [['bigint', 'int'], ['int', 'int unsigned'], ['varchar(20)', 'varchar(10)'], ['varchar(255)', 'tinytext'], ['decimal(10,4)', 'decimal(10,2)'], ['decimal(10,2)', 'decimal(10,4)'], ['datetime', 'date'], ['datetime(6)', 'datetime'], ['double', 'float'], ['int', 'varchar(3)'], ["enum('a','b')", "enum('b','a')"], ['text', 'varchar(100)'], ['varchar(5)', 'char(5)'], ['json', 'text']]) expect(w(a, b), `${a} to ${b}`).toBe(false)
  })
})

describe('the statements', () => {
  it('writes a change of one field with everything else the column had', async () => {
    const p = await planOf({ columns: [{ was: 'price', set: { notNull: false } }, { was: 'status', set: { default: null } }, { was: 'made', set: { comment: 'a\\b\'c' } }, { was: 'hid', set: { type: 'bigint' } }, { was: 'z', set: { default: '8' } }, { was: 'twice', set: { comment: 'x2' } }] })
    expect(p.statements).toEqual([
      [
        `ALTER TABLE ${T}`,
        "  MODIFY COLUMN `z` int(5) unsigned zerofill NOT NULL DEFAULT 8,",
        "  MODIFY COLUMN `price` decimal(10,2) NULL DEFAULT 0.00 COMMENT 'it''s a \\\\ price, with, commas\nand lines',",
        "  MODIFY COLUMN `status` enum('a,b','it''s','c)') CHARACTER SET latin1 COLLATE latin1_bin NOT NULL,",
        "  MODIFY COLUMN `made` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6) COMMENT 'a\\\\b''c',",
        "  MODIFY COLUMN `twice` int GENERATED ALWAYS AS ((`z` * 2)) STORED NULL COMMENT 'x2',",
        "  MODIFY COLUMN `hid` bigint NULL /*!80023 INVISIBLE */ DEFAULT 3"
      ].join('\n')
    ])
  })

  it('renames alone by name, and with another change by the whole definition', async () => {
    expect((await planOf({ columns: [{ was: 'token', set: { name: 'to`ken' } }, { was: 'parent_id', set: { name: 'up', comment: 'p' } }] })).statements[0]).toBe(`ALTER TABLE ${T}\n  CHANGE COLUMN \`parent_id\` \`up\` bigint unsigned NULL COMMENT 'p',\n  RENAME COLUMN \`token\` TO \`to\`\`ken\``)
    // 5.7 has no RENAME COLUMN: the definition as the server wrote it
    expect((await planOf({ columns: [{ was: 'token', set: { name: 'key' } }] }, { version: '5.7.44' })).statements[0]).toBe(`ALTER TABLE ${T}\n  CHANGE COLUMN \`token\` \`key\` char(36) COLLATE utf8mb4_unicode_ci DEFAULT (uuid())`)
  })

  it('adds columns where they stand, with a literal as it is and anything else in brackets', async () => {
    const p = await planOf({
      columns: [
        { add: { name: 'first', type: 'INT unsigned', notNull: true, default: '0' }, after: null },
        { add: { name: 'b', type: 'varchar(20)', charset: 'utf8mb4', collation: 'utf8mb4_bin', default: "'it''s'" }, after: 'id' },
        { add: { name: 'c', type: 'json', default: "'{}'" }, after: 'b' },
        { was: 'z', drop: false, set: {} }
      ].filter((c) => !('drop' in c))
    })
    expect(p.statements[0].split('\n').slice(1)).toEqual(['  ADD COLUMN `first` int unsigned NOT NULL DEFAULT 0 FIRST,', "  ADD COLUMN `b` varchar(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT 'it''s' AFTER `id`,", "  ADD COLUMN `c` json NULL DEFAULT ('{}') AFTER `b`"])
    const q = await planOf({ columns: [{ add: { name: 'x', type: 'datetime', default: 'current_timestamp', onUpdate: 'CURRENT_TIMESTAMP' } }, { add: { name: 'y', type: 'date', default: 'current_date' } }, { add: { name: 'g', type: 'int', generated: { expression: 'z + 1', stored: false }, notNull: true } }, { add: { name: 'n', type: 'int', default: 'NULL' } }, { add: { name: 'e', type: 'int', default: '(1 + 2) * (3)' } }, { add: { name: 'f', type: 'int', default: '(1 + (2))' } }] })
    expect(q.statements[0].split('\n').slice(1)).toEqual(['  ADD COLUMN `x` datetime NULL DEFAULT current_timestamp ON UPDATE CURRENT_TIMESTAMP,', '  ADD COLUMN `y` date NULL DEFAULT (current_date),', '  ADD COLUMN `g` int GENERATED ALWAYS AS (z + 1) VIRTUAL NOT NULL,', '  ADD COLUMN `n` int NULL,', '  ADD COLUMN `e` int NULL DEFAULT ((1 + 2) * (3)),', '  ADD COLUMN `f` int NULL DEFAULT (1 + (2))'])
  })

  it('puts keys in order: foreign keys and indexes go before columns and come back after them', async () => {
    const p = await planOf({
      table: { name: 'kinds', comment: 'all', charset: 'utf8mb4', collation: 'utf8mb4_bin' },
      columns: [{ was: 'note', drop: true }, { add: { name: 'n2', type: 'int' } }],
      primary: ['id'],
      indexes: [{ was: 'uq_note', drop: true }, { was: 'k_using', set: { name: 'k_up' } }, { was: 'sp', drop: true }, { was: 'ft', set: { name: 'ft2', columns: [{ name: 'body', length: null, desc: false }] } }, { add: { name: 'new`one', kind: 'unique', columns: [{ name: 'token', length: 8, desc: true }, { name: 'n2', length: null, desc: false }] } }],
      foreign: [{ was: 'fk_parent', drop: true }, { add: { name: 'fk2', columns: ['parent_id'], table: 'parent', references: ['id'], onDelete: 'NO ACTION', onUpdate: 'RESTRICT' } }]
    })
    expect(p.statements).toEqual([
      [
        `ALTER TABLE ${T}`,
        '  DROP FOREIGN KEY `fk_parent`,',
        '  DROP PRIMARY KEY,',
        '  DROP INDEX `uq_note`,',
        '  DROP INDEX `k_two`,',
        '  DROP INDEX `sp`,',
        '  DROP COLUMN `note`,',
        '  ADD COLUMN `n2` int NULL,',
        '  ADD PRIMARY KEY (`id`),',
        '  RENAME INDEX `ft` TO `ft2`,',
        '  RENAME INDEX `k_using` TO `k_up`,',
        '  ADD UNIQUE INDEX `new``one` (`token`(8) DESC, `n2`),',
        '  ADD CONSTRAINT `fk2` FOREIGN KEY (`parent_id`) REFERENCES `parent` (`id`) ON DELETE NO ACTION ON UPDATE RESTRICT,',
        "  COMMENT = 'all',",
        '  DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_bin,',
        '  RENAME TO `shop`.`kinds`'
      ].join('\n')
    ])
  })

  it('makes a foreign key again under its own name in a second statement, and under a new one in the first', async () => {
    const again = await planOf({ table: { name: 'k' }, foreign: [{ was: 'fk_parent', set: { onDelete: 'CASCADE' } }] })
    expect(again.statements).toEqual([`ALTER TABLE ${T}\n  DROP FOREIGN KEY \`fk_parent\`,\n  RENAME TO \`shop\`.\`k\``, 'ALTER TABLE `shop`.`k`\n  ADD CONSTRAINT `fk_parent` FOREIGN KEY (`parent_id`) REFERENCES `parent` (`id`) ON DELETE CASCADE ON UPDATE CASCADE'])
    expect(again.warnings).toContainEqual({ code: 'foreign-again', name: 'fk_parent' })
    expect((await planOf({ foreign: [{ was: 'fk_parent', set: { name: 'fk_up' } }] })).statements).toHaveLength(1)
    expect((await planOf({ foreign: [{ was: 'fk_parent', drop: true }, { add: { name: 'FK_parent', columns: ['id'], table: 'parent', references: ['id'], onDelete: 'CASCADE', onUpdate: 'CASCADE' } }] })).statements).toHaveLength(2)
  })

  it('makes a new table in one statement', () => {
    const empty = { kind: 'mysql', database: 'shop', name: 'reviews', server: 'MySQL 8.4.11', comment: '', charset: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci', rows: null, readOnly: null, columns: [], primary: null, indexes: [], foreign: [], checks: [], triggers: [], views: [] }
    const p = planMysql(empty as never, applyChanges(empty as never, { create: true, table: { name: 'reviews', comment: '후기', charset: 'utf8mb4', collation: 'utf8mb4_bin' }, columns: [{ add: { name: 'id', type: 'bigint', unsigned: true, auto: true } }, { add: { name: 'product_id', type: 'bigint', notNull: true } }], primary: ['id'], indexes: [{ add: { name: 'i', kind: 'index', columns: [{ name: 'product_id', length: null, desc: false }] } }], foreign: [{ add: { name: 'f', columns: ['product_id'], table: 'products', references: ['id'], onDelete: 'CASCADE', onUpdate: 'CASCADE' } }] }))
    expect(p.statements).toEqual([['CREATE TABLE `shop`.`reviews` (', '  `id` bigint unsigned NOT NULL AUTO_INCREMENT,', '  `product_id` bigint NOT NULL,', '  PRIMARY KEY (`id`),', '  INDEX `i` (`product_id`),', '  CONSTRAINT `f` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE CASCADE ON UPDATE CASCADE', ") DEFAULT CHARACTER SET = utf8mb4 COLLATE = utf8mb4_bin COMMENT = '후기'"].join('\n')])
    expect(p.warnings).toEqual([])
  })

  it('changes a database’s defaults', () => {
    expect(planDatabase('sh`op', { charset: 'utf8mb4', collation: 'utf8mb4_bin' })).toEqual({ statements: ['ALTER DATABASE `sh``op` CHARACTER SET = utf8mb4 COLLATE = utf8mb4_bin'], warnings: [{ code: 'database-default' }] })
  })

  it('refuses what is not one piece, a name no charset has, and what MySQL cannot do', async () => {
    for (const [changes, problem] of [
      [{ columns: [{ was: 'id', set: { type: 'int DEFAULT 1' } }] }, 'bad-type'],
      [{ columns: [{ was: 'z', set: { default: '1, DROP COLUMN id' } }] }, 'bad-text'],
      [{ columns: [{ add: { name: 'g', type: 'int', generated: { expression: '1) STORED, DROP COLUMN (id', stored: true } } }] }, 'bad-text'],
      [{ columns: [{ was: 'made', set: { onUpdate: 'x' } }] }, 'bad-text'],
      [{ columns: [{ was: 'note', set: { collation: 'utf8mb4_bin; x' } }] }, 'bad-input'],
      [{ table: { charset: 'a b' } }, 'bad-input'],
      [{ columns: [{ was: 'label', set: { generated: null } }] }, 'generated'],
      [{ columns: [{ add: { name: 'a', type: 'int', auto: true } }] }, 'two-auto'],
      [{}, 'nothing']
    ] as const)
      await expect(planOf(changes), JSON.stringify(changes)).rejects.toMatchObject({ problem })
    // A stored one becomes a plain column, its values as they are
    expect((await planOf({ columns: [{ was: 'twice', set: { generated: null } }] })).statements[0]).toContain('MODIFY COLUMN `twice` int NULL')
  })
})

describe('what the card warns of', () => {
  const codes = (p: { warnings: Array<{ code: string }> }) => p.warnings.map((w) => w.code)
  it('names what goes with a dropped column, the key before and after, and who reads the table', async () => {
    const p = await planOf({ columns: [{ was: 'note', drop: true }, { was: 'z', drop: true }, { was: 'parent_id', drop: true }] })
    expect(p.warnings).toEqual([
      { code: 'drop-column', column: 'z', indexes: ['k_fn'], foreign: [], checks: [] },
      { code: 'drop-column', column: 'parent_id', indexes: ['fk_parent', 'k_using'], foreign: ['fk_parent'], checks: [] },
      { code: 'drop-column', column: 'note', indexes: ['uq_note', 'k_two'], foreign: [], checks: ['ck_note'] },
      { code: 'primary', from: ['id', 'z'], to: ['id'] },
      { code: 'readers', views: ['v_all', 'other.v2'], triggers: ['t_all'] },
      { code: 'mysql-commits' }
    ])
  })

  it('tells a value that may change from one that cannot', async () => {
    const p = await planOf({ columns: [{ was: 'price', set: { type: 'decimal(10,1)' } }, { was: 'body', set: { type: 'longtext' } }, { was: 'parent_id', set: { unsigned: false, notNull: true } }, { was: 'note', set: { charset: 'latin1', collation: 'latin1_bin' } }], indexes: [{ add: { name: 'u', kind: 'unique', columns: [{ name: 'price', length: null, desc: false }] } }] })
    expect(p.warnings).toEqual([
      { code: 'type', column: 'parent_id', from: 'bigint unsigned', to: 'bigint' },
      { code: 'not-null', column: 'parent_id' },
      { code: 'type', column: 'price', from: 'decimal(10,2)', to: 'decimal(10,1)' },
      { code: 'charset', column: 'note', from: 'utf8mb4', to: 'latin1' },
      { code: 'unique', name: 'u', columns: ['price'] },
      { code: 'mysql-commits' }
    ])
    expect(codes(await planOf({ columns: [{ was: 'status', set: { charset: 'utf8mb4', collation: 'utf8mb4_bin' } }] }))).toEqual(['mysql-commits'])
    expect(codes(await planOf({ table: { name: 'x' } }))).toEqual(['readers', 'mysql-commits'])
  })
})
