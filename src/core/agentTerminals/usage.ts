// Antigravity's last quota, per registration (S5c ruling R1, R7). Node-free: the app draws it. The Host keeps it in
// <profile>/agent-terminals/usage.json (usageFile.ts); a bucket needs both its fraction and its reset time, and a status
// that gives neither is no usage, never 0.
import { EXTERNAL_AGENT_ID } from '../settings/externalReviewers'

export interface AgentUsageBucket {
  remainingFraction: number
  resetTime: string
}
export type AgentUsageBuckets = Record<string, AgentUsageBucket>
export interface AgentUsageRecord {
  buckets: AgentUsageBuckets
  checkedAt: string
}
/** Keyed by the `ext_` registration id. */
export type AgentUsageStore = Record<string, AgentUsageRecord>

export type AgentUsageBucketView = { name: string; reset: true } | { name: string; reset: false; remainingPercent: number; resetTime: string }
export interface AgentUsageView {
  checkedAt: string
  buckets: AgentUsageBucketView[]
}

/** How long a record stands before it is written again unchanged, so `checkedAt` stays fresh without a write per tick. */
export const USAGE_REWRITE_MS = 60_000
const MAX_BUCKETS = 8
const MAX_NAME = 64

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The buckets of an object shaped `{ name: { <fractionKey>, <resetKey> } }`: agy's `quota` (`remaining_fraction`,
 *  `reset_time`) or a stored record's (`remainingFraction`, `resetTime`). */
function bucketsOf(src: unknown, fractionKey: string, resetKey: string): AgentUsageBuckets | null {
  if (!isObject(src)) return null
  const out: AgentUsageBuckets = {}
  let n = 0
  for (const [name, b] of Object.entries(src)) {
    if (n >= MAX_BUCKETS) break
    if (name.length > MAX_NAME || !isObject(b)) continue
    const f = b[fractionKey]
    const r = b[resetKey]
    if (typeof f !== 'number' || !Number.isFinite(f) || f < 0 || f > 1) continue
    if (typeof r !== 'string' || Number.isNaN(Date.parse(r))) continue
    out[name] = { remainingFraction: f, resetTime: r }
    n++
  }
  return n === 0 ? null : out
}

/** Every quota bucket of agy's status file with its fraction and reset time; null when none is kept. */
export function agyQuotaOf(json: unknown): AgentUsageBuckets | null {
  if (!isObject(json)) return null
  return bucketsOf(json.quota, 'remaining_fraction', 'reset_time')
}

/** The records of a stored file that are valid: an `ext_` id, valid buckets and a parseable `checkedAt`. */
export function agentUsageStoreOf(raw: unknown): AgentUsageStore {
  const out: AgentUsageStore = {}
  if (!isObject(raw)) return out
  for (const [id, rec] of Object.entries(raw)) {
    if (!EXTERNAL_AGENT_ID.test(id) || !isObject(rec)) continue
    const buckets = bucketsOf(rec.buckets, 'remainingFraction', 'resetTime')
    const at = rec.checkedAt
    if (buckets === null || typeof at !== 'string' || Number.isNaN(Date.parse(at))) continue
    out[id] = { buckets, checkedAt: at }
  }
  return out
}

/** What the list shows: a bucket whose reset time has passed is `reset` with no fraction (it is not read again yet). */
export function agentUsageView(rec: AgentUsageRecord | undefined, nowMs: number): AgentUsageView | null {
  if (rec === undefined) return null
  return {
    checkedAt: rec.checkedAt,
    buckets: Object.entries(rec.buckets).map(([name, b]): AgentUsageBucketView =>
      Date.parse(b.resetTime) <= nowMs
        ? { name, reset: true }
        : { name, reset: false, remainingPercent: Math.round(b.remainingFraction * 100), resetTime: b.resetTime }
    )
  }
}

const keyOf = (b: AgentUsageBuckets): string => JSON.stringify(Object.entries(b).sort(([a], [c]) => (a < c ? -1 : a > c ? 1 : 0)))

/** Whether the record is to be written: none yet, the buckets changed, or a minute since the last write. */
export function usageWriteDue(prev: AgentUsageRecord | undefined, next: AgentUsageBuckets, nowMs: number): boolean {
  if (prev === undefined) return true
  if (keyOf(prev.buckets) !== keyOf(next)) return true
  const at = Date.parse(prev.checkedAt)
  return Number.isNaN(at) || nowMs - at >= USAGE_REWRITE_MS
}
