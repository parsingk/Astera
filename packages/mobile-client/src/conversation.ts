// One session's conversation, open on the screen (Mobile M2 design §8). The computer gives it by pages from its end; the
// newest is read again and joined to what is held where the two meet, and older ones are put before it as they are asked for.
// None of it is kept once it is closed.
import type { Calls } from './calls'
import type { Platform } from './platform'
import { createReader, type View } from './reader'
import { isRecord } from './wire'

export type Part =
  | { kind: 'text'; text: string }
  /** `outcome` is null while it runs. */
  | { kind: 'tool'; id: string; name: string; target: string; outcome: { ok: boolean; detail: string } | null; files?: string[] }
  /** A turn the agent could not run, in its own words. */
  | { kind: 'failure'; message: string }
export interface Turn {
  id: string
  role: 'user' | 'assistant'
  parts: Part[]
  timestamp?: string
}
/** What the session asks of a person, as the computer describes it. */
export type Card = { id: string; kind: 'approval'; about: Record<string, unknown>; decisions: string[] } | { id: string; kind: 'question'; form: Record<string, unknown> }
export interface Facts {
  alive: boolean
  status: 'working' | 'waiting' | 'idle' | 'unknown'
  /** What it waits for a person with. Where there is no card for it, it is answered on the computer. */
  prompt: 'permission' | 'question' | 'unknown' | null
  model: string | null
  requests: Card[]
  /** Which run of the session they are of: their ids may come again in the next. */
  proc?: string
  /** What a terminal asks a permission for, which is answered on the computer. */
  asking?: { tool: string; command: string; about?: string }
}
export interface Talk {
  turns: Turn[]
  /** There are older ones. */
  more: boolean
  /** Whether the computer can read it at all by now. */
  available: boolean
  facts: Facts | null
}

interface Page {
  turns: Turn[]
  from: number
  more: boolean
  available: boolean
}

const text = (v: unknown): v is string => typeof v === 'string'
function partOf(v: unknown): Part | null {
  if (!isRecord(v)) return null
  if (v.kind === 'text') return text(v.text) ? { kind: 'text', text: v.text } : null
  if (v.kind === 'failure') return text(v.message) ? { kind: 'failure', message: v.message } : null
  if (v.kind !== 'tool' || !text(v.id) || !text(v.name) || !text(v.target)) return null
  const done = isRecord(v.outcome) && typeof v.outcome.ok === 'boolean' ? { ok: v.outcome.ok, detail: text(v.outcome.detail) ? v.outcome.detail : '' } : null
  return { kind: 'tool', id: v.id, name: v.name, target: v.target, outcome: done, ...(Array.isArray(v.files) && v.files.every(text) ? { files: v.files } : {}) }
}
function turnOf(v: unknown): Turn | null {
  if (!isRecord(v) || !text(v.id) || (v.role !== 'user' && v.role !== 'assistant') || !Array.isArray(v.parts)) return null
  return { id: v.id, role: v.role, parts: v.parts.map(partOf).filter((p) => p !== null), ...(text(v.timestamp) ? { timestamp: v.timestamp } : {}) }
}
function pageOf(v: unknown): Page | null {
  if (!isRecord(v) || !Array.isArray(v.turns) || typeof v.from !== 'number') return null
  return { turns: v.turns.map(turnOf).filter((t) => t !== null), from: v.from, more: v.more === true, available: v.available !== false }
}
function cardOf(v: unknown): Card | null {
  if (!isRecord(v) || !text(v.id)) return null
  if (v.kind === 'approval') return isRecord(v.about) && Array.isArray(v.decisions) && v.decisions.every(text) ? { id: v.id, kind: 'approval', about: v.about, decisions: v.decisions } : null
  return v.kind === 'question' && isRecord(v.form) ? { id: v.id, kind: 'question', form: v.form } : null
}
function askingOf(v: unknown): Facts['asking'] {
  if (!isRecord(v) || !text(v.command) || v.command === '') return undefined
  return { tool: text(v.tool) ? v.tool : '', command: v.command, ...(text(v.about) ? { about: v.about } : {}) }
}
function factsOf(v: unknown): Facts | null {
  if (!isRecord(v) || typeof v.alive !== 'boolean') return null
  const { status, prompt } = v
  const asking = askingOf(v.asking)
  return {
    alive: v.alive,
    status: status === 'working' || status === 'waiting' || status === 'idle' ? status : 'unknown',
    prompt: prompt === 'permission' || prompt === 'question' || prompt === null ? prompt : 'unknown',
    model: text(v.model) ? v.model : null,
    requests: Array.isArray(v.requests) ? v.requests.map(cardOf).filter((c) => c !== null) : [],
    ...(text(v.proc) ? { proc: v.proc } : {}),
    ...(asking ? { asking } : {})
  }
}

