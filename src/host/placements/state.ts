// What this computer says of a work order a paired one handed it (several-remotes design §8): read from the small Job the order
// became, never stored. Pure: what the state does not hold (what the Runtime is short of, which screens wait for a person, what
// Git says) is given.
import { createHash } from 'node:crypto'
import type { Hold } from '../../core/remote/limits'
import { NEWS_MAX, NEWS_TEXT_MAX, type PlacementNews } from '../../core/remote/placements'
import { collaborationResultOf } from '../../core/orchestration/collabResult'
import { checkConfigIdsOf, policyOf, repairCountIn, repairCountOf, reviewRoundIn } from '../../core/orchestration/convergence'
import { placementOf, type PlacementEntry } from '../../core/orchestration/remotePlacement'
import { runEndOf } from '../../core/orchestration/running'
import { CLOSE_WITHOUT_REVIEW, liveCheckResume, type OrchState } from '../../core/orchestration/state'
import { EVIDENCE_ISSUES_MAX, isPlaceholderSessionId, revisionOf, type Dispatch, type Job, type JobRun, type PlacementEvidence, type PlacementState, type Task } from '../../core/orchestration/types'

/** What an order became. The Run is the one it started: a later one is a person's own, there. */
export interface PlacedWork {
  entry: PlacementEntry
  job?: Job
  run?: JobRun
  task?: Task
}

export function placedWork(s: OrchState, key: string): PlacedWork | null {
  const entry = placementOf(s, key)
  if (!entry) return null
  const job = s.jobs.find((j) => j.id === entry.jobId)
  const run = job && s.runs.filter((r) => r.jobId === job.id).sort((a, b) => a.ordinal - b.ordinal)[0]
  const task = run && s.tasks.find((t) => t.runId === run.id && t.parentId === undefined)
  return { entry, ...(job ? { job } : {}), ...(run ? { run } : {}), ...(task ? { task } : {}) }
}

export const openAttempt = (s: OrchState, task: Task): Dispatch | undefined => s.dispatches.find((d) => d.taskId === task.id && !d.outcome && !d.endedAt)

export interface Look {
  /** What this Runtime is short of now, or null. */
  hold: Hold | null
  /** Whether the session's screen waits for a person. */
  blocked(sessionId: string): boolean
  /** Asked only of finished work. */
  evidence(): PlacementEvidence
}

/** Whether an order's one Task came to an end. A Run of this computer's own waits at a failure for somebody to try again; an
 *  order goes back with it, and the computer that handed it over tries again with a new one. */
export const isOver = (task: Task): boolean => task.status === 'completed' || task.status === 'failed'

export function placementStateOf(s: OrchState, key: string, look: Look): PlacementState {
  const work = placedWork(s, key)
  if (!work) return { at: 'gone' }
  if (work.entry.stoppedAt !== undefined) return { at: 'stopped', by: 'controller' }
  // Its result was taken: nothing is kept to answer with
  if (work.entry.releasedAt !== undefined) return { at: 'gone' }
  const { run, task } = work
  if (!run || !task) return { at: 'gone' }
  if (task.cancelled !== undefined) return { at: 'stopped', by: 'runtime' }
  if (isOver(task)) return { at: 'done', outcome: task.status === 'completed' ? 'succeeded' : 'failed', evidence: look.evidence() }
  if (run.paused === true) return { at: 'stopped', by: 'runtime' }
  const gate = s.gates.find((g) => g.runId === run.id && g.status === 'open')
  // The way out a Gate names is a command for this computer. There it would close the Task without its result
  if (gate) return { at: 'question', questionId: gate.id, text: gate.question.replace(CLOSE_WITHOUT_REVIEW, ''), ...(gate.options ? { options: gate.options } : {}), ...(gate.kind ? { kind: gate.kind } : {}), who: 'person' }
  const open = openAttempt(s, task)
  if (!open && task.status === 'dispatched' && s.dispatches.filter((d) => d.taskId === task.id).at(-1)?.closedBy !== undefined) return { at: 'stopped', by: 'runtime' }
  if (task.status === 'validating') return { at: 'checking', done: liveCheckResume(s, task)?.done.length ?? 0, of: checkConfigIdsOf(task).length }
  if (!open || isPlaceholderSessionId(open.sessionId)) return look.hold ? { at: 'held', hold: look.hold } : { at: 'working' }
  const asked = s.messages.find((m) => m.type === 'question' && m.dispatchId === open.id && (m.answerBody ?? '') === '')
  if (asked) return { at: 'question', questionId: asked.id, text: asked.body || asked.subject, ...(asked.options ? { options: asked.options } : {}), who: 'coordinator' }
  const stop = open.resumes?.at(-1)
  if (stop && stop.reason === 'waiting' && stop.resumedAt === undefined) return { at: 'limit', ...(stop.resetsAt !== undefined ? { until: stop.resetsAt } : {}) }
  // A reviewer's or a repair's screen can wait for a person as much as the first worker's, and that is what must be seen
  if (look.blocked(open.sessionId)) return { at: 'working', blocked: true }
  if (open.review) return { at: 'reviewing' }
  if (open.repair !== undefined) {
    const n = repairCountOf(s, task.id)
    return { at: 'repairing', n, of: Math.max(n, policyOf(s, task)?.maxFixAttempts ?? n) }
  }
  return { at: 'working' }
}

