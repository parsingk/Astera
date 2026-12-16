// The Job Continuity journal's events, derived by comparing the orchestration state before and after
// a write (P0 design §5). Derived rather than emitted at each command so no command can forget one —
// the same reason core/orchestration/timeline.ts derives the Timeline. Pure: no fs, no clock; `now`
// is an argument. Main-side (view.ts pulls node:path in): not for tsconfig.web.json.
import { repairCountOf, reviewRoundOf } from '../orchestration/convergence'
import { jobOf, runIdOf, type OrchState } from '../orchestration/state'
import { isGitHubGateKind, type Dispatch, type Gate, type GateKind, type TaskStatus } from '../orchestration/types'
import type { GitHubLogKind } from '../github/lifecycle'
import { outcomeOf } from '../orchestration/view'
import type { JournalActor } from './actor'

export type ContinuityEventType =
  | 'JOB_RUN_STARTED'
  | 'JOB_RUN_PAUSED'
  | 'JOB_RUN_RESUMED'
  | 'JOB_RUN_COMPLETED'
  | 'JOB_RUN_FAILED'
  | 'TASK_BECAME_READY'
  | 'TASK_STARTED'
  | 'TASK_STATE_CHANGED'
  | 'TASK_WAITING_INPUT'
  | 'TASK_CHECK_STARTED'
  | 'TASK_CHECK_PASSED'
  | 'TASK_CHECK_FAILED'
  | 'TASK_COMPLETED'
  | 'TASK_FAILED'
  /** `tasks cancel` failed the Task (universal agents Task 14): who, why and whether its stop was seen yet. In place of
   *  TASK_FAILED, and never with a check verdict, since a cancel out of validating is no check's result. */
  | 'TASK_CANCELLED'
  /** `tasks revise` asked for a revision (universal agents Task 21c): the new revision number, who asked and the
   *  instruction (an excerpt and its length). Beside the TASK_STATE_CHANGED the move to ready is. */
  | 'TASK_REVISION_REQUESTED'
  | 'TASK_REVIEW_STARTED'
  | 'TASK_REVIEW_PASSED'
  | 'TASK_REVIEW_CHANGES_REQUESTED'
  | 'TASK_CONVERGENCE_EXHAUSTED'
  /** 완료 정책을 만족하지 않은 채 사람이 완료로 옮겼다 (명세 §30). reason 이 함께 실린다 */
  | 'TASK_COMPLETED_WITH_OVERRIDE'
  | 'ATTEMPT_START_REQUESTED'
  | 'ATTEMPT_STARTED'
  | 'ATTEMPT_WAITING'
  | 'ATTEMPT_EXITED'
  | 'ATTEMPT_LOST'
  | 'ATTEMPT_ABANDONED'
  | 'ATTEMPT_RESUMED'
  | 'ATTEMPT_COMPLETED'
  | 'ATTEMPT_FAILED'
  | 'AGENT_NATIVE_SESSION_BOUND'
  | 'AGENT_NATIVE_SESSION_CHANGED'
  | 'PROMPT_WRITE_REQUESTED'
  | 'PROMPT_WRITE_CONFIRMED'
  | 'CHECKPOINT_CREATED'
  | 'USAGE_LIMIT_DETECTED'
  | 'ACCOUNT_ROLL_REQUESTED'
  | 'ACCOUNT_ROLL_COMPLETED'
  | 'CONTINUITY_ENABLED'
  /** A question answered (J5): its own row, beside any Task transition the answer caused. */
  | 'GATE_RESOLVED'
  // Written by the recovery reconciler (P1), never derived here — a lost worker is discovered on a
  // sweep, not diffed out of a state transition, so these have no counterpart in deriveEvents.
  | 'RECOVERY_DETECTED'
  | 'RECOVERY_STRATEGY_SELECTED'
  | 'RECOVERY_NATIVE_RESUME_REQUESTED'
  | 'RECOVERY_NATIVE_RESUME_SUCCEEDED'
  | 'RECOVERY_NATIVE_RESUME_FAILED'
  | 'RECOVERY_SMART_RESUME_REQUESTED'
  | 'RECOVERY_SMART_RESUME_SUCCEEDED'
  | 'RECOVERY_SMART_RESUME_FAILED'
  | 'RECOVERY_TASK_RESTARTED'
  | 'RECOVERY_REQUIRES_REVIEW'
  | 'RECOVERY_COMPLETED'
  | 'RECOVERY_FAILED'
  // GitHub lifecycle G6 (design §5.5, L12): one per entry of a Run's GitHub log
  | 'GITHUB_PR_BOUND'
  | 'GITHUB_PR_CREATED'
  | 'GITHUB_HEAD_CHANGED'
  | 'GITHUB_CI_PASSED'
  | 'GITHUB_CI_FAILED'
  | 'GITHUB_CI_RERUN_REQUESTED'
  | 'GITHUB_SOURCE_CHANGED'
  | 'GITHUB_MERGE_READY'
  | 'GITHUB_MERGE_READY_INVALIDATED'

