// `tasks review` (universal agents Task 13, the plan's task-review): a Task's current revision put before a reviewer the
// caller chose, any one `agents eligible --role reviewer` lists as eligible for the Task's Run, an account or an external
// agent, for any implementer. Nothing here names a pair of agents.
//
// **No new review engine.** The chosen reviewer is kept as the Task's own (Task.reviewer), which the review start every
// review takes reads first (exec/review.ts): so this review, and every later one of the Task, is that reviewer's. A
// completed Task goes back to `reviewing` and the Host's review start opens the review Dispatch, at the head the
// revision's last attempt recorded; its verdict goes the way every verdict goes (state.ts applyReviewResult), so a
// blocking finding sends the Task to a repair or a question within the current revision's budget. A Task whose review is
// still to come (`validating`, or `reviewing` before its review Dispatch opened) keeps the reviewer for that review, and
// nothing is started here.
//
// **Only the exact current revision is reviewed**, and only while nothing has moved on from it: the guards are
// `tasks revise`'s own (revise.ts nothingMovedOn), so a merged or carried Run, a started dependent, a gone folder or a
// review nobody would follow up on is refused in revise's words. The review judges the range from the Task's own base to
// the head its last attempt recorded, and its brief says when the folder has moved past it (exec/review.ts `judged`).
// The Run reopens through the Host's end stamping (runRecord.ts stampRunEnds), as a revision's does. Who may ask is who
// may revise.
//
// **A Task blocked because its chosen reviewer could not start** (a Gate marked Gate.chosenReviewer: the reviewer is gone,
// signed out, sandbox-refused, or Settings could not be read) takes another here, as the Gate advises: the Gate is closed
// as superseded and the review starts, as for a completed Task (fix round 1, minor 2). Any other blocked Task is refused.
import type { EligibleAgent } from '../agents/eligible'
import type { AgentInstance } from '../agents/resolve'
import type { ModelBinding } from '../modelProfiles/types'
import { EXTERNAL_AGENT_ID } from '../settings/externalReviewers'
import { attemptsOf, workerOf } from './collabResult'
import { delegatorRefusal, eligibilityRefusal } from './delegate'
import { workRanSandboxed } from './exec/checkSandbox'
import { isLifecycleTask } from './lifecycleTask'
import { independenceOf, modelRefusal, type Independence } from './reviewer'
import { nothingMovedOn, placementOf } from './revise'
import { leavingEnd, runGatedForTask, workSandboxed, type OrchState } from './state'
import { builtOn } from './taskRepair'
import { revisionOf, type Gate, type Task } from './types'

type Reply = { status: number; body: unknown }
const bad = (error: string): Reply => ({ status: 400, body: { error } })
const conflict = (error: string): Reply => ({ status: 409, body: { error } })

/** The reviewer `tasks review --reviewer` keeps on the Task: the one named, with the model profile the Task already held
 *  for that same agent (model profiles design 3.7). Another agent, or accounts, drops it: a profile was picked for one
 *  OpenCode reviewer, and `tasks review` names none. */
export function reviewKept(had: Task['reviewer'], named: NonNullable<Task['reviewer']>): NonNullable<Task['reviewer']> {
  if (had !== undefined && 'agentId' in had && 'agentId' in named && had.agentId === named.agentId && had.modelProfileId !== undefined)
    return { agentId: named.agentId, modelProfileId: had.modelProfileId }
  return named
}

/** What `tasks review` answers beside the Task (and `placedBy: 'hand'` with a `note`, when nothing but the person would
 *  place what a verdict sends back). `dispatchId` is absent: the Host's review start opens the review Dispatch after this
 *  answer (`tasks result` shows it). `queued` when the review was still to come and takes this reviewer. */
export interface ReviewAnswer {
  dispatchId?: string
  reviewer: string
  independence: Independence
  queued?: true
  /** The review will be refused when it starts (model profiles design 3.11): the Task or Settings requires a different
   *  model and the reviewer's is the same or unknown. Only told here; the start decides (exec/review.ts). */
  modelRefusal?: string
}

/** What the command layer lends `tasks review`: the state, the time, who calls, whether a folder is there, which sessions
 *  run, who may review in a Run, whether this process runs reviews, its commit and the review start. */
