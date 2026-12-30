// What a new conversation on an account starts on, and what may be picked for it instead (`accounts-models`, mobile model
// design). The account's own CLI says both, and is started to be asked, which takes it up to 3 seconds: an answer is kept for
// ten minutes, and readers at one moment wait for one. A failure is not kept: somebody who has just signed in reads again.
//
// Imports only core modules: this bundles into the Host.
import { pickOf, sessionModelsOf, type SessionModels } from '../core/models/sessionModels'
import type { ModelListResult } from '../core/models/types'
import type { Account } from '../core/types'

const KEPT_MS = 10 * 60_000

export interface AccountModels {
  /** null: no such account. Rejects when its CLI did not say. */
  read(accountId: string): Promise<SessionModels | null>
  /** A new conversation's pick, with the effort it goes out on. A RangeError for one that is not on the account's list. */
  pick(account: Account, model: string, effort: string | null): Promise<{ model: string; effort: string | null }>
}

export function createAccountModels(d: { accounts(): Promise<Account[]>; list(account: Account): Promise<ModelListResult>; now?: () => number }): AccountModels {
  const now = d.now ?? Date.now
  const kept = new Map<string, { at: number; said: Promise<ModelListResult> }>()

  const listOf = (account: Account): Promise<ModelListResult> => {
    const had = kept.get(account.id)
    if (had && now() - had.at <= KEPT_MS) return had.said
    const said = d.list(account).then((r) => {
      if (r.error !== undefined) throw new Error(r.error)
      return r
    })
    kept.set(account.id, { at: now(), said })
    said.catch(() => {
      if (kept.get(account.id)?.said === said) kept.delete(account.id)
    })
    return said
  }
  const nowOf = (r: ModelListResult): { model: string | null; effort: string | null } => ({ model: r.current?.model ?? r.models.find((m) => m.isDefault === true)?.id ?? null, effort: r.current?.effort ?? null })

  return {
    async read(accountId) {
      const account = (await d.accounts()).find((a) => a.id === accountId)
      if (!account) return null
      const r = await listOf(account)
      return sessionModelsOf(r.models, nowOf(r))
    },
    async pick(account, model, effort) {
      const r = await listOf(account)
      return pickOf(r.models, nowOf(r), model, effort)
    }
  }
}