/** Every event type by name. A Record so the compiler rejects a type left out here. */
const EVENT_TYPES: Record<ContinuityEventType, true> = {
  JOB_RUN_STARTED: true,
  JOB_RUN_PAUSED: true,
  JOB_RUN_RESUMED: true,
  JOB_RUN_COMPLETED: true,
  JOB_RUN_FAILED: true,
  TASK_BECAME_READY: true,
  TASK_STARTED: true,
  TASK_STATE_CHANGED: true,
  TASK_WAITING_INPUT: true,
  TASK_CHECK_STARTED: true,
  TASK_CHECK_PASSED: true,
  TASK_CHECK_FAILED: true,
  TASK_COMPLETED: true,
  TASK_FAILED: true,
  TASK_CANCELLED: true,
  TASK_REVISION_REQUESTED: true,
  TASK_REVIEW_STARTED: true,
  TASK_REVIEW_PASSED: true,
  TASK_REVIEW_CHANGES_REQUESTED: true,
  TASK_CONVERGENCE_EXHAUSTED: true,
  TASK_COMPLETED_WITH_OVERRIDE: true,
  ATTEMPT_START_REQUESTED: true,
  ATTEMPT_STARTED: true,
  ATTEMPT_WAITING: true,
  ATTEMPT_EXITED: true,
  ATTEMPT_LOST: true,
  ATTEMPT_ABANDONED: true,
  ATTEMPT_RESUMED: true,
  ATTEMPT_COMPLETED: true,
  ATTEMPT_FAILED: true,
  AGENT_NATIVE_SESSION_BOUND: true,
  AGENT_NATIVE_SESSION_CHANGED: true,
  PROMPT_WRITE_REQUESTED: true,
  PROMPT_WRITE_CONFIRMED: true,
  CHECKPOINT_CREATED: true,
  USAGE_LIMIT_DETECTED: true,
  ACCOUNT_ROLL_REQUESTED: true,
  ACCOUNT_ROLL_COMPLETED: true,
  CONTINUITY_ENABLED: true,
  GATE_RESOLVED: true,
  RECOVERY_DETECTED: true,
  RECOVERY_STRATEGY_SELECTED: true,
  RECOVERY_NATIVE_RESUME_REQUESTED: true,
  RECOVERY_NATIVE_RESUME_SUCCEEDED: true,
  RECOVERY_NATIVE_RESUME_FAILED: true,
  RECOVERY_SMART_RESUME_REQUESTED: true,
  RECOVERY_SMART_RESUME_SUCCEEDED: true,
  RECOVERY_SMART_RESUME_FAILED: true,
  RECOVERY_TASK_RESTARTED: true,
  RECOVERY_REQUIRES_REVIEW: true,
  RECOVERY_COMPLETED: true,
  RECOVERY_FAILED: true,
  GITHUB_PR_BOUND: true,
  GITHUB_PR_CREATED: true,
  GITHUB_HEAD_CHANGED: true,
  GITHUB_CI_PASSED: true,
  GITHUB_CI_FAILED: true,
  GITHUB_CI_RERUN_REQUESTED: true,
  GITHUB_SOURCE_CHANGED: true,
  GITHUB_MERGE_READY: true,
  GITHUB_MERGE_READY_INVALIDATED: true
}

