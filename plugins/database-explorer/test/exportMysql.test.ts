// A MySQL database's structure as a file `mysql` runs (schema export and import design, "Export", MySQL): the server's
// own SHOW CREATE statements, no AUTO_INCREMENT counter, no DEFINER, routines and triggers between DELIMITER lines, views
// in the order they read each other, and what was left out named in the header.
import { describe, it, expect } from 'vitest'

const { exportMysql } = await import('../lib/exportMysql.mjs')
const { splitSql } = await import('../lib/sqlSplit.mjs')
const { classify } = await import('../lib/sqlClassify.mjs')

const ALL = { views: true, routines: true, triggers: true }
const AT = '2026-12-06 05:02 UTC'
const MODE = 'ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE'

type Fixture = {
  tables: Record<string, string>
  views?: Record<string, { body: string; reads: string[] }>
  routines?: Record<string, { type: 'PROCEDURE' | 'FUNCTION'; create: string | null }>
  triggers?: Record<string, { table: string; create: string }>
  events?: string[]
  keys?: Array<[string, string, string]>
}

/** A connection answering the export's reads the way MySQL 8.4 does, rows as arrays under their columns. */
function fakeMysql(f: Fixture) {
  const calls: string[] = []
  const rows = (columns: string[], r: unknown[][]) => ({ columns, rows: r, affectedRows: null, cut: false })
  const ident = (sql: string) => /`((?:[^`]|``)*)`\s*$/.exec(sql)?.[1].split('``').join('`') ?? ''
  return {
    calls,
    kind: 'mysql',
    async run(sql: string, o: { values?: unknown[] }) {
      calls.push(sql)
      if (sql.startsWith('USE ')) return rows([], [])
      if (sql.includes('information_schema.TABLES')) return rows(['TABLE_NAME'], Object.keys(f.tables).sort().map((t) => [t]))
      if (sql.includes('information_schema.VIEW_TABLE_USAGE'))
        return rows(['VIEW_NAME', 'TABLE_SCHEMA', 'TABLE_NAME'], Object.entries(f.views ?? {}).flatMap(([v, x]) => x.reads.map((r) => [v, 'shop', r])))
      if (sql.includes('information_schema.VIEWS')) return rows(['TABLE_NAME'], Object.keys(f.views ?? {}).sort().map((v) => [v]))
      if (sql.includes('information_schema.ROUTINES')) return rows(['ROUTINE_NAME', 'ROUTINE_TYPE'], Object.entries(f.routines ?? {}).map(([n, r]) => [n, r.type]))
      if (sql.includes('information_schema.TRIGGERS')) return rows(['TRIGGER_NAME', 'EVENT_OBJECT_TABLE'], Object.entries(f.triggers ?? {}).map(([n, t]) => [n, t.table]))
      if (sql.includes('information_schema.EVENTS')) return rows(['EVENT_NAME'], (f.events ?? []).map((e) => [e]))
      if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return rows(['TABLE_NAME', 'REFERENCED_TABLE_SCHEMA', 'REFERENCED_TABLE_NAME'], f.keys ?? [])
      if (sql.startsWith('SHOW CREATE TABLE')) return rows(['Table', 'Create Table'], [[ident(sql), f.tables[ident(sql)]]])
      if (sql.startsWith('SHOW CREATE VIEW')) {
        const v = ident(sql)
        return rows(['View', 'Create View', 'character_set_client', 'collation_connection'], [[v, `CREATE ALGORITHM=UNDEFINED DEFINER=\`root\`@\`%\` SQL SECURITY DEFINER VIEW \`${v}\` AS ${f.views?.[v].body}`, 'utf8mb4', 'utf8mb4_0900_ai_ci']])
      }
      if (sql.startsWith('SHOW CREATE PROCEDURE') || sql.startsWith('SHOW CREATE FUNCTION')) {
        const n = ident(sql)
        const type = sql.startsWith('SHOW CREATE PROCEDURE') ? 'Procedure' : 'Function'
        return rows([type, 'sql_mode', `Create ${type}`, 'character_set_client', 'collation_connection', 'Database Collation'], [[n, MODE, f.routines?.[n].create ?? null, 'utf8mb4', 'utf8mb4_0900_ai_ci', 'utf8mb4_0900_ai_ci']])
      }
      if (sql.startsWith('SHOW CREATE TRIGGER')) {
        const n = ident(sql)
        return rows(['Trigger', 'sql_mode', 'SQL Original Statement', 'character_set_client', 'collation_connection', 'Database Collation', 'Created'], [[n, MODE, f.triggers?.[n].create, 'utf8mb4', 'utf8mb4_0900_ai_ci', 'utf8mb4_0900_ai_ci', '2026-12-06 05:00:00.00']])
      }
      throw new Error(`unexpected: ${sql} ${JSON.stringify(o.values)}`)
    }
  }
}

