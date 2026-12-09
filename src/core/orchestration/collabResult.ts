// `tasks result` (universal agents Task 11, the plan's task-result): what a delegated Task came to, for the agent that
// delegated it. Two things are kept apart. `report` is the worker's own words (Dispatch.report), untrusted and never read
// for anything here. `observed` is what the Host itself recorded: the git range, the checks, the review. A status is the
// Host's reading of the Task's own state, never of the report; what the Host did not record is left out and said so in
// `limitations`, so an unknown is never shown as a success, a zero or a support.
import type { AgentInstance } from '../agents/resolve'
import { catalogIdOf } from '../agents/catalog'
import type { ExternalReviewer } from '../settings/externalReviewers'
import { presetOf } from '../settings/externalReviewers'
import { independenceOf } from './reviewer'
import type { OrchState } from './state'
import { revisionOf, type Dispatch, type ReviewIndependence, type Task, type TaskStatus } from './types'

export interface CollaborationResult {
  jobId: string
  runId: string
  taskId: string
  revision: number
  /** 1-based position of the reported attempt among this revision's attempts. */
  attempt: number
  agentId: string
  instance: AgentInstance
  modelProviderId: 'unknown'
  modelId?: string
  sessionId?: string
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'blocked' | 'unknown'
  taskStatus: TaskStatus
  /** The worker's own report: untrusted words, cut to their last REPORT_MAX characters. Null when it gave none. */
  report: { text: string; untrusted: true } | null
  observed: {
    baseCommit?: string
    resultCommit?: string
    changedPaths: string[]
    checks: { evidenceId: string; configId: string; exitCode?: number; status: string }[]
    /** `independence` is the label the review Dispatch recorded (Dispatch.independence), when it recorded one. */
    review?: { reviewer: string; verdict: string; blocking: number; revision: number; sameAgent: boolean; independence?: ReviewIndependence }
  }
  acceptanceCriteria: string[]
  limitations: string[]
  refs: { diff: string; checks: string; transcript?: string }
}

const dispatchRevision = (d: Dispatch): number => d.revision ?? 1

/** The attempts at a Task's work (a review is no attempt), oldest first. */
export const attemptsOf = (s: OrchState, taskId: string): Dispatch[] => s.dispatches.filter((d) => d.taskId === taskId && !d.review)

/** The agent instance and catalog id of the Dispatch's worker. An external agent maps through its registration when the
 *  caller has it, else `custom.<ext id>` with what the Dispatch itself recorded. `tasks review` and the review start ask
 *  it of the implementer too (reviewer.ts independenceOf). */
export function workerOf(d: Dispatch, registrations: readonly ExternalReviewer[]): { agentId: string; instance: AgentInstance } {
  if (d.externalAgent === undefined) return { agentId: d.provider, instance: { kind: 'account', provider: d.provider, accountIds: d.accountId !== '' ? [d.accountId] : [] } }
  const reg = registrations.find((r) => r.id === d.externalAgent!.id)
  if (reg === undefined) return { agentId: `custom.${d.externalAgent.id}`, instance: { kind: 'external', id: d.externalAgent.id, name: d.externalAgent.name, command: '', args: [] } }
  const preset = presetOf(reg)
  return {
    agentId: catalogIdOf(reg),
    instance: { kind: 'external', id: reg.id, name: reg.name, command: reg.command, args: [...reg.args], ...(preset !== null ? { preset } : {}) }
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
  return { reviewer, verdict, blocking, revision, sameAgent, ...(last.independence !== undefined ? { independence: last.independence } : {}) }
}

export function collaborationResultOf(s: OrchState, taskId: string, revision?: number, registrations: readonly ExternalReviewer[] = []): CollaborationResult | null {
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task || task.runId === undefined) return null
  const run = s.runs.find((r) => r.id === task.runId)
  const currentRevision = revisionOf(task)
  const asked = revision ?? currentRevision
  if (asked > currentRevision) return null
  const attempts = attemptsOf(s, taskId).filter((d) => dispatchRevision(d) === asked)
  const last = attempts[attempts.length - 1]
  if (last === undefined) return null
  const current = asked === currentRevision
  const limitations: string[] = []

  const open = last.outcome === undefined && last.endedAt === undefined
  let status: CollaborationResult['status']
  if (open) status = 'running'
  else if (task.cancelled?.confirmed) status = 'cancelled'
  else if (task.cancelled !== undefined) {
    status = 'unknown'
    limitations.push('the cancel is not confirmed')
  } else if (current) status = task.status === 'completed' ? 'succeeded' : task.status === 'failed' ? 'failed' : task.status === 'blocked' ? 'blocked' : 'unknown'
  else {
    status = last.outcome === 'failed' ? 'failed' : 'unknown'
    limitations.push(`superseded by revision ${currentRevision}`)
  }

  // Changed paths are what the worker listed (Task.filesModified), which the Host did not observe
  limitations.push('changed paths are not recorded here; see refs.diff')
  const checks = current ? (task.checks ?? []) : []
  if (!current) limitations.push('the checks of an earlier revision are not kept here')
  else if (checks.length === 0) limitations.push('no checks ran for this Task')
  const review = reviewOf(s, task, asked, current, last, registrations)
  const { agentId, instance } = workerOf(last, registrations)

  return {
    jobId: run?.jobId ?? '',
    runId: task.runId,
    taskId,
    revision: asked,
    attempt: attempts.length,
    agentId,
    instance,
    modelProviderId: 'unknown',
    ...(last.sessionId !== '' ? { sessionId: last.sessionId } : {}),
    status,
    taskStatus: task.status,
    report: last.report !== undefined ? { text: last.report, untrusted: true } : null,
    observed: {
      ...(last.git?.base !== undefined ? { baseCommit: last.git.base } : {}),
      ...(last.git?.head !== undefined ? { resultCommit: last.git.head } : {}),
      changedPaths: [],
      checks: checks.map((c) => ({ evidenceId: `${taskId}:${c.configId}`, configId: c.configId, ...(c.exitCode !== undefined ? { exitCode: c.exitCode } : {}), status: c.status })),
      ...(review !== undefined ? { review } : {})
    },
    acceptanceCriteria: [...(task.acceptanceCriteria ?? [])],
    limitations,
    refs: {
      diff: `astera runs-changed-files --id ${task.runId} --task ${taskId} --dispatch ${last.id}`,
      checks: `astera tasks-check-output --id ${taskId}`,
      transcript: `astera tasks-output --id ${taskId}`
    }
  }
}
