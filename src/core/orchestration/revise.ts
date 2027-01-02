// `tasks revise` (universal agents Task 12, the plan's task-revise; ADR-UA-05): a finished Task sent back to its agent
// with an instruction, as a new revision of the same Task. The revision goes up by one, the request is kept on the Task,
// the round the last revision ended on is cleared so nothing of it decides the new one, and the Task goes back to ready
// where whoever places it today places it again: the Host for a Task it placed (hostPlaced), the Run's driver otherwise.
// Its next Dispatch carries the new revision (state.ts revisionStamp), and its brief the request (revisionSectionOf).
//
// **Bounded**: revision 1 is the original, and a Task takes MAX_REVISIONS more. **Only while nothing has moved on from
// it** (the controller's rulings round, C3). A Run's end is derived from its Tasks and undone when one runs again
// (runRecord.ts stampRunEnds), so an ended Run is no bar: what cannot be undone is a merge into the project folder
// (`run-merge`, JobRun.mergedAt) and a carry through GitHub. A failed or blocked Task is revised as tasks-repair repairs
// one, after its Run's end too, while no lifecycle Task carries the Run; a completed Task only while its Run has been
// neither merged nor carried to GitHub. For every one, no Task built on it, down the whole chain, has started, the
// folder its next attempt works in (the Run's root) is still there, and someone will place that attempt (fix round 1,
// Important 1): Astera, for a Task it places (`tasks delegate`) or a Run it drives, or else the Run's driver, alive. A
// revision nobody would place would sit at ready in a Run that reads as running. **The key makes a retry safe**: kept
// on the request it made, so a revise sent again after a lost answer answers that revision and changes nothing.
//
// **A revision starts a fresh convergence budget** (C4), as a new Task would: the round's fields and the time budget's
// clock are cleared here, and the repair and review-round counts read the current revision's Dispatches alone
// (convergence.ts ofCurrentRevision).
import { coordinatorStarting, jobOf, placedByApp, type OrchState } from './state'
import { attemptsOf } from './collabResult'
import { delegatorRefusal } from './delegate'
import { runRootOf } from './integrate'
import { isLifecycleTask, openLifecycleTaskOf } from './lifecycleTask'
import { builtOn, readyForRepair } from './taskRepair'
import { DELEGATION_KEY_MAX, MAX_REVISIONS, REVISION_INSTRUCTION_MAX, REVISION_REPORT_MAX, revisionOf, type JobRun, type Task } from './types'
import { appCoordinatorOf } from './appCoordinator'

export { MAX_REVISIONS, REVISION_INSTRUCTION_MAX, REVISION_REPORT_MAX }

type Reply = { status: number; body: unknown }
/** Why a Task is not sent back to its agent now; the word a client reads in the refusal's `reason`. `not-over` is of one never
 *  begun too. */
export type ReviseWhy = 'merged' | 'github' | 'built-on' | 'folder-gone' | 'nobody' | 'not-over' | 'busy' | 'cancelled' | 'no-more'
type NotNow = { ok: false; status: 409; why: ReviseWhy; error: string }
type Refusal = { ok: false; status: 400; error: string } | NotNow
const badAsk = (error: string): Refusal => ({ ok: false, status: 400, error })
const notNow = (why: ReviseWhy, error: string): NotNow => ({ ok: false, status: 409, why, error })

/** What a revised Task's brief says (exec/coordinator.ts revisionSection): the revision, the instruction, and the
 *  previous revision's last report (null when it recorded none), cut to its last REVISION_REPORT_MAX characters. */
export interface RevisionSection {
  revision: number
  instruction: string
  report: string | null
  cut: boolean
}

/** What a revised Task's reviewer reads beside the original requirement (C2, exec/coordinator.ts buildReviewSpecFile):
 *  every revision request so far, the latest last, and the acceptance criteria the result must still meet. */
export interface ReviewRevision {
  revision: number
  requests: { revision: number; instruction: string }[]
  acceptanceCriteria?: string[]
}

