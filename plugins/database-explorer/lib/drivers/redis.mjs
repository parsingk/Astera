// @ts-check
// Redis through node-redis's client (@redis/client, MIT), loaded on first use. Only the read commands Database Explorer
// browses with can be sent (and PING, to check the connection): anything else is refused before it reaches the server.
// No reconnecting by itself and no offline queue: a connection that drops says so (alive() false), is closed, and the
// next request opens another.
import { tlsOptions } from '../profile.mjs'
import { failure } from './common.mjs'

/** @param {string} name */
const defaultLoad = (name) => import(name)

/** The only commands sent: reads, for SCAN-based browsing and a key's value by its type. */
export const COMMANDS = new Set(['SCAN', 'TYPE', 'PTTL', 'STRLEN', 'GETRANGE', 'HSCAN', 'SSCAN', 'ZRANGE', 'LRANGE', 'XRANGE'])

/**
 * @param {import('../profile.mjs').Profile} profile
 * @param {string | undefined} password
 * @param {{ timeoutMs: number, load?: (name: string) => Promise<any> }} o
 */
export async function open(profile, password, o) {
  const lib = await (o.load ?? defaultLoad)('@redis/client')
  const createClient = lib.createClient ?? lib.default?.createClient
  // Values come as bytes, so one that is not UTF-8 text is shown by its size rather than garbled (redisRead decides)
  const RESP_TYPES = lib.RESP_TYPES ?? lib.default?.RESP_TYPES
  const asBytes = RESP_TYPES?.BLOB_STRING !== undefined ? { typeMapping: { [RESP_TYPES.BLOB_STRING]: Buffer } } : undefined
  const tls = tlsOptions(profile)
  const client = createClient({
    socket: {
      host: profile.host.replace(/^\[|\]$/g, ''),
      port: profile.port,
      connectTimeout: o.timeoutMs,
      reconnectStrategy: false,
      ...(tls !== null ? { tls: true, ...tls } : {})
    },
    ...(profile.user !== '' ? { username: profile.user } : {}),
    ...(password !== undefined ? { password } : {}),
    database: Number(profile.database),
    disableOfflineQueue: true
  })
  // A dropped connection emits 'error': without a listener Node would end the plugin's process
  client.on?.('error', () => {})
  try {
    await client.connect()
  } catch (e) {
    throw failure(e, password)
  }
  let server = 'Redis'
  try {
    const info = String(await client.sendCommand(['INFO', 'server']))
    const v = /redis_version:([^\r\n]+)/.exec(info)
    if (v) server = `Redis ${v[1].trim()}`
  } catch {
    // INFO can be renamed or refused by an ACL: the version is left out
  }

  return {
    kind: /** @type {const} */ ('redis'),
    server,
    tls: /** @type {'verified' | 'off'} */ (tls !== null ? 'verified' : 'off'),
    /**
     * @param {string} name
     * @param {string[]} args
     */
    async call(name, args) {
      if (!COMMANDS.has(name)) throw new Error(`${name} is not a command Database Explorer sends`)
      try {
        return await client.sendCommand([name, ...args], asBytes)
      } catch (e) {
        throw failure(e, password)
      }
    },
    /** Whether node-redis can still send on this connection: false once its socket closed. */
    alive() {
      return client.isReady !== false
    },
    /** PING, the one command sent besides the reads, to ask whether the server still answers. */
    async ping() {
      try {
        await client.sendCommand(['PING'])
      } catch (e) {
        throw failure(e, password)
      }
    },
    async close() {
      await Promise.resolve(client.close()).catch(() => client.destroy())
    }
  }
}