const SHOP: Fixture = {
  tables: {
    customers: 'CREATE TABLE `customers` (\n  `id` int NOT NULL AUTO_INCREMENT,\n  `email` varchar(190) NOT NULL,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB AUTO_INCREMENT=831 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci',
    orders:
      'CREATE TABLE `orders` (\n  `id` int NOT NULL AUTO_INCREMENT,\n  `customer_id` int NOT NULL,\n  `status` varchar(10) NOT NULL,\n  PRIMARY KEY (`id`),\n  CONSTRAINT `fk_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`)\n) ENGINE=InnoDB AUTO_INCREMENT=12401 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci'
  },
  // After USE, MySQL names tables without the database (measured, Task 12); three-part names and routine calls keep it
  views: { v_open: { body: "select `shop`.`orders`.`id` AS `id` from `orders` where (`shop`.`orders`.`status` = 'shop`.')", reads: ['orders'] } },
  routines: { close_order: { type: 'PROCEDURE', create: "CREATE DEFINER=`root`@`%` PROCEDURE `close_order`(IN p_id INT)\nBEGIN\n  UPDATE orders SET status = 'done;' WHERE id = p_id;\nEND" } },
  triggers: { orders_bi: { table: 'orders', create: "CREATE DEFINER=`root`@`%` TRIGGER `orders_bi` BEFORE INSERT ON `orders` FOR EACH ROW SET NEW.status = 'open'" } },
  keys: [['orders', 'shop', 'customers']]
}
const exported = (f: Fixture, o: Partial<{ tables: string[] | null; include: typeof ALL }> = {}) =>
  exportMysql(fakeMysql(f), { database: 'shop', tables: o.tables ?? null, include: o.include ?? ALL, server: 'MySQL 8.4.13', at: AT, timeoutMs: () => 120_000 })
const statements = (text: string) => splitSql('mysql', text).statements.map((s: { text: string }) => s.text)

