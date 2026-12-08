// Connection profiles (PE-05): what a profile holds and how each field is checked, TLS verified by default for any host
// that is not this computer and off for one that is, and the names the password and a profile's identity go by.
import { describe, it, expect } from 'vitest'

const { checkProfile, isLoopback, defaultTls, tlsOptions, secretName, fingerprint } = await import('../lib/profile.mjs')

const base = { id: 'abcd1234', name: 'Local MySQL', kind: 'mysql', host: '127.0.0.1', port: 3306, database: 'shop', user: 'reader', tls: 'off', production: false }
const CA = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n'

describe('a connection profile', () => {
  it('keeps a valid profile, without a field it does not know', () => {
    const r = checkProfile({ ...base, extra: 'x', password: 'hunter2' })
    expect(r).toEqual({ ok: true, profile: base })
    expect(checkProfile({ ...base, kind: 'redis', database: 3, user: '', ca: CA, tls: 'verify' })).toMatchObject({ ok: true, profile: { kind: 'redis', database: 3, ca: CA } })
  })

  it('refuses each field out of its rule, saying which', () => {
    const bad: Array<[object, RegExp]> = [
      [{ id: 'ABC' }, /id/],
      [{ id: 'a'.repeat(33) }, /id/],
      [{ name: '' }, /name/],
      [{ kind: 'oracle' }, /kind/],
      [{ host: '' }, /host/],
      [{ host: 'db host' }, /host/],
      [{ host: 'h'.repeat(254) }, /host/],
      [{ port: 0 }, /port/],
      [{ port: 70000 }, /port/],
      [{ port: '3306' }, /port/],
      [{ database: 'd'.repeat(129) }, /database/],
      [{ kind: 'redis', database: 16 }, /database/],
      [{ kind: 'redis', database: 'shop' }, /database/],
      [{ kind: 'mysql', database: 3 }, /database/],
      [{ user: 'u'.repeat(129) }, /user/],
      [{ tls: 'skip-verify' }, /tls/],
      [{ ca: 'not a certificate' }, /ca/],
      [{ ca: CA + 'x'.repeat(70_000) }, /ca/],
      // Final review M11: at most 16 KiB, so a profile always fits a message
      [{ ca: CA + 'x'.repeat(17_000) }, /ca/],
      [{ production: 'no' }, /production/]
    ]
    for (const [change, field] of bad) {
      const r = checkProfile({ ...base, ...change })
      expect(r.ok, JSON.stringify(change)).toBe(false)
      expect(r.ok ? '' : r.detail, JSON.stringify(change)).toMatch(field)
    }
    expect(checkProfile(null)).toMatchObject({ ok: false })
  })

  // mysql2 checks a certificate against a name only: for an IP address Node falls back to "localhost" (the real run), and
  // checking after the handshake would be after the password went
  it('refuses MySQL TLS verify to an IP address, naming the way out', () => {
    for (const host of ['10.0.0.5', '127.0.0.1', '::1', '[::1]', '2001:db8::1']) {
      const r = checkProfile({ ...base, host, tls: 'verify' })
      expect(r.ok, host).toBe(false)
      expect(r.ok ? '' : r.detail, host).toMatch(/server's name/)
    }
    for (const change of [{ host: 'db.example.com', tls: 'verify' }, { host: '10.0.0.5', tls: 'off' }, { kind: 'postgres', host: '10.0.0.5', tls: 'verify' }, { kind: 'redis', database: 0, host: '10.0.0.5', tls: 'verify' }])
      expect(checkProfile({ ...base, ...change }).ok, JSON.stringify(change)).toBe(true)
  })

  it('verifies TLS by default off this computer', () => {
    for (const h of ['localhost', 'LOCALHOST', '127.0.0.1', '127.9.8.7', '::1', '[::1]']) {
      expect(isLoopback(h), h).toBe(true)
      expect(defaultTls(h), h).toBe('off')
    }
    for (const h of ['db.example.com', '10.0.0.5', '192.168.0.2', '127.0.0.1.example.com']) {
      expect(isLoopback(h), h).toBe(false)
      expect(defaultTls(h), h).toBe('verify')
    }
    expect(tlsOptions({ ...base, host: 'db.example.com', tls: 'verify' })).toEqual({ rejectUnauthorized: true, servername: 'db.example.com' })
    expect(tlsOptions({ ...base, host: '10.0.0.5', tls: 'verify', ca: CA })).toEqual({ rejectUnauthorized: true, ca: CA })
    expect(tlsOptions({ ...base, tls: 'off' })).toBeNull()
  })

  it('names the secret and the profile’s identity', () => {
    expect(secretName('abcd1234')).toBe('pw.abcd1234')
    const f = fingerprint(base)
    expect(fingerprint({ ...base, name: 'Renamed' })).toBe(f)
    for (const change of [{ host: '127.0.0.2' }, { port: 3307 }, { database: 'x' }, { user: 'writer' }, { tls: 'verify' }, { ca: CA }, { production: true }])
      expect(fingerprint({ ...base, ...change }), JSON.stringify(change)).not.toBe(f)
  })
})