/** The journal row of each GitHub log kind (GitHub lifecycle G6, design §5.5) — a Record, so a new log kind is a compile
 *  error here as it is in publicEvents.ts's GITHUB_EVENT. */
/** null: a timeline line only (G7b; design §5.5 names no journal row for it). */
const GITHUB_ROW: Record<GitHubLogKind, ContinuityEventType | null> = {
  'pr-bound': 'GITHUB_PR_BOUND',
  'pr-created': 'GITHUB_PR_CREATED',
  pushed: null,
  'ci-started': null,
  'head-changed': 'GITHUB_HEAD_CHANGED',
  'ci-passed': 'GITHUB_CI_PASSED',
  'ci-failed': 'GITHUB_CI_FAILED',
  'ci-rerun': 'GITHUB_CI_RERUN_REQUESTED',
  'source-changed': 'GITHUB_SOURCE_CHANGED',
  'merge-ready': 'GITHUB_MERGE_READY',
  invalidated: 'GITHUB_MERGE_READY_INVALIDATED'
}

/** Whether `v` names an event type this build knows (a row sent over the wire is checked with it). */
export function isContinuityEventType(v: unknown): v is ContinuityEventType {
  return typeof v === 'string' && Object.hasOwn(EVENT_TYPES, v)
}

export interface ContinuityEvent {
  runId: string
  taskId?: string
  dispatchId?: string
  type: ContinuityEventType
  /** ISO. The record's own time where it has one (a Dispatch ending, a resume entry), else `now`. */
  at: string
  /** Deterministic for a given observation so the same diff never lands twice: the journal inserts
   *  with `OR IGNORE` on it. Repeatable observations end in the write's stamp (the Host's
   *  `<hostStartedAt>#<version>`, else `now`); one-shot attempt events end in the dispatch id (design
   *  §5 "Dedupe"). */
  idempotencyKey: string
  payload: Record<string, unknown>
  /** Who acted (J4). Set by the writer, never derived; absent reads as null. */
  actor?: JournalActor | null
}

const ev = (
  ids: { runId: string; taskId?: string; dispatchId?: string },
  type: ContinuityEventType,
  at: string,
  idempotencyKey: string,
  payload: Record<string, unknown>
): ContinuityEvent => ({ ...ids, type, at, idempotencyKey, payload })

/**
 * 회차가 시작됐다 = **회차가 생겼다.**
 *
 * 예전에는 이 판정이 `pendingStart` 가 걷혔는가를 두 상태 사이에서 비교하는 것이었고, 그 위에
 * "예약 템플릿은 스스로 돌지 않으므로 빼야 한다" 는 예외가 하나 더 있었다. 둘 다 없어졌다 —
 * 계획은 jobs 에 있어 이 배열에 오지 않고, 회차는 만들어지는 순간이 곧 시작이다(설계 §8).
 */
function runStartEvents(prev: OrchState, next: OrchState, now: string, stamp: string): ContinuityEvent[] {
  const before = new Set(prev.runs.map((r) => r.id))
  const out: ContinuityEvent[] = []
  for (const run of next.runs) {
    if (before.has(run.id)) continue
    const job = jobOf(next, run)
    out.push(
      ev({ runId: run.id }, 'JOB_RUN_STARTED', now, `JOB_RUN_STARTED:${run.id}:${stamp}`, {
        objective: job?.objective ?? '',
        cwd: job?.cwd ?? '',
        worktree: run.worktree ?? null,
        // 옛 행에는 `templateId` 가 실려 있다 — 예약 회차면 템플릿 Run 의 id, 아니면 null.
        // 이제는 모든 회차가 Job 을 가리키므로 이름도 그것이다.
        jobId: run.jobId,
        ordinal: run.ordinal,
        convergence: job?.convergence ?? null,
        // The GitHub lifecycle's policy (design 2026-10-17 §5.1): the Job's, written once when it was made
        github: job?.github ?? null
      })
    )
  }
  return out
}

