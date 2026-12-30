// What a person may do with a Task that is over (mobile results, design 5), for a screen that shows the button only where it
// works and says why where it does not: asked of the commands' own plans, so the two never answer apart. Pure.
import { planRecheck, type RecheckWhy } from './recheck'
import { planRevision, type ReviseWhy } from './revise'
import type { OrchState } from './state'

export interface TaskNext {
  /** `tasks revise`. */
  ask: true | ReviseWhy
  /** `tasks recheck`. */
  recheck: true | RecheckWhy
}

export function taskNext(s: OrchState, taskId: string, now: string, o: { folderExists(p: string): boolean; sessionAlive(id: string): boolean }): TaskNext {
  const again = planRevision(s, taskId, 'x', 'person', now, o)
  const checks = planRecheck(s, taskId, now, o)
  return {
    // One whose next attempt is placed by hand is taken by the command and then waits for a `worker-start` in a shell there
    ask: again.ok ? (again.byHand ? 'nobody' : true) : again.status === 409 ? again.why : 'not-over',
    recheck: checks.ok ? true : checks.why
  }
}
