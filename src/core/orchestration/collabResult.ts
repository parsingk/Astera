// `tasks result` (universal agents Task 11, the plan's task-result): what a delegated Task came to, for the agent that
// delegated it. Two things are kept apart. `report` is the worker's own words (Dispatch.report), untrusted and never read
// for anything here. `observed` is what the Host itself recorded: the git range, the checks, the review. A status is the
// Host's reading of the Task's own state, never of the report; what the Host did not record is left out and said so in
// `limitations`, so an unknown is never shown as a success, a zero or a support.
//
// A revision with no attempt has nothing to answer, except a Task cancelled before that revision's first attempt
// (universal agents Task 15, fix round 1, the controller's ruling): its answer is the cancel, read from the Task's
// `cancelled` record, and every field that describes an attempt (the attempt, its worker, its report, its git range,
// its review and the diff ref) is left out rather than filled in. The delegator is told that outcome as any other
// (inbox.ts stampResultMessages), and both read it through resultStatusOf, so the answer and the message agree.
import type { AgentInstance } from '../agents/resolve'
import { catalogIdOf } from '../agents/catalog'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { presetOf } from '../settings/externalReviewers'
import { UNKNOWN_MODEL_PROVIDER } from '../modelProfiles/usage'
import { rangeOf } from './changedFiles'
import { commitDuty } from './exec/coordinator'
import { independenceOf } from './reviewer'
import type { OrchState } from './state'
import { revisionOf, type Dispatch, type ModelIndependence, type PlacementEvidence, type ReviewIndependence, type Task, type TaskStatus } from './types'

/** What `tasks result` answers. The attempt's fields (`attempt`, `agentId`, `instance`, `modelProviderId`, `modelId`,
 *  `modelProfileId`, `modelProfileName`, `sessionId`, `report`, `observed.baseCommit`, `observed.resultCommit`,
 *  `observed.review`, `refs.diff`) are absent only for a Task cancelled before the revision's first attempt, which had
 *  none. The model fields are the attempt's model profile, as its Dispatch recorded it at its start (model profiles design
 *  3.7): an attempt on no profile is the `unknown` provider, with no model id and no profile. */
export interface CollaborationResult {
  jobId: string
  runId: string
  taskId: string
  revision: number
  /** 1-based position of the reported attempt among this revision's attempts. */
  attempt?: number
  agentId?: string
  instance?: AgentInstance
  modelProviderId?: string
  modelId?: string
  modelProfileId?: string
  modelProfileName?: string
  sessionId?: string
  /** The other computer the attempt ran on, by name; `instance` and the checks' ids are then that computer's. */
  computer?: string
  status: ResultStatus
  taskStatus: TaskStatus
  /** The worker's own report: untrusted words, cut to their last REPORT_MAX characters. Null when it gave none. */
  report?: { text: string; untrusted: true } | null
  observed: {
    baseCommit?: string
    resultCommit?: string
    /** The commit `checks` ran on. */
    checkedCommit?: string
    /** The commit that work is at now, or was at when the next attempt began in its folder: read only in a worktree of its
     *  own (checkedCommit.ts), and absent when it could not be. */
    currentCommit?: string
    /** The code is not what the checks ran on any more: another commit, or edits in none. Never `false`: absent says
     *  nothing, `currentCommit` beside it that nothing changed. */
    changedSinceChecks?: true
    changedPaths: string[]
    checks: { evidenceId: string; configId: string; exitCode?: number; status: string }[]
    /** `independence` is the label the review Dispatch recorded (Dispatch.independence), when it recorded one;
     *  `modelIndependence` whether its reviewer ran another model (Dispatch.modelIndependence, model profiles design 3.11). */
    review?: {
      reviewer: string
      verdict: string
      blocking: number
      revision: number
      sameAgent: boolean
      independence?: ReviewIndependence
      modelIndependence?: ModelIndependence
    }
  }
  acceptanceCriteria: string[]
  limitations: string[]
  refs: { diff?: string; checks: string; transcript?: string }
}

export type ResultStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'blocked' | 'unknown'

export const dispatchRevision = (d: Dispatch): number => d.revision ?? 1

