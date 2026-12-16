// The app's way to the Host for a Job's Antigravity or OpenCode coordinator (release step 2, Task 3b): the Host's agent
// terminals make, start and stop it, and this process's copy of the command layer has none. One route, over the app's
// `orch-call` as the app, for the window's commands (ipc.ts's orchLocalCommand) and for the app's dispatch loop while it
// drives, whose scheduled fire of such a Job (`run-spawn --unless-running`) reaches the Host as the window's ▶ does.
// `needsHostAgentCoordinator` decides which; every other command stays in this process as before.
import { AGENT_COORDINATOR_ROUTE_MS, needsHostAgentCoordinator } from '../../core/orchestration/hostAgentCoordinator'
import type { OrchState } from '../../core/orchestration/state'
import { createHostRoute, type HostCall } from './hostRoute'

type Reply = { status: number; body: unknown }
type Handle = (cmd: string, args: Record<string, unknown>) => Promise<Reply>

export const AGENT_COORDINATOR_NOT_RUNNING =
  'The Astera Host is not running, and it starts Antigravity, Copilot and OpenCode coordinators. Start it and try again.'

/** The Host's answer, as it answered, or why nothing came back (hostRoute.ts). A start waits as long as the agent's
 *  version read and launch may take (`AGENT_COORDINATOR_ROUTE_MS`). Nothing is retried here. */
export function createAgentCoordinatorRoute(d: { call: HostCall }): Handle {
  return createHostRoute({ call: d.call, timeoutMs: AGENT_COORDINATOR_ROUTE_MS, notRunning: AGENT_COORDINATOR_NOT_RUNNING })
}

/** The app's dispatch loop's door: a command that makes, starts or stops an agent coordinator goes to `host`, every other
 *  to `local`, this process's command layer, as before. The state is read at each command. A fire the Host could not take
 *  is the loop's to log; the arming has already moved on, so it is not sent again. */
export function loopHandle(d: { state: () => OrchState; host: Handle; local: Handle }): Handle {
  return (cmd, args) => (needsHostAgentCoordinator(d.state(), cmd, args) ? d.host(cmd, args) : d.local(cmd, args))
}
