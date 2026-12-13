// Usage split by model (model profiles design 3.9): one row per agent, model provider, model, model profile and runtime,
// in the units the agent reported (tokens, and costs in the currency it named). Nothing here prices or fills in anything:
// a usage with no tokens counts an attempt and no zeros, and a run with no binding and no model reported is the `unknown`
// row, never another model's. A Run's external usage, an OpenCode chat's record and an OpenCode terminal's store read all
// use these rows. Type imports only: the renderer's status bar reads them too.
import type { AcpUsage } from '../acp/usage'
import { isModelBillingKind, type ModelBillingKind, type ModelBinding } from './types'

export interface ModelUsageTotal {
  /** The agent's registration (an `ext_` id). */
  agentId: string
  /** `unknown` for a run with no binding whose model nobody reported, and for a row stored before model profiles. */
  modelProviderId: string
  modelId: string | null
  /** The model profile the run was bound to; null for none. */
  modelProfileId: string | null
  runtimeId: string
  billingKind: ModelBillingKind
  /** How many reports were added: a Dispatch's attempt, a chat's turn, a terminal's answer. */
  attempts: number
  tokens?: AcpUsage['tokens']
  costs?: { currency: string; amount: number }[]
}

/** What a row is grouped by. */
export type ModelUsageKey = Omit<ModelUsageTotal, 'attempts' | 'tokens' | 'costs'>

/** A model as OpenCode reports it: its provider and its id. */
export interface ObservedModel {
  modelProviderId: string
  modelId: string
}

export const UNKNOWN_MODEL_PROVIDER = 'unknown'
/** The runtime a run with no binding ran on: the Host's own, where every external attempt and agent session runs. */
const LOCAL_RUNTIME = 'local'
const TOKEN_FIELDS = ['input', 'output', 'total', 'thought', 'cachedRead', 'cachedWrite'] as const
/** What a total is made of: every count but the total itself. */
const TOKEN_PARTS = ['input', 'output', 'thought', 'cachedRead', 'cachedWrite'] as const

/** The sum of the counts of `tokens` that are there, the total left out; undefined for none. */
function tokenPartsOf(tokens: AcpUsage['tokens']): number | undefined {
  let sum: number | undefined
  for (const k of TOKEN_PARTS) {
    const n = tokens?.[k]
    if (typeof n === 'number') sum = (sum ?? 0) + n
  }
  return sum
}

/** A total, by one rule for every reader: the one reported, else the sum of input, output, thought, cached reads and cached
 *  writes, each that is there. OpenCode's own totals (its ACP `totalTokens`, 1.19.6's stored `total`) count every kind,
 *  cached reads included, so one its 2.x store keeps no total for is summed the same way (Task 12 real run). Undefined
 *  when no count is there, never 0. */
export function tokensTotalOf(tokens: AcpUsage['tokens']): number | undefined {
  return typeof tokens?.total === 'number' ? tokens.total : tokenPartsOf(tokens)
}

/** The row a run's usage goes to: its binding's, when it has one; else the model it reported, on no profile and with
 *  billing unknown; else the unknown provider, with no model. */
export function modelUsageKeyOf(agentId: string, binding?: ModelBinding | null, observed?: ObservedModel | null): ModelUsageKey {
  if (binding) return { agentId, modelProviderId: binding.modelProviderId, modelId: binding.modelId, modelProfileId: binding.profileId, runtimeId: binding.runtimeId, billingKind: binding.billingKind }
  if (observed) return { agentId, modelProviderId: observed.modelProviderId, modelId: observed.modelId, modelProfileId: null, runtimeId: LOCAL_RUNTIME, billingKind: 'unknown' }
  return { agentId, modelProviderId: UNKNOWN_MODEL_PROVIDER, modelId: null, modelProfileId: null, runtimeId: LOCAL_RUNTIME, billingKind: 'unknown' }
}

const namesModelOf = (b: ModelBinding, m: ObservedModel): boolean => m.modelProviderId === b.modelProviderId && m.modelId === b.modelId