function runEndEvents(prev: OrchState, next: OrchState, now: string, stamp: string): ContinuityEvent[] {
  const before = new Map(prev.runs.map((r) => [r.id, r]))
  const out: ContinuityEvent[] = []
  for (const run of next.runs) {
    const was = before.get(run.id)
    if (was && was.paused !== true && run.paused === true)
      out.push(ev({ runId: run.id }, 'JOB_RUN_PAUSED', now, `JOB_RUN_PAUSED:${run.id}:${stamp}`, {}))
    if (was && was.paused === true && run.paused !== true)
      out.push(ev({ runId: run.id }, 'JOB_RUN_RESUMED', now, `JOB_RUN_RESUMED:${run.id}:${stamp}`, {}))
    const outcomeBefore = was ? outcomeOf(prev, run.id) : 'running'
    const outcomeAfter = outcomeOf(next, run.id)
    if (outcomeBefore === 'running' && outcomeAfter !== 'running') {
      const type = outcomeAfter === 'completed' ? 'JOB_RUN_COMPLETED' : 'JOB_RUN_FAILED'
      out.push(ev({ runId: run.id }, type, now, `${type}:${run.id}:${stamp}`, {}))
    }
  }
  return out
}

/** Whether a Gate of this kind is a verdict's result. A `check-unavailable` one is not (plugin Phase 5 C9): the check
 *  could not be made, as a Gate with no kind says a check could not run. Nor is a GitHub one (GitHub lifecycle G3b2): it
 *  holds the round's wait while a person answers. */
const isVerdictGate = (kind: GateKind | undefined): boolean => kind !== undefined && kind !== 'check-unavailable' && !isGitHubGateKind(kind)

/** Which events a Task transition is. A check's verdict (validating → a state other than blocked)
 *  comes first; blocked out of validating is ordinarily a question about an interrupted check, not a
 *  verdict — but a Gate of **either** convergence kind opened out of validating/reviewing is a
 *  verdict's result, not an interruption: `routeFailure` writes the failing `checks`/`reviewIssues`
 *  and *then* opens the Gate, whether that Gate is `'convergence-blocked'` (the owner stopped
 *  auto-fix, the Run is paused, or a repair Dispatch could not be opened) or `'convergence-exhausted'`
 *  (the repair/review budget ran out). So `gateKind` — not just "was it exhaustion" — decides whether
 *  a verdict fires; `exhausted` (derived from it) only decides whether TASK_CONVERGENCE_EXHAUSTED
 *  additionally fires on top of that verdict. A passed check leaves validating for completed, or for
 *  reviewing when a reviewer is queued (applyValidationResult) — both are TASK_CHECK_PASSED.
 *
 *  A review's verdict (design §12): passing leaves reviewing for completed (TASK_REVIEW_PASSED);
 *  changes requested either opens a repair Dispatch (reviewing → dispatched) or, once review rounds
 *  are exhausted or blocked, lands on blocked with a Gate — both are TASK_REVIEW_CHANGES_REQUESTED.
 *  TASK_CONVERGENCE_EXHAUSTED always follows the verdict that triggered it and precedes the main
 *  event, whichever verdict it was. */
