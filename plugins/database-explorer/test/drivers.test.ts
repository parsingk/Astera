// The three drivers behind one connection interface (PE-05), each given a fake driver library through `load`: what
// each sends, in which order, with which options. The real libraries are checked against containers (README).
import { describe, it, expect } from 'vitest'

const mysql = await import('../lib/drivers/mysql.mjs')
const postgres = await import('../lib/drivers/postgres.mjs')
const redis = await import('../lib/drivers/redis.mjs')
const { firstWord } = await import('../lib/drivers/common.mjs')

const base = { id: 'abcd1234', name: 'P', host: '127.0.0.1', database: 'shop', user: 'reader', tls: 'off', production: false }
const my = { ...base, kind: 'mysql', port: 3306 }
const pgp = { ...base, kind: 'postgres', port: 5432 }
const rp = { ...base, kind: 'redis', port: 6379, database: 2, user: '' }
const RO = { readOnly: true, timeoutMs: 30_000, maxRows: 5001 }
const rows = (n: number) => Array.from({ length: n }, (_, i) => [i])

function fakeMysql(script: (sql: string) => unknown = () => undefined) {
  const conns: Array<{ opts: Record<string, unknown>; threadId: number; sqls: string[]; values: unknown[]; ended: boolean }> = []
  const lib = {
    createConnection: async (opts: Record<string, unknown>) => {
      if (opts.password === 'bad') throw new Error(`Access denied for user 'reader'@'host' (password ${String(opts.password)})`)
      const c = {
        opts,
        threadId: 42 + conns.length,
        sqls: [] as string[],
        ended: false,
        values: [] as unknown[],
        async query(q: string | { sql: string; values?: unknown[] }) {
          const sql = typeof q === 'string' ? q : q.sql
          c.sqls.push(sql)
          if (typeof q !== 'string' && q.values !== undefined) c.values.push(q.values)
          if (sql === 'SELECT VERSION()') return [[['8.4.3']], [{ name: 'VERSION()' }]]
          const r = await script(sql)
          if (r instanceof Error) throw r
          return r ?? [[], []]
        },
        async end() {
          c.ended = true
        },
        destroy() {
          c.ended = true
        }
      }
      conns.push(c)
      return c
    }
  }
  return { conns, load: async () => lib }
}

function fakePg(script: (text: string) => unknown = () => undefined) {
  const clients: Array<{ opts: Record<string, unknown>; processID: number; queries: Array<{ text: string; cfg: Record<string, unknown> }>; ended: boolean }> = []
  class Client {
    opts: Record<string, unknown>
    processID: number
    queries: Array<{ text: string; cfg: Record<string, unknown> }> = []
    ended = false
    constructor(opts: Record<string, unknown>) {
      this.opts = opts
      this.processID = 4242 + clients.length
      clients.push(this)
    }
    async connect() {}
    async query(cfg: string | Record<string, unknown>) {
      const c = typeof cfg === 'string' ? { text: cfg } : cfg
      this.queries.push({ text: String(c.text), cfg: c })
      if (c.text === 'SHOW server_version') return { rows: [['17.2']], fields: [{ name: 'server_version' }], rowCount: 1 }
      const r = await script(String(c.text))
      if (r instanceof Error) throw r
      return r ?? { rows: [], fields: [], rowCount: 0 }
    }
    async end() {
      this.ended = true
    }
    on() {}
  }
  return { clients, load: async () => ({ default: { Client } }) }
}

function fakeRedis(reply: (args: string[]) => unknown = () => null) {
  const clients: Array<{ opts: Record<string, unknown>; sent: string[][] }> = []
  const lib = {
    createClient(opts: Record<string, unknown>) {
      const c = {
        opts,
        sent: [] as string[][],
        on() {
          return c
        },
        async connect() {},
        async sendCommand(args: string[]) {
          c.sent.push(args)
          if (args[0] === 'INFO') return '# Server\r\nredis_version:7.4.1\r\n'
          return reply(args)
        },
        async close() {},
        destroy() {}
      }
      clients.push(c)
      return c
    }
  }
  return { clients, load: async () => lib }
}

// The real run: a commented DROP read as no DROP, and MySQL runs what is inside /*! … */
describe('a statement’s first word', () => {
  it('is read past white space and comments, never past a comment MySQL runs', () => {
    const cases: Array<['mysql' | 'postgres', string, string]> = [
      ['mysql', '  SELECT 1', 'select'],
      ['mysql', '-- note\nselect 1', 'select'],
      ['mysql', '# note\n  DROP TABLE t', 'drop'],
      ['mysql', '/* tidy */ DROP TABLE t', 'drop'],
      ['mysql', '/* a */ /* b */\n-- c\nGRANT ALL ON *.* TO x', 'grant'],
      ['mysql', '/*!50000 DROP TABLE t */', '/'],
      ['mysql', '/*+ BKA(t) */ SELECT 1', '/'],
      ['mysql', '/* never closed DROP TABLE t', ''],
      ['mysql', '--x\nSELECT 1', '-'],
      ['mysql', '(SELECT 1)', '('],
      ['mysql', '', ''],
      ['postgres', '/* a /* nested */ still */ SELECT 1', 'select'],
      ['postgres', '--x\nWITH y AS (SELECT 1) SELECT * FROM y', 'with'],
      ['postgres', '# not a comment here', '#']
    ]
    for (const [kind, sql, word] of cases) expect(firstWord(kind, sql), `${kind}: ${sql}`).toBe(word)
  })
})