/** The fields of a round that decide a Task's completion, cleared for the new revision so it is checked and reviewed
 *  afresh (Review Focus 3): the last round's checks, their history (which reads an unstable check across rounds), the
 *  review's issues, the last failure's words, a skipped check's resume, whether the last review was file-tools-only, a
 *  forced completion of the last revision, and the time budget's clock (C4: the first validating of the new revision
 *  stamps it again). The completion policy's fingerprint stays (policySnapshot, policyChanged): the policy is the Task's,
 *  not the round's. */
export const ROUND_FIELDS = [
  'checks',
  'checked',
  'recheck',
  'recheckFailed',
  'checkHistory',
  'reviewIssues',
  'lastFailure',
  'checkResume',
  'reviewFileToolsOnly',
  'completionOverride',
  'completionOverrideBy',
  'convergenceStartedAt',
  // The files the last round's validation found suspicious (exec/validation.ts writes it only when there are some):
  // revision 2's reviewer and completion record read its own round's, or none (fix round 1, Minor 3)
  'suspiciousFiles'
] as const satisfies readonly (keyof Task)[]

/** Whether Run `run`'s work has gone to GitHub: a lifecycle Task of it was made (it carries the Run, or carried it), or
 *  the Host's GitHub record of it (`runs-github-record`, JobRun.githubState) shows its branch there: a pull request
 *  bound, candidates for one, or a head read or pushed. A record of a failed read alone is no carry: the Host's watch
 *  reads a GitHub Job's Run from its start (host/githubWatch.ts), before anything of it is pushed. */
function carriedToGitHub(s: OrchState, run: JobRun): boolean {
  if (s.tasks.some((t) => t.runId === run.id && isLifecycleTask(t))) return true
  const gs = run.githubState
  if (gs === undefined) return false
  return gs.binding !== undefined || gs.pr !== undefined || (gs.prCandidates?.length ?? 0) > 0 || gs.headSha !== undefined || gs.lastPushedSha !== undefined
}

/** Who places the next attempt of Task `task` in Run `run` (fix round 1, Important 1, and the controller's ruling on
 *  its concern). Astera places a Task it was handed (`hostPlaced`), one that runs on another computer, and every Task of a Run it drives (`autoDispatch`,
 *  schedule.ts slotsToFill): `'astera'`. Any other Task is the Run's driver's: the coordinator Astera starts for a Job
 *  with a coordinator account (its slot, or a start of it in flight), or the session that drives the Run from outside
 *  (run-create's, `check --run`'s). `'driver'` while one of them runs, `'nobody'` once the Run had one and none runs
 *  (a coordinator whose stop is pending is on its way out, so it counts as gone). A Run that never had a driver (a
 *  person's run-create from their own shell) is the person's: `'hand'`, placed by hand with `worker-start` as its first
 *  attempt was. `alive` is the Host's session registry; without it every recorded driver is taken to run. */
export function placementOf(s: OrchState, task: Task, run: JobRun, now: string, alive?: (sessionId: string) => boolean): 'astera' | 'driver' | 'hand' | 'nobody' {
  const job = jobOf(s, run)
  if (task.hostPlaced === true || task.placement !== undefined || placedByApp(job, run)) return 'astera'
  if (appCoordinatorOf(job) === undefined && run.coordinatorSessionId === undefined && run.externalCoordinatorSessionId === undefined)
    return coordinatorStarting(run, Date.parse(now)) ? 'driver' : 'hand'
  if (alive === undefined || coordinatorStarting(run, Date.parse(now))) return 'driver'
  const drivers = [run.coordinatorStopPending === undefined ? run.coordinatorSessionId : undefined, run.externalCoordinatorSessionId]
  return drivers.some((id) => id !== undefined && alive(id)) ? 'driver' : 'nobody'
}

/** **Only while nothing has moved on from it** (C3): the guards `tasks revise` and `tasks review` (universal agents Task
 *  13) share before they set Task `task` of Run `run` going again, in this order. None while its checks are run again; no
 *  change while a lifecycle Task carries
 *  the Run through GitHub; for a completed Task, none once its Run was merged into the project folder or carried through
 *  GitHub, which running it again does not undo; none once a Task built on it, down the whole chain, has started
 *  (tasks-repair's rule and its words); none when `folder`, where the next work happens, is gone; and none that nobody
 *  would place (placementOf). `act` words the refusals for the command: what is not `done` to the Task, and what to `ask`
 *  again once its driver runs. `folderExists` and `sessionAlive` as planRevision takes them. Pure. */
