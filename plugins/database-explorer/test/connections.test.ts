// Connections (PE-05): one per profile, reused, opened again when the profile changed, closed after 5 minutes unused
// and all at once when the plugin stops; a driver's error never carries the password.
import { describe, it, expect } from 'vitest'
import { fakeDriver } from './fakeDrivers'

const { createConnections, IDLE_MS } = await import('../lib/connections.mjs')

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

describe('connections', () => {
  it('opens one connection per profile with its password, and reuses it', async () => {
    const { c, driver } = rig()
    const [a, b] = await Promise.all([c.get(profile), c.get(profile)])
    expect(a).toBe(b)
    expect(await c.get({ ...profile, name: 'Renamed' })).toBe(a)
    expect(driver.opened.length).toBe(1)
    expect(driver.opened[0].password).toBe('hunter2')
  })

  it('opens a connection again when its profile changed', async () => {
    const { c, driver } = rig()
    await c.get(profile)
    await c.get({ ...profile, database: 'other' })
    expect(driver.opened.length).toBe(2)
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
    await c.dropAll()
    expect(driver.opened[1].closed).toBe(true)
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
