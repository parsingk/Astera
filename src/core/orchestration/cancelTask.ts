// `tasks cancel` (universal agents Task 14, the plan's task-cancel): a Task's work stopped, and an honest word on whether
// the stop was seen. Nothing new runs a process here: each open Dispatch of the Task is closed as `worker-stop` closes
// one (`closedBy: 'stop'`), an account worker's session is killed through `releaseWorker` as worker-stop kills it, and an
// external agent's or reviewer's run sees its Dispatch closed at its next poll and ends as it always did (the agent is
// asked to cancel its turn, then killed). The Task goes to `failed` with `cancelled` set, and the Tasks built on it stay
// pending, listed in the answer; the Run's outcome reads a cancelled Task as any failed one.
//
// **Confirmed only when seen** (spec §3.5 OUTCOME_UNKNOWN): `cancelled.confirmed` is true at once when nothing of the Task
// was running, and otherwise only once the end of every process the cancel stopped was observed: an account worker's
// session exit reaching handleExit, an external agent's or reviewer's process exit seen by its run. Each Dispatch the
// cancel closed carries `exitObserved` for that (false, then true). So does the Task's latest attempt when it was closed
// without its end being seen (abandoned, or `outcome_unknown`; fix round 1, the controller's ruling): its process may
// still run, so the cancel waits on it too and stays unconfirmed until that end is observed. An external agent's or
// reviewer's run that closes its own Dispatch records the mark itself (fix round 2): true when it saw the process end or
// started none, so a cancel of a Task blocked on that failure is confirmed at once, and false otherwise. A review
// Dispatch removed rather than closed (a failed external review's, or one a review start's Gate removed) leaves its
// unseen end on the Task instead (Task.reviewEndsUnseen, fix round 3), which a cancel waits on the same way. The answer waits up to the
// stop and kill graces the code already has; an end seen after the answer still confirms the cancel through the normal
// commit (`observeStopEnd`), and `tasks result` reads `cancelled` from then on, `unknown` before.
import { delegatorRefusal } from './delegate'
import { isLifecycleTask } from './lifecycleTask'
import { settlePendingQuestions, type OrchState } from './state'
import { builtOn } from './taskRepair'
import { CANCEL_REASON_MAX, type Dispatch, type Task } from './types'

export { CANCEL_REASON_MAX }

type Reply = { status: number; body: unknown }
type Refusal = { ok: false; status: 409; error: string }
export type CancelRecord = NonNullable<Task['cancelled']>

/** How often the answer looks again for the stop to be seen: the state polls' interval in command.ts (POLL_MS). */
const SEEN_POLL_MS = 50
/** How many times the open attempts are read and released before the cancel is planned (fix round 1, minor 3): an
 *  attempt opened while the last ones were being released is released too, and one still opening after these rounds is
 *  refused rather than closed with its session running on. */
const RELEASE_ROUNDS = 3

const isOpen = (d: Dispatch): boolean => !d.outcome && !d.endedAt

/** The Dispatches Task `task`'s cancel waits on: every one of the Task that carries `exitObserved`. A cancel sets it on
 *  each attempt it closes and on an attempt it found closed with its end unseen (unseenEnd); an external agent's or
 *  reviewer's run sets it on the Dispatch it closes itself. A stop an earlier cancel made, or a close whose end was not
 *  seen, counts as well: its process may still be running the Task's work. */
export function stoppedByCancel(s: OrchState, task: Task): Dispatch[] {
  if (task.cancelled === undefined) return []
  return s.dispatches.filter((d) => d.taskId === task.id && d.exitObserved !== undefined)
}

/** Whether the end of every process Task `task`'s cancel waits on was seen: its Dispatches (stoppedByCancel) and its
 *  removed review Dispatches (Task.reviewEndsUnseen). True when it waits on none. */
export const cancelSeen = (s: OrchState, task: Task): boolean =>
  stoppedByCancel(s, task).every((d) => d.exitObserved === true) && (task.reviewEndsUnseen?.length ?? 0) === 0

/** The end of the processes behind what `pick` chooses, seen: each Dispatch marked `exitObserved: false` is marked seen,
 *  each removed review Dispatch a Task lists (Task.reviewEndsUnseen, read as its `dispatchId` and `sessionId`) is dropped
 *  from the list, and a cancel whose every stop is now seen is confirmed. Null when nothing changes, so a caller commits
 *  only what moved. The two callers are what sees a process end: handleExit for an account worker's session, and the
 *  external agent's and reviewer's runs for their process. Pure. */
