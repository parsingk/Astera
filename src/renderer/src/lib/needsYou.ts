// The list of what needs a person (IDE-04), as the window shows it: this computer's lines from main and the paired
// Runtimes' (remoteNeeds.ts), without the ends the person has seen. What was seen is a per-viewer convenience in local
// storage, as pluginNotices.ts keeps its own: it hides a line here and answers, approves and passes nothing.
import { remoteSessionKey } from '../../../core/panes/tabId'
import type { NeedItem } from '../../../core/types'

export type NeedKind = NeedItem['kind']
export type Need = NeedItem & {
  /** The paired Runtime it is on; absent on this computer. Its `key` then begins with the Runtime's id. */
  runtime?: { id: string; name: string }
  /** As the Runtime last said it, which does not answer now. */
  unsure?: true
}

/** `since`: the first use. What ended before it is not news. */
export interface NeedsSeen {
  since: number
  seen: string[]
}

const KEY = 'astera.needsSeen'
/** How many marks are kept. Those of what is still listed are kept past it: without its mark an end is new again. */
const SEEN_MAX = 500

/** With its end's time, so a Run that fails again is a new line. */
const seenKey = (n: NeedItem): string => `${n.key}@${n.at}`
const isEnd = (n: NeedItem): boolean => n.kind === 'done' || n.kind === 'failed'

function keep(v: NeedsSeen): NeedsSeen {
  try {
    localStorage.setItem(KEY, JSON.stringify(v))
  } catch {
    /* a viewer convenience: kept in memory until the window closes */
  }
  return v
}

export function readNeedsSeen(now: number): NeedsSeen {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<NeedsSeen> | null
    if (typeof v?.since === 'number' && Array.isArray(v.seen)) return { since: v.since, seen: v.seen.filter((x) => typeof x === 'string') }
  } catch {
    /* as never used */
  }
  return keep({ since: now, seen: [] })
}

/** `prev` with the ends among `items` seen; `prev` itself when they all were. `listed`: every line there is, seen or not. */
export function markNeedsSeen(prev: NeedsSeen, items: readonly NeedItem[], listed: readonly NeedItem[]): NeedsSeen {
  const held = new Set(prev.seen)
  const news = items.filter(isEnd).map(seenKey).filter((k) => !held.has(k))
  if (news.length === 0) return prev
  const all = [...prev.seen, ...news]
  const needed = new Set(listed.filter(isEnd).map(seenKey))
  let over = all.length - SEEN_MAX
  return keep({ since: prev.since, seen: all.filter((k) => needed.has(k) || over-- <= 0) })
}

export const shownNeeds = <T extends NeedItem>(items: readonly T[], s: NeedsSeen): T[] => {
  const seen = new Set(s.seen)
  return items.filter((n) => !isEnd(n) || (n.at !== undefined && n.at >= s.since && !seen.has(seenKey(n))))
}

/** The number on the button: what waits for an answer now. */
export const waitingCount = (items: readonly Need[]): number => items.filter((n) => n.kind === 'waiting' && !n.unsure).length

export const projectKeyOf = (n: Need): string => `${n.runtime?.id ?? ''}|${n.project.path}`

/** The projects the list has lines of, by name. */
export function projectChoices(items: readonly Need[]): Array<{ key: string; name: string; runtime?: string }> {
  const by = new Map(items.map((n) => [projectKeyOf(n), { key: projectKeyOf(n), name: n.project.name, ...(n.runtime ? { runtime: n.runtime.name } : {}) }]))
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name) || (a.runtime ?? '').localeCompare(b.runtime ?? ''))
}

const KINDS: readonly NeedKind[] = ['waiting', 'limit', 'failed', 'done']
/** The longest wait, the nearest reset and the latest end first; one of no known time after those. */
const order = (kind: NeedKind) => (a: Need, b: Need): number => {
  const rank = (n: Need): number => {
    const at = kind === 'limit' ? n.resetsAt : n.at
    return at === undefined ? Infinity : kind === 'waiting' || kind === 'limit' ? at : -at
  }
  const [x, y] = [rank(a), rank(b)]
  return x === y ? 0 : x - y
}

/** What is known. One whose Runtime does not answer is in `unsureNeeds` instead, and in no section's number. */
export function needSections(items: readonly Need[], f: { kind: 'all' | NeedKind; project: string | null }): Array<{ kind: NeedKind; items: Need[] }> {
  return sectionsOf(items.filter((n) => !n.unsure), f)
}

/** What a Runtime that does not answer last said, in the sections' order. */
export const unsureNeeds = (items: readonly Need[], f: { kind: 'all' | NeedKind; project: string | null }): Need[] =>
  sectionsOf(items.filter((n) => n.unsure), f).flatMap((s) => s.items)

function sectionsOf(items: readonly Need[], f: { kind: 'all' | NeedKind; project: string | null }): Array<{ kind: NeedKind; items: Need[] }> {
  return KINDS.filter((k) => f.kind === 'all' || f.kind === k)
    .map((kind) => ({ kind, items: items.filter((n) => n.kind === kind && (f.project === null || projectKeyOf(n) === f.project)).sort(order(kind)) }))
    .filter((s) => s.items.length > 0)
}

/** What each session at a prompt asks, by its tab's session id: a Job's worker too, whose line is its Job's. */
export function askingSessions(items: readonly Need[]): Record<string, 'permission' | 'question'> {
  const out: Record<string, 'permission' | 'question'> = {}
  for (const n of items) {
    const id = n.kind === 'waiting' && !n.unsure ? /^(?:.*\|)?session:(.+)$/.exec(n.key)?.[1] : undefined
    if (id !== undefined) out[n.runtime ? remoteSessionKey(n.runtime.id, id) : id] = n.ask === 'permission' ? 'permission' : 'question'
  }
  return out
}

/** The project the Jobs view shows when a line of another one than the open project's was chosen. */
export interface JobsPin {
  project: string
  /** The open project it was chosen over: another tab's project takes the view back. */
  over: string | null
}
export const jobsProjectOf = (pin: JobsPin | null, open: string | null): string | null => (pin !== null && pin.over === open ? pin.project : open)
