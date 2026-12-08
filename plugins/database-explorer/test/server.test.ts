// Database Explorer's message server (PE-05): what the panel sends through `window.astera.host.send` and what the Host
// code answers. It never throws: a message it cannot read is an answer saying so.
import { describe, it, expect } from 'vitest'
import { fakeDriver, type Script } from './fakeDrivers'

const { createServer } = await import('../lib/server.mjs')

const deps = () => ({ version: '0.1.0', hostname: 'pc', platform: 'win32', post: async () => {}, now: () => 0 })

/** A server with fake secrets and a log that keeps every line. */
function withSecrets() {
  const kept = new Map<string, string>()
  const lines: string[] = []
  const secrets = {
    get: async (n: string) => kept.get(n),
    set: async (n: string, v: string) => void kept.set(n, v),
    delete: async (n: string) => void kept.delete(n)
  }
  const log = { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: (m: string) => void lines.push(m) }
  const s = createServer({ ...deps(), secrets, log })
  const ask = (m: unknown) => s.handle(m, { panel: 'explorer' }) as Promise<Record<string, unknown>>
  return { kept, lines, ask }
}

const VIEW = 'view0123456789ab'
const PROFILE = { id: 'abcd1234', name: 'Local', kind: 'mysql', host: '127.0.0.1', port: 3306, database: 'shop', user: 'reader', tls: 'off', production: false }

/** A server with fake drivers, fake time and the secret `hunter2` for PROFILE. */
function sqlRig(o: { script?: Script } = {}) {
  let clock = 0
  let ids = 0
  const ticks: Array<() => void> = []
  const posted: Array<Record<string, unknown>> = []
  const driver = fakeDriver('mysql', { script: o.script })
  const s = createServer({
    ...deps(),
    now: () => clock,
    post: async (m: Record<string, unknown>) => void posted.push(m),
    secrets: { get: async (n: string) => (n === 'pw.abcd1234' ? 'hunter2' : undefined), set: async () => {}, delete: async () => {} },
    drivers: { mysql: driver, postgres: fakeDriver('postgres', { script: o.script }), redis: fakeDriver('redis') },
    newId: () => `id-${++ids}`,
    setInterval: ((fn: () => void) => {
      ticks.push(fn)
      return ticks.length
    }) as unknown as typeof setInterval,
    clearInterval: (() => {}) as unknown as typeof clearInterval,
    setTimeout: ((fn: () => void, ms: number) => {
      const at = clock + ms
      const id = ticks.length + 1000
      ticks.push(() => {
        if (clock >= at) fn()
      })
      return id
    }) as unknown as typeof setTimeout,
    clearTimeout: (() => {}) as unknown as typeof clearTimeout
  })
  const ask = (m: unknown) => s.handle(m, { panel: 'explorer' }) as Promise<Record<string, any>>
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
  const advance = async (ms: number) => {
    for (let t = 0; t < ms; t += 1000) {
      clock += 1000
      for (const fn of [...ticks]) fn()
      await settle()
    }
  }
  return { s, ask, posted, settle, advance, driver }
}

