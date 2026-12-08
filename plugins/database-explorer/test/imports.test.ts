// Importing a .sql file (schema export and import design, "Import", calls 2 to 4): the file sent in pieces, a plan the
// person approves once, the statements run in order on a connection of the import's own (PostgreSQL in one transaction
// rolled back on a failure, MySQL stopping where a statement fails), a job its view does not hold, and a result kept per
// profile and in a record a plugin started again reads back.
import { describe, it, expect, vi } from 'vitest'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { serverRig, VIEW, PROFILE } from './serverRig'

const { IMPORT_MAX_CHARS, IMPORT_MAX_MS } = await import('../lib/imports.mjs')
const { splitSql } = await import('../lib/sqlSplit.mjs')

type Rig = ReturnType<typeof serverRig>
const PG = { ...PROFILE, kind: 'postgres', port: 5432, database: 'app' }
const FILE = 'SET NAMES utf8mb4;\nCREATE TABLE a (id INT);\nCREATE TABLE b (id INT);\nCREATE TABLE c (id INT);'

async function planned(rig: Rig, text: string, profile: Record<string, unknown> = PROFILE, target: Record<string, string> = { database: 'shop' }) {
  const up = await rig.ask({ v: 1, type: 'import.upload', offset: 0, text })
  expect(up.ok, JSON.stringify(up)).toBe(true)
  const p = await rig.ask({ v: 1, type: 'import.plan', uploadId: up.uploadId, profile, fileName: 'a.sql', target })
  expect(p.ok, JSON.stringify(p)).toBe(true)
  return p.plan
}
async function started(rig: Rig, text: string, profile: Record<string, unknown> = PROFILE, target: Record<string, string> = { database: 'shop' }) {
  const plan = await planned(rig, text, profile, target)
  const act = await rig.ask({ v: 1, type: 'import.act', view: VIEW, planId: plan.id })
  expect(act.ok, JSON.stringify(act)).toBe(true)
  await rig.settle()
  return { plan, jobId: act.jobId as string }
}
const runs = (rig: Rig, which = rig.driver) => rig.calls(which).filter((c) => c.what === 'run').map((c) => c.sql)
const endOf = (rig: Rig, jobId: string) => rig.posted.find((m) => m.type === 'job.end' && m.jobId === jobId)
/** A script whose CREATE statements wait until the test lets each go. */
function gate() {
  const waiting: Array<() => void> = []
  return {
    script: (sql: string) => (sql.startsWith('CREATE') ? (new Promise((resolve) => waiting.push(() => resolve({}))) as never) : {}),
    release: () => waiting.shift()?.(),
    get waiting() {
      return waiting.length
    }
  }
}
async function readAll(rig: Rig, type: string, key: Record<string, unknown>) {
  let text = ''
  for (let offset = 0; ; ) {
    const a = await rig.ask({ v: 1, type, ...key, offset })
    expect(a.ok, JSON.stringify(a)).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(a))).toBeLessThan(60_000)
    text += a.text
    offset += a.text.length
    if (a.text.length === 0 || offset >= a.total) return text
  }
}