/** The row an answer's usage goes to (ruling 20, design 3.9): the model that gave it. The binding's, under its profile, when
 *  that model is the binding's or the answer names none; any other model on no profile, billing unknown, though the
 *  session was started on a profile (a person picked another with `/models` or the model setting). A chat's turn and a
 *  terminal's answer key so alike.
 *  `held`: the bindings a terminal held before `binding`, oldest first (final review I1: a model change it accepted on
 *  reopen, its record's `modelHeld`). An answer on one of their models is the latest one's that names it, the current
 *  binding first, so one model is one row; an answer on none of them, or naming no model, keys as above. A chat passes
 *  none: each of its turns is keyed when it finishes. */
export function answerUsageKeyOf(agentId: string, binding: ModelBinding | null | undefined, answered: ObservedModel | null, held: readonly ModelBinding[] = []): ModelUsageKey {
  if (answered !== null && !(binding && namesModelOf(binding, answered))) {
    for (let i = held.length - 1; i >= 0; i--) if (namesModelOf(held[i], answered)) return modelUsageKeyOf(agentId, held[i])
  }
  const bound = binding && (answered === null || namesModelOf(binding, answered))
  return bound ? modelUsageKeyOf(agentId, binding) : modelUsageKeyOf(agentId, undefined, answered)
}

/** OpenCode's `provider/model` (its `model` config option's value) split at the first `/`; null for a value that does not
 *  name both. */
export function observedModelOf(value: unknown): ObservedModel | null {
  if (typeof value !== 'string') return null
  const at = value.indexOf('/')
  if (at <= 0 || at === value.length - 1) return null
  return { modelProviderId: value.slice(0, at), modelId: value.slice(at + 1) }
}

/** The model an OpenCode chat runs now (design 3.6): the current value of its `model` config option (the one in the model
 *  category), as observedModelOf splits it; null for none. */
export function observedModelOfOptions<T extends { category?: string; currentValue?: unknown }>(options: readonly T[] | undefined): ObservedModel | null {
  const option = (options ?? []).find((o) => o.category === 'model' && typeof o.currentValue === 'string')
  return option ? observedModelOf(option.currentValue) : null
}

const sameKey = (a: ModelUsageKey, b: ModelUsageKey): boolean =>
  a.agentId === b.agentId &&
  a.modelProviderId === b.modelProviderId &&
  a.modelId === b.modelId &&
  a.modelProfileId === b.modelProfileId &&
  a.runtimeId === b.runtimeId &&
  a.billingKind === b.billingKind

const keyOf = (k: ModelUsageKey): ModelUsageKey => ({
  agentId: k.agentId,
  modelProviderId: k.modelProviderId,
  modelId: k.modelId,
  modelProfileId: k.modelProfileId,
  runtimeId: k.runtimeId,
  billingKind: k.billingKind
})

/** `totals` with `key`'s row (a copy, made when missing) changed by `change`; the rows given are never changed. */
function withRow(totals: readonly ModelUsageTotal[], key: ModelUsageKey, change: (row: ModelUsageTotal) => void): ModelUsageTotal[] {
  const out = totals.slice()
  const at = out.findIndex((r) => sameKey(r, key))
  const held = at >= 0 ? out[at] : undefined
  const row: ModelUsageTotal = held
    ? { ...held, ...(held.tokens ? { tokens: { ...held.tokens } } : {}), ...(held.costs ? { costs: held.costs.map((c) => ({ ...c })) } : {}) }
    : { ...keyOf(key), attempts: 0 }
  change(row)
  if (at >= 0) out[at] = row
  else out.push(row)
  return out
}

/** Each count of `tokens` added to the row's own; a row gets `tokens` only for a count that is there. */
function addTokens(row: ModelUsageTotal, tokens: AcpUsage['tokens']): void {
  if (!tokens) return
  for (const k of TOKEN_FIELDS) {
    const n = tokens[k]
    if (typeof n !== 'number') continue
    const into = (row.tokens ??= {})
    into[k] = (into[k] ?? 0) + n
  }
}

/** A cost added to the row's own in its currency. A cost of 0 is left out, on every path: it is also what OpenCode keeps
 *  for a model it has no price for, so it does not say the answer was free (the terminal's store reader leaves it out too). */