export interface ReviewRequestPorts {
  /** The state now: read again after the eligibility read, so nothing awaits between the read the plan is made on and its
   *  commit. */
  state(): OrchState
  now: string
  caller: { sessionId: string; agent: boolean }
  folderExists(path: string): boolean
  /** Whether a session is running, by the Host's session registry, read before `state()`. */
  sessionAlive(sessionId: string): boolean
  /** `agents eligible --run --role reviewer` for this caller; a Reply when the agents cannot answer. */
  eligible(runId: string): Promise<EligibleAgent[] | Reply>
  /** This process starts reviews (OrchServerDeps.startReview); without it nothing would ever take the review. */
  canReview: boolean
  commit(next: OrchState): Promise<void>
  /** The review start every review takes (OrchServerDeps.startReview), called after the commit. */
  startReview(taskId: string): void
  /** The model a model profile names (model profiles design 3.11), read from the store; null when the store does not
   *  have it or cannot be read. Without it an external reviewer's model is unknown in the answer. */
  reviewerModel?(profileId: string): Promise<Pick<ModelBinding, 'modelProviderId' | 'modelId'> | null>
  /** Whether Settings › 검토자 asks every review for a different model; false when it does not or cannot be read. */
  settingsRequireDifferentModel?(): Promise<boolean>
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

/** The reviewer `--reviewer` names, by its shape: one account id, or one external agent id, and the Task.reviewer that
 *  keeps it; else the 400 that refuses it. `tasks review` and task-create (universal agents Task 18) read it so. */
export function reviewerNamed(raw: string): { ok: true; ref: string; stored: NonNullable<Task['reviewer']> } | { ok: false; reply: Reply } {
  const no = { ok: false as const, reply: bad('--reviewer must be one account id or one external agent id (ext_ and 8 hex, from Settings, Agents)') }
  if (raw.includes(',')) return no
  if (raw.startsWith('ext_')) return EXTERNAL_AGENT_ID.test(raw) ? { ok: true, ref: raw, stored: { agentId: raw } } : no
  return { ok: true, ref: raw, stored: { accountIds: [raw] } }
}

/** The `agents eligible --role reviewer` entry of the reviewer `ref` names, from the answer for the Task's Run: an id no
 *  entry has is 404 and one that may not review there is 400 with its reason (delegate.ts eligibilityRefusal). `tasks
 *  review` and task-create (universal agents Task 18) check their reviewer with it. */
export function eligibleReviewer(entries: readonly EligibleAgent[], ref: string): { ok: true; entry: EligibleAgent } | { ok: false; reply: Reply } {
  const unfit = eligibilityRefusal(entries, [ref], 'reviewer')
  if (unfit) return { ok: false, reply: unfit }
  const entry = entries.find((e) => e.ref === ref && e.role === 'reviewer')
  if (!entry) return { ok: false, reply: { status: 404, body: { error: `unknown agent: ${ref}` } } }
  return { ok: true, entry }
}

/** The Task's status that takes a review now: `completed` is reviewed now, and so is a Task `blocked` by a Gate on its
 *  chosen reviewer (`over`, closed as superseded); `validating`, and `reviewing` before its review Dispatch opened, take
 *  the reviewer for the review still to come. */
function whenReviewed(s: OrchState, task: Task): { now: true; over?: Gate } | { queued: true } | { refused: string } {
  if (task.status === 'completed') return { now: true }
  if (task.status === 'blocked') {
    const over = s.gates.find((g) => g.taskId === task.id && g.status === 'open' && g.chosenReviewer !== undefined)
    if (over) return { now: true, over }
  }
  if (task.status === 'validating') return { queued: true }
  if (task.status === 'reviewing') {
    const open = s.dispatches.find((d) => d.taskId === task.id && d.review === true && !d.outcome && !d.endedAt)
    return open ? { refused: `a review of task ${task.id} is running now (dispatch ${open.id}); ask again once it has given its verdict` } : { queued: true }
  }
  return {
    refused: `task ${task.id} is ${task.status}; only a completed Task, one whose review is still to come, or one blocked because its chosen reviewer could not start takes a review`
  }
}

/** `tasks review`, all of it: 200 `{ task, review }`, `review.queued` when the review was still to come. Who may ask is who
 *  may revise (delegate.ts delegatorRefusal): a person, the app or the SDK on any Task; an agent on a Task of a Run it
 *  coordinates. A worker never reaches here (COORDINATOR_ONLY). */
export async function requestReview(io: ReviewRequestPorts, args: Record<string, unknown>): Promise<Reply> {
  const taskId = text(args.task) ?? text(args.taskId) ?? text(args.id)
  if (taskId === null) return bad('--task is required: the Task to review (from `tasks list`)')
  const raw = text(args.reviewer)
  if (raw === null) return bad('--reviewer is required: an account id or an external agent id, from `agents eligible --role reviewer`')
  const named = reviewerNamed(raw)
  if (!named.ok) return named.reply
  let asked: number | undefined
  if (args.revision !== undefined && args.revision !== null && args.revision !== '') {
    const n = typeof args.revision === 'number' ? args.revision : /^\d+$/.test(String(args.revision)) ? Number(args.revision) : NaN
    if (!Number.isInteger(n) || n < 1) return bad('--revision must be a whole number from 1')
    asked = n
  }
  const requireIndependent = args.requireIndependent === true

  const s = io.state()
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return { status: 404, body: { error: `unknown task: ${taskId}` } }
  if (task.runId !== undefined) {
    const who = delegatorRefusal(s, io.caller, task.runId)
    if (who) return who
  } else if (io.caller.agent) return { status: 403, body: { error: `task ${taskId} is in no Run this session coordinates` } }
  if (isLifecycleTask(task)) return conflict(`task ${taskId} carries its Run to GitHub; it is reviewed with its pull request, not on request`)
  if (task.runId === undefined || !s.runs.some((r) => r.id === task.runId))
    return conflict(`task ${taskId} belongs to no Run: a Job's plan is not reviewed, a Task of its Run is`)
  if (task.placement) return conflict(`task ${taskId} is worked and reviewed on another computer: ask for a review when it is added, or send it back with \`astera tasks revise\``)
  const current = revisionOf(task)
  if (asked !== undefined && asked > current) return bad(`task ${taskId} is on revision ${current}; there is no revision ${asked}`)
  // An old revision's result never stands for the work now
  if (asked !== undefined && asked < current) return conflict(`revision ${asked} is superseded`)
  if (!io.canReview) return conflict('reviews are run by the Astera Host, and this caller is not one')

  const entries = await io.eligible(task.runId)
  if (!Array.isArray(entries)) return entries
  const chosen = eligibleReviewer(entries, named.ref)
  if (!chosen.ok) return chosen.reply
  const entry = chosen.entry
  // The model the review will run on (model profiles design 3.11): the model profile the Task keeps for this reviewer,
  // read here, before the state is read again, and taken below only if the Task then still keeps that profile
  const keptProfile = (t: Task): string | undefined => {
    const k = reviewKept(t.reviewer, named.stored)
    return 'agentId' in k ? k.modelProfileId : undefined
  }
  const profileId = keptProfile(task)
  const profileModel = profileId !== undefined && io.reviewerModel ? await io.reviewerModel(profileId) : null
  // And whether Settings ask every review for a different model, read now for the same reason (asked only when the Task
  // does not ask itself)
  const settingsAsk = task.requireDifferentModel !== true && io.settingsRequireDifferentModel ? await io.settingsRequireDifferentModel() : false

  // The state again: the eligibility read awaited. Nothing awaits from here to the commit.
  const fresh = io.state()
  const now = fresh.tasks.find((t) => t.id === taskId)
  const run = now?.runId !== undefined ? fresh.runs.find((r) => r.id === now.runId) : undefined
  if (!now || !run) return { status: 404, body: { error: `unknown task: ${taskId}` } }
  if (revisionOf(now) !== current) return conflict(`revision ${current} is superseded`)
  if (now.cancelled !== undefined) return conflict(`task ${taskId} was cancelled`)
  const when = whenReviewed(fresh, now)
  if ('refused' in when) return conflict(when.refused)
  // An external agent has no sandbox: work that ran in one is not handed to it (exec/externalReview.ts refuses the same)
  if (entry.instance.kind === 'external' && (workSandboxed(fresh, now) || workRanSandboxed(fresh, now)))
    return bad(`${named.ref} cannot be the reviewer here: this task's work ran in a sandbox, and an external agent cannot be sandboxed`)
  const attempt = attemptsOf(fresh, taskId)
    .filter((d) => (d.revision ?? 1) === current)
    .at(-1)
  if (!attempt) return conflict(`task ${taskId} has no attempt of revision ${current} to review`)
  // The implementer as the review start reads it: an external agent through its registration, which the rows carry
  const registrations = entries.flatMap((e) => (e.instance.kind === 'external' ? [e.instance] : []))
  const implementer: AgentInstance = workerOf(attempt, registrations).instance
  // The model of each: the work's recorded binding, and an account's provider or the profile the reviewer will run on.
  // Only said here; a review that requires a different model is refused at its start (exec/review.ts), as the start
  // reads the profile again then
  const reviewerModel = profileModel !== null && keptProfile(now) === profileId ? profileModel : undefined
  const independence = independenceOf(implementer, entry.instance, {
    ...(attempt.modelBinding ? { implementer: attempt.modelBinding } : {}),
    ...(reviewerModel ? { reviewer: reviewerModel } : {})
  })
  if (requireIndependent && independence.sameAgent) return conflict('the reviewer is the same agent that did the work')
  // Said when the review will be refused at its start for its reviewer's model (fix round 1); the ask still stands
  const refusal = modelRefusal(now.requireDifferentModel === true || settingsAsk, independence.model)
  const refused = refusal !== null ? { modelRefusal: refusal } : {}

  const kept: Task = { ...now, reviewer: reviewKept(now.reviewer, named.stored), reviewRequested: true, updatedAt: io.now }
  /** A Run a person drives from their own shell: what a verdict sends back is theirs to start, and the answer says so. */
  const byHand = (placement: string) =>
    placement === 'hand'
      ? { placedBy: 'hand' as const, note: `if the review sends this task back, nothing places its next attempt: start it by hand with worker-start --task ${taskId}, as its first was` }
      : {}
  if ('queued' in when) {
    await io.commit({ ...fresh, tasks: fresh.tasks.map((t) => (t.id === taskId ? kept : t)) })
    return {
      status: 200,
      body: { task: kept, review: { reviewer: named.ref, independence, queued: true, ...refused } satisfies ReviewAnswer, ...byHand(placementOf(fresh, now, run, io.now, io.sessionAlive)) }
    }
  }
  // A reviewer is a session the Host starts for this Run: not while a person has it stopped (exec/reviewGate.ts asks the same)
  if (runGatedForTask(fresh, now))
    return conflict(`task ${taskId}'s run is not one Astera starts work on now: the run or its job is paused, or the job has not been started. Resume or start it, then ask for the review`)
  const still = nothingMovedOn(fresh, now, run, io.now, {
    act: { done: 'reviewed again', ask: 'ask for the review' },
    folder: { path: attempt.cwd, gone: 'the folder its work was done in is gone' },
    folderExists: io.folderExists,
    sessionAlive: io.sessionAlive
  })
  if (!still.ok) return { status: still.status, body: { error: still.error } }
  // Back to `reviewing`, past the transition table as a person's repair reopens a completed Task (taskRepair.ts); every
  // Task built on it that was ready goes back to pending, so none is placed on a result under review. A Task blocked on
  // its chosen reviewer has its open questions answered by this choice, as a revision answers them (revise.ts)
  const reviewing: Task = { ...leavingEnd(kept, 'reviewing'), status: 'reviewing' }
  const demote = new Set(builtOn(fresh, taskId).filter((t) => t.status === 'ready').map((t) => t.id))
  const superseded = `superseded: tasks review chose ${named.ref} to review it instead`
  await io.commit({
    ...fresh,
    tasks: fresh.tasks.map((t) => (t.id === taskId ? reviewing : demote.has(t.id) ? { ...t, status: 'pending' as const, updatedAt: io.now } : t)),
    ...(when.over !== undefined
      ? {
          gates: fresh.gates.map((g) =>
            g.taskId === taskId && g.status === 'open' ? { ...g, status: 'resolved' as const, resolution: superseded, resolvedAt: io.now } : g
          )
        }
      : {})
  })
  io.startReview(taskId)
  return { status: 200, body: { task: reviewing, review: { reviewer: named.ref, independence, ...refused } satisfies ReviewAnswer, ...byHand(still.placement) } }
}
