// The secret environment values of registered agents, kept as `e.<extId>.<NAME>` files in the agent store. Only names
// starting `e.` are ever read or removed here; `trust-key` and `t.<id>` belong to trust.ts. Every store failure
// surfaces as AgentTrustUnavailable.
import type { SecretStore } from '../secrets/secretStore'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { secretNamesOf, secretValueProblem } from './registrationEnv'
import { AgentTrustUnavailable, trustProblemOf } from './trust'
import type { AgentSecretWrite } from './trustView'

export const secretFileOf = (id: string, name: string): string => `e.${id}.${name}`

export type SecretValues = { ok: true; env: Record<string, string> } | { ok: false; missing: string[] }

export interface AgentSecrets {
  put(writes: readonly AgentSecretWrite[]): Promise<void>
  values(r: ExternalReviewer): Promise<SecretValues>
  stored(regs: readonly ExternalReviewer[]): Promise<Record<string, string[]>>
  /** Removes every `e.<id>.<NAME>` that is not a secret variable of a registration in `regs`. */
  tidy(regs: readonly ExternalReviewer[]): Promise<void>
}

export function agentSecrets(store: SecretStore): AgentSecrets {
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof AgentTrustUnavailable) throw e
      throw new AgentTrustUnavailable(trustProblemOf(e), e)
    }
  }
  return {
    put: (writes) => guard(async () => {
      for (const w of writes) {
        const bad = secretValueProblem(w.value)
        if (bad) throw new Error(`secret value for ${w.name} refused: ${bad}`)
      }
      if (!writes.length) return
      await store.withLock(async (tx) => {
        for (const w of writes) await tx.write(secretFileOf(w.id, w.name), w.value)
      })
    }),
    values: (r) => guard(async () => {
      const env: Record<string, string> = {}
      const missing: string[] = []
      for (const name of secretNamesOf(r)) {
        const v = await store.read(secretFileOf(r.id, name))
        if (v === null || v === '') missing.push(name)
        else env[name] = v
      }
      return missing.length ? { ok: false as const, missing } : { ok: true as const, env }
    }),
    stored: (regs) => guard(async () => {
      const out: Record<string, string[]> = {}
      await store.withLock(async (tx) => {
        const files = new Set((await tx.list()).filter((f) => f.startsWith('e.')))
        for (const r of regs) {
          const have = secretNamesOf(r).filter((n) => files.has(secretFileOf(r.id, n)))
          if (have.length) out[r.id] = have
        }
      })
      return out
    }),
    tidy: (regs) => guard(async () => {
      const keep = new Set(regs.flatMap((r) => secretNamesOf(r).map((n) => secretFileOf(r.id, n))))
      await store.withLock(async (tx) => {
        for (const f of await tx.list()) if (f.startsWith('e.') && !keep.has(f)) await tx.remove(f)
      })
    })
  }
}
