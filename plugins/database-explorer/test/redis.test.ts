// Redis (PE-05 stage 2): keys by SCAN with a pattern and a count, never KEYS; each key's type and TTL; a value read by
// its type within limits; nothing else sent, and no write.
import { describe, it, expect } from 'vitest'
import { serverRig, VIEW, PROFILE } from './serverRig'

const { scan, value, checkScan } = await import('../lib/redisRead.mjs')

const REDIS = { ...PROFILE, kind: 'redis', port: 6379, database: 0, user: '' }

/** A fake Redis connection answering from `db`, recording each command. */
function fakeConn(db: Record<string, { type: string; ttl?: number; v: unknown }>) {
  const sent: string[][] = []
  const call = async (name: string, args: string[]) => {
    sent.push([name, ...args])
    const k = db[args[0]]
    switch (name) {
      case 'SCAN':
        return [args[0] === '0' ? '17' : '0', args[0] === '0' ? Object.keys(db).slice(0, 2) : Object.keys(db).slice(2)]
      case 'TYPE':
        return k?.type ?? 'none'
      case 'PTTL':
        return k?.ttl ?? -1
      case 'STRLEN':
        return String(k?.v ?? '').length
      case 'GETRANGE':
        return String(k?.v ?? '').slice(Number(args[1]), Number(args[2]) + 1)
      case 'HSCAN': {
        const entries = Object.entries(k?.v as Record<string, string>)
        const from = Number(args[1])
        const page = entries.slice(from, from + 100)
        return [from + 100 >= entries.length ? '0' : String(from + 100), page.flat()]
      }
      case 'SSCAN': {
        const all = k?.v as string[]
        const from = Number(args[1])
        return [from + 100 >= all.length ? '0' : String(from + 100), all.slice(from, from + 100)]
      }
      case 'ZRANGE':
        return (k?.v as Array<[string, number]>).slice(Number(args[1]), Number(args[2]) + 1).flatMap(([m, s]) => [m, String(s)])
      case 'LRANGE':
        return (k?.v as string[]).slice(Number(args[1]), Number(args[2]) + 1)
      case 'XRANGE':
        return (k?.v as unknown[]).slice(0, Number(args[4]))
      default:
        throw new Error(`unexpected ${name}`)
    }
  }
  return { kind: 'redis', server: 'Redis 7.4.1', tls: 'off', sent, call, close: async () => {} }
}

describe('Redis', () => {
  it('scans with a pattern and a count, never KEYS, and reads each key’s type and TTL', async () => {
    const c = fakeConn({ a: { type: 'string', v: 'x' }, b: { type: 'hash', ttl: 5000, v: { f: 'v' } }, c: { type: 'set', v: ['m'] } })
    const first = await scan(c, { cursor: '0', pattern: 'user:*', count: 100 })
    expect(first).toEqual({ cursor: '17', keys: [{ key: 'a', type: 'string', ttlMs: -1 }, { key: 'b', type: 'hash', ttlMs: 5000 }] })
    expect(c.sent[0]).toEqual(['SCAN', '0', 'MATCH', 'user:*', 'COUNT', '100'])
    expect((await scan(c, { cursor: '17', pattern: '*', count: 100 })).cursor).toBe('0')
    expect(c.sent.some((s) => s[0] === 'KEYS')).toBe(false)
  })

  it('reads each type within its limit', async () => {
    const big = 'y'.repeat(2 * 1024 * 1024)
    const c = fakeConn({
      s: { type: 'string', v: 'hello' },
      big: { type: 'string', v: big },
      h: { type: 'hash', v: Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`f${i}`, `v${i}`])) },
      set: { type: 'set', v: Array.from({ length: 50 }, (_, i) => `m${i}`) },
      z: { type: 'zset', v: Array.from({ length: 600 }, (_, i) => [`z${i}`, i] as [string, number]) },
      l: { type: 'list', v: ['a', 'b'] },
      x: { type: 'stream', v: Array.from({ length: 150 }, (_, i) => [`${i}-0`, ['k', `v${i}`]]) }
    })
    expect(await value(c, 's')).toEqual({ columns: ['value'], rows: [['hello']], affectedRows: null, cut: false })
    const b = await value(c, 'big')
    expect([b.rows[0][0].length, b.cut]).toEqual([1024 * 1024, true])
    const h = await value(c, 'h')
    expect([h.columns, h.rows.length, h.cut]).toEqual([['field', 'value'], 500, true])
    const s = await value(c, 'set')
    expect([s.columns, s.rows.length, s.cut]).toEqual([['member'], 50, false])
    const z = await value(c, 'z')
    expect([z.columns, z.rows.length, z.rows[1], z.cut]).toEqual([['member', 'score'], 500, ['z1', '1'], true])
    expect(await value(c, 'l')).toEqual({ columns: ['index', 'value'], rows: [['0', 'a'], ['1', 'b']], affectedRows: null, cut: false })
    const x = await value(c, 'x')
    expect([x.columns, x.rows.length, x.rows[0], x.cut]).toEqual([['id', 'fields'], 100, ['0-0', 'k: v0'], true])
  })

  // The real run: @redis/client 6 answers ZRANGE … WITHSCORES as [member, score] pairs (RESP3), not a flat list
  it('reads a sorted set answered as pairs too', async () => {
    const c = fakeConn({ z: { type: 'zset', v: [] } })
    const pairs = Array.from({ length: 501 }, (_, i) => [`z${i}`, String(i)])
    const call = c.call
    c.call = async (name: string, args: string[]) => (name === 'ZRANGE' ? pairs : call(name, args))
    const z = await value(c, 'z')
    expect([z.rows.length, z.rows[0], z.rows[499], z.cut]).toEqual([500, ['z0', '0'], ['z499', '499'], true])
  })

  it('says a key that is gone, and a type it does not show', async () => {
    const c = fakeConn({ j: { type: 'ReJSON-RL', v: null } })
    await expect(value(c, 'nope')).rejects.toThrow(/no longer exists/)
    await expect(value(c, 'j')).rejects.toThrow(/ReJSON-RL/)
  })

  it('refuses a pattern or count out of range', () => {
    expect(checkScan({})).toEqual({ ok: true, cursor: '0', pattern: '*', count: 100 })
    for (const o of [{ cursor: 'x' }, { cursor: '1'.repeat(21) }, { pattern: 'p'.repeat(257) }, { pattern: 7 }, { count: 9 }, { count: 1001 }, { count: 1.5 }])
      expect(checkScan(o).ok, JSON.stringify(o)).toBe(false)
  })

  it('answers a scan and a value through the server, and refuses a SQL profile for it', async () => {
    const rig = serverRig()
    expect(await rig.ask({ v: 1, type: 'redis.scan', profile: PROFILE, cursor: '0' })).toMatchObject({ ok: false, problem: 'bad-input' })
    expect(await rig.ask({ v: 1, type: 'redis.scan', profile: REDIS, count: 5 })).toMatchObject({ ok: false, problem: 'bad-input' })
    const r = await rig.ask({ v: 1, type: 'redis.scan', profile: REDIS })
    expect(r).toMatchObject({ v: 1, ok: true })
    expect(await rig.ask({ v: 1, type: 'redis.value', view: VIEW, profile: REDIS, key: '' })).toMatchObject({ ok: false, problem: 'bad-input' })
  })
})
