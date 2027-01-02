// The sentences Settings › Phones shows (Mobile M1 design §11), apart from the components so each is tested as text.
import type { Lang, MessageKey } from '../../../core/i18n'
import { PHONE_ACTIONS } from '../../../core/remote/phoneGrant'
import type { PhoneRow } from '../../../core/remote/phoneStatus'

export type Say = (key: MessageKey, params?: Record<string, string | number>) => string

/** What a phone may do, in a line: how many projects, and viewing, some or every action. */
export function summaryLine(p: PhoneRow, projects: ReadonlyArray<{ id: string }>, t: Say): string {
  const n = p.grant.projects.filter((id) => projects.some((x) => x.id === id)).length
  const may = p.grant.actions.length
  return [
    n === 0 ? t('settings.phones.projects.none') : t(n === 1 ? 'settings.phones.projects.one' : 'settings.phones.projects.many', { n }),
    t(may === 0 ? 'settings.phones.may.view' : may === PHONE_ACTIONS.length ? 'settings.phones.may.all' : 'settings.phones.may.some'),
    ...(p.grant.namesOnly ? [t('settings.phones.may.names')] : [])
  ].join(', ')
}

const dayOf = (ms: number, back = 0): string => {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).toDateString()
}
/** A day, with its year only when that is another one. */
const dateText = (ms: number, now: number, lang: Lang): string =>
  new Intl.DateTimeFormat(lang, { month: 'long', day: 'numeric', ...(new Date(ms).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) }).format(ms)

/** Whether the phone is here now, or when it last was: at the latest when it was paired. */
export function seenLine(p: Pick<PhoneRow, 'connected' | 'lastSeenAt' | 'addedAt'>, now: number, lang: Lang, t: Say): string {
  if (p.connected) return t('settings.phones.seen.now')
  const at = Date.parse(p.lastSeenAt ?? p.addedAt)
  const day = dayOf(at)
  if (day !== dayOf(now) && day !== dayOf(now, 1)) return dateText(at, now, lang)
  const time = new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(at)
  return t(day === dayOf(now) ? 'settings.phones.seen.today' : 'settings.phones.seen.yesterday', { time })
}

export const addedLine = (p: Pick<PhoneRow, 'addedAt'>, now: number, lang: Lang, t: Say): string => t('settings.phones.added', { date: dateText(Date.parse(p.addedAt), now, lang) })

/** `1:48` */
export function timeLeft(until: string, now: number): string {
  const s = Math.max(0, Math.ceil((Date.parse(until) - now) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** `482 190`, as the phone shows it. */
export const digitsShown = (digits: string): string => `${digits.slice(0, 3)} ${digits.slice(3)}`

export type PhoneFailure = { code: string; message: string; gateway?: string }

export function failureText(f: PhoneFailure, t: Say): string {
  switch (f.code) {
    case 'VERSION_MISMATCH':
      return t('settings.phones.fail.older')
    case 'PHONE_NO_ADDRESS':
      return t('settings.phones.fail.noAddress')
    case 'PHONE_ADDRESS':
      return t('settings.remote.control.badAddress')
    case 'PHONE_SHUT_DOWN':
      return t('settings.phones.fail.shutDown')
    case 'PHONE_LEFT':
    case 'PHONE_NOT_ASKED':
      return t('settings.phones.pair.gone')
    case 'HOST_NOT_RUNNING':
      return t('settings.remote.control.noHost')
    case 'TIMEOUT':
      return t('settings.remote.control.timeout')
    case 'GATEWAY_FAILED':
      return t('settings.remote.control.gatewayFailed', { code: f.gateway ?? '?' })
    default:
      return t('settings.phones.fail.other', { message: f.message })
  }
}