function taskTransitionEvents(
  from: TaskStatus,
  to: TaskStatus,
  gateKind: GateKind | undefined,
  override: boolean,
  cancelled: boolean
): ContinuityEventType[] {
  // A cancel is its own fact (universal agents Task 14): no verdict was given, whatever the Task was waiting on
  if (cancelled) return ['TASK_CANCELLED']
  const verdictGated = isVerdictGate(gateKind)
  const exhausted = gateKind === 'convergence-exhausted'
  const verdicts: ContinuityEventType[] = []
  if (from === 'validating' && (to !== 'blocked' || verdictGated))
    verdicts.push(to === 'completed' || to === 'reviewing' ? 'TASK_CHECK_PASSED' : 'TASK_CHECK_FAILED')
  if (from === 'reviewing' && to === 'completed') verdicts.push('TASK_REVIEW_PASSED')
  if (from === 'reviewing' && (to === 'dispatched' || (to === 'blocked' && verdictGated)))
    verdicts.push('TASK_REVIEW_CHANGES_REQUESTED')
  if (to === 'blocked' && exhausted) verdicts.push('TASK_CONVERGENCE_EXHAUSTED')
  // 강제 완료는 TASK_COMPLETED 앞에 선다 — 소진이 그 판정 앞에 서는 것과 같은 이유다: 뒤따르는
  // 주 이벤트가 무엇의 결과인지를 그 앞 줄이 말한다.
  if (to === 'completed' && override) verdicts.push('TASK_COMPLETED_WITH_OVERRIDE')
  const main: ContinuityEventType =
    to === 'ready' && from === 'pending'
      ? 'TASK_BECAME_READY'
      : to === 'dispatched'
        ? 'TASK_STARTED'
        : to === 'validating'
          ? 'TASK_CHECK_STARTED'
          : to === 'reviewing'
            ? 'TASK_REVIEW_STARTED'
            : to === 'blocked'
              ? 'TASK_WAITING_INPUT'
              : to === 'completed'
                ? 'TASK_COMPLETED'
                : to === 'failed'
                  ? 'TASK_FAILED'
                  : 'TASK_STATE_CHANGED'
  // validating → ready (a retry after a failed check): the verdict says it all
  return main === 'TASK_STATE_CHANGED' && verdicts.length > 0 ? verdicts : [...verdicts, main]
}

/** How much of a revision's instruction the journal keeps; its full length rides beside it. */
const REVISION_EXCERPT_MAX = 500

const latestGate = (gates: Gate[], taskId: string, status: Gate['status']): Gate | undefined =>
  gates
    .filter((g) => g.taskId === taskId && g.status === status)
    .sort((a, b) => (b.resolvedAt ?? b.createdAt).localeCompare(a.resolvedAt ?? a.createdAt))[0]

