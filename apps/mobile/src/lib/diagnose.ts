// What stands between this phone and a computer, one step after the other: a step is only right or wrong where it was come to.
import type { LinkState } from '../../../../packages/mobile-client/src'
import type { Key } from '../words'
import { isComing, type Net } from './link'

export type Is = 'ok' | 'bad' | 'unknown'
export interface Step {
  what: 'network' | 'answer' | 'computer' | 'signin'
  is: Is
  word: Key
}
type Why = Extract<LinkState, { why: string }>['why']

const WHATS = ['network', 'answer', 'computer', 'signin'] as const
const RIGHT = ['diagnose.connected', 'diagnose.answered', 'diagnose.same', 'diagnose.in'] as const satisfies readonly Key[]
/** Where each state of the connection stopped, and how that is said. The line over the steps says it in full. */
const STOPS: Readonly<Record<Exclude<Why, 'lost'>, readonly [number, word: Key, said: Key]>> = {
  unreachable: [1, 'diagnose.silent', 'diagnose.unreachable'],
  'other-computer': [2, 'diagnose.other', 'note.other-computer'],
  off: [3, 'diagnose.off', 'note.off'],
  busy: [3, 'diagnose.fail', 'diagnose.busy'],
  failed: [3, 'diagnose.fail', 'diagnose.failed'],
  'not-paired': [3, 'diagnose.removed', 'diagnose.revoked'],
  'phone-older': [3, 'diagnose.version', 'note.phone-older'],
  'computer-older': [3, 'diagnose.version', 'note.computer-older']
}
/** Where it is this phone that nothing comes from. */
const HERE = { none: [0, 'diagnose.offline', 'note.offline'], denied: [0, 'diagnose.denied', 'note.denied'] } as const

function stopOf(s: LinkState, net: Net): readonly [number, Key, Key] | null {
  if (s.at === 'live' || isComing(s) || !('why' in s) || s.why === 'lost') return null
  return s.why === 'unreachable' && (net === 'none' || net === 'denied') ? HERE[net] : STOPS[s.why]
}

export function diagnosis(s: LinkState, net: Net): Step[] {
  const stop = stopOf(s, net)
  // How many are right: all where it is connected, and those before the one it stopped at or is at
  const right = s.at === 'live' ? WHATS.length : stop ? stop[0] : s.at === 'signing-in' ? 3 : net === 'none' || net === 'denied' ? 0 : 1
  return WHATS.map((what, i) => {
    if (i < right) return { what, is: 'ok', word: RIGHT[i] }
    return stop?.[0] === i ? { what, is: 'bad', word: stop[1] } : { what, is: 'unknown', word: stop ? 'diagnose.unknown' : 'diagnose.waits' }
  })
}

/** All of it in one line. */
export function verdict(s: LinkState, net: Net): { is: Is; said: Key } {
  if (s.at === 'live') return { is: 'ok', said: 'diagnose.ok' }
  const stop = stopOf(s, net)
  return stop ? { is: 'bad', said: stop[2] } : { is: 'unknown', said: 'diagnose.looking' }
}
