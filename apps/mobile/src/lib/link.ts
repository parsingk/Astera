// How the connection to a computer is said: the line under its name, and the note over its lists.
import type { LinkState, View } from '../../../../packages/mobile-client/src'
import type { NetworkKind } from '../../modules/astera-link'
import type { IconName } from '../ui/Icon'
import type { Key, Language, Say } from '../words'
import { at, clock, elapsed } from './time'

/** What the phone is on; `denied` where an iPhone keeps the app from the local network, which only the person can change. */
export type Net = NetworkKind | 'denied'

/** Whether it is being connected to, with nothing yet to say of why it was not. */
export const isComing = (s: LinkState): boolean => s.at === 'off' || s.at === 'connecting' || s.at === 'signing-in' || (s.at === 'waiting' && s.why === 'lost')

export function headLine(s: LinkState, list: View<unknown>, now: number, language: Language, t: Say): { is: 'on' | 'coming' | 'off'; said: string } {
  if (isComing(s)) return { is: 'coming', said: t('link.coming') }
  if (s.at === 'live') {
    if (list.problem?.say === 'older-astera') return { is: 'on', said: t('diagnose.connected') }
    if (list.readAt === null || list.kept) return { is: 'on', said: t('link.reading') }
    const iso = new Date(list.readAt).toISOString()
    return { is: 'on', said: now - list.readAt < 60_000 ? t('link.now') : t('link.fresh', { time: elapsed(iso, now, t) }) }
  }
  if (list.readAt === null) return { is: 'off', said: t('link.none') }
  // This line stands for as long as the computer is away, so it names the time from the start
  const time = now - list.readAt < 60_000 ? clock(Math.min(list.readAt, now), language) : at(new Date(list.readAt).toISOString(), now, language, t)
  return { is: 'off', said: t('link.kept', { time }) }
}

export interface Notice {
  icon: IconName
  title: Key
  sub: Key
  action?: 'retry' | 'diagnose' | 'settings'
}

/** A computer this phone is not paired with any more has a screen of its own in place of its lists. */
export function notice(s: LinkState, net: Net): Notice | null {
  if (isComing(s) || s.at === 'live') return null
  if (s.at === 'waiting') {
    if (s.why === 'off') return { icon: 'phone', title: 'note.off', sub: 'note.off.sub' }
    if (net === 'none') return { icon: 'off', title: 'note.offline', sub: 'note.offline.sub' }
    if (net === 'denied' && s.why === 'unreachable') return { icon: 'globe', title: 'note.denied', sub: 'note.denied.sub', action: 'settings' }
    return { icon: 'off', title: 'note.unreachable', sub: 'note.kept', action: 'retry' }
  }
  switch (s.at === 'ended' && s.why) {
    case 'phone-older':
      return { icon: 'save', title: 'note.phone-older', sub: 'failed.phone-older.sub' }
    case 'computer-older':
      return { icon: 'pc', title: 'note.computer-older', sub: 'failed.computer-older.sub' }
    case 'other-computer':
      return { icon: 'lock', title: 'note.other-computer', sub: 'note.other-computer.sub', action: 'diagnose' }
    default:
      return null
  }
}

/** What is shown after `last`: while a computer that did not answer is tried again, that it did not. */
export const steady = (last: LinkState | undefined, now: LinkState): LinkState =>
  (now.at === 'connecting' || now.at === 'signing-in') && last?.at === 'waiting' && last.why !== 'lost' ? last : now
