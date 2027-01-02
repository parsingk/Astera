// `tasks recheck` (mobile results, design 4): a finished Task's own checks run once more, in the folder its last attempt
// worked in and in that folder's queue. **Only what the checks say is replaced.** The Task keeps its status whatever comes
// out, and no Dispatch, Gate, review or repair opens, so a finished Job cannot be set going by it. `updatedAt` stays too:
// a Run's end is read from it.
//
// The mark on the Task (`recheck.at`) is the round's name. Whatever sets the Task going again takes the mark off
// (state.ts leavingEnd), and a round that finds another name, or none, records nothing.
import { GITHUB_CI_CHECK } from '../github/lifecycle'
import { checkConfigIdsOf, latestImplDispatch } from './convergence'
import { dispatchesWorkingIn } from './integrate'
import { isLifecycleTask } from './lifecycleTask'
import { roundOf, type OrchState, type Res } from './state'
import type { CheckResult, FolderState, Task } from './types'

/** Why a Task's checks are not run again now; the word a client reads in the refusal's `reason`. */
export type RecheckWhy = 'not-over' | 'busy' | 'no-checks' | 'folder-gone' | 'elsewhere' | 'github'

/** What a recheck that could not be made says, at most this long: one line beside the results that still stand. */
export const RECHECK_FAILED_MAX = 300

/** The checks a recheck runs: the Task's own, less GitHub's, which only a Run carried there has. */
export const recheckIdsOf = (task: Task): string[] => checkConfigIdsOf(task).filter((id) => id !== GITHUB_CI_CHECK)

/** The state with the Task marked, and the folder its checks run in; or why not. `folderExists` answers for that folder.
 *  Pure: the Host's `recheck` commits it and starts the round (host/checks.ts). */
export function planRecheck(
  s: OrchState,
  taskId: string,
  now: string,
  o: { folderExists(p: string): boolean }
): { ok: true; next: OrchState; cwd: string } | { ok: false; why: RecheckWhy; error: string } {
  const no = (why: RecheckWhy, error: string) => ({ ok: false as const, why, error })
  const task = s.tasks.find((t) => t.id === taskId)
  if (!task) return no('not-over', `no task ${taskId}`)
  if (isLifecycleTask(task)) return no('github', `task ${taskId} carries its Run to GitHub: its checks run with that`)
  const last = latestImplDispatch(s, taskId)
  if (task.placement !== undefined || last?.remote !== undefined) return no('elsewhere', `task ${taskId} was worked on another computer: its checks run there`)
  if (task.status !== 'completed' && task.status !== 'failed') return no('not-over', `task ${taskId} is ${task.status}; only the checks of a completed or failed Task are run again`)
  if (task.recheck !== undefined) return no('busy', `the checks of task ${taskId} are running again already`)
  if (recheckIdsOf(task).length === 0) return no('no-checks', `task ${taskId} has no checks`)
  if (last === undefined) return no('folder-gone', `task ${taskId} has no attempt, so there is no folder to check`)
  if (!o.folderExists(last.cwd)) return no('folder-gone', `the folder of its last attempt is gone: ${last.cwd}`)
  const working = dispatchesWorkingIn(s, last.cwd)[0]
  if (working) return no('busy', `task ${working.taskId} is being worked on in ${last.cwd}`)
  const { recheckFailed: _last, ...kept } = task
  return { ok: true, next: withTask(s, { ...kept, recheck: { at: now } }), cwd: last.cwd }
}

const withTask = (s: OrchState, task: Task): OrchState => ({ ...s, tasks: s.tasks.map((t) => (t.id === task.id ? task : t)) })

/** The Task without its mark, nor what an earlier round said, when round `at` is still the one it waits for. */
function endOf(s: OrchState, a: { taskId: string; at: string }): Task | null {
  const task = s.tasks.find((t) => t.id === a.taskId)
  if (task?.recheck?.at !== a.at) return null
  const { recheck: _over, recheckFailed: _said, ...rest } = task
  return rest
}
const stale = <T>(taskId: string): Res<T> => ({ ok: false, error: `task ${taskId} no longer waits for this round of its checks` })

/** The round's results in place of the last ones, kept as a verdict's are. `checked`: what the folder is at now; absent
 *  when git could not say. */
export function applyRecheck(s: OrchState, a: { taskId: string; at: string; results: CheckResult[]; checked?: FolderState }): Res<Task> {
  const task = endOf(s, a)
  if (task === null) return stale(a.taskId)
  const { checked: _lastRound, ...rest } = task
  const next: Task = { ...rest, ...roundOf(task, a.results), ...(a.checked !== undefined ? { checked: a.checked } : {}) }
  return { ok: true, state: withTask(s, next), value: next }
}

/** The round could not be made: the last results stand, and the Task says why until the next one. */
export function dropRecheck(s: OrchState, a: { taskId: string; at: string; reason: string }): Res<Task> {
  const task = endOf(s, a)
  if (task === null) return stale(a.taskId)
  const one = a.reason.replace(/\s+/g, ' ').trim()
  const next: Task = { ...task, recheckFailed: one.length > RECHECK_FAILED_MAX ? `${one.slice(0, RECHECK_FAILED_MAX - 1)}…` : one }
  return { ok: true, state: withTask(s, next), value: next }
}

/** A Host that starts: the rounds the last one left under way died with it, and the results before them still stand. */
export function withoutRechecks(s: OrchState): OrchState {
  if (!s.tasks.some((t) => t.recheck !== undefined)) return s
  return {
    ...s,
    tasks: s.tasks.map((t) => {
      if (t.recheck === undefined) return t
      const { recheck: _over, ...rest } = t
      return rest
    })
  }
}
