// `tasks move` (several-remotes design §12): a Task started over on another computer of its Job, this one included. A person's
// choice, for a Task whose computer was lost, is not there yet, or stopped working on it: only they know what the lost one may
// still be doing outside the repository.
//
// Nothing an earlier attempt at the Task's revision made is taken any more, whichever computer made it and whenever it comes:
// each is marked `superseded`, so no start is built on its commits and no merge takes them. They stay on their branches. What an
// earlier revision completed is part of the Run and stays so. The attempt that is open is closed with its end unknown, and the
// commit that says so owes its computer a stop (remotePlacement.ts).
import { computerNamed, notReady, placeOn, type ComputersPort } from './computers'
import { checkConfigIdsOf } from './convergence'
import { isIntegrationTask } from './integrate'
import { isLifecycleTask } from './lifecycleTask'
import { parseCheckIds } from './pluginChecks'
import { jobHasComputer } from './remotePlacement'
import { ROUND_FIELDS } from './revise'
import { jobOf, leavingFailed, placedByApp, settlePendingQuestions, workSandboxed, type OrchState } from './state'
import { revisionOf, type Job, type JobRun, type Task, type TaskPlacement } from './types'

/** Where it goes: a paired computer, or `null` for this one. The accounts and the checks are that computer's own ids. */
export type MoveTo = Pick<TaskPlacement, 'accountIds' | 'checkIds' | 'provider' | 'names'> & { runtimeId: string | null }

type Refusal = { ok: false; status: 400 | 404 | 409; error: string }

/** What says who works a Task and what checks it, here or there. */
const WHO_FIELDS = ['placement', 'accountIds', 'externalAgentId', 'agentProfileId', 'modelProfileId', 'validateConfigId', 'validateConfigIds', 'reviewRequested', 'reviewer', 'requireDifferentModel', 'hostPlaced'] as const satisfies readonly (keyof Task)[]

const refuse = (error: string, status: 400 | 404 | 409 = 409): Refusal => ({ ok: false, status, error })

/** The Task and what it belongs to, when it may go to that computer now, or why it may not. Asked before the computer is, and
 *  again on the state the move is written over. */
function movable(s: OrchState, taskId: string, runtimeId: string | null): { ok: true; task: Task; run: JobRun; job: Job } | Refusal {
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return refuse(`unknown task: ${taskId}`, 404)
  const run = task.runId !== undefined ? s.runs.find((r) => r.id === task.runId) : undefined
  const job = run && jobOf(s, run)
  if (!run || !job) return refuse(`task ${taskId} belongs to no Run: a Job’s plan is changed where it is edited`)
  if (isLifecycleTask(task) || isIntegrationTask(task)) return refuse(`task ${taskId} is Astera’s own work on this computer’s folders and stays here`)
  if (task.status === 'completed') return refuse(`task ${taskId} is completed; send it back with \`astera tasks revise\``)
  if (task.status === 'validating' || task.status === 'reviewing') return refuse(`task ${taskId} is ${task.status} on this computer; wait for that to end`)
  if (!jobHasComputer(job, runtimeId)) return refuse(`${runtimeId ?? 'this computer'} is not one of the computers of job ${job.id}`)
  if (runtimeId !== null && workSandboxed(s, task)) return refuse(`task ${taskId} must run in a sandbox, which another computer does not give it`)
  if ((task.placement?.runtimeId ?? null) === runtimeId) return refuse(`task ${taskId} is on that computer already`)
  const open = s.dispatches.find((d) => d.taskId === taskId && !d.outcome && !d.endedAt)
  if (open && open.remote === undefined) return refuse(`attempt ${open.id} is still open; stop it first`)
  if (open?.remote && open.remote.lostAt === undefined) return refuse(`${open.remote.computer} still works on it, and answers: stop attempt ${open.id} first`)
  return { ok: true, task, run, job }
}

/** The state with Task `taskId` started over there, or the refusal. Pure. */
export function planMove(s: OrchState, taskId: string, to: MoveTo, now: string): { ok: true; next: OrchState } | Refusal {
  const may = movable(s, taskId, to.runtimeId)
  if (!may.ok) return may
  if (to.accountIds.length === 0) return refuse('an account of that computer is required', 400)
  const { task, run, job } = may
  const open = s.dispatches.find((d) => d.taskId === taskId && !d.outcome && !d.endedAt)

  const kept: Task = { ...leavingFailed(task, 'ready') }
  for (const f of [...WHO_FIELDS, ...ROUND_FIELDS, 'ciWait'] as const) delete kept[f]
  const review = task.placement?.review === true || task.reviewRequested === true
  const checks = to.checkIds !== undefined && to.checkIds.length > 0 ? to.checkIds : undefined
  const who: Partial<Task> =
    to.runtimeId !== null
      ? {
          placement: {
            runtimeId: to.runtimeId,
            ...(to.provider ? { provider: to.provider } : {}),
            accountIds: to.accountIds,
            ...(checks ? { checkIds: checks } : {}),
            ...(review ? { review: true as const } : {}),
            ...(to.names ? { names: to.names } : {}),
            by: 'person'
          }
        }
      : {
          accountIds: to.accountIds,
          ...(checks ? { validateConfigIds: checks } : {}),
          ...(review ? { reviewRequested: true as const } : {}),
          // The person starts it, so nothing waits for the coordinator of a Run Astera does not drive
          ...(placedByApp(job, run) ? {} : { hostPlaced: true as const })
        }
  const depsDone = task.deps.every((d) => s.tasks.find((t) => t.id === d)?.status === 'completed')
  return {
    ok: true,
    next: {
      ...s,
      messages: open ? settlePendingQuestions(s.messages, open.id) : s.messages,
      tasks: s.tasks.map((t) => (t.id === taskId ? { ...kept, ...who, status: depsDone ? 'ready' : 'pending', consecutiveFailures: 0, updatedAt: now } : t)),
      dispatches: s.dispatches.map((d) =>
        d.taskId !== taskId || (d.revision ?? 1) !== revisionOf(task) ? d : { ...d, superseded: true as const, ...(d.id === open?.id ? { workerState: 'outcome_unknown' as const, endedAt: now, closedBy: 'abandon' as const } : {}) }
      ),
      gates: s.gates.map((g) => (g.taskId === taskId && g.status === 'open' ? { ...g, status: 'resolved' as const, resolution: 'superseded: started over on another computer', resolvedAt: now } : g))
    }
  }
}

