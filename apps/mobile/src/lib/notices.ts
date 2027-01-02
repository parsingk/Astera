// How the person is told of what is new (Mobile M4 design §5 and §7): a card while the app is on the screen, else a notice of the
// phone, which says nothing of the work unless they chose that. What is new is the client's to say (its notices.ts).
import type { ActivityRow, Choices, ComputerView, News, Notice, NoticeKind } from '../../../../packages/mobile-client/src'
import type { Notice as Shown } from '../../modules/astera-link'
import type { Language, Say } from '../words'
import { sayIn } from '../words'
import { activityLine } from './activity'
import { plain } from './words'
import type { Prefs } from './prefs'

export type NoticeState = 'on' | 'off' | 'ask'

export function noticeSaid(n: Notice, content: boolean, now: number, language: Language, t: Say): { title: string; text: string } {
  if (!content) return { title: 'Astera', text: t(n.kind === 'ends' ? (n.row.what === 'failed' ? 'notice.failed' : 'notice.done') : `notice.${n.kind}`) }
  const { title, said } = activityLine(n.row, now, language, t)
  return { title, text: said }
}
/** By ids alone. `subject` finds what came after the row it was told of. */
export const noticeLink = (runtimeId: string, { row, subject }: Notice): string => `astera://notice/${encodeURIComponent(runtimeId)}?row=${encodeURIComponent(row.id)}&of=${encodeURIComponent(subject)}`

const isOn = (prefs: Prefs, state: NoticeState): boolean => prefs.notices && state === 'on'
export const choicesOf = (prefs: Prefs, state: NoticeState): Choices => {
  if (!isOn(prefs, state)) return { asks: false, ends: false, replies: false, quiet: null }
  const { asks, ends, replies, quiet } = prefs
  return { asks, ends, replies, quiet: quiet.on ? { from: quiet.from, to: quiet.to } : null }
}
/** There is somebody to tell, of something. */
const wanted = ({ prefs, state, computers }: { prefs: Prefs; state: NoticeState; computers: number }): boolean =>
  computers > 0 && isOn(prefs, state) && (prefs.asks || prefs.ends || prefs.replies)
/** Whether Android is to keep the app at work off the screen. */
export const holds = (o: Parameters<typeof wanted>[0]): boolean => wanted(o) && o.prefs.hold
/** The notice that is up as long as it does. */
export function lasting(computers: ReadonlyArray<{ name: string; there: boolean }>, t: Say): { title: string; text: string } {
  const there = computers.filter((c) => c.there)
  return { title: t(there.length > 0 ? 'hold.on' : 'hold.off'), text: (there.length > 0 ? there : computers).map((c) => plain(c.name)).join(', ') }
}

/** A Job or a conversation that is on the screen. */
export interface Looked {
  runtimeId: string
  kind: 'job' | 'session'
  id: string
}
/** What happened to it is a Job's where the session looked at asks for that one. */
export function subjectSeen({ kind, id }: Looked, rows: readonly ActivityRow[]): string {
  const job = kind === 'session' ? rows.find((r) => r.job?.asks && 'session' in r.job.asks && r.job.asks.session === id)?.job : undefined
  return job ? `job:${job.id}` : `${kind}:${id}`
}

export interface Card {
  key: string
  runtimeId: string
  row: ActivityRow
}
export interface Cards {
  put(c: Card): void
  now(): Card | null
  drop(): void
  /** Takes back the one that is up or waits, where it does not stand any more. */
  keep(stands: (key: string) => boolean): void
  /** Something is over every screen, a card too, until what it gives is called: one that is up or comes meanwhile waits. */
  cover(): () => void
  on(cb: () => void): () => void
}
const CARD_MS = 6_000
export function createCards(after: (ms: number, run: () => void) => () => void): Cards {
  let card: Card | null = null
  let stop = (): void => {}
  const over = new Set<symbol>()
  const listeners = new Set<() => void>()
  const show = (c: Card | null): void => {
    stop()
    stop = c && over.size === 0 ? after(CARD_MS, () => show(null)) : () => {}
    card = c
    listeners.forEach((cb) => cb())
  }
  return {
    put: show,
    now: () => (over.size === 0 ? card : null),
    drop: () => {
      if (card) show(null)
    },
    keep: (stands) => {
      if (card && !stands(card.key)) show(null)
    },
    cover: () => {
      const it = Symbol()
      over.add(it)
      if (over.size === 1 && card) show(card)
      return () => {
        if (over.delete(it) && over.size === 0 && card) show(card)
      }
    },
    on: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    }
  }
}

