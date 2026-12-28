// Reading and changing a structure through the panel's messages (structure editor design, "Applying"): a plan made of
// the table as the Host code reads it, approved once and checked again before it runs, a job its view does not hold,
// and an end that says what was applied, a statement stopped or a connection lost included.
import { describe, it, expect } from 'vitest'
import { serverRig, VIEW, PROFILE } from './serverRig'

const { STRUCTURE_MAX_MS, STRUCTURE_PLAN_MS } = await import('../lib/structure.mjs')

type Rig = ReturnType<typeof serverRig>
const PG = { ...PROFILE, kind: 'postgres', port: 5432, database: 'app' }
const ORDERS = (extra = '') =>
  `CREATE TABLE \`orders\` (\n  \`id\` bigint NOT NULL AUTO_INCREMENT,\n  \`customer_id\` bigint NOT NULL,\n  \`note\` varchar(50) DEFAULT NULL,\n${extra}  PRIMARY KEY (\`id\`),\n  KEY \`fk_c\` (\`customer_id\`),\n  CONSTRAINT \`fk_c\` FOREIGN KEY (\`customer_id\`) REFERENCES \`customers\` (\`id\`)\n) ENGINE=InnoDB AUTO_INCREMENT=9 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`
type Answers = { create?: () => string; rows?: string; first?: unknown[][]; stamps?: string; run?: (sql: string) => any }
/** A MySQL that answers the reads of `orders`, and `run` for everything else. */
const mysql = (o: Answers = {}) => (sql: string) => {
  const rows = (r: unknown[][]) => ({ rows: r })
  if (/^SELECT @@SESSION.sql_mode/.test(sql)) return rows([['STRICT_TRANS_TABLES,NO_ZERO_DATE', '1']])
  if (/information_schema.TABLES/.test(sql)) return rows([['InnoDB', o.rows ?? '240', 'utf8mb4_0900_ai_ci', 'BASE TABLE']])
  if (/^SHOW CREATE/.test(sql)) return rows([['orders', (o.create ?? ORDERS)()]])
  if (/information_schema.COLUMNS/.test(sql)) return rows([['note', 'utf8mb4', 'utf8mb4_0900_ai_ci']])
  if (/VIEW_TABLE_USAGE/.test(sql)) return rows([['shop', 'v_daily_sales']])
  if (/^SELECT 1 FROM/.test(sql)) return rows(o.first ?? [])
  if (/^SHOW VARIABLES/.test(sql)) return rows([['explicit_defaults_for_timestamp', o.stamps ?? 'ON']])
  return o.run?.(sql) ?? {}
}
/** A PostgreSQL with the table `orders` of two columns. */
const postgres = (o: { oid?: () => string; run?: (sql: string) => any } = {}) => (sql: string) => {
  const key = /^-- structure: (\w+)/.exec(sql)?.[1]
  if (key === 'table') return { rows: [[o.oid?.() ?? '16582', 'r', false, false, '3', null, 'app.orders', 'UTF8', 'C']] }
  if (key === 'columns') return { rows: [['id', 'bigint', true, null, '', '', null, null, false, [], 'id'], ['note', 'text', false, null, '', '', null, null, false, [], 'note']] }
  if (key === 'types') return { rows: [[true, false, true, true, true]] }
  return o.run?.(sql) ?? {}
}
/** A change reads the table again before it runs, a few more turns than one settle gives. */
const settled = async (rig: Rig) => {
  for (let i = 0; i < 10; i++) await rig.settle()
}
async function whole(rig: Rig, first: Record<string, any>) {
  expect(first.ok, JSON.stringify(first)).toBe(true)
  let text = first.text
  while (text.length < first.total) {
    const a = await rig.ask({ v: 1, type: 'structure.piece', piece: first.piece, offset: text.length })
    expect(a.ok, JSON.stringify(a)).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(a))).toBeLessThan(64 * 1024)
    text += a.text
  }
  return JSON.parse(text)
}
const at = (profile: object = PROFILE) => ({ v: 1, profile, database: 'shop', table: 'orders' })
const read = async (rig: Rig, profile: object = PROFILE) => whole(rig, await rig.ask({ ...at(profile), type: 'structure.read' }))
const ADD = { columns: [{ add: { name: 'memo', type: 'varchar(20)' } }] }
const AGAIN = { foreign: [{ was: 'fk_c', set: { onDelete: 'CASCADE' } }] }
async function planned(rig: Rig, changes: object = ADD, profile: object = PROFILE) {
  const { revision } = await read(rig, profile)
  return whole(rig, await rig.ask({ ...at(profile), type: 'structure.plan', what: 'change', revision, changes }))
}
async function started(rig: Rig, changes: object = ADD, profile: object = PROFILE) {
  const plan = await planned(rig, changes, profile)
  const act = await rig.ask({ v: 1, type: 'structure.act', view: VIEW, planId: plan.id })
  expect(act.ok, JSON.stringify(act)).toBe(true)
  await settled(rig)
  return { plan, jobId: act.jobId as string }
}
const PREPARED = "SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ZERO_DATE,STRICT_ALL_TABLES,NO_AUTO_VALUE_ON_ZERO', sql_quote_show_create = 1, lock_wait_timeout = 10"
/** What the last connection was told after its reads. */
const said = (rig: Rig, which = rig.driver) => which.opened.at(-1)!.calls.filter((c) => c.what !== 'ping').map((c) => (c.what === 'run' ? c.sql! : c.what)).filter((s) => !/^(SELECT (@@|ENGINE|COLUMN_NAME|TRIGGER_NAME|DISTINCT)|SHOW|-- structure)/.test(s))
const endOf = (rig: Rig, jobId: string) => rig.posted.find((m) => m.type === 'job.end' && m.jobId === jobId)
const status = (rig: Rig, table: string | null = 'orders') => rig.ask({ v: 1, type: 'structure.status', profileId: PROFILE.id, database: 'shop', table })

