// The tools Database Explorer offers agents (plugin agent tools design §6): reads of the connections the person allowed
// in the project, as the panel reads them, cut and masked; a write asked on the panel's card, run in a transaction the
// person commits or rolls back, its outcome told to the agent. A connection that is not allowed, is production or is in
// another project is refused before any connection opens; so is a statement agents may not run.
import { describe, it, expect } from 'vitest'
import { serverRig, VIEW, PROFILE } from './serverRig'

const { projectKey } = await import('../lib/agentProfiles.mjs')

const ROOT = 'C:\\shop'
const KEY = projectKey(ROOT)
const PG = { ...PROFILE, id: 'pgpg1234', name: 'Orders', kind: 'postgres', port: 5432, user: 'reader' }
const REDIS = { ...PROFILE, id: 'rdrd1234', name: 'Cache', kind: 'redis', port: 6379, database: 0, user: '' }
const store = (profiles: Array<Record<string, unknown>>) => ({ [`p:${KEY}`]: profiles })
const ALLOWED = store([
  { ...PROFILE, agents: true },
  { ...PG, agents: true },
  { ...REDIS, agents: true },
  { ...PROFILE, id: 'prod1234', name: 'Live', agents: true, production: true },
  { ...PROFILE, id: 'nope1234', name: 'Off' }
])
const read = (over: Record<string, unknown> = {}) => ({ id: 'c1', effect: 'read', approveBy: null, project: { root: ROOT, name: 'shop' }, agent: { session: 's1', name: 'fix-orders', vendor: 'claude' }, ...over })
const change = (over: Record<string, unknown> = {}) => read({ effect: 'change', approveBy: new Date(600_000).toISOString(), ...over })
const UPDATE = "UPDATE items SET name = 'x' WHERE id = 1"