export function nothingMovedOn(
  s: OrchState,
  task: Task,
  run: JobRun,
  now: string,
  o: {
    act: { done: string; ask: string }
    folder: { path: string; gone: string }
    folderExists?: (path: string) => boolean
    sessionAlive?: (sessionId: string) => boolean
  }
): { ok: true; placement: 'astera' | 'driver' | 'hand' } | NotNow {
  // Its checks read the folder the next work would change (recheck.ts)
  if (task.recheck !== undefined) return notNow('busy', `the checks of task ${task.id} are running again: it can be ${o.act.done} once they end`)
  // Whatever the Task's status: a Run carried through GitHub now takes no change under it until that ends
  const carrying = openLifecycleTaskOf(s, run.id)
  if (carrying)
    return notNow('github', `run ${run.id} is carried through GitHub now (its lifecycle Task ${carrying.id} is open): no Task of it can be ${o.act.done} until that ends`)
  // A completed Task's work may have moved on past its Run: into the project folder, or to GitHub. Neither is undone by
  // running the Task again. A failed or blocked Task's never did (tasks-repair takes one after its Run's end too)
  if (task.status === 'completed') {
    if (run.mergedAt !== undefined)
      return notNow('merged', `run ${run.id} was merged into its project folder at ${run.mergedAt}: its work has moved on, so a completed Task of it is not ${o.act.done}`)
    if (carriedToGitHub(s, run))
      return notNow('github', `run ${run.id} was carried through GitHub: its work has moved on, so a completed Task of it is not ${o.act.done}`)
  }
  // tasks-repair's rule for a completed Task, and its words; a Task tried on the result counts though it is back at ready
  const started = builtOn(s, task.id).find((t) => (t.status !== 'pending' && t.status !== 'ready') || s.dispatches.some((d) => d.taskId === t.id))
  if (started) return notNow('built-on', `task ${started.id} (${started.title}) already started on its result`)
  if (o.folderExists !== undefined && !o.folderExists(o.folder.path)) return notNow('folder-gone', `${o.folder.gone}: ${o.folder.path}`)
  const placement = placementOf(s, task, run, now, o.sessionAlive)
  if (placement === 'nobody')
    return notNow('nobody', `task ${task.id} would wait for a driver: run ${run.id}'s coordinator is not running; restart it from the Jobs list, or, for a run-create run whose session is gone, run \`astera check --run ${run.id}\` from a live session, then ${o.act.ask}`)
  return { ok: true, placement }
}

/** The state with Task `taskId` on its next revision, or the refusal. `by` is the caller's session id or `'person'`;
 *  who may ask is the caller's check (reviseTask), as delegate.ts's is. `key` rides on the request. `folderExists`
 *  answers for the folder the next attempt works in, as tasks-repair's does for its last attempt's (the command passes
 *  the disk's answer); without it the folder is taken to be there. `sessionAlive` answers whether a session is running,
 *  from the Host's session registry (the command passes it); without it nobody's liveness is asked, and the Run's driver is
 *  taken to be there. `byHand` on the plan: nobody but the person places the next attempt (placementOf). Pure. */
