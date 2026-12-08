// A message server with fake drivers, fake time and the secret `hunter2` for PROFILE, for the server's and the writes'
// tests: `advance` moves the clock a second at a time, running every interval and every timer that is due. `store` is
// the plugin's storage (ctx.storage, the panel's own) and `tool` an agent's call of one of its tools. Each rig keeps
// its import records in a folder of its own under one temporary folder, removed when the test process ends; a rig given
// another rig's `importsDir` is that plugin started again.
import { mkdirSync, mkdtempSync, promises as fsp, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fakeDriver, type FakeOptions } from './fakeDrivers'

const { createServer } = await import('../lib/server.mjs')

export const VIEW = 'view0123456789ab'
export const PROFILE = { id: 'abcd1234', name: 'Local', kind: 'mysql', host: '127.0.0.1', port: 3306, database: 'shop', user: 'writer', tls: 'off', production: false }

let records: string | null = null
let rigs = 0
/** A new folder for one rig's import records. */
function recordsDir(): string {
  if (records === null) {
    const made = mkdtempSync(path.join(os.tmpdir(), 'dbx-rig-'))
    records = made
    process.once('exit', () => rmSync(made, { recursive: true, force: true }))
  }
  const dir = path.join(records, `rig-${++rigs}`)
  mkdirSync(dir)
  return dir
}

export function serverRig(
  o: Omit<FakeOptions, 'openError' | 'redis'> & { importsDir?: string; fs?: typeof fsp; storage?: Record<string, unknown>; redis?: FakeOptions['redis'] } = {}
) {
  const importsDir = o.importsDir ?? recordsDir()
  let clock = 0
  let ids = 0
  const intervals: Array<() => void> = []
  const timeouts = new Map<number, { at: number; fn: () => void }>()
  let timeoutIds = 0
  const posted: Array<Record<string, any>> = []
  const driver = fakeDriver('mysql', o)
  const pgDriver = fakeDriver('postgres', o)
  const redisDriver = fakeDriver('redis', o.redis ? { redis: o.redis } : {})
  const store: Record<string, unknown> = { ...o.storage }
  const storage = {
    get: async (k: string) => store[k],
    set: async (k: string, v: unknown) => void (store[k] = v),
    delete: async (k: string) => void delete store[k],
    keys: async () => Object.keys(store)
  }
  const s = createServer({
    version: '0.1.0',
    hostname: 'pc',
    platform: 'win32',
    now: () => clock,
    post: async (m: Record<string, any>) => void posted.push(m),
    secrets: { get: async (n: string) => (n === 'pw.abcd1234' ? 'hunter2' : undefined), set: async () => {}, delete: async () => {} },
    drivers: { mysql: driver, postgres: pgDriver, redis: redisDriver },
    storage,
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
    clearTimeout: ((id: number) => void timeouts.delete(id)) as unknown as typeof clearTimeout,
    importsDir,
    fs: o.fs ?? fsp
  })
  const ask = (m: unknown) => s.handle(m, { panel: 'explorer' }) as Promise<Record<string, any>>
  const tool = (name: string, input: Record<string, unknown>, call: Record<string, unknown>) => s.callTool(name, input, call) as Promise<Record<string, any>>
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
  return { s, ask, tool, posted, settle, advance, driver, pgDriver, redisDriver, calls, importsDir, store }
}