function taskEvents(prev: OrchState, next: OrchState, now: string, stamp: string): ContinuityEvent[] {
  const before = new Map(prev.tasks.map((t) => [t.id, t]))
  const out: ContinuityEvent[] = []
  for (const task of next.tasks) {
    // A task that appears already `ready` (no deps: createTask + recomputeReady in one write) became
    // ready; one that appears `pending` has nothing to say yet.
    const from: TaskStatus = before.get(task.id)?.status ?? 'pending'
    const to = task.status
    // `tasks revise` (universal agents Task 21c): each request this write added, keyed on the revision it made, so the
    // same diff never lands twice and a request the Task already carried is not this write's
    const seen = new Set((before.get(task.id)?.revisionRequests ?? []).map((r) => r.revision))
    for (const r of task.revisionRequests ?? [])
      if (!seen.has(r.revision))
        out.push(
          ev({ runId: runIdOf(task), taskId: task.id }, 'TASK_REVISION_REQUESTED', r.at, `TASK_REVISION_REQUESTED:${task.id}:${r.revision}`, {
            revision: r.revision,
            by: r.by,
            instruction: r.instruction.slice(0, REVISION_EXCERPT_MAX),
            instructionLength: r.instruction.length
          })
        )
    if (from === to) continue
    const payload: Record<string, unknown> = { from, to }
    const openGate = to === 'blocked' ? latestGate(next.gates, task.id, 'open') : undefined
    const gateKind = openGate?.kind
    const verdictGated = isVerdictGate(gateKind)
    const exhausted = gateKind === 'convergence-exhausted'
    // `tasks cancel` (universal agents Task 14): the Task reached failed with a record this write made. A record it
    // already carried is not this move's, so a later failure of another kind is journaled as it always was.
    const record = to === 'failed' ? task.cancelled : undefined
    const cancelled = record !== undefined && before.get(task.id)?.cancelled?.at !== record.at
    if (cancelled) {
      payload.by = record.by
      if (record.reason !== undefined) payload.reason = record.reason
      payload.confirmed = record.confirmed
    }
    if (to === 'blocked') payload.question = openGate?.question ?? null
    if (from === 'blocked') payload.resolution = latestGate(next.gates, task.id, 'resolved')?.resolution ?? null
    // Attach checks/issues only when *this* transition is the verdict that produced them — the same
    // condition taskTransitionEvents uses to decide whether a verdict fires. Without it, a Task
    // interrupted by blockForValidation/blockForReview (no Gate kind — the check/review itself could
    // not run) on its second-or-later round would report the previous round's stale results as if
    // this transition had just produced them.
    const validatingVerdict = !cancelled && from === 'validating' && (to !== 'blocked' || verdictGated)
    const reviewingVerdict =
      from === 'reviewing' && (to === 'completed' || to === 'dispatched' || (to === 'blocked' && verdictGated))
    if (validatingVerdict && task.checks)
      payload.checks = task.checks.map((c) => ({ configId: c.configId, status: c.status, exitCode: c.exitCode ?? null }))
    if (reviewingVerdict && task.reviewIssues)
      payload.issues = task.reviewIssues.map((i) => ({ severity: i.severity, title: i.title, blocking: i.blocking }))
    // The design's TASK_CONVERGENCE_EXHAUSTED row (§12) asks for facts, not the prose `question`
    // alone: how many repairs and review rounds this Task used before the budget ran out. checks/
    // issues above (when present) already carry the remaining failure as structured data.
    if (to === 'blocked' && exhausted) {
      payload.repairs = repairCountOf(next, task.id)
      payload.reviewRounds = reviewRoundOf(next, task.id)
    }
    // 설계 G4(명세 §30): 완료 강제는 그 사실과 **이유**가 남아야 한다. 이유는 서버가 Task 에 적어
    // 두었고(`completionOverride`), 여기서는 그것을 저널로 옮기기만 한다 — 무엇이 강제인지를 판정한
    // 것은 `isOverrideCompletion` 이고 그 판정은 쓰기 시점에 이미 끝났다.
    if (to === 'completed' && task.completionOverride) {
      payload.overrideReason = task.completionOverride.reason
      if (task.checks)
        payload.checks = task.checks.map((c) => ({ configId: c.configId, status: c.status, exitCode: c.exitCode ?? null }))
    }
    for (const type of taskTransitionEvents(from, to, gateKind, task.completionOverride !== undefined, cancelled))
      out.push(
        ev({ runId: runIdOf(task), taskId: task.id }, type, now, `${type}:${task.id}:${from}->${to}:${stamp}`, payload)
      )
  }
  return out
}

/** worker-start commits the Dispatch with this placeholder before the coordinator spawns anything
 *  (server.ts): its presence is the spec's ATTEMPT_START_REQUESTED, its replacement ATTEMPT_STARTED. */
const isPlaceholder = (sessionId: string): boolean => sessionId.startsWith('pending:')

function endingOf(d: Dispatch): ContinuityEventType {
  if (d.outcome === 'succeeded') return 'ATTEMPT_COMPLETED'
  if (d.outcome === 'failed') return 'ATTEMPT_FAILED'
  // A person gave up tracking this one; it is not a runtime that was lost, and recovery skips it.
  if (d.closedBy === 'abandon') return 'ATTEMPT_ABANDONED'
  if (d.workerState === 'outcome_unknown') return 'ATTEMPT_LOST'
  return 'ATTEMPT_EXITED'
}

/** An external agent's attempt (work: `externalAgent`, review: `externalReviewer`) stores a placeholder provider and no account
 *  (the implementer's, for a review): the journal names the agent instead, never the placeholder as an account's attempt. */