export function planRevision(
  s: OrchState,
  taskId: string,
  instruction: string,
  by: string,
  now: string,
  o: { key?: string; folderExists?: (path: string) => boolean; sessionAlive?: (sessionId: string) => boolean } = {}
): { ok: true; next: OrchState; byHand?: true } | Refusal {
  const key = o.key
  const asked = instruction.trim()
  if (asked === '') return badAsk('--instruction is required: what to change, in full')
  if (asked.length > REVISION_INSTRUCTION_MAX) return badAsk(`--instruction is at most ${REVISION_INSTRUCTION_MAX} characters`)
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return badAsk(`unknown task: ${taskId}`)
  if (isLifecycleTask(task)) return notNow('github', `task ${taskId} carries its Run to GitHub; it has no agent of its own to revise it`)
  const run = task.runId !== undefined ? s.runs.find((r) => r.id === task.runId) : undefined
  if (!run) return notNow('not-over', `task ${taskId} belongs to no Run: a Job's plan is not revised, a Task of its Run is`)
  const requests = task.revisionRequests ?? []
  if (Math.max(requests.length, revisionOf(task) - 1) >= MAX_REVISIONS) return notNow('no-more', `this Task has had ${MAX_REVISIONS} revisions`)
  if (task.status !== 'completed' && task.status !== 'failed' && task.status !== 'blocked')
    return notNow('not-over', `task ${taskId} is ${task.status}; only a completed, failed or blocked Task can be revised`)
  if (task.cancelled !== undefined) return notNow('cancelled', `task ${taskId} was cancelled`)
  const open = s.dispatches.find((d) => d.taskId === taskId && !d.outcome && !d.endedAt)
  if (open) return notNow('busy', `attempt ${open.id} is still open`)
  if (attemptsOf(s, taskId).length === 0) return notNow('not-over', `task ${taskId} has no attempt to revise`)
  // tasks-repair's folder-gone check, for the folder the loop places the next attempt in: the Run's root (its worktree,
  // or the project folder a run-create Run works in), and every worktree a placement forks is forked from it
  const root = runRootOf(run, jobOf(s, run))
  const still = nothingMovedOn(s, task, run, now, {
    act: { done: 'revised', ask: 'revise' },
    folder: { path: root, gone: 'the folder its next attempt works in is gone' },
    ...(o.folderExists !== undefined ? { folderExists: o.folderExists } : {}),
    ...(o.sessionAlive !== undefined ? { sessionAlive: o.sessionAlive } : {})
  })
  if (!still.ok) return still
  const placement = still.placement

  const revision = revisionOf(task) + 1
  // tasks-repair's move: the Task to ready and every Task built on it that was ready back to pending, so none is placed on
  // the result being revised; recomputeReady promotes them again once this one completes
  const moved = readyForRepair(s, taskId, now)
  const depsDone = task.deps.every((d) => s.tasks.find((t) => t.id === d)?.status === 'completed')
  return {
    ok: true,
    ...(placement === 'hand' ? { byHand: true as const } : {}),
    next: {
      ...moved,
      tasks: moved.tasks.map((t) => {
        if (t.id !== taskId) return t
        const kept = { ...t } as Task
        for (const f of ROUND_FIELDS) delete kept[f]
        return {
          ...kept,
          // A Task revised while one it is built on is not done waits for it, as any Task does
          status: depsDone ? ('ready' as const) : ('pending' as const),
          revision,
          revisionRequests: [...requests, { revision, instruction: asked, by, at: now, ...(key !== undefined ? { key } : {}) }],
          // A new revision is new work: a circuit the last one broke would keep it from ever being placed (task-update's
          // re-arm clears it the same way)
          consecutiveFailures: 0,
          updatedAt: now
        }
      }),
      // A question the last revision left open is answered by this one: nobody works the old revision to read it
      gates: moved.gates.map((g) =>
        g.taskId === taskId && g.status === 'open' ? { ...g, status: 'resolved' as const, resolution: `superseded by revision ${revision}`, resolvedAt: now } : g
      )
    }
  }
}

/** The brief's "## Revision request" for Task `task`'s current revision, or undefined on revision 1: the instruction
 *  that made it, and the report of the previous revision's last attempt, which is the agent's own words (quoted, never
 *  followed: exec/coordinator.ts revisionSection). */
export function revisionSectionOf(s: OrchState, task: Task): RevisionSection | undefined {
  const revision = revisionOf(task)
  if (revision <= 1) return undefined
  const request = (task.revisionRequests ?? []).find((r) => r.revision === revision)
  if (!request) return undefined
  const last = attemptsOf(s, task.id)
    .filter((d) => (d.revision ?? 1) === revision - 1)
    .at(-1)
  const report = last?.report !== undefined && last.report.trim() !== '' ? last.report : null
  const cut = report !== null && report.length > REVISION_REPORT_MAX
  return { revision, instruction: request.instruction, report: report === null ? null : cut ? report.slice(-REVISION_REPORT_MAX) : report, cut }
}