describe('the MySQL driver', () => {
  it('sends a read-only statement inside a read-only transaction and rolls it back', async () => {
    const f = fakeMysql((sql) => (sql === 'SELECT * FROM items' ? [[[1, 'a']], [{ name: 'id' }, { name: 'name' }]] : undefined))
    const conn = await mysql.open(my, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(conn.server).toBe('MySQL 8.4.3')
    expect(await conn.run('SELECT * FROM items', RO)).toEqual({ columns: ['id', 'name'], rows: [[1, 'a']], affectedRows: null, cut: false })
    expect(f.conns[0].sqls).toEqual(['SELECT VERSION()', 'SET SESSION sql_select_limit = 5001', 'START TRANSACTION READ ONLY', 'SET SESSION max_execution_time = 30000', 'SELECT * FROM items', 'ROLLBACK'])
    const failing = fakeMysql((sql) => (sql === 'DELETE FROM items' ? new Error('Cannot execute statement in a READ ONLY transaction.') : undefined))
    const c2 = await mysql.open(my, 'pw', { timeoutMs: 10_000, load: failing.load })
    await expect(c2.run('DELETE FROM items', RO)).rejects.toThrow('READ ONLY transaction')
    expect(failing.conns[0].sqls.at(-1)).toBe('ROLLBACK')
  })

  it('refuses a second statement, cuts at 5,000 rows, and says affected rows', async () => {
    const f = fakeMysql((sql) => (sql.startsWith('SELECT') ? [rows(5001), [{ name: 'i' }]] : sql.startsWith('UPDATE') ? [{ affectedRows: 3 }, undefined] : undefined))
    const conn = await mysql.open(my, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(f.conns[0].opts).toMatchObject({ multipleStatements: false, rowsAsArray: true, host: '127.0.0.1', port: 3306, user: 'reader', password: 'pw', database: 'shop' })
    const r = await conn.run('SELECT i FROM big', RO)
    expect([r.rows.length, r.cut]).toEqual([5000, true])
    expect(await conn.run('UPDATE items SET name = 1', { readOnly: false, timeoutMs: 30_000, maxRows: 5001 })).toEqual({ columns: [], rows: [], affectedRows: 3, cut: false })
  })

  it('passes parameters with the statement', async () => {
    const f = fakeMysql()
    const conn = await mysql.open(my, 'pw', { timeoutMs: 10_000, load: f.load })
    await conn.run('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?', { ...RO, values: ["x'; DROP"] })
    expect(f.conns[0].values).toEqual([["x'; DROP"]])
  })

  it('cancels from a second connection', async () => {
    const f = fakeMysql()
    const conn = await mysql.open(my, 'pw', { timeoutMs: 10_000, load: f.load })
    await conn.cancel()
    expect(f.conns[1].sqls).toEqual(['KILL QUERY 42'])
    expect(f.conns[1].ended).toBe(true)
  })

  it('passes TLS options through, and removes the password from an error', async () => {
    const f = fakeMysql()
    // verifyIdentity: mysql2 skips the host name check without it (the real run: a CA-signed certificate naming no host
    // was taken as verified for 127.0.0.1)
    await mysql.open({ ...my, host: 'db.example.com', tls: 'verify' }, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(f.conns[0].opts.ssl).toEqual({ rejectUnauthorized: true, verifyIdentity: true, servername: 'db.example.com' })
    await mysql.open(my, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(f.conns[1].opts.ssl).toBeUndefined()
    await mysql.open({ ...my, tls: 'verify' }, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(f.conns[2].opts.ssl).toEqual({ rejectUnauthorized: true, verifyIdentity: true })
    const err = await mysql.open(my, 'bad', { timeoutMs: 10_000, load: f.load }).then(() => null, (e: Error) => e)
    expect(err?.message).toMatch(/Access denied/)
    expect(err?.message).not.toContain('bad)')
  })
})

describe('the PostgreSQL driver', () => {
  it('reads through a cursor in a read-only transaction, five thousand rows at most, and rolls it back', async () => {
    const f = fakePg((text) => (text.startsWith('FETCH') ? { rows: rows(5001), fields: [{ name: 'i' }], rowCount: 5001 } : undefined))
    const conn = await postgres.open(pgp, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(conn.server).toBe('PostgreSQL 17.2')
    const r = await conn.run('SELECT i FROM big', RO)
    expect([r.columns, r.rows.length, r.cut]).toEqual([['i'], 5000, true])
    expect(f.clients[0].queries.map((q) => q.text)).toEqual([
      'SHOW server_version',
      'BEGIN READ ONLY',
      'SET LOCAL statement_timeout = 30000',
      'DECLARE astera_cursor NO SCROLL CURSOR FOR SELECT i FROM big',
      'FETCH FORWARD 5001 FROM astera_cursor',
      'ROLLBACK'
    ])
  })

  it('refuses a second statement by the extended protocol, and runs a statement that is not a query as it is', async () => {
    const f = fakePg((text) => (text === 'SHOW search_path' ? { rows: [['public']], fields: [{ name: 'search_path' }], rowCount: 1 } : undefined))
    const conn = await postgres.open(pgp, 'pw', { timeoutMs: 10_000, load: f.load })
    expect((await conn.run('SHOW search_path', RO)).rows).toEqual([['public']])
    const user = f.clients[0].queries.filter((q) => q.text === 'SHOW search_path')
    expect(user[0].cfg).toMatchObject({ queryMode: 'extended', rowMode: 'array' })
    await conn.run('select 1', RO)
    expect(f.clients[0].queries.find((q) => q.text.startsWith('DECLARE'))?.cfg).toMatchObject({ queryMode: 'extended' })
  })

  // A query pasted with a comment above it must still stop at 5,000 rows, not load every row first
  it('reads a query that starts with a comment through the cursor too', async () => {
    const f = fakePg()
    const conn = await postgres.open(pgp, 'pw', { timeoutMs: 10_000, load: f.load })
    await conn.run('-- the big one\nSELECT i FROM big', RO)
    expect(f.clients[0].queries.map((q) => q.text)).toContain('DECLARE astera_cursor NO SCROLL CURSOR FOR -- the big one\nSELECT i FROM big')
  })

  it('runs a statement with parameters as it is, the parameters bound', async () => {
    const f = fakePg()
    const conn = await postgres.open(pgp, 'pw', { timeoutMs: 10_000, load: f.load })
    await conn.run('SELECT table_name FROM information_schema.tables WHERE table_schema = $1', { ...RO, values: ['public'] })
    const q = f.clients[0].queries.find((x) => x.text.startsWith('SELECT table_name'))
    expect(q?.cfg).toMatchObject({ values: ['public'], queryMode: 'extended', rowMode: 'array' })
    expect(f.clients[0].queries.some((x) => x.text.startsWith('DECLARE'))).toBe(false)
  })

  it('cancels from a second connection', async () => {
    const f = fakePg()
    const conn = await postgres.open(pgp, 'pw', { timeoutMs: 10_000, load: f.load })
    await conn.cancel()
    expect(f.clients[1].queries.map((q) => [q.text, q.cfg.values])).toEqual([['SELECT pg_cancel_backend($1)', [4242]]])
    expect(f.clients[1].ended).toBe(true)
  })

  it('passes TLS options through', async () => {
    const f = fakePg()
    await postgres.open({ ...pgp, host: '10.0.0.5', tls: 'verify', ca: '-----BEGIN CERTIFICATE-----\nx' }, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(f.clients[0].opts.ssl).toEqual({ rejectUnauthorized: true, ca: '-----BEGIN CERTIFICATE-----\nx' })
    await postgres.open(pgp, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(f.clients[1].opts.ssl).toBe(false)
  })
})

describe('the Redis driver', () => {
  it('sends only the commands it knows', async () => {
    const f = fakeRedis((args) => (args[0] === 'SCAN' ? ['0', ['a']] : null))
    const conn = await redis.open(rp, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(conn.server).toBe('Redis 7.4.1')
    expect(await conn.call('SCAN', ['0', 'MATCH', '*', 'COUNT', '100'])).toEqual(['0', ['a']])
    for (const name of ['FLUSHALL', 'KEYS', 'DEL', 'CONFIG', 'EVAL']) await expect(conn.call(name, []), name).rejects.toThrow()
    expect(f.clients[0].sent.map((a) => a[0])).toEqual(['INFO', 'SCAN'])
    expect(f.clients[0].opts).toMatchObject({ password: 'pw', database: 2, socket: { host: '127.0.0.1', port: 6379, reconnectStrategy: false } })
  })

  it('passes TLS options through', async () => {
    const f = fakeRedis()
    await redis.open({ ...rp, host: 'cache.example.com', tls: 'verify' }, 'pw', { timeoutMs: 10_000, load: f.load })
    expect(f.clients[0].opts.socket).toMatchObject({ tls: true, rejectUnauthorized: true, servername: 'cache.example.com' })
    await redis.open(rp, 'pw', { timeoutMs: 10_000, load: f.load })
    expect((f.clients[1].opts.socket as Record<string, unknown>).tls).toBeUndefined()
  })
})
