// The messages the person sent, from the press until the conversation has them, and what became of one that did not arrive
// (Mobile M3b design §4.4). The client sends each once; whether it goes again is the person's to say, and only where the first
// is known to have done nothing.
import type { ChangeEnd, ComputerView, OpenChange, Said, Turn } from '../../../../packages/mobile-client/src'
import type { Key, Say } from '../words'

/** A message is no longer than this: it goes in one line of the connection, whatever language it is in. */
export const TEXT_MAX = 100_000
/** A session may never show what it was sent, as a command of a terminal. */
const SHOWN_MS = 30_000

export interface Sent {
  key: string
  /** The change it was sent with last. */
  change: string
  /** Null for one that was sent before the app was started: its words are not kept. */
  text: string | null
  at: number
  /** The last turn of the conversation then: it is one after that. */
  after: string | null
  /** Null while it is on its way. */
  end: ChangeEnd | null
  endedAt?: number
}

export interface Sends {
  /** False, and nothing is done, where it says nothing, is too long, or one before it is still on its way. */
  send(runtimeId: string, id: string, text: string, after: string | null): boolean
  /** The same words as a new change, where the last did nothing. */
  again(key: string): void
  drop(key: string): void
  /** Of one session, the oldest first. The same list while nothing of it changed. */
  of(runtimeId: string, id: string): readonly Sent[]
  /** What the conversation has by now. */
  heard(runtimeId: string, id: string, turns: readonly Turn[]): void
  /** A change of a computer ended, one of an earlier run of the app too. */
  settled(runtimeId: string, c: OpenChange, e: ChangeEnd): void
  /** Drops all that was sent to a computer. */
  forget(runtimeId: string): void
  on(cb: () => void): () => void
}

const NONE: readonly Sent[] = []
const placeOf = (runtimeId: string, id: string): string => `${runtimeId} ${id}`
/** The text without what a terminal takes for keys, which copied text may hold unseen. */
export const clean = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '')
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
const wordsOf = (t: Turn): string => oneLine(t.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])).join(' '))

/** Whether it is known that nothing was done with it, and nothing keeps it from being sent once more. */
function mayGoAgain(e: ChangeEnd): boolean {
  if (e.at === 'refused') return e.said.say === 'not-waiting' || e.said.say === 'busy'
  return e.at === 'not-sent' || e.at === 'not-landed'
}
/** It may be in the conversation: it arrived, or nobody can tell. */
const mayBeThere = (e: ChangeEnd | null): boolean => e === null || e.at === 'done' || e.at === 'lost' || (e.at === 'refused' && e.said.say === 'unknown')

export function createSends(o: { run(runtimeId: string, cmd: string, args: Record<string, unknown>): ReturnType<ComputerView['run']> | null; now?(): number }): Sends {
  const now = o.now ?? Date.now
  const all = new Map<string, readonly Sent[]>()
  /** Those sent since the app was started, whose ends are heard from their own promise. */
  const mine = new Set<string>()
  const listeners = new Set<() => void>()
  let keys = 0

  const put = (place: string, list: readonly Sent[]): void => {
    if (list.length === 0) all.delete(place)
    else all.set(place, list)
    listeners.forEach((cb) => cb())
  }
  const find = (key: string): { place: string; sent: Sent } | null => {
    for (const [place, list] of all) {
      const sent = list.find((s) => s.key === key)
      if (sent) return { place, sent }
    }
    return null
  }
  const change = (key: string, over: Partial<Sent> | null): void => {
    const at = find(key)
    if (at) put(at.place, all.get(at.place)!.flatMap((s) => (s.key !== key ? [s] : over ? [{ ...s, ...over }] : [])))
  }
  /** Sends it, and follows it to its end. */
  const go = (runtimeId: string, id: string, key: string, text: string): string => {
    const run = o.run(runtimeId, 'sessions-send', { id, text })
    if (!run) return ''
    mine.add(run.id)
    void run.end.then((end) => {
      if (find(key)?.sent.change !== run.id) return
      change(key, { end, endedAt: now() })
      if (end.at === 'done') setTimeout(() => change(key, null), SHOWN_MS)
    })
    return run.id
  }

  return {
    send: (runtimeId, id, written, after) => {
      const text = clean(written)
      const place = placeOf(runtimeId, id)
      const before = all.get(place) ?? NONE
      if (text.trim() === '' || text.length > TEXT_MAX || before.some((s) => s.end === null)) return false
      const key = `m${++keys}`
      const sent: Sent = { key, change: '', text, at: now(), after, end: null }
      all.set(place, [...before, sent])
      const id_ = go(runtimeId, id, key, text)
      if (id_ === '') {
        put(place, before)
        return false
      }
      change(key, { change: id_ })
      return true
    },
    again: (key) => {
      const at = find(key)
      if (!at || at.sent.text === null || at.sent.end === null || !mayGoAgain(at.sent.end)) return
      if (all.get(at.place)!.some((s) => s.end === null)) return
      const [runtimeId, id] = at.place.split(' ')
      const run = go(runtimeId, id, key, at.sent.text)
      // Under the last of them: it is the newest thing said now
      if (run !== '') put(at.place, [...all.get(at.place)!.filter((s) => s.key !== key), { ...at.sent, change: run, at: now(), end: null, endedAt: undefined }])
    },
    drop: (key) => change(key, null),
    of: (runtimeId, id) => all.get(placeOf(runtimeId, id)) ?? NONE,
    heard: (runtimeId, id, turns) => {
      const place = placeOf(runtimeId, id)
      const list = all.get(place)
      if (!list) return
      let landed: string | null = null
      const left = list.flatMap((s) => {
        const from = turns.findIndex((t) => t.id === (landed ?? s.after)) + 1
        const it = s.text !== null && mayBeThere(s.end) ? turns.slice(from).find((t) => t.role === 'user' && wordsOf(t) === oneLine(s.text!)) : undefined
        if (it) landed = it.id
        // The turn that is one of them is none of those after it
        return it ? [] : [landed === null ? s : { ...s, after: landed }]
      })
      if (landed !== null) put(place, left)
    },
    settled: (runtimeId, c, end) => {
      if (c.cmd !== 'sessions-send' || mine.has(c.id) || end.at === 'done') return
      const place = placeOf(runtimeId, c.target)
      put(place, [{ key: `m${++keys}`, change: c.id, text: null, at: c.at, after: null, end, endedAt: now() }, ...(all.get(place) ?? NONE)])
    },
    forget: (runtimeId) => {
      for (const place of [...all.keys()]) if (place.startsWith(`${runtimeId} `)) put(place, NONE)
    },
    on: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    }
  }
}