/** What a reviewer of Task `task`'s current revision reads beside its spec (C2), or undefined on revision 1: so it judges
 *  the change asked for, not only the original requirement. */
export function reviewRevisionOf(task: Task): ReviewRevision | undefined {
  const revision = revisionOf(task)
  if (revision <= 1) return undefined
  const requests = (task.revisionRequests ?? []).filter((r) => r.revision <= revision).map((r) => ({ revision: r.revision, instruction: r.instruction }))
  if (requests.length === 0) return undefined
  return { revision, requests, ...(task.acceptanceCriteria !== undefined && task.acceptanceCriteria.length > 0 ? { acceptanceCriteria: task.acceptanceCriteria } : {}) }
}

/** What the command layer lends `tasks revise`: the state, the time, who calls, whether a folder is there, which
 *  sessions run, and its commit. */
export interface RevisePorts {
  /** The state now. Nothing awaits between the read and the commit, so nothing lands between them. */
  state(): OrchState
  now: string
  caller: { sessionId: string; agent: boolean }
  folderExists(path: string): boolean
  /** Whether a session is running, by the Host's session registry, read before `state()`. */
  sessionAlive(sessionId: string): boolean
  commit(next: OrchState): Promise<void>
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

/** `tasks revise`, all of it: 200 `{ task, revision }` for a new revision, with `placedBy: 'hand'` and a `note` saying so
 *  when nobody but the person places its next attempt (a Run a person made from their own shell, placementOf); 200
 *  `{ task, revision, deduplicated: true }` for a key already used for the same instruction on this Task. Who may ask is who may delegate in the Task's Run
 *  (delegate.ts delegatorRefusal): a person, the app or the SDK on any Task; an agent on a Task of a Run it coordinates.
 *  A worker never reaches here (COORDINATOR_ONLY). */
export async function reviseTask(io: RevisePorts, args: Record<string, unknown>): Promise<Reply> {
  const bad = (error: string): Reply => ({ status: 400, body: { error } })
  const taskId = text(args.task) ?? text(args.taskId) ?? text(args.id)
  if (taskId === null) return bad('--task is required: the Task to revise (from `tasks list`)')
  if (typeof args.instruction !== 'string' || args.instruction.trim() === '') return bad('--instruction is required: what to change, in full')
  const instruction = args.instruction.trim()
  const key = args.key
  if (key !== undefined && (typeof key !== 'string' || key === '' || key.length > DELEGATION_KEY_MAX))
    return bad(`--key must be a text of 1 to ${DELEGATION_KEY_MAX} characters`)
  const s = io.state()
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return { status: 404, body: { error: `unknown task: ${taskId}` } }
  if (task.runId !== undefined) {
    const who = delegatorRefusal(s, io.caller, task.runId)
    if (who) return who
  } else if (io.caller.agent) return { status: 403, body: { error: `task ${taskId} is in no Run this session coordinates` } }
  // A retry is answered before anything is checked again: the Task has moved on since, and the revision stands
  if (typeof key === 'string') {
    const made = (task.revisionRequests ?? []).find((r) => r.key === key)
    if (made !== undefined)
      return made.instruction === instruction
        ? { status: 200, body: { task, revision: made.revision, deduplicated: true } }
        : { status: 409, body: { error: `the key ${key} was used for a different revision of this Task` } }
  }
  const plan = planRevision(s, taskId, instruction, io.caller.agent ? io.caller.sessionId : 'person', io.now, {
    ...(typeof key === 'string' ? { key } : {}),
    folderExists: io.folderExists,
    sessionAlive: io.sessionAlive
  })
  if (!plan.ok) return { status: plan.status, body: { error: plan.error, ...(plan.status === 409 ? { reason: plan.why } : {}) } }
  await io.commit(plan.next)
  const revised = plan.next.tasks.find((t) => t.id === taskId)!
  return {
    status: 200,
    body: {
      task: revised,
      revision: revisionOf(revised),
      ...(plan.byHand ? { placedBy: 'hand', note: `nothing places this task's next attempt: start it by hand with worker-start --task ${taskId}, as its first was` } : {})
    }
  }
}
