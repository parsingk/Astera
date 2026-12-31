// What happened, as its lines say it: in the tab, on a card and in a notice.
import type { Href } from 'expo-router'
import { subjectOf, type ActivityRow, type ComputerView } from '../../../../packages/mobile-client/src'
import type { Asking } from '../ui/Ask'
import type { Key, Language, Say } from '../words'
import { canAnswer } from './ask'
import { askSaid, limitSaid, nameOf, type Line } from './jobs'
import { agentOf } from './sessions'
import { clock, dayOf, elapsed } from './time'

const HOUR_MS = 60 * 60_000

/** By the clock once it was longer ago than an hour: its day is said over it. */
const whenOf = (iso: string, now: number, language: Language, t: Say): string => {
  const then = Date.parse(iso)
  return Number.isNaN(then) ? '' : now - then < HOUR_MS ? elapsed(iso, now, t) : clock(then, language)
}

const saidOf = (r: ActivityRow, now: number, language: Language, t: Say): Pick<Line, 'mark' | 'said'> => {
  // What the Job or session is at now is of this row only while it still stands
  const of = r.stands === 'open' ? (r.job ?? r.session) : undefined
  const checks = r.stands === 'open' ? r.job?.checks : undefined
  switch (r.what) {
    case 'asks': {
      if (r.stands !== 'open') return { mark: 'none', said: t(r.stands === 'answered' ? 'activity.answered' : 'activity.expired') }
      // Never the command: this may be read by whoever sees the phone
      const { mark, said } = askSaid(r.job ?? { needs: r.session?.needs }, t)
      return { mark, said }
    }
    case 'done':
      if (!checks?.total) return { mark: 'done', said: t('activity.done') }
      return { mark: 'done', said: checks.passed < checks.total ? t('activity.partly', { n: checks.passed, total: checks.total }) : t('activity.passed', { n: checks.total }) }
    case 'failed': {
      const n = checks ? checks.total - checks.passed : 0
      return { mark: 'fail', said: n > 0 ? t(n === 1 ? 'activity.broke.one' : 'activity.broke', { n }) : t('activity.failed') }
    }
    case 'replied':
      return { mark: 'none', said: t('activity.replied') }
    case 'limit':
      return of ? { mark: 'pause', said: limitSaid(of.limit ?? {}, now, language, t) } : { mark: 'run', said: t('activity.resumed') }
    case 'switched':
      return { mark: 'run', said: t('activity.switched') }
  }
}

export const activityLine = (r: ActivityRow, now: number, language: Language, t: Say): Line => ({
  title: nameOf(r.job?.title ?? r.session?.title ?? '', t),
  ...saidOf(r, now, language, t),
  when: whenOf(r.at, now, language, t)
})

export function activityDays(rows: readonly ActivityRow[], now: number, language: Language, t: Say): { title: string; data: ActivityRow[] }[] {
  const days = new Map<string, ActivityRow[]>()
  for (const r of rows) {
    const title = dayOf(r.at, now, language, t)
    days.set(title, [...(days.get(title) ?? []), r])
  }
  return [...days].map(([title, data]) => ({ title, data }))
}

export const agentOfRow = ({ job, session }: ActivityRow): { name: string; mark?: string } | null => (job ? (job.agent === undefined ? null : { name: job.agent, mark: job.mark }) : agentOf(session!))

/** What a press on it does: what waits is answered here where this phone may, and anything else is seen where it is. */
export function openOf(r: ActivityRow, c: Pick<ComputerView, 'runtimeId' | 'may' | 'state' | 'sessions' | 'projects'>, t: Say): { ask: Asking } | { to: Href } {
  const { job } = r
  if (!job) return { to: { pathname: '/talk/[computer]/[id]', params: { computer: c.runtimeId, id: r.session!.id } } }
  const { asks, needs, id } = job
  if (r.what === 'asks' && r.stands === 'open' && asks && canAnswer(c, asks))
    return { ask: { asks, needs, name: nameOf(job.title, t), agent: agentOfRow(r), place: c.projects.value?.find((p) => p.id === job.projectId)?.name, job: id } }
  return { to: { pathname: '/job/[computer]/[id]', params: { computer: c.runtimeId, id } } }
}

/** What a notice of `id` is of now: the row, or the later one of the same Job or session. Null where there is none any more. */
export function noticeAt(rows: readonly ActivityRow[] | null, id: string, subject?: string): { row: ActivityRow; said?: Key } | null {
  const row = rows?.find((r) => r.id === id)
  if (!row) {
    const later = subject === undefined ? undefined : rows?.find((r) => subjectOf(r) === subject)
    return later ? { row: later } : null
  }
  return row.what === 'asks' && row.stands !== 'open' ? { row, said: row.stands === 'answered' ? 'ask.taken' : 'ask.over' } : { row }
}

/** How many wait for the person. */
export const badge = (c: Pick<ComputerView, 'activity'> | undefined): number => c?.activity.value?.filter((r) => r.what === 'asks' && r.stands === 'open').length ?? 0