export interface EndSaid {
  title: string
  sub?: string
  act?: 'again' | 'copy'
  /** It is known that it did not arrive. */
  sure: boolean
}

/** What is said, in one line and one below it, of something this phone asked for that is no text. `did` is of one that nobody
 *  can tell of; `gone`, of what it was for. Null where it came to pass. */
export function failSaid(end: ChangeEnd, not: { title: Key; gone: Key }, did: { title: Key; sub: Key }, t: Say): { title: string; sub: string; good: false } | null {
  if (end.at === 'done') return null
  if (end.at === 'lost') return { title: t(did.title), sub: t(did.sub), good: false }
  const { say } = end.at === 'refused' ? end.said : { say: 'busy' as const }
  const sub: Key = say === 'busy' ? 'act.again' : say === 'gone' ? not.gone : say === 'not-allowed' || say === 'names-only' || say === 'older-astera' ? whyNot({ say }, null) : end.at === 'refused' && say === 'not-now' ? whyNot(end.said, null) : 'act.pc'
  return { title: t(not.title), sub: t(sub), good: false }
}

/** Why a computer refused it. */
export function whyNot(s: Said, text: string | null): Key {
  switch (s.say) {
    case 'not-waiting':
      return `sent.why.${s.reason ?? 'unknown'}`
    case 'busy':
      return 'sent.why.busy'
    case 'gone':
      return 'talk.gone'
    case 'not-now':
      return s.why === undefined ? 'act.pc' : `why.${s.why}`
    case 'older-astera':
      return 'note.computer-older'
    default:
      return text !== null && /^\s*[!/]/.test(text) ? 'sent.why.command' : 'sent.why.not-allowed'
  }
}

/** What to say of a message that ended so, and what can be done with its words; null where it arrived. */
export function endSaid(end: ChangeEnd, t: Say, text: string | null): EndSaid | null {
  if (end.at === 'done') return null
  if (end.at === 'not-sent' || end.at === 'not-landed') return { title: t('sent.no'), act: 'again', sure: true }
  if (end.at === 'refused' && end.said.say === 'left-in-input') return { title: t('left.title'), sub: t(end.said.reason === 'prompt' ? 'left.menu' : 'left.other'), sure: true }
  // An error with no name may have come after the words were taken
  if (end.at !== 'refused' || end.said.say === 'unknown' || end.said.say === 'answered-before') return { title: t('sent.lost'), sub: t(end.at === 'lost' && end.restarted ? 'sent.lost.restarted' : 'sent.lost.sub'), act: 'copy', sure: false }
  return { title: t('sent.no'), sub: t(whyNot(end.said, text)), act: mayGoAgain(end) ? 'again' : 'copy', sure: true }
}
