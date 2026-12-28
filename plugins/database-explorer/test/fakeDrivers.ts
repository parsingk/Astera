// Stand-ins for lib/drivers/*.mjs: a driver whose `open` answers a connection that records every call and answers what
// the test scripted, cut as a real one cuts it. No real driver is loaded in the suite (the root suite runs before the
// plugin's own npm ci).
import { cutRows } from '../lib/drivers/common.mjs'

export type Call = { what: string; sql?: string; o?: Record<string, unknown>; name?: string; args?: string[] }
/** 'hang' waits until cancelled and then fails; 'hang-ok' waits until cancelled and then answers, as MySQL's SLEEP does. */
export type Script = (sql: string, o: Record<string, unknown>) => { columns?: string[]; rows?: unknown[][]; affectedRows?: number | null; cut?: boolean } | Promise<never> | 'hang' | 'hang-ok'

/** `dead` marks a connection its driver knows is gone (alive() false, ping() refused), `silent` one gone without its
 *  driver knowing (alive() true, ping() refused); `wait` holds a commit or a
 *  rollback until the test lets it go; `rollbackPartial` answers a rollback as MySQL does when a table kept its change. */
export type FakeOptions = {
  script?: Script
  openError?: string
  redis?: (name: string, args: string[]) => unknown
  rollbackPartial?: boolean
  wait?: { commit?: () => Promise<void>; rollback?: () => Promise<void> }
}

export function fakeDriver(kind: 'mysql' | 'postgres' | 'redis', o: FakeOptions = {}) {
  const opened: Array<{ profile: Record<string, unknown>; password: string | undefined; calls: Call[]; closed: boolean; dead: boolean; silent: boolean }> = []
  return {
    opened,
    async open(profile: Record<string, unknown>, password: string | undefined) {
      if (o.openError !== undefined) throw new Error(o.openError)
      const rec = { profile, password, calls: [] as Call[], closed: false, dead: false, silent: false }
      opened.push(rec)
      let release: (() => void) | null = null
      const base = {
        kind,
        server: kind === 'redis' ? 'Redis 7.4.1' : kind === 'mysql' ? 'MySQL 8.4.3' : 'PostgreSQL 17.2',
        tls: profile.tls === 'verify' ? 'verified' : 'off',
        alive: () => !rec.dead && !rec.closed,
        async ping() {
          rec.calls.push({ what: 'ping' })
          if (rec.dead || rec.silent) throw new Error('Connection lost: The server closed the connection.')
        }
      }
      const close = async () => {
        rec.calls.push({ what: 'close' })
        rec.closed = true
      }
      if (kind === 'redis')
        return {
          ...base,
          close,
          async call(name: string, args: string[]) {
            rec.calls.push({ what: 'call', name, args })
            return o.redis ? o.redis(name, args) : null
          }
        }
      return {
        ...base,
        close,
        async run(sql: string, ro: Record<string, unknown>) {
          rec.calls.push({ what: 'run', sql, o: ro })
          const r = o.script ? o.script(sql, ro) : {}
          if (r === 'hang')
            return new Promise((_, reject) => {
              release = () => reject(new Error('Query execution was interrupted'))
            })
          if (r === 'hang-ok')
            return new Promise((resolve) => {
              release = () => resolve({ columns: ['s'], rows: [['1']], affectedRows: null, cut: false })
            })
          const done = await r
          const kept = cutRows(done.rows ?? [], Number(ro.maxRows))
          return { columns: [], affectedRows: null, ...done, rows: kept.rows, cut: done.cut ?? kept.cut }
        },
        async begin() {
          rec.calls.push({ what: 'begin' })
        },
        async commit() {
          rec.calls.push({ what: 'commit' })
          await o.wait?.commit?.()
        },
        async rollback() {
          rec.calls.push({ what: 'rollback' })
          await o.wait?.rollback?.()
          return o.rollbackPartial ? { partial: true } : {}
        },
        async cancel() {
          rec.calls.push({ what: 'cancel' })
          const r = release as (() => void) | null
          release = null
          r?.()
        }
      }
    }
  }
}
