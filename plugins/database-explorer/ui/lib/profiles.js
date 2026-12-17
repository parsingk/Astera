// The panel's connection profiles (PE-05): kept per project in the panel's storage (the project the panel was opened in,
// so one project's connections never show in another's), checked in the form as the Host code checks them (lib/profile.mjs),
// TLS's default by the host, and the last statements run per profile. A classic script with no DOM: tested in Node.
'use strict'
;(() => {
  const ID = /^[a-z0-9]{8,32}$/
  // eslint-disable-next-line no-control-regex
  const CONTROL = /[\u0000-\u001f\u007f]/
  const HISTORY_KEPT = 50
  const PORTS = { mysql: 3306, postgres: 5432, redis: 6379 }

  function fnv1a32(text) {
    let h = 0x811c9dc5
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 0x01000193) >>> 0
    }
    return h.toString(16).padStart(8, '0')
  }

  /** The project a panel's storage is kept under: 'none' with no project; a Windows path read in any case. */
  function projectKey(root) {
    if (typeof root !== 'string' || root === '') return 'none'
    return `p${fnv1a32(/^[A-Za-z]:\\/.test(root) ? root.toLowerCase() : root)}`
  }

  /** The storage keys of a project; ids are short, so every key stays under 128 characters. */
  const keys = (project) => ({ profiles: `p:${project}`, queries: `q:${project}`, history: (profileId) => `h:${project}:${profileId}` })

  /** A new profile's id: 16 hex digits. */
  const newId = (random) => Array.from(random(8), (b) => b.toString(16).padStart(2, '0')).join('')

  const isLoopback = (host) => {
    const h = String(host).toLowerCase()
    return h === 'localhost' || h === '::1' || h === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  }
  const defaultTls = (host) => (isLoopback(host) ? 'off' : 'verify')
  /** An IPv4 address, or an IPv6 one (any host with a colon: a name never has one), with or without brackets. */
  const isIpAddress = (host) => {
    const h = String(host).replace(/^\[|\]$/g, '')
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':')
  }
  const defaultPort = (kind) => PORTS[kind] ?? 3306

  function newProfile(kind, makeId) {
    return { id: makeId(), name: '', kind, host: 'localhost', port: defaultPort(kind), database: kind === 'redis' ? 0 : '', user: '', tls: defaultTls('localhost'), production: false, agents: false }
  }

  /** The form's profile checked as the Host code checks it: the first field that is wrong. */
  function validate(p) {
    const bad = (field) => ({ ok: false, field })
    if (p === null || typeof p !== 'object') return bad('kind')
    if (typeof p.id !== 'string' || !ID.test(p.id)) return bad('id')
    if (typeof p.name !== 'string' || p.name.trim() === '' || p.name.length > 80 || CONTROL.test(p.name)) return bad('name')
    if (!['mysql', 'postgres', 'redis'].includes(p.kind)) return bad('kind')
    if (typeof p.host !== 'string' || p.host === '' || p.host.length > 253 || /\s/.test(p.host) || CONTROL.test(p.host)) return bad('host')
    if (typeof p.port !== 'number' || !Number.isInteger(p.port) || p.port < 1 || p.port > 65535) return bad('port')
    if (p.kind === 'redis') {
      if (typeof p.database !== 'number' || !Number.isInteger(p.database) || p.database < 0 || p.database > 15) return bad('database')
    } else if (typeof p.database !== 'string' || p.database.length > 128 || CONTROL.test(p.database)) return bad('database')
    if (typeof p.user !== 'string' || p.user.length > 128 || CONTROL.test(p.user)) return bad('user')
    if (p.tls !== 'verify' && p.tls !== 'off') return bad('tls')
    // As the Host refuses it (lib/profile.mjs): MySQL's check of a certificate needs the server's name
    if (p.kind === 'mysql' && p.tls === 'verify' && isIpAddress(p.host)) return bad('tlsIp')
    if (p.ca !== undefined && (typeof p.ca !== 'string' || p.ca.length > 16384 || !p.ca.includes('-----BEGIN CERTIFICATE-----'))) return bad('ca')
    if (typeof p.production !== 'boolean') return bad('production')
    // Allow AI agents (plugin agent tools design §4): absent is off
    if (p.agents !== undefined && typeof p.agents !== 'boolean') return bad('agents')
    return { ok: true }
  }

  /** The profile with Allow AI agents as asked, never on for a production connection (plugin agent tools design §4). */
  const withAgents = (p, on) => ({ ...p, agents: on === true && p.production !== true })

  /** The profiles kept in storage: only the ones that are profiles. */
  function readProfiles(value) {
    return Array.isArray(value) ? value.filter((p) => validate(p).ok) : []
  }

  /** The history with `sql` added: newest first, a repeat moved to the top, at most 50. */
  function historyAfterAdd(list, sql) {
    const s = typeof sql === 'string' ? sql.trim() : ''
    if (s === '') return list
    return [s, ...(Array.isArray(list) ? list.filter((x) => x !== s) : [])].slice(0, HISTORY_KEPT)
  }

  /** `list` (the one kept now, read again before a change: the sidebar and a tab may both have changed it) with `p` in
   *  its place, or added at the end. */
  const upsert = (list, p) => (list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p])
  /** `list` without the profile `id`. */
  const without = (list, id) => list.filter((x) => x.id !== id)

  /** The database the panel opens for a profile: its own for MySQL, `public` for PostgreSQL, when the server lists it; none for Redis. */
  function databaseToOpen(kind, profileDatabase, names) {
    const wanted = kind === 'postgres' ? 'public' : kind === 'mysql' ? profileDatabase : null
    return wanted !== null && names.includes(wanted) ? wanted : null
  }

  /** Whether a save reconnects: only the connection picked for editing, and only while it is connected. */
  const reconnectsAfterSave = (current, connected, savedId) => current !== null && connected === true && current.id === savedId

  ;(globalThis.databaseExplorer ??= {}).profiles = { projectKey, keys, newId, isLoopback, defaultTls, defaultPort, newProfile, validate, withAgents, readProfiles, historyAfterAdd, upsert, without, databaseToOpen, reconnectsAfterSave }
})()