function addCost(row: ModelUsageTotal, currency: string, amount: number): void {
  if (amount === 0) return
  const costs = (row.costs ??= [])
  const same = costs.find((c) => c.currency === currency)
  if (same) same.amount = Math.round((same.amount + amount) * 1e9) / 1e9
  else costs.push({ currency, amount })
}

/** One report added to its key's row: an attempt, and its tokens per field and its cost per currency (a cost of 0 left
 *  out, addCost). A report with no tokens (or none at all) adds the attempt alone. What an agent says of its context is a
 *  level, not an amount: not added. */
export function addModelUsage(totals: readonly ModelUsageTotal[], key: ModelUsageKey, usage: AcpUsage | undefined): ModelUsageTotal[] {
  return withRow(totals, key, (row) => {
    row.attempts += 1
    addTokens(row, usage?.tokens)
    if (usage?.cost) addCost(row, usage.cost.currency, usage.cost.amount)
  })
}

/** A whole row (a Run's carry) added to the row of its key. */
export function addModelUsageTotal(totals: readonly ModelUsageTotal[], r: ModelUsageTotal): ModelUsageTotal[] {
  return withRow(totals, r, (row) => {
    row.attempts += r.attempts
    addTokens(row, r.tokens)
    for (const c of r.costs ?? []) addCost(row, c.currency, c.amount)
  })
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

/** Stored rows as they are read back: a record's `usage`, a Run's `externalUsageCarried`. A row stored before model profiles
 *  (only `agentId`, `attempts`, `tokens`, `costs`) reads as the unknown key, its runtime the one it was stored with or
 *  `local`. What is not a row, and a count or a cost that is not one, is left out. */
export function modelUsageRowsOf(v: unknown): ModelUsageTotal[] {
  if (!Array.isArray(v)) return []
  const out: ModelUsageTotal[] = []
  for (const r of v) {
    if (!isRecord(r) || typeof r.agentId !== 'string' || !isCount(r.attempts)) continue
    const provider = typeof r.modelProviderId === 'string' && r.modelProviderId !== '' ? r.modelProviderId : UNKNOWN_MODEL_PROVIDER
    const row: ModelUsageTotal = {
      agentId: r.agentId,
      modelProviderId: provider,
      modelId: provider !== UNKNOWN_MODEL_PROVIDER && typeof r.modelId === 'string' ? r.modelId : null,
      modelProfileId: typeof r.modelProfileId === 'string' ? r.modelProfileId : null,
      runtimeId: typeof r.runtimeId === 'string' && r.runtimeId !== '' ? r.runtimeId : LOCAL_RUNTIME,
      billingKind: isModelBillingKind(r.billingKind) ? r.billingKind : 'unknown',
      attempts: r.attempts
    }
    if (isRecord(r.tokens)) {
      const tokens: NonNullable<ModelUsageTotal['tokens']> = {}
      for (const k of TOKEN_FIELDS) if (isCount(r.tokens[k])) tokens[k] = r.tokens[k] as number
      if (Object.keys(tokens).length > 0) row.tokens = tokens
    }
    if (Array.isArray(r.costs)) {
      const costs = r.costs.filter((c): c is { currency: string; amount: number } => isRecord(c) && typeof c.currency === 'string' && typeof c.amount === 'number' && Number.isFinite(c.amount))
      if (costs.length > 0) row.costs = costs.map((c) => ({ currency: c.currency, amount: c.amount }))
    }
    out.push(row)
  }
  return out
}

/** The tokens of all the rows, as one number for the status bar: each row's total by tokensTotalOf's rule, and the sum of
 *  its counts where that is more than the total it kept (a row's total sums only the answers that reported one, its counts
 *  every answer's). Undefined when no row knows a count, never 0. */
export function modelUsageTokens(totals: readonly ModelUsageTotal[] | undefined): number | undefined {
  let sum: number | undefined
  for (const r of totals ?? []) {
    const t = r.tokens
    if (!t) continue
    const parts = tokenPartsOf(t)
    const n = parts !== undefined && t.total !== undefined && t.total < parts ? parts : tokensTotalOf(t)
    if (n !== undefined) sum = (sum ?? 0) + n
  }
  return sum
}