/** Whether a state says something else than the one before it. The bytes free this second do not: they change with every read. */
export function stateDigest(state: PlacementState, ids: { runId?: string; taskId?: string; sessionId?: string }): string {
  const told = state.at === 'held' ? { at: state.at, why: state.hold.why } : state
  return createHash('sha256').update(JSON.stringify([told, ids])).digest('hex').slice(0, 32)
}

/** What the workers of an order said after the message `after`, which its sender heard last. */
export function newsAfter(s: OrchState, key: string, after?: string): PlacementNews[] {
  const run = placedWork(s, key)?.run
  if (!run) return []
  const said = s.messages.filter((m) => m.runId === run.id && (m.type === 'status' || m.type === 'escalation'))
  const from = after === undefined ? 0 : said.findIndex((m) => m.id === after) + 1
  return said
    .slice(from)
    .slice(-NEWS_MAX)
    .map((m) => ({ id: m.id, at: m.createdAt, type: m.type as PlacementNews['type'], subject: m.subject.slice(0, NEWS_TEXT_MAX), body: m.body.slice(0, NEWS_TEXT_MAX), ...(m.replyTo !== undefined ? { replyTo: m.replyTo } : {}) }))
}

/** What came of finished work, from the records of it and what Git said. */
export function evidenceOf(
  s: OrchState,
  w: { job: Job; run: JobRun; task: Task },
  facts: Pick<PlacementEvidence, 'runtimeId' | 'base' | 'head' | 'changedPaths' | 'limitations'>
): PlacementEvidence {
  const attempts = s.dispatches.filter((d) => d.taskId === w.task.id)
  const worked = attempts.filter((d) => !d.review)
  const report = worked.at(-1)?.report
  const review = attempts.some((d) => d.review) ? collaborationResultOf(s, w.task.id)?.observed.review : undefined
  const verdict = review?.verdict === 'approved' ? 'accepted' : review?.verdict === 'changes-requested' ? 'rejected' : undefined
  const reviewer = attempts.filter((d) => d.review).at(-1)
  const repaired = (why: Dispatch['repair']): number => repairCountIn(worked.filter((d) => d.repair === why))
  const repairs = { check: repaired('check-failure'), review: repaired('review-failure') }
  const issues = (w.task.reviewIssues ?? []).slice(0, EVIDENCE_ISSUES_MAX).map((i) => ({ ...i, description: i.description.slice(0, NEWS_TEXT_MAX) }))
  return {
    runtimeId: facts.runtimeId,
    projectId: w.job.projectId ?? '',
    jobId: w.job.id,
    runId: w.run.id,
    taskId: w.task.id,
    revision: revisionOf(w.task),
    base: facts.base,
    head: facts.head,
    ...(report !== undefined ? { report } : {}),
    changedPaths: facts.changedPaths,
    checks: (w.task.checks ?? []).map((c) => ({
      configId: c.configId,
      name: c.name,
      status: c.status,
      ...(c.exitCode !== undefined ? { exitCode: c.exitCode } : {}),
      ...(c.outputTail !== undefined ? { outputTail: c.outputTail } : {}),
      ...(c.unstable ? { unstable: true as const } : {}),
      ...(c.tests ? { tests: c.tests } : {}),
      ...(c.diagnostics ? { diagnostics: c.diagnostics } : {}),
      ...(c.diagnosticsTotal !== undefined ? { diagnosticsTotal: c.diagnosticsTotal } : {})
    })),
    // The account's id means nothing on the other computer
    ...(review && verdict ? { review: { reviewer: reviewer?.externalReviewer?.name ?? reviewer?.provider ?? '', verdict, blocking: review.blocking, sameAgent: review.sameAgent, ...(review.independence !== undefined ? { independence: review.independence } : {}), rounds: reviewRoundIn(attempts), ...(issues.length > 0 ? { issues } : {}) } } : {}),
    ...(repairs.check + repairs.review > 0 ? { repairs } : {}),
    startedAt: worked[0]?.startedAt ?? w.run.createdAt,
    finishedAt: new Date(runEndOf(s, w.run)).toISOString(),
    limitations: [...facts.limitations, ...(attempts.some((d) => d.review) && !verdict ? ['the review gave no verdict'] : [])]
  }
}