describe('reading a structure', () => {
  it('answers the table and its revision, in pieces when it is long', async () => {
    const long = Array.from({ length: 900 }, (_, i) => `  \`c${i}\` varchar(50) DEFAULT NULL COMMENT '${'설명'.repeat(20)}',\n`).join('')
    const rig = serverRig({ script: mysql({ create: () => ORDERS(long) }) })
    const r = await read(rig)
    expect(r.table.columns).toHaveLength(903)
    expect(r.table).toMatchObject({ kind: 'mysql', name: 'orders', rows: 240, views: ['v_daily_sales'] })
    expect(r.revision).toMatch(/^[0-9a-f]{32}$/)
    expect(await rig.ask({ v: 1, type: 'structure.piece', piece: 'gone', offset: 0 })).toMatchObject({ ok: false, problem: 'no-result' })
  })

  it('reads a production table too, and says what is not there', async () => {
    const rig = serverRig({ script: mysql() })
    expect((await read(rig, { ...PROFILE, production: true })).table.name).toBe('orders')
    const none = serverRig({ script: (sql) => (/information_schema.TABLES/.test(sql) ? {} : mysql()(sql)) })
    expect(await none.ask({ ...at(), type: 'structure.read' })).toMatchObject({ ok: false, problem: 'no-table' })
    expect(await rig.ask({ ...at(), table: '', type: 'structure.read' })).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(await rig.ask({ ...at({ ...PROFILE, kind: 'redis' }), type: 'structure.read' })).toMatchObject({ ok: false, problem: 'bad-input' })
  })

  it('answers what its lists offer: MySQL’s character sets, PostgreSQL’s own types', async () => {
    const rig = serverRig({
      script: (sql) =>
        /CHARACTER_SETS/.test(sql) ? { rows: [['utf8mb4', 'utf8mb4_0900_ai_ci'], ['latin1', 'latin1_swedish_ci']] }
        : /COLLATIONS/.test(sql) ? { rows: [['latin1_swedish_ci', 'latin1'], ['utf8mb4_bin', 'utf8mb4']] }
        : /SCHEMATA/.test(sql) ? { rows: [['utf8mb4', 'utf8mb4_bin']] }
        : /^-- structure: own types/.test(sql) ? { rows: [['mood']] }
        : /^-- structure: collations/.test(sql) ? { rows: [['"C"'], ['und-x-icu']] }
        : /^-- structure: database/.test(sql) ? { rows: [['UTF8', 'en_US.utf8']] }
        : {}
    })
    expect(await whole(rig, await rig.ask({ v: 1, type: 'structure.choices', profile: PROFILE, database: 'shop' }))).toEqual({
      server: 'MySQL 8.4.3',
      version: 80403,
      charsets: [{ name: 'utf8mb4', collation: 'utf8mb4_0900_ai_ci' }, { name: 'latin1', collation: 'latin1_swedish_ci' }],
      collations: [{ name: 'latin1_swedish_ci', charset: 'latin1' }, { name: 'utf8mb4_bin', charset: 'utf8mb4' }],
      types: [],
      defaults: { charset: 'utf8mb4', collation: 'utf8mb4_bin', encoding: null }
    })
    expect(await whole(rig, await rig.ask({ v: 1, type: 'structure.choices', profile: PG, database: 'app' }))).toEqual({
      server: 'PostgreSQL 17.2',
      version: 170002,
      charsets: [],
      collations: [{ name: '"C"', charset: null }, { name: 'und-x-icu', charset: null }],
      types: ['mood'],
      defaults: { charset: null, collation: 'en_US.utf8', encoding: 'UTF8' }
    })
  })
})

