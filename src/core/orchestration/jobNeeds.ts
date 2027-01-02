// What of every project's Jobs needs a person (IDE-04): the open questions, the workers at a prompt, the usage limits they
// stand at, and each Job's newest Run where it ended. Folded from the same state and by the same Task rule as the Jobs view
// (view.ts), so the list cannot say what that screen does not. Main-side, as view.ts is (node:path).
import { jobName } from '../findings/make'
import type { JobTask, NeedItem, NeedsPersonKind, WorktreeInfo } from '../types'
import { repoPathOf } from '../worktrees/repo'
import { runMoves } from './command'
import { askedFor } from './exec/permissionText'
import { findProjectByPath, nameFromPath } from './projects'
import { outcomeOfTasks, runEndOf, withoutSupersededLifecycle } from './running'
import type { OrchState } from './state'
import type { Job, JobRun, Task } from './types'
import { foldIndex, jobTaskOf, type FoldIndex } from './view'

export interface JobNeedsFrom {
  /** As snapshotFor takes them (view.ts). */
  isKnownSession: (sessionId: string) => boolean
  needsPersonOf: (sessionId: string) => NeedsPersonKind | null
  worktrees: WorktreeInfo[]
  /** What a worker at its own prompt asks, and since when, where the app knows. */
  waitOf: (sessionId: string) => { detail?: string; at?: number }
  /** Whether a session is running, of any kind: one outside may drive a Run (`externalCoordinatorSessionId`). True where it
   *  cannot be told. */
  isLiveSession: (sessionId: string) => boolean
  now: string
}

export interface JobNeeds {
  items: NeedItem[]
  /** The workers these lines speak for: each is its Job's line and never a session's too. */
  sessions: Set<string>
}

const FAILED: ReadonlySet<string> = new Set(['failed', 'timed-out', 'error'])

/** Epoch ms of a stored time, or nothing for one that does not parse. */
const timeOf = (iso: string | undefined): number | undefined => {
  const ms = iso === undefined ? NaN : Date.parse(iso)
  return Number.isFinite(ms) ? ms : undefined
}

/** The folder a path is in, by its registered project or else by itself, as jobsForProject reads it. */
export function projectOfPath(state: OrchState, worktrees: WorktreeInfo[], path: string): NeedItem['project'] {
  const root = repoPathOf(worktrees, path)
  const known = findProjectByPath(state, root)
  return known ? { path: known.path, name: known.name } : { path: root, name: nameFromPath(root) }
}

export function jobNeedsOf(state: OrchState, from: JobNeedsFrom): JobNeeds {
  const ix = foldIndex(state)
  const items: NeedItem[] = []
  const sessions = new Set<string>()
  for (const job of state.jobs) {
    const runs = [...(ix.runsByJob.get(job.id) ?? [])].sort((a, b) => b.ordinal - a.ordinal || b.createdAt.localeCompare(a.createdAt))
    if (runs.length === 0) continue
    const registered = job.projectId === undefined ? undefined : state.projects.find((p) => p.id === job.projectId)
    const line = (run: JobRun): Pick<NeedItem, 'title' | 'project' | 'open'> => ({
      title: jobName(job),
      project: registered ? { path: registered.path, name: registered.name } : projectOfPath(state, from.worktrees, job.cwd),
      open: { runId: run.id }
    })
    for (const run of [...runs].reverse()) items.push(...openOf(state, ix, run, line, from, sessions))
    const newest = runs[0]
    const end = endOf(state, ix, newest) ?? stoppedOf(state, ix, job, newest, from)
    if (end) items.push({ ...end, ...line(newest) })
  }
  return { items, sessions }
}

/** What of one Run waits now: a line for each Task that asks something, and one for its limits. */
function openOf(state: OrchState, ix: FoldIndex, run: JobRun, line: (run: JobRun) => Pick<NeedItem, 'title' | 'project' | 'open'>, from: JobNeedsFrom, sessions: Set<string>): NeedItem[] {
  const tasks = ix.tasksByRun.get(run.id) ?? []
  const out: NeedItem[] = []
  const resets: Array<number | undefined> = []
  for (const task of tasks) {
    // Only a Task with an open question or attempt can wait: the rest is not folded
    const running = (ix.dispatchesByTask.get(task.id) ?? []).some((d) => !d.outcome && !d.endedAt)
    if (!running && !ix.openGatesByTask.has(task.id)) continue
    const t = jobTaskOf(ix, task, from.isKnownSession, from.needsPersonOf)
    const ask = askOf(state, t, tasks.length > 1, from)
    if (ask) out.push({ kind: 'waiting', ...ask, ...line(run) })
    if (t.waiting?.reason === 'waiting') resets.push(timeOf(t.waiting.resetsAt))
    if (t.sessionId !== undefined && (ask || t.waiting)) sessions.add(t.sessionId)
  }
  if (resets.length > 0) {
    const known = resets.filter((r) => r !== undefined)
    out.push({ key: `limit:${run.id}`, kind: 'limit', ...line(run), ...(known.length > 0 ? { resetsAt: Math.min(...known) } : {}) })
  }
  return out
}

