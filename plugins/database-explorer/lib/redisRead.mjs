// @ts-check
// Redis (PE-05 stage 2), read only: keys by SCAN with a pattern and a count (never KEYS, which blocks the server), each
// key's type and TTL, and a value by its type within limits: a string up to 1 MiB, the first 500 fields, members or
// items of a hash, set, sorted set or list, the first 100 entries of a stream. Keys and values are treated as sensitive:
// shown when the person opens them, never kept beyond the result the panel pages through.
import { isUtf8 } from 'node:buffer'
import { CELL_MAX } from './results.mjs'

const PATTERN_MAX = 256
const COUNT_MIN = 10
const COUNT_MAX = 1000
const MEMBERS = 500
const ENTRIES = 100
const SCAN_STEP = '100'
const SKIP_MAX = 1_000_000
/** How many bytes of keys a scan answer carries as JSON, within Astera's 64 KiB answer. */
const SCAN_BYTES = 44_000

/** A reply read as text: a key, a cursor, a type. @param {unknown} v */
const text = (v) => (Buffer.isBuffer(v) ? v.toString('utf8') : String(v))

/**
 * A value: its text when it is UTF-8, else its bytes (the grid shows their size). A value cut at a byte limit may end
 * inside a character: with `cut`, up to three last bytes are dropped to read it as text.
 * @param {unknown} v
 * @param {boolean} [cut]
 */
function valueOf(v, cut = false) {
  if (!Buffer.isBuffer(v)) return String(v)
  if (isUtf8(v)) return v.toString('utf8')
  if (cut)
    for (let drop = 1; drop <= 3 && drop < v.length; drop++) {
      const head = v.subarray(0, v.length - drop)
      if (isUtf8(head)) return head.toString('utf8')
    }
  return v
}

/** @typedef {{ call(name: string, args: string[]): Promise<unknown> }} RedisConn */
/** @typedef {import('./results.mjs').SqlResult} SqlResult */

/**
 * @param {{ cursor?: unknown, pattern?: unknown, count?: unknown, skip?: unknown }} o
 * @returns {{ ok: true, cursor: string, pattern: string, count: number, skip: number } | { ok: false, detail: string }}
 */
export function checkScan(o) {
  const cursor = o.cursor === undefined ? '0' : o.cursor
  const pattern = o.pattern === undefined ? '*' : o.pattern
  const count = o.count === undefined ? 100 : o.count
  const skip = o.skip === undefined ? 0 : o.skip
  if (typeof cursor !== 'string' || !/^\d{1,20}$/.test(cursor)) return { ok: false, detail: 'a cursor is the number SCAN answered' }
  if (typeof pattern !== 'string' || pattern === '' || pattern.length > PATTERN_MAX) return { ok: false, detail: `a pattern is 1 to ${PATTERN_MAX} characters` }
  if (typeof count !== 'number' || !Number.isInteger(count) || count < COUNT_MIN || count > COUNT_MAX) return { ok: false, detail: `a count is ${COUNT_MIN} to ${COUNT_MAX}` }
  if (typeof skip !== 'number' || !Number.isInteger(skip) || skip < 0 || skip > SKIP_MAX) return { ok: false, detail: `a skip is 0 to ${SKIP_MAX}` }
  return { ok: true, cursor, pattern, count, skip }
}

/** @param {unknown} reply @returns {[string, unknown[]]} */
const cursorReply = (reply) => (Array.isArray(reply) && reply.length === 2 && Array.isArray(reply[1]) ? [text(reply[0]), reply[1]] : ['0', []])

/**
 * One SCAN step's keys from `skip` on, as many as fit one answer (at most COUNT_MAX), each with its type and TTL
 * (milliseconds; -1 none, -2 gone). When some are left, the answer names the same cursor with the next skip, and the
 * next request scans that step again and goes on after them: a key added or removed meanwhile may then be missed or
 * shown twice, as SCAN itself allows for keys that come and go.
 * @param {RedisConn} conn
 * @param {{ cursor: string, pattern: string, count: number, skip?: number }} o
 */
export async function scan(conn, o) {
  const skip = o.skip ?? 0
  const [next, raw] = cursorReply(await conn.call('SCAN', [o.cursor, 'MATCH', o.pattern, 'COUNT', String(o.count)]))
  const rest = raw.slice(skip).map(text)
  /** @type {string[]} */
  const keys = []
  let bytes = 0
  for (const key of rest) {
    // The key as JSON, and its type and TTL beside it
    const n = Buffer.byteLength(JSON.stringify(key)) + 48
    if (keys.length > 0 && (bytes + n > SCAN_BYTES || keys.length >= COUNT_MAX)) break
    keys.push(key)
    bytes += n
  }
  const described = await Promise.all(
    keys.map(async (key) => {
      const [type, ttl] = await Promise.all([conn.call('TYPE', [key]), conn.call('PTTL', [key])])
      return { key, type: text(type), ttlMs: Number(ttl) }
    })
  )
  return keys.length === rest.length ? { cursor: next, skip: 0, keys: described } : { cursor: o.cursor, skip: skip + keys.length, keys: described }
}

