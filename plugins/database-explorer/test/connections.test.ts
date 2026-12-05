// Connections (PE-05): each statement, schema read and transaction holds a connection of its own (at most four a profile,
// a fifth waiting for one), a released one reused, a write's closed after it; opened again when the profile changed,
// closed after 5 minutes unused and all at once when the plugin stops; a driver's error never carries the password.
import { describe, it, expect } from 'vitest'
import { fakeDriver } from './fakeDrivers'

const { createConnections, IDLE_MS, PER_PROFILE } = await import('../lib/connections.mjs')

const profile = { id: 'abcd1234', name: 'Local', kind: 'mysql', host: '127.0.0.1', port: 3306, database: 'shop', user: 'reader', tls: 'off', production: false }

function rig(driver = fakeDriver('mysql')) {
  let clock = 0
  const ticks: Array<() => void> = []
  const secrets = { get: async (n: string) => (n === 'pw.abcd1234' ? 'hunter2' : undefined), set: async () => {}, delete: async () => {} }
  const c = createConnections({
    drivers: { mysql: driver, postgres: fakeDriver('postgres'), redis: fakeDriver('redis') },
    secrets,
    now: () => clock,
    setInterval: ((fn: () => void) => {
      ticks.push(fn)
      return ticks.length
    }) as unknown as typeof setInterval,
    clearInterval: (() => {}) as unknown as typeof clearInterval
  })
  const advance = async (ms: number) => {
    clock += ms
    for (const fn of ticks) fn()
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }
  return { c, driver, advance }
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('connections', () => {
  it('opens a connection with the profile’s password, and reuses it once released', async () => {
    const { c, driver } = rig()
    const a = await c.get(profile)
    expect(await c.get({ ...profile, name: 'Renamed' })).toBe(a)
    expect(driver.opened.length).toBe(1)
    expect(driver.opened[0].password).toBe('hunter2')
  })

  // The real run: a read during an open transaction ran inside it on the one shared connection and rolled it back
  it('gives each holder a connection of its own', async () => {
    const { c, driver } = rig()
    const [a, b] = await Promise.all([c.acquire(profile), c.acquire(profile)])
    expect(a.conn).not.toBe(b.conn)
    expect(driver.opened.length).toBe(2)
    a.release()
    const again = await c.acquire(profile)
    expect(again.conn).toBe(a.conn)
    expect(driver.opened.length).toBe(2)
  })

  it('makes a holder past four wait for a connection released', async () => {
    const { c, driver } = rig()
    const held = await Promise.all(Array.from({ length: PER_PROFILE }, () => c.acquire(profile)))
    let fifth: { conn: unknown } | null = null
    void c.acquire(profile).then((h) => (fifth = h))
    await settle()
    expect(fifth).toBeNull()
    expect(driver.opened.length).toBe(PER_PROFILE)
    held[2].release()
    await settle()
    expect(fifth!.conn).toBe(held[2].conn)
    expect(driver.opened.length).toBe(PER_PROFILE)
  })

  // Final review I4: a connection the server dropped went back to the pool, and every later statement failed on it
  it('closes a kept connection that is no longer alive rather than handing it out', async () => {
    const { c, driver } = rig()
    const h = await c.acquire(profile)
    h.release()
    driver.opened[0].dead = true
    const next = await c.acquire(profile)
    expect(next.conn).not.toBe(h.conn)
    expect(driver.opened[0].closed).toBe(true)
    expect(driver.opened.length).toBe(2)
  })

  it('closes a discarded connection rather than reusing it', async () => {
    const { c, driver } = rig()
    const h = await c.acquire(profile)
    h.discard()
    h.release()
    await settle()
    expect(driver.opened[0].closed).toBe(true)
    const next = await c.acquire(profile)
    expect(next.conn).not.toBe(h.conn)
    expect(driver.opened.length).toBe(2)
  })

  it('opens a connection again when its profile changed, closing the old one once it is free', async () => {
    const { c, driver } = rig()
    const held = await c.acquire(profile)
    await c.get({ ...profile, database: 'other' })
    expect(driver.opened.length).toBe(2)
    expect(driver.opened[0].closed).toBe(false)
    held.release()
    await settle()
    expect(driver.opened[0].closed).toBe(true)
  })

  it('closes a connection unused for 5 minutes, and every one when the plugin stops', async () => {
    const { c, driver, advance } = rig()
    await c.get(profile)
    await advance(IDLE_MS - 1000)
    expect(driver.opened[0].closed).toBe(false)
    await advance(61_000)
    expect(driver.opened[0].closed).toBe(true)
    await c.get(profile)
    await Promise.all([c.acquire(profile), c.acquire(profile)])
    await c.dropAll()
    await settle()
    expect(driver.opened.length).toBe(3)
    expect(driver.opened.every((o) => o.closed)).toBe(true)
  })

  // A statement may run 5 minutes and a write transaction waits for the person: the idle sweep never closes one in use
  it('never closes a connection held by a statement or a transaction', async () => {
    const { c, driver, advance } = rig()
    const held = await c.acquire(profile)
    await advance(IDLE_MS * 3)
    expect(driver.opened[0].closed).toBe(false)
    held.release()
    held.release()
    await advance(IDLE_MS + 61_000)
    expect(driver.opened[0].closed).toBe(true)
  })

  it('removes the password from a driver’s error', async () => {
    const { c } = rig(fakeDriver('mysql', { openError: "Access denied for user 'reader' (using password: hunter2) at reader:hunter2@127.0.0.1" }))
    const err = await c.get(profile).then(
      () => null,
      (e: Error) => e
    )
    expect(err?.message).toMatch(/Access denied/)
    expect(err?.message).not.toContain('hunter2')
    // A failed open is not kept: the next get tries again
    await expect(c.get(profile)).rejects.toThrow()
  })
})
