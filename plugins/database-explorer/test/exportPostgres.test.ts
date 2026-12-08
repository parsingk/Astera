// A PostgreSQL schema's structure assembled from the catalog as a file `psql` runs (schema export and import design,
// "Export", PostgreSQL, calls 5, 6 and the plan's calls on functions): types, sequences, tables with their constraints,
// foreign keys after every table, indexes, views in the order they read each other, functions where their dependencies
// put them, triggers and comments; what it cannot export named in the header. The connection answers each catalog read
// by the key its first line names (`-- export: <key>`), rows shaped as the plugin's queries ask for them.
import { describe, it, expect } from 'vitest'

const { exportPostgres } = await import('../lib/exportPostgres.mjs')
const { splitSql } = await import('../lib/sqlSplit.mjs')
const { classify } = await import('../lib/sqlClassify.mjs')

const ALL = { views: true, routines: true, triggers: true }
const AT = '2026-12-06 05:02 UTC'
type Rows = Record<string, unknown[][]>

function fakePg(f: Rows) {
  const calls: string[] = []
  return {
    calls,
    kind: 'postgres',
    async begin() {
      calls.push('begin')
    },
    async rollback() {
      calls.push('rollback')
      return {}
    },
    async run(sql: string, o: { values?: unknown[] }) {
      const key = /^-- export: ([a-z-]+)/.exec(sql)?.[1]
      calls.push(key ?? sql)
      if (key === undefined) return { columns: [], rows: [], affectedRows: null, cut: false }
      if (!(key in f) && key !== 'schema') throw new Error(`no rows for ${key}`)
      expect(o.values?.[0]).toBe('app')
      return { columns: [], rows: f[key] ?? [['app', null]], affectedRows: null, cut: false }
    }
  }
}

const FN_TOUCH = "CREATE OR REPLACE FUNCTION app.orders_touch()\n RETURNS trigger\n LANGUAGE plpgsql\nAS $function$ BEGIN NEW.updated := now(); RETURN NEW; END; $function$\n"
const FN_CODE = "CREATE OR REPLACE FUNCTION app.next_code()\n RETURNS text\n LANGUAGE sql\nAS $function$ SELECT 'c' || 1 $function$\n"
const FN_OPEN = 'CREATE OR REPLACE FUNCTION app.open_orders()\n RETURNS SETOF app.orders\n LANGUAGE sql\nAS $function$ SELECT * FROM app.orders $function$\n'
const APP: Rows = {
  schema: [['app', "COMMENT ON SCHEMA app IS 'the shop'"]],
  extensions: [['CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public']],
  enums: [['mood', "CREATE TYPE app.mood AS ENUM ('sad', 'ok')", null]],
  domains: [['code', 'CREATE DOMAIN app.code AS text', "COMMENT ON DOMAIN app.code IS 'a code'", ["ALTER DOMAIN app.code ADD CONSTRAINT code_check CHECK ((VALUE ~ '^[a-z]+$'::text))"]]],
  composites: [],
  sequences: [['orders_no_seq', 'CREATE SEQUENCE app.orders_no_seq AS bigint INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1 NO CYCLE', 'ALTER SEQUENCE app.orders_no_seq OWNED BY app.orders.no', 'orders', ['orders']]],
  functions: [
    ['101', 'next_code', FN_CODE, 'f', false, null],
    ['102', 'open_orders', FN_OPEN, 'f', true, "COMMENT ON FUNCTION app.open_orders() IS 'open ones'"],
    ['103', 'orders_touch', FN_TOUCH, 'f', false, null]
  ],
  tables: [
    ['201', 'customers', 'app.customers', 'r', 'p', false, false, false, false, null],
    ['202', 'orders', 'app.orders', 'r', 'u', false, false, false, false, "COMMENT ON TABLE app.orders IS 'orders'"]
  ],
  columns: [
    ['customers', 'id integer GENERATED ALWAYS AS IDENTITY (INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1 NO CYCLE) NOT NULL', null],
    ['orders', 'id integer NOT NULL', null],
    ['orders', "no bigint NOT NULL DEFAULT nextval('app.orders_no_seq'::regclass)", null],
    ['orders', 'customer_id integer NOT NULL', "COMMENT ON COLUMN app.orders.customer_id IS 'who'"],
    ['orders', 'code app.code DEFAULT app.next_code()', null],
    ['orders', 'mood app.mood', null],
    ['orders', 'updated timestamp with time zone', null]
  ],
  constraints: [
    ['customers', 'customers_pkey', 'p', 'PRIMARY KEY (id)', null, null],
    ['orders', 'orders_customer_fk', 'f', 'FOREIGN KEY (customer_id) REFERENCES app.customers(id)', 'app', 'customers'],
    ['orders', 'orders_no_check', 'c', 'CHECK ((no > 0))', null, null],
    ['orders', 'orders_pkey', 'p', 'PRIMARY KEY (id)', null, null]
  ],
  indexes: [['orders', 'CREATE INDEX orders_mood_idx ON app.orders USING btree (mood)', 'r']],
  views: [['301', 'v_open', 'app.v_open', 'v', ' SELECT id\n   FROM app.orders\n  WHERE (mood = \'ok\'::app.mood);', ['security_barrier=true', 'check_option=local'], null]],
  deps: [['r301', 'r202']],
  triggers: [['orders', 'CREATE TRIGGER orders_touch BEFORE UPDATE ON app.orders FOR EACH ROW EXECUTE FUNCTION app.orders_touch()', '103']],
  left: [[null, null, null, null, null, null, null]]
}
const run = (f: Rows, o: Partial<{ tables: string[] | null; include: typeof ALL }> = {}) =>
  exportPostgres(fakePg(f), { schema: 'app', tables: o.tables ?? null, include: o.include ?? ALL, server: 'PostgreSQL 17.12', at: AT, timeoutMs: () => 120_000 })