describe('the MySQL export', () => {
  it('writes tables, routines, views and triggers in a file mysql runs, with no AUTO_INCREMENT and no DEFINER', async () => {
    const r = await exported(SHOP)
    expect(r.counts).toEqual({ tables: 2, views: 1, routines: 1, triggers: 1 })
    expect(r.text).not.toMatch(/AUTO_INCREMENT=\d/)
    expect(r.text).toContain('`id` int NOT NULL AUTO_INCREMENT')
    expect(r.text).not.toMatch(/DEFINER=/)
    expect(r.text).toMatch(/^-- Astera Database Explorer: structure of database shop on MySQL 8\.4\.13\n-- 2026-12-06 05:02 UTC\. No rows\./)
    expect(r.text).toContain('-- Not included: users, grants.')
    const s = statements(r.text)
    expect(s.slice(0, 3)).toEqual(['SET NAMES utf8mb4', 'SET @OLD_SQL_MODE = @@SESSION.sql_mode', 'SET FOREIGN_KEY_CHECKS = 0'])
    expect(s.slice(-2)).toEqual(['SET FOREIGN_KEY_CHECKS = 1', 'SET SESSION sql_mode = @OLD_SQL_MODE'])
    const order = ['CREATE TABLE `customers`', 'CREATE TABLE `orders`', 'CREATE PROCEDURE `close_order`', 'CREATE ALGORITHM=UNDEFINED SQL SECURITY DEFINER VIEW `v_open`', 'CREATE TRIGGER `orders_bi`']
    const at = order.map((x) => s.findIndex((t: string) => t.startsWith(x)))
    expect(at.every((x) => x >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(s[at[2] - 1]).toBe(`SET SESSION sql_mode = '${MODE}'`)
    expect(s[at[4] - 1]).toBe(`SET SESSION sql_mode = '${MODE}'`)
    // Final review: the views after a routine were made under the routine's sql_mode, not the session's
    expect(s[at[2] + 1]).toBe('SET SESSION sql_mode = @OLD_SQL_MODE')
    expect(s[at[4] + 1]).toBe('SET SESSION sql_mode = @OLD_SQL_MODE')
    expect(s.every((t: string) => classify('mysql', t).action === 'run')).toBe(true)
    expect(r.references).toEqual([])
    expect(r.leftOut).toEqual([])
  })

  it('orders views after the views they read, and strips the source database from their bodies, outside strings', async () => {
    const r = await exported({ ...SHOP, views: { ...SHOP.views, a_recent: { body: 'select `shop`.`v_open`.`id` AS `id` from `shop`.`v_open`', reads: ['v_open'] } } })
    const s = statements(r.text)
    const open = s.findIndex((t: string) => t.includes('VIEW `v_open`'))
    const recent = s.findIndex((t: string) => t.includes('VIEW `a_recent`'))
    expect(open).toBeGreaterThanOrEqual(0)
    expect(recent).toBeGreaterThan(open)
    expect(s[open]).toBe("CREATE ALGORITHM=UNDEFINED SQL SECURITY DEFINER VIEW `v_open` AS select `orders`.`id` AS `id` from `orders` where (`orders`.`status` = 'shop`.')")
  })

  // Final review: a table named as the database lost its name in a view, and a partitioned table kept its counter
  it('takes the source database only off routine calls and three-part names, and the counter off a partitioned table', async () => {
    const r = await exported({
      tables: {
        shop: 'CREATE TABLE `shop` (\n  `id` int NOT NULL AUTO_INCREMENT,\n  PRIMARY KEY (`id`)\n) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4\n/*!50100 PARTITION BY RANGE (`id`)\n(PARTITION p0 VALUES LESS THAN (10) ENGINE = InnoDB,\n PARTITION p1 VALUES LESS THAN MAXVALUE ENGINE = InnoDB) */'
      },
      views: { v: { body: 'select `shop`.`id` AS `id`,`shop`.`f`(`shop`.`id`) AS `x`,`shop`.`shop`.`id` AS `y` from `shop`', reads: ['shop'] } }
    })
    const s = statements(r.text)
    expect(s.find((t: string) => t.includes('VIEW `v`'))).toBe('CREATE ALGORITHM=UNDEFINED SQL SECURITY DEFINER VIEW `v` AS select `shop`.`id` AS `id`,`f`(`shop`.`id`) AS `x`,`shop`.`id` AS `y` from `shop`')
    expect(r.text).not.toMatch(/AUTO_INCREMENT=\d/)
    expect(r.text).toContain('PARTITION p1 VALUES LESS THAN MAXVALUE')
  })

  it('exports chosen tables: their triggers, views that read only them, and names the tables their keys reference', async () => {
    const r = await exported({ ...SHOP, views: { ...SHOP.views, both: { body: 'select 1 AS `1` from `shop`.`orders` join `shop`.`customers`', reads: ['orders', 'customers'] } } }, { tables: ['orders'] })
    expect(r.counts).toEqual({ tables: 1, views: 1, routines: 1, triggers: 1 })
    expect(r.text).not.toContain('CREATE TABLE `customers`')
    expect(r.text).not.toContain('VIEW `both`')
    expect(r.references).toEqual(['customers'])
    expect(r.text).toContain('-- References tables not in this file: customers.')
    expect(r.text).toContain('-- Scope: tables orders.')
  })

  it('leaves out what is unchecked, a routine it cannot read, and events, and names them', async () => {
    const r = await exported({ ...SHOP, routines: { close_order: { type: 'PROCEDURE', create: null } }, events: ['nightly'] })
    expect(r.counts.routines).toBe(0)
    expect(r.leftOut).toEqual([
      { what: 'unreadable-routine', names: ['close_order'] },
      { what: 'event', names: ['nightly'] }
    ])
    expect(r.text).toContain('-- Left out: routines this account cannot read (close_order); events (nightly).')
    const none = await exported(SHOP, { include: { views: false, routines: false, triggers: false } })
    expect(none.counts).toEqual({ tables: 2, views: 0, routines: 0, triggers: 0 })
    expect(none.text).toContain('-- Includes: tables only.')
  })

  it('reads on the database it exports, and stops when its time is up', async () => {
    const conn = fakeMysql(SHOP)
    await exportMysql(conn, { database: 'shop', tables: null, include: ALL, server: 'MySQL 8.4.13', at: AT, timeoutMs: () => 120_000 })
    expect(conn.calls[0]).toBe('USE `shop`')
    await expect(exportMysql(fakeMysql(SHOP), { database: 'shop', tables: null, include: ALL, server: 'MySQL', at: AT, timeoutMs: () => 0 })).rejects.toMatchObject({ timeout: true })
  })
})
