// What the screen of a result says (Mobile M3c design §6). What comes first is what Astera saw, never what the agent reports,
// and what was seen of a state that is not the present one is said as earlier.
import type { CheckRow, FileRow, FilesRead, Finding, TaskResult, TaskRow } from '../../../../packages/mobile-client/src'
import type { Palette } from '../ui/theme'
import type { Key, Language, Say } from '../words'
import { agentName, type Mark } from './jobs'
import { clock, elapsed, took } from './time'

export interface Headline {
  mark: Mark
  key: Key
  params?: Record<string, number>
}

/** What a screen shows of something read again and again: while the Task is worked on, what was read stays where a later reading
 *  failed, since another comes. */
export const shownOf = <G extends object>(got: G | null, last: G | null, over: boolean): G | null => (got !== null && 'problem' in got && !over ? null : got) ?? last ?? got
export const isOver = ({ status }: Pick<TaskRow, 'status'>): boolean => status === 'completed' || status === 'failed'

/** One that is over, or was checked before it was sent back. */
export const opens = (task: TaskRow, namesOnly: boolean): boolean => !namesOnly && !task.added && (isOver(task) || task.checks !== undefined)

const UNDER_WAY: Partial<Record<TaskResult['status'], Headline>> = {
  pending: { mark: 'pause', key: 'result.pending' },
  ready: { mark: 'pause', key: 'result.pending' },
  dispatched: { mark: 'run', key: 'result.working' },
  validating: { mark: 'run', key: 'result.checking' },
  reviewing: { mark: 'run', key: 'result.reviewing' },
  blocked: { mark: 'ask', key: 'result.blocked' },
  unknown: { mark: 'none', key: 'job.unknown' }
}
const WHY = { failed: 'result.check.failed', 'timed-out': 'result.check.late', error: 'result.check.error' } as const satisfies Partial<Record<CheckRow['status'], Key>>
export const isBad = (c: CheckRow): c is CheckRow & { status: keyof typeof WHY } => !c.skipped && Object.hasOwn(WHY, c.status)
/** How many of its tests failed; 0 where it does not say. */
const failedOf = (c: CheckRow): number => (c.status === 'failed' ? (c.tests?.failed ?? 0) : 0)

/** What was checked is of what the work is now. */
export const isCurrent = (r: TaskResult): boolean => isOver(r) && !r.recheck && !r.commit.changed

const REVIEWS: Record<NonNullable<TaskResult['review']>['verdict'], Headline> = {
  approved: { mark: 'done', key: 'result.review.passed' },
  'changes-requested': { mark: 'fail', key: 'result.review.failed' },
  unknown: { mark: 'none', key: 'result.review.unknown' }
}
export const reviewLine = (review: TaskResult['review']): Headline => REVIEWS[review?.verdict ?? 'unknown']

export function headline(r: TaskResult): Headline {
  if (r.recheck) return { mark: 'run', key: 'result.again' }
  const now = UNDER_WAY[r.status]
  if (now) return now
  if (r.commit.changed) return { mark: 'ask', key: 'result.stale' }
  const bad = r.checks.find(isBad)
  if (bad) {
    const n = failedOf(bad)
    return n > 0 ? { mark: 'fail', key: n === 1 ? 'result.tests.one' : 'result.tests', params: { n } } : { mark: 'fail', key: WHY[bad.status] }
  }
  if (r.review?.verdict === 'changes-requested') return reviewLine(r.review)
  if (r.status === 'failed') return { mark: 'fail', key: 'result.failed' }
  if (r.checks.some((c) => c.skipped)) return { mark: 'none', key: 'result.skipped' }
  if (r.review?.verdict === 'unknown') return reviewLine(r.review)
  const seen = r.checks.length > 0 ? r.checks.every((c) => c.status === 'passed') : r.review?.verdict === 'approved'
  return seen ? { mark: 'done', key: 'result.passed' } : { mark: 'none', key: 'result.unchecked' }
}

export function underHeadline(r: TaskResult, now: number, language: Language, t: Say): string {
  if (r.recheck) return t('result.again.sub', { when: clock(Date.parse(r.recheck.at) || now, language) })
  if (isOver(r) && r.commit.changed) return t('result.stale.sub')
  const { startedAt, endedAt } = r
  const time = startedAt === undefined ? '' : !isOver(r) ? elapsed(startedAt, now, t) : endedAt === undefined ? '' : took(startedAt, endedAt, t)
  return [r.agent === undefined ? '' : agentName(r.agent), time].filter(Boolean).join(', ')
}

