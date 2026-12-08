// Writes (PE-05 stage 3): never on a production profile; each statement approved; run in a transaction left open for the
// person to commit or roll back, rolled back by itself after 2 minutes, when its view stops renewing it and when the
// plugin stops; a MySQL schema change said to commit at once, with no rollback offered.
import { describe, it, expect } from 'vitest'
import { serverRig, VIEW, PROFILE } from './serverRig'

const UPDATE = "UPDATE items SET name = 'x' WHERE id = 1"
const updated = (sql: string) => (sql === UPDATE ? { affectedRows: 1 } : {})

async function opened(rig: ReturnType<typeof serverRig>, profile: Record<string, unknown> = PROFILE, sql = UPDATE) {
  const plan = await rig.ask({ v: 1, type: 'write.plan', profile, sql, timeoutS: 30 })
  expect(plan.ok, JSON.stringify(plan)).toBe(true)
  const act = await rig.ask({ v: 1, type: 'write.act', view: VIEW, planId: plan.plan.id })
  expect(act.ok, JSON.stringify(act)).toBe(true)
  await rig.settle()
  return { plan: plan.plan, txId: act.jobId as string }
}

describe('writes', () => {
  it('refuses a write on a production profile', async () => {
    const rig = serverRig()
    expect(await rig.ask({ v: 1, type: 'write.plan', profile: { ...PROFILE, production: true }, sql: UPDATE })).toMatchObject({ ok: false, problem: 'production' })
    expect(await rig.ask({ v: 1, type: 'write.plan', profile: { ...PROFILE, kind: 'redis', database: 0 }, sql: UPDATE })).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(rig.driver.opened).toEqual([])
  })

  it('runs an approved write in a transaction left open for the person, until they commit', async () => {
    const rig = serverRig({ script: updated })
    const { plan, txId } = await opened(rig)
    expect(plan).toMatchObject({ profileName: 'Local', database: 'shop', statement: UPDATE, autoCommits: false })
    expect(rig.calls().map((c) => c.what)).toEqual(['begin', 'run'])
    expect(rig.calls()[1].o).toMatchObject({ readOnly: false })
    expect(rig.posted.find((m) => m.type === 'tx.open')).toEqual({ v: 1, type: 'tx.open', txId, affectedRows: 1 })
    expect(await rig.ask({ v: 1, type: 'tx.commit', txId })).toEqual({ v: 1, ok: true })
    await rig.settle()
    expect(rig.calls().map((c) => c.what)).toEqual(['begin', 'run', 'commit', 'close'])
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === txId)).toMatchObject({ committed: true })
  })

  // The real run: an UPDATE … RETURNING's rows showed with no column names under "0 rows"
  it('says what a write answered with its open transaction: the columns and how many rows', async () => {
    const rig = serverRig({ script: (sql) => (sql.includes('RETURNING') ? { columns: ['id', 'name'], rows: [['1', 'a'], ['2', 'b']] } : {}) })
    const { txId } = await opened(rig, { ...PROFILE, kind: 'postgres', port: 5432 }, "UPDATE items SET name = name WHERE id <= 2 RETURNING id, name")
    expect(rig.posted.find((m) => m.type === 'tx.open')).toMatchObject({ txId, resultId: expect.any(String), columns: ['id', 'name'], rowCount: 2, cut: false, truncatedBytes: false })
  })

  // The real run: a read during an open transaction ran inside it on the profile's one shared connection, and its ROLLBACK
  // took the person's change back while the panel still offered Commit
  it('runs a read during an open transaction on a connection of its own, leaving the transaction alone', async () => {
    const rig = serverRig({ script: updated })
    const { txId } = await opened(rig)
    expect((await rig.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: 'SELECT 1' })).ok).toBe(true)
    await rig.settle()
    expect(rig.driver.opened.length).toBe(2)
    expect(rig.driver.opened[0].calls.map((c) => c.what)).toEqual(['begin', 'run'])
    expect(rig.driver.opened[1].calls.map((c) => c.what)).toEqual(['run'])
    expect(await rig.ask({ v: 1, type: 'tx.commit', txId })).toEqual({ v: 1, ok: true })
    await rig.settle()
    // A write's connection is closed after it, so nothing it set in its session reaches a later statement
    expect(rig.driver.opened[0].calls.map((c) => c.what)).toEqual(['begin', 'run', 'commit', 'close'])
    expect(rig.driver.opened[1].closed).toBe(false)
  })

  it('rolls back when the person says so', async () => {
    const rig = serverRig({ script: updated })
    const { txId } = await opened(rig)
    expect(await rig.ask({ v: 1, type: 'tx.rollback', txId })).toEqual({ v: 1, ok: true })
    await rig.settle()
    expect(rig.calls().map((c) => c.what)).toEqual(['begin', 'run', 'rollback', 'close'])
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === txId)).toMatchObject({ rolledBack: true })
  })

  it('rolls an open transaction back after 2 minutes, and says a commit came too late', async () => {
    const rig = serverRig({ script: updated })
    const { txId } = await opened(rig)
    for (let t = 0; t < 130; t += 10) {
      await rig.advance(10_000)
      await rig.ask({ v: 1, type: 'renew', view: VIEW, jobIds: [txId], hidden: false })
    }
    expect(rig.calls().map((c) => c.what)).toEqual(['begin', 'run', 'rollback', 'close'])
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === txId)).toMatchObject({ rolledBack: true, detail: 'time' })
    expect(await rig.ask({ v: 1, type: 'tx.commit', txId })).toMatchObject({ ok: false, problem: 'no-transaction' })
  })

  it('rolls an open transaction back when its view stops renewing it, and when the plugin stops', async () => {
    const lease = serverRig({ script: updated })
    const a = await opened(lease)
    await lease.advance(31_000)
    expect(lease.calls().map((c) => c.what)).toEqual(['begin', 'run', 'rollback', 'close'])
    expect(lease.posted.find((m) => m.type === 'job.end' && m.jobId === a.txId)).toMatchObject({ failure: 'cancelled', detail: 'lease' })
    const stop = serverRig({ script: updated })
    await opened(stop)
    stop.s.stop()
    await stop.settle()
    expect(stop.calls().map((c) => c.what)).toContain('rollback')
  })

  it('rolls back a write that failed, and says why', async () => {
    const rig = serverRig({ script: () => Promise.reject(new Error("Duplicate entry '1' for key 'PRIMARY'")) })
    const { txId } = await opened(rig, PROFILE, 'INSERT INTO items (id) VALUES (1)')
    expect(rig.calls().map((c) => c.what)).toEqual(['begin', 'run', 'rollback', 'close'])
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === txId)).toMatchObject({ failure: 'failed', detail: "Duplicate entry '1' for key 'PRIMARY'" })
  })

  it('rolls back a write stopped at its time limit, even when the database answered after the stop', async () => {
    const rig = serverRig({ script: () => 'hang-ok' })
    const plan = await rig.ask({ v: 1, type: 'write.plan', profile: PROFILE, sql: 'UPDATE items SET n = SLEEP(10)', timeoutS: 2 })
    const act = await rig.ask({ v: 1, type: 'write.act', view: VIEW, planId: plan.plan.id })
    await rig.settle()
    for (let i = 0; i < 4; i++) {
      await rig.advance(1000)
      await rig.ask({ v: 1, type: 'renew', view: VIEW, jobIds: [act.jobId], hidden: false })
    }
    expect(rig.posted.find((m) => m.type === 'tx.open')).toBeUndefined()
    expect(rig.calls().map((c) => c.what)).toEqual(['begin', 'run', 'cancel', 'rollback', 'close'])
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === act.jobId)).toMatchObject({ failure: 'timeout' })
  })

  // The driver times its own statement (final review M4: the server's clock counted BEGIN and SET round trips too)
  it('rolls back a write its driver says ran to its time limit', async () => {
    const rig = serverRig({ script: (sql) => (sql.startsWith('UPDATE') ? Promise.reject(new Error('the statement ran to its time limit and was stopped')) : {}) })
    const { txId } = await opened(rig, PROFILE, 'UPDATE items SET n = SLEEP(2)')
    expect(rig.posted.find((m) => m.type === 'tx.open')).toBeUndefined()
    expect(rig.calls().map((c) => c.what)).toEqual(['begin', 'run', 'rollback', 'close'])
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === txId)).toMatchObject({ failure: 'timeout' })
  })

  // Final review I1: a write stopped while it waited for a connection ran anyway once it got one, and was never rolled
  // back or released
  it('runs nothing of a write stopped before it held a connection', async () => {
    const rig = serverRig({ script: (sql) => (sql.startsWith('SELECT') ? 'hang' : { affectedRows: 1 }) })
    const reads: string[] = []
    for (const sql of [UPDATE, 'DROP TABLE t']) {
      // Every connection the profile may have is held by a running read, so the write waits for one
      while (reads.length < 4) reads.push((await rig.ask({ v: 1, type: 'query', view: VIEW, profile: PROFILE, sql: `SELECT ${reads.length}`, timeoutS: 300 })).jobId)
      await rig.settle()
      const plan = await rig.ask({ v: 1, type: 'write.plan', profile: PROFILE, sql })
      const act = await rig.ask({ v: 1, type: 'write.act', view: VIEW, planId: plan.plan.id })
      await rig.settle()
      expect(await rig.ask({ v: 1, type: 'cancel', jobId: act.jobId })).toMatchObject({ cancelled: true })
      await rig.ask({ v: 1, type: 'cancel', jobId: reads.shift() })
      await rig.settle()
      expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === act.jobId)).toMatchObject({ failure: 'cancelled' })
    }
    expect(rig.calls().filter((c) => c.what === 'begin' || (c.what === 'run' && !String(c.sql).startsWith('SELECT')))).toEqual([])
    // Only the reads still running hold a connection: the ones the writes got are closed, not left held
    expect(rig.driver.opened.filter((c) => !c.closed).length).toBe(reads.length)
  })

  // Final review I7: MySQL rolls back a MyISAM or MEMORY table's change with a warning only
  it('says a rollback that could not undo every change', async () => {
    const rig = serverRig({ script: updated, rollbackPartial: true })
    const { txId } = await opened(rig)
    expect(await rig.ask({ v: 1, type: 'tx.rollback', txId })).toEqual({ v: 1, ok: true, partial: true })
    await rig.settle()
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === txId)).toMatchObject({ rolledBack: true, partial: true })
  })

  // Final review M2: a commit arriving while the 2-minute rollback was on its way answered ok
  it('takes no commit once the 2-minute rollback has started', async () => {
    let letRollback = () => {}
    const rig = serverRig({ script: updated, wait: { rollback: () => new Promise<void>((resolve) => (letRollback = resolve)) } })
    const { txId } = await opened(rig)
    for (let t = 0; t < 120; t += 10) {
      await rig.advance(10_000)
      await rig.ask({ v: 1, type: 'renew', view: VIEW, jobIds: [txId], hidden: false })
    }
    expect(rig.calls().map((c) => c.what)).toEqual(['begin', 'run', 'rollback'])
    expect(await rig.ask({ v: 1, type: 'tx.commit', txId })).toMatchObject({ ok: false, problem: 'no-transaction' })
    letRollback()
    await rig.settle()
    expect(rig.calls().map((c) => c.what)).toEqual(['begin', 'run', 'rollback', 'close'])
  })

  // Final review M3: a COMMIT that never answered held its connection, and the panel call, forever
  it('gives a commit 12 seconds, then closes its connection and says its outcome is unknown', async () => {
    const rig = serverRig({ script: updated, wait: { commit: () => new Promise<void>(() => {}) } })
    const { txId } = await opened(rig)
    const answer = rig.ask({ v: 1, type: 'tx.commit', txId })
    await rig.advance(13_000)
    expect(await answer).toMatchObject({ ok: false, problem: 'failed', detail: expect.stringMatching(/unknown/) })
    expect(rig.driver.opened[0].closed).toBe(true)
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === txId)).toMatchObject({ failure: 'failed' })
  })

  it('says a MySQL schema change commits at once and offers no rollback', async () => {
    const rig = serverRig()
    const { plan, txId } = await opened(rig, PROFILE, 'CREATE TABLE t (id int)')
    expect(plan.autoCommits).toBe(true)
    expect(rig.calls().map((c) => c.what)).toEqual(['run', 'close'])
    expect(rig.posted.find((m) => m.type === 'tx.open')).toBeUndefined()
    expect(rig.posted.find((m) => m.type === 'job.end' && m.jobId === txId)).toMatchObject({ committed: true, autoCommitted: true })
    const pg = serverRig()
    const p = await pg.ask({ v: 1, type: 'write.plan', profile: { ...PROFILE, kind: 'postgres', port: 5432 }, sql: '  create table t (id int)' })
    expect(p.plan.autoCommits).toBe(false)
  })

  // The real run: a commented DROP was offered a rollback, and the table was gone after Roll back
  it('says any MySQL statement but a row change commits at once, a commented one too', async () => {
    const rig = serverRig()
    const plan = (sql: string) => rig.ask({ v: 1, type: 'write.plan', profile: PROFILE, sql })
    for (const sql of ['/* tidy */ DROP TABLE t', "GRANT SELECT ON shop.* TO 'r'", 'CALL p()', 'LOCK TABLES items WRITE', '/*!50000 DROP TABLE t */', 'SET autocommit = 0', 'TRUNCATE items', 'ANALYZE TABLE items'])
      expect((await plan(sql)).plan.autoCommits, sql).toBe(true)
    for (const sql of ['UPDATE items SET a = 1', '-- why\nDELETE FROM items WHERE id = 1', 'INSERT INTO t VALUES (1)', 'REPLACE INTO t VALUES (1)', 'WITH x AS (SELECT 1) UPDATE items SET a = 1', 'SELECT * FROM items FOR UPDATE'])
      expect((await plan(sql)).plan.autoCommits, sql).toBe(false)
  })

  it('takes a plan once, and not after two minutes', async () => {
    const rig = serverRig({ script: updated })
    const plan = await rig.ask({ v: 1, type: 'write.plan', profile: PROFILE, sql: UPDATE })
    expect((await rig.ask({ v: 1, type: 'write.act', view: VIEW, planId: plan.plan.id })).ok).toBe(true)
    expect(await rig.ask({ v: 1, type: 'write.act', view: VIEW, planId: plan.plan.id })).toMatchObject({ ok: false, problem: 'no-plan' })
    const later = await rig.ask({ v: 1, type: 'write.plan', profile: PROFILE, sql: UPDATE })
    await rig.advance(121_000)
    expect(await rig.ask({ v: 1, type: 'write.act', view: VIEW, planId: later.plan.id })).toMatchObject({ ok: false, problem: 'no-plan' })
  })
})
