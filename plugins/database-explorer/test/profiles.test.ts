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

  it('makes a new profile with the kind’s port and TLS by the host', () => {
    const p = profiles.newProfile('postgres', () => 'abcd1234')
    expect(p).toEqual({ id: 'abcd1234', name: '', kind: 'postgres', host: 'localhost', port: 5432, database: '', user: '', tls: 'off', production: false })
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
})