/** The check whose findings are listed by themselves, and whether those are tests. */
export function failuresOf(r: TaskResult): { check: CheckRow; tests: boolean } | null {
  const check = isCurrent(r) ? r.checks.find((c) => isBad(c) && c.failures.length > 0) : undefined
  return check ? { check, tests: failedOf(check) > 0 } : null
}
/** The other checks. */
export function restOf(r: TaskResult): CheckRow[] {
  const listed = failuresOf(r)?.check
  const rest = r.checks.filter((c) => c !== listed)
  return [...rest.filter(isBad), ...rest.filter((c) => !isBad(c))]
}

export type Ink = keyof Palette & ('good' | 'bad' | 'warn' | 'dim')

export function checkSaid(c: CheckRow, t: Say): { ink: Ink; said: string } {
  if (c.skipped) return { ink: 'dim', said: t('check.skipped') }
  switch (c.status) {
    case 'passed':
      return { ink: 'good', said: c.tests && c.tests.passed > 0 ? t('check.passed.tests', { n: c.tests.passed }) : t('check.passed') }
    case 'failed':
      return { ink: 'bad', said: failedOf(c) > 0 ? t('check.failed.tests', { n: failedOf(c) }) : t('check.failed') }
    case 'timed-out':
      return { ink: 'bad', said: t('check.late') }
    case 'error':
      return { ink: 'bad', said: t('check.error') }
    case 'not-run':
      return { ink: 'dim', said: t('check.not-run') }
  }
}

export const short = (commit: string): string => commit.slice(0, 7)
/** Which commit the checks are of, in three: before it, the commit, after it. That the code is at that one still is said only
 *  where the computer says both. */
export function commitSaid({ checked, now }: TaskResult['commit'], t: Say): [string, string, string] | null {
  if (checked === undefined) return null
  const [before, after] = t(now === checked ? 'result.commit.same' : 'result.commit.checked', { commit: '\n' }).split('\n')
  return [before, short(checked), after]
}

/** Of a result whose code changed since: the commit its checks ran on, and the one it is at where that is another. */
export function commitsOf({ checked, now }: TaskResult['commit']): [title: 'result.commit.then' | 'result.commit.now', commit: string][] {
  const rows: ReturnType<typeof commitsOf> = []
  if (checked !== undefined) rows.push(['result.commit.then', checked])
  if (now !== undefined && now !== checked) rows.push(['result.commit.now', now])
  return rows
}

export interface FilesSaid {
  title: string
  sub?: string
  /** Over all of them. */
  lines?: { added: number; removed: number }
  opens: boolean
}
export function filesSaid(f: FilesRead, r: Pick<TaskResult, 'computer' | 'status'>, t: Say): FilesSaid {
  if (f.none) return { title: t('files'), sub: f.none === 'git-failed' ? t('files.unread') : r.computer !== undefined && !isOver(r) ? t('files.away', { computer: r.computer }) : t('files.unrecorded'), opens: false }
  if (f.total === 0) return { title: t('files.none'), opens: false }
  const sum = (of: (x: FileRow) => number | undefined): number => f.files.reduce((n, x) => n + (of(x) ?? 0), 0)
  const whole = f.total === f.files.length
  return { title: t(f.total === 1 ? 'files.one' : 'files.count', { n: f.total }), ...(whole ? { lines: { added: sum((x) => x.added), removed: sum((x) => x.removed) } } : {}), opens: f.files.length > 0 }
}

/** Nothing to say of them yet: the computer writes down where an attempt began once it has begun. */
export const isEarly = (f: FilesRead, r: Pick<TaskResult, 'computer' | 'status'>): boolean => f.none === 'not-recorded' && r.computer === undefined && !isOver(r)

export const severityOf = {
  critical: { ink: 'bad', key: 'finding.critical' },
  high: { ink: 'bad', key: 'finding.high' },
  medium: { ink: 'warn', key: 'finding.medium' },
  low: { ink: 'dim', key: 'finding.low' },
  info: { ink: 'dim', key: 'finding.info' }
} as const satisfies Record<Finding['severity'], { ink: Ink; key: Key }>

const GRAVEST = Object.keys(severityOf)
export function findingsOf(all: readonly Finding[]): { must: Finding[]; other: Finding[] } {
  const sorted = [...all].sort((a, b) => GRAVEST.indexOf(a.severity) - GRAVEST.indexOf(b.severity))
  return { must: sorted.filter((f) => f.blocking), other: sorted.filter((f) => !f.blocking) }
}

/** Where a finding is, and the changed file that is. */
export function locationOf({ file, line }: Pick<Finding, 'file' | 'line'>, files: readonly FileRow[]): { said: string; file?: string } | null {
  if (file === undefined) return null
  const path = file.replaceAll('\\', '/').replace(/^\.\//, '')
  const id = files.find((f) => f.path === path)?.id
  return { said: line === undefined ? path : `${path}:${line}`, ...(id === undefined ? {} : { file: id }) }
}
