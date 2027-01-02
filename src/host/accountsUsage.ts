// `accounts-usage` (Mobile M1 design §10): how much of its 5-hour and weekly limits each Claude and Codex account has used.
// Asked for when somebody reads it, never on a timer: each fetcher holds an answer for 5 minutes and backs off by itself
// (usageCache.ts), so a phone that reads often costs no more than the app's own account panel. An account nobody has worked on
// for a while cannot be asked, as its token has run out and only its own CLI renews one: then the last figures are given, this
// Host's or the ones the app keeps in its file, whichever were read later. **The file is the app's: read here, never written.**
//
// Imports only core modules: this bundles into the Host.
import { providerOf } from '../core/providers/meta'
import type { Account, RateLimitUsage, RateLimitWindow } from '../core/types'
import { AccountUsageStore } from '../core/usage/accountUsageStore'

export interface AccountUsageRow {
  id: string
  /** The nickname a person gave it. Never its folder, address or plan. */
  name: string
  provider: 'claude' | 'codex'
  /** null: not known, or the window has reset since it was read. */
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
  readAt: string | null
}

export interface AccountsUsage {
  read(): Promise<{ accounts: AccountUsageRow[] }>
}

interface Asks {
  get(configDir: string): Promise<RateLimitUsage>
}
type Figures = Pick<AccountUsageRow, 'session' | 'weekly'> & { readAt: string }

export function createAccountsUsage(d: { accounts(): Promise<Account[]>; claude: Asks; codex: Asks; /** The app's `account-usage.json`. */ file: string; now?: () => number }): AccountsUsage {
  const now = d.now ?? Date.now
  /** What this Host last read of each folder. The fetcher answers the same object while it answers from its cache, which is how
   *  the time a figure was read is kept. */
  const last = new Map<string, { usage: RateLimitUsage; readAt: string }>()

  const ask = async (configDir: string, from: Asks): Promise<boolean> => {
    const usage = await from.get(configDir).catch(() => null)
    if (usage?.status !== 'ok') return false
    if (last.get(configDir)?.usage !== usage) last.set(configDir, { usage, readAt: new Date(now()).toISOString() })
    return true
  }

  const still = (w: RateLimitWindow | null): RateLimitWindow | null => (w !== null && (w.resetsAt === null || Date.parse(w.resetsAt) > now()) ? { usedPercent: w.usedPercent, resetsAt: w.resetsAt } : null)

  return {
    async read() {
      const rows = (await d.accounts()).flatMap((a) => {
        const provider = providerOf(a)
        return provider === 'claude' || provider === 'codex' ? [{ a, provider }] : []
      })
      const live = await Promise.all(rows.map(({ a, provider }) => ask(a.configDir, d[provider])))
      const kept = new AccountUsageStore(d.file, now)
      if (live.includes(false)) await kept.load()
      return {
        accounts: rows.map(({ a, provider }, i) => {
          const own = last.get(a.configDir)
          const mine: Figures | null = own ? { session: own.usage.session, weekly: own.usage.weekly, readAt: own.readAt } : null
          const app: Figures | null = live[i] ? null : kept.get(a.configDir)
          const figures = mine && app ? (Date.parse(app.readAt) > Date.parse(mine.readAt) ? app : mine) : (mine ?? app)
          const session = still(figures?.session ?? null)
          const weekly = still(figures?.weekly ?? null)
          return { id: a.id, name: a.label, provider, session, weekly, readAt: figures && (session || weekly) ? figures.readAt : null }
        })
      }
    }
  }
}
