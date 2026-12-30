// What the lists of Jobs, and the Tasks of one, say: which section a Job is in and the words of its line. The computer gives
// states and times; how they are said is the app's.
import type { ChangeEnd, ComputerView, JobDetail, JobRow, TaskRow, View } from '../../../../packages/mobile-client/src'
import type { Language, Say } from '../words'
import { whyNot } from './changes'
import { at, due, elapsed, took } from './time'
import type { Said } from './toast'
import { plain } from './words'

export type Mark = 'ask' | 'run' | 'pause' | 'done' | 'fail' | 'none'
export interface Line {
  title: string
  mark: Mark
  said: string
  /** Under that: a command as it would be run. */
  code?: string
  /** Under that: more of what is asked. */
  more?: string
  when: string
}

/** Whether the computer has said that it has no such Job for this phone: one that is in no list may only not be read yet. */
export const isMissing = (read: View<unknown> | null): boolean => read?.problem?.say === 'gone' || read?.problem?.say === 'not-allowed'

export const SECTIONS = ['waiting', 'running', 'later', 'today', 'before'] as const
export type Section = (typeof SECTIONS)[number]

const isOver = (j: JobRow): boolean => j.outcome === 'completed' || j.outcome === 'failed'
const waits = (j: JobRow): boolean => !isOver(j) && (j.needs !== undefined || j.questionsOpen > 0)
const time = (iso: string): number => Date.parse(iso) || 0
const began = (j: JobRow): number => time(j.startedAt ?? j.createdAt)
const ended = (j: JobRow): number => time(j.endedAt ?? j.startedAt ?? j.createdAt)
const asked = (j: JobRow): number => (j.askedAt ? time(j.askedAt) : began(j))

export function jobSections(jobs: readonly JobRow[], now: number): Record<Section, JobRow[]> {
  const day = new Date(now)
  const today = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime()
  const of = (is: (j: JobRow) => boolean, by: (j: JobRow) => number): JobRow[] => jobs.filter(is).sort((a, b) => by(b) - by(a))
  return {
    waiting: of(waits, (j) => -asked(j)),
    running: of((j) => !waits(j) && !isOver(j) && j.outcome !== 'pending', began),
    later: of((j) => !waits(j) && j.outcome === 'pending', (j) => time(j.createdAt)),
    today: of((j) => isOver(j) && ended(j) >= today, ended),
    before: of((j) => isOver(j) && ended(j) < today, ended)
  }
}

export const nameOf = (title: string, t: Say): string => plain(title) || t('job.untitled')

/** Claude and Codex are said by their kind, every other agent by the name it was given. */
export const agentName = (agent: string): string => (agent === 'claude' ? 'Claude' : agent === 'codex' ? 'Codex' : plain(agent))

const askSaid = (w: Pick<JobRow, 'needs' | 'ask' | 'choices'>, t: Say): Pick<Line, 'mark' | 'said' | 'code' | 'more'> => {
  if (w.needs === 'permission') return { mark: 'ask', said: t('job.asks.permission'), ...(w.ask ? { code: plain(w.ask) } : {}) }
  if (w.needs === 'input') return { mark: 'ask', said: t('job.asks.input') }
  return { mark: 'ask', said: (w.ask && plain(w.ask)) || t('job.asks.answer'), ...(w.choices ? { more: t('job.choices', { n: w.choices }) } : {}) }
}

export function jobLine(j: JobRow, now: number, language: Language, t: Say): Line {
  const title = nameOf(j.title, t)
  if (waits(j)) return { title, ...askSaid(j, t), when: j.askedAt ? elapsed(j.askedAt, now, t) : '' }
  if (isOver(j)) {
    const { passed, total } = j.checks ?? { passed: 0, total: 0 }
    const good = j.outcome === 'completed'
    const said = passed < total ? t('job.partly', { n: passed, total }) : good && total > 0 ? t('job.passed', { n: total }) : t(good ? 'job.done' : 'job.failed')
    return { title, mark: good ? 'done' : 'fail', said, when: j.endedAt ? at(j.endedAt, now, language, t) : '' }
  }
  const when = j.startedAt ? elapsed(j.startedAt, now, t) : ''
  switch (j.outcome) {
    case 'running':
      if (j.limit) return { title, mark: 'pause', said: limitSaid(j.limit, now, language, t), when }
      return { title, mark: 'run', said: (j.now && plain(j.now)) || t('job.running'), when }
    case 'paused':
      return { title, mark: 'pause', said: t('job.paused'), when }
    case 'pending':
      return { title, mark: 'pause', said: t(j.scheduled ? 'job.scheduled' : 'job.pending'), when: '' }
    default:
      return { title, mark: 'none', said: t('job.unknown'), when }
  }
}

