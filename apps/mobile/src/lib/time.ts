// Times as the lists say them, by this phone's clock. One that is still to come is of a clock that is wrong, and is now.
import type { Language, Say } from '../words'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const past = (iso: string, now: number): number | null => {
  const then = Date.parse(iso)
  return Number.isNaN(then) ? null : Math.max(0, now - then)
}
const short = (ms: number, t: Say): string => (ms < MIN ? t('time.now') : ms < HOUR ? t('time.minutes', { n: Math.floor(ms / MIN) }) : t('time.hours', { n: Math.floor(ms / HOUR) }))

const midnight = (ms: number): Date => {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}
export const clock = (ms: number, language: Language): string => new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).format(new Date(ms))
/** The day, by its name or its date. */
const day = (then: number, now: number, language: Language, t: Say): string => {
  const today = midnight(now)
  const [d, year] = [new Date(then), new Date(then).getFullYear()]
  if (midnight(then).getTime() === new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime()) return t('time.yesterday')
  return new Intl.DateTimeFormat(language, { month: language === 'ko' ? 'long' : 'short', day: 'numeric', ...(year === today.getFullYear() ? {} : { year: 'numeric' }) }).format(d)
}

/** The day something was on, as the name over all that was on it. */
export function dayOf(iso: string, now: number, language: Language, t: Say): string {
  const ms = past(iso, now)
  if (ms === null) return ''
  const name = now - ms >= midnight(now).getTime() ? t('time.today') : day(now - ms, now, language, t)
  return name.slice(0, 1).toLocaleUpperCase(language) + name.slice(1)
}

/** How long something has gone on. */
export function elapsed(iso: string, now: number, t: Say): string {
  const ms = past(iso, now)
  return ms === null ? '' : ms < DAY ? short(ms, t) : t('time.days', { n: Math.floor(ms / DAY) })
}

/** How long ago something was, and its day once that is longer than one. */
export function ago(iso: string, now: number, language: Language, t: Say): string {
  const ms = past(iso, now)
  return ms === null ? '' : ms < DAY ? short(ms, t) : day(now - ms, now, language, t)
}

/** How long something took. Less than a minute is said as that, and by two clocks that do not agree nothing is. */
export function took(from: string, to: string, t: Say): string {
  const ms = Date.parse(to) - Date.parse(from)
  return !(ms >= 0) ? '' : ms < MIN ? t('time.short') : elapsed(from, Date.parse(to), t)
}

/** When something will be: the time where it is today, else its day. */
export function due(iso: string, now: number, language: Language, t: Say): string {
  const then = Date.parse(iso)
  if (Number.isNaN(then)) return ''
  return midnight(then).getTime() === midnight(now).getTime() ? clock(then, language) : day(then, now, language, t)
}

/** When something was: the time where it was today, else its day. */
export function at(iso: string, now: number, language: Language, t: Say): string {
  const ms = past(iso, now)
  if (ms === null) return ''
  if (ms === 0) return t('time.now')
  const then = now - ms
  return then >= midnight(now).getTime() ? clock(then, language) : day(then, now, language, t)
}