describe('the message server', () => {
  it('answers hello with the version and the computer', async () => {
    const s = createServer(deps())
    expect(await s.handle({ v: 1, type: 'hello' }, { panel: 'explorer' })).toEqual({ v: 1, ok: true, version: '0.1.0', hostname: 'pc', platform: 'win32' })
  })

  it('refuses what is not a message, and never throws', async () => {
    const s = createServer(deps())
    for (const m of [null, 'x', { type: 'hello' }, { v: 2, type: 'hello' }, { v: 1 }, [1]])
      expect(await s.handle(m, { panel: 'explorer' }), JSON.stringify(m)).toMatchObject({ v: 1, ok: false, problem: 'bad-message' })
    expect(await s.handle({ v: 1, type: 'nope' }, { panel: 'explorer' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
    expect(await s.handle({ v: 1, type: 'toString' }, { panel: 'explorer' })).toMatchObject({ v: 1, ok: false, problem: 'unknown-type' })
  })

  it('keeps a password with the plugin’s secrets and never answers it', async () => {
    const { kept, lines, ask } = withSecrets()
    const answers = [
      await ask({ v: 1, type: 'secret.set', profileId: 'abcd1234', password: 'hunter2' }),
      await ask({ v: 1, type: 'secret.has', profileId: 'abcd1234' }),
      await ask({ v: 1, type: 'secret.set', profileId: 'abcd1234', password: '' }),
      await ask({ v: 1, type: 'secret.set', profileId: 'abcd1234', password: 'x'.repeat(1025) })
    ]
    expect(kept.get('pw.abcd1234')).toBe('hunter2')
    expect(answers[0]).toEqual({ v: 1, ok: true })
    expect(answers[1]).toEqual({ v: 1, ok: true, has: true })
    expect(answers[2]).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(answers[3]).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(JSON.stringify(answers)).not.toContain('hunter2')
    expect(lines.join('\n')).not.toContain('hunter2')
    expect(await ask({ v: 1, type: 'secret.delete', profileId: 'abcd1234' })).toEqual({ v: 1, ok: true })
    expect(kept.has('pw.abcd1234')).toBe(false)
    expect(await ask({ v: 1, type: 'secret.has', profileId: 'abcd1234' })).toEqual({ v: 1, ok: true, has: false })
  })

  // Plugin panel theme design: a copy reads binary as hex and learns of a value kept cut
  it('the server passes hex and clipped', async () => {
    const { ask, posted, settle } = sqlRig({ script: (sql) => (sql === 'SELECT b FROM blobs' ? { columns: ['b'], rows: [[Buffer.from([0xde, 0xad])]] } : {}) })
    await ask({ v: 1, type: 'connect', profile: PROFILE })
    const q = await ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT b FROM blobs', timeoutS: 30 })
    await settle()
    const end = posted.find((m) => m.type === 'job.end' && m.jobId === q.jobId) as Record<string, any>
    // Bytes this short come with the page; their whole hex is also there to read as a cell
    expect(await ask({ v: 1, type: 'rows', resultId: end.resultId, offset: 0 })).toEqual({ v: 1, ok: true, rows: [[{ text: null, binary: 2, hex: 'dead' }]], next: null })
    expect(await ask({ v: 1, type: 'cell', resultId: end.resultId, row: 0, col: 0, offset: 0 })).toEqual({ v: 1, ok: true, text: 'dead', total: 4, hex: true })
  })

  it('runs a statement as a job and posts its end with its first result', async () => {
    const { ask, posted, settle } = sqlRig({ script: (sql) => (sql === 'SELECT * FROM items' ? { columns: ['id'], rows: [[1], [2]] } : {}) })
    expect(await ask({ v: 1, type: 'connect', profile: PROFILE })).toEqual({ v: 1, ok: true, server: 'MySQL 8.4.3', tls: 'off' })
    const q = await ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT * FROM items', timeoutS: 30 })
    expect(q).toMatchObject({ v: 1, ok: true })
    await settle()
    const end = posted.find((m) => m.type === 'job.end' && m.jobId === q.jobId) as Record<string, any>
    expect(end).toMatchObject({ columns: ['id'], rowCount: 2, cut: false, truncatedBytes: false })
    expect(await ask({ v: 1, type: 'rows', resultId: end.resultId, offset: 0 })).toEqual({ v: 1, ok: true, rows: [[{ text: '1' }], [{ text: '2' }]], next: null })
    expect(await ask({ v: 1, type: 'rows', resultId: 'gone', offset: 0 })).toMatchObject({ ok: false, problem: 'no-result' })
  })

  // Final review I4: Connect said "connected" on a connection the server had dropped
  it('connects by asking the server, with one fresh try when the kept connection is gone', async () => {
    const { ask, driver } = sqlRig()
    const connect = () => ask({ v: 1, type: 'connect', profile: PROFILE })
    expect(await connect()).toEqual({ v: 1, ok: true, server: 'MySQL 8.4.3', tls: 'off' })
    expect(driver.opened[0].calls.map((c) => c.what)).toEqual(['ping'])
    driver.opened[0].dead = true
    expect(await connect()).toMatchObject({ ok: true })
    expect([driver.opened.length, driver.opened[0].closed]).toEqual([2, true])
    // Dropped without its driver knowing: the ping fails, and a fresh connection answers
    driver.opened[1].silent = true
    expect(await connect()).toMatchObject({ ok: true })
    expect([driver.opened.length, driver.opened[1].closed]).toEqual([3, true])
  })

  // Final review I4 and M1: a failed statement's connection may be dead, and a cancel sent on one may still land on
  // the next statement it runs: both closed, never reused
  it('closes the connection of a statement that failed or was cancelled', async () => {
    const failing = sqlRig({ script: (sql) => (sql === 'SELECT bad' ? Promise.reject(new Error("Can't add new command when connection is in closed state")) : { columns: ['a'], rows: [['1']] }) })
    await failing.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT bad' })
    await failing.settle()
    await failing.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT 1' })
    await failing.settle()
    expect([failing.driver.opened.length, failing.driver.opened[0].closed]).toEqual([2, true])
    const cancelled = sqlRig({ script: (sql) => (sql === 'SELECT SLEEP(30)' ? 'hang-ok' : {}) })
    const q = await cancelled.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT SLEEP(30)', timeoutS: 60 })
    await cancelled.settle()
    await cancelled.ask({ v: 1, type: 'cancel', jobId: q.jobId })
    await cancelled.settle()
    expect(cancelled.driver.opened[0].closed).toBe(true)
  })

  // Final review M6: a Cancel sent while the statement waited for a connection stopped nothing
  it('runs nothing of a statement cancelled before it held a connection', async () => {
    const rig = sqlRig({ script: (sql) => (sql.startsWith('SELECT SLEEP') ? 'hang' : {}) })
    const held: string[] = []
    for (let i = 0; i < 4; i++) held.push((await rig.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT SLEEP(300)', timeoutS: 300 })).jobId)
    await rig.settle()
    const late = await rig.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT 42' })
    await rig.settle()
    expect(await rig.ask({ v: 1, type: 'cancel', jobId: late.jobId })).toMatchObject({ cancelled: true })
    await rig.ask({ v: 1, type: 'cancel', jobId: held[0] })
    await rig.settle()
    expect(rig.driver.opened.flatMap((c) => c.calls).some((c) => c.what === 'run' && c.sql === 'SELECT 42')).toBe(false)
  })

  // The real run: CREATE TABLE ran from read mode, on a production profile too; MySQL commits before a schema change,
  // a grant or a lock, so its read-only transaction does not hold them
  it('runs in MySQL read mode only a statement that reads, a commented one too', async () => {
    const { ask, driver } = sqlRig()
    const q = (sql: string, profile: Record<string, unknown> = PROFILE) => ask({ v: 1, type: 'query', view: VIEW, profile, sql, timeoutS: 30 })
    for (const sql of ['CREATE TABLE t (a int)', '/* tidy */ DROP TABLE items', "GRANT ALL ON *.* TO 'x'", '/*!50000 DROP TABLE items */', 'CALL p()', 'SET SESSION sql_select_limit = DEFAULT', 'USE other', 'LOCK TABLES items WRITE', 'TRUNCATE items'])
      expect(await q(sql), sql).toMatchObject({ ok: false, problem: 'read-mode' })
    expect(await q('DROP TABLE items', { ...PROFILE, production: true })).toMatchObject({ ok: false, problem: 'read-mode' })
    expect(driver.opened).toEqual([])
    for (const sql of ['SELECT 1', '-- note\nSELECT 1', 'WITH x AS (SELECT 1) SELECT * FROM x', 'SHOW TABLES', 'DESCRIBE items', 'desc items', 'EXPLAIN SELECT 1', 'TABLE items', 'VALUES ROW(1)', '(SELECT 1)'])
      expect((await q(sql)).ok, sql).toBe(true)
    // PostgreSQL's read-only transaction holds a schema change: refused by the server, not here
    expect((await q('CREATE TABLE t (a int)', { ...PROFILE, kind: 'postgres', port: 5432 })).ok).toBe(true)
  })

  it('reads the schema within the call, and refuses a Redis profile for it', async () => {
    const { ask, driver } = sqlRig({ script: () => ({ columns: ['TABLE_NAME', 'TABLE_TYPE'], rows: [['items', 'BASE TABLE']] }) })
    const r = await ask({ v: 1, type: 'schema', view: VIEW, profile: PROFILE, level: 'tables', database: 'shop' })
    expect(r).toEqual({ v: 1, ok: true, rows: [['items', 'BASE TABLE']], cut: false })
    expect(driver.opened[0].calls.find((c) => c.what === 'run')?.o).toMatchObject({ values: ['shop'] })
    expect(await ask({ v: 1, type: 'schema', view: VIEW, profile: { ...PROFILE, kind: 'redis', database: 0 }, level: 'tables', database: 'x' })).toMatchObject({ ok: false, problem: 'bad-input' })
  })

  // Final review I8: each schema level was kept as a result, pushing the statement's result out of the view's five, and
  // a list past 500 was cut without a word
  it('answers a schema list keeping no result, as much as one answer holds, saying when it was cut', async () => {
    const names = Array.from({ length: 3000 }, (_, i) => [`table_number_${i}`, 'BASE TABLE'])
    const { ask, settle, posted } = sqlRig({ script: (sql) => (sql.includes('information_schema') ? { columns: ['TABLE_NAME', 'TABLE_TYPE'], rows: names } : { columns: ['id'], rows: [['1']] }) })
    const q = await ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT id FROM items' })
    await settle()
    const end = posted.find((m) => m.type === 'job.end' && m.jobId === q.jobId) as Record<string, any>
    for (let i = 0; i < 6; i++) {
      const r = await ask({ v: 1, type: 'schema', view: VIEW, profile: PROFILE, level: 'tables', database: 'shop' })
      expect(r).toMatchObject({ ok: true, cut: true })
      expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThanOrEqual(48_000)
      expect(r.rows.length).toBeGreaterThan(500)
    }
    expect(await ask({ v: 1, type: 'rows', resultId: end.resultId, offset: 0 })).toMatchObject({ ok: true })
  })

  it('cancels a running statement', async () => {
    const { ask, posted, settle, driver } = sqlRig({ script: () => 'hang' })
    const q = await ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT SLEEP(30)', timeoutS: 60 })
    await settle()
    expect(await ask({ v: 1, type: 'cancel', jobId: q.jobId })).toEqual({ v: 1, ok: true, cancelled: true })
    await settle()
    expect(driver.opened[0].calls.some((c) => c.what === 'cancel')).toBe(true)
    expect(posted.find((m) => m.type === 'job.end' && m.jobId === q.jobId)).toMatchObject({ failure: 'cancelled' })
  })

  it('cancels a statement whose view stopped renewing, and ends one past its time limit as timed out', async () => {
    const lease = sqlRig({ script: () => 'hang' })
    const q = await lease.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT SLEEP(300)', timeoutS: 300 })
    await lease.settle()
    await lease.advance(31_000)
    expect(lease.driver.opened[0].calls.some((c) => c.what === 'cancel')).toBe(true)
    expect(lease.posted.find((m) => m.type === 'job.end' && m.jobId === q.jobId)).toMatchObject({ failure: 'cancelled', detail: 'lease' })
    const slow = sqlRig({ script: () => 'hang' })
    const t = await slow.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT SLEEP(10)', timeoutS: 2 })
    await slow.settle()
    for (let i = 0; i < 4; i++) {
      await slow.advance(1000)
      slow.ask({ v: 1, type: 'renew', view: VIEW, jobIds: [t.jobId], hidden: false })
    }
    await slow.settle()
    expect(slow.posted.find((m) => m.type === 'job.end' && m.jobId === t.jobId)).toMatchObject({ failure: 'timeout' })
  })

  // The real run: MySQL's SLEEP answers 1, no error, when it is killed, so a statement the plugin stopped at its time
  // limit came back as a result
  it('says a statement stopped at its time limit timed out, even when the database answered after the stop', async () => {
    const slow = sqlRig({ script: () => 'hang-ok' })
    const t = await slow.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT SLEEP(10)', timeoutS: 2 })
    await slow.settle()
    for (let i = 0; i < 4; i++) {
      await slow.advance(1000)
      slow.ask({ v: 1, type: 'renew', view: VIEW, jobIds: [t.jobId], hidden: false })
    }
    await slow.settle()
    expect(slow.posted.find((m) => m.type === 'job.end' && m.jobId === t.jobId)).toMatchObject({ failure: 'timeout' })
  })

  // The real run: MySQL's own limit stops SLEEP at the limit and SLEEP answers 1, before the plugin's own stop a second
  // later; it showed as a result of 1 row in 2004 ms. The driver times its own statement and says so (the final
  // review's M4: the server's clock counted BEGIN, SET and ROLLBACK round trips too)
  it('says a statement its driver stopped at its time limit timed out', async () => {
    const rig = sqlRig({ script: () => Promise.reject(new Error('the statement ran to its time limit and was stopped')) })
    const t = await rig.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT SLEEP(5)', timeoutS: 2 })
    await rig.settle()
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === t.jobId)).toMatchObject({ failure: 'timeout' })
  })

  it('explains a plan, and analyzes in read mode only', async () => {
    const { ask, settle, driver } = sqlRig({ script: () => ({ columns: ['EXPLAIN'], rows: [['-> Table scan']] }) })
    await ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT * FROM items', explain: 'analyze' })
    await settle()
    expect(driver.opened[0].calls.find((c) => c.what === 'run')).toMatchObject({ sql: 'EXPLAIN ANALYZE SELECT * FROM items', o: { readOnly: true } })
    expect(await ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT 1', explain: 'everything' })).toMatchObject({ ok: false, problem: 'bad-input' })
  })

  it('says a failed statement in the driver’s words, without the password', async () => {
    const { ask, posted, settle } = sqlRig({ script: () => Promise.reject(new Error("Table 'shop.nope' doesn't exist (hunter2)")) })
    const q = await ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT * FROM nope' })
    await settle()
    const end = posted.find((m) => m.type === 'job.end' && m.jobId === q.jobId) as Record<string, any>
    expect(end).toMatchObject({ failure: 'failed' })
    expect(end.detail).toMatch(/doesn't exist/)
    expect(end.detail).not.toContain('hunter2')
  })

  it('refuses a profile id that is not one', async () => {
    const { kept, ask } = withSecrets()
    for (const profileId of ['ABC', '../x', 'a'.repeat(33), 7, undefined])
      expect(await ask({ v: 1, type: 'secret.set', profileId, password: 'p' }), String(profileId)).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(kept.size).toBe(0)
  })
})
