// What the list of sessions says: which section one is in, and the words of its line.
import type { SessionRow } from '../../../../packages/mobile-client/src'
import type { Language, Say } from '../words'
import { limitSaid, nameOf, type Line } from './jobs'
import { ago, elapsed } from './time'
import { plain } from './words'

export const SESSION_SECTIONS = ['waiting', 'working', 'recent'] as const
export type SessionSection = (typeof SESSION_SECTIONS)[number]

const sectionOf = (s: SessionRow): SessionSection => (!s.alive || s.limit ? 'recent' : s.needs ? 'waiting' : s.state === 'working' ? 'working' : 'recent')
const time = (iso: string | undefined, none: number): number => (iso === undefined ? none : Date.parse(iso) || none)

export function sessionSections(sessions: readonly SessionRow[]): Record<SessionSection, SessionRow[]> {
  const of = (section: SessionSection, by: (s: SessionRow) => number): SessionRow[] => sessions.filter((s) => sectionOf(s) === section).sort((a, b) => by(b) - by(a))
  const lastAt = (s: SessionRow): number => time(s.lastAt, 0)
  return { waiting: of('waiting', (s) => -time(s.askedAt, Number.MAX_SAFE_INTEGER)), working: of('working', lastAt), recent: of('recent', lastAt) }
}

export function sessionLine(s: SessionRow, now: number, language: Language, t: Say): Line {
  const title = nameOf(s.title ?? '', t)
  if (sectionOf(s) === 'waiting') return { title, mark: 'ask', said: t(s.needs === 'permission' ? 'session.asks.permission' : s.needs === 'answer' ? 'session.asks.answer' : 'job.asks.input'), when: s.askedAt ? elapsed(s.askedAt, now, t) : '' }
  const when = s.lastAt ? ago(s.lastAt, now, language, t) : ''
  if (s.alive && s.limit) return { title, mark: 'pause', said: limitSaid(s.limit, now, language, t), when }
  const working = sectionOf(s) === 'working'
  const at = !s.alive ? t('session.ended') : working ? t('mark.run') : s.state === 'waiting' ? t('session.idle') : ''
  return { title, mark: working ? 'run' : 'none', said: (s.last && plain(s.last)) || at, when }
}

export function agentOf(s: Pick<SessionRow, 'agent' | 'mark' | 'provider'>): { name: string; mark?: string } | null {
  if (s.agent !== undefined) return { name: s.agent, ...(s.mark !== undefined ? { mark: s.mark } : {}) }
  return s.provider === undefined ? null : { name: s.provider, mark: s.provider }
}