/** The attempts at a Task's work (a review is no attempt), oldest first. */
export const attemptsOf = (s: OrchState, taskId: string): Dispatch[] => s.dispatches.filter((d) => d.taskId === taskId && !d.review)

/** Task `task`'s attempts of revision `revision`, oldest first, out of `dispatches` (any list holding the Task's own). */
const revisionAttempts = (task: Task, dispatches: readonly Dispatch[], revision: number): Dispatch[] =>
  dispatches.filter((d) => d.taskId === task.id && !d.review && dispatchRevision(d) === revision)

/** The status decision of `tasks result`, alone: what Task `task` came to on `revision` (its current one by default), read
 *  from the Task and its last attempt of that revision out of `dispatches`, never from a report. `caveat` is what the
 *  status could not tell, for the answer's limitations. Null when there is nothing to answer: a Task in no Run, a
 *  revision above the Task's, or a revision with no attempt that no cancel ended. collaborationResultOf builds its answer
 *  on it and inbox.ts stampResultMessages tells the delegator from it, so the two never disagree. */
export function resultStatusOf(
  task: Task,
  dispatches: readonly Dispatch[],
  revision?: number
): { revision: number; status: ResultStatus; caveat?: string } | null {
  if (task.runId === undefined) return null
  const currentRevision = revisionOf(task)
  const asked = revision ?? currentRevision
  if (asked > currentRevision) return null
  const attempts = revisionAttempts(task, dispatches, asked)
  const last = attempts[attempts.length - 1]
  const superseded = asked === currentRevision ? undefined : `superseded by revision ${currentRevision}`
  if (last === undefined) {
    // Only a cancel ends a revision before its first attempt; a Task blocked first is told by its question's mail
    if (task.cancelled === undefined) return null
  } else if (last.outcome === undefined && last.endedAt === undefined) return { revision: asked, status: 'running' }
  if (task.cancelled?.confirmed) return { revision: asked, status: 'cancelled' }
  if (task.cancelled !== undefined) return { revision: asked, status: 'unknown', caveat: 'the cancel is not confirmed' }
  if (superseded !== undefined) return { revision: asked, status: last!.outcome === 'failed' ? 'failed' : 'unknown', caveat: superseded }
  const status = task.status === 'completed' ? 'succeeded' : task.status === 'failed' ? 'failed' : task.status === 'blocked' ? 'blocked' : 'unknown'
  return { revision: asked, status }
}

/** What the Host's own git read said the attempt's base..head changed (command.ts `tasks-result` reads it; this module is pure).
 *  `paths` are as git listed them, `total` how many it listed when that is more than are shown. `unavailable` says why there is
 *  none, as a limitation's words. */
export type ChangedPathsReading = { paths: string[]; total?: number } | { unavailable: string }

/** The attempt `tasks result` reports on `revision` (its current one by default): the last attempt of that revision. */
export function reportedAttemptOf(s: OrchState, taskId: string, revision?: number): Dispatch | undefined {
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task || task.runId === undefined) return undefined
  const reading = resultStatusOf(task, s.dispatches, revision)
  if (reading === null) return undefined
  return revisionAttempts(task, s.dispatches, reading.revision).at(-1)
}

/** The agent instance and catalog id of the Dispatch's worker. An external agent maps through its registration when the
 *  caller has it, else `custom.<ext id>` with what the Dispatch itself recorded. `tasks review` and the review start ask
 *  it of the implementer too (reviewer.ts independenceOf). */
export function workerOf(d: Dispatch, registrations: readonly (Pick<ExternalReviewer, 'id' | 'name' | 'command' | 'args' | 'preset'> & { env?: readonly { name: string; secret: boolean }[] })[]): { agentId: string; instance: AgentInstance } {
  if (d.externalAgent === undefined) return { agentId: d.provider, instance: { kind: 'account', provider: d.provider, accountIds: d.accountId !== '' ? [d.accountId] : [] } }
  const reg = registrations.find((r) => r.id === d.externalAgent!.id)
  if (reg === undefined) return { agentId: `custom.${d.externalAgent.id}`, instance: { kind: 'external', id: d.externalAgent.id, name: d.externalAgent.name, command: '', args: [] } }
  const preset = presetOf(reg)
  return {
    agentId: catalogIdOf(reg),
    instance: { kind: 'external', id: reg.id, name: reg.name, command: reg.command, args: [...reg.args], env: (reg.env ?? []).map((v) => ({ name: v.name, secret: v.secret })), ...(preset !== null ? { preset } : {}) }
  }
}