type Reply = { status: number; body: unknown }

/** What the command layer lends `tasks move`: the state and its commit, the paired computers, and what this one has. */
export interface MovePorts {
  state(): OrchState
  now: string
  computers: ComputersPort
  here: {
    /** `--account`'s ids, checked as a new Task's are. */
    accounts(raw: string): Promise<{ ok: true; ids: string[] } | { ok: false; reply: Reply }>
    /** The run configurations of the Job's project folder. */
    checks(job: Job): Promise<{ id: string; name: string }[]>
    /** Why `ids` cannot be the checks of a Task of `job`, or null. */
    refusal(job: Job, ids: string[]): Promise<Reply | null>
  }
  commit(next: OrchState): Promise<void>
}

const NO_CHECKS = 'none'
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

/** `tasks move`: 200 `{ task, computer }`. Without `--validate` the Task keeps its checks, found on the new computer by id or by
 *  name; one that is not there is refused by its name, until the person says which to use. That this is a person is the
 *  caller's check. */
export async function moveTask(io: MovePorts, args: Record<string, unknown>): Promise<Reply> {
  const no = (status: number, error: string, more: Record<string, unknown> = {}): Reply => ({ status, body: { error, ...more } })
  const [taskId, on, account] = [text(args.task), text(args.on), text(args.account)]
  if (taskId === null) return no(400, '--task is required: the Task to start over (from `tasks list`)')
  if (on === null) return no(400, '--on is required: the computer to start it on, `here` for this one')
  if (account === null) return no(400, '--account is required: an account of that computer, from `astera computers list`')
  let given: string[] | undefined
  if (args.validate !== undefined) {
    const parsed = args.validate === NO_CHECKS ? { ok: true as const, ids: [] } : parseCheckIds(args.validate)
    if (!parsed.ok) return no(400, parsed.error)
    given = parsed.ids
  }
  const named = computerNamed(await io.computers.paired(), on, '--on')
  if (!named.ok) return named.reply
  const { runtimeId } = named
  const may = movable(io.state(), taskId, runtimeId)
  if (!may.ok) return no(may.status, may.error)
  const { task, job } = may

  const computer = runtimeId === null ? null : await io.computers.read(job.cwd, runtimeId, job.computers?.remotes.find((r) => r.runtimeId === runtimeId)?.projectId)
  if (runtimeId !== null && computer === null) return no(409, `the pairing with ${on} is gone`)
  const why = computer && notReady(computer)
  if (why) return no(409, why, { state: computer!.state })
  const name = computer?.name ?? 'this computer'

  // The checks it had, each by what its computer calls it
  const hereChecks = runtimeId === null || (given === undefined && !task.placement) ? await io.here.checks(job) : []
  const had = task.placement
    ? (task.placement.checkIds ?? []).map((id) => ({ id, name: task.placement!.names?.[id] ?? id }))
    : checkConfigIdsOf(task).map((id) => ({ id, name: hereChecks.find((c) => c.id === id)?.name ?? id }))
  const there = computer?.checks ?? hereChecks
  const same = had.map((h) => there.find((c) => c.id === h.id) ?? there.find((c) => c.name === h.name))
  const missing = given === undefined ? had.filter((_, i) => same[i] === undefined).map((h) => h.name) : []
  if (missing.length > 0)
    return no(409, `${name} has no run configuration ${missing.join(', ')}: name the ones to check with there with --validate, or \`--validate ${NO_CHECKS}\``, { missing })
  const checks = given ?? same.map((c) => c!.id)

  let to: MoveTo
  if (computer) {
    const placed = placeOn(computer, { accounts: account.split(',').map((x) => x.trim()), checks, by: 'person' })
    if (!placed.ok) return placed.reply
    to = placed.placement
  } else {
    const accounts = await io.here.accounts(account)
    if (!accounts.ok) return accounts.reply
    const refused = checks.length > 0 ? await io.here.refusal(job, checks) : null
    if (refused) return refused
    to = { runtimeId: null, accountIds: accounts.ids, checkIds: checks }
  }
  // Read again: the computer was asked in between
  const plan = planMove(io.state(), taskId, to, io.now)
  if (!plan.ok) return no(plan.status, plan.error)
  await io.commit(plan.next)
  return { status: 200, body: { task: plan.next.tasks.find((t) => t.id === taskId), computer: name } }
}