function externalSeat(d: Dispatch, account: Record<string, unknown>): Record<string, unknown> {
  if (d.externalAgent !== undefined) return { externalAgent: d.externalAgent.id }
  if (d.externalReviewer !== undefined) return { externalReviewer: d.externalReviewer.id }
  return account
}

function dispatchEvents(prev: OrchState, next: OrchState, now: string, stamp: string): ContinuityEvent[] {
  const before = new Map(prev.dispatches.map((d) => [d.id, d]))
  // One map per commit (second pass C2-3): a find over every Task per Dispatch grew with the whole retained history.
  const runByTask = new Map<string, string | undefined>()
  for (const t of prev.tasks) runByTask.set(t.id, t.runId)
  for (const t of next.tasks) runByTask.set(t.id, t.runId)
  const runOf = (taskId: string): string | undefined => runByTask.get(taskId)
  const out: ContinuityEvent[] = []
  for (const d of next.dispatches) {
    const runId = runOf(d.taskId)
    if (!runId) continue // only a hand-edited orchestration.json holds a Dispatch without its Task (deleteRuns drops them together)
    const ids = { runId, taskId: d.taskId, dispatchId: d.id }
    const was = before.get(d.id)
    const started = (): ContinuityEvent =>
      ev(ids, 'ATTEMPT_STARTED', now, `ATTEMPT_STARTED:${d.id}`, {
        sessionId: d.sessionId,
        cwd: d.cwd,
        specPath: d.specPath
      })

    if (!was) {
      out.push(
        ev(ids, 'ATTEMPT_START_REQUESTED', d.startedAt, `ATTEMPT_START_REQUESTED:${d.id}`, {
          // An external agent's attempt stores a placeholder provider and no account: the journal names the agent instead
          ...externalSeat(d, { provider: d.provider, accountId: d.accountId }),
          retryOf: d.retryOf ?? null,
          review: d.review === true,
          repair: d.repair ?? null,
          // A person's repair (Phase 3 Part 1): which findings they asked for, by reference only (final review M12)
          ...(d.askedFindings ? { askedFindings: d.askedFindings.map((f) => f.ref) } : {})
        })
      )
      if (!isPlaceholder(d.sessionId)) out.push(started())
    } else if (isPlaceholder(was.sessionId) && !isPlaceholder(d.sessionId)) {
      out.push(started())
    } else if (was.sessionId !== d.sessionId || was.accountId !== d.accountId) {
      // rekeyDispatch after a roll: same attempt, new process and possibly new account
      out.push(
        ev(ids, 'ACCOUNT_ROLL_COMPLETED', now, `ACCOUNT_ROLL_COMPLETED:${d.id}:${stamp}`, {
          fromSessionId: was.sessionId,
          toSessionId: d.sessionId,
          fromAccountId: was.accountId,
          toAccountId: d.accountId
        })
      )
    }

    if (!was?.endedAt && d.endedAt) {
      const type = endingOf(d)
      out.push(ev(ids, type, d.endedAt, `${type}:${d.id}`, { workerState: d.workerState, outcome: d.outcome ?? null }))
    }

    const prevResumes = was?.resumes ?? []
    const resumes = d.resumes ?? []
    for (let i = prevResumes.length; i < resumes.length; i++) {
      const entry = resumes[i]
      out.push(
        ev(ids, 'USAGE_LIMIT_DETECTED', entry.stoppedAt, `USAGE_LIMIT_DETECTED:${d.id}:${i}`, {
          reason: entry.reason,
          resetsAt: entry.resetsAt ?? null,
          accountId: entry.fromAccountId
        })
      )
      const type = entry.reason === 'switching' ? 'ACCOUNT_ROLL_REQUESTED' : 'ATTEMPT_WAITING'
      out.push(ev(ids, type, entry.stoppedAt, `${type}:${d.id}:${i}`, { resetsAt: entry.resetsAt ?? null }))
    }
    for (let i = 0; i < resumes.length; i++) {
      const entry = resumes[i]
      if (entry.resumedAt !== undefined && prevResumes[i]?.resumedAt === undefined)
        out.push(
          ev(ids, 'ATTEMPT_RESUMED', entry.resumedAt, `ATTEMPT_RESUMED:${d.id}:${i}`, {
            toAccountId: entry.toAccountId ?? null
          })
        )
    }

    if (d.nativeSessionId !== undefined && d.nativeSessionId !== was?.nativeSessionId) {
      const type = was?.nativeSessionId === undefined ? 'AGENT_NATIVE_SESSION_BOUND' : 'AGENT_NATIVE_SESSION_CHANGED'
      out.push(
        ev(ids, type, now, `${type}:${d.id}:${d.nativeSessionId}`, {
          nativeSessionId: d.nativeSessionId,
          ...externalSeat(d, { provider: d.provider })
        })
      )
    }
  }
  return out
}