describe('importing a file', () => {
  it('runs an approved MySQL file in order on its own connection into the database chosen, and keeps the result', async () => {
    const rig = serverRig()
    const { plan, jobId } = await started(rig, FILE, PROFILE, { database: 'other' })
    expect(plan).toMatchObject({ total: 4, runnable: true, target: { database: 'other' }, profileName: 'Local', fileName: 'a.sql' })
    expect(runs(rig).slice(-5)).toEqual(['USE `other`', 'SET NAMES utf8mb4', 'CREATE TABLE a (id INT)', 'CREATE TABLE b (id INT)', 'CREATE TABLE c (id INT)'])
    expect(rig.calls().at(-1)).toEqual({ what: 'close' })
    expect(endOf(rig, jobId)).toEqual({ v: 1, type: 'job.end', jobId, state: 'done', total: 4, done: 4 })
    expect(rig.posted.filter((m) => m.type === 'import.progress').at(-1)).toEqual({ v: 1, type: 'import.progress', jobId, done: 4, total: 4 })
    expect((await rig.ask({ v: 1, type: 'import.status', profileId: PROFILE.id })).record).toMatchObject({ jobId, state: 'done', done: 4, total: 4, fileName: 'a.sql', kind: 'mysql' })
  })

  it('shows the statements that will run, in pieces that split back to them', async () => {
    const rig = serverRig()
    const plan = await planned(rig, FILE)
    const text = await readAll(rig, 'import.statements', { planId: plan.id })
    expect(splitSql('mysql', text).statements.map((s: { text: string }) => s.text)).toEqual(['SET NAMES utf8mb4', 'CREATE TABLE a (id INT)', 'CREATE TABLE b (id INT)', 'CREATE TABLE c (id INT)'])
  })

  it('reads the target for the tables the file drops', async () => {
    const rig = serverRig({ script: (sql) => (sql.includes('information_schema.TABLES') ? { columns: ['s', 'n', 'r'], rows: [['shop', 'orders', '12400']] } : sql.includes('lower_case_table_names') ? { columns: ['x'], rows: [['1']] } : {}) })
    const plan = await planned(rig, 'DROP TABLE IF EXISTS `Orders`;\nCREATE TABLE `orders` (id INT);')
    expect(plan.drops).toEqual([{ schema: 'shop', table: 'orders', what: 'table', rows: 12400, cascade: false }])
    expect(plan.dropTables).toBe(1)
    const read = rig.calls().find((c) => c.what === 'run' && String(c.sql).includes('information_schema.TABLES'))
    expect(read?.o).toMatchObject({ readOnly: true, values: ['shop'] })
  })

  it('stops a MySQL import at a failure and hands back the rest as a file', async () => {
    const rig = serverRig({ script: (sql) => (sql === 'CREATE TABLE b (id INT)' ? Promise.reject(new Error("Table 'b' already exists")) : {}) })
    const { jobId } = await started(rig, FILE)
    expect(runs(rig)).not.toContain('CREATE TABLE c (id INT)')
    expect(endOf(rig, jobId)).toMatchObject({ state: 'failed', total: 4, done: 2, failed: { number: 3, line: 3, text: 'CREATE TABLE b (id INT)', message: "Table 'b' already exists" } })
    const rest = await readAll(rig, 'import.rest', { profileId: PROFILE.id })
    expect(rest).toMatch(/^-- Statements not run of a\.sql, from statement 3 \(line 3\)/)
    expect(splitSql('mysql', rest).statements.map((s: { text: string }) => s.text)).toEqual(['CREATE TABLE b (id INT)', 'CREATE TABLE c (id INT)'])
    expect(await rig.ask({ v: 1, type: 'import.dismiss', profileId: PROFILE.id })).toEqual({ v: 1, ok: true })
    expect((await rig.ask({ v: 1, type: 'import.status', profileId: PROFILE.id })).record).toBeNull()
  })

  it('runs a PostgreSQL file in one transaction with search_path set first, and rolls it back on a failure', async () => {
    const ok = serverRig()
    const one = await started(ok, 'CREATE TABLE t (a int);', PG, { schema: 'public' })
    expect(ok.calls(ok.pgDriver).filter((c) => c.what !== 'ping').map((c) => c.what === 'run' ? c.sql : c.what)).toEqual(['begin', 'SET search_path TO "public"', 'CREATE TABLE t (a int)', 'commit', 'close'])
    expect(endOf(ok, one.jobId)).toMatchObject({ state: 'done', done: 1 })

    const rig = serverRig({ script: (sql) => (sql.startsWith('CREATE TABLE u') ? Promise.reject(new Error('relation "u" already exists')) : {}) })
    const two = await started(rig, 'CREATE TABLE t (a int);\nCREATE TABLE u (a int);\nCREATE TABLE v (a int);', PG, { schema: 'app' })
    const whats = rig.calls(rig.pgDriver).map((c) => (c.what === 'run' ? c.sql : c.what))
    expect(whats).toEqual(['begin', 'SET search_path TO "app"', 'CREATE TABLE t (a int)', 'CREATE TABLE u (a int)', 'rollback', 'close'])
    expect(endOf(rig, two.jobId)).toMatchObject({ state: 'failed', done: 1, failed: { number: 2, line: 2 } })
    expect(await rig.ask({ v: 1, type: 'import.rest', profileId: PG.id, offset: 0 })).toMatchObject({ ok: false, problem: 'no-rest' })
  })

  it('refuses production, a plan used twice or not runnable, an upload out of order or over 5 MiB, a second import on the profile', async () => {
    const rig = serverRig()
    const up = await rig.ask({ v: 1, type: 'import.upload', offset: 0, text: FILE })
    expect(await rig.ask({ v: 1, type: 'import.plan', uploadId: up.uploadId, profile: { ...PROFILE, production: true }, fileName: 'a.sql', target: { database: 'shop' } })).toMatchObject({ ok: false, problem: 'production' })
    expect(await rig.ask({ v: 1, type: 'import.plan', uploadId: up.uploadId, profile: PROFILE, fileName: 'a.sql', target: {} })).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(await rig.ask({ v: 1, type: 'import.upload', uploadId: up.uploadId, offset: 3, text: 'x' })).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(await rig.ask({ v: 1, type: 'import.upload', offset: 0, text: 'x'.repeat(IMPORT_MAX_CHARS + 1) })).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(IMPORT_MAX_CHARS).toBe(5 * 1024 * 1024)
    const refused = await planned(rig, 'INSERT INTO a VALUES (1);')
    expect(await rig.ask({ v: 1, type: 'import.act', view: VIEW, planId: refused.id })).toMatchObject({ ok: false, problem: 'bad-input' })

    const g = gate()
    const busy = serverRig({ script: g.script })
    const first = await started(busy, FILE)
    const plan = await planned(busy, FILE)
    // Refused while the first runs, the plan is kept for a try once it has ended
    expect(await busy.ask({ v: 1, type: 'import.act', view: VIEW, planId: plan.id })).toMatchObject({ ok: false, problem: 'import-busy' })
    for (let i = 0; i < 3; i++) {
      g.release()
      await busy.settle()
    }
    expect(endOf(busy, first.jobId)).toMatchObject({ state: 'done' })
    expect(await busy.ask({ v: 1, type: 'import.act', view: VIEW, planId: plan.id })).toMatchObject({ ok: true })
    expect(await busy.ask({ v: 1, type: 'import.act', view: VIEW, planId: plan.id })).toMatchObject({ ok: false, problem: 'no-plan' })
  })

  // Screen check: a statement that ends within the 500 ms spacing of progress posts was never posted, so a view showed
  // "0 of 3" while the import waited on its second statement
  it('posts the latest progress late rather than dropping it', async () => {
    const g = gate()
    const rig = serverRig({ script: g.script })
    const { jobId } = await started(rig, FILE)
    await rig.advance(1000)
    expect(rig.posted.filter((m) => m.type === 'import.progress' && m.jobId === jobId).at(-1)).toEqual({ v: 1, type: 'import.progress', jobId, done: 1, total: 4 })
  })

  it('goes on when its view stops renewing it, and a new view sees its progress', async () => {
    const g = gate()
    const rig = serverRig({ script: g.script })
    const { jobId } = await started(rig, FILE)
    await rig.advance(200_000)
    expect(endOf(rig, jobId)).toBeUndefined()
    expect((await rig.ask({ v: 1, type: 'import.status', profileId: PROFILE.id })).record).toMatchObject({ state: 'running', done: 1, running: 2 })
    for (let i = 0; i < 3; i++) {
      g.release()
      await rig.settle()
    }
    expect(endOf(rig, jobId)).toMatchObject({ state: 'done', done: 4 })
  })

  it('cancels: PostgreSQL cancels the statement and rolls back, MySQL stops after the running statement', async () => {
    const pg = serverRig({ script: (sql) => (sql.startsWith('CREATE') ? 'hang' : {}) })
    const a = await started(pg, 'CREATE TABLE t (a int);', PG, { schema: 'public' })
    expect(await pg.ask({ v: 1, type: 'cancel', jobId: a.jobId })).toEqual({ v: 1, ok: true, cancelled: true })
    await pg.settle()
    expect(pg.calls(pg.pgDriver).map((c) => c.what)).toEqual(expect.arrayContaining(['cancel', 'rollback']))
    expect(pg.calls(pg.pgDriver).map((c) => c.what)).not.toContain('commit')
    expect(endOf(pg, a.jobId)).toMatchObject({ state: 'cancelled', done: 0 })

    const g = gate()
    const my = serverRig({ script: g.script })
    const b = await started(my, FILE)
    expect(await my.ask({ v: 1, type: 'cancel', jobId: b.jobId })).toEqual({ v: 1, ok: true, cancelled: true })
    await my.settle()
    expect(my.calls().map((c) => c.what)).not.toContain('cancel')
    g.release()
    await my.settle()
    expect(runs(my)).not.toContain('CREATE TABLE b (id INT)')
    expect(endOf(my, b.jobId)).toMatchObject({ state: 'cancelled', done: 2 })
    const rest = await readAll(my, 'import.rest', { profileId: PROFILE.id })
    expect(splitSql('mysql', rest).statements.map((s: { text: string }) => s.text)).toEqual(['CREATE TABLE b (id INT)', 'CREATE TABLE c (id INT)'])
  })

  it('stops at 30 minutes', async () => {
    const g = gate()
    const rig = serverRig({ script: g.script })
    const { jobId } = await started(rig, Array.from({ length: 10 }, (_, i) => `CREATE TABLE t${i} (id INT);`).join('\n'))
    for (let i = 0; i < 7 && endOf(rig, jobId) === undefined; i++) {
      await rig.advance(290_000)
      g.release()
      await rig.settle()
    }
    expect(IMPORT_MAX_MS).toBe(1_800_000)
    expect(endOf(rig, jobId)).toMatchObject({ state: 'time', done: 7 })
  })

  it('cuts a failed statement and its message to 2,000 characters, so its end fits one post', async () => {
    const long = `CREATE TABLE x (c VARCHAR(10) DEFAULT '${'y'.repeat(900_000)}')`
    const rig = serverRig({ script: (sql) => (sql.startsWith('CREATE TABLE x') ? Promise.reject(new Error('z'.repeat(5000))) : {}) })
    const { jobId } = await started(rig, `${long};`)
    const end = endOf(rig, jobId)
    expect(end?.failed.text).toHaveLength(2000)
    expect(end?.failed.message).toHaveLength(2000)
    expect(Buffer.byteLength(JSON.stringify(end))).toBeLessThan(60_000)
  })

  it('leaves a record that a restarted plugin reads as stopped, with the statement that was running', async () => {
    const g = gate()
    const rig = serverRig({ script: g.script })
    await started(rig, FILE)
    g.release()
    await rig.settle()
    const state = path.join(rig.importsDir, `${PROFILE.id}.state.json`)
    await vi.waitFor(async () => expect(JSON.parse(await fsp.readFile(state, 'utf8'))).toEqual({ state: 'running', done: 2, running: 3 }))
    rig.s.stop()
    const again = serverRig({ importsDir: rig.importsDir })
    const record = (await again.ask({ v: 1, type: 'import.status', profileId: PROFILE.id })).record
    expect(record).toMatchObject({ state: 'stopped', done: 2, running: 3, total: 4, fileName: 'a.sql' })
    const rest = await readAll(again, 'import.rest', { profileId: PROFILE.id })
    expect(splitSql('mysql', rest).statements.map((s: { text: string }) => s.text)).toEqual(['CREATE TABLE b (id INT)', 'CREATE TABLE c (id INT)'])
  })
})

