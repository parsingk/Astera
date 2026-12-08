// @ts-check
// Connection profiles (PE-05). The panel keeps them (per project, in its storage) and sends one with each request; the
// Host code checks every field before it connects. TLS is verified by default for a host that is not this computer and
// off for one that is; verification is never turned off: `off` means no TLS. The password is never part of a profile:
// the plugin's own secret store keeps it under secretName(id).
import net from 'node:net'

const ID = /^[a-z0-9]{8,32}$/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/
const NAME_MAX = 80
const HOST_MAX = 253
const FIELD_MAX = 128
// A profile goes with every message, within Astera's 64 KiB: a CA of 16 KiB holds a chain of several certificates
const CA_MAX = 16_384
const KINDS = ['mysql', 'postgres', 'redis']

/**
 * @typedef {object} Profile
 * @property {string} id
 * @property {string} name
 * @property {'mysql' | 'postgres' | 'redis'} kind
 * @property {string} host
 * @property {number} port
 * @property {string | number} database a name for MySQL and PostgreSQL (may be empty), a number 0 to 15 for Redis
 * @property {string} user may be empty (Redis without ACL users)
 * @property {'verify' | 'off'} tls
 * @property {string} [ca] PEM text of the certificate authority to trust, for `verify`
 * @property {boolean} production
 */

/** @param {unknown} x @returns {x is Record<string, unknown>} */
const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x)
/** @param {string} detail */
const bad = (detail) => /** @type {const} */ ({ ok: false, detail })

/** @param {string} id */
export const isProfileId = (id) => typeof id === 'string' && ID.test(id)

/**
 * The profile with only the fields it may hold, or which field is wrong.
 * @param {unknown} p
 * @returns {{ ok: true, profile: Profile } | { ok: false, detail: string }}
 */
export function checkProfile(p) {
  if (!isObject(p)) return bad('a profile is an object')
  if (!isProfileId(/** @type {string} */ (p.id))) return bad('the profile id is 8 to 32 lowercase letters and digits')
  if (typeof p.name !== 'string' || p.name.trim() === '' || p.name.length > NAME_MAX || CONTROL.test(p.name)) return bad(`the name is text of 1 to ${NAME_MAX} characters`)
  if (typeof p.kind !== 'string' || !KINDS.includes(p.kind)) return bad('the kind is mysql, postgres or redis')
  if (typeof p.host !== 'string' || p.host === '' || p.host.length > HOST_MAX || /\s/.test(p.host) || CONTROL.test(p.host)) return bad(`the host is 1 to ${HOST_MAX} characters with no space`)
  if (typeof p.port !== 'number' || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535) return bad('the port is a number from 1 to 65535')
  if (p.kind === 'redis') {
    if (typeof p.database !== 'number' || !Number.isInteger(p.database) || p.database < 0 || p.database > 15) return bad('a Redis database is a number from 0 to 15')
  } else if (typeof p.database !== 'string' || p.database.length > FIELD_MAX || CONTROL.test(p.database)) return bad(`the database is a name of at most ${FIELD_MAX} characters`)
  if (typeof p.user !== 'string' || p.user.length > FIELD_MAX || CONTROL.test(p.user)) return bad(`the user is at most ${FIELD_MAX} characters`)
  if (p.tls !== 'verify' && p.tls !== 'off') return bad('tls is verify or off')
  // mysql2 checks a certificate against a host name only (for an IP address Node falls back to "localhost"), and a check
  // after the handshake would come after the password was sent
  if (p.kind === 'mysql' && p.tls === 'verify' && net.isIP(p.host.replace(/^\[|\]$/g, '')) !== 0)
    return bad("MySQL checks a certificate against the server's name: use its name rather than an IP address, or tls off")
  if (p.ca !== undefined && (typeof p.ca !== 'string' || p.ca.length > CA_MAX || !p.ca.includes('-----BEGIN CERTIFICATE-----')))
    return bad(`the ca is a PEM certificate of at most ${CA_MAX} characters`)
  if (typeof p.production !== 'boolean') return bad('production is true or false')
  /** @type {Profile} */
  const profile = {
    id: /** @type {string} */ (p.id),
    name: p.name,
    kind: /** @type {Profile['kind']} */ (p.kind),
    host: p.host,
    port: p.port,
    database: /** @type {string | number} */ (p.database),
    user: p.user,
    tls: p.tls,
    ...(typeof p.ca === 'string' ? { ca: p.ca } : {}),
    production: p.production
  }
  return { ok: true, profile }
}

/** @param {string} host */
export function isLoopback(host) {
  const h = host.toLowerCase()
  return h === 'localhost' || h === '::1' || h === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
}

/** @param {string} host */
export const defaultTls = (host) => (isLoopback(host) ? 'off' : 'verify')

/**
 * The TLS options a driver gets: null for `off`; for `verify`, the chain and the host name checked (the name only when
 * the host is not an IP address, as Node checks it), with the profile's CA when it has one.
 * @param {Profile} profile
 * @returns {null | { rejectUnauthorized: true, servername?: string, ca?: string }}
 */
export function tlsOptions(profile) {
  if (profile.tls === 'off') return null
  const host = profile.host.replace(/^\[|\]$/g, '')
  return { rejectUnauthorized: true, ...(net.isIP(host) === 0 ? { servername: host } : {}), ...(profile.ca !== undefined ? { ca: profile.ca } : {}) }
}

/** @param {string} id */
export const secretName = (id) => `pw.${id}`

/**
 * What a connection depends on: every field but the name, so a changed profile is connected again.
 * @param {Profile} p
 */
export const fingerprint = (p) => JSON.stringify([p.kind, p.host, p.port, p.database, p.user, p.tls, p.ca ?? '', p.production])