/** The GitHub log entries a Run's record gained in this write (GitHub lifecycle G6, design §5.5), one row each, as the
 *  public events read them (publicEvents.ts githubEventsOf). One-shot: keyed on the entry's seq, which is never reused,
 *  and at the entry's own time. */
function githubEvents(prev: OrchState, next: OrchState): ContinuityEvent[] {
  const before = new Map(prev.runs.map((r) => [r.id, r.githubState]))
  const out: ContinuityEvent[] = []
  for (const run of next.runs) {
    const gs = run.githubState
    const was = before.get(run.id)
    if (gs === undefined || gs === was) continue
    const seen = was?.seq ?? 0
    for (const e of gs.log) {
      if (e.seq <= seen) continue
      const type = GITHUB_ROW[e.kind]
      if (type === null) continue
      out.push(
        ev({ runId: run.id }, type, e.at, `${type}:${run.id}:${e.seq}`, {
          seq: e.seq,
          ...(e.pr !== undefined ? { pr: e.pr } : {}),
          ...(e.sha !== undefined ? { sha: e.sha } : {}),
          ...(e.check !== undefined ? { check: e.check } : {}),
          ...(e.class !== undefined ? { class: e.class } : {}),
          ...(e.reason !== undefined ? { reason: e.reason } : {})
        })
      )
    }
  }
  return out
}

/** A Gate that is resolved now and was not before (P3). Keyed on the Gate: it resolves once. */
function gateEvents(prev: OrchState, next: OrchState, now: string): ContinuityEvent[] {
  const before = new Map(prev.gates.map((g) => [g.id, g]))
  const out: ContinuityEvent[] = []
  for (const g of next.gates) {
    if (g.status !== 'resolved' || before.get(g.id)?.status === 'resolved') continue
    out.push(
      ev({ runId: g.runId, taskId: g.taskId }, 'GATE_RESOLVED', g.resolvedAt ?? now, `GATE_RESOLVED:${g.id}`, {
        gateId: g.id,
        kind: g.kind ?? null,
        question: g.question,
        resolution: g.resolution ?? null
      })
    )
  }
  return out
}

/** Everything the write prev → next did, in journal order: runs that started, then the Runs' GitHub events (before the
 *  Task rows, as the public events put merge-ready ahead of the completion it comes with), then task transitions,
 *  then the questions answered, then dispatch (worker attempt) changes, then runs that paused, resumed
 *  or finished. `stamp` ends every repeatable row's key (P1, P2): the Host passes
 *  `<hostStartedAt>#<version>`, everyone else the default, `now`. */
export function deriveEvents(prev: OrchState, next: OrchState, now: string, stamp: string = now): ContinuityEvent[] {
  return [
    ...runStartEvents(prev, next, now, stamp),
    ...githubEvents(prev, next),
    ...taskEvents(prev, next, now, stamp),
    // After the Task rows (P3): a transition's first row stays the Task's.
    ...gateEvents(prev, next, now),
    ...dispatchEvents(prev, next, now, stamp),
    ...runEndEvents(prev, next, now, stamp)
  ]
}