export function observeStopEnd(s: OrchState, pick: (d: { id: string; sessionId?: string }) => boolean): OrchState | null {
  const seen = new Set(s.dispatches.filter((d) => d.exitObserved === false && pick(d)).map((d) => d.id))
  const cleared = new Set<string>()
  const listed = s.tasks.map((t) => {
    const ends = t.reviewEndsUnseen
    if (ends === undefined) return t
    const left = ends.filter((e) => !pick({ id: e.dispatchId, ...(e.sessionId !== undefined ? { sessionId: e.sessionId } : {}) }))
    if (left.length === ends.length) return t
    cleared.add(t.id)
    if (left.length > 0) return { ...t, reviewEndsUnseen: left }
    const { reviewEndsUnseen: _gone, ...rest } = t
    return rest
  })
  if (seen.size === 0 && cleared.size === 0) return null
  const marked: OrchState = { ...s, tasks: listed, dispatches: s.dispatches.map((d) => (seen.has(d.id) ? { ...d, exitObserved: true } : d)) }
  const tasks = new Set([...s.dispatches.filter((d) => seen.has(d.id)).map((d) => d.taskId), ...cleared])
  return {
    ...marked,
    // The record's flag only: `updatedAt` is left as it was, since nothing of the Task's work changed, and a finished
    // Run's end read from its Tasks (running.ts runEndOf) must not move with it
    tasks: marked.tasks.map((t) =>
      tasks.has(t.id) && t.cancelled !== undefined && !t.cancelled.confirmed && cancelSeen(marked, t) ? { ...t, cancelled: { ...t.cancelled, confirmed: true } } : t
    )
  }
}

/** The Task's latest attempt when nothing of the Task is open and that attempt was closed without its end being seen:
 *  abandoned (`worker-abandon` gives up tracking it, and its resources may still be live) or `outcome_unknown` (lost).
 *  Undefined otherwise, and for one that carries `exitObserved: true`: its end was seen, by a cancel's wait or by the run
 *  that closed it (externalWork.ts, externalReview.ts). */
function unseenEnd(mine: readonly Dispatch[]): Dispatch | undefined {
  if (mine.some(isOpen)) return undefined
  const latest = [...mine].sort((a, b) => a.startedAt.localeCompare(b.startedAt)).at(-1)
  if (latest === undefined || latest.exitObserved === true) return undefined
  return latest.closedBy === 'abandon' || latest.workerState === 'outcome_unknown' ? latest : undefined
}

/** The state with Task `taskId` cancelled, or the refusal. Its open Dispatches are closed as worker-stop closes one
 *  (`stopped`, `closedBy: 'stop'`) and marked `exitObserved: false`, their pending questions settled with no answer as a
 *  report settles them; a latest attempt whose end was never seen (unseenEnd) is marked `exitObserved: false` too and
 *  left as it was otherwise; its open questions to a person are closed as superseded, so no answer brings it back; and
 *  the Task goes to `failed` with the record, confirmed only when every Dispatch it waits on (stoppedByCancel) was seen
 *  to end, which is at once when it waits on none. The move to `failed` is past the transition table, as mark-failed's
 *  is: a pending, ready or blocked Task has no edge there. `by` is the caller's session id or `'person'`; who may ask is
 *  the caller's check (cancelTask). Pure. */
export function planCancel(
  s: OrchState,
  taskId: string,
  by: string,
  reason: string | undefined,
  now: string
): { ok: true; next: OrchState; record: CancelRecord } | Refusal {
  const refuse = (error: string): Refusal => ({ ok: false, status: 409, error })
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return refuse(`unknown task: ${taskId}`)
  if (isLifecycleTask(task)) return refuse(`task ${taskId} carries its Run to GitHub; stop the Run instead`)
  if (task.runId === undefined || !s.runs.some((r) => r.id === task.runId))
    return refuse(`task ${taskId} belongs to no Run: a Job’s plan is not cancelled, a Task of its Run is`)
  if (task.status === 'completed') return refuse(`task ${taskId} is completed: its work is done, and a completed Task is not cancelled`)
  if (task.status === 'failed') return refuse(`task ${taskId} has already failed: there is no work of it to stop`)
  const mine = s.dispatches.filter((d) => d.taskId === taskId)
  const open = new Set(mine.filter(isOpen).map((d) => d.id))
  const unseen = unseenEnd(mine)?.id
  const dispatches = s.dispatches.map((d) =>
    open.has(d.id)
      ? { ...d, workerState: 'stopped' as const, endedAt: now, closedBy: 'stop' as const, exitObserved: false }
      : d.id === unseen
        ? { ...d, exitObserved: false }
        : d
  )
  const seen = dispatches.every((d) => d.taskId !== taskId || d.exitObserved !== false) && (task.reviewEndsUnseen?.length ?? 0) === 0
  const record: CancelRecord = { by, at: now, ...(reason !== undefined ? { reason } : {}), confirmed: seen }
  let messages = s.messages
  for (const id of open) messages = settlePendingQuestions(messages, id)
  // Out of `validating` a skipped round and a lifecycle round handed over are over, as moveTask drops them
  const { checkResume: _round, ciWait: _handed, ...rest } = task
  const cancelled: Task = { ...rest, status: 'failed', cancelled: record, updatedAt: now }
  return {
    ok: true,
    record,
    next: {
      ...s,
      messages,
      tasks: s.tasks.map((t) => (t.id === taskId ? cancelled : t)),
      dispatches,
      gates: s.gates.map((g) =>
        g.taskId === taskId && g.status === 'open' ? { ...g, status: 'resolved' as const, resolution: 'superseded by the cancel', resolvedAt: now } : g
      )
    }
  }
}

