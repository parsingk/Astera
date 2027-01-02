// The app's orchestration commands that need the paired computers (several-remotes design §9). The app runs its own commands in
// main, whose copy of the command layer has no links to them (`OrchServerDeps.computers` is the Host's alone), so each was a
// 409 from the app: what the computers offer, which of them a Job has, a Job made with some, a Task placed on one, and one
// started over on another. Main sends them to the Host as it sends the agents' (hostAgents.ts). A start of such a Job goes
// there with the coordinators (hostAgentCoordinator.ts). Node-free.
import type { OrchState } from './state'
import { outputSpan } from './taskOutputs'

export function needsHostComputers(cmd: string, args: Record<string, unknown>): boolean {
  switch (cmd) {
    case 'computers-list':
    case 'jobs-computers':
    case 'tasks-move':
      return true
    case 'run-create':
    case 'jobs-create':
      return args.computers !== undefined
    case 'task-create':
      return args.on !== undefined
    default:
      return false
  }
}

/** Whether the videos and images asked for lie on another computer: a Task that ran there. Those of this one are read here. */
export function mediaIsAway(s: OrchState, cmd: string, args: Record<string, unknown>): boolean {
  if (cmd !== 'tasks-media' && cmd !== 'tasks-media-chunk') return false
  const task = s.tasks.find((t) => t.id === args.id)
  const span = task && outputSpan(task, s.dispatches, typeof args.revision === 'number' ? args.revision : undefined)
  return !!span && 'away' in span
}

/** How long the app waits for the Host to answer one: a computer is given 15 s (host/remoteComputers.ts), after git listed
 *  the commits to compare. The default would read a computer that does not answer as a Host that does not. */
export const COMPUTERS_ROUTE_MS = 45_000