const statements = (text: string) => splitSql('postgres', text).statements.map((s: { text: string }) => s.text)

describe('the PostgreSQL export', () => {
  it('writes types, sequences, tables, keys, indexes, views, functions, triggers and comments in an order psql runs', async () => {
    const conn = fakePg(APP)
    const r = await exportPostgres(conn, { schema: 'app', tables: null, include: ALL, server: 'PostgreSQL 17.12', at: AT, timeoutMs: () => 120_000 })
    expect(conn.calls.slice(0, 3)).toEqual(['begin', 'SET TRANSACTION READ ONLY', "SET LOCAL search_path = ''"])
    expect(conn.calls.at(-1)).toBe('rollback')
    const order = ['CREATE SCHEMA IF NOT EXISTS app', 'CREATE TYPE app.mood', 'CREATE SEQUENCE', 'CREATE UNLOGGED TABLE app.orders', 'ALTER SEQUENCE app.orders_no_seq OWNED BY', 'ADD CONSTRAINT orders_customer_fk', 'CREATE INDEX', 'CREATE VIEW', 'CREATE TRIGGER', 'COMMENT ON SCHEMA', 'COMMENT ON TABLE']
    const at = order.map((s) => r.text.indexOf(s))
    expect(at.every((x) => x >= 0), JSON.stringify(at)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    const s = statements(r.text)
    expect(s.every((t: string) => classify('postgres', t).action === 'run')).toBe(true)
    expect(s.slice(0, 2)).toEqual(['CREATE SCHEMA IF NOT EXISTS app', 'SET check_function_bodies = false'])
    expect(s).toContain('CREATE UNLOGGED TABLE app.orders (\n    id integer NOT NULL,\n    no bigint NOT NULL DEFAULT nextval(\'app.orders_no_seq\'::regclass),\n    customer_id integer NOT NULL,\n    code app.code DEFAULT app.next_code(),\n    mood app.mood,\n    updated timestamp with time zone,\n    CONSTRAINT orders_pkey PRIMARY KEY (id),\n    CONSTRAINT orders_no_check CHECK ((no > 0))\n)')
    expect(s).toContain("CREATE VIEW app.v_open WITH (security_barrier=true) AS SELECT id\n   FROM app.orders\n  WHERE (mood = 'ok'::app.mood) WITH LOCAL CHECK OPTION")
    expect(r.counts).toEqual({ tables: 2, views: 1, routines: 3, triggers: 1 })
    expect(r.text).toMatch(/^-- Astera Database Explorer: structure of schema app on PostgreSQL 17\.12\n-- 2026-12-06 05:02 UTC\. No rows\./)
    expect(r.text).toContain('-- Not included: users, roles, grants, ownership.')
    expect(r.text).toContain('-- CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;')
  })

  it('puts a function a column default calls before the tables, and one returning a table’s rows after them', async () => {
    const s = statements((await run(APP)).text)
    const table = s.findIndex((t: string) => t.startsWith('CREATE TABLE app.customers'))
    expect(s.findIndex((t: string) => t.includes('FUNCTION app.next_code'))).toBeLessThan(table)
    expect(s.findIndex((t: string) => t.includes('FUNCTION app.open_orders'))).toBeGreaterThan(table)
  })

  // Final review: a domain whose check calls a function of the schema was made before that function
  it('adds a domain’s checks after the functions made before the tables', async () => {
    const s = statements((await run(APP)).text)
    const domain = s.indexOf('CREATE DOMAIN app.code AS text')
    const fn = s.findIndex((t: string) => t.includes('FUNCTION app.next_code'))
    const check = s.indexOf("ALTER DOMAIN app.code ADD CONSTRAINT code_check CHECK ((VALUE ~ '^[a-z]+$'::text))")
    const table = s.findIndex((t: string) => t.startsWith('CREATE TABLE app.customers'))
    expect([domain, fn, check, table].every((x) => x >= 0)).toBe(true)
    expect(domain < fn && fn < check && check < table).toBe(true)
  })

  it('orders views and the functions they call by their dependencies', async () => {
    const f = { ...APP, views: [...APP.views, ['302', 'a_view', 'app.a_view', 'v', ' SELECT * FROM app.v_open;', null, null]], deps: [['r301', 'r202'], ['r302', 'r301'], ['r302', 'p102']] }
    const s = statements((await run(f)).text)
    const open = s.findIndex((t: string) => t.startsWith('CREATE VIEW app.v_open'))
    const a = s.findIndex((t: string) => t.startsWith('CREATE VIEW app.a_view'))
    const fn = s.findIndex((t: string) => t.includes('FUNCTION app.open_orders'))
    expect(open).toBeLessThan(a)
    expect(fn).toBeLessThan(a)
  })

  it('comments out a foreign key to a table not chosen and names it', async () => {
    const r = await run(APP, { tables: ['orders'] })
    expect(r.references).toEqual(['customers'])
    expect(r.text).toContain('-- ALTER TABLE app.orders ADD CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES app.customers(id);')
    expect(statements(r.text).some((t: string) => t.includes('orders_customer_fk'))).toBe(false)
    expect(r.text).not.toContain('CREATE TABLE app.customers')
    expect(r.text).toContain('-- References tables not in this file: customers (their foreign keys are written as comments).')
    expect(r.counts.tables).toBe(1)
  })

  it('names what it left out: a partitioned table, an aggregate, a policy', async () => {
    const f = { ...APP, tables: [...APP.tables, ['203', 'events_p', 'app.events_p', 'p', 'p', false, false, false, false, null]], left: [[['my_sum'], null, null, ['own_rows on orders'], null, null, null]] }
    const r = await run(f)
    expect(r.leftOut).toEqual([
      { what: 'partitioned', names: ['events_p'] },
      { what: 'aggregate', names: ['my_sum'] },
      { what: 'policy', names: ['own_rows on orders'] }
    ])
    expect(r.text).toContain('-- Left out: partitioned tables (events_p); aggregates (my_sum); row security policies (own_rows on orders).')
    expect(r.text).not.toContain('events_p (')
  })

  it('writes a materialized view WITH NO DATA and keeps the trigger’s function when routines are unchecked', async () => {
    const f = { ...APP, views: [['303', 'm_totals', 'app.m_totals', 'm', ' SELECT count(*) AS n\n   FROM app.orders;', null, null]], indexes: [...APP.indexes, ['m_totals', 'CREATE UNIQUE INDEX m_totals_n ON app.m_totals USING btree (n)', 'm']], deps: [['r303', 'r202']] }
    const r = await run(f, { include: { views: true, routines: false, triggers: true } })
    const s = statements(r.text)
    expect(s).toContain('CREATE MATERIALIZED VIEW app.m_totals AS SELECT count(*) AS n\n   FROM app.orders WITH NO DATA')
    expect(s.findIndex((t: string) => t.startsWith('CREATE UNIQUE INDEX m_totals_n'))).toBeGreaterThan(s.findIndex((t: string) => t.startsWith('CREATE MATERIALIZED VIEW')))
    expect(s.some((t: string) => t.includes('FUNCTION app.orders_touch'))).toBe(true)
    expect(s.some((t: string) => t.includes('FUNCTION app.next_code'))).toBe(false)
    expect(r.counts.routines).toBe(1)
  })

  it('stops when its time is up, and rolls back', async () => {
    const conn = fakePg(APP)
    await expect(exportPostgres(conn, { schema: 'app', tables: null, include: ALL, server: 'PostgreSQL', at: AT, timeoutMs: () => 0 })).rejects.toMatchObject({ timeout: true })
    expect(conn.calls.at(-1)).toBe('rollback')
  })
})
