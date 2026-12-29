// `accounts-usage` (Mobile M1 design §10): what the accounts have used, as a phone reads it.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Account, RateLimitUsage } from '../core/types'
import { removeFixture } from '../core/testFixtures'
import { tempDir } from '../core/worktrees/testRepo'
import { createAccountsUsage } from './accountsUsage'

const NOW = Date.parse('2026-12-29T12:00:00.000Z')
const HOUR = 3_600_000
const iso = (t: number): string => new Date(t).toISOString()
const account = (id: string, provider?: Account['provider']): Account => ({ id, label: `name ${id}`, configDir: `D:/secret/${id}`, color: '#123456', createdAt: iso(0), ...(provider ? { provider } : {}) })
const ok = (session: number, weekly = 36, o: { sessionReset?: number; weeklyReset?: number } = {}): RateLimitUsage => ({
  session: { usedPercent: session, resetsAt: iso(o.sessionReset ?? NOW + HOUR) },
  weekly: { usedPercent: weekly, resetsAt: iso(o.weeklyReset ?? NOW + 90 * HOUR) },
  maxPercent: 99,
  peak: { percent: 99, resetsAt: iso(NOW + 90 * HOUR), weekly: true },
  status: 'ok'
})
const failed: RateLimitUsage = { session: null, weekly: null, maxPercent: null, peak: null, status: 'error' }

let dir: string
let now: number
beforeEach(async () => {
  dir = await tempDir('astera-accounts-usage-')
  now = NOW
})
afterEach(() => removeFixture(dir))

/** The app's own file of the figures it last read. */
const remembered = (entries: Record<string, { usage: RateLimitUsage; readAt: number }>): Promise<void> =>
  fs.writeFile(
    path.join(dir, 'account-usage.json'),
    JSON.stringify(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, { session: v.usage.session, weekly: v.usage.weekly, peak: v.usage.peak, readAt: iso(v.readAt) }])))
  )

function rig(accounts: Account[], answers: { claude?: RateLimitUsage | (() => RateLimitUsage); codex?: RateLimitUsage }) {
  const asked: string[] = []
  const of = (name: string, a: RateLimitUsage | (() => RateLimitUsage) = failed) => ({
    get: async (configDir: string) => {
      asked.push(`${name} ${configDir}`)
      return typeof a === 'function' ? a() : a
    }
  })
  const usage = createAccountsUsage({ accounts: async () => accounts, claude: of('claude', answers.claude), codex: of('codex', answers.codex), file: path.join(dir, 'account-usage.json'), now: () => now })
  return { usage, asked }
}

describe('accounts-usage', () => {
  it('says what each Claude and Codex account has used, each asked of its own service', async () => {
    const { usage, asked } = rig([account('a1'), account('a2', 'codex')], { claude: ok(10), codex: ok(20) })
    const r = await usage.read()
    expect(r.accounts).toEqual([
      { id: 'a1', name: 'name a1', provider: 'claude', session: { usedPercent: 10, resetsAt: iso(NOW + HOUR) }, weekly: { usedPercent: 36, resetsAt: iso(NOW + 90 * HOUR) }, readAt: iso(NOW) },
      { id: 'a2', name: 'name a2', provider: 'codex', session: { usedPercent: 20, resetsAt: iso(NOW + HOUR) }, weekly: { usedPercent: 36, resetsAt: iso(NOW + 90 * HOUR) }, readAt: iso(NOW) }
    ])
    expect(asked).toEqual(['claude D:/secret/a1', 'codex D:/secret/a2'])
    // Neither the folder, which names a person, nor the one bucket the limit is judged by
    expect(JSON.stringify(r)).not.toMatch(/secret|99|#123456/)
  })

  it('gives the figures the app kept, with their time, when asking fails', async () => {
    await remembered({ 'D:/secret/a1': { usage: ok(55), readAt: NOW - 3 * HOUR } })
    const [a] = (await rig([account('a1')], {}).usage.read()).accounts
    expect(a).toMatchObject({ session: { usedPercent: 55 }, readAt: iso(NOW - 3 * HOUR) })
  })

  it('gives the later of what the app kept and what this Host last read', async () => {
    let answer = ok(10)
    const { usage } = rig([account('a1')], { claude: () => answer })
    await usage.read()
    answer = failed
    now += 10 * 60_000
    await remembered({ 'D:/secret/a1': { usage: ok(5), readAt: NOW - HOUR } })
    expect((await usage.read()).accounts[0]).toMatchObject({ session: { usedPercent: 10 }, readAt: iso(NOW) })
    await remembered({ 'D:/secret/a1': { usage: ok(15), readAt: NOW + 60_000 } })
    expect((await usage.read()).accounts[0]).toMatchObject({ session: { usedPercent: 15 }, readAt: iso(NOW + 60_000) })
  })

  it('keeps the time a figure was read, however often the fetcher answers it from its cache', async () => {
    const same = ok(10)
    const { usage } = rig([account('a1')], { claude: () => same })
    await usage.read()
    now += 4 * 60_000
    expect((await usage.read()).accounts[0].readAt).toBe(iso(NOW))
  })

  it('leaves out a window that has reset since, and says nothing was read when none is left', async () => {
    await remembered({ 'D:/secret/a1': { usage: ok(80, 40, { sessionReset: NOW - 1 }), readAt: NOW - 6 * HOUR } })
    const { usage } = rig([account('a1'), account('a3')], {})
    expect((await usage.read()).accounts).toEqual([
      { id: 'a1', name: 'name a1', provider: 'claude', session: null, weekly: { usedPercent: 40, resetsAt: iso(NOW + 90 * HOUR) }, readAt: iso(NOW - 6 * HOUR) },
      { id: 'a3', name: 'name a3', provider: 'claude', session: null, weekly: null, readAt: null }
    ])
  })

  it('answers the others when one asking throws, and leaves out accounts of other providers', async () => {
    const { usage, asked } = rig([account('a1'), account('a2', 'codex'), account('a4', 'antigravity' as never)], { claude: () => { throw new Error('boom') }, codex: ok(20) })
    expect((await usage.read()).accounts.map((a) => [a.id, a.readAt])).toEqual([['a1', null], ['a2', iso(NOW)]])
    expect(asked).toHaveLength(2)
  })
})