/** What the command layer lends `tasks cancel`. */
export interface CancelPorts {
  /** The state now: read again after every await. */
  state(): OrchState
  now: string
  caller: { sessionId: string; agent: boolean }
  /** worker-stop's refusal of a Dispatch whose worker-start has not answered yet (command.ts stillStarting), or null. */
  stillStarting(open: readonly Dispatch[]): Reply | null
  /** Ends the session behind an open Dispatch as worker-stop does (releaseWorker), when it has one to end: an account
   *  worker's. Awaited, so a refusal reaches the caller before anything is marked. */
  release(d: Dispatch): Promise<void>
  commit(next: OrchState): Promise<void>
  /** How long the answer waits for the stop to be seen. */
  waitMs: number
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The answer: the Task, its record, and the Tasks built on it (down the whole chain), which stay pending. */
function answer(s: OrchState, task: Task, repeated: boolean): Reply {
  return {
    status: 200,
    body: { task, cancelled: task.cancelled, dependents: builtOn(s, task.id).map((t) => t.id), ...(repeated ? { repeated: true } : {}) }
  }
}

/** `tasks cancel`, all of it: 200 `{ task, cancelled, dependents }`, or with `repeated: true` the first record as it is
 *  for a Task a cancel already failed. Who may ask is who may revise (revise.ts reviseTask): a person, the app or the SDK
 *  on any Task, an agent on a Task of a Run it coordinates (delegate.ts delegatorRefusal); a worker never reaches here
 *  (COORDINATOR_ONLY). A retained session is refused as worker-stop refuses it, and so is a start still in flight. */
export async function cancelTask(io: CancelPorts, args: Record<string, unknown>): Promise<Reply> {
  const bad = (error: string): Reply => ({ status: 400, body: { error } })
  const taskId = text(args.task) ?? text(args.taskId) ?? text(args.id)
  if (taskId === null) return bad('--task is required: the Task to cancel (from `tasks list`)')
  if (args.reason !== undefined && typeof args.reason !== 'string') return bad('--reason is a text')
  const reason = text(args.reason) ?? undefined
  if (reason !== undefined && reason.length > CANCEL_REASON_MAX) return bad(`--reason is at most ${CANCEL_REASON_MAX} characters`)
  const s = io.state()
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return { status: 404, body: { error: `unknown task: ${taskId}` } }
  if (task.runId !== undefined) {
    const who = delegatorRefusal(s, io.caller, task.runId)
    if (who) return who
  } else if (io.caller.agent) return { status: 403, body: { error: `task ${taskId} is in no Run this session coordinates` } }
  // A second cancel answers the first: a retry after a lost answer changes nothing
  if (task.status === 'failed' && task.cancelled !== undefined) return answer(s, task, true)
  const by = io.caller.agent ? io.caller.sessionId : 'person'
  const checked = planCancel(s, taskId, by, reason, io.now)
  if (!checked.ok) return { status: checked.status, body: { error: checked.error } }

  // Each session is ended first, as worker-stop ends it, and worker-stop's two refusals come before that: in the first
  // round a refusal leaves everything as it was. An attempt opened while those were released is released in the next
  // round the same way; the plan closes only attempts this cancel released, so none is marked stopped while it runs on.
  const released = new Set<string>()
  const unreleased = (st: OrchState): Dispatch[] => st.dispatches.filter((d) => d.taskId === taskId && isOpen(d) && !released.has(d.id))
  for (let round = 0; round < RELEASE_ROUNDS; round++) {
    const open = unreleased(io.state())
    if (open.length === 0) break
    const retained = open.find((d) => d.retained)
    if (retained)
      return { status: 409, body: { error: `dispatch is retained: ${retained.id} (a session held by worker-retain is not stopped); release it with worker-release first` } }
    const starting = io.stillStarting(open)
    if (starting) return starting
    for (const d of open) {
      await io.release(d)
      released.add(d.id)
    }
  }

  // Planned again on the state as it is now: what is open now is closed, and a Task that moved meanwhile is answered
  const fresh = io.state()
  const now = fresh.tasks.find((t) => t.id === taskId)
  if (now?.status === 'failed' && now.cancelled !== undefined) return answer(fresh, now, true)
  const late = unreleased(fresh)[0]
  if (late !== undefined)
    return { status: 409, body: { error: `task ${taskId} opened attempt ${late.id} while it was being cancelled; cancel it again` } }
  const plan = planCancel(fresh, taskId, by, reason, io.now)
  if (!plan.ok) return { status: plan.status, body: { error: plan.error } }
  await io.commit(plan.next)

  // Waited for, up to the graces the stops already have: confirmed only once every stopped process's end is seen
  const confirmed = (): boolean => io.state().tasks.find((t) => t.id === taskId)?.cancelled?.confirmed === true
  const deadline = Date.now() + io.waitMs
  while (!confirmed() && Date.now() < deadline) await sleep(Math.min(SEEN_POLL_MS, Math.max(0, deadline - Date.now())))
  const after = io.state()
  // A Task deleted with its Run meanwhile is answered as the cancel committed it
  return answer(after, after.tasks.find((t) => t.id === taskId) ?? plan.next.tasks.find((t) => t.id === taskId)!, false)
}
