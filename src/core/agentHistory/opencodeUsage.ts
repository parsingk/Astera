// An OpenCode terminal's usage, from OpenCode's own store (model profiles design 3.9; the person's decision 2026-12-13:
// read it from the conversation store). A terminal session speaks no ACP, so nothing reports its usage to Astera; OpenCode
// keeps each answer's model and tokens beside the conversation, and that is read here, through a copy of the database
// (withDbSnapshot), never the store itself. Measured shapes (r12):
// - 1.19.6: `message(session_id, data)`, an answer's `data` being `{ role: 'assistant', modelID, providerID, tokens: { total,
//   input, output, reasoning, cache: { read, write } }, cost }`.
// - 2.5.1: `session_message(session_id, type, seq, data)`, an answer (`type` 'assistant') being `{ model: { id, providerID },
//   tokens: { input, output, reasoning, cache: { read, write } }, cost }`, with no total. Its total is then the sum of the
//   counts it has (tokensTotalOf), cached reads included, as OpenCode's own totals count them (Task 12 real run).
// Each answer is grouped by the model it names, so what a person ran after `/models` counts under that model.
import type { DatabaseSync } from 'node:sqlite'
import type { AcpUsage } from '../acp/usage'
import type { ModelBinding } from '../modelProfiles/types'
import { addModelUsage, answerUsageKeyOf, tokensTotalOf, type ModelUsageTotal, type ObservedModel } from '../modelProfiles/usage'
import { jsonOf, storeOf } from './opencodeStore'
import { withDbSnapshot } from './snapshot'

export interface OpencodeUsage {
  totals: ModelUsageTotal[]
  /** The model of the session's last answer that names one: the model OpenCode runs it on now (design 3.6). Null before
   *  any answer. */
  last: ObservedModel | null
}

/** OpenCode prices an answer from its model list in US dollars (its own `usage_update` over ACP names 'USD'). */
const OPENCODE_CURRENCY = 'USD'

interface Answer {
  model: ObservedModel | null
  tokens: AcpUsage['tokens']
  cost: number | undefined
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined)

function modelOf(provider: unknown, id: unknown): ObservedModel | null {
  return typeof provider === 'string' && provider !== '' && typeof id === 'string' && id !== '' ? { modelProviderId: provider, modelId: id } : null
}

/** An answer's tokens in ACP's names: `reasoning` is `thought`, the cache's `read` and `write` are `cachedRead` and
 *  `cachedWrite`. Only the counts that are there; undefined for none. An answer that keeps no total (2.x) gets the one
 *  tokensTotalOf makes of its counts, so every reader's total counts the same kinds. */
function tokensOf(v: unknown): AcpUsage['tokens'] {
  if (!isRecord(v)) return undefined
  const cache = isRecord(v.cache) ? v.cache : {}
  const out: NonNullable<AcpUsage['tokens']> = {}
  const set = (key: keyof typeof out, n: number | undefined): void => {
    if (n !== undefined) out[key] = n
  }
  set('total', count(v.total))
  set('input', count(v.input))
  set('output', count(v.output))
  set('thought', count(v.reasoning))
  set('cachedRead', count(cache.read))
  set('cachedWrite', count(cache.write))
  if (Object.keys(out).length === 0) return undefined
  set('total', tokensTotalOf(out))
  return out
}

/** A cost OpenCode priced. Zero is left out: it is also what OpenCode keeps for a model it has no price for, so it does not
 *  say the answer was free. */
const costOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)

/** The session's answers, oldest first; null for a store this reader does not know. */
function answersOf(db: DatabaseSync, sessionId: string): Answer[] | null {
  const store = storeOf(db)
  if (store === 'opencode-v2') {
    const rows = db.prepare(`SELECT data FROM session_message WHERE session_id = ? AND type = 'assistant' ORDER BY seq`).all(sessionId) as unknown as { data: string }[]
    return rows.map((r) => {
      const d = jsonOf(r.data)
      const m = isRecord(d.model) ? d.model : {}
      return { model: modelOf(m.providerID, m.id), tokens: tokensOf(d.tokens), cost: costOf(d.cost) }
    })
  }
  if (store === 'opencode-v1') {
    const rows = db.prepare(`SELECT data FROM message WHERE session_id = ? ORDER BY time_created, id`).all(sessionId) as unknown as { data: string }[]
    const out: Answer[] = []
    for (const r of rows) {
      const d = jsonOf(r.data)
      if (d.role !== 'assistant') continue
      out.push({ model: modelOf(d.providerID, d.modelID), tokens: tokensOf(d.tokens), cost: costOf(d.cost) })
    }
    return out
  }
  return null
}

/**
 * The usage of OpenCode session `sessionId` by model, and the model of its last answer. An answer with no tokens is not
 * counted (its model still counts as the last); each is keyed by answerUsageKeyOf: on the model of `binding` (the profile
 * the terminal runs on), or naming none, under that profile; on the model of one of the bindings `held` before it (oldest
 * first: a model change the terminal accepted on reopen, final review I1), under the latest such; any other on no profile.
 * `agentId`: the terminal's registration; absent, `opencode`.
 * Null for a store that is not there, cannot be read (told through `log`) or holds tables this reader does not know:
 * never zeros in its place.
 */
export async function readOpencodeUsage(
  dbPath: string,
  sessionId: string,
  o: { log?: (m: string) => void; agentId?: string; binding?: ModelBinding; held?: readonly ModelBinding[] } = {}
): Promise<OpencodeUsage | null> {
  const answers = await withDbSnapshot(dbPath, (db) => answersOf(db, sessionId), { log: o.log })
  if (answers === null) return null
  const agentId = o.agentId ?? 'opencode'
  let totals: ModelUsageTotal[] = []
  let last: ObservedModel | null = null
  for (const a of answers) {
    if (a.model) last = a.model
    if (!a.tokens) continue
    totals = addModelUsage(totals, answerUsageKeyOf(agentId, o.binding, a.model, o.held), { tokens: a.tokens, ...(a.cost !== undefined ? { cost: { amount: a.cost, currency: OPENCODE_CURRENCY } } : {}) })
  }
  return { totals, last }
}