describe('Database Explorer agent reads', () => {
  it('lists the project’s allowed connections only, never a user or a password', async () => {
    const rig = serverRig({ storage: ALLOWED })
    const r = await rig.tool('connections', {}, read())
    expect(r).toEqual({
      summary: '3 connections allowed for agents',
      data: {
        connections: [
          { id: 'abcd1234', name: 'Local', kind: 'mysql', host: '127.0.0.1', port: 3306, database: 'shop' },
          { id: 'pgpg1234', name: 'Orders', kind: 'postgres', host: '127.0.0.1', port: 5432, database: 'shop' },
          { id: 'rdrd1234', name: 'Cache', kind: 'redis', host: '127.0.0.1', port: 6379, database: 0 }
        ]
      }
    })
    expect(JSON.stringify(r)).not.toMatch(/writer|reader|hunter2/)
    expect((await rig.tool('connections', {}, read({ project: { root: 'C:\\other', name: 'other' } }))).data.connections).toEqual([])
  })

  // Final review I5: connections are kept per project, so a call that names none is refused, not given the panel's
  // "no project" connections
  it('refuses a call that names no project, pointing to --project', async () => {
    const rig = serverRig({ storage: { ...ALLOWED, 'p:none': [{ ...PROFILE, agents: true }] } })
    for (const [name, input] of [['connections', {}], ['query', { connection: 'abcd1234', sql: 'SELECT 1' }], ['write', { connection: 'abcd1234', sql: UPDATE }]] as const)
      expect(await rig.tool(name, input, read({ project: null })), name).toMatchObject({ refused: { problem: 'no-project', detail: expect.stringContaining('--project') } })
    expect(rig.driver.opened).toEqual([])
  })

  it('refuses a connection not allowed, production or of another project before any connection opens', async () => {
    const rig = serverRig({ storage: ALLOWED })
    for (const [connection, call] of [
      ['nope1234', read()],
      ['prod1234', read()],
      ['zzzz1234', read()],
      ['abcd1234', read({ project: { root: 'C:\\other', name: 'other' } })]
    ] as const) {
      const r = await rig.tool('query', { connection, sql: 'SELECT 1' }, call)
      expect(r.refused).toMatchObject({ problem: 'not-allowed', detail: expect.stringContaining('Allow AI agents') })
    }
    expect(await rig.tool('keys', { connection: 'abcd1234' }, read())).toMatchObject({ refused: { problem: 'wrong-kind' } })
    expect(await rig.tool('query', { connection: 'rdrd1234', sql: 'SELECT 1' }, read())).toMatchObject({ refused: { problem: 'wrong-kind' } })
    expect(rig.driver.opened).toEqual([])
  })

  it('refuses a statement agents may not run before it reaches the driver (Review Focus 4)', async () => {
    const rig = serverRig({ storage: ALLOWED })
    expect(await rig.tool('query', { connection: 'pgpg1234', sql: "SELECT pg_read_file('x')" }, read())).toMatchObject({ refused: { problem: 'refused-statement' } })
    expect(await rig.tool('explain', { connection: 'abcd1234', sql: "SELECT 1 INTO OUTFILE '/tmp/x'" }, read())).toMatchObject({ refused: { problem: 'refused-statement' } })
    expect(await rig.tool('query', { connection: 'abcd1234', sql: UPDATE }, read())).toMatchObject({ refused: { problem: 'refused-statement' } })
    expect(rig.pgDriver.opened).toEqual([])
    expect(rig.driver.opened).toEqual([])
  })

  it('runs a query in read mode, 200 rows at most, masking the columns Save for agent masks and naming them', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => [i, `u${i}@x.io`, 'note'])
    const rig = serverRig({ storage: ALLOWED, script: () => ({ columns: ['id', 'email', 'note'], rows: rows.slice(0, 201), cut: true }) })
    const r = await rig.tool('query', { connection: 'pgpg1234', sql: 'SELECT id, email, note FROM users' }, read())
    const run = rig.pgDriver.opened[0].calls.find((c) => c.what === 'run')
    expect(run?.o).toMatchObject({ readOnly: true, timeoutMs: 25_000, maxRows: 201 })
    expect(r.summary).toBe('SELECT id, email, note FROM users on Orders: 200 rows, more not shown')
    expect(r.data).toMatchObject({ connection: 'Orders', columns: ['id', 'email', 'note'], rowCount: 200, cut: true, masked: ['email'] })
    expect(r.data.rows[0]).toEqual(['0', '••••', 'note'])
    expect(r.data.rows).toHaveLength(200)
  })

  it('cuts a value at 1,000 characters and an answer at 40,000', async () => {
    const long = 'y'.repeat(5000)
    const rig = serverRig({ storage: ALLOWED, script: () => ({ columns: ['id', 'body'], rows: Array.from({ length: 100 }, (_, i) => [i, long]) }) })
    const r = await rig.tool('query', { connection: 'abcd1234', sql: 'SELECT id, body FROM posts' }, read())
    expect(r.data.rows[0][1]).toBe(`${'y'.repeat(1000)}…`)
    expect(r.data.valuesCut).toBeGreaterThan(0)
    expect(r.data.cut).toBe(true)
    expect(r.data.rows.length).toBeLessThan(100)
    expect(JSON.stringify(r.data).length).toBeLessThanOrEqual(40_000)
  })

  // Final review M6: the 1,000-character cut never splits a character written as two UTF-16 units
  it('cuts a value before a character it would split', async () => {
    const value = `${'a'.repeat(999)}${String.fromCodePoint(0x1f600)}${'b'.repeat(10)}`
    const rig = serverRig({ storage: ALLOWED, script: () => ({ columns: ['v'], rows: [[value]] }) })
    const cell = (await rig.tool('query', { connection: 'abcd1234', sql: 'SELECT v FROM t' }, read())).data.rows[0][0] as string
    expect(cell).toBe(`${'a'.repeat(999)}…`)
  })

  it('reads the schema by the panel’s levels and explains a statement without running it', async () => {
    const rig = serverRig({ storage: ALLOWED, script: (sql) => (sql.startsWith('EXPLAIN') ? { columns: ['QUERY PLAN'], rows: [['Seq Scan on t']] } : { columns: ['table_name', 'table_type'], rows: [['orders', 'BASE TABLE']] }) })
    const s = await rig.tool('schema', { connection: 'pgpg1234', level: 'tables', database: 'public' }, read())
    expect(s.data).toMatchObject({ columns: ['table_name', 'table_type'], rows: [['orders', 'BASE TABLE']] })
    expect(rig.pgDriver.opened[0].calls.find((c) => c.what === 'run')?.o).toMatchObject({ readOnly: true, values: ['public'] })
    expect(await rig.tool('schema', { connection: 'pgpg1234', level: 'tables' }, read())).toMatchObject({ refused: { problem: 'bad-input' } })
    const e = await rig.tool('explain', { connection: 'pgpg1234', sql: 'SELECT * FROM t' }, read())
    expect(e.data.rows).toEqual([['Seq Scan on t']])
    expect(rig.pgDriver.opened.flatMap((c) => c.calls).filter((c) => c.what === 'run').at(-1)?.sql).toBe('EXPLAIN (FORMAT TEXT) SELECT * FROM t')
  })

  it('scans Redis keys one step at a time and reads a key’s value', async () => {
    const redis = (name: string, args: string[]) =>
      name === 'SCAN' ? ['17', [Buffer.from('user:1')]] : name === 'TYPE' ? 'string' : name === 'PTTL' ? -1 : name === 'STRLEN' ? 5 : name === 'GETRANGE' ? Buffer.from('hello') : args
    const rig = serverRig({ storage: ALLOWED, redis })
    expect(await rig.tool('keys', { connection: 'rdrd1234', pattern: 'user:*' }, read())).toEqual({
      summary: 'user:* on Cache: 1 key, cursor 17',
      data: { connection: 'Cache', cursor: '17', skip: 0, keys: [{ key: 'user:1', type: 'string', ttlMs: -1 }] }
    })
    expect(rig.redisDriver.opened[0].calls[0]).toMatchObject({ name: 'SCAN', args: ['0', 'MATCH', 'user:*', 'COUNT', '100'] })
    const v = await rig.tool('value', { connection: 'rdrd1234', key: 'user:1' }, read())
    expect(v).toMatchObject({ summary: 'user:1 on Cache: string', data: { connection: 'Cache', key: 'user:1', type: 'string', columns: ['value'], rows: [['hello']], cut: false } })
  })
})

