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
/** The day, by its name or its date. */
const day = (then: number, now: number, language: Language, t: Say): string => {
  const today = midnight(now)
  const [d, year] = [new Date(then), new Date(then).getFullYear()]
  if (midnight(then).getTime() === new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime()) return t('time.yesterday')
  return new Intl.DateTimeFormat(language, { month: language === 'ko' ? 'long' : 'short', day: 'numeric', ...(year === today.getFullYear() ? {} : { year: 'numeric' }) }).format(d)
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

/** When something was: the time where it was today, else its day. */
export function at(iso: string, now: number, language: Language, t: Say): string {
  const ms = past(iso, now)
  if (ms === null) return ''
  if (ms === 0) return t('time.now')
  const then = now - ms
  return then >= midnight(now).getTime() ? new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit' }).format(new Date(then)) : day(then, now, language, t)
}