/** The review the Host ran on this revision's work, from the last review Dispatch of that revision. */
function reviewOf(
  s: OrchState,
  task: Task,
  revision: number,
  current: boolean,
  worker: Dispatch,
  registrations: readonly ExternalReviewer[]
): NonNullable<CollaborationResult['observed']['review']> | undefined {
  const reviews = s.dispatches.filter((d) => d.taskId === task.id && d.review === true && dispatchRevision(d) === revision)
  const last = reviews[reviews.length - 1]
  if (last === undefined) return undefined
  const reviewer = last.externalReviewer?.name ?? (last.accountId !== '' ? last.accountId : last.provider)
  // The one comparison every review asks (reviewer.ts independenceOf), of the instances the two Dispatches record
  const reviewerInstance: AgentInstance =
    last.externalReviewer !== undefined
      ? { kind: 'external', id: last.externalReviewer.id, name: last.externalReviewer.name, command: '', args: [] }
      : { kind: 'account', provider: last.provider, accountIds: last.accountId !== '' ? [last.accountId] : [] }
  const { sameAgent } = independenceOf(workerOf(worker, registrations).instance, reviewerInstance)
  // The Task keeps the issues of its last review only, so a past revision's verdict is not known
  const blocking = current ? (task.reviewIssues ?? []).filter((i) => i.blocking).length : 0
  const verdict = !current || last.outcome !== 'succeeded' ? 'unknown' : blocking > 0 ? 'changes-requested' : 'approved'
  return {
    reviewer,
    verdict,
    blocking,
    revision,
    sameAgent,
    ...(last.independence !== undefined ? { independence: last.independence } : {}),
    ...(last.modelIndependence !== undefined ? { modelIndependence: last.modelIndependence } : {})
  }
}

/** The review another computer ran on its own work. Not told who reviewed, it is taken as the worker's own agent. */
function reviewThere(e: PlacementEvidence, revision: number): NonNullable<CollaborationResult['observed']['review']> | undefined {
  if (!e.review) return undefined
  const { reviewer, verdict, blocking, sameAgent = true, independence } = e.review
  return { reviewer, verdict: verdict === 'accepted' ? 'approved' : 'changes-requested', blocking, revision, sameAgent, ...(independence !== undefined ? { independence } : {}) }
}

