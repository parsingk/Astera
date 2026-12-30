// What a Task came to (Mobile M3c design §6): what Astera checked and saw of it, what its agent says of it, the files it changed,
// one file's diff and one check's output. Each is read when its screen asks (computers.ts `read`) and kept nowhere.
import { count, oneOf, rows, text, textsOf } from './fields'
import { ASK_WHYS, RECHECK_WHYS, type AskWhy, type RecheckWhy } from './says'
import { TASK_STATUSES, type TaskRow } from './views'
import { isRecord } from './wire'

/** `true` where the computer would do it now, else why not; `unknown` where it gives a reason nobody here knows. */
export interface TaskNext {
  ask: true | AskWhy | 'unknown'
  recheck: true | RecheckWhy | 'unknown'
}
export interface CheckRow {
  id: string
  name: string
  /** `not-run`: one before it failed. `error`: it could not be made, or could not tell. */
  status: 'passed' | 'failed' | 'timed-out' | 'not-run' | 'error'
  /** A person let the work go on without it. */
  skipped?: true
  exitCode?: number
  /** Only where it writes a report of its tests. */
  tests?: { passed: number; failed: number; skipped: number }
  /** What it found, as its report has it; `more` of them the computer did not keep. */
  failures: { file?: string; line?: number; name: string; detail?: string }[]
  more: number
  /** The end of what it printed can be read (`tasks-check-output`). */
  output: boolean
  summary?: string
}
export interface Finding {
  id: string
  title: string
  text: string
  /** The work does not pass while it stands. */
  blocking: boolean
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info'
  file?: string
  line?: number
}
export interface TaskResult extends Pick<TaskRow, 'title' | 'status' | 'agent' | 'mark' | 'startedAt' | 'endedAt'> {
  runId: string
  projectId?: string
  /** Which time it was sent back this is of, from 1. One that was sent back and is not begun again is told by what it last came
   *  to. */
  revision: number
  checks: CheckRow[]
  /** `agent` and `mark` as a row has them; no `agent` where nobody says who it was. */
  review: { agent?: string; mark?: string; verdict: 'approved' | 'changes-requested' | 'unknown'; blocking: number } | null
  findings: Finding[]
  /** Its agent's own words, which nobody checked. */
  report: string | null
  /** The commit the checks ran on and the one the code is at. `changed`: it is not what they ran on any more. */
  commit: { checked?: string; now?: string; changed: boolean }
  /** The other computer it is worked on. */
  computer?: string
  /** Its checks run again, since then. */
  recheck?: { at: string }
  /** Why they could not, the last time. */
  recheckFailed?: string
  next: TaskNext
}