describe('planning a change', () => {
  it('makes the statements from the table it reads itself, and runs nothing', async () => {
    const rig = serverRig({ script: mysql() })
    const plan = await planned(rig)
    expect(plan).toEqual({ id: expect.any(String), what: 'change', database: 'shop', table: 'orders', name: 'orders', rows: 240, statements: ['ALTER TABLE `shop`.`orders`\n  ADD COLUMN `memo` varchar(20) NULL'], warnings: [{ code: 'mysql-commits' }] })
    expect(rig.calls().some((c) => c.what === 'run' && /^ALTER/.test(String(c.sql)))).toBe(false)
  })

  it('refuses a table changed since it was read, and a change that cannot be', async () => {
    let extra = ''
    const rig = serverRig({ script: mysql({ create: () => ORDERS(extra) }) })
    const { revision } = await read(rig)
    const ask = (more: object) => rig.ask({ ...at(), type: 'structure.plan', what: 'change', revision, ...more })
    expect(await ask({ changes: { columns: [{ was: 'id', set: { name: '' } }] } })).toMatchObject({ ok: false, problem: 'bad-name' })
    expect(await ask({ changes: {} })).toMatchObject({ ok: false, problem: 'nothing' })
    expect(await ask({ what: 'other', changes: ADD })).toMatchObject({ ok: false, problem: 'bad-input' })
    extra = '  `b` int DEFAULT NULL,\n'
    expect(await ask({ changes: ADD })).toMatchObject({ ok: false, problem: 'changed' })
  })

  it('never plans for a production connection or a system database', async () => {
    const rig = serverRig({ script: mysql() })
    for (const what of ['change', 'create', 'drop', 'database']) {
      expect(await rig.ask({ ...at({ ...PROFILE, production: true }), type: 'structure.plan', what, changes: ADD })).toMatchObject({ ok: false, problem: 'production' })
      expect(await rig.ask({ ...at(), database: 'mysql', type: 'structure.plan', what, changes: ADD, settings: { charset: 'utf8mb4', collation: 'utf8mb4_bin' } })).toMatchObject({ ok: false, problem: 'read-only' })
    }
    expect(rig.calls().filter((c) => c.what === 'run' && /^(ALTER|CREATE|DROP)/.test(String(c.sql)))).toEqual([])
  })

  it('plans a drop with the rows it holds, an estimate of 0 looked at', async () => {
    for (const [rows, first, told] of [['240', [], 240], ['0', [], 0], ['0', [[1]], null]] as const) {
      const rig = serverRig({ script: mysql({ rows, first: first as unknown as unknown[][] }) })
      const { revision } = await read(rig)
      const plan = await whole(rig, await rig.ask({ ...at(), type: 'structure.plan', what: 'drop', revision }))
      expect(plan).toMatchObject({ what: 'drop', rows: told, statements: ['DROP TABLE `shop`.`orders`'], warnings: [{ code: 'drop-table' }, { code: 'readers', views: ['v_daily_sales'], triggers: [] }, { code: 'mysql-commits' }] })
    }
    const rig = serverRig({ script: postgres() })
    const { revision } = await read(rig, PG)
    expect(await whole(rig, await rig.ask({ ...at(PG), type: 'structure.plan', what: 'drop', revision }))).toMatchObject({ statements: ['DROP TABLE "shop"."orders"'], warnings: [{ code: 'drop-table' }, { code: 'postgres-together' }] })
  })

  it('plans a new table and a database’s defaults', async () => {
    const rig = serverRig({ script: mysql() })
    const made = await whole(rig, await rig.ask({ v: 1, type: 'structure.plan', what: 'create', profile: PROFILE, database: 'shop', changes: { create: true, table: { name: 'reviews' }, ...ADD } }))
    expect(made).toMatchObject({ what: 'create', table: null, name: 'reviews', rows: 0, statements: ['CREATE TABLE `shop`.`reviews` (\n  `memo` varchar(20) NULL\n)'], warnings: [] })
    const db = await whole(rig, await rig.ask({ v: 1, type: 'structure.plan', what: 'database', profile: PROFILE, database: 'shop', settings: { charset: 'utf8mb4', collation: 'utf8mb4_bin' } }))
    expect(db).toMatchObject({ what: 'database', table: null, statements: ['ALTER DATABASE `shop` CHARACTER SET = utf8mb4 COLLATE = utf8mb4_bin'] })
    expect(await rig.ask({ v: 1, type: 'structure.plan', what: 'database', profile: PG, database: 'app', settings: { charset: 'utf8mb4', collation: 'utf8mb4_bin' } })).toMatchObject({ ok: false, problem: 'bad-input' })
  })
})