const samePart = (a: Part, b: Part | undefined): boolean =>
  a.kind === 'tool' ? b?.kind === 'tool' && a.id === b.id : a.kind === 'text' ? b?.kind === 'text' && a.text === b.text : b?.kind === 'failure' && a.message === b.message

/** A turn that is held, with the rest of it as a page gave it; null where that is of another turn. The page began inside it, so
 *  what is held of it from there on is what the page begins with. */
function withRest(held: Turn, rest: Turn): Turn | null {
  if (held.role !== rest.role) return null
  const from = held.parts.findIndex((_, i) => held.parts.slice(i).every((p, k) => samePart(p, rest.parts[k])))
  return from < 0 ? null : { ...held, parts: [...held.parts.slice(0, from), ...rest.parts] }
}

/** What is held with the newest page joined to it. */
function joined(held: Page | null, page: Page): Page {
  if (!held) return page
  // It cannot be read just now, or its last line is longer than a page: no word on what was there
  if (page.turns.length === 0) return { ...held, available: page.available }
  const at = new Map(held.turns.map((t, i) => [t.id, i]))
  const first = page.turns.findIndex((t) => at.has(t.id))
  const goesOn = (upTo: number | undefined, turns: Turn[]): Page => ({ ...held, turns: [...held.turns.slice(0, upTo), ...turns], available: page.available })
  // A page may begin inside a turn that is held whole, and that one has another id in it
  if (first === 0 || first === 1) return goesOn(at.get(page.turns[first].id), page.turns.slice(first))
  const last = held.turns.at(-1)
  const whole = first < 0 && last ? withRest(last, page.turns[0]) : null
  // More than one that nobody knows: the two do not meet
  return whole ? goesOn(-1, [whole, ...page.turns.slice(1)]) : page
}

const WORKING_MS = 3_000
const STILL_MS = 10_000

export interface Conversation {
  /** Reads the page before the oldest there is. False when it could not. */
  older(): Promise<boolean>
  /** It is to be read: at first, when something was heard of the session, and when the connection is back. */
  heard(): void
  ended(): void
  close(): void
}

export function openConversation(o: { id: string; calls: Pick<Calls, 'call'>; platform: Pick<Platform, 'after' | 'now'>; onView(v: View<Talk>): void }): Conversation {
  const { calls, platform } = o
  let held: Page | null = null
  let reading: Page | null = null

  /** Nothing tells of a turn, so an open conversation is read by the clock: often while it is worked on. */
  const every = (): number | null => {
    const f = facts.view().value
    if (f && !f.alive) return null
    return f && (f.status === 'waiting' || f.status === 'idle') ? STILL_MS : WORKING_MS
  }
  const show = (): void => {
    const { readAt, problem } = newest.view()
    if (readAt === null && problem === null) return
    o.onView({ value: held && { turns: held.turns, more: held.more, available: held.available, facts: facts.view().value }, readAt, kept: false, problem })
  }
  const facts = createReader<Facts>({ cmd: 'sessions-facts', args: { id: o.id }, read: factsOf, every, calls, platform, onView: show })
  const newest = createReader<Page>({
    cmd: 'sessions-conversation', args: { id: o.id }, read: pageOf, every, calls, platform,
    onView: (v) => {
      if (v.value === null) held = null
      else if (v.problem === null) held = joined(held, v.value)
      show()
    }
  })
  const ask = (): void => {
    facts.ask()
    newest.ask()
  }

  return {
    older: async () => {
      const from = held
      if (!from || !from.more || reading) return false
      reading = from
      const r = await calls.call('sessions-conversation', { id: o.id, before: from.from })
      reading = null
      const page = r.ok ? pageOf(r.body) : null
      // What was held may have been replaced meanwhile by a page this one is not the one before
      if (!page || !held || held.from !== from.from) return false
      const has = new Set(held.turns.map((t) => t.id))
      held = { ...held, turns: [...page.turns.filter((t) => !has.has(t.id)), ...held.turns], from: page.from, more: page.more && page.from < from.from }
      show()
      return true
    },
    heard: ask,
    ended: () => {
      facts.ended()
      newest.ended()
    },
    close: () => {
      facts.clear()
      newest.clear()
      held = null
    }
  }
}
