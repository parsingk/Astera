// `tasks revise` (universal agents Task 12, the plan's task-revise; ADR-UA-05): a finished Task sent back to its agent
// with an instruction, as a new revision of the same Task. The revision goes up by one, the request is kept on the Task,
// the round the last revision ended on is cleared so nothing of it decides the new one, and the Task goes back to ready
// where whoever places it today places it again: the Host for a Task it placed (hostPlaced), the Run's driver otherwise.
// Its next Dispatch carries the new revision (state.ts revisionStamp), and its brief the request (revisionSectionOf).
//
// **Bounded**: revision 1 is the original, and a Task takes MAX_REVISIONS more. **Only while nothing has moved on from
// it**, as a person's repair of a completed Task is (taskRepair.ts): its Run has not ended or gone to GitHub, and no Task
// built on it, down the whole chain, has started. **The key makes a retry safe**: kept on the request it made, so a
// revise sent again after a lost answer answers that revision and changes nothing.
import type { OrchState } from './state'
import { attemptsOf } from './collabResult'
import { delegatorRefusal } from './delegate'
import { isLifecycleTask, openLifecycleTaskOf } from './lifecycleTask'
import { outcomeOf } from './running'
import { builtOn, readyForRepair } from './taskRepair'
import { DELEGATION_KEY_MAX, MAX_REVISIONS, REVISION_INSTRUCTION_MAX, REVISION_REPORT_MAX, revisionOf, type Task } from './types'

export { MAX_REVISIONS, REVISION_INSTRUCTION_MAX, REVISION_REPORT_MAX }

type Reply = { status: number; body: unknown }
type Refusal = { ok: false; status: 400 | 403 | 409; error: string }
const refuse = (status: 400 | 403 | 409, error: string): Refusal => ({ ok: false, status, error })

/** What a revised Task's brief says (exec/coordinator.ts revisionSection): the revision, the instruction, and the
 *  previous revision's last report (null when it recorded none), cut to its last REVISION_REPORT_MAX characters. */
export interface RevisionSection {
  revision: number
  instruction: string
  report: string | null
  cut: boolean
}

/** The fields of a round that decide a Task's completion, cleared for the new revision so it is checked and reviewed
 *  afresh (Review Focus 3): the last round's checks, their history (which reads an unstable check across rounds), the
 *  review's issues, the last failure's words, a skipped check's resume, whether the last review was file-tools-only, and
 *  a forced completion of the last revision. The completion policy's fingerprint stays (policySnapshot, policyChanged):
 *  the policy is the Task's, not the round's. */
const ROUND_FIELDS = [
  'checks',
  'checkHistory',
  'reviewIssues',
  'lastFailure',
  'checkResume',
  'reviewFileToolsOnly',
  'completionOverride',
  'completionOverrideBy'
] as const satisfies readonly (keyof Task)[]

/** The state with Task `taskId` on its next revision, or the refusal. `by` is the caller's session id or `'person'`;
 *  who may ask is the caller's check (reviseTask), as delegate.ts's is. Pure. */
export function planRevision(
  s: OrchState,
  taskId: string,
  instruction: string,
  by: string,
  now: string,
  key?: string
): { ok: true; next: OrchState } | Refusal {
  const asked = instruction.trim()
  if (asked === '') return refuse(400, '--instruction is required: what to change, in full')
  if (asked.length > REVISION_INSTRUCTION_MAX) return refuse(400, `--instruction is at most ${REVISION_INSTRUCTION_MAX} characters`)
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return refuse(400, `unknown task: ${taskId}`)
  if (isLifecycleTask(task)) return refuse(409, `task ${taskId} carries its Run to GitHub; it has no agent of its own to revise it`)
  const run = task.runId !== undefined ? s.runs.find((r) => r.id === task.runId) : undefined
  if (!run) return refuse(409, `task ${taskId} belongs to no Run: a Job's plan is not revised, a Task of its Run is`)
  const requests = task.revisionRequests ?? []
  if (Math.max(requests.length, revisionOf(task) - 1) >= MAX_REVISIONS) return refuse(409, `this Task has had ${MAX_REVISIONS} revisions`)
  if (task.status !== 'completed' && task.status !== 'failed' && task.status !== 'blocked')
    return refuse(409, `task ${taskId} is ${task.status}; only a completed, failed or blocked Task can be revised`)
  if (task.cancelled !== undefined) return refuse(409, `task ${taskId} was cancelled`)
  const open = s.dispatches.find((d) => d.taskId === taskId && !d.outcome && !d.endedAt)
  if (open) return refuse(409, `attempt ${open.id} is still open`)
  if (attemptsOf(s, taskId).length === 0) return refuse(409, `task ${taskId} has no attempt to revise`)
  if (run.endedAt !== undefined) return refuse(409, `run ${run.id} ended at ${run.endedAt}`)
  const outcome = outcomeOf(s, run.id)
  if (outcome !== 'running') return refuse(409, `run ${run.id} has ended (${outcome})`)
  const carrying = openLifecycleTaskOf(s, run.id)
  if (carrying)
    return refuse(409, `run ${run.id} is carried through GitHub now (its lifecycle Task ${carrying.id} is open): no Task of it can be revised until that ends`)
  // tasks-repair's rule for a completed Task, and its words; a Task tried on the result counts though it is back at ready
  const started = builtOn(s, taskId).find((t) => (t.status !== 'pending' && t.status !== 'ready') || s.dispatches.some((d) => d.taskId === t.id))
  if (started) return refuse(409, `task ${started.id} (${started.title}) already started on its result`)

  const revision = revisionOf(task) + 1
  // tasks-repair's move: the Task to ready and every Task built on it that was ready back to pending, so none is placed on
  // the result being revised; recomputeReady promotes them again once this one completes
  const moved = readyForRepair(s, taskId, now)
  const depsDone = task.deps.every((d) => s.tasks.find((t) => t.id === d)?.status === 'completed')
  return {
    ok: true,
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

/** What the command layer lends `tasks revise`: the state, the time, who calls, and its commit. */
export interface RevisePorts {
  /** The state now. Nothing awaits between the read and the commit, so nothing lands between them. */
  state(): OrchState
  now: string
  caller: { sessionId: string; agent: boolean }
  commit(next: OrchState): Promise<void>
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

/** `tasks revise`, all of it: 200 `{ task, revision }` for a new revision, 200 `{ task, revision, deduplicated: true }`
 *  for a key already used for the same instruction on this Task. Who may ask is who may delegate in the Task's Run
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
  const plan = planRevision(s, taskId, instruction, io.caller.agent ? io.caller.sessionId : 'person', io.now, typeof key === 'string' ? key : undefined)
  if (!plan.ok) return { status: plan.status, body: { error: plan.error } }
  await io.commit(plan.next)
  const revised = plan.next.tasks.find((t) => t.id === taskId)!
  return { status: 200, body: { task: revised, revision: revisionOf(revised) } }
}
