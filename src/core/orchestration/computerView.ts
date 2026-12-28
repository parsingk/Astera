// Which computer a Task runs on and how it is there, for the screens (several-remotes design §17). Said for every Task of a
// Job that has other computers, and for none of a Job that has not. Pure, and read by view.ts, taskDetail.ts and timeline.ts.
import type { JobComputer } from '../types'
import { holdOf } from '../remote/limits'
import { isIntegrationTask } from './integrate'
import { isLifecycleTask } from './lifecycleTask'
import type { OrchState, SilentRemote } from './state'
import type { Dispatch, Job, RemoteWork, Task } from './types'

/** What the computer is called: as it was when the work went there, else as it was chosen, else by its id. */
const nameOf = (runtimeId: string, task: Task, remote: RemoteWork | undefined): string =>
  (remote?.runtimeId === runtimeId ? remote.computer : undefined) ?? task.placement?.names?.[runtimeId] ?? runtimeId

const stepOf = (r: RemoteWork): JobComputer['step'] => {
  if (r.phase !== 'placed') return { at: r.phase }
  switch (r.state?.at) {
    case 'done':
      return { at: 'fetching' }
    case 'held': {
      const hold = holdOf(r.state.hold)
      return { at: 'held', ...(hold ? { hold } : {}) }
    }
    case 'checking':
    case 'repairing':
    case 'reviewing':
    case 'limit':
      return r.state
    default:
      return undefined
  }
}

/** The causes a wait does not mend, each with its own words on the screen. */
const LOST_WHY: Record<string, 'unpaired' | 'disconnected'> = {
  RUNTIME_AUTH_FAILED: 'unpaired',
  RUNTIME_NOT_FOUND: 'unpaired',
  RUNTIME_DISCONNECTED: 'disconnected'
}

/** `latest`: the Task's last attempt. `silent`: its computer, when that does not answer and the Task's Run goes on. Undefined
 *  for a Task of a Job that runs on this computer alone. */
export function computerOf(job: Job | undefined, task: Task, latest: Dispatch | undefined, silent?: SilentRemote): JobComputer | undefined {
  if (!job?.computers && !task.placement) return undefined
  const over = !latest || latest.outcome !== undefined || latest.endedAt !== undefined
  /** Stopped, and nothing works on it: a person may start it over on another of the Job's computers. */
  const halted = task.status === 'blocked' || task.status === 'failed' || (task.status === 'dispatched' && latest !== undefined)
  const stopped = over && halted && !isLifecycleTask(task) && !isIntegrationTask(task)
  if (!task.placement) return stopped ? { movable: true } : {}
  const { runtimeId, provider, accountIds, checkIds = [], names } = task.placement
  const remote = latest?.remote
  const sessionId = remote?.runtimeId === runtimeId ? remote.sessionId : undefined
  const at: JobComputer = {
    name: nameOf(runtimeId, task, remote),
    runtimeId,
    ...(provider !== undefined ? { provider } : {}),
    accounts: accountIds.map((id) => names?.[id] ?? id),
    ...(checkIds.length > 0 ? { checks: checkIds.map((id) => names?.[id] ?? id) } : {}),
    ...(sessionId !== undefined ? { sessionId } : {})
  }
  const lost = (since: string, unsent: boolean, code: string | undefined): Pick<JobComputer, 'lost' | 'movable'> => {
    const why = code !== undefined ? LOST_WHY[code] : undefined
    return { lost: { at: since, ...(unsent ? { unsent: true as const } : {}), ...(why ? { why } : {}) }, movable: true }
  }
  if (over || !remote)
    return { ...at, ...(over && silent && task.status === 'ready' ? lost(silent.at, true, silent.why) : stopped ? { movable: true as const } : {}) }
  const step = stepOf(remote)
  return {
    ...at,
    ...(remote.lostAt !== undefined ? lost(remote.lostAt, remote.phase === 'sending', remote.lostWhy) : {}),
    ...(step ? { step } : {})
  }
}

/** The name of the other computer a Task runs on, for what is read of one from outside. */
export const placedOn = (s: OrchState, task: Task): string | undefined =>
  task.placement && nameOf(task.placement.runtimeId, task, s.dispatches.filter((d) => d.taskId === task.id).at(-1)?.remote)