/** When the limit ends is said while that is still to come. */
export const limitSaid = ({ resetsAt }: { resetsAt?: string }, now: number, language: Language, t: Say): string => {
  const when = resetsAt !== undefined && Date.parse(resetsAt) > now ? due(resetsAt, now, language, t) : ''
  return when ? t('task.limit', { when }) : t('task.limited')
}

const withTime = (what: string, time: string, t: Say): string => (time ? t('task.time', { what, time }) : what)

/** `paused`: its Job is. */
export function taskLine(task: TaskRow, now: number, language: Language, t: Say, paused = false): Line {
  const title = task.added ? 'GitHub' : nameOf(task.title, t)
  const line = (mark: Mark, said: string): Line => ({ title, mark, said, when: '' })
  const over = task.status === 'completed' || task.status === 'failed'
  if (!over && (task.needs || task.status === 'blocked')) return { title, ...askSaid(task, t), when: task.askedAt ? elapsed(task.askedAt, now, t) : '' }
  if (over) {
    const good = task.status === 'completed'
    const passed = good && task.checks !== undefined && task.checks.passed === task.checks.total
    const what = t(passed ? 'task.passed' : good ? 'job.done' : 'job.failed')
    const tried = task.attempts ? t('task.try', { n: task.attempts, what }) : what
    return line(good ? 'done' : 'fail', withTime(tried, task.startedAt && task.endedAt ? took(task.startedAt, task.endedAt, t) : '', t))
  }
  if (task.limit) return line('pause', limitSaid(task.limit, now, language, t))
  // Under a minute there is no time worth saying
  const since = task.startedAt && now - Date.parse(task.startedAt) >= 60_000 ? elapsed(task.startedAt, now, t) : ''
  const agent = task.agent === undefined ? '' : agentName(task.agent)
  switch (task.status) {
    case 'dispatched':
      if (paused && !task.working) return line('pause', t('task.stopped'))
      return line('run', withTime(task.working && agent ? t('task.working', { agent }) : t('job.running'), since, t))
    case 'reviewing':
      return line('run', withTime(agent ? t('task.reviewing', { agent }) : t('task.review'), since, t))
    case 'validating':
      return line('run', withTime(t('task.checking'), since, t))
    case 'ready':
      return line('pause', t('job.pending'))
    case 'pending':
      return line('pause', t('task.before'))
    default:
      return line('none', t('job.unknown'))
  }
}

export type JobAct = 'pause' | 'resume'
export const COMMANDS = { pause: 'runs-stop', resume: 'runs-resume' } as const satisfies Record<JobAct, string>

/** What this phone may do with the run of a Job now. */
export function jobAct(job: JobRow, may: ComputerView['may']): JobAct | null {
  const act = job.runId === undefined ? null : job.outcome === 'running' ? 'pause' : job.outcome === 'paused' ? 'resume' : null
  return act && may(COMMANDS[act]) === null ? act : null
}

/** What a pause does, before it is done: whoever works stops, and their Task begins anew with somebody else. */
export function pauseSaid(job: JobDetail, t: Say): string {
  const who = [...new Set((job.tasks ?? []).flatMap((x) => (x.working && x.agent !== undefined ? [agentName(x.agent)] : [])))]
  return who.length > 0 ? t('pause.with', { who: who.join(', ') }) : t('pause.sub')
}

/** What became of it; null where the Job itself shows it. */
export function actSaid(end: ChangeEnd, act: JobAct, t: Say): Said | null {
  if (end.at === 'done') return null
  if (end.at === 'lost') return { title: t('sent.lost'), sub: t('act.lost'), good: false }
  const say = end.at === 'refused' ? end.said.say : 'busy'
  const sub = say === 'busy' ? t('act.again') : say === 'gone' ? t('job.gone') : end.at === 'refused' && say !== 'unknown' ? t(whyNot(end.said, null)) : t('act.pc')
  return { title: t(`${act}.failed`), sub, good: false }
}
