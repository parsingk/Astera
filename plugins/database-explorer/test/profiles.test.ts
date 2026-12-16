// The panel's connection profiles (PE-05): kept per project in the panel's storage, checked in the form as the Host code
// checks them, TLS's default by the host, and a history of statements per profile.
import { describe, it, expect } from 'vitest'
import { loadUi } from './loadUi'

const { profiles } = loadUi(['lib/profiles.js'])

describe('the panel’s profiles', () => {
  it('keeps each project’s profiles apart, in short keys', () => {
    expect(profiles.projectKey(null)).toBe('none')
    expect(profiles.projectKey('C:\\Work\\A')).toBe(profiles.projectKey('c:\\work\\a'))
    expect(profiles.projectKey('C:\\Work\\A')).not.toBe(profiles.projectKey('C:\\Work\\B'))
    const k = profiles.keys(profiles.projectKey('x'.repeat(2000)))
    expect(k.profiles.length).toBeLessThanOrEqual(128)
    expect(k.history('abcd1234abcd1234abcd1234abcd1234').length).toBeLessThanOrEqual(128)
  })

  // Plugin agent tools design §4: absent is off, and a production connection is never allowed for agents
  it('keeps agents only on a non-production profile', () => {
    const p = { ...profiles.newProfile('mysql', () => 'abcd1234'), name: 'a' }
    expect(p.agents).toBe(false)
    expect(profiles.validate({ ...p, agents: true })).toEqual({ ok: true })
    const { agents: _agents, ...old } = p
    expect(profiles.validate(old)).toEqual({ ok: true })
    expect(profiles.validate({ ...p, agents: 'yes' })).toEqual({ ok: false, field: 'agents' })
    expect(profiles.withAgents({ ...p, production: false }, true).agents).toBe(true)
    expect(profiles.withAgents({ ...p, production: true }, true).agents).toBe(false)
    expect(profiles.withAgents({ ...p, production: false }, false).agents).toBe(false)
  })

  it('makes a new profile with the kind’s port and TLS by the host', () => {
    const p = profiles.newProfile('postgres', () => 'abcd1234')
    expect(p).toEqual({ id: 'abcd1234', name: '', kind: 'postgres', host: 'localhost', port: 5432, database: '', user: '', tls: 'off', production: false, agents: false })
    expect(profiles.newProfile('redis', () => 'abcd1234')).toMatchObject({ port: 6379, database: 0 })
    expect(profiles.defaultPort('mysql')).toBe(3306)
    expect(profiles.defaultTls('db.example.com')).toBe('verify')
    expect(profiles.defaultTls('127.0.0.1')).toBe('off')
  })

  it('validates the form as the Host does', () => {
    const ok = { ...profiles.newProfile('mysql', () => 'abcd1234'), name: 'Local' }
    expect(profiles.validate(ok)).toEqual({ ok: true })
    expect(profiles.validate({ ...ok, name: '' })).toMatchObject({ ok: false, field: 'name' })
    expect(profiles.validate({ ...ok, host: 'a b' })).toMatchObject({ ok: false, field: 'host' })
    expect(profiles.validate({ ...ok, port: 0 })).toMatchObject({ ok: false, field: 'port' })
    expect(profiles.validate({ ...ok, kind: 'redis', database: 16 })).toMatchObject({ ok: false, field: 'database' })
    expect(profiles.validate({ ...ok, user: 'u'.repeat(129) })).toMatchObject({ ok: false, field: 'user' })
    expect(profiles.validate({ ...ok, ca: 'nope' })).toMatchObject({ ok: false, field: 'ca' })
    for (const host of ['10.0.0.5', '127.0.0.1', '::1', '[::1]', '2001:db8::1'])
      expect(profiles.validate({ ...ok, host, tls: 'verify' }), host).toMatchObject({ ok: false, field: 'tlsIp' })
    for (const change of [{ host: 'db.example.com', tls: 'verify' }, { host: '10.0.0.5', tls: 'off' }, { kind: 'postgres', host: '10.0.0.5', tls: 'verify' }])
      expect(profiles.validate({ ...ok, ...change }), JSON.stringify(change)).toEqual({ ok: true })
  })

  // Final review M9: the sidebar and the tab each wrote their own list, losing the other's edit
  it('changes one profile in the list kept now, leaving the others', () => {
    const ok = { ...profiles.newProfile('mysql', () => 'aaaaaaaa'), name: 'A' }
    const b = { ...ok, id: 'bbbbbbbb', name: 'B' }
    expect(profiles.upsert([ok], b)).toEqual([ok, b])
    expect(profiles.upsert([ok, b], { ...ok, name: 'A2' })).toEqual([{ ...ok, name: 'A2' }, b])
    expect(profiles.without([ok, b], 'aaaaaaaa')).toEqual([b])
  })

  // Final review M11: a CA near 64 KiB made every call carrying its profile too large to send
  it('takes a CA of at most 16 KiB', () => {
    const ok = { ...profiles.newProfile('mysql', () => 'aaaaaaaa'), name: 'A', host: 'db.example.com', tls: 'verify' }
    const pem = '-----BEGIN CERTIFICATE-----\n'
    expect(profiles.validate({ ...ok, ca: pem + 'x'.repeat(16_000) })).toEqual({ ok: true })
    expect(profiles.validate({ ...ok, ca: pem + 'x'.repeat(17_000) })).toMatchObject({ ok: false, field: 'ca' })
  })

  it('keeps 50 statements, a repeat moved to the top', () => {
    let list: string[] = []
    for (let i = 0; i < 60; i++) list = profiles.historyAfterAdd(list, `SELECT ${i}`)
    expect(list.length).toBe(50)
    expect(list[0]).toBe('SELECT 59')
    list = profiles.historyAfterAdd(list, 'SELECT 30')
    expect(list[0]).toBe('SELECT 30')
    expect(list.filter((s: string) => s === 'SELECT 30').length).toBe(1)
    expect(profiles.historyAfterAdd(list, '   ')).toEqual(list)
  })

  it('reads a list kept in storage, dropping what is not a profile', () => {
    const good = { ...profiles.newProfile('mysql', () => 'abcd1234'), name: 'A' }
    expect(profiles.readProfiles([good, { id: 'x' }, null, 'y'])).toEqual([good])
    expect(profiles.readProfiles(undefined)).toEqual([])
    expect(profiles.newId(() => new Uint8Array(8).fill(171))).toBe('abababababababab')
  })

  it('opens the profile’s database for MySQL and public for PostgreSQL, only when listed', () => {
    expect(profiles.databaseToOpen('mysql', 'shop', ['analytics', 'shop'])).toBe('shop')
    expect(profiles.databaseToOpen('mysql', 'gone', ['shop'])).toBeNull()
    expect(profiles.databaseToOpen('mysql', '', ['shop'])).toBeNull()
    expect(profiles.databaseToOpen('postgres', 'appdb', ['audit', 'public'])).toBe('public')
    expect(profiles.databaseToOpen('postgres', 'appdb', ['audit'])).toBeNull()
    expect(profiles.databaseToOpen('redis', 0, [])).toBeNull()
  })

  it('reconnects after a save only for the connection picked and connected', () => {
    expect(profiles.reconnectsAfterSave({ id: 'a' }, true, 'a')).toBe(true)
    expect(profiles.reconnectsAfterSave({ id: 'a' }, false, 'a')).toBe(false)
    expect(profiles.reconnectsAfterSave({ id: 'a' }, true, 'b')).toBe(false)
    expect(profiles.reconnectsAfterSave(null, false, 'b')).toBe(false)
  })
})
