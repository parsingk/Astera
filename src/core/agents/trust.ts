// Which registrations a person confirmed (design 5): an HMAC fingerprint of each registration's canonicalOf, keyed by a
// random key in the agent secret store. A registration whose content differs from what was confirmed is not trusted.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { SecretFileUnsafe, SecretStoreBusy, type SecretStore, type SecretTx } from '../secrets/secretStore'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { canonicalOf, type TrustProblem } from './trustView'

const KEY = 'trust-key'
const TRUST_PREFIX = 't.'

export class AgentTrustUnavailable extends Error {
  readonly code = 'AGENT_TRUST_UNAVAILABLE' as const
  readonly problem: TrustProblem
  constructor(problem: TrustProblem, cause?: unknown) {
    super(`the agent trust store is not available (${problem})`)
    this.problem = problem
    if (cause !== undefined) this.cause = cause
  }
}

export function trustProblemOf(e: unknown): TrustProblem {
  if (e instanceof SecretFileUnsafe) return 'unsafe'
  if (e instanceof SecretStoreBusy) return 'busy'
  return 'failed'
}

export interface AgentTrust {
  trusted(all: readonly ExternalReviewer[]): Promise<Set<string>>
  isTrusted(all: readonly ExternalReviewer[], r: ExternalReviewer): Promise<boolean>
  confirm(regs: readonly ExternalReviewer[]): Promise<void>
  carry(before: ExternalReviewer, after: ExternalReviewer): Promise<boolean>
  tidy(keepIds: readonly string[]): Promise<void>
}

const fingerprintOf = (key: string, r: ExternalReviewer): string => createHmac('sha256', key).update(canonicalOf(r)).digest('base64url')

function same(a: string | null, b: string): boolean {
  if (a === null) return false
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export function agentTrust(store: SecretStore): AgentTrust {
  const guard = async <T>(fn: () => Promise<T>): Promise<T> => {
    try { return await fn() } catch (e) {
      if (e instanceof AgentTrustUnavailable) throw e
      throw new AgentTrustUnavailable(trustProblemOf(e), e)
    }
  }
  /** Creates the key inside the lock. The fingerprints (or the removal of stale ones) come first and the key last, so a
   *  reader that finds the key without the lock always finds every fingerprint already there. `all` is the first-time
   *  marking (design 5.3): with no fingerprint at all, every registration present is confirmed (an upgrade); with
   *  fingerprints but no key, they are stale and go. Null skips the marking. */
  const createKey = async (tx: SecretTx, all: readonly ExternalReviewer[] | null): Promise<string> => {
    const have = await tx.read(KEY)
    if (have !== null) return have
    const stale = (await tx.list()).filter((n) => n.startsWith(TRUST_PREFIX))
    const key = randomBytes(32).toString('base64url')
    if (all !== null && stale.length === 0) for (const r of all) await tx.write(TRUST_PREFIX + r.id, fingerprintOf(key, r))
    else for (const n of stale) await tx.remove(n)
    await tx.write(KEY, key)
    return key
  }
  const keyFor = async (all: readonly ExternalReviewer[]): Promise<string> => {
    const have = await store.read(KEY)
    return have !== null ? have : store.withLock((tx) => createKey(tx, all))
  }
  const keyInTx = (tx: SecretTx): Promise<string> => createKey(tx, null)
  return {
    trusted: (all) => guard(async () => {
      const key = await keyFor(all)
      const out = new Set<string>()
      for (const r of all) if (same(await store.read(TRUST_PREFIX + r.id), fingerprintOf(key, r))) out.add(r.id)
      return out
    }),
    isTrusted: (all, r) => guard(async () => {
      const key = await keyFor(all)
      return same(await store.read(TRUST_PREFIX + r.id), fingerprintOf(key, r))
    }),
    confirm: (regs) => guard(() => store.withLock(async (tx) => {
      const key = await keyInTx(tx)
      for (const r of regs) await tx.write(TRUST_PREFIX + r.id, fingerprintOf(key, r))
    })),
    carry: (before, after) => guard(() => store.withLock(async (tx) => {
      const key = await tx.read(KEY)
      if (key === null || !same(await tx.read(TRUST_PREFIX + before.id), fingerprintOf(key, before))) return false
      await tx.write(TRUST_PREFIX + after.id, fingerprintOf(key, after))
      return true
    })),
    tidy: (keepIds) => guard(() => store.withLock(async (tx) => {
      const keep = new Set(keepIds.map((id) => TRUST_PREFIX + id))
      for (const n of await tx.list()) if (n.startsWith(TRUST_PREFIX) && !keep.has(n)) await tx.remove(n)
    }))
  }
}