/**
 * Reads a set-like collection by its SCAN command, until `MEMBERS` items or its end.
 * @param {RedisConn} conn
 * @param {'HSCAN' | 'SSCAN'} command
 * @param {string} key
 * @param {number} width 2 for a hash (field, value), 1 for a set
 */
async function scanAll(conn, command, key, width) {
  /** @type {Array<Array<string | Buffer>>} */
  const rows = []
  let cursor = '0'
  do {
    const [next, items] = cursorReply(await conn.call(command, [key, cursor, 'COUNT', SCAN_STEP]))
    for (let i = 0; i + width <= items.length; i += width) rows.push(width === 2 ? [text(items[i]), valueOf(items[i + 1])] : [valueOf(items[i])])
    cursor = next
  } while (cursor !== '0' && rows.length <= MEMBERS)
  return { rows: rows.slice(0, MEMBERS), cut: rows.length > MEMBERS || cursor !== '0' }
}

/**
 * A key's value as rows, by its type.
 * @param {RedisConn} conn
 * @param {string} key
 * @returns {Promise<SqlResult>}
 */
export async function value(conn, key) {
  const type = text(await conn.call('TYPE', [key]))
  /** @param {string[]} columns @param {unknown[][]} rows @param {boolean} cut @returns {SqlResult} */
  const result = (columns, rows, cut) => ({ columns, rows, affectedRows: null, cut })
  switch (type) {
    case 'none':
      throw new Error('the key no longer exists')
    case 'string': {
      const length = Number(await conn.call('STRLEN', [key]))
      const cut = length > CELL_MAX
      return result(['value'], [[valueOf(await conn.call('GETRANGE', [key, '0', String(CELL_MAX - 1)]), cut)]], cut)
    }
    case 'hash': {
      const r = await scanAll(conn, 'HSCAN', key, 2)
      return result(['field', 'value'], r.rows, r.cut)
    }
    case 'set': {
      const r = await scanAll(conn, 'SSCAN', key, 1)
      return result(['member'], r.rows, r.cut)
    }
    case 'zset': {
      const reply = /** @type {unknown[]} */ ((await conn.call('ZRANGE', [key, '0', String(MEMBERS), 'WITHSCORES'])) ?? [])
      /** @type {Array<Array<string | Buffer>>} */
      const rows = []
      // RESP3 (the client's own default) answers [member, score] pairs; RESP2 a flat list
      if (reply.length > 0 && Array.isArray(reply[0])) for (const pair of reply) rows.push([valueOf(/** @type {unknown[]} */ (pair)[0]), text(/** @type {unknown[]} */ (pair)[1])])
      else for (let i = 0; i + 1 < reply.length; i += 2) rows.push([valueOf(reply[i]), text(reply[i + 1])])
      return result(['member', 'score'], rows.slice(0, MEMBERS), rows.length > MEMBERS)
    }
    case 'list': {
      const items = /** @type {unknown[]} */ ((await conn.call('LRANGE', [key, '0', String(MEMBERS)])) ?? [])
      const rows = items.map((v, i) => [String(i), valueOf(v)])
      return result(['index', 'value'], rows.slice(0, MEMBERS), rows.length > MEMBERS)
    }
    case 'stream': {
      const entries = /** @type {unknown[]} */ ((await conn.call('XRANGE', [key, '-', '+', 'COUNT', String(ENTRIES + 1)])) ?? [])
      const rows = entries.map((e) => {
        const [id, fields] = Array.isArray(e) ? e : [e, []]
        const f = Array.isArray(fields) ? fields : []
        /** @type {string[]} */
        const pairs = []
        for (let i = 0; i + 1 < f.length; i += 2) {
          const v = valueOf(f[i + 1])
          pairs.push(`${text(f[i])}: ${typeof v === 'string' ? v : `(${v.length} bytes, not text)`}`)
        }
        return [text(id), pairs.join('\n')]
      })
      return result(['id', 'fields'], rows.slice(0, ENTRIES), rows.length > ENTRIES)
    }
    default:
      throw new Error(`a ${type} key is not shown: Database Explorer reads strings, hashes, sets, sorted sets, lists and streams`)
  }
}