export function collaborationResultOf(
  s: OrchState,
  taskId: string,
  revision?: number,
  registrations: readonly ExternalReviewer[] = [],
  /** The Host's git read of the reported attempt's range. Absent: not read, so the paths are said to be not recorded. */
  changed?: ChangedPathsReading,
  /** Where the checked work is now, and whether it changed (checkedCommit.ts); absent when that cannot be said. */
  now?: { head: string; changed: boolean }
): CollaborationResult | null {
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task || task.runId === undefined) return null
  const reading = resultStatusOf(task, s.dispatches, revision)
  if (reading === null) return null
  const run = s.runs.find((r) => r.id === task.runId)
  const asked = reading.revision
  const current = asked === revisionOf(task)
  const attempts = revisionAttempts(task, s.dispatches, asked)
  const last = attempts[attempts.length - 1]
  const limitations: string[] = reading.caveat !== undefined ? [reading.caveat] : []
  const checks = current ? (task.checks ?? []) : []
  const shared = {
    jobId: run?.jobId ?? '',
    runId: task.runId,
    taskId,
    revision: asked
  }
  const observedChecks = checks.map((c) => ({ evidenceId: `${taskId}:${c.configId}`, configId: c.configId, ...(c.exitCode !== undefined ? { exitCode: c.exitCode } : {}), status: c.status }))

  if (last === undefined) {
    // Cancelled before this revision's first attempt (resultStatusOf): the Task's own record, and no attempt's fields
    limitations.push(`no attempt of revision ${asked} started: the task was cancelled before one did`)
    if (!current) limitations.push('the checks of an earlier revision are not kept here')
    else if (checks.length === 0) limitations.push('no checks ran for this Task')
    return {
      ...shared,
      status: reading.status,
      taskStatus: task.status,
      observed: { changedPaths: [], checks: observedChecks },
      acceptanceCriteria: [...(task.acceptanceCriteria ?? [])],
      limitations,
      // No transcript: the revision has no attempt, and `tasks-output` would answer an earlier revision's
      refs: { checks: `astera tasks-check-output --id ${taskId}` }
    }
  }

  // Never what the worker listed (Task.filesModified): only the Host's own read of the attempt's range, else said so
  if (changed === undefined) limitations.push('changed paths are not recorded here; see refs.diff')
  else if ('unavailable' in changed) limitations.push(`${changed.unavailable}; see refs.diff`)
  else if (changed.total !== undefined && changed.total > changed.paths.length)
    limitations.push(`only ${changed.paths.length} of ${changed.total} changed paths are listed; see refs.diff`)
  if (!current) limitations.push('the checks of an earlier revision are not kept here')
  else if (checks.length === 0) limitations.push('no checks ran for this Task')
  // Told to commit (commitDuty, as its brief was) and its range is empty: what it changed, if anything, is in no commit a
  // review or a merge reads (measured 2026-12-18)
  const projectFolder = s.jobs.find((j) => j.id === run?.jobId)?.cwd ?? ''
  if (last.remote === undefined && last.git?.base !== undefined && last.git.base === last.git.head && commitDuty(task.delegation !== undefined, last.cwd, projectFolder).committing)
    limitations.push('the attempt was asked to commit its work and made no commit: its result commit is the commit it began from')
  // Checked and reviewed on its own computer, which said what came of it (several-remotes design §8)
  const there = last.remote?.result
  if (there) limitations.push(...there.limitations)
  const review = there ? reviewThere(there, asked) : reviewOf(s, task, asked, current, last, registrations)
  const { agentId, instance } = workerOf(last, registrations)
  // The model the attempt ran on: its Dispatch's binding, recorded at its start, else unknown
  const bound = last.modelBinding
  const range = rangeOf(last)
  // What came back from another computer was checked there at its own head
  const checkedCommit = checks.length > 0 ? (there?.head ?? task.checked?.head) : undefined

  return {
    ...shared,
    attempt: attempts.length,
    agentId,
    instance,
    ...(bound !== undefined
      ? { modelProviderId: bound.modelProviderId, modelId: bound.modelId, modelProfileId: bound.profileId, modelProfileName: bound.name }
      : { modelProviderId: UNKNOWN_MODEL_PROVIDER }),
    ...(last.remote ? { computer: last.remote.computer } : last.sessionId !== '' ? { sessionId: last.sessionId } : {}),
    status: reading.status,
    taskStatus: task.status,
    report: last.report !== undefined ? { text: last.report, untrusted: true } : null,
    observed: {
      ...(range?.base !== undefined ? { baseCommit: range.base } : {}),
      ...(range?.head !== undefined ? { resultCommit: range.head } : {}),
      ...(checkedCommit !== undefined ? { checkedCommit } : {}),
      ...(checkedCommit !== undefined && now !== undefined ? { currentCommit: now.head, ...(now.changed ? { changedSinceChecks: true as const } : {}) } : {}),
      changedPaths: changed !== undefined && 'paths' in changed ? [...changed.paths] : [],
      checks: observedChecks,
      ...(review !== undefined ? { review } : {})
    },
    acceptanceCriteria: [...(task.acceptanceCriteria ?? [])],
    limitations,
    refs: {
      diff: `astera runs-changed-files --id ${task.runId} --task ${taskId} --dispatch ${last.id}`,
      checks: `astera tasks-check-output --id ${taskId}`,
      // The latest attempt's, which is this revision's last only while it is the Task's current revision. One on another
      // computer has none here
      ...(last.remote ? {} : { transcript: `astera tasks-output --id ${taskId}${current ? '' : ` --revision ${asked}`}` })
    }
  }
}
