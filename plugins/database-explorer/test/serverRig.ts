// A message server with fake drivers, fake time and the secret `hunter2` for PROFILE, for the server's and the writes'
// tests: `advance` moves the clock a second at a time, running every interval and every timer that is due.
import { fakeDriver, type Script } from './fakeDrivers'

const { createServer } = await import('../lib/server.mjs')

export const VIEW = 'view0123456789ab'
export const PROFILE = { id: 'abcd1234', name: 'Local', kind: 'mysql', host: '127.0.0.1', port: 3306, database: 'shop', user: 'writer', tls: 'off', production: false }

export function serverRig(o: { script?: Script } = {}) {
  let clock = 0
  let ids = 0
  const intervals: Array<() => void> = []
  const timeouts = new Map<number, { at: number; fn: () => void }>()
  let timeoutIds = 0
  const posted: Array<Record<string, any>> = []
  const driver = fakeDriver('mysql', { script: o.script })
  const pgDriver = fakeDriver('postgres', { script: o.script })
  const s = createServer({
    version: '0.1.0',
    hostname: 'pc',
    platform: 'win32',
    now: () => clock,
    post: async (m: Record<string, any>) => void posted.push(m),
    secrets: { get: async (n: string) => (n === 'pw.abcd1234' ? 'hunter2' : undefined), set: async () => {}, delete: async () => {} },
    drivers: { mysql: driver, postgres: pgDriver, redis: fakeDriver('redis') },
    newId: () => `id-${++ids}`,
    setInterval: ((fn: () => void) => {
      intervals.push(fn)
      return intervals.length
    }) as unknown as typeof setInterval,
    clearInterval: (() => {}) as unknown as typeof clearInterval,
    setTimeout: ((fn: () => void, ms: number) => {
      const id = ++timeoutIds
      timeouts.set(id, { at: clock + ms, fn })
      return id
    }) as unknown as typeof setTimeout,
    clearTimeout: ((id: number) => void timeouts.delete(id)) as unknown as typeof clearTimeout
  })
  const ask = (m: unknown) => s.handle(m, { panel: 'explorer' }) as Promise<Record<string, any>>
  const settle = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve()
  }
  const advance = async (ms: number) => {
    for (let t = 0; t < ms; t += 1000) {
      clock += 1000
      for (const [id, x] of [...timeouts])
        if (x.at <= clock) {
          timeouts.delete(id)
          x.fn()
        }
      for (const fn of [...intervals]) fn()
      await settle()
    }
  }
  /** The calls the connection of `which` driver got, by what they were. */
  const calls = (which = driver) => which.opened.flatMap((c) => c.calls)
  return { s, ask, posted, settle, advance, driver, pgDriver, calls }
}