/** What one Task asks: the leave its external agent waits for, its oldest question, or its worker's own screen. One line,
 *  as one answer moves it on. */
function askOf(state: OrchState, t: JobTask, several: boolean, from: JobNeedsFrom): Pick<NeedItem, 'key' | 'ask' | 'detail' | 'at'> | null {
  const since = (iso: string | undefined): { at?: number } => {
    const at = timeOf(iso)
    return at === undefined ? {} : { at }
  }
  if (t.permissionAsk) {
    const { id, question } = t.permissionAsk
    return { key: `question:${id}`, ask: 'permission', detail: askedFor(question), ...since(state.messages.find((m) => m.id === id)?.createdAt) }
  }
  if (t.gate) {
    const { id, question } = t.gate
    return { key: `question:${id}`, ask: 'question', detail: question, ...since(state.gates.find((g) => g.id === id)?.createdAt) }
  }
  if (!t.needsPerson) return null
  const wait = t.sessionId === undefined ? {} : from.waitOf(t.sessionId)
  const detail = wait.detail ?? (several ? t.title : undefined)
  // A worker on another computer has no session here
  return { key: `session:${t.sessionId ?? t.id}`, ask: t.needsPerson.kind, ...(detail !== undefined ? { detail } : {}), ...(wait.at !== undefined ? { at: wait.at } : {}) }
}

/** A Run that stands still at a Task that failed: tries are left to it, so the Run has not ended, and nothing makes one. */
function stoppedOf(state: OrchState, ix: FoldIndex, job: Job, run: JobRun, from: JobNeedsFrom): Omit<NeedItem, 'title' | 'project' | 'open'> | null {
  const broke = withoutSupersededLifecycle(ix.owned.get(run.id) ?? []).filter((t) => t.status === 'failed')
  if (broke.length === 0 || run.paused === true || job.paused === true || runMoves(state, job, run, from.now)) return null
  // What is next is that session's to say, as its workers' questions are (inbox.ts unattendedQuestions)
  if (run.externalCoordinatorSessionId !== undefined && from.isLiveSession(run.externalCoordinatorSessionId)) return null
  const at = Math.max(...broke.map((t) => Date.parse(t.updatedAt)))
  return { key: `run:${run.id}`, kind: 'failed', ...(Number.isFinite(at) ? { at } : {}), detail: broke[0].title }
}

/** How the Job's newest Run ended, or null while it goes on. */
function endOf(state: OrchState, ix: FoldIndex, run: JobRun): Omit<NeedItem, 'title' | 'project' | 'open'> | null {
  const tasks = withoutSupersededLifecycle(ix.owned.get(run.id) ?? [])
  const outcome = outcomeOfTasks(tasks)
  if (outcome === 'running') return null
  const checks = checksOf(tasks)
  const broke = checks === undefined || checks.failed.length === 0 ? tasks.find((t) => t.status === 'failed')?.title : undefined
  const at = runEndOf(state, run)
  return {
    key: `run:${run.id}`,
    kind: outcome === 'failed' ? 'failed' : 'done',
    ...(Number.isFinite(at) ? { at } : {}),
    ...(outcome === 'failed' && broke !== undefined ? { detail: broke } : {}),
    ...(checks ? { checks } : {})
  }
}

const checksOf = (tasks: readonly Task[]): NeedItem['checks'] => {
  const checks = tasks.flatMap((t) => t.checks ?? []).filter((c) => !c.skipped)
  return checks.length === 0
    ? undefined
    : { passed: checks.filter((c) => c.status === 'passed').length, total: checks.length, failed: checks.filter((c) => FAILED.has(c.status)).map((c) => c.name) }
}