export interface TellingFrom {
  phone: {
    noticeState(): NoticeState
    noticeShow(n: Shown): void
    noticeDrop(keys: string[]): void
    noticeKeys(): string[]
    /** Only Android's has it. */
    hold?(lasting: { title: string; text: string; link: string } | null): boolean
    /** Only an iPhone's: whether iOS is to start the app now and then. */
    look?(on: boolean): void
  }
  cards: Cards
  now(): number
  prefs(): Prefs
  language(): Language
  /** The person sees the app itself, and not its lock. */
  onScreen(): boolean
  /** The Job or conversation that is looked at. */
  seeing(): { runtimeId: string; subject: string } | null
  /** `there`: connected, or about to be again. */
  computers(): ReadonlyArray<{ runtimeId: string; name: string; there: boolean; news: ComputerView['news'] }>
}
/** `tell` is called whenever anything of this may have changed. */
export function createTelling(o: TellingFrom): { tell(): void } {
  const { phone, cards } = o
  /** Those that may be up. One the person put away is among them until it is taken back, which does nothing. */
  let up: Set<string> | null = null
  let held: string | undefined
  let looks: boolean | undefined
  /** Those that are up may say what the work is. */
  let content = false
  let telling = false
  let again = false

  const say = (runtimeId: string, news: News): void => {
    if (news.quiet) return
    const [now, language] = [o.now(), o.language()]
    const t = sayIn(language)
    for (const n of news.show) {
      const key = `${runtimeId} ${n.subject}`
      phone.noticeShow({ key, channel: n.kind, ...noticeSaid(n, content, now, language, t), link: noticeLink(runtimeId, n), at: Date.parse(n.row.at), plain: !content })
      up!.add(key)
    }
  }
  const once = (): void => {
    const [prefs, state, on, computers] = [o.prefs(), phone.noticeState(), o.onScreen(), o.computers()]
    const date = new Date(o.now())
    const asked = { choices: choicesOf(prefs, state), minute: date.getHours() * 60 + date.getMinutes() }
    const seeing = on ? o.seeing() : null
    up ??= new Set(phone.noticeKeys())
    if (content && !prefs.content && up.size > 0) {
      phone.noticeDrop([...up])
      up.clear()
    }
    content = prefs.content
    /** What each may have up; null where nothing is known of it yet. */
    const stay = new Map<string, ReadonlySet<string> | null>()
    const fresh: Array<Notice & { runtimeId: string }> = []
    for (const c of computers) {
      const news = c.news({ ...asked, seeing: seeing?.runtimeId === c.runtimeId ? seeing.subject : null })
      stay.set(c.runtimeId, news && news.stay)
      if (news && on) fresh.push(...news.show.map((n) => ({ ...n, runtimeId: c.runtimeId })))
      else if (news) say(c.runtimeId, news)
    }
    // There is one card, and what is asked is not to be hidden behind what is only over
    const first = fresh.find((n) => n.kind === 'asks') ?? fresh[0]
    if (first) cards.put({ key: `${first.runtimeId} ${first.subject}`, runtimeId: first.runtimeId, row: first.row })
    const stands = (key: string): boolean => {
      const [runtimeId, subject] = [key.slice(0, key.indexOf(' ')), key.slice(key.indexOf(' ') + 1)]
      return stay.has(runtimeId) && (stay.get(runtimeId)?.has(subject) ?? true)
    }
    const over = [...up].filter((key) => !stands(key))
    if (over.length > 0) phone.noticeDrop(over)
    for (const key of over) up.delete(key)
    cards.keep(stands)

    const who = { prefs, state, computers: computers.length }
    if (phone.look && looks !== wanted(who)) phone.look((looks = wanted(who)))
    if (!phone.hold) return
    const want = holds(who) ? { ...lasting(computers, sayIn(o.language())), link: 'astera://settings' } : null
    const text = JSON.stringify(want)
    // It may only begin while the app is on the screen, and is tried again until it could
    if (text !== held && (phone.hold(want) || want === null)) held = text
  }
  return {
    tell: () => {
      again = true
      if (telling) return
      telling = true
      try {
        while (again) {
          again = false
          once()
        }
      } finally {
        telling = false
      }
    }
  }
}

/** iOS gives half a minute, of which the app takes some to start. */
const LOOK_MS = 20_000
/** What an iPhone's app does when it was started with nobody there (ios/Wake.swift). */
export function createLooking(o: {
  /** The one that is not over yet. */
  looking(): string | null
  /** Which computers there are is known, and what the person wants of them. */
  ready: Promise<void>
  visit(ms: number): Promise<void>
  tell(): void
  /** What was told of is written down: the app stands still right after. */
  kept(): Promise<void>
  looked(id: string): void
}): () => Promise<void> {
  let last: string | null = null
  return async () => {
    const id = o.looking()
    if (id === null || id === last) return
    last = id
    try {
      await o.ready
      await o.visit(LOOK_MS)
      o.tell()
      await o.kept()
    } catch {
      // The next one looks again
    } finally {
      o.looked(id)
    }
  }
}