describe('applying a plan', () => {
  it('runs on a MySQL connection of its own, strict and not waiting long for a lock', async () => {
    const rig = serverRig({ script: mysql() })
    const { plan, jobId } = await started(rig)
    expect(said(rig)).toEqual([PREPARED, 'LOCK TABLES `shop`.`orders` WRITE', 'UNLOCK TABLES', ...plan.statements, 'close'])
    expect(endOf(rig, jobId)).toEqual({ v: 1, type: 'job.end', jobId, state: 'done', what: 'change', table: 'orders', total: 1, done: 1 })
    // Once
    expect(await rig.ask({ v: 1, type: 'structure.act', view: VIEW, planId: plan.id })).toMatchObject({ ok: false, problem: 'no-plan' })
  })

  it('runs PostgreSQL’s in one transaction under the path they were planned under', async () => {
    const rig = serverRig({ script: postgres() })
    const { plan, jobId } = await started(rig, { table: { comment: 'x' }, ...ADD }, PG)
    const calls = said(rig, rig.pgDriver)
    expect(calls.slice(calls.lastIndexOf('begin'))).toEqual(['begin', `SET LOCAL lock_timeout TO '10s'`, 'SET LOCAL standard_conforming_strings TO on', 'SET LOCAL search_path TO "shop", "public"', 'LOCK TABLE "shop"."orders" IN ACCESS EXCLUSIVE MODE', ...plan.statements, 'commit', 'close'])
    expect(plan.statements).toHaveLength(2)
    expect(endOf(rig, jobId)).toMatchObject({ state: 'done', total: 2, done: 2 })
    expect(rig.posted.filter((m) => m.type === 'structure.progress')).toEqual([{ v: 1, type: 'structure.progress', jobId, done: 1, total: 2 }, { v: 1, type: 'structure.progress', jobId, done: 2, total: 2 }])
  })

  it('puts PostgreSQL back as it was after a failure, and says how far MySQL got', async () => {
    const pg = serverRig({ script: postgres({ run: (sql) => (sql.startsWith('COMMENT') ? Promise.reject(new Error('no comment')) : {}) }) })
    const a = await started(pg, { table: { comment: 'x' }, ...ADD }, PG)
    expect(said(pg, pg.pgDriver).slice(-2)).toEqual(['rollback', 'close'])
    expect(endOf(pg, a.jobId)).toMatchObject({ state: 'failed', total: 2, done: 0, table: 'orders', failed: { number: 2, text: `COMMENT ON TABLE "shop"."orders" IS 'x'`, message: 'no comment' } })
    const my = serverRig({ script: mysql({ run: (sql) => (/ADD CONSTRAINT/.test(sql) ? Promise.reject(new Error('cannot add')) : {}) }) })
    const b = await started(my, { ...AGAIN, table: { name: 'orders2' } })
    // The first statement renamed it
    expect(endOf(my, b.jobId)).toMatchObject({ state: 'failed', total: 2, done: 1, table: 'orders2', failed: { number: 2, message: 'cannot add' } })
    expect(endOf(my, b.jobId)).not.toHaveProperty('unsure')
    // What is still to be made, for a tab that opens after too
    const left = { foreign: [{ add: { name: 'fk_c', columns: ['customer_id'], database: null, table: 'customers', references: ['id'], onDelete: 'CASCADE', onUpdate: 'NO ACTION' } }] }
    expect(endOf(my, b.jobId)!.left).toEqual(left)
    expect((await status(my, 'orders2')).last.left).toEqual(left)
    expect(endOf(pg, a.jobId)).not.toHaveProperty('left')
  })

  it('says the table’s name as it is after the statements that were applied', async () => {
    const own = ORDERS().replace('REFERENCES `customers` (`id`)', 'REFERENCES `orders` (`id`)')
    const rig = serverRig({ script: mysql({ create: () => own, run: (sql) => (/RENAME TO/.test(sql) ? Promise.reject(new Error('no')) : {}) }) })
    const { plan, jobId } = await started(rig, { table: { name: 'orders2' }, indexes: [{ was: 'fk_c', drop: true }], foreign: [{ was: 'fk_c', drop: true }] })
    expect(plan.statements).toHaveLength(2)
    expect(endOf(rig, jobId)).toMatchObject({ state: 'failed', done: 1, table: 'orders', left: { table: { name: 'orders2' }, indexes: [{ was: 'fk_c', drop: true }] } })
  })

  it('checks the table once more, and runs nothing when it changed after the card', async () => {
    let extra = ''
    const rig = serverRig({ script: mysql({ create: () => ORDERS(extra) }) })
    const plan = await planned(rig)
    extra = '  `b` int DEFAULT NULL,\n'
    const { jobId } = await rig.ask({ v: 1, type: 'structure.act', view: VIEW, planId: plan.id })
    await settled(rig)
    expect(endOf(rig, jobId)).toMatchObject({ state: 'failed', problem: 'changed', done: 0 })
    expect(said(rig)).toEqual([PREPARED, 'LOCK TABLES `shop`.`orders` WRITE', 'close'])
  })

  it('checks it once it has the lock, for another change may finish while this one waits', async () => {
    let extra = ''
    const my = serverRig({ script: mysql({ create: () => ORDERS(extra), run: (sql) => (sql.startsWith('LOCK') && (extra = '  `b` int DEFAULT NULL,\n'), {}) }) })
    const a = await started(my)
    expect(endOf(my, a.jobId)).toMatchObject({ state: 'failed', problem: 'changed' })
    expect(said(my).some((s) => s.startsWith('ALTER'))).toBe(false)
    let oid = '16582'
    const pg = serverRig({ script: postgres({ oid: () => oid, run: (sql) => (sql.startsWith('LOCK') && (oid = '99999'), {}) }) })
    const { revision } = await read(pg, PG)
    const drop = await whole(pg, await pg.ask({ ...at(PG), type: 'structure.plan', what: 'drop', revision }))
    const b = await pg.ask({ v: 1, type: 'structure.act', view: VIEW, planId: drop.id })
    await settled(pg)
    expect(endOf(pg, b.jobId)).toMatchObject({ state: 'failed', problem: 'changed', done: 0 })
    const calls = said(pg, pg.pgDriver)
    expect(calls.slice(calls.lastIndexOf('begin')).filter((s) => !s.startsWith('SET'))).toEqual(['begin', 'LOCK TABLE "shop"."orders" IN ACCESS EXCLUSIVE MODE', 'rollback', 'close'])
  })

  it('goes on without MySQL’s lock where the user may not take one, and not when the wait for it ran out', async () => {
    const answer = (message: string) => serverRig({ script: mysql({ run: (sql) => (sql.startsWith('LOCK') ? Promise.reject(new Error(message)) : {}) }) })
    const denied = answer("Access denied for user 'dev'@'%' to database 'shop'")
    const a = await started(denied)
    expect(endOf(denied, a.jobId)).toMatchObject({ state: 'done' })
    const busy = answer('Lock wait timeout exceeded; try restarting transaction')
    const b = await started(busy)
    expect(endOf(busy, b.jobId)).toMatchObject({ state: 'failed', done: 0, failed: { number: 0, message: 'Lock wait timeout exceeded; try restarting transaction' } })
    expect(said(busy).some((s) => s.startsWith('ALTER'))).toBe(false)
  })

  it('a stop while it waits for the lock or looks at the table is a stop', async () => {
    for (const [word, profile] of [['LOCK', PROFILE], ['LOCK', PG]] as const) {
      const run = (sql: string) => (sql.startsWith(word) ? 'hang' : {})
      const rig = serverRig({ script: profile === PG ? postgres({ run }) : mysql({ run }) })
      const { jobId } = await started(rig, ADD, profile)
      await rig.ask({ v: 1, type: 'cancel', jobId })
      await settled(rig)
      expect(endOf(rig, jobId)).toEqual({ v: 1, type: 'job.end', jobId, state: 'cancelled', what: 'change', table: 'orders', total: 1, done: 0 })
    }
  })

  it('says on the card where MySQL gives a timestamp its own default, and sets its session not to where it can', async () => {
    const stamp = { columns: [{ add: { name: 'ts', type: 'timestamp', notNull: true } }] }
    const free = serverRig({ script: mysql({ stamps: 'OFF' }) })
    const a = await started(free, stamp)
    expect(a.plan.warnings).toEqual([{ code: 'mysql-commits' }])
    expect(said(free)).toContain('SET SESSION explicit_defaults_for_timestamp = 1')
    const held = serverRig({ script: mysql({ stamps: 'OFF', run: (sql) => (/explicit_defaults/.test(sql) ? Promise.reject(new Error('Access denied')) : {}) }) })
    const b = await started(held, stamp)
    expect(b.plan.warnings).toEqual([{ code: 'timestamp', column: 'ts' }, { code: 'mysql-commits' }])
    expect(endOf(held, b.jobId)).toMatchObject({ state: 'done' })
  })

  it('a stop cancels the statement on the server and says how it really ended', async () => {
    const rig = serverRig({ script: mysql({ run: (sql) => (sql.startsWith('ALTER') ? 'hang' : {}) }) })
    const { jobId } = await started(rig)
    expect((await status(rig)).running).toEqual({ jobId, what: 'change', total: 1, done: 0 })
    expect(await rig.ask({ v: 1, type: 'cancel', jobId })).toMatchObject({ ok: true, cancelled: true })
    await settled(rig)
    expect(endOf(rig, jobId)).toMatchObject({ state: 'cancelled', total: 1, done: 0 })
    expect(said(rig)).toContain('cancel')
    // Done before the stop reached it
    const late = serverRig({ script: mysql({ run: (sql) => (sql.startsWith('ALTER') ? 'hang-ok' : {}) }) })
    const b = await started(late)
    await late.ask({ v: 1, type: 'cancel', jobId: b.jobId })
    await settled(late)
    expect(endOf(late, b.jobId)).toMatchObject({ state: 'done', done: 1 })
    // PostgreSQL can still take it back
    const pg = serverRig({ script: postgres({ run: (sql) => (sql.startsWith('ALTER') ? 'hang-ok' : {}) }) })
    const c = await started(pg, ADD, PG)
    await pg.ask({ v: 1, type: 'cancel', jobId: c.jobId })
    await settled(pg)
    expect(endOf(pg, c.jobId)).toMatchObject({ state: 'cancelled', done: 0 })
    expect(said(pg, pg.pgDriver)).not.toContain('commit')
  })

  it('goes on when its view is gone, stops at its time limit, and shows itself to a view that opens', async () => {
    const rig = serverRig({ script: mysql({ run: (sql) => (sql.startsWith('ALTER') ? 'hang' : {}) }) })
    const { jobId } = await started(rig)
    await rig.advance(200_000)
    expect(endOf(rig, jobId)).toBe(undefined)
    expect((await status(rig)).running).toMatchObject({ jobId })
    // No view holds it: the one that opens after asks of it too
    expect((await rig.ask({ v: 1, type: 'renew', view: 'viewOTHER1', jobIds: [jobId], hidden: false })).alive).toEqual([jobId])
    // One at a time for a table
    const other = await planned(rig)
    expect(await rig.ask({ v: 1, type: 'structure.act', view: VIEW, planId: other.id })).toMatchObject({ ok: false, problem: 'structure-busy' })
    await rig.advance(STRUCTURE_MAX_MS - 190_000)
    expect(endOf(rig, jobId)).toMatchObject({ state: 'time', done: 0 })
    expect(await status(rig)).toMatchObject({ running: null, last: { jobId, state: 'time' } })
    expect(await status(rig, 'other')).toMatchObject({ running: null, last: null })
  })

  it('does not say a change failed when the connection went while it ran', async () => {
    const rig: Rig = serverRig({
      script: mysql({
        run: (sql) => {
          if (!sql.startsWith('ALTER')) return {}
          rig.driver.opened.at(-1)!.dead = true
          return Promise.reject(new Error('Connection lost: The server closed the connection.'))
        }
      })
    })
    const { jobId } = await started(rig)
    expect(endOf(rig, jobId)).toMatchObject({ state: 'failed', done: 0, unsure: true })
  })

  it('keeps a plan two minutes', async () => {
    const rig = serverRig({ script: mysql() })
    const plan = await planned(rig)
    await rig.advance(STRUCTURE_PLAN_MS + 1000)
    expect(await rig.ask({ v: 1, type: 'structure.act', view: VIEW, planId: plan.id })).toMatchObject({ ok: false, problem: 'no-plan' })
  })

  it('makes a table, drops one, and stops with the plugin', async () => {
    const rig = serverRig({ script: mysql() })
    const made = await whole(rig, await rig.ask({ v: 1, type: 'structure.plan', what: 'create', profile: PROFILE, database: 'shop', changes: { create: true, table: { name: 'reviews' }, ...ADD } }))
    const a = await rig.ask({ v: 1, type: 'structure.act', view: VIEW, planId: made.id })
    await settled(rig)
    expect(endOf(rig, a.jobId)).toMatchObject({ state: 'done', what: 'create', table: 'reviews' })
    const { revision } = await read(rig)
    const gone = await whole(rig, await rig.ask({ ...at(), type: 'structure.plan', what: 'drop', revision }))
    const b = await rig.ask({ v: 1, type: 'structure.act', view: VIEW, planId: gone.id })
    await settled(rig)
    expect(endOf(rig, b.jobId)).toMatchObject({ state: 'done', what: 'drop', table: null })
    const slow = serverRig({ script: mysql({ run: (sql) => (sql.startsWith('ALTER') ? 'hang' : {}) }) })
    await started(slow)
    slow.s.stop()
    await settled(slow)
    expect(said(slow)).toContain('cancel')
    expect(slow.posted.filter((m) => m.type === 'job.end')).toEqual([])
  })
})