// Final review
describe('importing, against the review’s cases', () => {
  it('reads a MySQL file as its server does: a comment for a later version hides nothing', async () => {
    const plan = await planned(serverRig(), '/*!99999 CREATE TABLE z */ DELETE FROM orders;')
    expect(plan.runnable).toBe(false)
    expect(plan.refused).toEqual([{ line: 1, head: 'DELETE FROM orders', why: 'data' }])
  })

  it('records a PostgreSQL import the plugin stops as rolled back, not as stopped part way', async () => {
    const rig = serverRig({ script: (sql) => (sql.startsWith('CREATE') ? 'hang' : {}) })
    await started(rig, 'CREATE TABLE t (a int);\nCREATE TABLE u (a int);', PG, { schema: 'public' })
    rig.s.stop()
    await rig.settle()
    const state = path.join(rig.importsDir, `${PG.id}.state.json`)
    await vi.waitFor(async () => expect(JSON.parse(await fsp.readFile(state, 'utf8'))).toMatchObject({ state: 'cancelled', done: 0 }))
    const again = serverRig({ importsDir: rig.importsDir })
    expect((await again.ask({ v: 1, type: 'import.status', profileId: PG.id })).record).toMatchObject({ state: 'cancelled', done: 0 })
  })

  it('shows an import being dismissed as it ended until it is gone, never as its record half written', async () => {
    let holding = true
    const releases: Array<() => void> = []
    const slow = {
      ...fsp,
      open: (async (file: string, ...rest: unknown[]) => {
        if (holding && String(file).endsWith('.state.json')) await new Promise<void>((resolve) => releases.push(resolve))
        return (fsp.open as (...a: unknown[]) => unknown)(file, ...rest)
      }) as typeof fsp.open
    }
    const rig = serverRig({ fs: slow, script: (sql) => (sql === 'CREATE TABLE b (id INT)' ? Promise.reject(new Error('exists')) : {}) })
    const { jobId } = await started(rig, FILE)
    expect(endOf(rig, jobId)).toMatchObject({ state: 'failed' })
    const dismissed = rig.ask({ v: 1, type: 'import.dismiss', profileId: PROFILE.id })
    await rig.settle()
    expect((await rig.ask({ v: 1, type: 'import.status', profileId: PROFILE.id })).record).toMatchObject({ jobId, state: 'failed', done: 2 })
    holding = false
    await vi.waitFor(() => {
      releases.splice(0).forEach((r) => r())
      return expect(Promise.race([dismissed, Promise.resolve('waiting')])).resolves.toEqual({ v: 1, ok: true })
    })
    expect((await rig.ask({ v: 1, type: 'import.status', profileId: PROFILE.id })).record).toBeNull()
  })

  it('keeps three uploads and five plans at most, a new plan of a file replacing its last', async () => {
    const rig = serverRig()
    const ups: string[] = []
    for (let i = 0; i < 4; i++) ups.push((await rig.ask({ v: 1, type: 'import.upload', offset: 0, text: FILE })).uploadId)
    const planOf = (uploadId: string, database = 'shop') => rig.ask({ v: 1, type: 'import.plan', uploadId, profile: PROFILE, fileName: 'a.sql', target: { database } })
    expect(await planOf(ups[0])).toMatchObject({ ok: false, problem: 'no-upload' })
    const first = await planOf(ups[3])
    const second = await planOf(ups[3], 'other')
    expect(await rig.ask({ v: 1, type: 'import.act', view: VIEW, planId: first.plan.id })).toMatchObject({ ok: false, problem: 'no-plan' })
    expect(second.ok).toBe(true)
    const ids: string[] = []
    for (let i = 0; i < 6; i++) ids.push((await planned(rig, FILE)).id)
    expect(await rig.ask({ v: 1, type: 'import.act', view: VIEW, planId: ids[0] })).toMatchObject({ ok: false, problem: 'no-plan' })
    expect(await rig.ask({ v: 1, type: 'import.act', view: VIEW, planId: ids[5] })).toMatchObject({ ok: true })
  })
})