describe('Database Explorer agent writes', () => {
  async function asked(rig: ReturnType<typeof serverRig>, sql = UPDATE) {
    const outcome = rig.tool('write', { connection: 'abcd1234', sql }, change())
    await rig.settle()
    const posted = rig.posted.find((m) => m.type === 'agent.request')
    expect(posted, 'agent.request posted').toBeDefined()
    return { outcome, id: posted!.request.id as string }
  }
  async function run(rig: ReturnType<typeof serverRig>, id: string) {
    const plan = await rig.ask({ v: 1, type: 'write.plan', agentRequest: id })
    expect(plan.ok, JSON.stringify(plan)).toBe(true)
    const act = await rig.ask({ v: 1, type: 'write.act', view: VIEW, planId: plan.plan.id })
    await rig.settle()
    return { plan: plan.plan, txId: act.jobId as string }
  }

  it('waits on the card until the person runs it, then tells the agent it committed', async () => {
    const rig = serverRig({ storage: ALLOWED, script: (sql) => (sql === UPDATE ? { affectedRows: 1 } : {}) })
    const { outcome, id } = await asked(rig)
    expect(rig.posted.find((m) => m.type === 'agent.request')?.request).toMatchObject({
      profileId: 'abcd1234',
      profileName: 'Local',
      database: 'shop',
      sql: UPDATE,
      autoCommits: false,
      agent: { name: 'fix-orders', vendor: 'claude' },
      project: KEY,
      projectName: 'shop',
      expiresAt: 600_000
    })
    expect(rig.driver.opened).toEqual([])
    expect(await rig.ask({ v: 1, type: 'agent.pending', project: KEY })).toMatchObject({ ok: true, requests: [{ id }], elsewhere: 0 })
    const { plan, txId } = await run(rig, id)
    expect(plan).toMatchObject({ statement: UPDATE, agentRequest: id })
    expect(await rig.ask({ v: 1, type: 'write.plan', agentRequest: id })).toMatchObject({ ok: false, problem: 'no-request' })
    expect(await rig.ask({ v: 1, type: 'tx.commit', txId })).toEqual({ v: 1, ok: true })
    expect(await outcome).toEqual({ summary: `${UPDATE} on Local: committed, 1 row changed`, data: { outcome: 'committed', affectedRows: 1 } })
  })

  it('tells the agent a write the person rolled back, and one they declined', async () => {
    const rig = serverRig({ storage: ALLOWED, script: () => ({ affectedRows: 1 }) })
    const first = await asked(rig)
    const { txId } = await run(rig, first.id)
    expect(await rig.ask({ v: 1, type: 'tx.rollback', txId })).toEqual({ v: 1, ok: true })
    expect(await first.outcome).toEqual({ refused: { problem: 'rolled-back', detail: 'the person rolled it back in Database Explorer' } })
    const outcome = rig.tool('write', { connection: 'abcd1234', sql: UPDATE }, change())
    await rig.settle()
    const second = rig.posted.filter((m) => m.type === 'agent.request').at(-1)!.request.id
    expect(await rig.ask({ v: 1, type: 'agent.decline', id: second })).toEqual({ v: 1, ok: true, declined: true })
    expect(await outcome).toEqual({ refused: { problem: 'declined', detail: 'the person declined it in Database Explorer' } })
  })

  // Final review I2: a card carries its statement, and a panel answer is at most 64 KiB
  it('refuses a write too long for its card, and lists the waiting ones that fit with how many more wait', async () => {
    const rig = serverRig({ storage: ALLOWED })
    expect(await rig.tool('write', { connection: 'abcd1234', sql: `UPDATE t SET a = '${'x'.repeat(20_000)}'` }, change())).toMatchObject({ refused: { problem: 'too-long' } })
    for (let i = 0; i < 3; i++) void rig.tool('write', { connection: 'abcd1234', sql: `UPDATE t SET a = '${String(i).repeat(19_000)}'` }, change())
    await rig.settle()
    const pending = await rig.ask({ v: 1, type: 'agent.pending', project: KEY })
    expect(pending.requests).toHaveLength(2)
    expect(pending.more).toBe(1)
    expect(Buffer.byteLength(JSON.stringify(pending))).toBeLessThan(64 * 1024)
  })

  // Final review I3: a Run whose write never starts ends the agent's call
  it('ends the call of a write the person ran but that never started', async () => {
    const rig = serverRig({ storage: ALLOWED })
    const { outcome, id } = await asked(rig)
    expect((await rig.ask({ v: 1, type: 'write.plan', agentRequest: id })).ok).toBe(true)
    await rig.advance(130_000)
    expect(await outcome).toEqual({ refused: { problem: 'not-run', detail: 'Run was pressed in Database Explorer, but the write never started' } })
  })

  // Final review I4: refused says nothing ran; a write that ran and failed, or whose commit went unanswered, is a failure
  it('tells the agent a write that ran and failed, or whose commit went unanswered, as a failure', async () => {
    const failing = serverRig({ storage: ALLOWED, script: (sql) => (sql === UPDATE ? Promise.reject(new Error('Deadlock found')) : {}) })
    const first = await asked(failing)
    await run(failing, first.id)
    await expect(first.outcome).rejects.toThrow('Deadlock found')
    const silent = serverRig({ storage: ALLOWED, script: () => ({ affectedRows: 1 }), wait: { commit: () => new Promise(() => {}) } })
    const second = await asked(silent)
    const { txId } = await run(silent, second.id)
    void silent.ask({ v: 1, type: 'tx.commit', txId })
    await silent.advance(13_000)
    await expect(second.outcome).rejects.toThrow('whether it committed is unknown')
  })

  // Final review M3: the card showed a connection's target; a profile edited since sends nothing elsewhere
  it('refuses at Run a write whose connection now points elsewhere', async () => {
    const rig = serverRig({ storage: ALLOWED })
    const { outcome, id } = await asked(rig)
    rig.store[`p:${KEY}`] = [{ ...PROFILE, host: '10.0.0.9', agents: true }]
    expect(await rig.ask({ v: 1, type: 'write.plan', agentRequest: id })).toMatchObject({ ok: false, problem: 'profile-changed' })
    expect(await outcome).toMatchObject({ refused: { problem: 'not-run' } })
    expect(rig.driver.opened).toEqual([])
  })

  it('refuses at Run a connection switched to production since the agent asked (Review Focus 5)', async () => {
    const rig = serverRig({ storage: ALLOWED })
    const { outcome, id } = await asked(rig)
    rig.store[`p:${KEY}`] = [{ ...PROFILE, agents: true, production: true }]
    expect(await rig.ask({ v: 1, type: 'write.plan', agentRequest: id })).toMatchObject({ ok: false, problem: 'not-allowed' })
    expect(await outcome).toMatchObject({ refused: { problem: 'not-allowed' } })
    expect(rig.driver.opened).toEqual([])
  })

  it('answers not-approved when nobody runs it by the time Astera gave, and rolls back what the plugin’s stop leaves open', async () => {
    const rig = serverRig({ storage: ALLOWED, script: () => ({ affectedRows: 1 }) })
    const late = await asked(rig)
    await rig.advance(600_000)
    expect(await late.outcome).toEqual({ refused: { problem: 'not-approved', detail: 'nobody approved it in Database Explorer in time' } })
    const open = rig.tool('write', { connection: 'abcd1234', sql: UPDATE }, change({ approveBy: new Date(1_300_000).toISOString() }))
    await rig.settle()
    const id = rig.posted.filter((m) => m.type === 'agent.request').at(-1)!.request.id
    await run(rig, id)
    rig.s.stop()
    await rig.settle()
    expect(await open).toEqual({ refused: { problem: 'rolled-back', detail: 'its panel stopped holding it, or Database Explorer stopped, so it was rolled back' } })
  })
})