const numbersOf = <K extends string>(v: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, number>> =>
  Object.fromEntries(keys.flatMap((k) => (typeof v[k] === 'number' ? [[k, v[k]]] : []))) as Partial<Record<K, number>>

const checkRow = (v: unknown): CheckRow[] => {
  if (!isRecord(v) || !text(v.configId) || !text(v.name)) return []
  const failures = (Array.isArray(v.diagnostics) ? v.diagnostics : []).flatMap((d) => (isRecord(d) && text(d.message) ? [{ ...textsOf(d, ['file', 'detail']), ...numbersOf(d, ['line']), name: d.message }] : []))
  const { passed, failed, skipped } = isRecord(v.tests) ? v.tests : {}
  return [
    {
      id: v.configId,
      name: v.name,
      status: oneOf(v.status, ['passed', 'failed', 'timed-out', 'not-run', 'error'], 'error'),
      ...(v.skipped === true ? { skipped: true as const } : {}),
      ...numbersOf(v, ['exitCode']),
      ...(typeof passed === 'number' && typeof failed === 'number' ? { tests: { passed, failed, skipped: count(skipped) } } : {}),
      failures,
      more: Math.max(0, count(v.diagnosticsTotal) - failures.length),
      output: count(v.outputTailLength) > 0,
      ...textsOf(v, ['summary'])
    }
  ]
}
const findings = rows<Finding>((v) =>
  text(v.title) && text(v.description)
    ? {
        id: v.id as string,
        title: v.title,
        text: v.description,
        blocking: v.blocking === true,
        severity: oneOf(v.severity, ['critical', 'high', 'medium', 'low', 'info'], 'info'),
        ...textsOf(v, ['file']),
        ...numbersOf(v, ['line'])
      }
    : null
)

/** The answer of `tasks-result`. */
export function taskResult(body: unknown): TaskResult | null {
  if (!isRecord(body) || !text(body.runId) || !isRecord(body.task) || !text(body.task.title)) return null
  const { task } = body
  const seen = isRecord(body.observed) ? body.observed : {}
  const next = isRecord(body.next) ? body.next : {}
  const review = isRecord(seen.review) ? seen.review : null
  // The result calls an account's reviewer by the account's id; of another computer's review it is the only word
  const reviewer = isRecord(task.reviewedBy) ? textsOf(task.reviewedBy, ['agent', 'mark']) : text(body.computer) && text(review?.reviewer) && review.reviewer !== '' ? { agent: review.reviewer } : {}
  const { checkedCommit: checked, currentCommit: now } = textsOf(seen, ['checkedCommit', 'currentCommit'])
  return {
    runId: body.runId,
    ...(text(body.project) ? { projectId: body.project } : {}),
    title: task.title as string,
    status: oneOf(task.status, TASK_STATUSES, 'unknown'),
    revision: Math.max(1, count(body.revision)),
    ...textsOf(task, ['agent', 'mark', 'startedAt', 'endedAt']),
    checks: Array.isArray(task.checks) ? task.checks.flatMap(checkRow) : [],
    review: review && { ...reviewer, verdict: oneOf(review.verdict, ['approved', 'changes-requested'], 'unknown'), blocking: count(review.blocking) },
    findings: findings(task.reviewIssues) ?? [],
    report: isRecord(body.report) && text(body.report.text) ? body.report.text : null,
    commit: { ...(checked ? { checked } : {}), ...(now ? { now } : {}), changed: seen.changedSinceChecks === true },
    ...textsOf(body, ['computer']),
    ...(isRecord(task.recheck) && text(task.recheck.at) ? { recheck: { at: task.recheck.at } } : {}),
    ...textsOf(task, ['recheckFailed']),
    next: { ask: next.ask === true || oneOf(next.ask, ASK_WHYS, 'unknown'), recheck: next.recheck === true || oneOf(next.recheck, RECHECK_WHYS, 'unknown') }
  }
}

export interface FileRow {
  id: string
  path: string
  /** What it was called before. */
  from?: string
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  added?: number
  removed?: number
  binary: boolean
}
export interface FilesRead {
  files: FileRow[]
  /** How many there are, of which the computer lists the first. */
  total: number
  /** Nobody can say which files: no commit was written down for it, or they cannot be read any more. */
  none?: 'not-recorded' | 'git-failed'
}
const fileRows = rows<FileRow>((v) =>
  text(v.path)
    ? {
        id: v.id as string,
        path: v.path,
        ...(text(v.oldPath) ? { from: v.oldPath } : {}),
        status: oneOf(v.status, ['added', 'modified', 'deleted', 'renamed'], 'modified'),
        ...(typeof v.additions === 'number' ? { added: v.additions } : {}),
        ...(typeof v.deletions === 'number' ? { removed: v.deletions } : {}),
        binary: v.binary === true
      }
    : null
)

/** The answer of `runs-changed-files`: what git saw, never what an agent says it changed. */
export function filesRead(body: unknown): FilesRead | null {
  if (!isRecord(body)) return null
  if (body.git === null) return { files: [], total: 0, none: body.unavailable === 'not-recorded' ? 'not-recorded' : 'git-failed' }
  const files = isRecord(body.git) ? fileRows(body.git.files) : null
  return files && { files, total: Math.max(files.length, count((body.git as Record<string, unknown>).total)) }
}

export interface DiffRead {
  file: FileRow
  /** As git writes it. */
  patch: string
  /** It goes on where the computer stopped. */
  cut: boolean
}
/** The answer of `runs-diff`. */
export function diffRead(body: unknown): DiffRead | null {
  if (!isRecord(body) || !text(body.diff)) return null
  const file = fileRows([body.file])?.[0]
  return file ? { file, patch: body.diff, cut: body.truncated === true } : null
}

/** The answer of `tasks-check-output`: the end of what a failed check printed. */
export const outputRead = (body: unknown): string | null => (isRecord(body) && text(body.text) ? body.text : null)
